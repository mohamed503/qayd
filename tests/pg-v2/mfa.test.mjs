import assert from 'node:assert/strict';
import test from 'node:test';
import { base32, matchTotp, openSecret, sealSecret, stepAt, totpAt } from '../../server/v2/auth/totp.js';
import { loadConfig } from '../../server/v2/config.js';
import { connect, fails, ID, inContext } from './harness.mjs';
import { codeFor, enableMfa, env, must, PW, PW2, startApp } from './app.mjs';

const pendingLogin = async (app, email, pw = PW) => {
  const c = app.client();
  await app.su.query("DELETE FROM app.auth_throttle WHERE kind = 'account'");
  assert.equal(must(await c.login(email, pw), 200).body.mfaRequired, true);
  return c;
};

test('S21 TOTP: متجهات RFC، ±1، منع الإعادة، التزامن، 5 محاولات وإبطاء المستخدم', async () => {
  const rfc = Buffer.from('12345678901234567890');
  for (const [t, code] of [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']]) {
    assert.equal(totpAt(rfc, Math.floor(t / 30), 8), code);
  }
  assert.equal(base32(rfc), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  const now = 1700000000000;
  const at = (d) => totpAt(rfc, stepAt(now) + d);
  for (const d of [-1, 0, 1]) assert.equal(matchTotp(rfc, at(d), now), stepAt(now) + d);
  for (const d of [-2, 2]) assert.equal(matchTotp(rfc, at(d), now), null);
  for (const bad of ['12345', '1234567', 'abcdef', '', null, 123456, '١٢٣٤٥٦']) assert.equal(matchTotp(rfc, bad, now), null);

  const app = await startApp();
  const c = await app.user('m21@x.test');
  const { secret } = await enableMfa(app, c);
  const a = await pendingLogin(app, 'm21@x.test');
  const b = await pendingLogin(app, 'm21@x.test');
  const code = codeFor(secret);
  const race = await Promise.all([a, b].map((x) => x.post('/auth/login/mfa', { code })));
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 401]);
  const d = await pendingLogin(app, 'm21@x.test');
  must(await d.post('/auth/login/mfa', { code }), 401); // إعادة الرمز
  // القاعدة ترفض خطوة بعيدة ولو ادّعاها التطبيق
  const raw = await connect(app.name, 'qayd_app');
  assert.equal((await raw.query('SELECT app.mfa_login($1, $2, $3, NULL) AS ok', [d.session, stepAt(Date.now()) + 1000, Buffer.alloc(32, 5)])).rows[0].ok, false);
  // خمس محاولات تقتل الجلسة المعلّقة
  await app.resetThrottle();
  const e = await pendingLogin(app, 'm21@x.test');
  const out = [];
  for (let i = 0; i < 7; i += 1) {
    out.push((await e.post('/auth/login/mfa', { code: '000000' })).status);
    await app.su.query("UPDATE app.auth_throttle SET next_allowed_at = now(), failures = 0 WHERE kind = 'mfa'");
  }
  assert.deepEqual(out, [401, 401, 401, 401, 401, 401, 401]);
  must(await e.get('/auth/me'), 401);
  // إعادة الدخول لا تعطي محاولات جديدة بلا انتظار: العداد للمستخدم
  await app.resetThrottle();
  let tried = 0;
  for (let round = 0; round < 6; round += 1) {
    const x = await pendingLogin(app, 'm21@x.test');
    for (let i = 0; i < 4; i += 1) if ((await x.post('/auth/login/mfa', { code: '000000' })).status === 401) tried += 1;
  }
  assert.ok(tried <= 8, `${tried} guesses in 6 logins`);
});

test('S22 الجلسة المعلّقة لا تفتح شيئاً غير MFA', async () => {
  const app = await startApp();
  const c = await app.user('m22@x.test');
  await app.member(c.id, 1);
  const { secret } = await enableMfa(app, c);
  const p = await pendingLogin(app, 'm22@x.test');
  const raw = await connect(app.name, 'qayd_app');
  await fails(inContext(raw, p.session, ID.company(1), () => {}), '28000');
  must(await p.get(`/companies/${ID.company(1)}`), 401);
  for (const path of ['/auth/reauth', '/auth/password/change']) must(await p.post(path, { password: PW }), 401);
  for (const path of ['/auth/mfa/enroll', '/auth/mfa/codes', '/auth/mfa/disable', '/auth/logout-all']) must(await p.post(path), 401);
  must(await p.get('/auth/sessions'), 401);
  const me = must(await p.get('/auth/me'), 200).body;
  assert.equal(me.pending, true);
  assert.deepEqual(me.companies, []);
  assert.equal(p.jar['__Host-qd'], undefined); // لا متصفح معروف قبل الخطوة الثانية
  for (const [fn, args] of [['auth_set_password', [p.session, Buffer.alloc(16), 256, 1, 1, 1, Buffer.alloc(32), Buffer.alloc(32)]], ['mfa_disable', [p.session]], ['auth_reauth', [p.session, Buffer.alloc(32), null, Buffer.alloc(32)]]]) {
    assert.equal((await raw.query(`SELECT app.${fn}(${args.map((_, i) => `$${i + 1}`).join()}) AS ok`, args)).rows[0].ok, false, fn);
  }
  const life = (await app.su.query('SELECT extract(epoch FROM expires_at - created_at)::int AS s FROM app.sessions WHERE pending_mfa AND revoked_at IS NULL')).rows[0].s;
  assert.equal(life, 300);
  must(await p.post('/auth/login/mfa', { code: codeFor(secret) }), 200);
  assert.ok(p.jar['__Host-qd']);
  must(await p.get(`/companies/${ID.company(1)}`), 200);
  must(await p.post('/auth/login/mfa', { code: codeFor(secret, 1) }), 422); // كاملة أصلاً
});

