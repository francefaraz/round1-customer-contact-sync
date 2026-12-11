import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { FakeCrm } from '../fake-crm.js';
import { SyncService } from '../sync.js';
import { Limiter } from '../limiter.js';
import { compare, keyOf, type Event, type Kind, type Value } from '../model.js';

const at = (second: number) => new Date(Date.UTC(2026, 10, 2, 11, 30, second)).toISOString();
function virtualLimiter(rate = 100): Limiter {
  let time = 0;
  return new Limiter(rate, () => time, async ms => { time += ms; });
}
async function fixture(): Promise<{ crm: FakeCrm; service: SyncService; path: string; url: string }> {
  const directory = mkdtempSync(join(tmpdir(), 'round1-sync-'));
  const crm = new FakeCrm(join(directory, 'crm.json'));
  const url = await crm.start();
  const path = join(directory, 'portal.json');
  return { crm, service: new SyncService(path, url, virtualLimiter(), 2), path, url };
}
const value = (service: SyncService, field: string, recordId = 'c1', kind: Kind = 'Contact') =>
  service.snapshot().records[keyOf(kind, recordId)]?.fields[field]?.value;
const event = (eventId: string, second: number, changedFields: Record<string, Value>): Event => ({
  eventId, recordId: 'c1', objectType: 'Contact', occurredAt: at(second),
  changedBy: 'sales.user@client.example', changedFields,
});

test('duplicate is idempotent; mutated duplicate aborts the entire transaction', async () => {
  const f = await fixture();
  try {
    const e = event('dup', 1, { phone: '111' });
    assert.equal(f.service.webhook(e), 'applied');
    const before = f.service.snapshot();
    assert.equal(f.service.webhook(e), 'duplicate');
    assert.deepEqual(f.service.snapshot(), before);
    assert.throws(() => f.service.webhook({ ...e, changedFields: { phone: '222' } }), /reused/);
    assert.deepEqual(f.service.snapshot(), before);
  } finally { await f.crm.stop(); }
});

test('older event cannot revert a newer field; unrelated older field still survives', async () => {
  const f = await fixture();
  try {
    f.service.webhook(event('new-phone', 20, { phone: 'new' }));
    f.service.webhook(event('older', 10, { phone: 'old', city: 'Noida' }));
    assert.equal(value(f.service, 'phone'), 'new'); assert.equal(value(f.service, 'city'), 'Noida');
    assert.equal(Object.keys(f.service.snapshot().events).length, 2);
    assert.equal(f.service.snapshot().events['CRM:older']!.event.changedFields.phone, 'old');
  } finally { await f.crm.stop(); }
});

test('opposite-side fields merge; same-field losers and same-side edits remain in history', async () => {
  const f = await fixture();
  try {
    const e = f.crm.humanEdit('Contact', 'c1', { phone: 'sales-phone' }, at(10));
    f.service.webhook(e);
    f.service.portalEdit('Contact', 'c1', { city: 'Noida', phone: 'finance-phone' }, 'finance', at(20), 'p1');
    f.service.portalEdit('Contact', 'c1', { city: 'Delhi' }, 'finance-two', at(21), 'p2');
    await f.service.drain();
    const remote = f.crm.store.read().records['Contact:c1']!;
    assert.deepEqual(remote.fields, { phone: 'finance-phone', city: 'Delhi' });
    assert.equal(value(f.service, 'phone'), 'finance-phone');
    assert.equal(f.service.snapshot().events['CRM:' + e.eventId]!.event.changedFields.phone, 'sales-phone');
    assert.equal(f.service.snapshot().events['PORTAL:p1']!.event.changedFields.city, 'Noida');
  } finally { await f.crm.stop(); }
});

test('echo is correlated exactly and late delivery cannot elevate an older portal edit', async () => {
  const f = await fixture();
  try {
    f.service.portalEdit('Contact', 'c1', { phone: 'old-portal' }, 'finance', at(10));
    await f.service.drain();
    const op = Object.values(f.service.snapshot().operations)[0]!;
    const originalEcho = f.crm.store.read().log.find(e => e.operationId === op.id)!;
    const writesBefore = f.crm.requests.filter(r => r.method === 'PATCH').length;
    const lateEcho = { ...originalEcho, eventId: 'echo-redelivered-under-new-native-id' };
    assert.equal(f.service.webhook(lateEcho), 'echo');
    assert.equal(f.service.snapshot().records['Contact:c1']!.dirty, false);
    f.service.webhook(event('new-human', 20, { phone: 'new-human' }));
    f.service.webhook({ ...originalEcho, eventId: 'another-late-echo' });
    assert.equal(value(f.service, 'phone'), 'new-human');
    assert.equal(f.crm.requests.filter(r => r.method === 'PATCH').length, writesBefore);
    assert.throws(() => f.service.webhook({ ...originalEcho, eventId: 'bad-echo', changedFields: { phone: 'forged' } }), /mismatched/);
  } finally { await f.crm.stop(); }
});

