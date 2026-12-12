import assert from 'node:assert/strict';
import test from 'node:test';
import { fails, uid, ID, ROLE } from './harness.mjs';
import { rng, world } from './authz.mjs';

const A = ID.branch(1, 1);
const B = ID.branch(1, 2);
const W = (i) => ID.warehouse(1, i); // 1 و3 و4 عهدة أ، 2 عهدة ب؛ أ يبيع من 1، وب من 2
const R = (i) => ID.register(1, i);
const list = (w, u, fn) => w.tx(u, 1, async (c) => (await c.query(`SELECT id FROM app.list_${fn}(NULL)`)).rows.map((r) => r.id));

test('P4 كاشير أ: البيع في أ نعم وفي ب لا، وقوائم ب غير مرئية', async () => {
  const w = await world();
  const u = await w.user();
  await w.grant(u, 'cashier', { branch: A });
  for (const t of [{ branch: A }, { register: R(1) }, { branch: A, register: R(1), warehouse: W(1) }, { warehouse: W(1) }]) assert.equal(await w.can(u, 'pos.sell', t), true, JSON.stringify(t));
  for (const t of [{ branch: B }, { register: R(2) }, { branch: B, register: R(2), warehouse: W(2) }, { warehouse: W(2) }, {},
    { branch: A, register: R(2) }, { branch: A, warehouse: W(2) }, { branch: ID.branch(2) }, { register: ID.register(2) }, { branch: uid(1) }]) assert.equal(await w.can(u, 'pos.sell', t), false, JSON.stringify(t));
  assert.deepEqual(await list(w, u, 'branches'), [A]);
  assert.deepEqual(await list(w, u, 'warehouses'), [W(1), W(3), W(4)]);
  assert.deepEqual(await list(w, u, 'registers'), [R(1)]);
  assert.equal((await list(w, u, 'activities')).length, 2); // بيانات شركة قصيرة
  for (const fn of ['members', 'roles']) await fails(list(w, u, fn), '42501');
  const all = await w.tx(w.OWNER, 1, async (c) => (await c.query("SELECT app.t_scope_branches('pos.sell', NULL) AS b, app.t_scope_is_all('pos.sell', NULL) AS a")).rows[0]);
  assert.deepEqual([all.b.sort(), all.a], [[A, B], true]);
  // مستوى الشركة يحتاج منحاً بلا نطاق
  assert.equal(await w.can(u, 'orders.create'), false);
  assert.equal(await w.can(w.OWNER, 'orders.create'), true);
  // بلا منح: لا شيء، والمفتاح المجهول خطأ برمجة لا رفض
  const none = await w.user();
  assert.equal(await w.can(none, 'pos.sell', { branch: A }), false);
  await fails(list(w, none, 'branches'), '42501');
  await fails(w.can(u, 'pos.sel', { branch: A }), '22023');
  await fails(w.limit(u, 'pos.nothing'), '22023');
});

test('P5 مخزن مخدوم: رؤية وبيع نعم؛ جرد وتسوية وتحويل لا', async () => {
  const w = await world();
  await w.su.query('INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) VALUES ($1, $2, $3)', [ID.company(1), A, W(2)]);
  const u = await w.user();
  await w.grant(u, 'branch_manager', { branch: A });
  for (const t of [{ warehouse: W(2) }, { branch: A, warehouse: W(2) }]) {
    for (const p of ['inventory.view', 'pos.sell']) assert.equal(await w.can(u, p, t), true, p);
    for (const p of ['audit.count', 'inventory.adjust', 'inventory.receive', 'transfers.create', 'transfers.approve', 'stock_requests.respond']) assert.equal(await w.can(u, p, t), false, p);
  }
  for (const p of ['audit.count', 'inventory.adjust', 'transfers.create']) assert.equal(await w.can(u, p, { warehouse: W(1) }), true, p); // عهدته
  assert.deepEqual((await list(w, u, 'warehouses')).sort(), [W(1), W(2), W(3), W(4)]);
  // منح نقطة بيع يبيع من مخدوم فرعها، لا من غيره، ولا يجرد
  const c = await w.user();
  await w.grant(c, await w.role(['pos.sell', 'pos.view']), { register: R(1) });
  assert.equal(await w.can(c, 'pos.sell', { register: R(1), warehouse: W(2) }), true);
  assert.equal(await w.can(c, 'pos.sell', { register: R(1), warehouse: W(3) }), false);
  assert.equal(await w.can(c, 'pos.sell', { register: R(2), warehouse: W(2) }), false);
  assert.equal(await w.can(c, 'pos.sell', { branch: A }), false);
  // منع على فرع يمس المخدوم أيضاً
  await w.exception(u, 'inventory.view', 'deny', { branch: A });
  assert.equal(await w.can(u, 'inventory.view', { warehouse: W(2) }), false);
});

