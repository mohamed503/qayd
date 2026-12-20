import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { connect, fails, ID, ROLE } from './harness.mjs';
import { roleVersion, sleep, world } from './authz.mjs';
import { withCompanyContext } from '../../server/v2/db/context.js';

const A = ID.branch(1, 1);
const B = ID.branch(1, 2);
const soon = () => new Date(Date.now() + 3600e3);
const update = async (w, u, id, permissions, { limits = [], status = 'active', reason = null, name = 'دور' } = {}) =>
  w.cmd(u, 'update_role', [id, await roleVersion(w, id), name, status, permissions, JSON.stringify(limits), reason]);
const createRole = async (w, u, permissions, limits = []) => {
  const id = crypto.randomUUID();
  await w.cmd(u, 'create_role', [id, `k${id.replaceAll('-', '').slice(0, 10)}`, 'دور', permissions, JSON.stringify(limits)]);
  return id;
};

test('P7 نطاق أضيق من المفتاح: رفض يسمّيه، وتعديل دور يكسر منحاً قائماً يُرفض', async () => {
  const w = await world();
  const u = await w.user();
  await w.violates(w.grantCmd(w.OWNER, u.membership, 'company_manager', { branch: A }), '^SCOPE_TOO_NARROW:catalog.manage,courier.manage,customers.merge,fx.feed_settings,inventory.edit_catalog,pos.policies.manage,pos.settings.manage,prices.manage,returns.settings$'); // R6-8: + courier.manage وcustomers.merge (شركة)؛ R6-4C: + fx.feed_settings (شركة)؛ R6-5: + ثلاثة مفاتيح شركة؛ R6-7: + returns.settings (شركة)
  await w.violates(w.grantCmd(w.OWNER, u.membership, 'accountant', { branch: A }), '^SCOPE_TOO_NARROW:courier.manage,customers.merge,fx.feed_settings,payroll.view$'); // R6-8: + ملف المندوب والدمج (شركة)؛ R6-4C: + fx.feed_settings (شركة)
  await w.violates(w.grantCmd(w.OWNER, u.membership, 'cashier', { warehouse: ID.warehouse(1) }), '^SCOPE_TOO_NARROW:branches.view,customers.manage,customers.view,invoices.view,orders.create,orders.view,reservations.take_deposit$'); // R6-8: + العربون (فرع)
  await w.violates(w.grantCmd(w.OWNER, u.membership, 'warehouse_keeper', { register: ID.register(1) }), 'SCOPE_TOO_NARROW:.*inventory.view');
  await w.violates(w.grantCmd(w.OWNER, u.membership, 'cashier', { activity: ID.activity(1) }), '^NOT_BY_ACTIVITY:.*customers.view');
  await w.violates(w.exceptionCmd(w.OWNER, u.membership, 'members.suspend', 'deny', { branch: A }), '^SCOPE_TOO_NARROW:members.suspend$');
  await w.violates(w.exceptionCmd(w.OWNER, u.membership, 'customers.view', 'deny', { activity: ID.activity(1) }), '^NOT_BY_ACTIVITY:customers.view$');
  await w.grantCmd(w.OWNER, u.membership, 'company_manager'); // ضوابط
  await w.grantCmd(w.OWNER, u.membership, 'warehouse_keeper', { warehouse: ID.warehouse(1) });
  const pos = await createRole(w, w.OWNER, ['pos.sell']);
  await w.grantCmd(w.OWNER, u.membership, pos, { register: ID.register(1) });
  await w.grantCmd(w.OWNER, u.membership, pos, { branch: A, activity: ID.activity(1) });
  // تعديل يكسر: مفتاح أوسع، ومفتاح بلا نشاط
  await w.violates(update(w, w.OWNER, pos, ['pos.sell', 'orders.view']), '^SCOPE_TOO_NARROW:orders.view$');
  await w.violates(update(w, w.OWNER, pos, ['pos.sell', 'customers.view']), 'customers.view');
  assert.deepEqual((await w.su.query('SELECT permission_key AS k FROM app.role_permissions WHERE role_id = $1', [pos])).rows, [{ k: 'pos.sell' }]);
  await update(w, w.OWNER, pos, ['pos.sell', 'pos.exchange']);
  assert.equal(await w.can(u, 'pos.exchange', { register: ID.register(1) }), true);
  // نسخة قديمة
  await fails(w.cmd(w.OWNER, 'update_role', [pos, 1, 'x', 'active', ['pos.sell'], '[]', null]), 'P0002');
  // سقف بلا مفتاحه
  await fails(createRole(w, w.OWNER, ['pos.sell'], [{ limit_key: 'pos.discount_max_pct', value: 5 }]), '23514');
});

