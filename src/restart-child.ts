import { SyncService } from './sync.js';
import { Limiter } from './limiter.js';

async function main(): Promise<void> {
  const [path, url] = process.argv.slice(2);
  if (!path || !url) throw new Error('Expected store path and fake CRM URL');
  const service = new SyncService(path, url, new Limiter(100));
  service.portalEdit('Contact', 'restart-contact', { city: 'Noida' }, 'finance.user@client.example');
  try { await service.drain(); throw new Error('Expected CRM outage'); }
  catch (e) {
    if (!(e instanceof Error) || !e.message.includes('503')) throw e;
  }
  console.log('Child: saved edit; CRM returned 503; pending work is on disk.');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
