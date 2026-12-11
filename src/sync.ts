import { Store } from './store.js';
import { emptyState, id, ingest, keyOf, type Cell, type Event, type Kind, type Operation, type State, type Value } from './model.js';
import { Limiter } from './limiter.js';
import type { ChangePage, RemoteRecord } from './fake-crm.js';

export class ApiError extends Error {
  constructor(readonly status: number) { super(`CRM returned ${status}`); }
}
export class SyncService {
  readonly store: Store<State>;
  private running = false;
  constructor(path: string, readonly baseUrl: string, readonly limiter = new Limiter(90), readonly pageSize = 1000) {
    this.store = new Store(path, emptyState);
  }
  snapshot(): State { return this.store.read(); }
  webhook(e: Event): string { return this.store.transaction(s => ingest(s, e, 'CRM')); }
  portalEdit(kind: Kind, recordId: string, changedFields: Record<string, Value>,
    authenticatedActor: string, occurredAt = new Date().toISOString(), requestId = id()): Event {
    const e: Event = { eventId: requestId, objectType: kind, recordId, changedFields, changedBy: authenticatedActor, occurredAt };
    // This is a trusted session adapter. External callers cannot supply actor or time.
    this.store.transaction(s => ingest(s, e, 'PORTAL'));
    return e;
  }
  private async request<T>(path: string, operation?: Operation): Promise<T> {
    await this.limiter.slot();
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: operation ? 'PATCH' : 'GET',
      headers: operation ? { 'content-type': 'application/json' } : undefined,
      body: operation ? JSON.stringify(operation) : undefined,
      signal: AbortSignal.timeout(3000),
    });
    if (res.status === 429) {
      const value = res.headers.get('retry-after');
      const seconds = value !== null ? Number(value) : NaN;
      const delay = Number.isFinite(seconds) ? seconds * 1000 : Math.max(1000, Date.parse(value ?? '') - Date.now());
      this.limiter.slowDown(Number.isFinite(delay) ? Math.max(1000, delay) : 1000);
    }
    if (!res.ok) { await res.text(); throw new ApiError(res.status); }
    return await res.json() as T;
  }
  async replay(target?: number): Promise<void> {
    // First page establishes a stable watermark; do not chase an ever-growing log forever.
    let through = target;
    do {
      const cursor = this.snapshot().cursor;
      if (through !== undefined && cursor >= through) return;
      const page = await this.request<ChangePage>(`/changes?after=${cursor}&limit=${this.pageSize}`);
      through ??= page.highwater;
      const events = page.events.filter(e => e.sequence! <= through!);
      if (!events.length && cursor < through) throw new Error('History gap before replay watermark');
      this.store.transaction(s => {
        for (const event of events) {
          if (event.sequence !== s.cursor + 1) throw new Error('Noncontiguous change log');
          ingest(s, event, 'CRM'); s.cursor = event.sequence;
        }
      });
    } while (this.snapshot().cursor < through!);
  }
  private async deliver(op: Operation): Promise<void> {
    try {
      const echo = await this.request<Event>('/records', op);
      this.store.transaction(s => {
        ingest(s, echo, 'CRM');
        s.operations[op.id]!.status = 'applied';
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 412) {
        this.store.transaction(s => { s.operations[op.id]!.status = 'rejected'; });
        return;
      }
      // Unknown result: retain the exact payload and ID. Do not invent a new create/update.
      throw error;
    }
  }
  async drain(maxRounds = 100): Promise<void> {
    if (this.running) throw new Error('Only one dispatcher may own this demo store');
    this.running = true;
    try {
      for (let round = 0; round < maxRounds; round++) {
        // Resolve uncertain writes before recomputing: the CRM receipt is idempotent.
        for (const op of Object.values(this.snapshot().operations).filter(o => o.status === 'pending')) {
          await this.deliver(op);
        }
        await this.replay();
        const entry = Object.entries(this.snapshot().records).find(([, r]) => r.dirty);
        if (!entry) return;
        const [key] = entry;
        const remote = await this.request<RemoteRecord & { highwater: number }>(`/record/${encodeURIComponent(key)}`);
        await this.replay(remote.highwater);
        const record = this.snapshot().records[key]!;
        const generation = record.generation;
        const cells = Object.fromEntries(Object.entries(record.fields).filter(([field, cell]) =>
          !(field in remote.fields) || remote.fields[field] !== cell.value));
        if (!Object.keys(cells).length) {
          this.store.transaction(s => { if (s.records[key]!.generation === generation) s.records[key]!.dirty = false; });
          continue;
        }
        const first = key.indexOf(':');
        const operation: Operation = {
          id: id(), key, objectType: key.slice(0, first) as Kind, recordId: key.slice(first + 1),
          expectedRevision: remote.revision, cells: cells as Record<string, Cell>, status: 'pending',
        };
        this.store.transaction(s => { s.operations[operation.id] = operation; });
        await this.deliver(operation);
        this.store.transaction(s => {
          if (s.operations[operation.id]!.status === 'applied' && s.records[key]!.generation === generation) {
            s.records[key]!.dirty = false;
          }
        });
        // CAS succeeded against the read snapshot; clear only that exact local generation.
        // A later remote human event will be discovered by webhook/replay and mark work again.
      }
      throw new Error('Drain exhausted round budget; work remains durable');
    } finally { this.running = false; }
  }
}
