import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { withCompanyContext } from '../../server/v2/db/context.js';
import { connect, ID, token } from './harness.mjs';
import { legacyUser, must, PW, PW2, startApp } from './app.mjs';

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const pct = (a, q) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * q))];

test('S6 1000 محاولة موزعة ⇒ إبطاء وتنبيه واحد بلا قفل، وصاحب المتصفح يدخل', async () => {
  const app = await startApp({ config: { trustedProxies: 1 } });
  const owner = await app.user('victim@x.test');
  const spread = (i) => app.client({ ip: `10.${i % 250}.${Math.floor(i / 250)}.7` });
  let allowed = 0;
  let slowed = 0;
  const round = async (from, n) => {
    for (let i = from; i < from + n; i += 50) {
      const rs = await Promise.all(Array.from({ length: 50 }, (_, j) => spread(i + j).login('victim@x.test', 'wrong wrong wrong')));
      for (const r of rs) { if (r.status === 401) allowed += 1; else { assert.equal(r.status, 429); assert.ok(Number(r.headers['retry-after']) >= 1); slowed += 1; } }
    }
  };
  await round(0, 1000);
  assert.ok(allowed <= 12, `allowed ${allowed}`);
  assert.equal(allowed + slowed, 1000);
  // أثناء الإغراق: المتصفح المعروف يدخل، والغريب بكلمة صحيحة ينتظر لا يُقفل
  must(await owner.post('/auth/logout'), 200);
  assert.ok(owner.jar['__Host-qd']);
  must(await owner.login('victim@x.test'), 200);
  await app.su.query("UPDATE app.auth_throttle SET next_allowed_at = now() + interval '30 seconds' WHERE kind = 'account'");
  must(await app.client({ ip: '10.9.9.9' }).login('victim@x.test'), 429);
  await app.su.query("UPDATE app.auth_throttle SET next_allowed_at = now() WHERE kind = 'account'");
  must(await app.client({ ip: '10.9.9.9' }).login('victim@x.test'), 200);
  // كوكي مستخدم آخر لا يعطي تجاوزاً، والمتصفح المعروف نفسه محدود
  const stranger = await app.user('stranger@x.test');
  const thief = app.client({ ip: '10.8.8.8' });
  thief.jar['__Host-qd'] = stranger.jar['__Host-qd'];
  await app.su.query("INSERT INTO app.auth_throttle SELECT 'account', $1, 9, now(), now() + interval '30 seconds' ON CONFLICT (kind, key_hash) DO UPDATE SET next_allowed_at = excluded.next_allowed_at", [app.service.accountKey('victim@x.test')]);
  must(await thief.login('victim@x.test'), 429); // حتى بالكلمة الصحيحة
  await app.su.query("UPDATE app.auth_throttle SET failures = 0, next_allowed_at = now() WHERE kind = 'account'");
  const codes = [];
  for (let i = 0; i < 8; i += 1) codes.push((await thief.login('victim@x.test', 'wrong wrong wrong')).status);
  assert.deepEqual(codes.filter((x) => x === 401).length <= 6 && codes.includes(429), true, codes.join());
  const own = [];
  for (let i = 0; i < 8; i += 1) own.push((await owner.login('victim@x.test', 'wrong wrong wrong')).status);
  assert.ok(own.includes(429));
  // السقف 60 ثانية والتنبيه مرة واحدة
  await app.su.query("UPDATE app.auth_throttle SET failures = 19, next_allowed_at = now(), alerted_at = NULL WHERE kind = 'account'");
  for (let i = 0; i < 4; i += 1) {
    must(await app.client({ ip: `10.7.7.${i}` }).login('victim@x.test', 'wrong wrong wrong'), 401);
    const w = (await app.su.query("SELECT max(extract(epoch FROM next_allowed_at - clock_timestamp())) AS w FROM app.auth_throttle WHERE kind = 'account' AND failures >= 20")).rows[0].w;
    assert.ok(Number(w) > 55 && Number(w) <= 60, `${w}`);
    await app.su.query("UPDATE app.auth_throttle SET next_allowed_at = now() WHERE kind = 'account'");
  }
  assert.equal((await app.mails('victim@x.test')).filter((m) => m.subject === 'محاولات دخول كثيرة').length, 1);
});

