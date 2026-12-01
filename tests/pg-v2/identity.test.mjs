import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { passwordProblem, PasswordHasher } from '../../server/v2/auth/passwords.js';
import { loadConfig } from '../../server/v2/config.js';
import { sha256 } from '../../server/v2/auth/tokens.js';
import { openSecret } from '../../server/v2/auth/totp.js';
import { connect, fails } from './harness.mjs';
import { enableMfa, env, legacyUser, must, PW, PW2, startApp } from './app.mjs';

const SECRET_TABLES = ['users', 'user_identities', 'password_credentials', 'email_tokens', 'sessions', 'login_devices', 'auth_throttle', 'security_events',
  'mfa_totp', 'mfa_recovery_codes', 'mfa_reset_requests', 'company_memberships', 'invitations'];

test('S1 جداول الهوية لا يقرؤها التطبيق ولا المالك ولا العامل', async () => {
  const { name, su } = await startApp();
  for (const role of ['qayd_app', 'qayd_worker']) {
    const c = await connect(name, role);
    for (const t of SECRET_TABLES) await fails(c.query(`SELECT 1 FROM app.${t}`), '42501');
  }
  await su.query('SET ROLE qayd_owner');
  for (const t of SECRET_TABLES) assert.equal((await su.query(`SELECT 1 FROM app.${t}`)).rowCount, 0, t);
  await su.query('RESET ROLE');
  // منفصلان: كل منهما بلا ما للآخر
  await su.query('SET ROLE qayd_auth');
  await fails(su.query('SELECT 1 FROM app_secret.context_keys'), '42501');
  await fails(su.query('SELECT 1 FROM app.branches'), '42501');
  await su.query('SET ROLE qayd_context');
  await fails(su.query('SELECT verifier FROM app.password_credentials'), '42501');
  await fails(su.query('SELECT display_name FROM app.users'), '42501');
  await su.query('RESET ROLE');
});

test('S2 لا دالة لـ qayd_app تعيد بصمة أو رمزاً مخزناً', async () => {
  const app = await startApp();
  const c = await app.user('s2@x.test');
  await enableMfa(app, c);
  const { rows } = await app.su.query(`SELECT p.proname AS f, coalesce(p.proargnames, '{}')::text AS names, p.prorettype::regtype::text AS ret, coalesce(p.proallargtypes::regtype[]::text, '') AS types
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname LIKE 'app%' AND has_function_privilege('qayd_app', p.oid, 'EXECUTE')`);
  assert.ok(rows.length >= 30, `${rows.length}`);
  for (const r of rows) {
    if (r.f !== 'read_my_permissions') assert.doesNotMatch(r.ret, /^app\.|json|xml/, `${r.f} returns ${r.ret}`); // مفاتيح ونطاقات فقط (P30)
    assert.doesNotMatch(r.names.replace(/p_\w+/g, ''), /verifier|hash|derived/, r.f);
  }
  // استدعاء فعلي: لا بايت من المخزن يظهر في أي رد
  const stored = (await app.su.query(`SELECT encode(verifier, 'hex') AS h FROM app.password_credentials UNION ALL SELECT encode(token_hash, 'hex') FROM app.sessions
    UNION ALL SELECT encode(code_hash, 'hex') FROM app.mfa_recovery_codes UNION ALL SELECT encode(token_hash, 'hex') FROM app.login_devices`)).rows.map((r) => r.h);
  const a = await connect(app.name, 'qayd_app');
  const k = Buffer.alloc(32, 1);
  for (const [sql, p] of [['SELECT * FROM app.auth_challenge($1, $2, $3, 256, 1, 1, 1)', ['s2@x.test', k.subarray(16), 'x']], ['SELECT * FROM app.auth_me($1)', [c.session]],
    ['SELECT * FROM app.auth_sessions($1)', [c.session]], ['SELECT * FROM app.mfa_secret($1)', [c.session]], ['SELECT * FROM app.begin_context($1, $2)', [c.session, crypto.randomUUID()]],
    ['SELECT * FROM app.auth_reserve($1, $2, $2, NULL)', ['s2@x.test', k]], ['SELECT * FROM app.my_companies($1, NULL)', [c.session]]]) {
    const out = JSON.stringify(await a.query(sql, p).then((r) => r.rows, (e) => e.message), (_, v) => (v?.type === 'Buffer' ? Buffer.from(v.data).toString('hex') : v));
    for (const h of stored) assert.ok(!out.includes(h), sql);
  }
});

test('S3 نسخة القاعدة كاملة لا تكفي: لا دخول ولا جلسة ولا TOTP', async () => {
  const app = await startApp();
  const c = await app.user('s3@x.test');
  await enableMfa(app, c);
  const a = await connect(app.name, 'qayd_app');
  const k = Buffer.alloc(32, 2);
  const cred = (await app.su.query('SELECT * FROM app.password_credentials WHERE user_id = $1', [c.id])).rows[0];
  const s = (await app.su.query('SELECT * FROM app.sessions WHERE user_id = $1 AND revoked_at IS NULL', [c.id])).rows[0];
  // المخزن نفسه ليس مفتاح دخول
  const r = (await a.query('SELECT * FROM app.auth_complete($1, $2, $3, $3, NULL, $4, NULL, NULL)', ['s3@x.test', cred.verifier, k, crypto.randomBytes(32)])).rows[0];
  assert.equal(r.ok, false);
  assert.equal((await a.query('SELECT user_id FROM app.auth_me($1)', [s.token_hash])).rows[0].user_id, null);
  // كلمة معروفة وملح معروف بلا pepper ⇒ ناتج آخر
  const other = new PasswordHasher({ ...loadConfig(env()), argon2: app.config.argon2 });
  const derived = await other.derive(PW, { scheme: 'argon2id', salt: cred.salt, memory: cred.memory_kib, passes: cred.passes, parallelism: cred.parallelism, kid: 1 });
  assert.notDeepEqual(sha256(derived), cred.verifier);
  const same = await app.service.hasher.derive(PW, { scheme: 'argon2id', salt: cred.salt, memory: cred.memory_kib, passes: cred.passes, parallelism: cred.parallelism, kid: 1 });
  assert.deepEqual(sha256(same), cred.verifier); // ضابط
  const m = (await app.su.query('SELECT * FROM app.mfa_totp WHERE user_id = $1', [c.id])).rows[0];
  assert.throws(() => openSecret(loadConfig(env()).mfaKeys, c.id, 1, m.secret_enc));
  assert.equal(openSecret(app.config.mfaKeys, c.id, 1, m.secret_enc).length, 20);
});

