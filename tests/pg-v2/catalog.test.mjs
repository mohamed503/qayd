import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CANONICAL_PERMISSIONS, DEFAULT_ROLE_PERMISSIONS } from '../../src/core/rbac.js';
import { assertRegistry, COMPANY_READS } from '../../server/v2/authz/registry.js';
import { env } from './app.mjs';
import { database, fails, HOST, pool, PORT, ROLE, uid, ID } from './harness.mjs';
import { world } from './authz.mjs';

const words = (s) => s.trim().split(/\s+/);
// الأسماء من وثائق R2 حرفياً، مجموعة مجموعة (R3-03 §5)
const GROUPS = {
  current: [CANONICAL_PERMISSIONS.filter((k) => k !== 'rbac.manage'), 42],
  company: [words('company.manage company.export warehouses.manage registers.manage devices.approve devices.transfer members.invite members.suspend roles.manage branches.view invoices.view pos.view audit.view'), 13],
  reservations: [words('reservations.view reservations.create reservations.extend reservations.release reservations.handover reservations.record_collection reservations.settle reservations.write_off'), 8],
  lot: [['stock.lot_override'], 1],
  engine: [words('accounting.rules.manage templates.apply capabilities.manage'), 3],
  accounting: [words('periods.close periods.reopen fx.enter fx.approve treasury.transfer treasury.count bank.reconcile writeoff.approve credit.override payroll.approve approvals.manage'), 11],
  pharmacy: [words('pharmacy.substitute_a pharmacy.substitute_b pharmacy.groups.approve pharmacy.compositions.manage'), 4],
  rental: [words('rentals.view rentals.create rentals.handover rentals.receive rentals.assess_damage rentals.forfeit_deposit rentals.override_rate leases.manage folios.post nightaudit.run'), 10],
  integrations: [words('integrations.manage channels.resolve access.issue access.revoke tracking.view guests.register guests.export'), 7],
  group: [words('group.reports.view group.companies.create group.members.manage'), 3],
  disburse: [['payments.disburse'], 1],
  branches: [words('stock.availability_others stock_requests.create stock_requests.respond'), 3],
  // R6-4C (C10، C3): تقسيم المشتريات بمفاتيح وظيفية، وإعداد سعر الموازي
  procurement: [words('procurement.order procurement.receive procurement.invoice procurement.landed_cost procurement.return_draft fx.feed_settings'), 6],
  // R6-5 (0093): موافقة المشرف، وسياسات الإجراءات وإعدادات نقطة البيع، وقوائم الأسعار
  pos: [words('pos.approve pos.policies.manage pos.settings.manage prices.view prices.manage'), 5],
  // R6-6 (0098، P30): فواتير البيع والترحيل والمندوب وتجاوز الحد
  sales: [words('sales.view sales.create sales.post sales.set_rep sales.credit_override parties.assign_rep'), 6],
  // R6-7 (0102، R23): المرتجع والفحص وسياسة المرتجع
  returns: [words('sales.return returns.inspect returns.settings'), 3],
  // R6-8 (0106، D7 وD11 وD22 وD25): العربون ومصادرته، والتجهيز والكشف والتسليم والراجع والفقد، وملف المندوب، ودمج الزبائن
  orders: [words('reservations.take_deposit reservations.forfeit_deposit shipments.pack shipments.dispatch shipments.deliver shipments.receive_return shipments.report_loss courier.manage customers.merge'), 9],
  // R6-9 (0113): التوريد وتسوية شركات التوصيل والاستثناءات
  remittances: [words('courier.events.record courier.remittance.record courier.remittance.settle courier.remittance.resolve courier.short.writeoff courier.over.income'), 6],
  // AI-1 + AI-2 (0117، 0118): المساعد الذكي وإعداداته ومسوداته
  ai: [words('ai.settings.manage ai.ask ai.draft'), 3],
};
const ALL = Object.values(GROUPS).flatMap(([k]) => k);
const UNBUILT = ['pharmacy', 'rental', 'integrations'].flatMap((g) => GROUPS[g][0]);
const HIGH = words(`company.manage company.export members.invite members.suspend roles.manage coa.manage accounting.rules.manage templates.apply payroll.view payroll.manage payroll.approve
  journal.post journal.reverse sales.post sales.credit_override sales.return returns.inspect periods.close periods.reopen writeoff.approve reservations.write_off fx.approve bank.reconcile approvals.manage integrations.manage devices.approve devices.transfer guests.export tracking.view payments.disburse
  reservations.forfeit_deposit shipments.report_loss customers.merge courier.short.writeoff courier.over.income ai.settings.manage`); // R6-8 + R6-9 + AI-1
