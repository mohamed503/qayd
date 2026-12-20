// R6-8 الطلبات والعربون (D1–D8، D23–D25، C3) — حالات الخطة. كل اختبار من شركة جديدة فارغة عبر HTTP.
import assert from 'node:assert/strict';
import test from 'node:test';
import { must } from './app.mjs';
import { v7 } from './ops-kit.mjs';
import { fresh, nextPhone, no500, num, rid, why } from './orders-kit.mjs';

const count = async (f, sql, params = []) => Number((await f.one(sql, params)).n);
const stages = async (f) => Object.fromEntries(must(await f.get('/order-counts'), 200).body.items.map((x) => [x.id, x.count]));

test('O1 دورة الحالات الست: بانتظار التأكيد ← محجوز ← تجهيز ← مع المندوب ← راجع ← مغلق، والعدّاد لكل مرحلة', async () => {
  const f = await fresh('طلبات 1');
  const dress = await f.product('فستان', 300);
  must(await f.stock(dress, 5, 120), 200);
  const k = await f.courier();
  const r = await f.order([{ variant: dress, qty: 1 }], { confirm: false, courier: k });
  assert.deepEqual([(await f.res(r)).stage, (await f.res(r)).hold_status], ['pending', 'held']);
  must(await f.run('reservations.confirm', { reservation: r }), 200);
  assert.equal((await f.res(r)).stage, 'reserved');
  const s = rid(await f.run('shipments.create', { reservation: r, courier: k }));
  assert.equal((await f.res(r)).stage, 'packing');
  must(await f.run('shipments.pack', { shipment: s, scans: [await f.barcode(dress)] }), 200);
  must(await f.run('shipments.handover', { courier: k, shipments: [s] }), 200);
  assert.equal((await f.res(r)).stage, 'out');
  assert.equal((await stages(f)).out, 1);
  must(await f.run('shipments.record_attempt', { shipment: s, result: 'no_answer' }), 200);
  assert.equal((await f.res(r)).stage, 'out');
  must(await f.run('shipments.mark_returning', { shipment: s, reason: 'رفض الاستلام' }), 200);
  assert.equal((await f.res(r)).stage, 'returning');
  assert.equal(must(await f.get('/orders?stage=returning'), 200).body.items.length, 1);
  must(await f.run('shipments.receive_return', { shipment: s }), 200);
  const done = await f.res(r);
  assert.deepEqual([done.stage, done.close_reason, done.hold_status], ['closed', 'returned', 'released']);
  // طلب يُسلَّم، وطلب يُستلم من المحل
  const r2 = await f.order([{ variant: dress, qty: 1 }], { courier: k });
  const { shipment } = await f.ship(r2, k, [await f.barcode(dress)]);
  must(await f.run('shipments.deliver', { shipment }), 200);
  assert.deepEqual([(await f.res(r2)).stage, (await f.res(r2)).close_reason], ['closed', 'delivered']);
  const r3 = await f.order([{ variant: dress, qty: 1 }], { fulfillment: 'pickup', city: null, fee: 0 });
  must(await f.run('sales.pickup', { reservation: r3, pay: { cash: 300, cash_treasury: f.safe } }), 200);
  assert.deepEqual([(await f.res(r3)).stage, (await f.res(r3)).close_reason], ['closed', 'picked_up']);
  assert.deepEqual(await stages(f), { pending: 0, reserved: 0, packing: 0, out: 0, returning: 0, closed: 3 });
  // تعديل العنوان بعد الكشف مرفوض، وطلب التوصيل لا يُسلَّم من المحل
  const v = (await f.res(r2)).version;
  assert.ok(['ORDER_IN_PROGRESS', 'ORDER_CLOSED'].includes(why(await f.run('orders.update', { reservation: r2, street: 'شارع آخر' }, { expected: v }), 409, 'STATE_CONFLICT')));
  const r4 = await f.order([{ variant: dress, qty: 1 }], { courier: k });
  assert.equal(why(await f.run('sales.pickup', { reservation: r4, pay: { cash: 300, cash_treasury: f.safe } }), 409, 'STATE_CONFLICT'), 'ORDER_FOR_DELIVERY');
  no500(f.app);
});