test('S7 100 طلب متزامن لا تتجاوز المسموح، وحد العنوان يعمل', async () => {
  const app = await startApp();
  await app.user('burst@x.test');
  const rs = await Promise.all(Array.from({ length: 100 }, () => app.client().login('burst@x.test', 'wrong wrong wrong')));
  assert.equal(rs.filter((r) => r.status === 401).length, 5);
  assert.equal(rs.filter((r) => r.status === 429).length, 95);
  await app.resetThrottle();
  // حجز ونجاح متشابكان للحساب والعنوان نفسيهما: ترتيب أقفال واحد، لا deadlock
  const cred = (await app.su.query("SELECT c.* FROM app.password_credentials c JOIN app.user_identities i USING (user_id) WHERE i.subject = 'burst@x.test'")).rows[0];
  const derived = await app.service.hasher.derive(PW, { scheme: 'argon2id', salt: cred.salt, memory: cred.memory_kib, passes: cred.passes, parallelism: cred.parallelism, kid: cred.pepper_kid });
  const [ak, ik] = [app.service.accountKey('burst@x.test'), app.service.ipKey('9.9.9.9')];
  const workers = await Promise.all(Array.from({ length: 6 }, () => connect(app.name, 'qayd_app')));
  let oks = 0;
  await Promise.all(workers.map(async (w, k) => {
    for (let n = 0; n < 150; n += 1) {
      if (k % 2) await w.query('SELECT * FROM app.auth_reserve($1, $2, $3, NULL)', ['burst@x.test', ak, ik]);
      else {
        const { ok } = (await w.query('SELECT ok FROM app.auth_complete($1, $2, $3, $4, NULL, $5, NULL, NULL)', ['burst@x.test', derived, ak, ik, crypto.randomBytes(32)])).rows[0];
        if (ok) oks += 1;
      }
    }
  }));
  assert.equal(oks, 450);
  await app.resetThrottle();
  // عنوان واحد على حسابات كثيرة
  const many = [];
  for (let i = 0; i < 110; i += 10) many.push(...await Promise.all(Array.from({ length: 10 }, (_, j) => app.client().login(`n${i + j}@x.test`, 'wrong wrong wrong'))));
  assert.equal(many.filter((r) => r.status === 401).length, 100);
  assert.equal(many.filter((r) => r.status === 429).length, 10);
  // طابور KDF الممتلئ: 503 لا انتظار مفتوح
  const small = await startApp({ config: { kdfConcurrency: 1, kdfQueue: 2 }, cheap: false });
  const busy = await Promise.all(Array.from({ length: 12 }, (_, i) => small.client().login(`q${i}@x.test`, 'wrong wrong wrong')));
  assert.ok(busy.filter((r) => r.status === 503 && r.headers['retry-after'] === '2').length >= 5, busy.map((r) => r.status).join());
  assert.ok(busy.filter((r) => r.status === 401).length >= 3);
  must(await small.client().login('q99@x.test', 'wrong wrong wrong'), 401); // تعافى
});

test('S8 زمن الدخول لا يميّز الموجود من غيره ولا القديم', async () => {
  const app = await startApp();
  await app.user('known@x.test');
  await legacyUser(app, 'legacy@x.test', 'legacy pass one');
  const emails = { known: 'known@x.test', unknown: 'nobody@x.test', legacy: 'legacy@x.test', known2: 'known@x.test' };
  const N = 500;
  const sample = async (targets, n, login) => {
    const t = Object.fromEntries(Object.keys(targets).map((k) => [k, []]));
    for (let i = 0; i < n; i += 1) {
      const order = Object.keys(targets).sort(() => Math.random() - 0.5);
      for (const k of order) {
        await app.resetThrottle();
        const s = performance.now();
        await login(targets[k]);
        t[k].push(performance.now() - s);
      }
    }
    return t;
  };
  const real = (email) => app.service.login({ email, password: 'wrong wrong wrong', ip: '1.1.1.1', device: null, label: null }).catch((e) => assert.equal(e.code, 'AUTH_FAILED'));
  await sample(emails, 20, real);
  const t = await sample(emails, N, real);
  const m = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, median(v)]));
  const spread = median(t.known.map((x) => Math.abs(x - m.known)));
  const se = (1.2533 * 1.4826 * spread) / Math.sqrt(N);
  const limit = Math.max(Math.abs(m.known - m.known2), 1, 4 * se);
  for (const k of ['unknown', 'legacy']) assert.ok(Math.abs(m.known - m[k]) <= limit, `${k}: ${JSON.stringify(m)} limit ${limit.toFixed(3)}`);
  // ضابط: لو تخطينا الحساب للمجهول لكشفه المقياس نفسه
  const leaky = await sample({ known: 'known@x.test', unknown: null }, 60, (email) => (email ? real(email) : Promise.resolve()));
  assert.ok(Math.abs(median(leaky.known) - median(leaky.unknown)) > limit);
});