// نموذج مرجعي من نص R2-01 §5 مستقل عن SQL: لكل قاعدة «امتداد»، وكل جزء من الهدف يجب أن يقع فيه.
function model(world, member, key, target, acts) {
  const regs = new Map(world.registers.map((r) => [r.id, r.branch]));
  const homes = new Map(world.warehouses.map((x) => [x.id, x.home]));
  const serves = (b, x) => world.links.some((l) => l.branch === b && l.warehouse === x);
  // هدف متسق؟
  if (target.register && !regs.has(target.register)) return false;
  if (target.branch && !world.branches.includes(target.branch)) return false;
  if (target.warehouse && !homes.has(target.warehouse)) return false;
  if (acts.some((a) => !world.activities.includes(a))) return false;
  if (target.register && target.branch && regs.get(target.register) !== target.branch) return false;
  const where = target.branch || (target.register ? regs.get(target.register) : null);
  if (where && target.warehouse && homes.get(target.warehouse) !== where && !serves(where, target.warehouse)) return false;
  const lookOrSell = key === 'inventory.view' || key === 'pos.sell';
  const covers = (r) => {
    if (!r.branch && !r.warehouse && !r.register) return true;
    if (!target.branch && !target.warehouse && !target.register) return false;
    if (r.branch) {
      const inside = { branch: (b) => b === r.branch, register: (x) => regs.get(x) === r.branch, warehouse: (x) => homes.get(x) === r.branch || (lookOrSell && serves(r.branch, x)) };
      return ['branch', 'register', 'warehouse'].every((k) => !target[k] || inside[k](target[k]));
    }
    if (r.warehouse) return target.warehouse === r.warehouse && !target.branch && !target.register;
    return target.register === r.register && (!target.warehouse || (lookOrSell && serves(regs.get(r.register), target.warehouse)));
  };
  const live = member.rules.filter((r) => !r.revoked && !r.expired && !r.inactive && r.keys.includes(key));
  const allowAct = (r) => !r.activity || (acts.length > 0 && acts.every((a) => a === r.activity));
  const denyAct = (r) => !r.activity || acts.length === 0 || acts.includes(r.activity);
  return live.some((r) => r.effect === 'allow' && covers(r) && allowAct(r)) && !live.some((r) => r.effect === 'deny' && covers(r) && denyAct(r));
}

