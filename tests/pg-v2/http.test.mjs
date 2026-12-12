import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ROUTES } from '../../server/v2/http/router.js';
import { sha256 } from '../../server/v2/auth/tokens.js';
import { ID, uid } from './harness.mjs';
import { codeFor, enableMfa, env, must, OPEN_CONTRACTS, ORIGIN, PW, PW2, startApp } from './app.mjs';

const company = (n) => `/companies/${ID.company(n)}`;
const WRITES = ROUTES.filter((r) => r.method !== 'GET');
const urlOf = (r) => r.path.replace(/\{\w+\}/g, () => crypto.randomUUID());
const SAMPLE = { email: 'fuzz@x.test', password: PW, token: crypto.randomBytes(32).toString('base64url'), displayName: 'س', code: '000000', recoveryCode: 'ABCDEFGHIJKLMNOP' };
const fieldsOf = (r) => r.schema.keys ?? Object.keys(r.schema); // حمولة الأوامر نفسها في C2
const bodyFor = (r) => Object.fromEntries(fieldsOf(r).map((k) => [k, SAMPLE[k]]));

test('S13 شركتان وتبويبان متشابكان عبر HTTP بلا تسرب', async () => {
  const app = await startApp({ max: 3 });
  const [a, b] = [await app.user('a13@x.test'), await app.user('b13@x.test')];
  await app.member(a.id, 1); await app.member(a.id, 2); await app.member(b.id, 2);
  const rs = await Promise.all(Array.from({ length: 200 }, (_, i) => {
    const [c, n] = [[a, 1], [a, 2], [b, 2], [b, 1]][i % 4];
    return c.get(company(n)).then((r) => [r, n, i % 4 === 3]);
  }));
  for (const [r, n, forbidden] of rs) {
    if (forbidden) assert.equal(must(r, 403).body.error, 'COMPANY_FORBIDDEN');
    else assert.equal(must(r, 200).body.id, ID.company(n));
  }
});

test('S14 إيقاف عضوية أثناء العمل: التالي 403 والأخرى تعمل، ومن لا عمل له تُبطل جلساته', async () => {
  const app = await startApp();
  await app.su.query(OPEN_CONTRACTS);
  const [boss, c] = [await app.user('boss14@x.test'), await app.user('c14@x.test')];
  await app.member(boss.id, 1); await app.member(boss.id, 2); await app.member(c.id, 1); await app.member(c.id, 2);
  for (const n of [1, 2]) await app.grant(boss.id, n);
  const { withCompanyContext } = await import('../../server/v2/db/context.js');
  const suspend = async (n) => {
    const m = (await app.su.query('SELECT id, version FROM app.company_memberships WHERE company_id = $1 AND user_id = $2', [ID.company(n), c.id])).rows[0];
    await withCompanyContext(app.pool, { token: boss.session, companyId: ID.company(n) }, (x) => x.query('SELECT app.t_set_membership_status($1, $2, $3)', [m.id, 'suspended', m.version]));
  };
  must(await c.get(company(1)), 200);
  await suspend(1);
  must(await c.get(company(1)), 403);
  must(await c.get(company(2)), 200);
  must(await boss.get(company(1)), 200);
  await suspend(2);
  must(await c.get(company(2)), 401); // لم تبق له عضوية فعالة (H6)
  assert.deepEqual((await app.su.query("SELECT DISTINCT revoke_reason AS r FROM app.sessions WHERE user_id = $1", [c.id])).rows, [{ r: 'no_membership' }]);
});

