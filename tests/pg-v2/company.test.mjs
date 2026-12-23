import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { connect, fails, ID, ROLE, TABLES, uid } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { COMPANY_READS } from '../../server/v2/authz/registry.js';
import { world } from './authz.mjs';

const SPEC = { activity: { name: 'ملابس', sector: 'clothing' }, branch: { name: 'الرئيسي' }, warehouse: { name: 'المحل' } }; // R6-1: الأرقام من العدّاد
const create = (w, u, { group = null, client = w.app, name = 'متجر جديد', currency = 'LYD', tz = 'Africa/Tripoli', spec = SPEC } = {}) =>
  client.query('SELECT app.t_create_company($1, $2, $3, $4, $5, $6, $7, $8) AS id', [u.token, group, name, currency, tz, spec.activity, spec.branch, spec.warehouse]).then((r) => r.rows[0].id);
const call = (w, name, args, client = w.app) => client.query(`SELECT app.t_${name}(${args.map((_, i) => `$${i + 1}`).join(',')}) AS r`, args);

const snapshot = async (w) => {
  const tables = (await w.su.query("SELECT relname AS t FROM pg_class WHERE relnamespace = 'app'::regnamespace AND relkind = 'r' AND relname NOT IN ('sessions') ORDER BY 1")).rows.map((r) => r.t);
  const out = {};
  for (const t of tables) out[t] = (await w.su.query(`SELECT count(*)::int AS n FROM app.${t}`)).rows[0].n;
  return out;
};