test('P6 المصفوفة: 20 ألف حالة عشوائية = النموذج المرجعي، والنطاق = القرار على كل هدف', async () => {
  const w = await world();
  const { su } = w;
  const g = rng(20261201);
  // فرع ثالث بنقطة، ومخزن مخدوم من فرعين
  await su.query("INSERT INTO app.branches (id, company_id, code, name) VALUES ($1, $2, 'B3', 'ثالث')", [uid(6000001), ID.company(1)]);
  await su.query("INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) VALUES ($1, $2, $3, 'W9', 'ت', 'sales')", [uid(6000002), ID.company(1), uid(6000001)]);
  for (const [b, x] of [[uid(6000001), uid(6000002)], [A, uid(6000002)], [B, W(3)], [uid(6000001), W(1)]]) await su.query('INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) VALUES ($1, $2, $3)', [ID.company(1), b, x]);
  await su.query("INSERT INTO app.pos_registers (id, company_id, branch_id, default_warehouse_id, code, name) VALUES ($1, $2, $3, $4, 'R9', 'ت')", [uid(6000003), ID.company(1), uid(6000001), uid(6000002)]);
  const rows = async (sql) => (await su.query(sql, [ID.company(1)])).rows;
  const model1 = { branches: (await rows('SELECT id FROM app.branches WHERE company_id = $1')).map((r) => r.id), activities: (await rows('SELECT id FROM app.activities WHERE company_id = $1')).map((r) => r.id),
    warehouses: await rows('SELECT id, home_branch_id AS home FROM app.warehouses WHERE company_id = $1'), registers: await rows('SELECT id, branch_id AS branch FROM app.pos_registers WHERE company_id = $1'),
    links: await rows('SELECT branch_id AS branch, warehouse_id AS warehouse FROM app.branch_warehouses WHERE company_id = $1') };
  // مفتاح من كل درجة ومخدوم وغيره
  const KEYS = ['journal.post', 'orders.create', 'inventory.view', 'inventory.adjust', 'pos.sell', 'catalog.view', 'coa.manage', 'stock_requests.create'].filter((k) => k !== 'coa.manage').concat('templates.apply');
  const roles = [];
  for (let i = 0; i < 12; i += 1) {
    const keys = KEYS.filter(() => g.bool(0.6));
    if (keys.length === 0) keys.push(g.pick(KEYS));
    const id = await w.role(keys);
    const inactive = i % 6 === 5;
    if (inactive) await su.query("UPDATE app.roles SET status = 'inactive' WHERE id = $1", [id]);
    roles.push({ id, keys, inactive });
  }
  const scope = () => {
    const s = { branch: null, warehouse: null, register: null, activity: g.bool(0.3) ? g.pick(model1.activities) : null };
    const k = g.pick(['company', 'company', 'branch', 'branch', 'warehouse', 'register']);
    if (k === 'branch') s.branch = g.pick(model1.branches);
    if (k === 'warehouse') s.warehouse = g.pick(model1.warehouses).id;
    if (k === 'register') s.register = g.pick(model1.registers).id;
    return s;
  };
  const members = [];
  for (let i = 0; i < 100; i += 1) {
    const u = await w.user({ 1: 'active' }, { mfa: true });
    u.rules = [];
    const seen = new Set();
    const n = 1 + Math.floor(g.next() * 6);
    for (let j = 0; j < n; j += 1) {
      const s = scope();
      const expired = g.bool(0.1);
      const revoked = g.bool(0.1);
      const exception = g.bool(0.3);
      if (exception) {
        const effect = g.bool(0.4) ? 'deny' : 'allow';
        // الخطر العالي لا يُسمح باستثناء (مراجعة R5-2: journal.post صار high)
        const key = g.pick(KEYS.filter((k) => effect === 'deny' || !['templates.apply', 'journal.post'].includes(k)));
        const sig = JSON.stringify([key, effect, s]);
        if (seen.has(sig)) continue;
        seen.add(sig);
        const id = await w.exception(u, key, effect, s);
        u.rules.push({ ...s, effect, keys: [key], expired, revoked, table: 'permission_exceptions', id });
      } else {
        const r = g.pick(roles);
        const sig = JSON.stringify([r.id, s]);
        if (seen.has(sig)) continue;
        seen.add(sig);
        const id = await w.grant(u, r.id, s);
        u.rules.push({ ...s, effect: 'allow', keys: r.keys, inactive: r.inactive, expired, revoked, table: 'role_grants', id });
      }
    }
    members.push(u);
  }
  for (const t of ['role_grants', 'permission_exceptions']) {
    await su.query(`ALTER TABLE app.${t} DISABLE TRIGGER USER`);
    const of = (f) => members.flatMap((m) => m.rules.filter((r) => r.table === t && f(r)).map((r) => r.id));
    await su.query(`UPDATE app.${t} SET created_at = now() - interval '2 days', expires_at = now() - interval '1 second' WHERE id = ANY ($1)`, [of((r) => r.expired)]);
    await su.query(`UPDATE app.${t} SET revoked_at = now() WHERE id = ANY ($1)`, [of((r) => r.revoked)]);
    await su.query(`ALTER TABLE app.${t} ENABLE TRIGGER USER`);
  }
  const foreign = { branch: ID.branch(2), warehouse: ID.warehouse(2), register: ID.register(2) };
  const cases = [];
  for (let i = 0; i < 20000; i += 1) {
    const u = members[i % members.length];
    const t = { branch: null, warehouse: null, register: null };
    if (g.bool(0.4)) t.branch = g.pick(model1.branches);
    if (g.bool(0.35)) t.warehouse = g.pick(model1.warehouses).id;
    if (g.bool(0.25)) t.register = g.pick(model1.registers).id;
    if (g.bool(0.02)) { const k = g.pick(['branch', 'warehouse', 'register']); t[k] = foreign[k]; }
    const acts = g.bool(0.5) ? [] : g.bool(0.6) ? [g.pick(model1.activities)] : g.bool(0.9) ? [...model1.activities] : [ID.activity(2)];
    cases.push({ u, key: g.pick(KEYS), t, acts });
  }
  let yes = 0;
  for (let i = 0; i < cases.length; i += 2000) {
    const part = cases.slice(i, i + 2000);
    const { rows: out } = await su.query(`SELECT x.i, app_private.decide($1, x.u, x.s, x.k, x.b, x.w, x.r, CASE WHEN x.a = '' THEN NULL ELSE string_to_array(x.a, ',')::uuid[] END, true) AS d
      FROM unnest($2::uuid[], $3::uuid[], $4::text[], $5::uuid[], $6::uuid[], $7::uuid[], $8::text[]) WITH ORDINALITY AS x (u, s, k, b, w, r, a, i) ORDER BY x.i`,
    [ID.company(1), part.map((c) => c.u.user), part.map((c) => c.u.session), part.map((c) => c.key), part.map((c) => c.t.branch), part.map((c) => c.t.warehouse), part.map((c) => c.t.register), part.map((c) => c.acts.join(','))]);
    out.forEach((r, j) => {
      const c = part[j];
      const want = model(model1, c.u, c.key, c.t, c.acts);
      if (want) yes += 1;
      assert.equal(r.d === 'ok', want, JSON.stringify({ key: c.key, t: c.t, acts: c.acts, got: r.d, rules: c.u.rules }, null, 1));
    });
  }
  assert.ok(yes > 2500 && yes < 17500, `allowed ${yes}`); // العينة تحوي الطرفين
  // النطاق = القرار، لكل عضو ومفتاح ونشاط
  let checked = 0;
  for (const u of members) {
    for (const key of KEYS) {
      for (const acts of [[], [model1.activities[0]], model1.activities]) {
        const s = (await su.query('SELECT * FROM app_private.scope_of($1, $2, $3, $4, $5)', [ID.company(1), u.user, u.session, key, acts.length ? acts : null])).rows[0];
        const one = (t) => model(model1, u, key, { branch: null, warehouse: null, register: null, ...t }, acts);
        const want = (ids, k) => ids.filter((id) => one({ [k]: id })).sort();
        const got = (ids, all) => (s.is_all ? all : ids).slice().sort();
        assert.deepEqual(got(s.branches, model1.branches), want(model1.branches, 'branch'), `${key} branches`);
        assert.deepEqual(got(s.warehouses, model1.warehouses.map((x) => x.id)), want(model1.warehouses.map((x) => x.id), 'warehouse'), `${key} warehouses`);
        assert.deepEqual(got(s.registers, model1.registers.map((x) => x.id)), want(model1.registers.map((x) => x.id), 'register'), `${key} registers`);
        assert.equal(s.is_all || s.company, one({}), `${key} company`);
        checked += 1;
      }
    }
  }
  assert.equal(checked, 100 * KEYS.length * 3);
});