test('CRM-only event causes no bounce PATCH when remote state already agrees', async () => {
  const f = await fixture();
  try {
    f.service.webhook(f.crm.humanEdit('Contact', 'c1', { city: 'Noida' }, at(1)));
    await f.service.drain();
    assert.equal(f.crm.requests.filter(r => r.method === 'PATCH').length, 0);
    assert.equal(f.service.snapshot().records['Contact:c1']!.dirty, false);
  } finally { await f.crm.stop(); }
});

test('conditional write rejects a race, recovers unseen human history, then converges', async () => {
  const f = await fixture();
  try {
    f.service.portalEdit('Contact', 'c1', { phone: 'portal', city: 'Noida' }, 'finance', at(20));
    f.crm.beforeWrite = () => { f.crm.humanEdit('Contact', 'c1', { phone: 'new-sales' }, at(30)); };
    await f.service.drain();
    assert.ok(f.crm.requests.some(r => r.status === 412));
    assert.equal(value(f.service, 'phone'), 'new-sales');
    assert.deepEqual(f.crm.store.read().records['Contact:c1']!.fields, { phone: 'new-sales', city: 'Noida' });
    assert.ok(Object.values(f.service.snapshot().events).some(e => e.event.changedFields.phone === 'new-sales'));
  } finally { await f.crm.stop(); }
});

test('lost response retries the same immutable operation exactly once at the CRM', async () => {
  const f = await fixture();
  try {
    f.service.portalEdit('Contact', 'c1', { city: 'Noida' }, 'finance', at(10));
    f.crm.dropWriteResponseOnce = true;
    await assert.rejects(f.service.drain());
    const op = Object.values(f.service.snapshot().operations)[0]!;
    assert.equal(op.status, 'pending');
    const restart = new SyncService(f.path, f.url, virtualLimiter());
    await restart.drain();
    assert.equal(f.crm.store.read().log.filter(e => e.operationId === op.id).length, 1);
    assert.equal(restart.snapshot().operations[op.id]!.status, 'applied');
    assert.equal(Object.keys(restart.snapshot().operations).length, 1);
  } finally { await f.crm.stop(); }
});

test('a portal edit while a write is in flight keeps the newer generation pending', async () => {
  const f = await fixture();
  try {
    f.service.portalEdit('Contact', 'c1', { city: 'Noida' }, 'finance', at(10));
    f.crm.beforeWrite = () => {
      f.service.portalEdit('Contact', 'c1', { city: 'Delhi' }, 'finance-two', at(20));
    };
    await f.service.drain();
    assert.equal(f.crm.store.read().records['Contact:c1']!.fields.city, 'Delhi');
    assert.equal(value(f.service, 'city'), 'Delhi');
    assert.equal(f.service.snapshot().records['Contact:c1']!.dirty, false);
    assert.equal(Object.values(f.service.snapshot().operations).length, 2);
  } finally { await f.crm.stop(); }
});

test('outage replay recovers every intermediate edit; cursor and audit persist across reload', async () => {
  const f = await fixture();
  try {
    f.crm.down = true;
    const first = f.crm.humanEdit('Contact', 'c1', { phone: 'one' }, at(1), 'sales-one');
    const second = f.crm.humanEdit('Contact', 'c1', { phone: 'two' }, at(2), 'sales-two');
    const third = f.crm.humanEdit('Contact', 'c1', { phone: 'three' }, at(3), 'sales-three');
    f.service.portalEdit('Contact', 'c1', { city: 'Noida' }, 'finance', at(4));
    await assert.rejects(f.service.drain(), /503/);
    f.crm.down = false;
    await f.service.drain();
    for (const e of [first, second, third]) assert.ok(f.service.snapshot().events['CRM:' + e.eventId]);
    assert.equal(value(f.service, 'phone'), 'three');
    const reloaded = new SyncService(f.path, f.url, virtualLimiter(), 2);
    assert.deepEqual(reloaded.snapshot(), f.service.snapshot());
    const count = Object.keys(reloaded.snapshot().events).length;
    await reloaded.replay();
    assert.equal(Object.keys(reloaded.snapshot().events).length, count);
    assert.equal(reloaded.snapshot().cursor, f.crm.store.read().log.length);
  } finally { await f.crm.stop(); }
});