test('P10 التصعيد مرفوض من كل طريق', async () => {
  const w = await world();
  // مدير بفرع أ: كل مفاتيح الكاشير + إدارة الأدوار في أ فقط
  const admin = await w.user();
  const adminRole = await w.role(['roles.manage', 'members.invite', 'customers.view', 'orders.view', 'orders.create', 'pos.sell', 'pos.discount', 'inventory.view'], { limits: { 'pos.discount_max_pct': 10 } });
  await w.grant(admin, adminRole, { branch: A });
  const t = await w.user();
  const r = async (perms, limits = {}) => w.role(perms, { limits });
  const sells = await r(['pos.sell']);
  await w.grantCmd(admin, t.membership, sells, { branch: A }); // ضابط: ما يملكه بنطاقه
  await w.grantCmd(admin, t.membership, sells, { register: ID.register(1) });
  await w.grantCmd(admin, t.membership, await r(['inventory.view']), { warehouse: ID.warehouse(1) });
  // لنفسه
  await w.violates(w.grantCmd(admin, admin.membership, sells, { branch: A }), '^SELF$');
  await w.violates(w.exceptionCmd(admin, admin.membership, 'orders.view', 'allow', { branch: A }), '^SELF$');
  // أوسع: فرع آخر، مخزن ونقطة الفرع الآخر، الشركة
  for (const s of [{ branch: B }, { warehouse: ID.warehouse(1, 2) }, { register: ID.register(1, 2) }, {}]) await fails(w.grantCmd(admin, t.membership, sells, s), '42501');
  // صاحب roles.manage على الشركة لكن مفاتيحه في أ فقط
  const split = await w.user();
  await w.grant(split, await r(['roles.manage', 'members.invite']));
  await w.grant(split, await r(['pos.sell', 'pos.discount'], { 'pos.discount_max_pct': 10 }), { branch: A });
  await w.grantCmd(split, t.membership, await r(['pos.sell']), { branch: A });
  for (const s of [{ branch: B }, { warehouse: ID.warehouse(1, 2) }, { register: ID.register(1, 2) }, {}]) await w.violates(w.grantCmd(split, t.membership, sells, s), '^NOT_HELD:pos.sell$');
  // مخزن مخدوم لا يُمنح كالمملوك
  await w.su.query('INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) VALUES ($1, $2, $3)', [ID.company(1), A, ID.warehouse(1, 2)]);
  await w.violates(w.grantCmd(split, t.membership, await r(['pos.sell']), { warehouse: ID.warehouse(1, 2) }), '^NOT_HELD:pos.sell$');
  // مفتاح لا يملكه
  await w.violates(w.grantCmd(admin, t.membership, await r(['pos.sell', 'orders.refund']), { branch: A }), '^NOT_HELD:orders.refund$');
  await w.violates(w.grantCmd(admin, t.membership, 'branch_manager', { branch: A }), '^NOT_HELD:');
  // مفتاح عليه منع، ولو على جزء من النطاق أو مخزن يمسه
  const deny = await w.exception(admin, 'pos.sell', 'deny', { register: ID.register(1) });
  await w.violates(w.grantCmd(admin, t.membership, await r(['pos.sell']), { branch: A }), '^NOT_HELD:pos.sell$');
  await w.su.query('UPDATE app.permission_exceptions SET revoked_at = now() WHERE id = $1', [deny]);
  const deny2 = await w.exception(admin, 'pos.sell', 'deny', { warehouse: ID.warehouse(1, 2) }); // مخدوم
  await w.violates(w.grantCmd(admin, t.membership, await r(['pos.sell']), { branch: A }), '^NOT_HELD:pos.sell$');
  await w.su.query('UPDATE app.permission_exceptions SET revoked_at = now() WHERE id = $1', [deny2]);
  const deny3 = await w.exception(admin, 'pos.sell', 'deny', { activity: ID.activity(1) });
  await w.violates(w.grantCmd(admin, t.membership, await r(['pos.sell']), { branch: A }), '^NOT_HELD:pos.sell$');
  await w.su.query('UPDATE app.permission_exceptions SET revoked_at = now() WHERE id = $1', [deny3]);
  // سقف أعلى؛ وبعد النطاق
  await w.violates(w.grantCmd(admin, t.membership, await r(['pos.discount'], { 'pos.discount_max_pct': 11 }), { branch: A }), '^LIMIT:pos.discount_max_pct$');
  await w.grantCmd(admin, t.membership, await r(['pos.discount'], { 'pos.discount_max_pct': 10 }), { branch: A });
  // مدة أطول من مدته: منح مؤقت لا يلد دائماً
  const temp = await w.user();
  await w.grant(temp, await r(['roles.manage', 'orders.view']), { expires: soon() });
  await w.violates(w.grantCmd(temp, t.membership, await r(['orders.view'])), '^NOT_HELD:orders.view$');
  await w.violates(w.grantCmd(temp, t.membership, await r(['orders.view']), { expires: new Date(Date.now() + 7200e3) }), '^NOT_HELD:orders.view$');
  await w.grantCmd(temp, t.membership, await r(['orders.view']), { expires: new Date(Date.now() + 600e3) });
  // استثناء مؤقت لا يُعاد منحه دوراً
  await w.exception(temp, 'customers.view', 'allow');
  await w.violates(w.grantCmd(temp, t.membership, await r(['customers.view']), { expires: new Date(Date.now() + 600e3) }), '^NOT_HELD:customers.view$');
  // عبر استثناء: مفتاح لا يملكه، نطاق أوسع، رفع منع، عالي الخطر
  await w.violates(w.exceptionCmd(admin, t.membership, 'orders.refund', 'allow', { branch: A }), '^NOT_HELD:orders.refund$');
  await fails(w.exceptionCmd(admin, t.membership, 'orders.view', 'allow', { branch: B }), '42501');
  await fails(w.exceptionCmd(w.OWNER, t.membership, 'roles.manage', 'allow'), '23514');
  const lift = await w.exception(t, 'orders.refund', 'deny', { branch: A });
  await w.violates(w.cmd(admin, 'revoke_exception', [lift, 1]), '^NOT_HELD:orders.refund$');
  const own = await w.exception(admin, 'orders.view', 'deny', { branch: A });
  await w.violates(w.cmd(admin, 'revoke_exception', [own, 1]), '^SELF$');
  await w.cmd(w.OWNER, 'revoke_exception', [own, 1]);
  // المالك: لا يُمنح، ولا يُستثنى أو يُسحب من غير مالك
  await w.violates(w.grantCmd(w.OWNER, t.membership, 'owner'), '^OWNER_BY_OFFER_ONLY$');
  const sub = await w.user();
  await w.grant(sub, await r(['roles.manage', 'orders.view', 'members.suspend', 'members.invite']));
  await w.violates(w.exceptionCmd(sub, w.OWNER.membership, 'orders.view', 'deny'), '^OWNER_TARGET$');
  await fails(w.cmd(sub, 'revoke_grant', [(await w.su.query('SELECT id FROM app.role_grants WHERE membership_id = $1', [w.OWNER.membership])).rows[0].id, 1]), '42501');
  await fails(w.cmd(sub, 'set_membership_status', [w.OWNER.membership, 'suspended', await w.version('company_memberships', w.OWNER.membership)]), '42501');
  // منحه هو لا يسحبه ولا يعدّله
  const subGrant = (await w.su.query('SELECT id FROM app.role_grants WHERE membership_id = $1', [sub.membership])).rows[0].id;
  await w.violates(w.cmd(sub, 'revoke_grant', [subGrant, 1]), '^SELF$');
  // عبر تعديل دور يحمله، أو دور يحمله غيره بمفتاح لا يملكه، أو سقف
  const held = (await w.su.query('SELECT role_id FROM app.role_grants WHERE id = $1', [subGrant])).rows[0].role_id;
  await w.violates(update(w, sub, held, ['roles.manage', 'orders.view']), '^(SELF|NOT_HELD)');
  const shared = await r(['orders.view']);
  await w.grantCmd(sub, t.membership, shared);
  await w.violates(update(w, sub, shared, ['orders.view', 'orders.refund']), '^NOT_HELD:orders.refund$');
  await fails(update(w, admin, shared, ['orders.view']), '42501'); // roles.manage بفرع لا يعرّف أدواراً
  // عبر دور جديد، ثم «منح ثم توسيع»
  await w.violates(createRole(w, sub, ['orders.refund']), '^NOT_HELD:orders.refund$');
  await fails(createRole(w, admin, ['pos.sell']), '42501');
  await fails(createRole(w, w.OWNER, ['coa.manage']), '23514');
  await w.violates(createRole(w, w.OWNER, ['pharmacy.substitute_a']), '^NOT_HELD:pharmacy.substitute_a$'); // قدرة غير مبنية لا يملكها أحد
  const fresh = await createRole(w, sub, ['orders.view']);
  await w.grantCmd(sub, t.membership, fresh);
  await w.violates(update(w, sub, fresh, ['orders.view', 'journal.post']), '^NOT_HELD:journal.post$');
  // دور معطّل يُعاد تفعيله بمفتاح لا يملكه المفعّل
  const risky = await r(['orders.refund']);
  await w.su.query("UPDATE app.roles SET status = 'inactive' WHERE id = $1", [risky]);
  await w.violates(update(w, sub, risky, ['orders.refund']), '^NOT_HELD:orders.refund$');
  // عبر دعوة: القواعد نفسها
  const invite = (u, grants) => w.cmd(u, 'invite', [crypto.randomUUID(), `i${crypto.randomUUID().slice(0, 8)}@x.test`, crypto.randomBytes(32), JSON.stringify(grants)]);
  await w.violates(invite(admin, [{ role: ROLE.branch_manager, branch: A }]), '^NOT_HELD:');
  await w.violates(invite(admin, [{ role: ROLE.cashier, branch: A }]), '^NOT_HELD:'); // لا يملك مفاتيح الكاشير كلها
  await fails(invite(admin, [{ role: sells, branch: B }]), '42501');
  await fails(invite(admin, []), '42501'); // بلا منح تحتاج الشركة
  await w.violates(invite(w.OWNER, [{ role: ROLE.owner }]), '^OWNER_BY_OFFER_ONLY$');
  await fails(invite(t, [{ role: sells, branch: A }]), '42501');
  await invite(admin, [{ role: sells, branch: A }]);
  // دور من شركة أخرى
  const foreign = await w.role(['pos.sell'], { n: 2 });
  await w.violates(w.grantCmd(w.OWNER, t.membership, foreign), '^ROLE$');
  await fails(update(w, w.OWNER, foreign, ['pos.sell']), 'P0002');
  // عضو من شركة أخرى
  const alien = await w.user({ 2: 'active' });
  await fails(w.grantCmd(w.OWNER, alien.m[2], sells), 'P0002');
});