test('P8 المنع يغلب منحين وسماحاً، بكل نطاق', async () => {
  const w = await world();
  const role = await w.role(['inventory.view']);
  for (const [deny, hit, miss] of [[{}, { warehouse: W(1) }, null], [{ branch: A }, { warehouse: W(1) }, { warehouse: W(2) }], [{ warehouse: W(1) }, { warehouse: W(1) }, { warehouse: W(3) }],
    [{ register: R(1) }, { register: R(1) }, { branch: A }], [{ activity: ID.activity(1, 1) }, { warehouse: W(1), activities: [ID.activity(1, 1), ID.activity(1, 2)] }, { warehouse: W(1), activities: [ID.activity(1, 2)] }]]) {
    const u = await w.user();
    await w.grant(u, role);
    await w.grant(u, role, { branch: A });
    await w.exception(u, 'inventory.view', 'allow');
    assert.equal(await w.can(u, 'inventory.view', hit), true);
    const id = await w.exception(u, 'inventory.view', 'deny', deny);
    assert.equal(await w.can(u, 'inventory.view', hit), false, JSON.stringify(deny));
    if (miss) assert.equal(await w.can(u, 'inventory.view', miss), true, JSON.stringify(miss));
    assert.equal(await w.decide(u, 'inventory.view', hit), 'denied');
    // قائمة «الكل» لا تتجاهل منعاً جزئياً
    const s = await w.tx(u, 1, async (c) => (await c.query("SELECT app.t_scope_is_all('inventory.view', NULL) AS a, app.t_scope_warehouses('inventory.view', NULL) AS l")).rows[0]);
    assert.equal(s.a, false, JSON.stringify(deny));
    if (deny.branch || deny.warehouse) assert.ok(!s.l.includes(W(1)));
    await w.su.query('UPDATE app.permission_exceptions SET revoked_at = now() WHERE id = $1', [id]);
    assert.equal(await w.can(u, 'inventory.view', hit), true);
  }
});

