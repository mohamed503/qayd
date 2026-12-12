// التوفر في الفروع الأخرى وطلبات الصنف منها (R4-06 §6: Q1–Q12؛ R2-02B §6).
import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, ID, uid } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person } from './ops-kit.mjs';

const C1 = ID.company(1);
const P = (n = 1) => `/companies/${ID.company(n)}`;
const B1 = ID.branch(1);
const B2 = ID.branch(1, 2);
const W1 = ID.warehouse(1);
const W2 = ID.warehouse(1, 2);
const R1 = ID.register(1);
const R2 = uid(6602);
const TR2 = uid(6603);

async function shop() {
  const app = await startApp();
  // نقطة بيع ثانية في الفرع 1، ومخزن عبور للفرع 2 (المورّد)
  await app.su.query(`INSERT INTO app.pos_registers (id, company_id, branch_id, default_warehouse_id, code, name) VALUES ('${R2}', '${C1}', '${B1}', '${W1}', 'POS-2', 'نقطة 2')`);
  await app.su.query(`INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) VALUES ('${TR2}', '${C1}', '${B2}', 'TR-B2', 'عبور ب2', 'transit')`);
  const boss = await person(app, 'owner', { mfa: true });
  const make = async (name = 'فستان', { stock = 0, w = W2, cost = 50 } = {}) => {
    const prod = must(await boss.run('catalog.create_product', { kind: 'goods', name, unit: 'قطعة', activity: ID.activity(1), price: 120, options: [], variants: [{ values: [] }] }), 200).body.result.id;
    const v = (await app.su.query('SELECT id FROM app.product_variants WHERE product_id = $1', [prod])).rows[0].id;
    if (stock) must(await boss.run('stock.open', { warehouse: w, lines: [{ variant: v, qty: stock, cost }] }), 200);
    return v;
  };
  const staff = async (role, scope = {}, n = 1) => person(app, role, { n, scope, mfa: true });
  let k = 0;
  const customer = async (name = 'سارة المنصوري', phone = null) => {
    k += 1;
    const ph = phone ?? `094${String(k).padStart(7, '0')}`;
    const id = must(await boss.run('customers.create', { name, phone: ph, branch: B1 }), 200).body.result.id;
    must(await boss.run('customers.update', { customer: id, name, phone: ph, verified: true }, { expected: 1 }), 200);
    return { id, name, phone: ph };
  };
  const bal = async (v, w = W2) => (await app.su.query(
    'SELECT coalesce(on_hand, 0)::float8 AS q, coalesce(reserved, 0)::float8 AS r, coalesce(seq, 0)::int AS seq FROM app.stock_balances WHERE warehouse_id = $1 AND variant_id = $2',
    [w, v])).rows[0] ?? { q: 0, v: 0, r: 0, seq: 0 };
  const drain = async (kind = 'stock_requests.expire') => {
    await app.su.query("UPDATE app.jobs SET available_at = now() - interval '1 second' WHERE kind = $1", [kind]);
    await app.worker.drain();
  };
  return { app, boss, make, staff, customer, bal, drain };
}
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
const rid = (r) => must(r, 200).body.result.id;

test('Q1 الدورة: طلب بلا أثر ← قبول ← تحرير، ثم رفض بسبب، ثم انتهاء بالعامل بلا قبول آلي', async () => {
  const { app, boss, make, staff, bal, drain } = await shop();
  const v = await make('فستان', { stock: 5, w: W2 });
  const cash1 = await staff('cashier', { register: R1 });
  const keep2 = await staff('warehouse_keeper', { warehouse: W2 });
  const before = await bal(v, W2);
  const req1 = rid(await cash1.run('stock_requests.create', { register: R1, supplier_branch: B2, kind: 'pickup_there', lines: [{ variant: v, qty: 2 }] }));
  // الطلب لا يغيّر الأرصدة ولا seq
  assert.deepEqual(await bal(v, W2), before);
  // القبول يحجز
  must(await keep2.run('stock_requests.accept', { request: req1 }), 200);
  assert.equal((await bal(v, W2)).r, 2);
  // التحرير يحرر الحجز
  must(await keep2.run('stock_requests.release', { request: req1, reason: 'ألغت الزبونة' }), 200);
  assert.equal((await bal(v, W2)).r, 0);
  assert.equal(must(await cash1.get(`${P()}/stock-requests/${req1}`), 200).body.status, 'released');
  // رفض بسبب
  const req2 = rid(await cash1.run('stock_requests.create', { register: R1, supplier_branch: B2, kind: 'pickup_there', lines: [{ variant: v, qty: 1 }] }));
  must(await keep2.run('stock_requests.reject', { request: req2, reason_code: 'other' }), 422);
  must(await keep2.run('stock_requests.reject', { request: req2, reason_code: 'sold', note: 'بيع للتو' }), 200);
  assert.equal(must(await cash1.get(`${P()}/stock-requests/${req2}`), 200).body.status, 'rejected');
  // انتهاء طلب غير مجاب بعد answer_by ⇒ expired (لا قبول آلي)
  const req3 = rid(await cash1.run('stock_requests.create', { register: R1, supplier_branch: B2, kind: 'pickup_there', lines: [{ variant: v, qty: 1 }] }));
  await app.su.query("UPDATE app.stock_requests SET answer_by = now() - interval '1 minute' WHERE id = $1", [req3]);
  await drain();
  assert.equal(must(await cash1.get(`${P()}/stock-requests/${req3}`), 200).body.status, 'expired');
  assert.equal((await bal(v, W2)).r, 0);
  no500(app);
});

