// خط أساس السرعة للكود الحالي. الاستخدام: node tests/perf/baseline.mjs [S M L]
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { barcodeOf, idOf, SIZES } from './generate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, 'results');
const LIMIT_MS = 10 * 60_000;
const sizes = process.argv.slice(2).length ? process.argv.slice(2) : ['S', 'M', 'L'];
const agent = new http.Agent({ keepAlive: true, maxSockets: 32 });
let keySeq = 0;
let ipSeq = 0; // عميل مختلف لكل طلب: يحاكي كثرة الأجهزة ولا يعطّل rate limit في الكود

function call(port, token, method, url, body, key) {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const req = http.request({ host: '127.0.0.1', port, path: url, method, agent: method === 'GET' ? agent : false, headers: {
      'X-Forwarded-For': `10.${(ipSeq += 1) >> 16 & 255}.${ipSeq >> 8 & 255}.${ipSeq & 255}`, Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'Idempotency-Key': key } : {}) } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ ms: performance.now() - t0, status: res.statusCode, buf: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.setTimeout(120_000, () => req.destroy(new Error('REQUEST_TIMEOUT_120S')));
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}
function stats(list) {
  const a = [...list].sort((x, y) => x - y);
  const q = (p) => (a.length ? Math.round(a[Math.min(a.length - 1, Math.ceil(p * a.length) - 1)] * 10) / 10 : null);
  return { n: a.length, p50: q(0.5), p95: q(0.95), ...(a.length >= 100 ? { p99: q(0.99) } : {}) };
}
async function sample(fn, n = 200, warm = 20) {
  const ok = []; const bad = {};
  const run = async (rec) => { const r = await fn(); if (r.status >= 200 && r.status < 300) { if (rec) ok.push(r.ms); } else { const k = `${r.status} ${r.buf.toString().slice(0, 120)}`; bad[k] = (bad[k] || 0) + 1; } return r.ms; };
  const first = await run(false);
  const slow = first > 2000;
  for (let i = 1; i < (slow ? 2 : warm); i += 1) await run(false);
  for (let i = 0; i < (slow ? 10 : first > 200 ? 30 : n); i += 1) await run(true);
  return { ...stats(ok), ...(Object.keys(bad).length ? { failed: bad } : {}) };
}

