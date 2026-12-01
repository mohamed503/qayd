import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { adminCommand } from '../../database/v2/migrate.mjs';
import { sha256 } from '../../server/v2/auth/tokens.js';
import { connect, database, fails, ID, inContext, PORT, token, uid } from './harness.mjs';
import { enableMfa, must, PW, PW2, startApp } from './app.mjs';

const open = (c, n = 1) => c.get(`/companies/${ID.company(n)}`);

test('S10 الخمول والانتهاء والإبطال والتعطيل ⇒ الطلب والسياق التاليان مرفوضان', async () => {
  const app = await startApp();
  const c = await app.user('s10@x.test');
  await app.member(c.id, 1);
  const fresh = async () => { const x = app.client(); await app.resetThrottle(); must(await x.login('s10@x.test'), 200); must(await open(x), 200); return x; };
  const raw = await connect(app.name, 'qayd_app');
  for (const set of ["last_seen_at = now() - interval '12 hours 1 second'", "created_at = now() - interval '7 days 1 second', expires_at = now() - interval '1 second'"]) {
    const x = await fresh();
    await app.su.query(`UPDATE app.sessions SET ${set} WHERE token_hash = $1`, [sha256(x.session)]);
    must(await open(x), 401);
    await fails(inContext(raw, x.session, ID.company(1), () => {}), '28000');
  }
  // الحد بالثانية: 11:59:58 حية
  const alive = await fresh();
  await app.su.query("UPDATE app.sessions SET last_seen_at = now() - interval '11 hours 59 minutes 58 seconds' WHERE token_hash = $1", [sha256(alive.session)]);
  must(await open(alive), 200);
  const age = (await app.su.query("SELECT extract(epoch FROM expires_at - created_at)::int AS s FROM app.sessions WHERE token_hash = $1", [sha256(alive.session)])).rows[0].s;
  assert.equal(age, 7 * 86400);
  const [a, b] = [await fresh(), await fresh()];
  const t = a.session;
  must(await a.post('/auth/logout'), 200);
  assert.equal(a.session, null);
  await fails(inContext(raw, t, ID.company(1), () => {}), '28000');
  must(await open(b), 200);
  must(await b.post('/auth/logout-all'), 200);
  must(await open(alive), 401);
  const d = await fresh();
  await app.su.query("UPDATE app.users SET status = 'disabled' WHERE id = $1", [c.id]);
  must(await open(d), 401);
  await fails(inContext(raw, d.session, ID.company(1), () => {}), '28000');
  await app.resetThrottle();
  must(await app.client().login('s10@x.test'), 401);
  must(await app.client().post('/auth/password/forgot', { email: 's10@x.test' }), 202);
  assert.equal(await app.link('s10@x.test', 'reset'), undefined);
});

test('S11 التدوير: القديم يموت، وتدويران متزامنان ينجح أحدهما، وسقف 20 جلسة', async () => {
  const app = await startApp();
  const c = await app.user('s11@x.test');
  const before = c.session;
  must(await c.post('/auth/reauth', { password: PW }), 200);
  assert.notDeepEqual(c.session, before);
  const old = app.client();
  old.jar['__Host-qayd'] = before.toString('base64url');
  must(await old.get('/auth/me'), 401);
  must(await c.get('/auth/me'), 200);
  const twin = app.client();
  twin.jar = { ...c.jar };
  const rs = await Promise.all([c.post('/auth/reauth', { password: PW }), twin.post('/auth/reauth', { password: PW })]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 401]);
  // الدخول لا يقبل رمزاً يأتي به العميل (تثبيت الجلسة)
  const fixed = app.client();
  fixed.jar['__Host-qayd'] = crypto.randomBytes(32).toString('base64url');
  const planted = fixed.jar['__Host-qayd'];
  must(await fixed.login('s11@x.test'), 200);
  assert.notEqual(fixed.jar['__Host-qayd'], planted);
  for (let i = 0; i < 20; i += 4) {
    await app.resetThrottle();
    const rs4 = await Promise.all(Array.from({ length: 4 }, () => app.client().login('s11@x.test')));
    assert.deepEqual(rs4.map((r) => r.status), [200, 200, 200, 200]);
  }
  assert.equal((await app.su.query('SELECT count(*)::int AS n FROM app.sessions WHERE user_id = $1 AND revoked_at IS NULL', [c.id])).rows[0].n, 20);
  must(await fixed.get('/auth/me'), 401); // الأقدم أُبطل
  // عرض وإبطال جلسة: لي فقط
  const [x, y] = [app.client(), app.client()];
  for (const z of [x, y]) must(await z.login('s11@x.test'), 200);
  const list = must(await x.get('/auth/sessions'), 200).body.items;
  assert.equal(list.length, 20);
  assert.equal(list.filter((s) => s.current).length, 1);
  const target = list.find((s) => !s.current && s.session_id);
  const stranger = await app.user('other11@x.test');
  must(await stranger.post(`/auth/sessions/${target.session_id}/revoke`), 404);
  must(await x.post(`/auth/sessions/${target.session_id}/revoke`), 200);
  must(await x.post(`/auth/sessions/${target.session_id}/revoke`), 404);
});