test('P9 الانتهاء بالميكروثانية: منح، سماح، منع، وسقف', async () => {
  const w = await world();
  const u = await w.user();
  const role = await w.role(['orders.view', 'pos.discount'], { limits: { 'pos.discount_max_pct': 7 } });
  const grant = await w.grant(u, role, { expires: new Date(Date.now() + 1e6) });
  const v = await w.user();
  const allow = await w.exception(v, 'orders.view', 'allow');
  const d = await w.user();
  await w.grant(d, role);
  const deny = await w.exception(d, 'orders.view', 'deny', { expires: new Date(Date.now() + 1e6) });
  await w.su.query('ALTER TABLE app.role_grants DISABLE TRIGGER USER; ALTER TABLE app.permission_exceptions DISABLE TRIGGER USER');
  const at = async (table, id, us, who, key) => {
    await w.su.query('BEGIN');
    await w.su.query(`UPDATE app.${table} SET created_at = now() - interval '1 day', expires_at = now() + make_interval(secs => $2::numeric / 1000000) WHERE id = $1`, [id, us]);
    const r = { can: await w.decide(who, key) === 'ok', limit: Number((await w.su.query("SELECT app_private.limit_for($1, $2, 'pos.discount_max_pct', NULL, NULL, NULL, NULL) AS l", [ID.company(1), who.user])).rows[0].l) };
    const scope = (await w.su.query('SELECT is_all FROM app_private.scope_of($1, $2, $3, $4, NULL)', [ID.company(1), who.user, who.session, key])).rows[0].is_all;
    assert.equal(scope, r.can);
    await w.su.query('ROLLBACK');
    return r;
  };
  for (const [us, alive] of [[-1, false], [0, false], [1, true]]) {
    assert.deepEqual(await at('role_grants', grant, us, u, 'orders.view'), { can: alive, limit: alive ? 7 : 0 }, `grant ${us}`);
    assert.equal((await at('permission_exceptions', allow, us, v, 'orders.view')).can, alive, `allow ${us}`);
    assert.equal((await at('permission_exceptions', deny, us, d, 'orders.view')).can, !alive, `deny ${us}`);
  }
});