const SCOPE = {
  register: words('pos.approve pos.sell pos.shift.open pos.shift.close_own pos.shift.close_any pos.discount pos.exchange pos.view stock.availability_others stock_requests.create catalog.view'),
  warehouse: words('inventory.view inventory.receive inventory.adjust inventory.dispose transfers.create transfers.approve audit.count audit.approve stock.lot_override stock_requests.respond procurement.receive procurement.return_draft returns.inspect shipments.pack shipments.receive_return ai.ask ai.draft'), // R6-7: فحص المرتجعات بنطاق مخزن الفحص؛ R6-8: التجهيز واستلام الراجع بنطاق المخزن
  company: words(`coa.manage periods.close periods.reopen payroll.view payroll.manage payroll.approve accounting.rules.manage templates.apply capabilities.manage integrations.manage
    company.manage company.export members.suspend catalog.manage inventory.edit_catalog group.reports.view group.companies.create group.members.manage fx.feed_settings pos.policies.manage pos.settings.manage prices.manage returns.settings courier.manage customers.merge ai.settings.manage`), // R6-8: ملف المندوب ودمج الزبائن بنطاق الشركة
};
const READ = ALL.filter((k) => /\.(view|export)$/.test(k)).concat('reports.finance', 'stock.availability_others', 'ai.ask');
const sorted = (a) => [...a].sort();