test('P20 إنشاء شركة: كلها أو لا شيء، حد 5 بسباق، ومالك وفرع ومخزن بعدها', async () => {
  const w = await world();
  const u = await w.user({});
  const before = await snapshot(w);
  // كل خطوة تفشل عمداً
  const steps = ['company_groups', 'group_memberships', 'group_member_permissions', 'companies', 'activities', 'branches', 'branch_activities', 'warehouses', 'branch_warehouses', 'company_memberships', 'role_grants'];
  await w.su.query("CREATE FUNCTION public.boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$");
  for (const t of steps) {
    await w.su.query(`CREATE TRIGGER zz_boom AFTER INSERT ON app.${t} FOR EACH ROW EXECUTE FUNCTION public.boom()`);
    await fails(create(w, u), 'P0001');
    await w.su.query(`DROP TRIGGER zz_boom ON app.${t}`);
    assert.deepEqual(await snapshot(w), before, t);
  }
  await w.su.query('ALTER TABLE test_fixture.events ADD CONSTRAINT stop CHECK (false)');
  await fails(create(w, u), '23514'); // التدقيق يفشل ⇒ لا شركة
  await w.su.query('ALTER TABLE test_fixture.events DROP CONSTRAINT stop');
  for (const bad of [{ currency: 'xx' }, { tz: 'UTC+3' }, { name: '' }, { spec: { ...SPEC, activity: { name: 'x', sector: 'Bad Sector' } } }, { spec: { ...SPEC, branch: {} } }, { spec: { ...SPEC, warehouse: { name: '' } } }]) await fails(create(w, u, bad));
  assert.deepEqual(await snapshot(w), before);
  // جلسات لا تصلح
  for (const s of ['revoked_at = now(), revoke_reason = $$t$$', 'pending_mfa = true', 'expires_at = now()']) {
    await w.su.query('BEGIN');
    await w.su.query(`UPDATE app.sessions SET ${s} WHERE id = $1`, [u.session]);
    await fails(create(w, u, { client: w.su }), '28000');
    await w.su.query('ROLLBACK');
  }
  await fails(create(w, { token: crypto.randomBytes(32) }), '28000');
  // داخل سياق شركة أخرى ⇒ رفض
  await fails(w.tx(w.OWNER, 1, () => create(w, w.OWNER)), '28000');
  // نجاح: كل ما يلزم، وسياقها لا يتسرب بعد المعاملة
  const id = await create(w, u);
  const row = (await w.su.query(`SELECT c.status, c.sod_mode, c.created_by, c.base_currency, (SELECT count(*)::int FROM app.branches b WHERE b.company_id = c.id AND b.is_default) AS b,
    (SELECT count(*)::int FROM app.branch_warehouses x WHERE x.company_id = c.id) AS l, (SELECT count(*)::int FROM app.branch_activities x WHERE x.company_id = c.id) AS a,
    (SELECT kind FROM app.warehouses x WHERE x.company_id = c.id) AS k, (SELECT role_id FROM app.role_grants g WHERE g.company_id = c.id) AS r FROM app.companies c WHERE c.id = $1`, [id])).rows[0];
  assert.deepEqual(row, { status: 'active', sod_mode: 'self_approval_logged', created_by: u.user, base_currency: 'LYD', b: 1, l: 1, a: 1, k: 'sales', r: ROLE.owner });
  assert.equal((await w.app.query('SELECT app.company_id() AS c')).rows[0].c, null);
  await w.app.query('BEGIN');
  await w.app.query('SELECT * FROM app.begin_context($1, $2)', [u.token, id]);
  assert.equal((await w.app.query('SELECT count(*)::int AS n FROM app.list_branches(NULL)')).rows[0].n, 1);
  await w.app.query('ROLLBACK');
  assert.ok((await w.su.query('SELECT mfa_grace_started_at AS g FROM app.users WHERE id = $1', [u.user])).rows[0].g);
  // تراجع نقطة حفظ يزيل السياق الموقَّع داخلياً
  await w.app.query('BEGIN');
  await w.app.query('SAVEPOINT s');
  await create(w, u);
  assert.ok((await w.app.query('SELECT app.company_id() AS c')).rows[0].c);
  await w.app.query('ROLLBACK TO s');
  assert.equal((await w.app.query('SELECT app.company_id() AS c')).rows[0].c, null);
  await w.app.query('COMMIT');
  // 20 متزامنة لمستخدم واحد ⇒ 5 بالضبط (منها الأولى)، و20 لمستخدمين مختلفين ⇒ كلها
  const conns = await Promise.all(Array.from({ length: 10 }, () => connect(w.name, 'qayd_app')));
  const burst = (who) => Promise.all(Array.from({ length: 20 }, (_, i) => create(w, who(i), { client: conns[i % 10] }).then(() => 1, (e) => { assert.equal(e.code, '54000'); return 0; })));
  assert.equal((await burst(() => u)).reduce((a, b) => a + b), 4);
  assert.equal((await w.su.query('SELECT count(*)::int AS n FROM app.companies WHERE created_by = $1', [u.user])).rows[0].n, 5);
  const many = [];
  for (let i = 0; i < 20; i += 1) many.push(await w.user({}));
  assert.equal((await burst((i) => many[i])).reduce((a, b) => a + b), 20);
  // الحد إعداد منصة
  await w.su.query('UPDATE app.platform_settings SET max_companies_per_user = 6');
  await create(w, u);
  await fails(create(w, u), '54000');
  // كل شركة جديدة لها مالك وفرع افتراضي
  assert.equal((await w.su.query(`SELECT count(*)::int AS n FROM app.companies c WHERE NOT EXISTS (SELECT 1 FROM app.role_grants g WHERE g.company_id = c.id AND g.role_id = $1)
    OR NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c.id AND b.is_default)`, [ROLE.owner])).rows[0].n, 0);
});

