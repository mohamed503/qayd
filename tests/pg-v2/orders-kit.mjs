// R6-8 أدوات اختبار الطلبات والتوصيل: شركة جديدة فارغة عبر HTTP (المالك من الإدارة)، ومندوب بملفه، وطلب بعنوانه، وشحنة إلى الكشف.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { must, startApp } from './app.mjs';
import { enroll } from './device-kit.mjs';
import { person, v7 } from './ops-kit.mjs';

export const rid = (r) => must(r, 200).body.result.id;
export const num = (x) => (x === null || x === undefined ? null : Number(x));
export const why = (r, status, code) => {
  must(r, status);
  assert.equal(r.body.error, code, JSON.stringify(r.body));
  return r.body.details?.reason ?? r.body.field;
};
export const no500 = (app) => assert.deepEqual(app.logs.filter((l) => l.status === 500), []);
const SPEC = { currency: 'LYD', timezone: 'Africa/Tripoli', activity: { name: 'عام', sector: 'general' }, branch: { name: 'الرئيسي' }, warehouse: { name: 'المحل' } };
const ROLE_ID = { owner: 1, company_manager: 2, branch_manager: 3, accountant: 4, cashier: 5, warehouse_keeper: 6 };
const roleId = (k) => `00000000-0000-7000-9000-00000000000${ROLE_ID[k]}`;
let pins = 700000;
const nextPin = () => String(++pins * 7 % 900000 + 100000);
let phones = 1000000;
export const nextPhone = () => `091${++phones}`;