test('O2 العربون وقيده: م الخزنة · د عربون الزبائن، ويؤكد الطلب، وبرقم DP', async () => {
  const f = await fresh('طلبات 2');
  const bag = await f.product('حقيبة', 250);
  must(await f.stock(bag, 3, 90), 200);
  const r = await f.order([{ variant: bag, qty: 1 }], { confirm: false });
  const d = rid(await f.run('orders.take_deposit', { reservation: r, amount: 100, method: 'cash', treasury: f.safe }));
  const row = await f.one('SELECT * FROM app.order_deposits WHERE company_id = $1 AND id = $2', [d]);
  assert.deepEqual([row.kind, num(row.amount), row.no !== null], ['received', 100, true]);
  const [e] = await f.entriesOf('order_deposit', r);
  assert.equal(await f.balanced(e.id), 0);
  assert.equal(await f.roleSum(e.id, 'customer_deposits'), -100);
  assert.equal(await f.net('customer_deposits'), -100);
  const o = await f.res(r);
  assert.deepEqual([o.stage, o.hold_status, num(o.deposit_balance)], ['reserved', 'confirmed', 100]);
  // صفر ومن غير خزينة ⇒ رفض بلا أثر
  must(await f.run('orders.take_deposit', { reservation: r, amount: 0, method: 'cash', treasury: f.safe }), 422);
  assert.equal(num((await f.res(r)).deposit_balance), 100);
  no500(f.app);
});

test('O3 الرد بسقف orders.refund_max: فوقه REFUND_LIMIT بلا أثر، وتحته قيد الرد، وأكثر من الرصيد DEPOSIT_EXCEEDED', async () => {
  const f = await fresh('طلبات 3');
  const v = await f.product('حذاء', 200);
  must(await f.stock(v, 3, 80), 200);
  const r = await f.order([{ variant: v, qty: 1 }], { dep: 150 });
  const role = rid(await f.run('roles.create', { key: 'refunder', name: 'رد العربون', permissions: ['orders.refund', 'reservations.view', 'orders.view'],
    limits: [{ limit_key: 'orders.refund_max', value: 50, currency: 'LYD' }] }));
  const clerk = await f.staff(role);
  assert.equal(why(await clerk.run('orders.refund_deposit', { reservation: r, amount: 60, method: 'cash', treasury: f.safe, reason: 'طلب الزبونة' }), 409, 'STATE_CONFLICT'), 'REFUND_LIMIT');
  assert.equal(num((await f.res(r)).deposit_balance), 150);
  must(await clerk.run('orders.refund_deposit', { reservation: r, amount: 40, method: 'cash', treasury: f.safe, reason: 'طلب الزبونة' }), 200);
  assert.equal(num((await f.res(r)).deposit_balance), 110);
  assert.equal(await f.net('customer_deposits'), -110);
  assert.equal(why(await f.run('orders.refund_deposit', { reservation: r, amount: 200, method: 'cash', treasury: f.safe, reason: 'أكثر من الرصيد' }), 422, 'VALIDATION'), 'DEPOSIT_EXCEEDED');
  no500(f.app);
});

test('O4 المصادرة: قبل المهلة FORFEIT_TOO_EARLY؛ بعدها جزئية مع رد الباقي بقيد واحد (م العربون · د المصادر · د الخزنة)', async () => {
  const f = await fresh('طلبات 4');
  const v = await f.product('عباءة', 400);
  must(await f.stock(v, 3, 150), 200);
  const r = await f.order([{ variant: v, qty: 1 }], { dep: 100 });
  assert.equal(why(await f.run('orders.forfeit_deposit', { reservation: r, amount: 30, method: 'cash', treasury: f.safe, reason: 'لم ترد الزبونة' }), 409, 'STATE_CONFLICT'), 'FORFEIT_TOO_EARLY');
  await f.age(r, 1000);
  must(await f.run('orders.forfeit_deposit', { reservation: r, amount: 30, method: 'cash', treasury: f.safe, reason: 'لم ترد الزبونة' }), 200);
  const es = await f.entriesOf('order_deposit', r);
  assert.equal(es.length, 2, 'قبض ثم تسوية واحدة');
  const settle = es[1];
  assert.equal(await f.balanced(settle.id), 0);
  assert.deepEqual([await f.roleSum(settle.id, 'customer_deposits'), await f.roleSum(settle.id, 'deposit_forfeit')], [100, -30]);
  assert.equal(num((await f.res(r)).deposit_balance), 0);
  const kinds = (await f.all('SELECT kind, amount FROM app.order_deposits WHERE company_id = $1 AND reservation_id = $2 ORDER BY created_at, kind', [r])).map((x) => `${x.kind}:${num(x.amount)}`);
  assert.deepEqual(kinds.sort(), ['forfeited:30', 'received:100', 'refunded:70']);
  no500(f.app);
});