test('P1 135 مفتاحاً بأسمائها ونطاقها وخطرها، وإقلاع بمفتاح مجهول يفشل', async () => {
  for (const [g, [keys, n]] of Object.entries(GROUPS)) assert.equal(keys.length, n, g);
  assert.equal(new Set(ALL).size, 144); // R6-4C: 106 + 6، R6-5: + 5، R6-6: + 6، R6-7: + 3، R6-8: + 9
  const { name, su } = await database({ seeded: false });
  const rows = (await su.query('SELECT * FROM app.permissions')).rows;
  const keys = (f) => sorted(rows.filter(f).map((r) => r.key));
  assert.deepEqual(keys(() => true), sorted(ALL));
  assert.deepEqual(keys((r) => r.risk === 'high'), sorted(HIGH));
  assert.deepEqual(keys((r) => r.owner_only), ['ai.settings.manage', 'branches.manage', 'coa.manage', 'payroll.manage']);
  assert.deepEqual(keys((r) => r.kind === 'read'), sorted(READ));
  assert.deepEqual(keys((r) => r.when_read_only), sorted([...READ, 'pos.shift.close_own']));
  assert.deepEqual(keys((r) => r.when_suspended), ['company.export']);
  for (const [s, list] of Object.entries(SCOPE)) assert.deepEqual(keys((r) => r.finest_scope === s), sorted(list), s);
  assert.equal(keys((r) => r.finest_scope === 'branch').length, 144 - Object.values(SCOPE).flat().length); // R6-4C: 106 + 6، R6-5: + 5، R6-6: + 6 بالفرع، R6-7: + 1 بالفرع و1 بالمخزن و1 بالشركة، R6-8: + 5 بالفرع و2 بالمخزن و2 بالشركة
  assert.ok(rows.filter((r) => /^(customers|members|roles|payroll|coa|journal|company|periods)\./.test(r.key)).every((r) => !r.by_activity));
  assert.ok(rows.filter((r) => /^(pos|inventory|orders|reservations)\./.test(r.key)).every((r) => r.by_activity));
  const sod = (await su.query('SELECT permission_a || $1 || permission_b AS p, level FROM app.sod_rules ORDER BY 1', [' x '])).rows;
  assert.deepEqual(sod.map((r) => `${r.p}:${r.level}`), ['audit.approve x audit.count:same_document', 'courier.over.income x courier.remittance.record:same_document', 'courier.remittance.record x courier.short.writeoff:same_document', 'expenses.create x journal.post:same_document', 'fx.approve x fx.enter:same_document',
    'payments.disburse x procurement.manage_suppliers:same_document', 'payroll.approve x payroll.manage:same_document', 'rentals.assess_damage x rentals.forfeit_deposit:same_document',
    'reservations.forfeit_deposit x reservations.take_deposit:same_document', 'reservations.record_collection x reservations.settle:both', 'shipments.dispatch x shipments.report_loss:same_document', 'stock_requests.create x stock_requests.respond:same_document', 'transfers.approve x transfers.create:same_document', 'treasury.count x treasury.transfer:same_user']);
  // السجل: مفتاح مجهول، مسار بلا إعلان، دالة غير متاحة
  const p = pool(name);
  await assertRegistry(p);
  const one = COMPANY_READS['/api/v2/companies/{id}/branches'];
  await assert.rejects(assertRegistry(p, { x: { ...one, permissions: ['branches.vew'] } }), /REGISTRY_UNKNOWN_PERMISSION/);
  await assert.rejects(assertRegistry(p, { x: { ...one, permissions: [] } }), /REGISTRY_UNDECLARED/);
  await assert.rejects(assertRegistry(p, { x: { ...one, scope: undefined } }), /REGISTRY_UNDECLARED/);
  await assert.rejects(assertRegistry(p, { x: { ...one, fn: 'app.list_nothing' } }), /REGISTRY_FUNCTION/);
  // العملية نفسها لا تقلع
  await su.query('SET session_replication_role = replica');
  await su.query("DELETE FROM app.role_permissions WHERE permission_key = 'pos.view'; DELETE FROM app.permissions WHERE key = 'pos.view'");
  await su.query('RESET session_replication_role');
  const main = path.relative(process.cwd(), fileURLToPath(new URL('../../server/v2/main.js', import.meta.url)));
  const r = spawnSync(process.execPath, [main], { env: { ...process.env, ...env(), QAYD_DB_HOST: HOST, QAYD_DB_PORT: String(PORT), QAYD_DB_NAME: name, QAYD_PORT: '0' }, encoding: 'utf8', timeout: 15000 });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /REGISTRY_UNKNOWN_PERMISSION.*pos\.view/);
  assert.doesNotMatch(r.stdout, /listening/);
});