test('P21 لا طريق آخر لتوقيع سياق', async () => {
  const w = await world();
  const sign = `SELECT app_private.sign_context('${ID.company(2)}', '${ID.user(1)}', '${uid(950001)}')`;
  await fails(w.app.query(sign), '42501');
  for (const r of ['qayd_owner', 'qayd_authz', 'qayd_ops', 'qayd_worker', 'qayd_backup', 'qayd_support', 'qayd_migrator', 'qayd_app']) {
    await w.su.query(`SET ROLE ${r}`);
    await fails(w.su.query(sign), '42501');
    await w.su.query('RESET ROLE');
  }
  const can = await w.su.query("SELECT rolname AS r FROM pg_roles WHERE rolname LIKE 'qayd%' AND has_function_privilege(oid, 'app_private.sign_context(uuid, uuid, uuid)', 'EXECUTE') ORDER BY 1");
  assert.deepEqual(can.rows.map((r) => r.r), ['qayd_auth', 'qayd_context']);
  // الوحيد بين دوال qayd_auth الذي يستدعيها، وبلا EXECUTE لأحد
  const callers = (await w.su.query("SELECT p.proname AS f, pg_get_userbyid(p.proowner) AS o FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname LIKE 'app%' AND p.prosrc LIKE '%sign_context%' AND p.proname NOT LIKE 't\\_%' ORDER BY 1")).rows;
  // R6-5 (0094، 0095): سياق الكاشير من جلسة جهاز حية + مشغّل حي على نقطة البيع نفسها، وموافقة المشرف بـPIN على الجهاز نفسه
  assert.deepEqual(callers, [{ f: 'begin_context', o: 'qayd_context' }, { f: 'begin_operator_context', o: 'qayd_auth' }, { f: 'cmd_create_company', o: 'qayd_auth' }, { f: 'pos_pin_approve', o: 'qayd_auth' }]);
  for (const f of ['app_private.cmd_create_company(bytea, uuid, text, text, text, jsonb, jsonb, jsonb)', 'app_private.create_company_rows(uuid, text, text, text, jsonb, jsonb, jsonb)']) {
    assert.equal((await w.su.query("SELECT has_function_privilege('qayd_app', $1, 'EXECUTE') AS x", [f])).rows[0].x, false);
  }
  // صفوف الشركة بلا توقيع: RLS يمنعها ولو نودي الداخلي مباشرة
  await w.su.query('SET ROLE qayd_auth');
  await fails(w.su.query("SELECT app_private.create_company_rows($1, 'x', 'LYD', 'UTC', '{}', '{}', '{}')", [uid(1)]));
  await w.su.query('RESET ROLE');
});

const groupCan = async (w, u, n) => (await w.su.query("SELECT app_private.group_can($1, $2, 'group.reports.view') AS r", [u.user, ID.company(n)])).rows[0].r;