test('S23 رمز الاحتياط مرة واحدة، والتوليد يُبطل القديم', async () => {
  const app = await startApp();
  const c = await app.user('m23@x.test');
  const { recoveryCodes } = await enableMfa(app, c);
  assert.equal(new Set(recoveryCodes).size, 10);
  const [a, b] = [await pendingLogin(app, 'm23@x.test'), await pendingLogin(app, 'm23@x.test')];
  const race = await Promise.all([a, b].map((x) => x.post('/auth/login/mfa', { recoveryCode: recoveryCodes[0].toLowerCase().replace(/(.{4})/g, '$1-').slice(0, 19) })));
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 401]);
  const winner = race[0].status === 200 ? a : b;
  const fresh = must(await winner.post('/auth/mfa/codes'), 200).body.recoveryCodes;
  await app.resetThrottle();
  const d = await pendingLogin(app, 'm23@x.test');
  must(await d.post('/auth/login/mfa', { recoveryCode: recoveryCodes[1] }), 401);
  must(await d.post('/auth/login/mfa', { recoveryCode: fresh[1] }), 200);
  must(await d.post('/auth/login/mfa', { code: '000000', recoveryCode: fresh[2] }), 422);
  // رمز مستخدم آخر
  const o = await app.user('m23b@x.test');
  await enableMfa(app, o);
  const x = await pendingLogin(app, 'm23b@x.test');
  must(await x.post('/auth/login/mfa', { recoveryCode: fresh[3] }), 401);
});

test('S24 سر TOTP منقول أو بمفتاح خاطئ يُرفض', async () => {
  const keys = loadConfig(env()).mfaKeys;
  const s = sealSecret(keys, ID.user(1), Buffer.alloc(20, 7));
  assert.deepEqual(openSecret(keys, ID.user(1), s.kid, s.enc), Buffer.alloc(20, 7));
  assert.throws(() => openSecret(keys, ID.user(2), s.kid, s.enc));
  assert.throws(() => openSecret(loadConfig(env()).mfaKeys, ID.user(1), s.kid, s.enc));
  assert.throws(() => openSecret(keys, ID.user(1), 9, s.enc), /MFA_KEY_MISSING/);
  for (const i of [0, 13, 30]) { const e = Buffer.from(s.enc); e[i] ^= 1; assert.throws(() => openSecret(keys, ID.user(1), s.kid, e)); }
  // نقل الصف في القاعدة: سر المهاجم لا يفتح حساب الضحية
  const app = await startApp();
  const [v, m] = [await app.user('victim24@x.test'), await app.user('mallory24@x.test')];
  await enableMfa(app, v);
  const mal = await enableMfa(app, m);
  await app.su.query('UPDATE app.mfa_totp SET secret_enc = (SELECT secret_enc FROM app.mfa_totp WHERE user_id = $1) WHERE user_id = $2', [m.id, v.id]);
  const p = await pendingLogin(app, 'victim24@x.test');
  assert.equal((await p.post('/auth/login/mfa', { code: codeFor(mal.secret) })).status, 500);
  must(await p.get('/auth/sessions'), 401);
});

