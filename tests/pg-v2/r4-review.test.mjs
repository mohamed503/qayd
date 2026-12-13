// مراجعة Claude لتنفيذ R4-4..R4-7: عيوب كشفتها القراءة وتُثبت هنا قبل إصلاحها في 0038 (V1–V10).
import assert from 'node:assert/strict';
import test from 'node:test';
import { ID, uid } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person } from './ops-kit.mjs';

const C1 = ID.company(1);
const P = (n = 1) => `/companies/${ID.company(n)}`;
const B1 = ID.branch(1);
const W1 = ID.warehouse(1);
const W2 = ID.warehouse(1, 2);
const TR1 = uid(7701);

const isoDate = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86400e3).toISOString().slice(0, 10);

async function shop() {
  const app = await startApp();
  await app.su.query(`INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) VALUES ('${TR1}', '${C1}', '${B1}', 'TRV1', 'عبور مراجعة', 'transit')`);
  const boss = await person(app, 'owner', { mfa: true });
  const make = async (name, tracking) => {
    const prod = must(await boss.run('catalog.create_product', { kind: 'goods', name, unit: 'قطعة', activity: ID.activity(1), price: 20, options: [], variants: [{ values: [] }], ...(tracking ? { tracking } : {}) }), 200).body.result.id;
    const v = (await app.su.query('SELECT id FROM app.product_variants WHERE product_id = $1', [prod])).rows[0].id;
    return { prod, v };
  };
  const staff = async (role, scope = {}) => person(app, role, { scope, mfa: true });
  const lots = async (v, w = W1) => (await app.su.query(
    'SELECT lt.lot_no, lb.on_hand::float8 AS q, lb.reserved::float8 AS r FROM app.lot_balances lb JOIN app.lots lt ON lt.id = lb.lot_id WHERE lb.warehouse_id = $1 AND lb.variant_id = $2 ORDER BY lt.lot_no',
    [w, v])).rows.map((x) => [x.lot_no, x.q, x.r]);
  const bal = async (v, w = W1) => (await app.su.query('SELECT coalesce(on_hand, 0)::float8 AS q, coalesce(value, 0)::float8 AS v, reserved::float8 AS r FROM app.stock_balances WHERE warehouse_id = $1 AND variant_id = $2', [w, v])).rows[0];
  const docOf = async (type) => (await app.su.query('SELECT id FROM app.stock_documents WHERE type = $1 ORDER BY id DESC LIMIT 1', [type])).rows[0].id;
  return { app, boss, make, staff, lots, bal, docOf };
}
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
const rid = (r) => must(r, 200).body.result.id;
const LOT = { track_lot: true, track_expiry: true, min_shelf_days: 0 };
const SER = { track_serial: true };

test('V1 عكس مستند بدفعات يعيد الدفعات نفسها لا FEFO، وعكس تلف دفعة منتهية ممكن', async () => {
  const { app, boss, make, lots, docOf } = await shop();
  const { v } = await make('دواء عكس', LOT);
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 2, cost: 5, lots: [{ lot_no: 'FAR', expiry: isoDate(300), qty: 2 }] }] }), 200);
  const farDoc = await docOf('opening');
  must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: v, qty: 3, cost: 5, lots: [{ lot_no: 'NEAR', expiry: isoDate(30), qty: 3 }] }], reason: 'وارد ثانٍ' }), 200);
  // FEFO كان سيأخذ NEAR؛ العكس الصحيح يخرج FAR نفسها
  must(await boss.run('stock.reverse', { document: farDoc, reason: 'افتتاح خاطئ' }), 200);
  assert.deepEqual(await lots(v), [['FAR', 0, 0], ['NEAR', 3, 0]]);
  // تلف بدفعة صريحة ثم عكسه يعيدها
  must(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: v, qty: 1, lots: [{ lot_no: 'NEAR', qty: 1 }] }], reason: 'كسر' }), 200);
  must(await boss.run('stock.reverse', { document: await docOf('damage'), reason: 'لم ينكسر' }), 200);
  assert.deepEqual(await lots(v), [['FAR', 0, 0], ['NEAR', 3, 0]]);
  no500(app);
});