test('P2 القوالب الثمانية كما كُتبت، وفرقها عن rbac.js بأسمائه، ولا قدرة غير مبنية', async () => {
  const { su } = await database({ seeded: false });
  const of = async (id) => sorted((await su.query('SELECT permission_key AS k FROM app.role_permissions WHERE role_id = $1', [id])).rows.map((r) => r.k));
  const T = {};
  for (const [k, id] of Object.entries(ROLE)) T[k] = await of(id);
  assert.deepEqual((await su.query('SELECT key, id, name, company_id, status FROM app.roles ORDER BY id')).rows.map((r) => [r.key, r.id, r.company_id, r.status]),
    Object.entries(ROLE).map(([k, id]) => [k, id, null, 'active']));
  assert.deepEqual(T.owner, sorted(ALL.filter((k) => !UNBUILT.includes(k) && !GROUPS.group[0].includes(k))));
  // ما يزيد عن rbac.js بسبب مسمى: قراءات كانت مفتوحة مع inventory.view (R2-01 §7)، حجوزات (SPEC §7)، الفروع الأخرى (R2-02B §5)
  const reads = ['branches.view', 'invoices.view', 'pos.view'];
  const reserve = words('reservations.view reservations.create reservations.extend reservations.release reservations.handover');
  const others = ['stock.availability_others', 'stock_requests.create'];
  const legacy = (r) => Object.entries(DEFAULT_ROLE_PERMISSIONS[r]).filter(([, v]) => v).map(([k]) => k);
  // R6-4C (0088): المفاتيح الوظيفية للمشتريات في القوالب (C10)
  const proc = words('procurement.order procurement.receive procurement.invoice procurement.landed_cost procurement.return_draft');
  assert.deepEqual(T.company_manager, sorted([...legacy('manager'), ...reads, ...reserve, 'reservations.record_collection', ...others, 'stock_requests.respond', ...proc, 'fx.feed_settings', ...words('pos.approve pos.policies.manage pos.settings.manage prices.view prices.manage'), ...GROUPS.sales[0], ...GROUPS.returns[0], ...GROUPS.orders[0], ...GROUPS.remittances[0], 'ai.ask', 'ai.draft'])); // R6-5..R6-9 + AI
  assert.deepEqual(T.accountant, sorted([...legacy('accountant'), 'branches.view', 'invoices.view', 'reservations.view', 'procurement.invoice', 'procurement.landed_cost', 'procurement.return_draft', 'fx.feed_settings', 'sales.view', 'sales.post', 'sales.return', 'courier.manage', 'customers.merge', 'courier.remittance.record', 'courier.remittance.settle', 'courier.remittance.resolve', 'courier.short.writeoff', 'courier.over.income', 'ai.ask', 'ai.draft'])); // R6-6: عرض الفواتير وترحيلها، R6-7: مرتجع المكتب، R6-8: ملف المندوب والدمج
  assert.deepEqual(T.cashier, sorted([...legacy('staff'), ...reads, ...others, 'reservations.take_deposit', 'ai.ask', 'ai.draft'])); // R6-8: عربون الطلب من الكاشير
  assert.deepEqual(legacy('owner').filter((k) => !T.owner.includes(k)), ['rbac.manage']); // توزع على members.* وroles.manage
  assert.ok(['members.invite', 'members.suspend', 'roles.manage'].every((k) => T.owner.includes(k)));
  // الجديدة بلا أصل في rbac.js
  assert.deepEqual(T.branch_manager, sorted([...words(`catalog.view customers.view customers.manage orders.view orders.create orders.manage orders.refund invoices.view invoices.create payments.collect
    inventory.view inventory.receive inventory.adjust transfers.create transfers.approve audit.count procurement.view logistics.view expenses.create branches.view pos.view
    pos.sell pos.shift.open pos.shift.close_own pos.shift.close_any pos.discount pos.exchange reservations.record_collection stock_requests.respond`), ...reserve, ...others, ...proc, 'procurement.return',
    'pos.approve', 'prices.view', ...GROUPS.sales[0], 'sales.return', 'returns.inspect', ...GROUPS.orders[0].filter((k) => !['courier.manage', 'customers.merge'].includes(k)), 'courier.events.record', 'courier.remittance.record', 'courier.remittance.settle', 'courier.remittance.resolve', 'ai.ask', 'ai.draft'])); // R6-8: الطلبات والتوصيل بلا مفاتيح الشركة؛ R6-5: موافقة المشرف وعرض الأسعار، R6-6: البيع كله، R6-7: المرتجع والفحص (سياسة المرتجع بنطاق الشركة)
  assert.deepEqual(T.warehouse_keeper, sorted(words('catalog.view inventory.view inventory.receive transfers.create audit.count stock_requests.respond procurement.receive procurement.return_draft returns.inspect shipments.pack shipments.receive_return ai.ask ai.draft').concat(others))); // R6-7: فحص المرتجعات؛ R6-8: التجهيز واستلام الراجع
  assert.deepEqual(T.purchasing_officer, sorted(words(`catalog.view inventory.view branches.view stock.availability_others procurement.view procurement.order procurement.receive
    procurement.invoice procurement.landed_cost procurement.return procurement.return_draft procurement.manage_suppliers`))); // R6-4C: دور جديد
  assert.deepEqual(T.reservations_officer, sorted(words('catalog.view customers.view customers.manage inventory.view branches.view reservations.take_deposit orders.view').concat(reserve, others))); // R6-8: + العربون ورؤية لوحة الطلبات
  assert.deepEqual(T.courier_settler, sorted(words('orders.view branches.view logistics.view logistics.settle reservations.view reservations.settle courier.remittance.record courier.remittance.settle courier.remittance.resolve')));
  for (const [k, list] of Object.entries(T)) {
    assert.deepEqual(list.filter((x) => UNBUILT.includes(x) || x.startsWith('group.')), [], k);
    if (k !== 'owner') assert.deepEqual(list.filter((x) => ['ai.settings.manage', 'branches.manage', 'coa.manage', 'payroll.manage'].includes(x)), [], k);
  }
  // R6-5: سقوف موافقة المشرف (0093)؛ والترتيب بالمفتاح ثم الحد لأن للدور الواحد الآن أكثر من حد
  assert.deepEqual((await su.query('SELECT r.key, l.limit_key, l.value::float AS v FROM app.role_limits l JOIN app.roles r ON r.id = l.role_id ORDER BY 1, 2')).rows,
    [{ key: 'branch_manager', limit_key: 'pos.approve_cash_difference_max', v: 50 }, { key: 'branch_manager', limit_key: 'pos.approve_discount_max_pct', v: 30 },
      { key: 'company_manager', limit_key: 'pos.approve_cash_difference_max', v: 100 }, { key: 'company_manager', limit_key: 'pos.approve_discount_max_pct', v: 50 },
      { key: 'company_manager', limit_key: 'pos.discount_max_pct', v: 15 }, { key: 'owner', limit_key: 'pos.approve_discount_max_pct', v: 100 }, { key: 'owner', limit_key: 'pos.discount_max_pct', v: 100 }]);
  // القالب يُمنح بنطاقه الطبيعي: كاشير ومدير فرع على فرع، وأمين مخزن على مخزن
  const finest = Object.fromEntries((await su.query('SELECT key, finest_scope AS f FROM app.permissions')).rows.map((r) => [r.key, r.f]));
  const rank = ['company', 'branch', 'warehouse', 'register'];
  const allows = (role, scope) => T[role].every((k) => rank.indexOf(finest[k]) >= rank.indexOf(scope));
  for (const r of ['cashier', 'branch_manager', 'reservations_officer', 'courier_settler']) assert.ok(allows(r, 'branch'), r);
  assert.ok(allows('warehouse_keeper', 'warehouse'));
  assert.ok(!allows('company_manager', 'branch') && !allows('accountant', 'branch'));
});