async function runSize(size) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qayd-perf-'));
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
    STORAGE_MODE: 'local', NODE_ENV: 'test', TRUST_PROXY: 'true', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', GEMINI_API_KEY: '', OPENAI_API_KEY: '', SMTP_HOST: '' };
  const child = fork(path.join(HERE, 'server-child.mjs'), [size, dir], { env, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let err = ''; child.stderr.on('data', (c) => { err = (err + c).slice(-1500); });
  const died = new Promise((_, rej) => child.on('exit', (code, sig) => rej(new Error(`SERVER_EXIT code=${code} signal=${sig} :: ${err.slice(-400)}`))));
  died.catch(() => {});
  const timeout = new Promise((_, rej) => { setTimeout(() => rej(new Error('SIZE_TIMEOUT_10M')), LIMIT_MS).unref(); });
  const out = { size, ...SIZES[size], steps: {} };
  const ask = (m) => new Promise((r) => { const h = (x) => { if (x.reply === m) { child.off('message', h); r(x); } }; child.on('message', h); child.send(m); });
  const work = (async () => {
    const { port, big, small } = await new Promise((r) => child.once('message', r));
    out.stateMB = Math.round(big.stateMB * 10) / 10; out.generator = big.note;
    const S = out.steps; const g = (u, t = big.token) => call(port, t, 'GET', u);
    const first = await g('/api/project/state');
    S.firstLoad = { ms: Math.round(first.ms), status: first.status, rawMB: +(first.buf.length / 1048576).toFixed(2), gzipMB: +(zlib.gzipSync(first.buf).length / 1048576).toFixed(2) };
    S.projectState = await sample(() => g('/api/project/state'));
    S.invoicesPage1 = await sample(() => g('/api/finance/invoices?page=1&limit=25'));
    S.invoicesLast = await sample(() => g(`/api/finance/invoices?page=${Math.ceil(SIZES[size].invoices / 25)}&limit=25`));
    S.barcode = await sample(() => g(`/api/barcodes/lookup?code=${barcodeOf(SIZES[size].variants - 1)}`));
    S.search = await sample(() => g(`/api/search?q=${encodeURIComponent('حذاء')}`));
    const items = Array.from({ length: 10 }, (_, k) => ({ productId: idOf(42, 'p', k), variantId: idOf(42, 'v', k * 10), qty: 1 }));
    const probe = await call(port, big.token, 'POST', '/api/pos/shifts/open', { openingCashLYD: 0 }, `sh-${keySeq += 1}`);
    S.planLimitProbe = { shiftOpen: probe.status, body: probe.status >= 300 ? probe.buf.toString().slice(0, 200) : 'ok' };
    let shift = probe;
    if (probe.status >= 300) { await ask('lift-limits'); shift = await call(port, big.token, 'POST', '/api/pos/shifts/open', { openingCashLYD: 0 }, `sh-${keySeq += 1}`); }
    const shiftId = JSON.parse(shift.buf).shift?.id;
    const sale = (sid, tok) => call(port, tok, 'POST', '/api/pos/checkout', { shiftId: sid, items, payments: [{ method: 'cash', amount: 100 }] }, `pos-${keySeq += 1}`);
    const natural = await sale(shiftId, big.token);
    S.planLimitProbe.checkout = natural.status; if (natural.status >= 300) S.planLimitProbe.checkoutBody = natural.buf.toString().slice(0, 200);
    await ask('lift-limits'); await ask('reset-eld');
    S.checkout10 = await sample(() => sale(shiftId, big.token));
    S.checkoutEventLoop = await ask('reset-eld');
    const file = fs.readdirSync(path.join(dir, 'tenants')).map((f) => fs.statSync(path.join(dir, 'tenants', f)).size);
    S.bytesWrittenPerSaleMB = +(Math.max(...file) / 1048576).toFixed(2);
    const t0 = performance.now();
    const conc = await Promise.all(Array.from({ length: 10 }, () => sale(shiftId, big.token)));
    const el = performance.now() - t0;
    S.concurrent10 = { ok: conc.filter((r) => r.status < 300).length, failed: conc.filter((r) => r.status >= 300).length, perSec: +(10_000 / el).toFixed(2), ...stats(conc.map((r) => r.ms)) };
    S.neighborIdle = await sample(() => g('/api/finance/invoices?limit=25', small.token), 50, 10);
    let go = true; let hits = 0;
    const load = (async () => { while (go) { const r = await sale(shiftId, big.token); if (r.status < 300) hits += 1; else await new Promise((x) => setTimeout(x, 50)); } })();
    const nb = []; const tEnd = performance.now() + 8000;
    while (performance.now() < tEnd || nb.length < 3) { const r = await g('/api/finance/invoices?limit=25', small.token); if (r.status < 300) nb.push(r.ms); await new Promise((r) => setTimeout(r, 20)); }
    go = false; await load;
    S.neighborUnderLoad = { ...stats(nb), bigSalesDuring: hits };
    out.process = await ask('exit').catch(() => null);
  })();
  try { await Promise.race([work, died, timeout]); } catch (e) {
    out.error = e.message;
    // انقطاع الاتصال قد يسبق خبر موت الخادم: انتظر السبب الحقيقي
    await Promise.race([died.catch((d) => { out.error = `${e.message} <- ${d.message}`; }), new Promise((r) => setTimeout(r, 5000))]);
  }
  work.catch(() => {});
  child.kill('SIGKILL');
  await new Promise((r) => { if (child.exitCode !== null || child.signalCode) r(); else child.once('exit', r); });
  if (path.basename(dir).startsWith('qayd-perf-')) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  return out;
}

const results = [];
for (const s of sizes) { const r = await runSize(s); results.push(r); console.log(JSON.stringify(r)); }
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, `baseline-${process.env.RUN_TAG || 'run'}.json`), JSON.stringify({
  node: process.version, cpu: os.cpus()[0].model.trim(), cores: os.cpus().length, ramGB: Math.round(os.totalmem() / 2 ** 30), results }, null, 1));
process.exit(0);
