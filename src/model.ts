import { randomUUID } from 'node:crypto';

export type Kind = 'Customer' | 'Contact';
export type Value = string | null;
export type Source = 'CRM' | 'PORTAL';
export interface Stamp { occurredAt: number; source: Source; eventId: string }
export interface Cell { value: Value; stamp: Stamp; actor: string }
export interface Event {
  eventId: string; recordId: string; objectType: Kind;
  occurredAt: string; changedBy: string;
  changedFields: Record<string, Value>;
  operationId?: string; sequence?: number; revision?: number;
}
export interface Operation {
  id: string; key: string; recordId: string; objectType: Kind;
  expectedRevision: number; cells: Record<string, Cell>;
  status: 'pending' | 'applied' | 'rejected';
}
export interface RecordState { fields: Record<string, Cell>; dirty: boolean; generation: number }
export interface State {
  records: Record<string, RecordState>;
  events: Record<string, { fingerprint: string; event: Event; echo: boolean }>;
  operations: Record<string, Operation>;
  cursor: number;
}
export const emptyState = (): State => ({ records: {}, events: {}, operations: {}, cursor: 0 });
export const keyOf = (kind: Kind, id: string): string => `${kind}:${id}`;
export const id = (): string => randomUUID();
export const fieldsFor: Record<Kind, readonly string[]> = {
  Customer: ['name', 'status', 'owner'],
  Contact: ['fullName', 'phone', 'email', 'city', 'owner', 'customerId'],
};
export function validateEvent(e: Event): void {
  if (!e || !fieldsFor[e.objectType] || !e.recordId || !e.eventId || !e.changedBy ||
      !Number.isFinite(Date.parse(e.occurredAt)) || !e.changedFields ||
      Object.getPrototypeOf(e.changedFields) !== Object.prototype ||
      Object.keys(e.changedFields).length === 0) throw new Error('Invalid event envelope');
  for (const [field, value] of Object.entries(e.changedFields)) {
    if (!fieldsFor[e.objectType].includes(field) || (value !== null && typeof value !== 'string')) {
      throw new Error(`Invalid field: ${field}`);
    }
  }
}
export function compare(a: Stamp, b: Stamp): number {
  if (a.occurredAt !== b.occurredAt) return a.occurredAt > b.occurredAt ? 1 : -1;
  if (a.source !== b.source) return a.source === 'PORTAL' ? 1 : -1;
  return a.eventId === b.eventId ? 0 : a.eventId > b.eventId ? 1 : -1;
}
export function rawFields(cells: Record<string, Cell>): Record<string, Value> {
  return Object.fromEntries(Object.entries(cells).map(([f, c]) => [f, c.value]));
}
function fingerprint(e: Event): string {
  // Transport sequence/revision can be absent on a direct webhook; identity is the original edit.
  return JSON.stringify([e.recordId, e.objectType, e.occurredAt, e.changedBy, e.operationId ?? null,
    Object.entries(e.changedFields).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)]);
}
export function ingest(state: State, e: Event, source: Source): 'duplicate' | 'echo' | 'applied' {
  validateEvent(e);
  const eventKey = `${source}:${e.eventId}`;
  const prior = state.events[eventKey];
  if (prior) {
    if (prior.fingerprint !== fingerprint(e)) throw new Error('Event ID reused with different contents');
    return 'duplicate';
  }
  const key = keyOf(e.objectType, e.recordId);
  const operation = source === 'CRM' && e.operationId ? state.operations[e.operationId] : undefined;
  // Exact correlation includes record and every field, not actor identity or matching one value.
  const echo = !!operation && operation.key === key &&
    JSON.stringify(Object.entries(rawFields(operation.cells)).sort()) ===
    JSON.stringify(Object.entries(e.changedFields).sort());
  if (e.operationId && !echo) throw new Error('Unknown or mismatched integration receipt');
  const record = state.records[key] ??= { fields: {}, dirty: false, generation: 0 };
  for (const [field, value] of Object.entries(e.changedFields)) {
    const cell: Cell = echo ? operation!.cells[field]! : {
      value, stamp: { occurredAt: Date.parse(e.occurredAt), source, eventId: e.eventId }, actor: e.changedBy,
    };
    const current = record.fields[field];
    if (!current || compare(cell.stamp, current.stamp) > 0) record.fields[field] = cell;
  }
  state.events[eventKey] = { fingerprint: fingerprint(e), event: structuredClone(e), echo };
  if (!echo) { record.dirty = true; record.generation++; }
  return echo ? 'echo' : 'applied';
}