test('V2 عكس مستند بسيريال: القطعة نفسها تعود أو تخرج', async () => {
  const { app, boss, make, bal, docOf } = await shop();
  const { v } = await make('هاتف عكس', SER);
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 2, cost: 100, serials: [{ sn: 'RV-1' }, { sn: 'RV-2' }] }] }), 200);
  must(await boss.run('stock.dispose', { warehouse: W1, kind: 'loss', lines: [{ variant: v, qty: 1, serials: ['RV-1'] }], reason: 'ضاع' }), 200);
  must(await boss.run('stock.reverse', { document: await docOf('loss'), reason: 'وُجد' }), 200);
  assert.equal((await bal(v)).q, 2);
  assert.equal(must(await boss.get(`${P()}/serial-lookup?value=RV-1`), 200).body.disposition, 'stock');
  no500(app);
});

test('V3 اعتماد جرد بأكثر من 500 فرق ينجح بمستند واحد', async () => {
  const { app, boss, bal } = await shop();
  const n = 620;
  await app.su.query(`INSERT INTO app.products (company_id, id, kind, name, base_unit) SELECT '${C1}', md5('rvp' || i)::uuid, 'goods', 'جرد ' || i, 'قطعة' FROM generate_series(1, ${n}) i`);
  await app.su.query(`INSERT INTO app.product_variants (company_id, id, product_id, combo_key) SELECT '${C1}', md5('rvv' || i)::uuid, md5('rvp' || i)::uuid, '' FROM generate_series(1, ${n}) i`);
  const vs = (await app.su.query(`SELECT md5('rvv' || i)::uuid::text AS id FROM generate_series(1, ${n}) i ORDER BY i`)).rows.map((r) => r.id);
  for (let i = 0; i < n; i += 150) must(await boss.run('stock.open', { warehouse: W1, lines: vs.slice(i, i + 150).map((variant) => ({ variant, qty: 2, cost: 1 })) }), 200);
  const s = rid(await boss.run('counts.start', { warehouse: W1, policy: 'freeze', scope: 'warehouse' }));
  for (let i = 0; i < n; i += 150) must(await boss.run('counts.record', { session: s, lines: vs.slice(i, i + 150).map((variant) => ({ variant, qty: 1 })) }), 200);
  must(await boss.run('counts.approve', { session: s, reason: 'اعتماد جرد كبير' }), 200);
  assert.equal((await bal(vs[0])).q, 1);
  assert.equal((await bal(vs[n - 1])).q, 1);
  const lines = (await app.su.query("SELECT count(*)::int AS n FROM app.stock_movements m JOIN app.stock_documents d ON d.id = m.document_id WHERE d.type = 'count_adjust'")).rows[0].n;
  assert.equal(lines, n);
  no500(app);
});

test('V4 الجرد بالمتغير يرفض صنفاً بدفعات أو سيريال فوراً (لا جلسة عالقة)', async () => {
  const { app, boss, make } = await shop();
  const { v } = await make('دواء جرد', LOT);
  const { v: ph } = await make('هاتف جرد', SER);
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 2, cost: 5, lots: [{ lot_no: 'C1', expiry: isoDate(100), qty: 2 }] }] }), 200);
  const s = rid(await boss.run('counts.start', { warehouse: W1, policy: 'live', scope: 'warehouse' }));
  must(await boss.run('counts.record', { session: s, lines: [{ variant: v, qty: 1 }] }), 409);
  must(await boss.run('counts.record', { session: s, lines: [{ variant: ph, qty: 1 }] }), 409);
  must(await boss.run('counts.cancel', { session: s, reason: 'تجربة' }), 200);
  must(await boss.run('counts.start', { warehouse: W1, policy: 'live', scope: 'lines', variants: [v] }), 409);
  no500(app);
});