test('S12 last_seen_at مرة كل 5 دقائق، والسياق READ ONLY', async () => {
  const app = await startApp();
  const c = await app.user('s12@x.test');
  await app.member(c.id, 1);
  const seen = async () => (await app.su.query('SELECT last_seen_at AS s, xmin::text AS x FROM app.sessions WHERE token_hash = $1', [sha256(c.session)])).rows[0];
  const a = await seen();
  for (let i = 0; i < 5; i += 1) must(await open(c), 200);
  assert.deepEqual(await seen(), a); // لا كتابة
  await app.su.query("UPDATE app.sessions SET last_seen_at = now() - interval '5 minutes 1 second' WHERE token_hash = $1", [sha256(c.session)]);
  const b = await seen();
  must(await open(c), 200);
  const d = await seen();
  assert.ok(d.s > b.s);
  must(await open(c), 200);
  assert.deepEqual(await seen(), d);
  // اللمس لا يُحيي ميتة
  await app.su.query("UPDATE app.sessions SET last_seen_at = now() - interval '13 hours' WHERE token_hash = $1", [sha256(c.session)]);
  const raw = await connect(app.name, 'qayd_app');
  assert.equal((await raw.query('SELECT app.auth_touch($1) AS t', [c.session])).rows[0].t, false);
});

test('S35 post-restore يُبطل كل الجلسات والرموز والدعوات', async () => {
  const app = await startApp();
  const c = await app.user('s35@x.test');
  await enableMfa(app, c);
  await app.client().post('/auth/password/forgot', { email: 's35@x.test' });
  const link = await app.link('s35@x.test', 'reset');
  await app.su.query(`INSERT INTO app.invitations (id, company_id, contact, token_hash, invited_by_membership_id, expires_at) VALUES (gen_random_uuid(), $1, 'i@x.test', $2, $3, now() + interval '1 hour')`, [ID.company(1), sha256(token('inv')), uid(1051)]);
  await adminCommand('post-restore', { port: PORT, database: app.name });
  must(await c.get('/auth/me'), 401);
  must(await app.client().post('/auth/password/reset', { token: link, password: PW2 }), 400);
  const { rows: [n] } = await app.su.query(`SELECT (SELECT count(*) FROM app.sessions WHERE revoked_at IS NULL)::int AS s, (SELECT count(*) FROM app.login_devices)::int AS d, (SELECT count(*) FROM app.email_tokens WHERE used_at IS NULL)::int AS e,
    (SELECT count(*) FROM app.mfa_recovery_codes)::int AS r, (SELECT count(*) FROM app.invitations WHERE revoked_at IS NULL AND used_at IS NULL)::int AS i, (SELECT count(*) FROM app.mfa_totp)::int AS m`);
  assert.deepEqual(n, { s: 0, d: 0, e: 0, r: 0, i: 0, m: 1 }); // TOTP نفسه يبقى
  const x = app.client();
  assert.equal(must(await x.login('s35@x.test'), 200).body.mfaRequired, true);
  await adminCommand('purge-auth', { port: PORT, database: app.name });
});

