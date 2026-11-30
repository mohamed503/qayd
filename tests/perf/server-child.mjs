// خادم القياس في عملية مستقلة: قرص مؤقت، بلا .env وبلا شبكة خارجية.
import http from 'node:http';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { DiskPersistenceAdapter } from '../../server/storage.js';
import { createAppServer } from '../../server/index.js';
import { migrateAndValidateState } from '../../src/core/migration.js';
import { generateState, stateSha } from './generate.mjs';

const [size, dir] = process.argv.slice(2);
const storage = new DiskPersistenceAdapter(dir);
const app = createAppServer({ storageAdapter: storage, authRateLimitMax: 1000 });
await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
const { port } = app.server.address();

function post(path, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'POST', agent: false, headers: { 'Content-Type': 'application/json' } }, (res) => {
      let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => resolve(JSON.parse(t)));
    });
    req.on('error', reject); req.end(JSON.stringify(body));
  });
}
async function makeTenant(tag, sz) {
  const reg = await post('/api/auth/register', { name: tag, email: `${tag}@perf.test`, password: 'perf-pass-123456', projectName: tag });
  const tid = reg.user.tenantId;
  for (const s of app.subs.subscriptions.values()) { s.plan = 'full'; s.status = 'active'; }
  const raw = generateState(sz);
  const t0 = performance.now();
  const migrated = migrateAndValidateState({ ...structuredClone(raw), tenantId: tid }, { tenantId: tid, ownerId: reg.user.id });
  const migrateMs = performance.now() - t0;
  const kept = migrated.menuItems[0]?.variants?.[0] || {};
  const note = {
    migrateMs, sha: stateSha(raw), invoicesKept: migrated.invoices.length, movementsKept: migrated.inventoryMovements.length,
    variantBarcodeKept: Boolean(kept.barcode), variantIdKept: kept.id === raw.menuItems[0].variants[0].id,
  };
  // المتغيرات تُحقن كما يخزنها المحرك الفعلي حتى تعمل مسارات الباركود وPOS
  migrated.menuItems = raw.menuItems;
  const prev = await storage.loadTenantState(tid);
  migrated.stateVersion = prev?.stateVersion;
  await storage.saveTenantState(tid, migrated);
  app.tenantStates.delete(tid);
  return { tid, token: reg.token, note, stateMB: Buffer.byteLength(JSON.stringify(migrated)) / 1048576 };
}

const big = await makeTenant('big', size);
const small = await makeTenant('small', 'S');
// حدود الباقات: تُقاس مرة بلا تدخل (limitProbe) ثم تُرفع حتى يُقاس زمن العملية نفسها
const origAssert = app.subs.assertPlanLimit.bind(app.subs);
let peakRss = 0; let peakHeap = 0;
setInterval(() => { const m = process.memoryUsage(); peakRss = Math.max(peakRss, m.rss); peakHeap = Math.max(peakHeap, m.heapUsed); }, 20).unref();
const eld = monitorEventLoopDelay({ resolution: 10 });
eld.enable();

process.on('message', (msg) => {
  if (msg === 'lift-limits') app.subs.assertPlanLimit = () => {};
  if (msg === 'restore-limits') app.subs.assertPlanLimit = origAssert;
  const m = { eldP99: eld.percentile(99) / 1e6, eldMax: eld.max / 1e6, peakRssMB: peakRss / 1048576, peakHeapMB: peakHeap / 1048576 };
  if (msg === 'reset-eld') eld.reset();
  process.send({ reply: msg, ...m });
  if (msg === 'exit') process.exit(0);
});
process.send({ ready: true, port, big, small });