test('P11 السقف: أعلى المغطية فقط، ولا سقف = صفر، والمالك', async () => {
  const w = await world();
  const u = await w.user();
  const at = (v) => w.role(['pos.discount'], { limits: { 'pos.discount_max_pct': v } });
  await w.grant(u, await at(5));
  await w.grant(u, await at(10), { branch: A });
  await w.grant(u, await at(30), { branch: B });
  await w.grant(u, await at(50), { activity: ID.activity(1, 2) });
  await w.grant(u, await w.role(['pos.view'], { limits: {} }), { branch: A });
  const off = await at(90);
  await w.grant(u, off, { branch: A });
  await w.su.query("UPDATE app.roles SET status = 'inactive' WHERE id = $1", [off]);
  const revoked = await w.grant(u, await at(95), { branch: A });
  await w.su.query('UPDATE app.role_grants SET revoked_at = now() WHERE id = $1', [revoked]);
  assert.equal(await w.limit(u, 'pos.discount_max_pct'), 5);
  assert.equal(await w.limit(u, 'pos.discount_max_pct', { branch: A }), 10);
  assert.equal(await w.limit(u, 'pos.discount_max_pct', { register: R(2) }), 30);
  assert.equal(await w.limit(u, 'pos.discount_max_pct', { branch: A, activities: [ID.activity(1, 2)] }), 50);
  assert.equal(await w.limit(u, 'pos.discount_max_pct', { branch: A, activities: [ID.activity(1, 1), ID.activity(1, 2)] }), 10);
  // بلا سقف، وسماح باستثناء، ومنع
  const n = await w.user();
  await w.grant(n, await w.role(['pos.discount']));
  assert.equal(await w.limit(n, 'pos.discount_max_pct'), 0);
  const e = await w.user();
  await w.exception(e, 'pos.discount', 'allow');
  assert.equal(await w.can(e, 'pos.discount'), true);
  assert.equal(await w.limit(e, 'pos.discount_max_pct'), 0);
  await w.exception(u, 'pos.discount', 'deny', { branch: B });
  assert.equal(await w.limit(u, 'pos.discount_max_pct', { branch: B }), 0);
  // المالك: 100 للنسبة وبلا حد لغيرها؛ والمال بعملة الشركة
  assert.equal(await w.limit(w.OWNER, 'pos.discount_max_pct'), 100);
  assert.equal(await w.limit(w.OWNER, 'orders.refund_max'), Infinity);
  const m = await w.user();
  const money = await w.role(['orders.refund'], { limits: { 'orders.refund_max': [250.5, 'LYD'] } });
  await w.grant(m, money);
  assert.equal(await w.limit(m, 'orders.refund_max'), 250.5);
  await w.su.query("ALTER TABLE app.role_limits DISABLE TRIGGER USER; UPDATE app.role_limits SET currency = 'USD' WHERE limit_key = 'orders.refund_max'; ALTER TABLE app.role_limits ENABLE TRIGGER USER");
  assert.equal(await w.limit(m, 'orders.refund_max'), 0);
});

test('P17 حالات الشركة الأربع × كل مفتاح من الكتالوج', async () => {
  const w = await world();
  const keys = (await w.su.query('SELECT * FROM app.permissions ORDER BY key')).rows;
  const all = await w.role(keys.filter((k) => !k.owner_only && !k.key.startsWith('group.')).map((k) => k.key));
  const u = await w.user();
  await w.grant(u, all);
  const ownerKeys = new Set((await w.su.query('SELECT permission_key AS k FROM app.role_permissions WHERE role_id = $1', [ROLE.owner])).rows.map((r) => r.k));
  for (const status of ['active', 'read_only', 'suspended', 'archived']) {
    await w.su.query('UPDATE app.companies SET status = $2 WHERE id = $1', [ID.company(1), status]);
    const open = (k, owner) => ({ active: true, read_only: k.when_read_only, suspended: k.key === 'company.export' && owner, archived: false })[status];
    for (const k of keys) {
      const mine = !k.owner_only && !k.key.startsWith('group.');
      assert.equal(await w.decide(u, k.key) === 'ok', mine && open(k, false), `${status} ${k.key}`);
      assert.equal(await w.decide(w.OWNER, k.key) === 'ok', ownerKeys.has(k.key) && open(k, true), `${status} owner ${k.key}`);
    }
    const scoped = (await w.su.query("SELECT is_all FROM app_private.scope_of($1, $2, $3, 'branches.view', NULL)", [ID.company(1), u.user, u.session])).rows[0].is_all;
    assert.equal(scoped, ['active', 'read_only'].includes(status));
    if (status === 'archived') await fails(w.can(w.OWNER, 'company.export'), '28000');
    else assert.equal(await w.can(w.OWNER, 'company.export'), true);
  }
});