test('Q2 50 طلباً على آخر قطعة ثم 50 قبولاً متزامناً ⇒ claim واحد ينجح', async () => {
  const { app, boss, make, staff, bal } = await shop();
  const v = await make('آخر فستان', { stock: 1, w: W2 });
  const keep2 = await staff('warehouse_keeper', { warehouse: W2 });
  // 5 نقاط بيع × 10 طلبات = 50 طلباً
  const regs = [R1, R2];
  for (let i = 3; i <= 5; i += 1) {
    const r = uid(6610 + i);
    await app.su.query(`INSERT INTO app.pos_registers (id, company_id, branch_id, default_warehouse_id, code, name) VALUES ($1, $2, $3, $4, $5, $6)`, [r, C1, B1, W1, `P${i}`, `نقطة ${i}`]);
    regs.push(r);
  }
  const reqs = [];
  for (const r of regs) {
    for (let j = 0; j < 10; j += 1) {
      reqs.push(rid(await boss.run('stock_requests.create', { register: r, supplier_branch: B2, kind: 'pickup_there', lines: [{ variant: v, qty: 1 }] })));
    }
  }
  const res = await Promise.all(reqs.map((id) => keep2.run('stock_requests.accept', { request: id })));
  assert.equal(res.filter((r) => r.status === 200).length, 1);
  assert.equal(res.filter((r) => r.status === 409).length, 49);
  assert.equal((await bal(v, W2)).r, 1);
  no500(app);
});

test('Q3 قبول مع حجز وتلف متزامنين على آخر قطعة ⇒ واحد فقط ينجح', async () => {
  const { app, boss, make, staff, customer } = await shop();
  const v = await make('قطعة نادرة', { stock: 1, w: W2 });
  const cu = await customer();
  const keep2 = await staff('warehouse_keeper', { warehouse: W2 });
  const req = rid(await boss.run('stock_requests.create', { register: R1, supplier_branch: B2, kind: 'pickup_there', lines: [{ variant: v, qty: 1 }] }));
  const res = await Promise.all([
    keep2.run('stock_requests.accept', { request: req }),
    boss.run('reservations.reserve', { branch: B2, warehouse: W2, customer: cu.id, source: 'phone', lines: [{ variant: v, qty: 1 }] }),
    boss.run('stock.dispose', { warehouse: W2, kind: 'damage', lines: [{ variant: v, qty: 1 }], reason: 'تلف' }),
  ]);
  assert.equal(res.filter((r) => r.status === 200).length, 1);
  assert.equal(res.filter((r) => r.status === 409).length, 2);
  no500(app);
});

test('Q4 رد التوفر: بلا رقم ولا تكلفة ولا معرّف مخزن، والدرجات عند 0 و1 و2 و3 مع low_max=2', async () => {
  const { app, boss, make, staff } = await shop();
  const cash1 = await staff('cashier', { register: R1 });
  const v0 = await make('صفر', { stock: 0, w: W2 });
  const v1 = await make('واحد', { stock: 1, w: W2 });
  const v2 = await make('اثنان', { stock: 2, w: W2 });
  const v3 = await make('ثلاثة', { stock: 3, w: W2 });
  for (const [v, want] of [[v0, 'none'], [v1, 'low'], [v2, 'low'], [v3, 'available']]) {
    const items = must(await cash1.get(`${P()}/availability?variant=${v}&register=${R1}`), 200).body.items;
    assert.equal(items.length, 1);
    const row = items[0];
    assert.deepEqual(Object.keys(row).sort(), ['branch_id', 'branch_name', 'id', 'level']);
    assert.ok(Object.values(row).every((x) => typeof x === 'string'));
    assert.equal(row.level, want);
  }
  no500(app);
});