test('P23 عضو مجموعة بلا منح ⇒ صفر، والشركة الجديدة لا تظهر، ولا يرفع نفسه', async () => {
  const w = await world();
  const boss = await w.user({});
  const first = await create(w, boss);
  const group = (await w.su.query('SELECT group_id AS g FROM app.companies WHERE id = $1', [first])).rows[0].g;
  const m = await w.user({});
  const mid = crypto.randomUUID();
  await fails(call(w, 'group_add_member', [m.token, crypto.randomUUID(), group, m.user]), '42501'); // غير عضو
  await call(w, 'group_add_member', [boss.token, mid, group, m.user]);
  const gcan = async (company) => (await w.su.query("SELECT app_private.group_can($1, $2, 'group.reports.view') AS r", [m.user, company])).rows[0].r;
  assert.equal(await gcan(first), false);
  await fails(w.app.query('SELECT * FROM app.begin_context($1, $2)', [m.token, first]), '28000'); // عضوية المجموعة ليست عضوية شركة
  await fails(create(w, m, { group }), '42501');
  // منح المالك لشركة بعينها
  const own = async (name, args, company = first, who = boss) => {
    await w.app.query('BEGIN');
    try { await w.app.query('SELECT * FROM app.begin_context($1, $2)', [who.token, company]); const r = await call(w, name, args); await w.app.query('COMMIT'); return r; } catch (e) { await w.app.query('ROLLBACK'); throw e; }
  };
  const gg = crypto.randomUUID();
  await own('group_grant', [gg, mid, 'group.reports.view']);
  assert.equal(await gcan(first), true);
  const second = await create(w, boss, { group });
  assert.equal(await gcan(second), false); // الجديدة لا تظهر
  await fails(w.app.query('SELECT * FROM app.begin_context($1, $2)', [m.token, second]), '28000');
  // تصعيد: نفسه، مفتاح لا يملكه، عضو مجموعة أخرى، غير مالك
  await fails(call(w, 'group_set_permission', [m.token, mid, 'group.companies.create', true]), '42501');
  const bm = (await w.su.query('SELECT id FROM app.group_memberships WHERE group_id = $1 AND user_id = $2', [group, boss.user])).rows[0].id;
  await call(w, 'group_set_permission', [boss.token, mid, 'group.members.manage', true]);
  await fails(call(w, 'group_set_permission', [m.token, mid, 'group.companies.create', true]), '42501');
  const m3 = await w.user({});
  const mid3 = crypto.randomUUID();
  await call(w, 'group_add_member', [m.token, mid3, group, m3.user]);
  await fails(call(w, 'group_set_permission', [m.token, mid3, 'group.companies.create', true]), '42501'); // لا يملكه
  await fails(call(w, 'group_set_permission', [boss.token, mid, 'group.reports.view', true]));
  const alienGroup = (await w.su.query('INSERT INTO app.group_memberships (id, group_id, user_id) VALUES (gen_random_uuid(), $1, $2) RETURNING id', [uid(1), m3.user])).rows[0].id;
  await fails(own('group_grant', [crypto.randomUUID(), alienGroup, 'group.reports.view']), 'P0002');
  await fails(call(w, 'group_set_status', [m.token, alienGroup, 'ended']), '42501');
  const emp = await w.user({});
  await w.su.query('INSERT INTO app.company_memberships (id, company_id, user_id) VALUES ($1, $2, $3)', [crypto.randomUUID(), first, emp.user]);
  await fails(own('group_grant', [crypto.randomUUID(), mid3, 'group.reports.view'], first, emp), '42501');
  // لا مجموعة بلا مدير أعضاء
  await call(w, 'group_set_permission', [boss.token, mid, 'group.members.manage', false]);
  await fails(call(w, 'group_set_permission', [boss.token, bm, 'group.members.manage', false]), '23514');
  await fails(call(w, 'group_set_status', [boss.token, bm, 'suspended']), '23514');
  // إيقاف العضو أو السحب أو تعطيله أو أرشفة المجموعة أو إيقاف الشركة ⇒ صفر فوراً
  await call(w, 'group_set_status', [boss.token, mid, 'suspended']);
  assert.equal(await gcan(first), false);
  await fails(own('group_grant', [crypto.randomUUID(), mid, 'group.reports.view']), 'P0002');
  await call(w, 'group_set_status', [boss.token, mid, 'active']);
  for (const [sql, back] of [["UPDATE app.users SET status = 'disabled' WHERE id = '" + m.user + "'", "UPDATE app.users SET status = 'active' WHERE id = '" + m.user + "'"],
    [`UPDATE app.company_groups SET status = 'archived' WHERE id = '${group}'`, `UPDATE app.company_groups SET status = 'active' WHERE id = '${group}'`],
    [`UPDATE app.companies SET status = 'suspended' WHERE id = '${first}'`, `UPDATE app.companies SET status = 'active' WHERE id = '${first}'`]]) {
    await w.su.query(sql);
    assert.equal(await gcan(first), false, sql);
    await w.su.query(back);
    assert.equal(await gcan(first), true);
  }
  await own('group_revoke', [gg]);
  assert.equal(await gcan(first), false);
  assert.equal(await groupCan(w, m, 1), false);
});