test('pending work survives real child process exit and another failed attempt while CRM stays down', async () => {
  const f = await fixture();
  try {
    f.crm.down = true;
    const child = spawn(process.execPath, [resolve('dist/restart-child.js'), f.path, f.url], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = ''; child.stdout.on('data', d => { output += d; }); child.stderr.on('data', d => { output += d; });
    const exit = await new Promise<number | null>((resolveExit, reject) => {
      child.on('error', reject); child.on('exit', resolveExit);
    });
    assert.equal(exit, 0, output);
    const persisted = JSON.parse(readFileSync(f.path, 'utf8'));
    assert.equal(persisted.records['Contact:restart-contact'].dirty, true);
    const restarted = new SyncService(f.path, f.url, virtualLimiter());
    await assert.rejects(restarted.drain(), /503/);
    assert.equal(value(restarted, 'city', 'restart-contact'), 'Noida');
    f.crm.down = false; await restarted.drain();
    assert.equal(f.crm.store.read().records['Contact:restart-contact']!.fields.city, 'Noida');
  } finally { await f.crm.stop(); }
});

test('429 keeps work; Retry-After delays all later requests through the shared limiter', async () => {
  const f = await fixture();
  try {
    f.service.portalEdit('Contact', 'c1', { city: 'Noida' }, 'finance', at(1));
    f.crm.throttleOnce = true;
    await assert.rejects(f.service.drain(), /429/);
    assert.equal(f.service.snapshot().records['Contact:c1']!.dirty, true);
    await f.service.drain();
    const starts = f.service.limiter.starts;
    assert.ok(starts[1]! - starts[0]! >= 1000);
  } finally { await f.crm.stop(); }
});

test('shared limiter enforces rolling-second cap with concurrent callers and restart grace', async () => {
  for (const cap of [1, 3, 10, 100]) {
    const limiter = virtualLimiter(cap);
    await Promise.all(Array.from({ length: 210 }, () => limiter.slot()));
    assert.ok(limiter.starts[0]! >= 1000);
    for (const t of limiter.starts) {
      assert.ok(limiter.starts.filter(s => s >= t && s < t + 1000).length <= cap);
    }
  }
  assert.throws(() => new Limiter(101)); assert.throws(() => new Limiter(0));
  assert.throws(() => new Limiter(0.5));
});

test('real HTTP request starts respect a lower demo cap', async () => {
  const f = await fixture();
  try {
    const service = new SyncService(f.path, f.url, new Limiter(4));
    service.portalEdit('Customer', 'customer-1', { name: 'Acme', status: 'active', owner: 'sales-owner' }, 'finance');
    service.portalEdit('Contact', 'contact-1', { fullName: 'Asha', customerId: 'customer-1', email: null }, 'finance');
    await service.drain();
    const starts = service.limiter.starts;
    for (const t of starts) assert.ok(starts.filter(s => s >= t && s < t + 1000).length <= 4);
    assert.equal(f.crm.store.read().records['Customer:customer-1']!.fields.name, 'Acme');
    assert.equal(f.crm.store.read().records['Contact:contact-1']!.fields.email, null);
  } finally { await f.crm.stop(); }
});

test('ties have a total deterministic order; null clears; invalid fields do not persist', async () => {
  const f = await fixture();
  try {
    const crm = { occurredAt: 100, source: 'CRM' as const, eventId: 'z' };
    const portal = { ...crm, source: 'PORTAL' as const, eventId: 'a' };
    assert.ok(compare(portal, crm) > 0);
    assert.ok(compare({ ...crm, eventId: 'b' }, { ...crm, eventId: 'a' }) > 0);
    f.service.webhook(event('phone', 1, { phone: '111', city: 'Noida' }));
    f.service.webhook(event('clear', 2, { phone: null }));
    assert.equal(value(f.service, 'phone'), null); assert.equal(value(f.service, 'city'), 'Noida');
    const before = f.service.snapshot();
    assert.throws(() => f.service.webhook(event('invalid', 3, { password: 'no' })), /Invalid field/);
    assert.deepEqual(f.service.snapshot(), before);
  } finally { await f.crm.stop(); }
});
