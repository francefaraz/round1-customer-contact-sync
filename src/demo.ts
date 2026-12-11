import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { FakeCrm } from './fake-crm.js';
import { SyncService } from './sync.js';
import { Limiter } from './limiter.js';

async function main(): Promise<void> {
  const path = mkdtempSync(join(tmpdir(), 'round1-demo-'));
  const crm = new FakeCrm(join(path, 'crm.json'));
  const url = await crm.start();
  const storePath = join(path, 'portal.json');
  const service = new SyncService(storePath, url, new Limiter(8));
  const time = (s: number) => new Date(Date.UTC(2026, 10, 2, 11, 30, s)).toISOString();
  try {
    console.log('Round 1: fake CRM over HTTP; file-backed portal transactions.');
    console.log('Demo cap: 8 requests/s, including reads and failed calls.');
    console.log(`Inspect durable state after the demo: ${path}`);
    const old = crm.humanEdit('Contact', 'c1', { phone: 'old-phone', city: 'Noida' }, time(1));
    const newer = crm.humanEdit('Contact', 'c1', { phone: 'new-phone' }, time(2));
    service.webhook(newer); service.webhook(old);
    assert.equal(service.snapshot().records['Contact:c1']!.fields.phone!.value, 'new-phone');
    assert.equal(service.snapshot().records['Contact:c1']!.fields.city!.value, 'Noida');
    console.log('PASS older event: newer phone survives; older unrelated city is preserved.');
    assert.equal(service.webhook(old), 'duplicate');
    assert.equal(Object.keys(service.snapshot().events).length, 2);
    console.log('PASS duplicate: one logical audit event, no duplicate change.');
    service.portalEdit('Contact', 'c1', { city: 'Delhi' }, 'finance.user@client.example', time(3));
    await service.drain();
    const op = Object.values(service.snapshot().operations)[0]!;
    const echo = crm.store.read().log.find(e => e.operationId === op.id)!;
    const writes = crm.requests.filter(r => r.method === 'PATCH').length;
    service.webhook(echo); await service.drain();
    assert.equal(crm.requests.filter(r => r.method === 'PATCH').length, writes);
    console.log('PASS loop: integration echo adds no Salesforce write.');

    crm.down = true;
    const child = spawn(process.execPath, [resolve('dist/restart-child.js'), storePath, url], { stdio: ['ignore', 'pipe', 'pipe'] });
    let childOutput = ''; child.stdout.on('data', d => { childOutput += d; }); child.stderr.on('data', d => { childOutput += d; });
    const code = await new Promise<number | null>((resolveExit, reject) => {
      child.on('error', reject); child.on('exit', resolveExit);
    });
    assert.equal(code, 0, childOutput); console.log(childOutput.trim());
    // Child has exited. New service loads only the on-disk state while CRM remains down.
    const restarted = new SyncService(storePath, url, new Limiter(8));
    await assert.rejects(restarted.drain(), /503/);
    assert.equal(restarted.snapshot().records['Contact:restart-contact']!.dirty, true);
    console.log('PASS restart while down: pending edit still present after process exit.');
    crm.humanEdit('Contact', 'c1', { phone: 'outage-intermediate' }, time(4), 'sales-one');
    const missed = crm.humanEdit('Contact', 'c1', { phone: 'outage-latest' }, time(5), 'sales-two');
    crm.down = false; await restarted.drain();
    assert.ok(restarted.snapshot().events['CRM:' + missed.eventId]);
    assert.ok(Object.values(restarted.snapshot().events).some(e => e.event.changedFields.phone === 'outage-intermediate'));
    assert.equal(crm.store.read().records['Contact:restart-contact']!.fields.city, 'Noida');
    console.log('PASS recovery: replay restored both missed edits and delivered pending city.');
    for (const limiter of [service.limiter, restarted.limiter]) {
      for (const t of limiter.starts) assert.ok(limiter.starts.filter(s => s >= t && s < t + 1000).length <= 8);
    }
    console.log('PASS rate limit: every request used the shared paced dispatcher.');
    console.log('All demo checks passed. Run npm test for CAS, lost-response, 429 and other checks.');
  } finally { await crm.stop(); }
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