test('Q5 انتهاء الحجز مقابل الشحن المتزامن ⇒ واحد فقط ينجح، والانتهاء يحرر الحجز', async () => {
  const { app, boss, make, staff, bal, drain } = await shop();
  const v = await make('حقيبة', { stock: 2, w: W2 });
  const keep2 = await staff('warehouse_keeper', { warehouse: W2 });
  const req = rid(await boss.run('stock_requests.create', { register: R1, supplier_branch: B2, kind: 'ship_here', lines: [{ variant: v, qty: 1 }] }));
  must(await keep2.run('stock_requests.accept', { request: req }), 200);
  await app.su.query("UPDATE app.stock_requests SET hold_until = now() - interval '1 minute' WHERE id = $1", [req]);
  const [shipRes] = await Promise.all([keep2.run('stock_requests.ship', { request: req }), drain()]);
  const st = (await app.su.query('SELECT status FROM app.stock_requests WHERE id = $1', [req])).rows[0].status;
  if (shipRes.status === 200) {
    assert.equal(st, 'shipped');
    assert.equal((await bal(v, W2)).r, 1);
  } else {
    assert.equal(shipRes.status, 409);
    assert.equal(st, 'expired');
    assert.equal((await bal(v, W2)).r, 0);
  }
  // اختبار مباشر أن انتهاء held يحرر المحجوز
  const req2 = rid(await boss.run('stock_requests.create', { register: R1, supplier_branch: B2, kind: 'pickup_there', lines: [{ variant: v, qty: 1 }] }));
  must(await keep2.run('stock_requests.accept', { request: req2 }), 200);
  await app.su.query("UPDATE app.stock_requests SET hold_until = now() - interval '1 minute' WHERE id = $1", [req2]);
  await drain();
  assert.equal((await app.su.query('SELECT status FROM app.stock_requests WHERE id = $1', [req2])).rows[0].status, 'expired');
  const openReqClaims = (await app.su.query('SELECT count(*)::int AS n FROM app.stock_claims WHERE request_id = $1 AND open > 0', [req2])).rows[0].n;
  assert.equal(openReqClaims, 0);
  no500(app);
});

test('Q6 إلغاء الطلب بعد الشحن وقبل الإرسال يلغي التحويل المرتبط ذرياً، وبعد الإرسال 409', async () => {
  const { app, boss, make, staff, bal } = await shop();
  const v = await make('معطف', { stock: 4, w: W2 });
  const cash1 = await staff('cashier', { register: R1 });
  const keep2 = await staff('warehouse_keeper', { warehouse: W2 });
  const req = rid(await cash1.run('stock_requests.create', { register: R1, supplier_branch: B2, kind: 'ship_here', lines: [{ variant: v, qty: 2 }] }));
  must(await keep2.run('stock_requests.accept', { request: req }), 200);
  const trId = rid(await keep2.run('stock_requests.ship', { request: req }));
  // إلغاء الطلب قبل إرسال التحويل ⇒ يلغي التحويل ويحرر claims
  must(await cash1.run('stock_requests.cancel', { request: req, reason: 'ألغى الزبون' }), 200);
  assert.equal((await app.su.query('SELECT status FROM app.stock_transfers WHERE id = $1', [trId])).rows[0].status, 'cancelled');
  assert.equal((await bal(v, W2)).r, 0);
  // طلب ثانٍ يُرسل تحويله ⇒ إلغاء الطلب يُرفض بـ 409
  const req2 = rid(await cash1.run('stock_requests.create', { register: R1, supplier_branch: B2, kind: 'ship_here', lines: [{ variant: v, qty: 1 }] }));
  must(await keep2.run('stock_requests.accept', { request: req2 }), 200);
  const tr2 = rid(await keep2.run('stock_requests.ship', { request: req2 }));
  must(await keep2.run('transfers.dispatch', { transfer: tr2 }), 200);
  must(await cash1.run('stock_requests.cancel', { request: req2, reason: 'متأخر' }), 409);
  no500(app);
});