test('P24 نقل شركة: طرفان بإعادة مصادقة، متزامن، وينهي المنح القديمة', async () => {
  const w = await world();
  const [seller, buyer] = [await w.user({}), await w.user({})];
  const company = await create(w, seller);
  const groupOf = async (c) => (await w.su.query('SELECT group_id AS g FROM app.companies WHERE id = $1', [c])).rows[0].g;
  const [from, to] = [await groupOf(company), await groupOf(await create(w, buyer))];
  const inside = async (u, name, args, client = w.app) => {
    await client.query('BEGIN');
    try { await client.query('SELECT * FROM app.begin_context($1, $2)', [u.token, company]); await call(w, name, args, client); await client.query('COMMIT'); } catch (e) { await client.query('ROLLBACK'); throw e; }
  };
  const watcher = await w.user({});
  const wm = crypto.randomUUID();
  await call(w, 'group_add_member', [seller.token, wm, from, watcher.user]);
  await inside(seller, 'group_grant', [crypto.randomUUID(), wm, 'group.reports.view']);
  const sees = async () => (await w.su.query("SELECT app_private.group_can($1, $2, 'group.reports.view') AS r", [watcher.user, company])).rows[0].r;
  assert.equal(await sees(), true);
  const request = async (u = seller, g = to) => { const id = crypto.randomUUID(); await inside(u, 'request_transfer', [id, g]); return id; };
  const accept = (u, id, client) => call(w, 'accept_transfer', [u.token, id], client);
  const reauth = (u, fresh) => w.su.query(`UPDATE app.sessions SET reauth_at = now() - interval '${fresh ? 0 : 11} minutes' WHERE id = $1`, [u.session]);
  // طرف واحد لا يكفي، وبلا إعادة مصادقة لا
  await reauth(seller, false);
  await fails(request(), 'QDRAU');
  await reauth(seller, true);
  const emp = await w.user({});
  await w.su.query('INSERT INTO app.company_memberships (id, company_id, user_id) VALUES (gen_random_uuid(), $1, $2)', [company, emp.user]);
  await fails(request(emp), '42501');
  await fails(request(seller, from), '23514');
  const a = await request();
  assert.equal(await groupOf(company), from);
  await fails(accept(seller, a), 'P0002'); // ليس في المجموعة الجديدة
  await fails(accept(watcher, a), 'P0002');
  await reauth(buyer, false);
  await fails(accept(buyer, a), 'QDRAU');
  await reauth(buyer, true);
  await fails(accept(buyer, crypto.randomUUID()), 'P0002');
  // ملغى، ومستبدل، ومنتهٍ، وطالب فقد ملكيته
  const b = await request();
  await fails(accept(buyer, a), 'P0002');
  await inside(seller, 'cancel_transfer', [b]);
  await fails(accept(buyer, b), 'P0002');
  const c = await request();
  await w.su.query('ALTER TABLE app.company_transfers DISABLE TRIGGER USER');
  await w.su.query('UPDATE app.company_transfers SET expires_at = now() WHERE id = $1', [c]);
  await w.su.query('ALTER TABLE app.company_transfers ENABLE TRIGGER USER');
  await fails(accept(buyer, c), 'P0002');
  const d = await request();
  await w.su.query("INSERT INTO app.role_grants (id, company_id, membership_id, role_id, granted_by) SELECT gen_random_uuid(), m.company_id, m.id, $2, m.user_id FROM app.company_memberships m WHERE m.company_id = $1 AND m.user_id = $3", [company, ROLE.owner, emp.user]);
  await w.su.query('UPDATE app.role_grants g SET revoked_at = now() FROM app.company_memberships m WHERE m.id = g.membership_id AND m.user_id = $1 AND g.company_id = $2', [seller.user, company]);
  await fails(accept(buyer, d), 'P0002');
  assert.equal(await sees(), true);
  // متزامن: قبولان ⇒ واحد؛ وقبول مع إلغاء ⇒ أحدهما
  const e = await request(emp);
  const [c1, c2] = [await connect(w.name, 'qayd_app'), await connect(w.name, 'qayd_app')];
  const out = await Promise.all([accept(buyer, e, c1), accept(buyer, e, c2)].map((p) => p.then(() => 1, (x) => { assert.equal(x.code, 'P0002'); return 0; })));
  assert.equal(out.reduce((x, y) => x + y), 1);
  assert.equal(await groupOf(company), to);
  assert.equal(await sees(), false);
  assert.equal((await w.su.query('SELECT count(*)::int AS n FROM app.group_grants WHERE company_id = $1 AND revoked_at IS NULL', [company])).rows[0].n, 0);
  assert.equal((await w.su.query('SELECT count(*)::int AS n FROM app.group_grants WHERE company_id = $1', [company])).rows[0].n, 1); // التاريخ باقٍ
  for (let i = 0; i < 10; i += 1) {
    const [x, y] = i % 2 ? [from, seller] : [to, buyer];
    const target = await groupOf(company) === x ? (x === from ? [to, buyer] : [from, seller]) : [x, y];
    const t = await request(emp, target[0]);
    const r = await Promise.all([accept(target[1], t, c1), inside(emp, 'cancel_transfer', [t], c2)].map((p) => p.then(() => 1, (z) => { assert.equal(z.code, 'P0002'); return 0; })));
    assert.equal(r.reduce((p, q) => p + q), 1, `${i}`);
  }
});

