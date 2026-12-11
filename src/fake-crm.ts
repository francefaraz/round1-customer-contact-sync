import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { Store } from './store.js';
import { id, keyOf, rawFields, validateEvent, type Event, type Kind, type Operation, type Value } from './model.js';

export interface RemoteRecord { revision: number; fields: Record<string, Value> }
interface CrmState {
  records: Record<string, RemoteRecord>; log: Event[];
  receipts: Record<string, { fingerprint: string; event: Event }>;
}
export interface ChangePage { events: Event[]; highwater: number }
export class FakeCrm {
  readonly store: Store<CrmState>;
  down = false;
  throttleOnce = false;
  dropWriteResponseOnce = false;
  beforeWrite?: () => void;
  readonly requests: { at: number; method: string; path: string; status: number }[] = [];
  private server?: Server;
  constructor(path: string) {
    this.store = new Store(path, () => ({ records: {}, log: [], receipts: {} }));
  }
  humanEdit(kind: Kind, recordId: string, changedFields: Record<string, Value>,
    occurredAt = new Date().toISOString(), actor = 'sales.user@client.example'): Event {
    const event: Event = { eventId: id(), objectType: kind, recordId, occurredAt, changedBy: actor, changedFields };
    validateEvent(event);
    return this.store.transaction(s => {
      const record = s.records[keyOf(kind, recordId)] ??= { revision: 0, fields: {} };
      record.revision++;
      Object.assign(record.fields, changedFields);
      event.sequence = s.log.length + 1;
      event.revision = record.revision;
      s.log.push(event);
      return structuredClone(event);
    });
  }
  async start(): Promise<string> {
    this.server = createServer((req, res) => { void this.handle(req, res).catch(() => {
      if (!res.headersSent) this.send(res, 400, { error: 'Invalid request' }); else res.destroy();
    }); });
    await new Promise<void>(resolve => this.server!.listen(0, '127.0.0.1', resolve));
    const address = this.server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fake CRM port');
    return `http://127.0.0.1:${address.port}`;
  }
  async stop(): Promise<void> {
    if (!this.server) return;
    this.server.closeAllConnections();
    await new Promise<void>((resolve, reject) => this.server!.close(e => e ? reject(e) : resolve()));
    this.server = undefined;
  }
  private send(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  }
  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url!, 'http://localhost');
    const entry = { at: performance.now(), method: req.method!, path: url.pathname, status: 0 };
    this.requests.push(entry);
    res.on('finish', () => { entry.status = res.statusCode; });
    if (this.down) { this.send(res, 503, { error: 'CRM down' }); return; }
    if (this.throttleOnce) {
      this.throttleOnce = false;
      res.setHeader('Retry-After', '1');
      this.send(res, 429, { error: 'Slow down' }); return;
    }
    if (req.method === 'GET' && url.pathname === '/changes') {
      const after = Number(url.searchParams.get('after') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 1000);
      if (!Number.isInteger(after) || after < 0 || !Number.isInteger(limit) || limit < 1 || limit > 1000) {
        this.send(res, 400, { error: 'Invalid cursor/page size' }); return;
      }
      const s = this.store.read();
      this.send(res, 200, { events: s.log.slice(after, after + limit), highwater: s.log.length }); return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/record/')) {
      const key = decodeURIComponent(url.pathname.slice('/record/'.length));
      const s = this.store.read();
      this.send(res, 200, { ...(s.records[key] ?? { revision: 0, fields: {} }), highwater: s.log.length }); return;
    }
    if (req.method === 'PATCH' && url.pathname === '/records') {
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 65536) throw new Error('Body too large'); }
      const op = JSON.parse(body) as Operation;
      if (!op.id || op.key !== keyOf(op.objectType, op.recordId) || !Number.isInteger(op.expectedRevision)) {
        throw new Error('Invalid operation');
      }
      const event: Event = {
        eventId: id(), objectType: op.objectType, recordId: op.recordId,
        occurredAt: new Date().toISOString(), changedBy: 'integration@portal.example',
        changedFields: rawFields(op.cells), operationId: op.id,
      };
      validateEvent(event);
      const fingerprint = JSON.stringify([op.key, op.expectedRevision, event.changedFields]);
      const existing = this.store.read().receipts[op.id];
      if (existing) {
        this.send(res, existing.fingerprint === fingerprint ? 200 : 409, existing.event); return;
      }
      const hook = this.beforeWrite; this.beforeWrite = undefined; hook?.();
      const current = this.store.read().records[op.key];
      if ((current?.revision ?? 0) !== op.expectedRevision) {
        this.send(res, 412, { error: 'Revision changed' }); return;
      }
      const saved = this.store.transaction(s => {
        const record = s.records[op.key] ??= { revision: 0, fields: {} };
        record.revision++; Object.assign(record.fields, event.changedFields);
        event.revision = record.revision; event.sequence = s.log.length + 1;
        s.log.push(event); s.receipts[op.id] = { fingerprint, event };
        return event;
      });
      if (this.dropWriteResponseOnce) {
        this.dropWriteResponseOnce = false; res.destroy(); return;
      }
      this.send(res, 200, saved); return;
    }
    this.send(res, 404, { error: 'Unknown fake endpoint' });
  }
}