test('P14 سباق السحب مع الأمر: لا أمر بعد تثبيت السحب (200 محاولة)', async () => {
  const w = await world();
  // «أمر» يقرر ثم يكتب علامة مع وقت التثبيت النسبي: نجاحه يعني أنه ثبّت قبل السحب
  await w.su.query(`CREATE TABLE test_fixture.acts (n int); GRANT INSERT ON test_fixture.acts TO qayd_owner; SET ROLE qayd_owner;
    CREATE FUNCTION app.t_act(p_n int) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $f$
    BEGIN
      IF NOT app_private.can_for_update('pos.sell', '${A}') THEN RETURN false; END IF;
      PERFORM pg_sleep(0.004);
      INSERT INTO test_fixture.acts VALUES (p_n);
      RETURN true;
    END $f$; GRANT EXECUTE ON FUNCTION app.t_act(int) TO qayd_app; RESET ROLE`);
  const [c1, c2, probe] = [await connect(w.name, 'qayd_app'), await connect(w.name, 'qayd_app'), await connect(w.name)];
  const role = await w.role(['pos.sell']);
  const version = () => w.su.query('SELECT version FROM app.roles WHERE id = $1', [role]).then((r) => r.rows[0].version);
  let done = 0;
  let refused = 0;
  for (let i = 0; i < 200; i += 1) {
    const u = i % 4 === 0 ? await w.user() : w.last;
    if (i % 4 === 0) w.last = u;
    const way = ['grant', 'member', 'exception', 'role'][i % 4];
    const grant = (await w.su.query('SELECT id, version FROM app.role_grants WHERE membership_id = $1 AND revoked_at IS NULL', [u.membership])).rows[0]?.id ?? await w.grant(u, role, { branch: A });
    let committed = false;
    const act = (async () => {
      if (i % 3 === 0) await sleep(2);
      await c1.query('BEGIN');
      try {
        await c1.query('SELECT * FROM app.begin_context($1, $2)', [u.token, ID.company(1)]);
        const ok = (await c1.query('SELECT app.t_act($1) AS r', [i])).rows[0].r;
        // لو ثبت السحب قبل أن يقرر الأمر وقَبِل، فالقفل لم يعمل
        const late = ok && committed;
        await c1.query('COMMIT');
        return { ok, late };
      } catch (e) {
        await c1.query('ROLLBACK');
        assert.ok(['28000', '42501'].includes(e.code), e.message);
        return { ok: false, late: false };
      }
    })();
    const pull = (async () => {
      if (i % 3 === 1) await sleep(2);
      if (way === 'grant') await w.cmd(w.OWNER, 'revoke_grant', [grant, 1], { client: c2 });
      if (way === 'member') await w.cmd(w.OWNER, 'set_membership_status', [u.membership, 'suspended', await w.version('company_memberships', u.membership)], { client: c2 });
      if (way === 'exception') await w.tx(w.OWNER, 1, (c) => c.query("SELECT app.t_set_exception(gen_random_uuid(), $1, 'pos.sell', 'deny', NULL, NULL, NULL, NULL, NULL, NULL)", [u.membership]), { client: c2 });
      if (way === 'role') await w.cmd(w.OWNER, 'update_role', [role, await version(), 'دور', 'inactive', ['pos.sell'], '[]', null], { client: c2 });
      committed = true;
      // بعد COMMIT السحب: ما كتبه الأمر مثبّت الآن أو لن يُكتب أبداً
      return (await probe.query('SELECT count(*)::int AS n FROM test_fixture.acts WHERE n = $1', [i])).rows[0].n;
    })();
    const [a, seen] = await Promise.all([act, pull]);
    assert.equal(a.late, false, `${way} ${i}`);
    assert.equal(seen, a.ok ? 1 : 0, `${way} ${i}: أمر ثبّت بعد السحب`);
    if (a.ok) done += 1; else refused += 1;
    // إعادة الحالة للمحاولة التالية على العضو نفسه
    if (way === 'member') await w.su.query("UPDATE app.company_memberships SET status = 'active' WHERE id = $1", [u.membership]);
    await w.su.query('UPDATE app.permission_exceptions SET revoked_at = now() WHERE membership_id = $1 AND revoked_at IS NULL', [u.membership]);
    if (way === 'role') await w.su.query("UPDATE app.roles SET status = 'active' WHERE id = $1", [role]);
  }
  assert.ok(done > 20 && refused > 20, `${done}/${refused}`);
});