test('S15 بلا عضوية أو شركة وهمية أو بيانات مزوّرة ⇒ 403 متطابق', async () => {
  const app = await startApp();
  const c = await app.user('c15@x.test');
  await app.member(c.id, 2, 'suspended');
  await app.member(c.id, 3); // شركة موقوفة
  const shapes = new Set();
  for (const p of [company(1), company(2), company(3), `/companies/${uid(77)}`, `/companies/${crypto.randomUUID()}`, '/companies/not-a-uuid', '/companies/00000000']) {
    for (const h of [{}, { 'x-company-id': ID.company(1), 'x-user-id': ID.user(1), 'x-tenant-id': ID.company(1), authorization: `Bearer ${SAMPLE.token}` }]) {
      const r = must(await c.get(p, h), 403);
      shapes.add(JSON.stringify([r.body.error, Object.keys(r.body), Object.keys(r.headers).sort(), r.headers['content-length']]));
    }
  }
  assert.equal(shapes.size, 1, [...shapes].join('\n'));
  must(await app.client().get(company(1)), 401);
  for (const extra of [{ tenantId: ID.company(1) }, { user_metadata: { tenantId: ID.company(1) } }, { role: 'owner' }]) {
    must(await app.client().post('/auth/login', { email: 'c15@x.test', password: PW, ...extra }), 422);
  }
  const proto = await app.client().raw('POST', '/api/v2/auth/login', { body: `{"email":"c15@x.test","password":${JSON.stringify(PW)},"__proto__":{"role":"owner"}}`, headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-qayd-request': '1' } });
  must(proto, 422);
});

test('S16 الكوكي بخصائصها، ولا رمز في جسم أي رد', async () => {
  const app = await startApp();
  const c = await app.user('c16@x.test');
  const bodies = [];
  const keep = async (p) => { const r = await p; bodies.push(r.text); return r; };
  const r = await keep(c.login('c16@x.test'));
  for (const line of r.headers['set-cookie']) {
    assert.match(line, /^__Host-(qayd|qd)=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=\d+$/);
    assert.doesNotMatch(line, /Domain/i);
  }
  await keep(c.post('/auth/reauth', { password: PW }));
  const secrets = [c.jar['__Host-qayd'], c.jar['__Host-qd']];
  const e = must(await keep(c.post('/auth/mfa/enroll')), 200);
  assert.ok(e.body.secret);
  await keep(c.get('/auth/me')); await keep(c.get('/auth/sessions'));
  for (const [i, b] of bodies.entries()) for (const s of secrets) assert.ok(!b.includes(s) && !b.includes(Buffer.from(s, 'base64url').toString('hex')), `body ${i}`);
  assert.equal(r.headers['cache-control'], 'no-store');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  // كوكي مكررة أو مشوهة ⇒ ليست جلسة
  const good = c.jar['__Host-qayd'];
  for (const cookie of [`__Host-qayd=${good}; __Host-qayd=${good}`, `__Host-qayd=${good}x`, `__Host-qayd="${good}"`, `qayd=${good}`, `__Host-qayd=${good.slice(0, 42)}`]) {
    must(await app.client().raw('GET', '/api/v2/auth/me', { headers: { cookie } }), 401);
  }
  must(await app.client().raw('GET', '/api/v2/auth/me', { headers: { cookie: `__Host-qayd=${good}` } }), 200); // ضابط
});

test('S17 CSRF: كل مسار كتابة يرفض الأصل الآخر والنموذج', async () => {
  const app = await startApp();
  const c = await app.user('c17@x.test');
  assert.ok(WRITES.length >= 18);
  const before = (await app.su.query('SELECT count(*)::int AS n FROM app.security_events')).rows[0].n;
  for (const r of WRITES) {
    const body = JSON.stringify(bodyFor(r));
    const ok = { origin: ORIGIN, 'content-type': 'application/json', 'x-qayd-request': '1' };
    const without = (k) => Object.fromEntries(Object.entries(ok).filter(([x]) => x !== k));
    for (const [h, status] of [[{ ...ok, origin: 'https://evil.test' }, 403], [{ ...ok, origin: 'null' }, 403], [{ ...ok, origin: `${ORIGIN}.evil.test` }, 403], [{ ...ok, origin: 'http://qayd.test' }, 403], [without('origin'), 403],
      [without('x-qayd-request'), 403], [{ ...ok, 'content-type': 'text/plain' }, 415], [{ ...ok, 'content-type': 'application/x-www-form-urlencoded' }, 415], [{ ...ok, 'content-type': 'multipart/form-data' }, 415], [without('content-type'), 415]]) {
      must(await c.raw('POST', urlOf(r), { body, headers: h }), status);
    }
  }
  assert.equal((await app.su.query('SELECT count(*)::int AS n FROM app.security_events')).rows[0].n, before);
  must(await c.get('/auth/me'), 200);
});

test('S31 لا كلمة ولا رمز ولا سر ولا بريد في السجلات والأخطاء والنسخة، والكاشف يعمل', async () => {
  const app = await startApp();
  await app.su.query(`ALTER ROLE qayd_app IN DATABASE ${app.name} SET log_min_duration_statement = 0`);
  const run = async () => {
    const a = await startApp({ db: { name: app.name, su: app.su }, environment: app.environment });
    const c = await a.user('leak.check@x.test');
    const { secret, recoveryCodes } = await enableMfa(a, c);
    must(await c.post('/auth/reauth', { password: PW, code: codeFor(secret) }), 200);
    await a.su.query('UPDATE app.mfa_totp SET last_step = 0');
    await a.client().post('/auth/password/forgot', { email: 'leak.check@x.test' });
    const link = await a.link('leak.check@x.test', 'reset');
    must(await a.client().login('leak.check@x.test', 'wrong wrong wrong'), 401);
    const p = a.client();
    await p.login('leak.check@x.test');
    must(await p.post('/auth/login/mfa', { recoveryCode: recoveryCodes[0] }), 200);
    must(await a.client().post('/auth/password/reset', { token: link, password: PW2 }), 200);
    // خطأ قاعدة متعمد بوسائط حساسة
    await a.pool.query('SELECT app.auth_set_password($1, $2, 1, 1, 1, 1, $3, $4), 1/0', [p.session ?? Buffer.alloc(32), Buffer.alloc(16), Buffer.alloc(32), Buffer.alloc(32)]).catch(() => {});
    return { a, secret, recoveryCodes, link, tokens: [c.session, p.session].filter(Boolean) };
  };
  const { a, secret, recoveryCodes, link, tokens } = await run();
  await new Promise((r) => { setTimeout(r, 300); });
  const forms = (b) => [b.toString('hex'), b.toString('base64'), b.toString('base64url')];
  const needles = [PW, PW2, ...recoveryCodes, link, Buffer.from(link, 'base64url').toString('hex'), ...forms(secret), ...tokens.flatMap(forms)];
  const server = JSON.stringify(a.logs);
  const pgLog = fs.readFileSync(process.env.PGV2_LOG, 'utf8');
  assert.match(pgLog, /app\.auth_complete/); // السجل يعمل
  assert.ok(a.logs.length > 10);
  for (const n of [...needles, 'leak.check']) {
    assert.ok(!server.includes(n), `server log leaks ${n.slice(0, 8)}`);
    assert.ok(!pgLog.includes(n), `pg log leaks ${n.slice(0, 8)}`);
  }
  // النسخة: لا كلمة ولا رمز خام ولا سر TOTP (البريد بيانات فيها بطبيعتها)
  const { rows } = await a.su.query(`SELECT string_agg(x, ' ') AS t FROM (SELECT s::text AS x FROM app.sessions s UNION ALL SELECT s::text FROM app.password_credentials s UNION ALL SELECT s::text FROM app.mfa_totp s
    UNION ALL SELECT s::text FROM app.mfa_recovery_codes s UNION ALL SELECT s::text FROM app.email_tokens s UNION ALL SELECT s::text FROM app.login_devices s UNION ALL SELECT s::text FROM app.security_events s) q`);
  for (const n of needles) assert.ok(!rows[0].t.includes(n), `dump leaks ${n.slice(0, 8)}`);
  assert.ok(rows[0].t.includes(sha256(Buffer.from(link, 'base64url')).toString('hex'))); // ضابط: البصمة موجودة فالمسح يصل إلى الصفوف
  // ضابط: مع تسجيل الوسائط يراها الكاشف
  await app.su.query(`ALTER ROLE qayd_app IN DATABASE ${app.name} SET log_parameter_max_length = -1`);
  const leaky = await startApp({ db: { name: app.name, su: app.su }, environment: app.environment });
  await leaky.client().login('control.email@x.test', PW);
  await new Promise((r) => { setTimeout(r, 300); });
  assert.ok(fs.readFileSync(process.env.PGV2_LOG, 'utf8').includes('control.email@x.test'));
});

test('S32 حقن ونصوص غريبة في كل حقل لكل مسار', async () => {
  const app = await startApp();
  const c = await app.user('c32@x.test');
  const evil = ["'; DROP TABLE app.users; --", "' OR '1'='1", '\u0000', '\\x00', '{"a":1}', '<script>alert(1)</script>', '../../etc/passwd', '%27%20OR%201=1', '\ud800', '$1', 'A'.repeat(600), '‮abc', "a'||pg_sleep(5)||'@x.test"];
  const types = [0, -1, 1e308, true, null, [], {}, [[1]], { $ne: null }];
  const dump = async () => (await app.su.query('SELECT (SELECT count(*) FROM app.users)::int AS u, (SELECT count(*) FROM app.company_memberships)::int AS m, (SELECT count(*) FROM app.companies)::int AS c')).rows[0];
  const before = await dump();
  let n = 0;
  for (const r of WRITES) {
    for (const field of fieldsOf(r)) {
      for (const v of [...evil, ...types]) {
        await app.resetThrottle();
        const cl = app.client();
        cl.jar = { ...c.jar };
        const s = Date.now();
        const res = await cl.post(urlOf(r), { ...bodyFor(r), [field]: v });
        assert.ok(res.status < 500, `${r.path} ${field} ${JSON.stringify(v)}: ${res.status}`);
        assert.ok(Date.now() - s < 4000);
        assert.doesNotMatch(res.text, /syntax|relation|PL\/pgSQL|node_modules|at .*\.js/i);
        n += 1;
      }
    }
  }
  for (const r of ROUTES.filter((x) => x.path.includes('{id}'))) for (const v of evil) {
    const res = await c.raw(r.method, r.path.replace('{id}', encodeURIComponent(v.replace(/[\ud800-\udfff]/g, '')) || 'x'), { body: r.method === 'GET' ? undefined : '{}', headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-qayd-request': '1' } });
    assert.ok([400, 401, 403, 404, ...(r.method === 'GET' ? [] : [422])].includes(res.status), `${r.path}: ${res.status}`);
  }
  assert.ok(n > 400, `${n}`);
  assert.deepEqual(await dump(), before);
  assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
});

test('S33 أجسام كبيرة وعميقة ومجهولة ⇒ 4xx، وخطأ داخلي ⇒ 500 بلا تفاصيل', async () => {
  const app = await startApp();
  const c = await app.user('c33@x.test');
  const send = (body, h = {}) => app.client().raw('POST', '/api/v2/auth/login', { body, headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-qayd-request': '1', ...h } });
  const rss = process.memoryUsage().rss;
  must(await send(JSON.stringify({ email: 'a@b.cd', password: 'x'.repeat(20000) })).catch(() => ({ status: 413 })), 413);
  must(await send('['.repeat(16000)), 400);
  must(await send('{"a":'.repeat(2500) + '1' + '}'.repeat(2500)).catch(() => ({ status: 413 })), 400);
  must(await send('{"email":{"a":{"b":{"c":{"d":{"e":{"f":{"g":{"h":1}}}}}}}},"password":"x"}'), 400);
  for (const b of ['', '{', 'null', '[]', '"x"', '1', '{"email":"a@b.cd","password":"x",}']) must(await send(b), b === '' ? 422 : 400);
  must(await send(JSON.stringify({ email: 'a@b.cd', password: 'x', extra: 1 })), 422);
  // 10MB مقسّمة بلا Content-Length: يُقطع مبكراً
  const sent = await new Promise((resolve) => {
    let n = 0;
    const req = http.request({ host: '127.0.0.1', port: app.port, method: 'POST', path: '/api/v2/auth/login', headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-qayd-request': '1' } }, (res) => { res.resume(); resolve({ n, status: res.statusCode }); });
    req.on('error', () => resolve({ n, status: 0 }));
    const chunk = Buffer.alloc(64 * 1024, 0x20);
    const pump = () => { if (n >= 160 || req.destroyed) { req.end(); return; } n += 1; req.write(chunk, () => setImmediate(pump)); };
    pump();
  });
  assert.ok([413, 0].includes(sent.status), `${sent.status}`);
  assert.ok((process.memoryUsage().rss - rss) / 1e6 < 60);
  // GET / صار يقدّم الواجهة الجديدة (200) منذ R6-0 T1؛ تفصيله في ui-static.test.mjs. الباقي ما زال 404 بلا مسار.
  for (const [m, p] of [['GET', '/api/v2/nope'], ['DELETE', '/api/v2/auth/me'], ['GET', '/api/v2/auth/login'], ['PUT', '/api/v2/auth/login']]) must(await app.client().raw(m, p), 404);
  // خطأ داخلي متعمد
  await app.su.query('ALTER FUNCTION app.auth_me(bytea) RENAME TO auth_me_x');
  const r = must(await c.get('/auth/me'), 500);
  assert.deepEqual(Object.keys(r.body).sort(), ['error', 'message', 'requestId']);
  assert.equal(r.body.error, 'INTERNAL');
  const l = app.logs.find((x) => x.event === 'internal');
  assert.equal(l.request_id, r.body.requestId);
  assert.deepEqual(Object.keys(l).sort(), ['code', 'event', 'level', 'request_id']);
  await app.su.query('ALTER FUNCTION app.auth_me_x(bytea) RENAME TO auth_me');
  must(await c.get('/auth/me'), 200);
});

test('S34 تدوير pepper ومفتاح MFA بلا فشل', async () => {
  const e1 = env();
  const app = await startApp({ environment: e1 });
  const c = await app.user('c34@x.test');
  const { secret } = await enableMfa(app, c);
  const plain = await app.user('p34@x.test');
  assert.ok(plain.id);
  const e2 = { ...e1, QAYD_PEPPER_2: env().QAYD_PEPPER_1, QAYD_MFA_KEY_2: env().QAYD_MFA_KEY_1 };
  const next = await startApp({ db: { name: app.name, su: app.su }, environment: e2 });
  // خادمان معاً أثناء الانتقال
  const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? next : app).client().login(i % 2 ? 'p34@x.test' : 'nobody34@x.test', PW)));
  assert.ok(rs.filter((_, i) => i % 2).every((r) => r.status === 200), rs.map((r) => r.status).join());
  const kid = async (id) => (await app.su.query('SELECT pepper_kid AS k FROM app.password_credentials WHERE user_id = $1', [id])).rows[0].k;
  assert.equal(await kid(plain.id), 2);
  await next.resetThrottle();
  const x = next.client();
  must(await x.login('c34@x.test'), 200);
  must(await x.post('/auth/login/mfa', { code: codeFor(secret) }), 200);
  assert.equal((await app.su.query('SELECT key_kid AS k FROM app.mfa_totp WHERE user_id = $1', [c.id])).rows[0].k, 2);
  assert.equal(await kid(c.id), 2);
  // حذف القديم بعد الترقية
  const e3 = { ...e2 }; delete e3.QAYD_PEPPER_1; delete e3.QAYD_MFA_KEY_1;
  const last = await startApp({ db: { name: app.name, su: app.su }, environment: e3 });
  await app.su.query('UPDATE app.mfa_totp SET last_step = 0');
  await last.resetThrottle();
  const y = last.client();
  must(await y.login('c34@x.test'), 200);
  must(await y.post('/auth/login/mfa', { code: codeFor(secret) }), 200);
  // صف لم يُرقَّ ومفتاحه محذوف: خطأ معلن لا قبول
  await app.su.query('UPDATE app.password_credentials SET pepper_kid = 1 WHERE user_id = $1', [plain.id]);
  must(await last.client().login('p34@x.test'), 500);
});

test('S38 الخادم الحالي لا يستورد v2، وmain يرفض الإقلاع بلا أسرار', async () => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  for (const dir of ['server', 'src']) {
    for (const f of fs.readdirSync(path.join(root, dir), { recursive: true })) {
      if (!f.endsWith('.js') || f.startsWith('v2')) continue;
      assert.doesNotMatch(fs.readFileSync(path.join(root, dir, f), 'utf8'), /['"][^'"]*\/v2\/(auth|http|db|config|main)/, f);
    }
  }
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, ['server/v2/main.js'], { cwd: root, encoding: 'utf8', timeout: 8000, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, QAYD_ORIGIN: ORIGIN } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /CONFIG_SECRET: QAYD_HMAC_KEY/);
});