test('Q6b (مراجعة V9) إلغاء التحويل المرتبط من جهة المورّد يحرر الطلب، فلا طلب «مشحون» يتيم', async () => {
  const { app, make, staff, bal } = await shop();
  const v = await make('شال', { stock: 3, w: W2 });
  const cash1 = await staff('cashier', { register: R1 });
  const keep2 = await staff('warehouse_keeper', { warehouse: W2 });
  const req = rid(await cash1.run('stock_requests.create', { register: R1, supplier_branch: B2, kind: 'ship_here', lines: [{ variant: v, qty: 1 }] }));
  must(await keep2.run('stock_requests.accept', { request: req }), 200);
  const trId = rid(await keep2.run('stock_requests.ship', { request: req }));
  must(await keep2.run('transfers.cancel', { transfer: trId, reason: 'لا شحن اليوم' }), 200);
  assert.equal((await app.su.query('SELECT status FROM app.stock_requests WHERE id = $1', [req])).rows[0].status, 'released');
  assert.equal((await bal(v, W2)).r, 0);
  no500(app);
});

test('Q7 فرع لا يشارك لا يظهر إطلاقاً، وشركة أخرى صفر', async () => {
  const { app, boss, make, staff } = await shop();
  const v = await make('قميص', { stock: 5, w: W2 });
  const cash1 = await staff('cashier', { register: R1 });
  must(await boss.run('stock_requests.set_settings', { branch: B2, shares: false }), 200);
  const items = must(await cash1.get(`${P()}/availability?variant=${v}&register=${R1}`), 200).body.items;
  assert.deepEqual(items, []);
  // شركة أخرى ⇒ 403
  const other = await staff('owner', {}, 2);
  must(await other.get(`${P(1)}/availability?variant=${v}&register=${R1}`), 403);
  no500(app);
});

test('Q8 مخزن عبور/تالف لا يُحسب، وقطعة محجوزة لزبون لا تُعرض متوفرة', async () => {
  const { app, boss, make, staff, customer } = await shop();
  const v = await make('حذاء', { stock: 2, w: W2 });
  const cash1 = await staff('cashier', { register: R1 });
  const cu = await customer();
  // حجز القطعتين في W2 ⇒ المتاح = 0 ⇒ none
  must(await boss.run('reservations.reserve', { branch: B2, warehouse: W2, customer: cu.id, source: 'phone', lines: [{ variant: v, qty: 2 }] }), 200);
  // إضافة رصيد في مخزن العبور TR2 (ليس قابلاً للبيع) ⇒ لا يظهر في التوفر
  must(await boss.run('stock.open', { warehouse: TR2, lines: [{ variant: v, qty: 10, cost: 50 }] }), 200);
  const items = must(await cash1.get(`${P()}/availability?variant=${v}&register=${R1}`), 200).body.items;
  assert.equal(items[0].level, 'none');
  no500(app);
});

test('Q9 الحد: الطلب الحادي عشر من نقطة البيع نفسها ⇒ 409، ونقطة أخرى لا تتأثر، مع قفل صف النقطة', async () => {
  const { app, boss, make, staff } = await shop();
  const v = await make('كنزة', { stock: 20, w: W2 });
  const cash1 = await staff('cashier', { register: R1 });
  const cash2 = await staff('cashier', { register: R2 });
  for (let i = 0; i < 10; i += 1) {
    must(await cash1.run('stock_requests.create', { register: R1, supplier_branch: B2, kind: 'pickup_there', lines: [{ variant: v, qty: 1 }] }), 200);
  }
  must(await cash1.run('stock_requests.create', { register: R1, supplier_branch: B2, kind: 'pickup_there', lines: [{ variant: v, qty: 1 }] }), 409);
  // إثبات قفل صف نقطة البيع في create: نُمسك صف R2 بقفل FOR UPDATE ثم نتحقق أن create ينتظر
  const hold = await connect(app.name);
  await hold.query('BEGIN');
  await hold.query('SELECT 1 FROM app.pos_registers WHERE id = $1 FOR SHARE', [R2]);
  let done = false;
  const pCreate = cash2.run('stock_requests.create', { register: R2, supplier_branch: B2, kind: 'pickup_there', lines: [{ variant: v, qty: 1 }] }).then((r) => { done = true; return r; });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(done, false, 'stock_requests.create must lock pos_registers row FOR UPDATE');
  await hold.query('COMMIT');
  await hold.end();
  assert.equal((await pCreate).status, 200);
  no500(app);
});

