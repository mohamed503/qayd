import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { encodeToken, newToken, sha256 } from '../../server/v2/auth/tokens.js';
import { withCompanyContext } from '../../server/v2/db/context.js';
import { fails, ID } from './harness.mjs';
import { must, OPEN_CONTRACTS, PW, startApp } from './app.mjs';

async function company() {
  const app = await startApp();
  await app.su.query(OPEN_CONTRACTS);
  const boss = await app.user('boss@x.test');
  await app.member(boss.id, 1);
  const allow = (id, p, n = 1) => app.su.query('INSERT INTO test_fixture.allowed VALUES ($1, $2, $3)', [ID.company(n), id, p]);
  await allow(boss.id, 'members.invite');
  await allow(boss.id, 'members.suspend');
  const as = (c, sql, params, n = 1) => withCompanyContext(app.pool, { token: c.session, companyId: ID.company(n) }, (x) => x.query(sql, params));
  const invite = async (c, contact, n = 1) => {
    const token = newToken();
    const id = crypto.randomUUID();
    await as(c, 'SELECT app.t_invite($1, $2, $3)', [id, contact, sha256(token)], n);
    return { id, token: encodeToken(token) };
  };
  const status = async (c, user, st, n = 1) => {
    const m = (await app.su.query('SELECT id, version FROM app.company_memberships WHERE company_id = $1 AND user_id = $2', [ID.company(n), user])).rows[0];
    return as(c, 'SELECT app.t_status($1, $2, $3)', [m.id, st, m.version], n);
  };
  const row = async (user, n = 1) => (await app.su.query('SELECT id, status FROM app.company_memberships WHERE company_id = $1 AND user_id = $2', [ID.company(n), user])).rows[0];
  return { app, boss, allow, as, invite, status, row };
}
const accept = (c, token) => c.post('/auth/invitations/accept', { token });

test('S27 الدعوة: سباق، وكل سبب رفض بالرد نفسه', async () => {
  const { app, boss, invite, status, as } = await company();
  const c = await app.user('emp@x.test');
  const i = await invite(boss, 'emp@x.test');
  const race = await Promise.all(Array.from({ length: 8 }, () => accept(c, i.token)));
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 400, 400, 400, 400, 400, 400, 400]);
  must(await c.get(`/companies/${ID.company(1)}`), 200);
  const shapes = new Set();
  const refused = async (cl, t) => { const r = must(await accept(cl, t), 400); shapes.add(JSON.stringify([r.status, r.body.error, Object.keys(r.body)])); };
  await refused(c, i.token); // مستعملة
  await refused(c, encodeToken(newToken()));
  const d = await app.user('emp2@x.test');
  const j = await invite(boss, 'emp2@x.test');
  await refused(await app.user('thief@x.test'), j.token); // بريد آخر، غير عضو
  await app.su.query("UPDATE app.user_identities SET verified_at = NULL WHERE subject = 'emp2@x.test'");
  await refused(d, j.token); // بريد غير موثّق
  await app.su.query("UPDATE app.user_identities SET verified_at = now() WHERE subject = 'emp2@x.test'");
  await app.su.query("ALTER TABLE app.invitations DISABLE TRIGGER t20_identity; UPDATE app.invitations SET expires_at = now() WHERE contact = 'emp2@x.test'; ALTER TABLE app.invitations ENABLE TRIGGER t20_identity");
  await refused(d, j.token); // منتهية
  const k = await invite(boss, 'emp2@x.test');
  await refused(d, j.token); // استُبدلت
  await as(boss, 'SELECT app.t_revoke($1)', [k.id]);
  await refused(d, k.token); // ملغاة
  const l = await invite(boss, 'emp2@x.test');
  await app.su.query("UPDATE app.companies SET status = 'suspended' WHERE id = $1", [ID.company(1)]);
  await refused(d, l.token);
  await app.su.query("UPDATE app.companies SET status = 'active' WHERE id = $1", [ID.company(1)]);
  await app.su.query("DELETE FROM test_fixture.allowed WHERE permission = 'members.invite'");
  await refused(d, l.token); // سُحبت صلاحية الداعي
  await app.su.query("INSERT INTO test_fixture.allowed VALUES ($1, $2, 'members.invite')", [ID.company(1), boss.id]);
  await app.su.query("UPDATE app.company_memberships SET status = 'suspended' WHERE company_id = $1 AND user_id = $2", [ID.company(1), boss.id]);
  await refused(d, l.token); // داعٍ موقوف
  await app.su.query("UPDATE app.company_memberships SET status = 'active' WHERE company_id = $1 AND user_id = $2", [ID.company(1), boss.id]);
  assert.equal(shapes.size, 1);
  must(await accept(d, l.token), 200); // ضابط: الدعوة نفسها سليمة
  // موقوف لا يتجاوز إيقافه بدعوة، ولا دعوة لعضو
  await status(boss, d.id, 'suspended');
  await fails(invite(boss, 'emp2@x.test'), '23505');
  // صلاحية الإرسال نفسها
  await fails(invite(c, 'x9@x.test'), '42501');
  // سباق: إيقاف الداعي مع القبول ⇒ لا قبول بعد إيقاف
  const e = await app.user('emp3@x.test');
  const m = await invite(boss, 'emp3@x.test');
  const lock = await app.su;
  await lock.query('BEGIN');
  await lock.query("UPDATE app.company_memberships SET status = 'suspended' WHERE company_id = $1 AND user_id = $2", [ID.company(1), boss.id]);
  const late = accept(e, m.token);
  await new Promise((r) => { setTimeout(r, 200); });
  await lock.query('COMMIT');
  must(await late, 400);
  // حساب جديد من الرابط: الحساب والعضوية معاً أو لا شيء
  await app.su.query("UPDATE app.company_memberships SET status = 'active' WHERE company_id = $1 AND user_id = $2", [ID.company(1), boss.id]);
  const n = await invite(boss, 'brandnew@x.test');
  const fresh = app.client();
  must(await fresh.post('/auth/invitations/register', { token: n.token, displayName: 'جديد', password: PW }), 200);
  must(await fresh.get(`/companies/${ID.company(1)}`), 200);
  must(await app.client().post('/auth/invitations/register', { token: n.token, displayName: 'جديد', password: PW }), 400);
  const o = await invite(boss, 'never@x.test');
  await app.su.query("DELETE FROM test_fixture.allowed WHERE permission = 'members.invite'");
  must(await app.client().post('/auth/invitations/register', { token: o.token, displayName: 'جديد', password: PW }), 400);
  assert.equal((await app.su.query("SELECT count(*)::int AS n FROM app.user_identities WHERE subject = 'never@x.test'")).rows[0].n, 0);
});