test('V5 تحويل صنف بسيريال: يُنشأ، ولا يُرسل حتى تُختار قطعه (R6-2 ب)', async () => {
  const { app, boss, make, staff } = await shop();
  const { v } = await make('هاتف تحويل', SER);
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 100, serials: [{ sn: 'TV-1' }] }] }), 200);
  const t = must(await boss.run('transfers.create', { from: W1, to: W2, transit: TR1, lines: [{ variant: v, qty: 1 }] }), 200).body.result.id;
  must(await (await staff('branch_manager')).run('transfers.approve', { transfer: t }), 200);
  must(await boss.run('transfers.dispatch', { transfer: t }), 409);
  must(await boss.run('transfers.pick', { transfer: t, line: 1, units: ['TV-1'] }), 200);
  must(await boss.run('transfers.dispatch', { transfer: t }), 200);
  no500(app);
});

test('V6 تفعيل السيريال لصنف له رصيد: يتطلب قطعاً بعدد الرصيد، وينشئها ذرياً', async () => {
  const { app, boss, make, bal } = await shop();
  const { prod, v } = await make('جهاز قديم', null);
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 2, cost: 50 }] }), 200);
  must(await boss.run('catalog.enable_tracking', { product: prod, track_serial: true }), 409);
  must(await boss.run('catalog.enable_tracking', { product: prod, track_serial: true, warehouses: [{ warehouse: W1, lines: [{ variant: v, serials: [{ sn: 'EN-1' }] }] }] }), 409);
  must(await boss.run('catalog.enable_tracking', { product: prod, track_serial: true, warehouses: [{ warehouse: W1, lines: [{ variant: v, serials: [{ sn: 'EN-1' }, { sn: 'EN-2' }] }] }] }), 200);
  assert.equal((await app.su.query("SELECT count(*)::int AS n FROM app.serial_units WHERE variant_id = $1 AND disposition = 'stock' AND warehouse_id = $2", [v, W1])).rows[0].n, 2);
  must(await boss.run('stock.dispose', { warehouse: W1, kind: 'loss', lines: [{ variant: v, qty: 1, serials: ['EN-2'] }], reason: 'ضاع' }), 200);
  assert.equal((await bal(v)).q, 1);
  no500(app);
});

test('V7 swap_lot ذهاباً وإياباً بين دفعتين', async () => {
  const { app, boss, make, lots } = await shop();
  const { v } = await make('كريم تبديل', LOT);
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 10, cost: 6, lots: [{ lot_no: 'A', expiry: isoDate(40), qty: 5 }, { lot_no: 'B', expiry: isoDate(120), qty: 5 }] }] }), 200);
  const ids = Object.fromEntries((await app.su.query('SELECT lot_no, id FROM app.lots WHERE variant_id = $1', [v])).rows.map((r) => [r.lot_no, r.id]));
  const cu = must(await boss.run('customers.create', { name: 'زبون تبديل', phone: '0941234567', branch: B1 }), 200).body.result.id;
  must(await boss.run('customers.update', { customer: cu, name: 'زبون تبديل', phone: '0941234567', verified: true }, { expected: 1 }), 200);
  const r = rid(await boss.run('reservations.reserve', { branch: B1, warehouse: W1, customer: cu, source: 'phone', lines: [{ variant: v, qty: 3 }] }));
  must(await boss.run('reservations.swap_lot', { reservation: r, line: 1, lot: ids.B }), 200);
  must(await boss.run('reservations.swap_lot', { reservation: r, line: 1, lot: ids.A }), 200);
  assert.deepEqual(await lots(v), [['A', 5, 3], ['B', 5, 0]]);
  must(await boss.run('reservations.release', { reservation: r, reason: 'انتهى' }), 200);
  assert.deepEqual(await lots(v), [['A', 5, 0], ['B', 5, 0]]);
  no500(app);
});

test('V8 تاريخ صلاحية غير موجود في التقويم ⇒ 422 لا 500', async () => {
  const { app, boss, make } = await shop();
  const { v } = await make('دواء تاريخ', LOT);
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 5, lots: [{ lot_no: 'D1', expiry: '2031-02-30', qty: 1 }] }] }), 422);
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 5, gs1: '(10)D2(17)310230' }] }), 422);
  no500(app);
});