test('S9 50 دخولاً متزامناً: السياق لا يتباطأ والذاكرة محدودة', async () => {
  const app = await startApp({ cheap: false, max: 16 });
  const probe = async (n) => {
    const t = [];
    for (let i = 0; i < n; i += 1) {
      const s = performance.now();
      await withCompanyContext(app.pool, { token: token('u1'), companyId: ID.company(1), readOnly: true }, (c) => c.query('SELECT 1'));
      t.push(performance.now() - s);
    }
    return t;
  };
  await probe(200);
  const base = pct(await probe(400), 0.95);
  const rss = process.memoryUsage().rss;
  let done = false;
  let peak = rss;
  const watch = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 5);
  // بلا عميل HTTP في العملية نفسها: ذاكرة الخادم لا ذاكرة الاختبار
  const flood = Promise.all(Array.from({ length: 50 }, (_, i) => app.service.login({ email: `f${i}@x.test`, password: 'wrong wrong wrong', ip: '1.2.3.4', device: null, label: null })
    .then(() => 200, (e) => e.code))).then((r) => { done = true; return r; });
  const during = [];
  while (!done) during.push(...await probe(5));
  const rs = await flood;
  clearInterval(watch);
  assert.deepEqual([...new Set(rs)], ['AUTH_FAILED']);
  const p95 = pct(during, 0.95);
  console.log(`S9 base p95 ${base.toFixed(2)}ms, during p95 ${p95.toFixed(2)}ms (n=${during.length}), rss +${((peak - rss) / 1e6).toFixed(0)}MB`);
  assert.ok((peak - rss) / 1e6 <= 60, `rss +${((peak - rss) / 1e6).toFixed(0)}MB`);
  assert.ok(app.service.hasher.active === 0 && app.service.hasher.waiting.length === 0);
  assert.ok(p95 <= 10, `p95 ${p95}`); // لا حجب؛ النسبة تُقاس بعمليات منفصلة في perf:auth2
});

test('S18 XFF المزوّر لا يغير الحد', async () => {
  for (const [trusted, forge] of [[0, (i) => `9.9.${i}.1`], [1, (i) => `9.9.${i}.1, 7.7.7.7`], [2, (i) => `9.9.${i}.1, 7.7.7.7, 8.8.8.8`]]) {
    const app = await startApp({ config: { trustedProxies: trusted } });
    const rs = [];
    for (let i = 0; i < 110; i += 10) rs.push(...await Promise.all(Array.from({ length: 10 }, (_, j) => app.client({ ip: forge(i + j) }).login(`x${i + j}@x.test`, 'wrong wrong wrong'))));
    assert.equal(rs.filter((r) => r.status === 401).length, 100, `trusted ${trusted}`);
    assert.equal((await app.su.query("SELECT count(*)::int AS n FROM app.auth_throttle WHERE kind = 'ip'")).rows[0].n, 1);
  }
  // ضابط: العنوان الحقيقي المختلف يُفصل، وIPv6 يُجمع بـ/64
  const app = await startApp({ config: { trustedProxies: 1 } });
  for (const ip of ['1.1.1.1', '2.2.2.2', '::ffff:1.1.1.1', '2001:db8:1:2::1', '2001:db8:1:2:ffff::9', '2001:db8:1:3::1', 'garbage']) await app.client({ ip }).login('k@x.test', 'wrong wrong wrong');
  assert.equal((await app.su.query("SELECT count(*)::int AS n FROM app.auth_throttle WHERE kind = 'ip'")).rows[0].n, 5);
});