test('S28 العضوية: انتقالات، عودة بالصف نفسه، ولا حذف', async () => {
  const { app, boss, invite, status, row } = await company();
  const c = await app.user('back@x.test');
  must(await accept(c, (await invite(boss, 'back@x.test')).token), 200);
  const first = await row(c.id);
  await status(boss, c.id, 'suspended');
  await status(boss, c.id, 'active');
  await status(boss, c.id, 'ended');
  await fails(status(boss, c.id, 'active'), '23514');
  await fails(status(boss, c.id, 'suspended'), '23514');
  await fails(app.su.query("UPDATE app.company_memberships SET status = 'active', ended_at = NULL WHERE id = $1", [first.id]), '23514');
  await app.resetThrottle();
  must(await c.login('back@x.test'), 200);
  must(await accept(c, (await invite(boss, 'back@x.test')).token), 200);
  assert.deepEqual(await row(c.id), first);
  await fails(app.su.query('DELETE FROM app.company_memberships WHERE id = $1', [first.id]), '23001');
  await fails(app.su.query('UPDATE app.company_memberships SET user_id = $2 WHERE id = $1', [first.id, boss.id]), '23514');
  // نسخة قديمة ⇒ رفض
  await fails(withCompanyContext(app.pool, { token: boss.session, companyId: ID.company(1) }, (x) => x.query('SELECT app.t_status($1, $2, 1)', [first.id, 'suspended'])), 'P0002');
  // لا يمس شركة أخرى: عضوية شركة 2 بسياق شركة 1
  await app.member(c.id, 2);
  const m2 = await row(c.id, 2);
  await fails(withCompanyContext(app.pool, { token: boss.session, companyId: ID.company(1) }, (x) => x.query('SELECT app.t_status($1, $2, 1)', [m2.id, 'suspended'])), 'P0002');
  const ev = (await app.su.query('SELECT array_agg(DISTINCT action ORDER BY action) AS a FROM test_fixture.events')).rows[0].a;
  assert.deepEqual(ev, ['invitation_accepted', 'member_active', 'member_ended', 'member_invited', 'member_suspended']);
});