test('O5 الإغلاق بعربون مفتوح مرفوض (DEPOSIT_OPEN، والإفراج كذلك)، والإغلاق برد العربون يغلق', async () => {
  const f = await fresh('طلبات 5');
  const v = await f.product('طقم', 180);
  must(await f.stock(v, 3, 60), 200);
  const r = await f.order([{ variant: v, qty: 1 }], { dep: 50 });
  assert.equal(why(await f.run('orders.close', { reservation: r, reason: 'ألغت الزبونة' }), 409, 'STATE_CONFLICT'), 'DEPOSIT_OPEN');
  assert.equal(why(await f.run('reservations.release', { reservation: r, reason: 'ألغت الزبونة' }), 409, 'STATE_CONFLICT'), 'DEPOSIT_OPEN');
  assert.equal((await f.res(r)).stage, 'reserved');
  must(await f.run('orders.close', { reservation: r, deposit: 'refund', method: 'cash', treasury: f.safe, reason: 'ألغت الزبونة' }), 200);
  const o = await f.res(r);
  assert.deepEqual([o.stage, o.close_reason, num(o.deposit_balance)], ['closed', 'cancelled', 0]);
  assert.equal(await f.net('customer_deposits'), 0);
  assert.equal(why(await f.run('orders.take_deposit', { reservation: r, amount: 10, method: 'cash', treasury: f.safe }), 409, 'STATE_CONFLICT'), 'ORDER_CLOSED');
  no500(f.app);
});

test('O6 (C3) العربون الزائد رصيداً للزبون: قيد واحد deposit_to_credit (م العربون · د الذمم بطرفه)، ويُستعمل في فاتورة لاحقة', async () => {
  const f = await fresh('طلبات 6');
  const v = await f.product('شال', 120);
  must(await f.stock(v, 3, 40), 200);
  const r = await f.order([{ variant: v, qty: 1 }], { dep: 70 });
  const cu = (await f.res(r)).customer_id;
  must(await f.run('orders.close', { reservation: r, deposit: 'credit', reason: 'تحوّل إلى رصيد' }), 200);
  const es = await f.entriesOf('order_deposit', r);
  const last = es[es.length - 1];
  assert.equal(last.event_key, 'deposit_to_credit');
  assert.equal(await f.balanced(last.id), 0);
  assert.deepEqual([await f.roleSum(last.id, 'customer_deposits'), await f.roleSum(last.id, 'receivables')], [70, -70]);
  assert.equal(await f.credit(cu), 70);
  const lines = await f.all("SELECT party_id FROM app.journal_lines WHERE company_id = $1 AND entry_id = $2 AND amount < 0", [last.id]);
  assert.deepEqual(lines.map((x) => x.party_id), [cu]);
  // الرصيد يُستعمل في فاتورة مكتب لاحقة (R6-7)
  const day = (await f.su.query("SELECT (now() AT TIME ZONE 'Africa/Tripoli')::date::text AS d")).rows[0].d;
  const inv = rid(await f.run('sales.save', { branch: f.branch, warehouse: f.wh, customer: cu, date: day, lines: [{ variant: v, qty: 1 }], pay: { store_credit: 70, cash: 50, cash_treasury: f.safe } }));
  must(await f.run('sales.post', { invoice: inv, version: 1 }), 200);
  assert.equal(await f.credit(cu), 0);
  no500(f.app);
});

test('O7 ثابت العربون: Σ أرصدة الطلبات = حساب عربون الزبائن بعد قبض ورد ومصادرة وتطبيق، وبند الإقفال ok', async () => {
  const f = await fresh('طلبات 7');
  const v = await f.product('بلوزة', 90);
  must(await f.stock(v, 10, 30), 200);
  const a = await f.order([{ variant: v, qty: 1 }], { dep: 40 });
  const b = await f.order([{ variant: v, qty: 1 }], { dep: 60, fulfillment: 'pickup', city: null, fee: 0 });
  const c = await f.order([{ variant: v, qty: 1 }], { dep: 25 });
  must(await f.run('orders.refund_deposit', { reservation: a, amount: 15, method: 'cash', treasury: f.safe, reason: 'جزء' }), 200);
  must(await f.run('sales.pickup', { reservation: b, pay: { cash: 30, cash_treasury: f.safe } }), 200);
  await f.age(c, 1000);
  must(await f.run('orders.forfeit_deposit', { reservation: c, amount: 25, reason: 'انتهت المهلة' }), 200);
  const t = must(await f.get('/deposit-totals'), 200).body;
  assert.deepEqual([num(t.orders), num(t.account), t.matches], [25, 25, true]);
  assert.equal(must(await f.get('/open-deposits'), 200).body.items.length, 1);
  const checks = (await f.su.query('SELECT * FROM app_private.order_close_checks($1)', [f.company])).rows[0];
  assert.ok(Object.values(checks).filter((x) => typeof x === 'boolean').every(Boolean), JSON.stringify(checks));
  no500(f.app);
});