test('P32 خطط القرار على 75 ألف منح: فهارس فقط، حتى لعضو بـ50 منحاً', async () => {
  const w = await world();
  const { su } = w;
  await su.query('SET session_replication_role = replica'); // بذور قياس: بلا triggers
  await su.query(`
    INSERT INTO app.companies (id, group_id, name, base_currency, timezone) SELECT md5('c' || i)::uuid, '${uid(1)}', 'c' || i, 'LYD', 'Africa/Tripoli' FROM generate_series(1, 10000) i;
    INSERT INTO app.branches (id, company_id, code, name, doc_prefix) SELECT md5('b' || i || '-' || j)::uuid, md5('c' || i)::uuid, 'B' || j, 'x', 'BB' || j FROM generate_series(1, 10000) i, generate_series(1, 3) j;
    INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) SELECT md5('w' || i || '-' || j)::uuid, md5('c' || i)::uuid, md5('b' || i || '-' || j)::uuid, 'W' || j, 'x', 'sales' FROM generate_series(1, 10000) i, generate_series(1, 2) j;
    INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) SELECT company_id, home_branch_id, id FROM app.warehouses w WHERE w.code = 'W1' AND w.company_id NOT IN (SELECT company_id FROM app.branch_warehouses);
    INSERT INTO app.pos_registers (id, company_id, branch_id, default_warehouse_id, code, name) SELECT gen_random_uuid(), company_id, branch_id, warehouse_id, 'R', 'x' FROM app.branch_warehouses WHERE company_id NOT IN (SELECT company_id FROM app.pos_registers);
    INSERT INTO app.users (id, display_name) SELECT md5('u' || i)::uuid, 'u' FROM generate_series(1, 25000) i;
    INSERT INTO app.sessions (id, user_id, token_hash, pending_mfa, expires_at) SELECT md5('s' || i)::uuid, md5('u' || i)::uuid, sha256(('s' || i)::bytea), false, now() + interval '7 days' FROM generate_series(1, 25000) i;
    INSERT INTO app.company_memberships (id, company_id, user_id) SELECT md5('m' || i)::uuid, md5('c' || (i % 10000 + 1))::uuid, md5('u' || i)::uuid FROM generate_series(1, 25000) i;
    INSERT INTO app.role_grants (id, company_id, membership_id, role_id, branch_id, granted_by)
      SELECT md5('g' || i || '-' || j)::uuid, md5('c' || (i % 10000 + 1))::uuid, md5('m' || i)::uuid, ('00000000-0000-7000-9000-00000000000' || (j + 2))::uuid, md5('b' || (i % 10000 + 1) || '-' || j)::uuid, md5('u1')::uuid
      FROM generate_series(1, 25000) i, generate_series(1, 3) j;
    INSERT INTO app.permission_exceptions (id, company_id, membership_id, permission_key, effect, granted_by) SELECT md5('e' || i)::uuid, md5('c' || (i % 10000 + 1))::uuid, md5('m' || i)::uuid, 'pos.sell', 'deny', md5('u1')::uuid FROM generate_series(1, 5000) i;
    INSERT INTO app.branches (id, company_id, code, name, doc_prefix) SELECT md5('x' || i)::uuid, '${ID.company(1)}', 'X' || i, 'x', 'X' || i FROM generate_series(1, 60) i;`);
  await su.query('RESET session_replication_role');
  const u = await w.user();
  for (let i = 1; i <= 50; i += 1) await w.grant(u, 'cashier', { branch: (await su.query("SELECT md5('x' || $1)::uuid AS id", [String(i)])).rows[0].id });
  await su.query('VACUUM ANALYZE');
  await su.query("LOAD 'auto_explain'; SET auto_explain.log_min_duration = 0; SET auto_explain.log_nested_statements = on; SET auto_explain.log_analyze = on; SET auto_explain.log_buffers = on; SET auto_explain.log_timing = off; SET client_min_messages = log");
  const plans = [];
  su.on('notice', (n) => plans.push(n.message));
  const BIG = 'role_grants|permission_exceptions|company_memberships|companies|branches|warehouses|branch_warehouses|pos_registers|users|sessions';
  const check = async (label, sql, params) => {
    plans.length = 0;
    await su.query(sql, params);
    assert.ok(plans.length >= 3, `${label}: ${plans.length} plans`);
    for (const p of plans) assert.doesNotMatch(p, new RegExp(`Seq Scan on (${BIG})`), `${label}\n${p}`);
    const reads = plans.filter((p) => /role_grants/.test(p));
    assert.ok(reads.length > 0 && reads.some((p) => /role_grants_member_idx|role_grants_live|role_grants_fk_member_idx/.test(p)), label);
  };
  const branch = (await su.query("SELECT md5('x7')::uuid AS id")).rows[0].id;
  await check('decide', 'SELECT app_private.decide($1, $2, $3, $4, $5, NULL, NULL, NULL, true)', [ID.company(1), u.user, u.session, 'pos.sell', branch]);
  await check('scope', 'SELECT app_private.scope_of($1, $2, $3, $4, NULL)', [ID.company(1), u.user, u.session, 'branches.view']);
  await check('limit', "SELECT app_private.limit_for($1, $2, 'pos.discount_max_pct', $3, NULL, NULL, NULL)", [ID.company(1), u.user, branch]);
  await check('violation', 'SELECT app_private.grant_violation($1, $2, $3, $4, $5, NULL, NULL, NULL, NULL)', [ID.company(1), ID.user(1), u.membership, ROLE.cashier, branch]);
  await su.query('RESET client_min_messages; SET auto_explain.log_min_duration = -1');
  const plan = async (sql, params) => (await su.query(`EXPLAIN ${sql}`, params)).rows.map((r) => r['QUERY PLAN']).join('\n');
  const holders = await plan('SELECT * FROM app.role_grants WHERE company_id = $1 AND role_id = $2 AND revoked_at IS NULL ORDER BY id LIMIT 101', [ID.company(1), ROLE.cashier]);
  assert.match(holders, /role_grants_(role_idx|member_idx|live|fk_member_idx)/, holders);
  for (const [col, idx] of [['branch_id', 'role_grants_branch_idx']]) {
    const p = await plan(`SELECT id FROM app.role_grants WHERE company_id = $1 AND ${col} = $2 AND ${col} IS NOT NULL`, [ID.company(1), branch]);
    assert.match(p, new RegExp(idx), p);
  }
});