test('S29 العقود المغلقة: لا أمر شركة يعمل لـ qayd_app ولا قبول دعوة قبل R3-3 وR3-4', async () => {
  const app = await startApp();
  const boss = await app.user('b29@x.test');
  await app.member(boss.id, 1);
  const inside = (sql, p = []) => withCompanyContext(app.pool, { token: boss.session, companyId: ID.company(1) }, (x) => x.query(sql, p));
  for (const sql of [`SELECT app_private.cmd_invite(gen_random_uuid(), 'a@b.c', decode(repeat('00', 32), 'hex'))`, 'SELECT app_private.cmd_revoke_invitation(gen_random_uuid())',
    `SELECT app_private.cmd_set_membership_status(gen_random_uuid(), 'ended', 1)`, `SELECT app_private.authorize(gen_random_uuid(), gen_random_uuid(), 'x')`,
    'SELECT app_private.post_restore()', 'SELECT app_private.revoke_if_no_membership(gen_random_uuid())', `SELECT app_private.redeem_invitation(gen_random_uuid(), '\\x00')`]) await fails(inside(sql), '42501');
  const open = await app.su.query("SELECT p.oid::regprocedure::text AS f FROM pg_proc p WHERE p.pronamespace IN ('app_private'::regnamespace) AND has_function_privilege('qayd_app', p.oid, 'EXECUTE')");
  assert.deepEqual(open.rows, []);
  assert.equal((await app.su.query("SELECT has_schema_privilege('qayd_app', 'app_private', 'USAGE') AS u")).rows[0].u, false);
  // المالك نفسه: الصلاحية المغلقة ترفض
  await app.su.query(`SET ROLE qayd_owner; CREATE FUNCTION app.t29() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $f$ SELECT app_private.cmd_invite(gen_random_uuid(), 'a@b.c', decode(repeat('00', 32), 'hex')) $f$;
    GRANT EXECUTE ON FUNCTION app.t29() TO qayd_app; RESET ROLE`);
  await fails(inside('SELECT app.t29()'), '42501');
  // صلاحية مفتوحة وتدقيق مغلق ⇒ لا أثر أيضاً
  await app.su.query(`SET ROLE qayd_owner; CREATE OR REPLACE FUNCTION app_private.authorize(p_company uuid, p_user uuid, p_permission text) RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS 'SELECT true'; RESET ROLE`);
  await fails(inside('SELECT app.t29()'), '0A000');
  assert.equal((await app.su.query('SELECT count(*)::int AS n FROM app.invitations')).rows[0].n, 0);
});

test('S30 مبدّل الشركات: عضوياتي الفعالة فقط، وترقيم', async () => {
  const app = await startApp();
  const [a, b] = [await app.user('a30@x.test'), await app.user('b30@x.test')];
  await app.member(a.id, 1);
  await app.member(a.id, 2, 'suspended');
  await app.member(b.id, 2);
  await app.member(b.id, 3, 'ended');
  const list = async (c) => (await c.get('/auth/me')).body.companies.map((x) => x.company_id);
  const rs = await Promise.all(Array.from({ length: 40 }, (_, i) => list(i % 2 ? a : b)));
  rs.forEach((r, i) => assert.deepEqual(r, [ID.company(i % 2 ? 1 : 2)]));
  await app.su.query(`INSERT INTO app.companies (id, group_id, name, base_currency, timezone) SELECT gen_random_uuid(), (SELECT id FROM app.company_groups LIMIT 1), 'ش' || i, 'LYD', 'UTC' FROM generate_series(1, 60) i`);
  await app.su.query(`INSERT INTO app.company_memberships (id, company_id, user_id) SELECT gen_random_uuid(), id, $1 FROM app.companies WHERE name LIKE 'ش_%' AND name !~ '^شركة'`, [a.id]);
  const p1 = await list(a);
  assert.equal(p1.length, 50);
  const p2 = (await a.get(`/auth/me?after=${p1.at(-1)}`)).body.companies.map((x) => x.company_id);
  assert.equal(new Set([...p1, ...p2]).size, 61);
});