test('P15 الدعوة بمنح: عند القبول بعد سحب صلاحية أو تضييق أو تغيير دور الداعي، وقبول متزامن', async () => {
  const w = await world();
  const { encodeToken, sha256 } = await import('../../server/v2/auth/tokens.js');
  const { startApp, must } = await import('./app.mjs');
  const app = await startApp({ db: { name: w.name, su: w.su } });
  const inviterRole = await w.role(['members.invite', 'roles.manage', 'pos.sell', 'pos.view', 'orders.view']);
  const sells = await w.role(['pos.sell', 'pos.view']);
  const orders = await w.role(['orders.view']);
  const inviter = async (scope = { branch: A }) => { const u = await w.user(); u.grantId = await w.grant(u, inviterRole, scope); return u; };
  let n = 0;
  const invite = async (by, grants, target = null) => {
    n += 1;
    const token = crypto.randomBytes(32);
    const c = target ?? await w.user({});
    await w.cmd(by, 'invite', [crypto.randomUUID(), c.email, sha256(token), JSON.stringify(grants)]);
    return { c, token };
  };
  const accept = async (c, token, client = w.app) => (await client.query('SELECT app.accept_invitation($1, $2) AS r', [c.token, token])).rows[0].r;
  const one = [{ role: sells, branch: A }];
  // ضابط: القبول ينشئ العضوية والمنح معاً، وبنطاقهما
  const boss = await inviter();
  const ok = await invite(boss, [...one, { role: orders, branch: A }]);
  assert.equal(await accept(ok.c, ok.token), ID.company(1));
  assert.equal(await w.can(ok.c, 'pos.sell', { branch: A }), true);
  assert.equal(await w.can(ok.c, 'orders.view', { branch: A }), true);
  assert.equal(await w.can(ok.c, 'pos.sell', { branch: B }), false);
  const refused = async (label, change, grants = one, scope = undefined) => {
    const by = await inviter(scope);
    const i = await invite(by, grants);
    await change(by);
    assert.equal(await accept(i.c, i.token), null, label);
    const left = (await w.su.query('SELECT count(*)::int AS n FROM app.company_memberships WHERE user_id = $1', [i.c.user])).rows[0].n;
    assert.equal(left, 0, `${label}: بلا أثر`);
    assert.equal((await w.su.query('SELECT used_at FROM app.invitations WHERE contact = $1', [i.c.email])).rows[0].used_at, null);
  };
  const q = (sql, p) => w.su.query(sql, p);
  await refused('سحب منح الداعي', (by) => q('UPDATE app.role_grants SET revoked_at = now() WHERE id = $1', [by.grantId]));
  await refused('تضييق نطاقه', async (by) => { await q('UPDATE app.role_grants SET revoked_at = now() WHERE id = $1', [by.grantId]); await w.grant(by, inviterRole, { branch: B }); });
  await refused('منع على مفتاح ممنوح', (by) => w.exception(by, 'pos.view', 'deny', { register: ID.register(1) }));
  await refused('منع members.invite', (by) => w.exception(by, 'members.invite', 'deny'));
  await refused('منع roles.manage', (by) => w.exception(by, 'roles.manage', 'deny', { branch: A }));
  await refused('صار مؤقتاً', async (by) => { await q('UPDATE app.role_grants SET revoked_at = now() WHERE id = $1', [by.grantId]); await w.grant(by, inviterRole, { branch: A, expires: soon() }); });
  await refused('موقوف', (by) => q("UPDATE app.company_memberships SET status = 'suspended' WHERE id = $1", [by.membership]));
  await refused('مستخدم معطّل', (by) => q("UPDATE app.users SET status = 'disabled' WHERE id = $1", [by.user]));
  await refused('دور المدعو زاد مفتاحاً لا يملكه الداعي', async () => { await q("INSERT INTO app.role_permissions VALUES ($1, 'orders.refund')", [sells]); });
  await q("DELETE FROM app.role_permissions WHERE role_id = $1 AND permission_key = 'orders.refund'", [sells]);
  await refused('دور الداعي نقص', async () => { await q("DELETE FROM app.role_permissions WHERE role_id = $1 AND permission_key = 'pos.view'", [inviterRole]); });
  await q("INSERT INTO app.role_permissions VALUES ($1, 'pos.view')", [inviterRole]);
  await refused('بلا منح بعد سحب members.invite', (by) => w.exception(by, 'members.invite', 'deny'), [], {});
  // قبول متزامن ⇒ واحد
  const race = await invite(boss, one);
  const conns = await Promise.all(Array.from({ length: 8 }, () => connect(w.name, 'qayd_app')));
  const out = await Promise.all(conns.map((c) => accept(race.c, race.token, c)));
  assert.equal(out.filter(Boolean).length, 1);
  assert.equal((await q('SELECT count(*)::int AS n FROM app.role_grants g JOIN app.company_memberships m ON m.id = g.membership_id WHERE m.user_id = $1', [race.c.user])).rows[0].n, 1);
  // قبول مع توسيع الدور في اللحظة نفسها: إما قبل التوسيع أو رفض، ولا مفتاح مسرَّب
  for (let i = 0; i < 12; i += 1) {
    const role = await w.role(['pos.sell']);
    const inv = await invite(boss, [{ role, branch: A }]);
    const widen = w.cmd(w.OWNER, 'update_role', [role, 1, 'أوسع', 'active', ['pos.sell', 'orders.refund'], '[]', null], { client: conns[0] });
    const got = accept(inv.c, inv.token, conns[1]);
    await Promise.all([widen, got]);
    if (!await got) assert.equal((await q('SELECT count(*)::int AS n FROM app.company_memberships WHERE user_id = $1', [inv.c.user])).rows[0].n, 0);
  }
  // سباق سحب الداعي مع القبول بقفل مفتوح
  const late = await inviter();
  const li = await invite(late, one);
  await q('BEGIN');
  await q("UPDATE app.company_memberships SET status = 'suspended' WHERE id = $1", [late.membership]);
  const waiting = accept(li.c, li.token, conns[2]);
  await sleep(150);
  await q('COMMIT');
  assert.equal(await waiting, null);
  // منتهي العضوية يعود بمنح الدعوة الجديدة وحدها
  await w.cmd(w.OWNER, 'set_membership_status', [(await q('SELECT id FROM app.company_memberships WHERE user_id = $1', [ok.c.user])).rows[0].id, 'ended', 1]);
  await q('UPDATE app.sessions SET revoked_at = NULL, revoke_reason = NULL WHERE user_id = $1', [ok.c.user]);
  const back = await invite(boss, [{ role: orders, branch: A }], ok.c);
  assert.equal(await accept(ok.c, back.token), ID.company(1));
  assert.equal(await w.can(ok.c, 'pos.sell', { branch: A }), false);
  assert.equal(await w.can(ok.c, 'orders.view', { branch: A }), true);
  // حساب جديد من الرابط: المنح مع الحساب أو لا شيء
  const t = crypto.randomBytes(32);
  await w.cmd(boss, 'invite', [crypto.randomUUID(), 'fresh15@x.test', sha256(t), JSON.stringify(one)]);
  const fresh = app.client();
  must(await fresh.post('/auth/invitations/register', { token: encodeToken(t), displayName: 'جديد', password: 'حصان أزرق يمشي ببطء 9' }), 200);
  const seen = await withCompanyContext(app.pool, { token: fresh.session, companyId: ID.company(1), readOnly: true }, async (c) => (await c.query('SELECT id FROM app.list_registers(NULL)')).rows);
  assert.deepEqual(seen, [{ id: ID.register(1) }]);
  // الإلغاء: صاحب نطاق المنح، لا غيره
  const id = crypto.randomUUID();
  await w.cmd(boss, 'invite', [id, 'cancel15@x.test', crypto.randomBytes(32), JSON.stringify(one)]);
  await fails(w.cmd(await inviter({ branch: B }), 'revoke_invitation', [id]), '42501');
  await w.cmd(boss, 'revoke_invitation', [id]);
});