test('S4 سياسة كلمة المرور والأسرار الناقصة', async () => {
  const who = { email: 'salem.ali@karam.ly', name: 'سالم الورفلي' };
  for (const [pw, code] of [['short', 'PASSWORD_SHORT'], ['12345678901', 'PASSWORD_SHORT'], ['ا'.repeat(129), 'PASSWORD_LONG'], ['aaaaaaaaaaaaaaa', 'PASSWORD_WEAK'],
    ['abcabcabcabcabc', 'PASSWORD_WEAK'], ['abcdefghijklmnop', 'PASSWORD_WEAK'], ['987654321098765', 'PASSWORD_WEAK'], ['Password-Password1', 'PASSWORD_COMMON'],
    ['correct horse battery staple', 'PASSWORD_COMMON'], ['1q2w3e4r5t6y', 'PASSWORD_COMMON'], ['my salem.ali house 77', 'PASSWORD_PERSONAL'], ['شارع الورفلي القديم', 'PASSWORD_PERSONAL'],
    ['Karam shop window 5', 'PASSWORD_PERSONAL'], ['my qayd login yes 4', 'PASSWORD_PERSONAL'], [12345678901234, 'PASSWORD_INVALID'], ['كلمة السر كلمة السر', 'PASSWORD_COMMON']]) {
    assert.equal(passwordProblem(pw, who), code, String(pw));
  }
  for (const pw of [PW, PW2, 'يوم ممطر في المدينة', 'z9'.concat('كتاب مفتوح على الطاولة '.repeat(5)).slice(0, 128), 'Tr0ub4dor&3xyzQ', '猫'.repeat(3) + 'kitchen table']) assert.equal(passwordProblem(pw, who), null, pw);
  // NFKC: شكلان للعبارة نفسها كلمة واحدة
  const h = new PasswordHasher({ ...loadConfig(env()), argon2: { memory: 64, passes: 1, parallelism: 1 } });
  const p = { scheme: 'argon2id', salt: Buffer.alloc(16, 3), memory: 64, passes: 1, parallelism: 1, kid: 1 };
  assert.deepEqual(await h.derive('Ａｂｃ ﷲ twelve!', p), await h.derive('Ａｂｃ ﷲ twelve!'.normalize('NFKC'), p));
  const app = await startApp();
  const c = app.client();
  await c.post('/auth/register', { email: 'p4@x.test' });
  const token = await app.link('p4@x.test', 'verify');
  assert.equal((await c.post('/auth/verify-email', { token, displayName: 'س', password: 'short' })).body.error, 'PASSWORD_SHORT');
  must(await c.post('/auth/verify-email', { token, displayName: 'س', password: PW }), 200); // الرفض لم يستهلك الرابط
  for (const drop of ['QAYD_HMAC_KEY', 'QAYD_PEPPER_1', 'QAYD_MFA_KEY_1', 'QAYD_ORIGIN']) {
    const e = env(); delete e[drop];
    assert.throws(() => loadConfig(e), /CONFIG_|Invalid URL/, drop);
  }
  assert.throws(() => loadConfig(env({ QAYD_PEPPER_1: Buffer.alloc(31).toString('base64') })), /CONFIG_SECRET/);
  assert.throws(() => loadConfig(env({ QAYD_MFA_KEY_1: Buffer.alloc(33).toString('base64') })), /CONFIG_SECRET/);
  assert.throws(() => loadConfig(env({ TRUSTED_PROXY_COUNT: 'x' })), /CONFIG_VALUE/);
});

test('S5 ترقية scrypt_argon2id عند الدخول فقط بكلمة صحيحة', async () => {
  const app = await startApp();
  const id = await legacyUser(app, 'old@x.test', 'old123');
  const row = async () => (await app.su.query('SELECT scheme, legacy_salt, verifier FROM app.password_credentials WHERE user_id = $1', [id])).rows[0];
  const before = await row();
  must(await app.client().login('old@x.test', 'wrong123'), 401);
  assert.deepEqual(await row(), before);
  must(await app.client().login('old@x.test', 'old123'), 200);
  const upgraded = await row();
  assert.equal(upgraded.scheme, 'argon2id');
  assert.equal(upgraded.legacy_salt, null);
  assert.notDeepEqual(upgraded.verifier, before.verifier);
  must(await app.client().login('old@x.test', 'old123'), 200);
  must(await app.client().login('old@x.test', 'wrong123'), 401);
  // rehash لا يستبدل كلمة بلا معرفة القديمة
  const a = await connect(app.name, 'qayd_app');
  const k = Buffer.alloc(32, 9);
  assert.equal((await a.query('SELECT app.auth_rehash($1, $2, $3, 256, 1, 1, 1, $4) AS ok', ['old@x.test', k, k.subarray(16), k])).rows[0].ok, false);
});