test('P37 كاشير أ: التوفر والطلب من أ؛ وعلى ب لا شيء؛ والسحب فوري', async () => {
  const w = await world();
  const u = await w.user();
  const grant = await w.grant(u, 'cashier', { branch: A });
  for (const t of [{ branch: A }, { register: R(1) }]) for (const p of ['stock.availability_others', 'stock_requests.create']) assert.equal(await w.can(u, p, t), true);
  for (const t of [{ branch: B }, { register: R(2) }, { warehouse: W(2) }]) {
    for (const p of ['stock.availability_others', 'stock_requests.create', 'inventory.view', 'pos.sell', 'stock_requests.respond', 'transfers.create', 'transfers.approve',
      'reservations.view', 'reservations.create', 'reservations.extend', 'reservations.release', 'reservations.handover']) assert.equal(await w.can(u, p, t), false, `${p} ${JSON.stringify(t)}`);
  }
  assert.equal(await w.can(u, 'stock_requests.respond', { branch: A }), false);
  // المالك يسحب الأول وحده: بمنع أو بسحب المنح، وفي المعاملة التالية مباشرة
  await w.exceptionCmd(w.OWNER, u.membership, 'stock.availability_others', 'deny');
  assert.equal(await w.can(u, 'stock.availability_others', { branch: A }), false);
  assert.equal(await w.can(u, 'stock_requests.create', { branch: A }), true);
  await w.cmd(w.OWNER, 'revoke_grant', [grant, 1]);
  assert.equal(await w.can(u, 'stock_requests.create', { branch: A }), false);
});

test('P38 مدير ب يجيب عن ب لا عن أ؛ والطالب لا يقبل طلبه', async () => {
  const w = await world();
  const mb = await w.user();
  await w.grant(mb, 'branch_manager', { branch: B });
  assert.equal(await w.can(mb, 'stock_requests.respond', { warehouse: W(2) }), true);
  for (const t of [{ warehouse: W(1) }, { branch: A }, {}]) assert.equal(await w.can(mb, 'stock_requests.respond', t), false);
  const doc = (u, prior, reason) => w.tx(u, 1, async (c) => (await c.query("SELECT app.t_sod_check_document('stock_requests.respond', 'stock_requests.create', $1, $2) AS r", [prior, reason])).rows[0].r);
  assert.equal(await doc(mb, ID.user(1), null), false); // طلب غيره
  await w.su.query("UPDATE app.companies SET sod_mode = 'enforced' WHERE id = $1", [ID.company(1)]);
  await fails(doc(mb, mb.user, 'سبب كاف'), 'QDSOD');
  await w.su.query("UPDATE app.companies SET sod_mode = 'self_approval_logged' WHERE id = $1", [ID.company(1)]);
  await fails(doc(mb, mb.user, null), 'QDSOD');
  assert.equal(await doc(mb, mb.user, 'وحدي في الفرع'), true);
});