test('P25 مدير المنصة: صفر صفوف في كل جدول ومسار، وبلا MFA مرفوض', async () => {
  const w = await world({ direct: true });
  const app = await startApp({ db: { name: w.name, su: w.su } });
  const x = await app.user('admin25@x.test');
  await w.su.query('INSERT INTO app.platform_admins (user_id) VALUES ($1)', [x.id]);
  const is = async () => (await w.su.query('SELECT app_private.is_platform_admin($1) AS r', [x.session])).rows[0].r;
  assert.equal(await is(), false); // بلا MFA، وبلا مهلة
  const { enableMfa } = await import('./app.mjs');
  await enableMfa(app, x);
  assert.equal(await is(), true);
  for (const path of Object.keys(COMPANY_READS)) {
    const url = path.replace('{id}', ID.company(1)).replace('{member}', uid(1051)).replace('{role}', ROLE.cashier).replace('{product}', uid(1)).replace('{warehouse}', ID.warehouse(1)).replace('{document}', uid(1)).replace('{reservation}', uid(1)).replace('{transfer}', uid(1)).replace('{count}', uid(1)).replace('{lot}', uid(1)).replace('{unit}', uid(1)).replace('{request}', uid(1)).replace('{account}', uid(1)).replace('{entry}', uid(1)).replace('{party}', uid(1)).replace('{payment}', uid(1)).replace('{period}', uid(1)).replace('{draft}', uid(1)).replace('{run}', uid(1)).replace('{reconciliation}', uid(1)).replace('{invoice}', uid(1)).replace('{supplier}', uid(1)).replace('{order}', uid(1)).replace('{receipt}', uid(1)).replace('{landed_cost}', uid(1)).replace('{return}', uid(1)).replace('{shift}', uid(1)).replace('{list}', uid(1)).replace('{manifest}', uid(1)).replace('{remittance}', uid(1)); // R6-5..R6-9
    assert.equal(must(await x.get(url), 403).body.error, 'COMPANY_FORBIDDEN', path);
  }
  for (const n of [1, 2, 3]) await fails(w.app.query('SELECT * FROM app.begin_context($1, $2)', [x.session, ID.company(n)]), '28000');
  for (const t of TABLES) assert.equal((await w.app.query(`SELECT count(*)::int AS n FROM app.${t}`)).rows[0].n, 0, t);
  assert.deepEqual(must(await x.get('/auth/me'), 200).body.companies, []);
  await w.su.query("UPDATE app.platform_admins SET status = 'revoked'");
  assert.equal(await is(), false);
  // لا سياسة ولا دالة تفتح بيانات شركة لمدير منصة
  const open = await w.su.query("SELECT tablename FROM pg_policies WHERE schemaname = 'app' AND (qual LIKE '%platform%' OR with_check LIKE '%platform%')");
  assert.deepEqual(open.rows, []);
  const uses = await w.su.query("SELECT p.proname AS f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname LIKE 'app%' AND p.prosrc ~ 'platform_admin' ORDER BY 1");
  assert.deepEqual(uses.rows.map((r) => r.f), ['is_platform_admin']);
});