test('S19 استعادة كلمة المرور', async () => {
  const app = await startApp();
  const c = await app.user('r@x.test');
  const second = app.client();
  must(await second.login('r@x.test'), 200);
  const shape = (r) => JSON.stringify([r.status, r.body, Object.keys(r.headers).sort()]);
  const known = await app.client().post('/auth/password/forgot', { email: 'r@x.test' });
  const unknown = await app.client().post('/auth/password/forgot', { email: 'none@x.test' });
  assert.equal(shape(known), shape(unknown));
  const first = await app.link('r@x.test', 'reset');
  assert.equal((await app.mails('none@x.test')).length, 0);
  await app.client().post('/auth/password/forgot', { email: 'r@x.test' });
  const latest = await app.link('r@x.test', 'reset');
  assert.notEqual(first, latest);
  must(await app.client().post('/auth/password/reset', { token: first, password: PW2 }), 400);
  await app.su.query("UPDATE app.email_tokens SET expires_at = now() - interval '1 second' WHERE purpose = 'reset'");
  must(await app.client().post('/auth/password/reset', { token: latest, password: PW2 }), 400);
  await app.su.query("UPDATE app.email_tokens SET expires_at = now() + interval '1 minute' WHERE purpose = 'reset'");
  for (let i = 0; i < 6; i += 1) await app.client().login('r@x.test', 'wrong wrong wrong'); // حساب مُبطَّأ
  const race = await Promise.all([PW2, 'نص ثالث مختلف تماما 5'].map((password) => app.client().post('/auth/password/reset', { token: latest, password })));
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 400]);
  const winner = race[0].status === 200 ? PW2 : 'نص ثالث مختلف تماما 5';
  for (const x of [c, second]) must(await x.get('/auth/me'), 401);
  assert.equal((await app.su.query('SELECT count(*)::int AS n FROM app.login_devices WHERE user_id = $1', [c.id])).rows[0].n, 0);
  must(await app.client().login('r@x.test', winner), 200); // والانتظار رُفع
  must(await app.client().login('r@x.test', PW), 401);
  assert.ok((await app.mails('r@x.test')).some((m) => m.subject === 'تغيّرت كلمة المرور'));
  await app.resetThrottle();
  await app.client().post('/auth/password/forgot', { email: 'r@x.test' });
  await app.mails();
  assert.equal((await app.su.query("SELECT extract(epoch FROM expires_at - created_at)::int AS s FROM app.email_tokens WHERE purpose = 'reset' AND used_at IS NULL")).rows[0].s, 900);
  // حد البريد صامت للعنوان، ومعلن للمصدر
  await app.resetThrottle();
  const n0 = (await app.mails('r@x.test')).length;
  for (let i = 0; i < 8; i += 1) must(await app.client().post('/auth/password/forgot', { email: 'r@x.test' }), 202);
  assert.equal((await app.mails('r@x.test')).length - n0, 5);
  let limited = 0;
  for (let i = 0; i < 30; i += 1) if ((await app.client().post('/auth/password/forgot', { email: `z${i}@x.test` })).status === 429) limited += 1;
  assert.equal(limited, 8);
});

test('S20 التسجيل: رد واحد، ولا حساب قبل البريد، وتسجيلان متزامنان', async () => {
  const app = await startApp();
  await app.user('dup@x.test');
  const shape = (r) => JSON.stringify([r.status, r.body, Object.keys(r.headers).sort()]);
  const a = await app.client().post('/auth/register', { email: 'dup@x.test' });
  const b = await app.client().post('/auth/register', { email: 'fresh@x.test' });
  assert.equal(shape(a), shape(b));
  assert.ok((await app.mails('dup@x.test')).some((m) => m.subject === 'لديك حساب في قيد' && !m.text.includes('#')));
  assert.equal((await app.su.query("SELECT count(*)::int AS n FROM app.user_identities WHERE subject = 'fresh@x.test'")).rows[0].n, 0);
  const t = await app.link('fresh@x.test', 'verify');
  const race = await Promise.all(Array.from({ length: 6 }, () => app.client().post('/auth/verify-email', { token: t, displayName: 'س', password: PW })));
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 400, 400, 400, 400, 400]);
  assert.equal((await app.su.query("SELECT count(*)::int AS n FROM app.user_identities WHERE subject = 'fresh@x.test'")).rows[0].n, 1);
  // البريد يُطبَّع: لا حسابان لبريد واحد
  must(await app.client().post('/auth/register', { email: '  FRESH@X.test ' }), 202);
  assert.ok((await app.mails('fresh@x.test')).some((m) => m.subject === 'لديك حساب في قيد'));
  for (const email of ['x', 'a@b', 'a b@c.d', 'a@b.c\r\nBcc: z@z.z', '<a@b.c>', '', null, 'a'.repeat(250) + '@x.test']) must(await app.client().post('/auth/register', { email }), 422);
  // فشل البريد لا يظهر في الرد
  app.mailer.fail = true;
  must(await app.client().post('/auth/register', { email: 'down@x.test' }), 202);
  await app.mails();
  assert.ok(app.logs.some((l) => l.event === 'background_failed' && l.code === 'ESMTP'));
});