test('O8 الهاتف بثلاث صيغ ⇒ زبون واحد، ومطابقات الهاتف تعرضه مرة', async () => {
  const f = await fresh('طلبات 8');
  const v = await f.product('قميص', 60);
  must(await f.stock(v, 5, 20), 200);
  const make = (phone) => f.run('orders.create', { branch: f.branch, warehouse: f.wh, phone, name: 'سالمة', source: 'whatsapp', lines: [{ variant: v, qty: 1 }] });
  const c1 = must(await make('0912345678'), 200).body.result.customer;
  const c2 = must(await make('+218912345678'), 200).body.result.customer;
  const c3 = must(await make('00218 91 234 5678'), 200).body.result.customer;
  assert.deepEqual([c2, c3], [c1, c1]);
  assert.equal(await count(f, "SELECT count(*) AS n FROM app.parties WHERE company_id = $1 AND name = 'سالمة'"), 1);
  const m = must(await f.get(`/order-customers?phone=${encodeURIComponent('0912345678')}`), 200).body.items;
  assert.deepEqual(m.map((x) => x.id), [c1]);
  no500(f.app);
});

test('O9 دمج تكرار نظيف: الطلب المفتوح ينتقل، والمدموج مُعلَّم ولا يُختار للطلبات', async () => {
  const f = await fresh('طلبات 9');
  const v = await f.product('جاكيت', 300);
  must(await f.stock(v, 5, 100), 200);
  const keep = rid(await f.run('parties.create', { kind: 'person', name: 'منى', roles: ['customer'], phone: '0925550001' }));
  const dup = rid(await f.run('parties.create', { kind: 'person', name: 'منى علي', roles: ['customer'], phone: '0925550002' }));
  const r = rid(await f.run('orders.create', { branch: f.branch, warehouse: f.wh, customer: dup, source: 'phone', lines: [{ variant: v, qty: 1 }] }));
  must(await f.run('customers.merge', { from: dup, into: keep }), 200);
  assert.equal((await f.res(r)).customer_id, keep);
  const p = await f.one('SELECT merged_into, merged_at FROM app.parties WHERE company_id = $1 AND id = $2', [dup]);
  assert.equal(p.merged_into, keep);
  assert.ok(p.merged_at);
  // المدموج لا يُطلب عليه مجدداً، ولا يُدمج في نفسه
  must(await f.run('orders.create', { branch: f.branch, warehouse: f.wh, customer: dup, source: 'phone', lines: [{ variant: v, qty: 1 }] }), 404);
  must(await f.run('customers.merge', { from: keep, into: keep }), 422);
  no500(f.app);
});

test('O10 دمج طرف عليه مستند مرحّل أو عربون ⇒ MERGE_POSTED بلا أثر', async () => {
  const f = await fresh('طلبات 10');
  const v = await f.product('بنطلون', 150);
  must(await f.stock(v, 5, 50), 200);
  const keep = rid(await f.run('parties.create', { kind: 'person', name: 'هدى', roles: ['customer'], phone: '0925550011' }));
  const r = await f.order([{ variant: v, qty: 1 }], { dep: 20 });
  const withDeposit = (await f.res(r)).customer_id;
  assert.equal(why(await f.run('customers.merge', { from: withDeposit, into: keep }), 409, 'STATE_CONFLICT'), 'MERGE_POSTED');
  const day = (await f.su.query("SELECT (now() AT TIME ZONE 'Africa/Tripoli')::date::text AS d")).rows[0].d;
  const sold = rid(await f.run('parties.create', { kind: 'person', name: 'هدى ب', roles: ['customer'], phone: '0925550012' }));
  const inv = rid(await f.run('sales.save', { branch: f.branch, warehouse: f.wh, customer: sold, date: day, lines: [{ variant: v, qty: 1 }], pay: { cash: 150, cash_treasury: f.safe } }));
  must(await f.run('sales.post', { invoice: inv, version: 1 }), 200);
  assert.equal(why(await f.run('customers.merge', { from: sold, into: keep }), 409, 'STATE_CONFLICT'), 'MERGE_POSTED');
  assert.equal(await count(f, 'SELECT count(*) AS n FROM app.parties WHERE company_id = $1 AND merged_into IS NOT NULL'), 0);
  no500(f.app);
});