test('P3 قيود الجداول: بُعدان، نطاق ودور شركة أخرى، تكرار حي، قالب، سقوف، نهائي', async () => {
  const w = await world();
  const u = await w.user();
  await fails(w.grant(u, 'cashier', { branch: ID.branch(1), warehouse: ID.warehouse(1) }), '23514');
  await fails(w.grant(u, 'cashier', { branch: ID.branch(1), register: ID.register(1) }), '23514');
  for (const [k, id] of [['branch', ID.branch(2)], ['warehouse', ID.warehouse(2)], ['register', ID.register(2)], ['activity', ID.activity(2)]]) {
    await fails(w.grant(u, 'cashier', { [k]: id }), '23503');
    await fails(w.exception(u, 'pos.sell', 'deny', { [k]: id }), '23503');
  }
  const other = await w.role(['pos.sell'], { n: 2 });
  await fails(w.grant(u, other), '23503');
  const mine = await w.role(['pos.sell', 'pos.discount'], { limits: { 'pos.discount_max_pct': 10 } });
  for (const s of [{}, { branch: ID.branch(1) }, { warehouse: ID.warehouse(1) }, { register: ID.register(1) }, { activity: ID.activity(1) }]) {
    const id = await w.grant(u, mine, s); // NULL لا يفلت من التفرد
    await fails(w.grant(u, mine, s), '23505', 'role_grants_live');
    await w.su.query('UPDATE app.role_grants SET revoked_at = now() WHERE id = $1', [id]);
    await w.grant(u, mine, s);
    await w.exception(u, 'pos.sell', 'deny', s);
    await fails(w.exception(u, 'pos.sell', 'deny', s), '23505', 'permission_exceptions_live');
  }
  // المالك: بلا نطاق وبلا انتهاء
  for (const s of [{ branch: ID.branch(1) }, { warehouse: ID.warehouse(1) }, { register: ID.register(1) }, { activity: ID.activity(1) }, { expires: new Date(Date.now() + 1e6) }]) await fails(w.grant(u, 'owner', s), '23514', 'role_grants_owner_whole');
  await fails(w.su.query('INSERT INTO app.invitation_grants (id, company_id, invitation_id, role_id) VALUES (gen_random_uuid(), $1, gen_random_uuid(), $2)', [ID.company(1), ROLE.owner]), '23514');
  await fails(w.grant(u, mine, { expires: new Date(Date.now() - 1000) }), '23514');
  // استثناء السماح: سبب وانتهاء، وليس لعالي الخطر أو للمالك أو للمجموعة
  const ex = (p, effect, reason, expires) => w.su.query(`INSERT INTO app.permission_exceptions (id, company_id, membership_id, permission_key, effect, reason, granted_by, expires_at)
    VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7)`, [ID.company(1), u.membership, p, effect, reason, ID.user(1), expires]);
  const soon = new Date(Date.now() + 1e6);
  await fails(ex('orders.view', 'allow', null, soon), '23514');
  await fails(ex('orders.view', 'allow', 'سبب كاف', null), '23514');
  await fails(ex('orders.view', 'allow', 'x', soon), '23514');
  for (const p of ['roles.manage', 'branches.manage', 'group.reports.view', 'payroll.view']) await fails(ex(p, 'allow', 'سبب كاف', soon), '23514');
  await ex('orders.view', 'allow', 'سبب كاف', soon); // ضابط
  await ex('roles.manage', 'deny', null, null);
  // القالب بترحيل فقط، ولو كان المنفذ مدير العنقود
  for (const sql of [`UPDATE app.roles SET name = 'x' WHERE id = '${ROLE.cashier}'`, `DELETE FROM app.roles WHERE id = '${ROLE.cashier}'`,
    "INSERT INTO app.roles (id, key, name) VALUES (gen_random_uuid(), 'fake', 'x')", `INSERT INTO app.role_permissions VALUES ('${ROLE.cashier}', 'roles.manage')`,
    `DELETE FROM app.role_permissions WHERE role_id = '${ROLE.cashier}'`, `UPDATE app.role_limits SET value = 90 WHERE role_id = '${ROLE.company_manager}'`,
    `UPDATE app.role_permissions SET permission_key = 'roles.manage' WHERE role_id = '${ROLE.cashier}' AND permission_key = 'pos.sell'`]) await fails(w.su.query(sql), '42501');
  // دور الشركة: لا مفتاح مالك ولا مجموعة؛ وسقف صحيح
  for (const p of ['branches.manage', 'coa.manage', 'payroll.manage', 'group.reports.view', 'group.members.manage']) await fails(w.su.query('INSERT INTO app.role_permissions VALUES ($1, $2)', [mine, p]), '23514');
  await fails(w.su.query('UPDATE app.role_permissions SET role_id = $2 WHERE role_id = $1', [mine, await w.role(['orders.view'])]), '23514');
  const lim = (k, v, c = null) => w.su.query('INSERT INTO app.role_limits VALUES ($1, $2, $3, $4)', [mine, k, v, c]);
  for (const [k, v, c] of [['orders.refund_max', 5], ['orders.refund_max', 5, 'USD'], ['orders.refund_max', -1, 'LYD'], ['reservations.extend_max_days', 5, 'LYD'], ['orders.refund_max', 'NaN', 'LYD']]) await fails(lim(k, v, c), '23514');
  await fails(w.su.query("UPDATE app.role_limits SET value = 101 WHERE role_id = $1 AND limit_key = 'pos.discount_max_pct'", [mine]), '23514');
  await lim('orders.refund_max', 5, 'LYD');
  await fails(w.su.query("INSERT INTO app.roles (id, company_id, key, name) VALUES (gen_random_uuid(), $1, 'twice', 'x'), (gen_random_uuid(), $1, 'twice', 'x')", [ID.company(1)]), '23505');
  // مسحوب نهائي، ولا حذف، ولا تغيير نطاق
  const g = await w.grant(await w.user(), mine);
  await fails(w.su.query('UPDATE app.role_grants SET branch_id = $2 WHERE id = $1', [g, ID.branch(1)]), '23514');
  await fails(w.su.query("UPDATE app.role_grants SET expires_at = now() + interval '9 years' WHERE id = $1", [g]), '23514');
  await w.su.query('UPDATE app.role_grants SET revoked_at = now() WHERE id = $1', [g]);
  await fails(w.su.query('UPDATE app.role_grants SET revoked_at = NULL WHERE id = $1', [g]), '23514');
  await fails(w.su.query('DELETE FROM app.role_grants WHERE id = $1', [g]), '23001');
  // 50 حياً للعضو، بسباق
  const many = await w.user();
  for (let i = 0; i < 48; i += 1) await w.grant(many, await w.role(['orders.view']));
  const roles = [];
  for (let i = 0; i < 6; i += 1) roles.push(await w.role(['orders.view']));
  const { connect } = await import('./harness.mjs');
  const results = await Promise.all(roles.map(async (r) => {
    const c = await connect(w.name);
    return c.query('INSERT INTO app.role_grants (id, company_id, membership_id, role_id, granted_by) VALUES (gen_random_uuid(), $1, $2, $3, $4)', [ID.company(1), many.membership, r, ID.user(1)]).then(() => 1, (e) => { assert.equal(e.code, '54000'); return 0; });
  }));
  assert.equal(results.reduce((a, b) => a + b, 0), 2);
  // إنهاء العضوية يسحب كل شيء، فلا يعود مع العودة
  await w.su.query("UPDATE app.company_memberships SET status = 'ended', ended_at = now() WHERE id = $1", [many.membership]);
  assert.equal((await w.su.query('SELECT count(*)::int AS n FROM app.role_grants WHERE membership_id = $1 AND revoked_at IS NULL', [many.membership])).rows[0].n, 0);
  // مجموعة: شركة من مجموعة أخرى
  const gm = uid(5100000);
  await w.su.query('INSERT INTO app.group_memberships (id, group_id, user_id) VALUES ($1, $2, $3)', [gm, uid(1), ID.user(2)]);
  const gg = (company, group = uid(1), key = 'group.reports.view') => w.su.query('INSERT INTO app.group_grants (id, group_id, group_membership_id, company_id, permission_key, granted_by) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5)', [group, gm, company, key, ID.user(1)]);
  await fails(gg(ID.company(3)), '23503');
  await fails(gg(ID.company(1), uid(2)), '23503');
  await fails(gg(ID.company(1), uid(1), 'orders.view'), '23514');
  await gg(ID.company(1));
  await fails(w.su.query('UPDATE app.companies SET group_id = $2 WHERE id = $1', [ID.company(1), uid(2)]), '23503');
  await fails(w.su.query("INSERT INTO app.group_member_permissions VALUES ($1, 'orders.view')", [gm]), '23514');
});