export async function fresh(name) {
  const app = await startApp();
  const su = app.su;
  const owner = await person(app, null, { n: 0, mfa: true });
  const company = rid(await owner.run('org.create_company', { name, ...SPEC }));
  await su.query("UPDATE app.approval_policies SET status = 'retired' WHERE company_id = $1 AND status = 'active'", [company]);
  const run = (type, payload, extra = {}) => owner.run(type, payload, { company, ...extra });
  const get = (path) => owner.get(`/companies/${company}${path}`);
  const one = async (sql, params = []) => (await su.query(sql, [company, ...params])).rows[0];
  const all = async (sql, params = []) => (await su.query(sql, [company, ...params])).rows;
  const branch = (await one('SELECT id FROM app.branches WHERE company_id = $1')).id;
  const wh = (await one("SELECT id FROM app.warehouses WHERE company_id = $1 AND kind = 'sales'")).id;
  const activity = (await one('SELECT id FROM app.activities WHERE company_id = $1')).id;
  const safe = rid(await run('treasuries.create', { kind: 'safe', name: 'الخزنة', branch }));

  /** عضو بدور قالب (بمفتاحه) أو بدور مخصص (بمعرّفه)، بنطاق فرع افتراضياً. */
  const staff = async (role, { scope = { branch } } = {}) => {
    const c = await app.user(`s${crypto.randomUUID().slice(0, 8)}@x.test`);
    await su.query("INSERT INTO app.company_memberships (id, company_id, user_id, status) VALUES (gen_random_uuid(), $1, $2, 'active')", [company, c.id]);
    await su.query(`INSERT INTO app.role_grants (id, company_id, membership_id, role_id, branch_id, warehouse_id, granted_by)
      SELECT gen_random_uuid(), m.company_id, m.id, $3, $4, $5, $6 FROM app.company_memberships m WHERE m.company_id = $1 AND m.user_id = $2`,
    [company, c.id, ROLE_ID[role] ? roleId(role) : role, scope.branch ?? null, scope.warehouse ?? null, owner.id]);
    await su.query('UPDATE app.sessions SET reauth_at = now(), mfa_at = now() WHERE user_id = $1', [c.id]);
    c.membership = (await one('SELECT id FROM app.company_memberships WHERE company_id = $1 AND user_id = $2', [c.id])).id;
    c.run = (type, payload, extra = {}) => c.post(`/companies/${company}/commands/${type}`, { operationId: v7(), version: 1, payload, ...extra });
    c.read = (path) => c.get(`/companies/${company}${path}`);
    return c;
  };
  /** نقطة بيع بدرجها، وكاشير على جهاز معتمد بوردية مفتوحة (للعربون من الكاشير). */
  const till = async () => {
    const reg = rid(await run('org.create_register', { branch, warehouse: wh, name: `كاشير ${crypto.randomUUID().slice(0, 4)}` }));
    const drawer = rid(await run('treasuries.create', { kind: 'drawer', name: 'درج', branch, register: reg }));
    const cashier = await staff('cashier');
    const pin = nextPin();
    must(await cashier.run('pins.set', { pin }), 200);
    const code = must(await run('devices.issue_code', { label: 'جهاز' }), 200).body.code;
    const dev = await enroll(app, code);
    must(await run('devices.approve', { device: dev.id, register: reg }, { expected: 1 }), 200);
    await dev.signIn();
    dev.op = (type, payload, extra = {}) => dev.post(`/pos/commands/${type}`, { operationId: v7(), version: 1, payload, ...extra });
    must(await dev.pin(cashier.membership, pin), 200);
    const shift = rid(await dev.op('pos.open_shift', { openingCount: 0 }));
    return { reg, drawer, dev, shift, cashier };
  };
  const product = async (pname, price = 100, tracking) => {
    const p = rid(await run('catalog.create_product', { kind: 'goods', name: pname, unit: 'قطعة', activity, price, options: [], variants: [{ values: [] }], ...(tracking ? { tracking } : {}) }));
    return (await one('SELECT id FROM app.product_variants WHERE company_id = $1 AND product_id = $2', [p])).id;
  };
  const stock = (variant, qty, cost, more = {}, warehouse = wh) => run('stock.open', { warehouse, lines: [{ variant, qty, cost, ...more }] });
  const barcode = async (variant) => (await one('SELECT barcode FROM app.variant_barcodes WHERE company_id = $1 AND variant_id = $2 LIMIT 1', [variant])).barcode;
  const courier = async (cname = 'مندوب سالم', extra = {}) => rid(await run('courier.set_profile', { name: cname, phone: nextPhone(), kind: 'private', principal: 'store',
    fee: 20, refusal_fee: 10, liable: true, branch, ...extra }));
  /** طلب توصيل بعنوانه ومندوبه (الرسم على الزبون افتراضياً)؛ dep: عربون نقدي يؤكد الطلب، وإلا يُؤكد بلا عربون. */
  const order = async (lines, { dep = 0, confirm = true, ...extra } = {}) => {
    const r = rid(await run('orders.create', { branch, warehouse: wh, phone: nextPhone(), name: 'زبونة', source: 'whatsapp', lines, fulfillment: 'courier', city: 1,
      area: 'حي الأندلس', street: 'شارع الجرابة', fee: 20, fee_payer: 'customer', ...extra }));
    if (dep) must(await run('orders.take_deposit', { reservation: r, amount: dep, method: 'cash', treasury: safe }), 200);
    else if (confirm) must(await run('reservations.confirm', { reservation: r }), 200);
    return r;
  };
  /** شحنة الطلب: إنشاء ثم تجهيز بالمسح ثم كشف التسليم للمندوب. */
  const ship = async (reservation, courierId, scans) => {
    const s = rid(await run('shipments.create', { reservation, courier: courierId }));
    must(await run('shipments.pack', { shipment: s, scans }), 200);
    const manifest = rid(await run('shipments.handover', { courier: courierId, shipments: [s] }));
    return { shipment: s, manifest };
  };
  const res = (id) => one('SELECT * FROM app.reservations WHERE company_id = $1 AND id = $2', [id]);
  const shipment = (id) => one('SELECT * FROM app.shipments WHERE company_id = $1 AND id = $2', [id]);
  const invoice = (id) => one('SELECT * FROM app.sales_invoices WHERE company_id = $1 AND id = $2', [id]);
  const roleAcc = async (role) => (await one('SELECT account_id FROM app.account_determination WHERE company_id = $1 AND role = $2 AND account_id IS NOT NULL ORDER BY valid_from DESC LIMIT 1', [role])).account_id;
  const net = async (role) => num((await one('SELECT coalesce(sum(amount), 0) AS b FROM app.journal_lines WHERE company_id = $1 AND account_id = $2', [await roleAcc(role)])).b);
  const partyNet = async (role, party) => num((await one('SELECT coalesce(sum(amount), 0) AS b FROM app.journal_lines WHERE company_id = $1 AND account_id = $2 AND party_id = $3', [await roleAcc(role), party])).b);
  const balanced = async (entry) => num((await one('SELECT sum(amount) AS s FROM app.journal_lines WHERE company_id = $1 AND entry_id = $2', [entry])).s);
  const roleSum = async (entry, role) => num((await one('SELECT coalesce(sum(l.amount), 0) AS s FROM app.journal_lines l WHERE l.company_id = $1 AND l.entry_id = $2 AND l.account_id = $3', [entry, await roleAcc(role)])).s);
  const hand = async (warehouse, variant) => num((await one('SELECT coalesce(sum(on_hand), 0) AS q FROM app.stock_balances WHERE company_id = $1 AND warehouse_id = $2 AND variant_id = $3', [warehouse, variant])).q);
  const kindHand = async (kind, variant) => num((await one(`SELECT coalesce(sum(b.on_hand), 0) AS q FROM app.stock_balances b JOIN app.warehouses w ON w.company_id = b.company_id AND w.id = b.warehouse_id
    WHERE b.company_id = $1 AND w.kind = $2 AND b.variant_id = $3`, [kind, variant])).q);
  const transitOf = async (courierId) => (await one('SELECT transit_warehouse_id AS w FROM app.courier_profiles WHERE company_id = $1 AND party_id = $2', [courierId])).w;
  const entriesOf = (sourceType, id) => all('SELECT * FROM app.journal_entries WHERE company_id = $1 AND source_type = $2 AND source_id = $3 ORDER BY entry_seq', [sourceType, id]);
  const credit = async (cu) => num((await one(`SELECT coalesce(sum(o.open), 0) AS s FROM app.open_items o JOIN app.accounts a ON a.company_id = o.company_id AND a.id = o.account_id
    WHERE o.company_id = $1 AND o.party_id = $2 AND o.side = 'credit' AND a.control_kind = 'receivable'`, [cu])).s);
  /** Σ أرصدة المناديب بالطرف = رصيد حساب العهدة، وكذا المطالبات (D11 وC2). */
  const totals = async () => must(await get('/courier-totals'), 200).body;
  const sumsMatch = async () => {
    const t = await totals();
    assert.equal(t.matches, true, JSON.stringify(t));
    assert.equal(num(t.custody_parties), await net('courier_clearing'));
    assert.equal(num(t.claims_parties), await net('courier_claims'));
    assert.equal(t.non_courier_parties, 0);
    return t;
  };
  /** تقادم الطلب ساعات (اختبار فقط): يُرجَع وقت إنشائه إلى الخلف. */
  const age = (reservation, hours) => su.query(`BEGIN; SET LOCAL session_replication_role = replica;
    UPDATE app.reservations SET created_at = created_at - make_interval(hours => ${Number(hours)}) WHERE company_id = '${company}' AND id = '${reservation}'; COMMIT;`);
  return { app, su, owner, company, run, get, one, all, branch, wh, activity, safe, staff, till, product, stock, barcode, courier, order, ship, res, shipment, invoice,
    roleAcc, net, partyNet, balanced, roleSum, hand, kindHand, transitOf, entriesOf, credit, totals, sumsMatch, age };
}