test('S36 السجل الأمني إدراج فقط، وصف لكل حدث', async () => {
  const app = await startApp();
  const c = await app.user('s36@x.test');
  must(await app.client().login('s36@x.test', 'wrong wrong wrong'), 401);
  await app.mails();
  must(await c.post('/auth/reauth', { password: PW }), 200);
  must(await c.post('/auth/password/change', { password: PW2 }), 200);
  const x = app.client();
  must(await x.login('s36@x.test', PW2), 200);
  must(await x.post('/auth/logout'), 200);
  const kinds = (await app.su.query('SELECT kind FROM app.security_events WHERE user_id = $1 ORDER BY at, id', [c.id])).rows.map((r) => r.kind);
  assert.deepEqual(kinds, ['signup', 'login_failed', 'reauth', 'password_changed', 'login', 'logout']);
  for (const sql of ["UPDATE app.security_events SET kind = 'x_y'", 'DELETE FROM app.security_events']) {
    await fails(app.su.query(sql), '23001');
    await app.su.query('SET ROLE qayd_auth');
    await fails(app.su.query(sql), '42501');
    await app.su.query('RESET ROLE');
  }
  assert.equal((await app.su.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'security_events' AND column_name ~ 'mail|subject|token'")).rows[0].n, 0);
});

test('S37 خطط الهوية على 30 ألف مستخدم و100 ألف جلسة', async () => {
  const { name, su } = await database();
  await su.query(`INSERT INTO app.users (id, display_name) SELECT md5('u' || i)::uuid, 'u' FROM generate_series(1, 30000) i;
    INSERT INTO app.user_identities (id, user_id, provider, subject, verified_at) SELECT md5('i' || i)::uuid, md5('u' || i)::uuid, 'email', 'm' || i || '@x.test', now() FROM generate_series(1, 30000) i;
    INSERT INTO app.password_credentials (user_id, scheme, salt, memory_kib, passes, parallelism, pepper_kid, verifier) SELECT md5('u' || i)::uuid, 'argon2id', substr(sha256('s'), 1, 16), 256, 1, 1, 1, sha256('v') FROM generate_series(1, 30000) i;
    INSERT INTO app.sessions (id, user_id, token_hash, pending_mfa, expires_at) SELECT md5('s' || i)::uuid, md5('u' || (i % 30000 + 1))::uuid, sha256(('s' || i)::bytea), false, now() + interval '7 days' FROM generate_series(1, 100000) i;
    INSERT INTO app.company_memberships (id, company_id, user_id) SELECT md5('m' || i)::uuid, '${ID.company(2)}', md5('u' || i)::uuid FROM generate_series(1, 30000) i;
    INSERT INTO app.security_events (id, user_id, kind) SELECT md5('e' || i)::uuid, md5('u' || (i % 30000 + 1))::uuid, 'login' FROM generate_series(1, 60000) i;
    INSERT INTO app.login_devices (id, user_id, token_hash, expires_at) SELECT md5('d' || i)::uuid, md5('u' || i)::uuid, sha256(('d' || i)::bytea), now() + interval '1 day' FROM generate_series(1, 30000) i`);
  await su.query('VACUUM ANALYZE');
  await su.query('SET ROLE qayd_auth');
  const q = [
    ["SELECT user_id FROM app.user_identities WHERE provider = 'email' AND subject = $1", ['m5@x.test']],
    ['SELECT verifier FROM app.password_credentials WHERE user_id = $1', [ID.user(1)]],
    ["SELECT EXISTS (SELECT 1 FROM app.password_credentials c WHERE c.scheme = 'scrypt_argon2id')", []],
    ['SELECT id FROM app.sessions WHERE token_hash = $1', [sha256(token('u1'))]],
    ['SELECT s.id FROM app.sessions s WHERE s.user_id = $1 AND s.revoked_at IS NULL ORDER BY s.created_at DESC OFFSET 19', [ID.user(1)]],
    ['SELECT user_id FROM app.login_devices WHERE token_hash = $1', [sha256(token('u1'))]],
    ['SELECT id FROM app.security_events WHERE user_id = $1 ORDER BY at, id LIMIT 100', [ID.user(1)]],
    ["SELECT m.company_id FROM app.company_memberships m WHERE m.user_id = $1 AND m.status = 'active' ORDER BY m.company_id LIMIT 50", [ID.user(1)]],
    ["SELECT 1 FROM app.company_memberships m WHERE m.company_id = $1 AND m.user_id = $2 AND m.status = 'active'", [ID.company(1), ID.user(1)]],
    ["SELECT id FROM app.company_memberships WHERE company_id = $1 AND status = 'active' AND id > $2 ORDER BY id LIMIT 100", [ID.company(2), uid(0)]],
    ["SELECT failures FROM app.auth_throttle WHERE kind = 'ip' AND key_hash = $1", [sha256(token('u1'))]],
    ['SELECT contact FROM app.email_tokens WHERE token_hash = $1', [sha256(token('u1'))]],
    ['SELECT id FROM app.invitations WHERE token_hash = $1', [sha256(token('u1'))]],
  ];
  await su.query('SET enable_seqscan = off'); // الجداول الفارغة: الفهرس موجود ومستعمل
  for (const [sql, p] of q) {
    const plan = (await su.query(`EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING OFF) ${sql}`, p)).rows.map((r) => r['QUERY PLAN']).join('\n');
    assert.doesNotMatch(plan, /Seq Scan|Rows Removed by Filter: \d{3,}/, `${sql}\n${plan}`);
    assert.match(plan, /Index Cond|Index.*Scan/, `${sql}\n${plan}`);
  }
  await su.query('RESET ROLE');
});