test('O11 تعديل الطلب قبل التجهيز بالنسخة: العنوان والرسم ومن يدفعه، والعنوان إلزامي للتوصيل', async () => {
  const f = await fresh('طلبات 11');
  const v = await f.product('فستان سهرة', 500);
  must(await f.stock(v, 2, 200), 200);
  const k = await f.courier();
  must(await f.run('orders.create', { branch: f.branch, warehouse: f.wh, phone: nextPhone(), name: 'ريم', source: 'facebook', lines: [{ variant: v, qty: 1 }], fulfillment: 'courier' }), 422);
  const r = await f.order([{ variant: v, qty: 1 }], { courier: k });
  const o = await f.res(r);
  must(await f.run('orders.update', { reservation: r, fee: 15, fee_payer: 'split', store_share: 5, landmark: 'قرب الصيدلية' }, { expected: o.version }), 200);
  const n = await f.res(r);
  assert.deepEqual([num(n.delivery_fee), n.fee_payer, num(n.store_fee_share), n.landmark], [15, 'split', 5, 'قرب الصيدلية']);
  must(await f.run('orders.update', { reservation: r, note: 'نسخة قديمة' }, { expected: o.version }), 409);
  must(await f.run('orders.update', { reservation: r, store_share: 20 }, { expected: n.version }), 422);
  no500(f.app);
});

test('O12 المعرّف نفسه 100 مرة ⇒ عربون واحد وقيد واحد', async () => {
  const f = await fresh('طلبات 12');
  const v = await f.product('عطر', 80);
  must(await f.stock(v, 2, 30), 200);
  const r = await f.order([{ variant: v, qty: 1 }], { confirm: false });
  const op = v7();
  const body = { operationId: op, version: 1, payload: { reservation: r, amount: 40, method: 'cash', treasury: f.safe } };
  const path = `/companies/${f.company}/commands/orders.take_deposit`;
  const first = must(await f.owner.post(path, body), 200).body.result.id;
  const again = await Promise.all(Array.from({ length: 99 }, () => f.owner.post(path, body)));
  for (const x of again) assert.equal(must(x, 200).body.result.id, first);
  assert.equal(await count(f, 'SELECT count(*) AS n FROM app.order_deposits WHERE company_id = $1'), 1);
  assert.equal((await f.entriesOf('order_deposit', r)).length, 1);
  assert.equal(num((await f.res(r)).deposit_balance), 40);
  no500(f.app);
});

test('O13 عزل شركتين: طلب شركة لا يُقرأ ولا يُمس من الأخرى (404 كغير الموجود)', async () => {
  const f = await fresh('طلبات 13');
  const g = await fresh('طلبات 13 ب');
  const v = await f.product('ساعة', 220);
  must(await f.stock(v, 2, 90), 200);
  const r = await f.order([{ variant: v, qty: 1 }]);
  must(await f.get(`/orders/${r}`), 200);
  must(await g.get(`/orders/${r}`), 404);
  must(await g.run('orders.take_deposit', { reservation: r, amount: 10, method: 'cash', treasury: g.safe }), 404);
  must(await g.run('shipments.create', { reservation: r, courier: await g.courier() }), 404);
  assert.equal(must(await g.get('/orders'), 200).body.items.length, 0);
  no500(f.app);
  no500(g.app);
});

test('O14 نطاق الفرع: مدير فرع آخر لا يرى الطلب ولا يقبض عربونه، وسياسة الطلبات للشركة', async () => {
  const f = await fresh('طلبات 14');
  const v = await f.product('سلسلة', 75);
  must(await f.stock(v, 2, 25), 200);
  const r = await f.order([{ variant: v, qty: 1 }]);
  const b2 = rid(await f.run('org.create_branch', { name: 'فرع بنغازي' }));
  const other = await f.staff('branch_manager', { scope: { branch: b2 } });
  must(await other.read(`/orders/${r}`), 404);
  assert.equal(must(await other.read('/orders'), 200).body.items.length, 0);
  must(await other.run('orders.take_deposit', { reservation: r, amount: 10, method: 'cash', treasury: f.safe }), 404);
  must(await other.run('orders.set_policy', { return_days: 7, attempts: 2 }), 403);
  must(await f.run('orders.set_policy', { return_days: 7, attempts: 2 }), 200);
  assert.deepEqual(must(await f.get('/order-settings'), 200).body, { return_days: 7, attempts: 2, version: 1 });
  no500(f.app);
});