test('S25 إزالة MFA المفقود: كلمة + بريد + 48 ساعة + إلغاء', async () => {
  const app = await startApp();
  const c = await app.user('m25@x.test');
  const { secret } = await enableMfa(app, c);
  must(await c.post('/auth/mfa/reset-request'), 202); // جلسة كاملة: لا أثر
  assert.equal(await app.link('m25@x.test', 'mfa-reset'), undefined);
  const p = await pendingLogin(app, 'm25@x.test');
  must(await p.post('/auth/mfa/reset-request'), 202);
  const ok = await app.link('m25@x.test', 'mfa-reset');
  const cancel = await app.link('m25@x.test', 'mfa-cancel');
  // بلا تأكيد البريد لا يبدأ العد ولو مرّ الزمن
  await app.su.query("UPDATE app.mfa_reset_requests SET requested_at = now() - interval '3 days'");
  await pendingLogin(app, 'm25@x.test');
  must(await app.client().post('/auth/mfa/reset-confirm', { token: ok }), 400); // انتهى رابط التأكيد (24 ساعة)
  await app.su.query('UPDATE app.mfa_reset_requests SET requested_at = now()');
  must(await app.client().post('/auth/mfa/reset-confirm', { token: ok }), 200);
  must(await app.client().post('/auth/mfa/reset-confirm', { token: ok }), 400);
  assert.ok((await app.mails('m25@x.test')).some((m) => m.subject.includes('48 ساعة')));
  const eff = (await app.su.query('SELECT extract(epoch FROM effective_at - now())::int AS s FROM app.mfa_reset_requests WHERE closed_at IS NULL')).rows[0].s;
  assert.ok(Math.abs(eff - 48 * 3600) < 10);
  await app.su.query("UPDATE app.mfa_reset_requests SET effective_at = now() + interval '1 second' WHERE closed_at IS NULL");
  await pendingLogin(app, 'm25@x.test'); // قبل الموعد بثانية
  must(await app.client().post('/auth/mfa/reset-cancel', { token: cancel }), 200);
  must(await app.client().post('/auth/mfa/reset-cancel', { token: cancel }), 400);
  await new Promise((r) => { setTimeout(r, 1200); });
  await pendingLogin(app, 'm25@x.test'); // أُلغي: MFA باقٍ
  // دورة كاملة تنفذ، وطلب جديد لا يستبدل المؤكَّد
  await app.resetThrottle();
  const q = await pendingLogin(app, 'm25@x.test');
  must(await q.post('/auth/mfa/reset-request'), 202);
  must(await app.client().post('/auth/mfa/reset-confirm', { token: await app.link('m25@x.test', 'mfa-reset') }), 200);
  must(await q.post('/auth/mfa/reset-request'), 202);
  assert.equal((await app.su.query('SELECT count(*)::int AS n FROM app.mfa_reset_requests WHERE closed_at IS NULL AND effective_at IS NOT NULL')).rows[0].n, 1);
  await app.su.query('UPDATE app.mfa_reset_requests SET effective_at = now() WHERE closed_at IS NULL');
  const done = app.client();
  must(await done.login('m25@x.test', 'wrong wrong wrong'), 401); // كلمة خاطئة لا تنفذ
  assert.equal((await app.su.query('SELECT count(*)::int AS n FROM app.mfa_totp WHERE user_id = $1', [c.id])).rows[0].n, 1);
  assert.equal(must(await done.login('m25@x.test'), 200).body.mfaRequired, false);
  assert.ok(secret);
});

test('S26 إعادة المصادقة 10 دقائق، ومعها TOTP، وبلاها رفض', async () => {
  const app = await startApp();
  const c = await app.user('m26@x.test');
  const stale = () => app.su.query("UPDATE app.sessions SET reauth_at = now() - interval '10 minutes 1 second' WHERE user_id = $1", [c.id]);
  await stale();
  for (const [path, body] of [['/auth/password/change', { password: PW2 }], ['/auth/mfa/enroll', {}], ['/auth/mfa/codes', {}], ['/auth/mfa/disable', {}]]) {
    assert.equal(must(await c.post(path, body), 403).body.error, 'REAUTH_REQUIRED', path);
  }
  // والقاعدة نفسها ترفض
  const raw = await connect(app.name, 'qayd_app');
  assert.equal((await raw.query('SELECT app.auth_set_password($1, $2, 256, 1, 1, 1, $3, $3) AS ok', [c.session, Buffer.alloc(16), Buffer.alloc(32)])).rows[0].ok, false);
  assert.equal((await raw.query('SELECT app.mfa_begin($1, $2, 1) AS ok', [c.session, Buffer.alloc(48)])).rows[0].ok, false);
  must(await c.post('/auth/reauth', { password: 'wrong wrong wrong' }), 401);
  must(await c.post('/auth/reauth', { password: PW }), 200);
  const { secret } = await enableMfa(app, c);
  await stale();
  must(await c.post('/auth/reauth', { password: PW }), 401); // بلا رمز
  must(await c.post('/auth/reauth', { password: PW, code: '000000' }), 401);
  must(await c.post('/auth/reauth', { password: PW, code: codeFor(secret) }), 200);
  must(await c.post('/auth/mfa/disable'), 200);
  assert.ok((await app.mails('m26@x.test')).some((m) => m.subject === 'أُوقف رمز الهاتف'));
  // تخمين إعادة المصادقة من جلسة مسروقة يُبطَّأ
  const tries = [];
  for (let i = 0; i < 8; i += 1) tries.push((await c.post('/auth/reauth', { password: 'wrong wrong wrong' })).status);
  assert.ok(tries.includes(429), tries.join());
  // تغيير الكلمة يقتل غيرها ويبقيها
  await app.resetThrottle();
  const other = app.client();
  must(await other.login('m26@x.test'), 200);
  must(await c.post('/auth/reauth', { password: PW }), 200);
  must(await c.post('/auth/password/change', { password: PW2 }), 200);
  must(await c.get('/auth/me'), 200);
  must(await other.get('/auth/me'), 401);
});
