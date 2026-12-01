// npm run perf:auth2 — دخول بكلفة Argon2 الحقيقية. الخادم عملية منفصلة عن العملاء (R3-02 §11).
import { fork } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

if (process.argv[2] === 'server') {
  const { startApp } = await import('./app.mjs');
  const app = await startApp({ cheap: false, max: 20 });
  for (let i = 0; i < 20; i += 1) { const c = await app.user(`perf${i}@x.test`); await app.member(c.id, 1); }
  const base = process.memoryUsage().rss;
  let peak = base;
  setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 5);
  process.on('message', async (m) => {
    if (m === 'reset') { await app.resetThrottle(); process.send({ done: true }); }
    if (m === 'rss') { process.send({ rss: (peak - base) / 1e6 }); }
    if (m === 'exit') process.exit(0);
  });
  process.send({ port: app.port });
} else {
  const child = fork(fileURLToPath(import.meta.url), ['server'], { stdio: 'inherit' });
  const ask = (m) => new Promise((resolve) => { child.once('message', resolve); if (m) child.send(m); });
  const { port } = await ask();
  const { Client, ORIGIN, PW } = await import('./app.mjs');
  const { ID } = await import('./harness.mjs');
  const pct = (a, q) => +[...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))].toFixed(2);
  const timed = async (fn) => { const s = performance.now(); await fn(); return performance.now() - s; };
  if (!ORIGIN) throw new Error('origin');

  const login = async (i) => { const c = new Client(port); const r = await c.login(`perf${i % 20}@x.test`, PW); if (r.status !== 200) throw new Error(`login ${r.status}`); return c; };
  for (let i = 0; i < 10; i += 1) await login(i);
  await ask('reset');
  const single = [];
  for (let i = 0; i < 100; i += 1) single.push(await timed(() => login(i)));
  await ask('reset');
  const batches = [];
  for (let r = 0; r < 10; r += 1) batches.push(await timed(() => Promise.all(Array.from({ length: 16 }, (_, i) => login(i)))));

  const c = await login(0);
  const get = async () => { const r = await c.get(`/companies/${ID.company(1)}`); if (r.status !== 200) throw new Error(`get ${r.status}`); };
  for (let i = 0; i < 200; i += 1) await get();
  const rounds = [];
  for (let r = 0; r < 3; r += 1) {
    const quiet = [];
    for (let i = 0; i < 300; i += 1) quiet.push(await timed(get));
    await ask('reset');
    let done = false;
    const flood = Promise.all(Array.from({ length: 50 }, (_, i) => new Client(port).login(`ghost${r}_${i}@x.test`, 'wrong wrong wrong'))).then((x) => { done = true; return x; });
    const busy = [];
    while (!done) busy.push(await timed(get));
    const st = (await flood).map((x) => x.status);
    rounds.push({ quietP50: pct(quiet, 0.5), quietP95: pct(quiet, 0.95), busyP50: pct(busy, 0.5), busyP95: pct(busy, 0.95), n: busy.length, statuses: [...new Set(st)].join() });
  }
  const { rss } = await ask('rss');
  const out = { singleLoginMs: { p50: pct(single, 0.5), p95: pct(single, 0.95) }, sixteenLoginsMs: { p50: pct(batches, 0.5), max: pct(batches, 1) }, requestDuring50Logins: rounds, serverRssPlusMB: +rss.toFixed(0) };
  out.targets = { singleP95le250: out.singleLoginMs.p95 <= 250, sixteenLe1000: out.sixteenLoginsMs.max <= 1000, rssLe60: rss <= 60, busyP95le120pct: rounds.every((x) => x.busyP95 <= x.quietP95 * 1.2) };
  console.log(JSON.stringify(out, null, 2));
  child.send('exit');
  process.exit(Object.values(out.targets).every(Boolean) ? 0 : 1);
}