test('Q10 SoD: الطالب لا يقبل نفسه، والقبول بصلاحية مخزن المورّد فقط لا الطالب', async () => {
  const { app, boss, make, staff } = await shop();
  const v = await make('قبعة', { stock: 5, w: W2 });
  const cash1 = await staff('cashier', { register: R1 });
  const keep1 = await staff('warehouse_keeper', { warehouse: W1 }); // مخزن الطالب لا المورّد!
  must(await boss.run('org.set_sod_mode', { mode: 'enforced' }), 200);
  const req = rid(await boss.run('stock_requests.create', { register: R1, supplier_branch: B2, kind: 'pickup_there', lines: [{ variant: v, qty: 1 }] }));
  // الطالب نفسه (المالك) لا يقبل مع enforced ⇒ 409 SOD_CONFLICT
  must(await boss.run('stock_requests.accept', { request: req, reason: 'أريد القبول' }), 409);
  // موظف مخزن الطالب (W1) لا يقبل طلب مخزن المورّد (W2) ⇒ 403
  must(await keep1.run('stock_requests.accept', { request: req }), 403);
  // كاشير الفرع أ لا يرى مخزن ب عبر /stock ⇒ 200 فارغ أو 403
  const stW2 = await cash1.get(`${P()}/warehouses/${W2}/stock`);
  assert.ok(stW2.status === 403 || (stW2.status === 200 && stW2.body.items.length === 0));
  no500(app);
});

test('Q11 ship: التحويل بحالة approved، انتقال claims بلا فجوة، والإرسال والاستلام ⇒ fulfilled', async () => {
  const { app, boss, make, staff, bal } = await shop();
  const v = await make('جاكيت', { stock: 3, w: W2 });
  const cash1 = await staff('cashier', { register: R1 });
  const keep2 = await staff('warehouse_keeper', { warehouse: W2 });
  const keep1 = await staff('warehouse_keeper', { warehouse: W1 });
  const req = rid(await cash1.run('stock_requests.create', { register: R1, supplier_branch: B2, kind: 'ship_here', lines: [{ variant: v, qty: 2 }] }));
  must(await keep2.run('stock_requests.accept', { request: req }), 200);
  const trId = rid(await keep2.run('stock_requests.ship', { request: req }));
  assert.equal((await app.su.query('SELECT status FROM app.stock_transfers WHERE id = $1', [trId])).rows[0].status, 'approved');
  assert.equal((await bal(v, W2)).r, 2);
  // إرسال ثم استلام ⇒ الطلب يصبح fulfilled
  must(await keep2.run('transfers.dispatch', { transfer: trId }), 200);
  must(await keep1.run('transfers.receive', { transfer: trId, lines: [{ line: 1, qty: 2 }] }), 200);
  assert.equal((await app.su.query('SELECT status FROM app.stock_requests WHERE id = $1', [req])).rows[0].status, 'fulfilled');
  no500(app);
});

test('Q12 الخصوصية: الاسم الأول وآخر رقمين فقط للمورّد قبل القبول، والكامل بعده', async () => {
  const { app, boss, make, staff, customer } = await shop();
  const v = await make('وشاح', { stock: 3, w: W2 });
  const cu = await customer('أمل بن علي', '0912345678');
  const cash1 = await staff('cashier', { register: R1 });
  const keep2 = await staff('warehouse_keeper', { warehouse: W2 });
  const req = rid(await cash1.run('stock_requests.create', { register: R1, supplier_branch: B2, kind: 'pickup_there', lines: [{ variant: v, qty: 1 }], customer: cu.id }));
  // قبل القبول: المورّد يرى الاسم الأول وآخر رقمين فقط
  const pre = must(await keep2.get(`${P()}/stock-requests/${req}`), 200).body;
  assert.deepEqual([pre.customer_name, pre.customer_phone], ['أمل', '***********78']);
  // بعد القبول: المورّد يرى الاسم والهاتف كاملين
  must(await keep2.run('stock_requests.accept', { request: req }), 200);
  const post = must(await keep2.get(`${P()}/stock-requests/${req}`), 200).body;
  assert.deepEqual([post.customer_name, post.customer_phone], ['أمل بن علي', '+218912345678']);
  no500(app);
});
