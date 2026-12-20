// R6-8B اختبارات مسار تشغيل 3PL (الترحيلات 0111–0112):
// إعداد ملف 3PL، ضابط C1-B في branch_quarantine، ضابط B2، منع السيريال والسماح به، منع pack/handover،
// دورة 3PL كاملة (مناقلة تزويد ← طلب ← dispatch_tpl ← تسليم جزئي ← راجع إلى quarantine_3pl ← فحص إلى storage_warehouse)،
// فصل مهام الفقد عبر dispatched_by، التكرار والتزامن، وقراءات 3PL وقائمة الإقفال.
import test from 'node:test';
import assert from 'node:assert/strict';
import { must } from './app.mjs';
import { v7 } from './ops-kit.mjs';
import { fresh, nextPhone, no500, num, rid, why } from './orders-kit.mjs';

async function make3pl(f, name = 'فانكس 3PL', extra = {}) {
  const id = rid(await f.run('courier.set_profile', {
    name, phone: nextPhone(), kind: 'company', principal: 'courier', mode: '3pl',
    fee: 20, refusal_fee: 10, liable: true, branch: f.branch, ...extra,
  }));
  const row = await f.one('SELECT * FROM app.courier_profiles WHERE company_id = $1 AND party_id = $2', [id]);
  return { id, storage: row.storage_warehouse_id, transit: row.transit_warehouse_id, quarantine: row.quarantine_3pl_id, row };
}

test('TPL1 إعداد ملف 3PL ينشئ مخزنَي التخزين والفحص تلقائياً، ويرفض المندوب الخاص والرجوع إلى self', async () => {
  const f = await fresh('ثري بي إل 1');
  // مندوب خاص لا يقبل 3pl
  assert.equal(why(await f.run('courier.set_profile', {
    name: 'علي الخاص', phone: nextPhone(), kind: 'private', principal: 'store', mode: '3pl', branch: f.branch,
  }), 422, 'VALIDATION'), 'THREE_PL_COMPANY_ONLY');

  const tpl = await make3pl(f, 'فانكس 3PL');
  assert.equal(tpl.row.fulfillment_mode, '3pl');
  assert.equal(tpl.row.serials_allowed, false);
  assert.ok(tpl.storage && tpl.transit && tpl.quarantine);
  assert.notEqual(tpl.storage, tpl.transit);
  assert.notEqual(tpl.storage, tpl.quarantine);
  assert.notEqual(tpl.transit, tpl.quarantine);

  const ws = await f.one('SELECT kind, is_sellable FROM app.warehouses WHERE company_id = $1 AND id = $2', [tpl.storage]);
  const wq = await f.one('SELECT kind, is_sellable FROM app.warehouses WHERE company_id = $1 AND id = $2', [tpl.quarantine]);
  assert.deepEqual([ws.kind, ws.is_sellable], ['sales', true]);
  assert.deepEqual([wq.kind, wq.is_sellable], ['quarantine', false]);

  // لا يُسمح بالرجوع من 3pl إلى self بعد إنشاء مخازن 3PL
  assert.equal(why(await f.run('courier.set_profile', {
    party: tpl.id, kind: 'company', principal: 'courier', mode: 'self',
  }), 422, 'VALIDATION'), 'MODE_LOCKED');

  // ترقية شركة توصيل self إلى 3pl تنشئ مخزنَيها بنجاح
  const kSelf = await f.courier('درب السبيل', { kind: 'company', principal: 'courier' });
  must(await f.run('courier.set_profile', { party: kSelf, kind: 'company', principal: 'courier', mode: '3pl' }), 200);
  const upgraded = await f.one('SELECT * FROM app.courier_profiles WHERE company_id = $1 AND party_id = $2', [kSelf]);
  assert.equal(upgraded.fulfillment_mode, '3pl');
  assert.ok(upgraded.storage_warehouse_id && upgraded.quarantine_3pl_id);
  no500(f.app);
});

test('TPL2 (C1-B) وجود شركتَي 3PL بمخزنَي فحص لا يعطّل branch_quarantine لمرتجع المندوب العادي أو مرتجع البيع', async () => {
  const f = await fresh('ثري بي إل 2');
  const t1 = await make3pl(f, 'فانكس 3PL');
  const t2 = await make3pl(f, 'درب 3PL');
  const kSelf = await f.courier('مندوب المحل');
  const v = await f.product('قميص', 150);
  must(await f.stock(v, 5, 80), 200);

  // مرتجع مندوب عادي (self) يدخل مخزن فحص الفرع العام، لا مخزن فحص أي شركة 3PL
  const r = await f.order([{ variant: v, qty: 1 }], { courier: kSelf });
  const sh = await f.ship(r, kSelf, [await f.barcode(v)]);
  must(await f.run('shipments.mark_returning', { shipment: sh.shipment, reason: 'رفض' }), 200);
  must(await f.run('shipments.receive_return', { shipment: sh.shipment, scans: [await f.barcode(v)] }), 200);
  const sRow = await f.shipment(sh.shipment);
  assert.ok(sRow.quarantine_id);
  assert.notEqual(sRow.quarantine_id, t1.quarantine);
  assert.notEqual(sRow.quarantine_id, t2.quarantine);
  assert.equal(await f.hand(sRow.quarantine_id, v), 1);
  assert.equal(await f.hand(t1.quarantine, v), 0);
  assert.equal(await f.hand(t2.quarantine, v), 0);
  no500(f.app);
});

test('TPL3 (B2) طلب 3PL يختار storage_warehouse_id افتراضياً، واختلاف المخزن يُرفض عند إنشاء شحنة 3PL', async () => {
  const f = await fresh('ثري بي إل 3');
  const tpl = await make3pl(f);
  const v = await f.product('حقيبة', 250);
  must(await f.stock(v, 5, 100), 200);
  must(await f.stock(v, 5, 100, {}, tpl.storage), 200);

  // بدون تمرير warehouse: يختار storage_warehouse_id تلقائياً
  const rAuto = rid(await f.run('orders.create', {
    branch: f.branch, phone: nextPhone(), name: 'سارة', source: 'whatsapp',
    lines: [{ variant: v, qty: 1 }], fulfillment: 'courier', courier: tpl.id,
    city: 1, area: 'حي الأندلس', street: 'شارع النصر', fee: 20, fee_payer: 'customer',
  }));
  assert.equal((await f.res(rAuto)).warehouse_id, tpl.storage);

  // طلب على مخزن المحل الرئيسي ثم محاولة إنشاء شحنة لشركة 3PL ⇒ THREE_PL_WAREHOUSE_MISMATCH
  const rWrong = await f.order([{ variant: v, qty: 1 }], { warehouse: f.wh, courier: tpl.id });
  assert.equal(why(await f.run('shipments.create', { reservation: rWrong, courier: tpl.id }), 409, 'STATE_CONFLICT'), 'THREE_PL_WAREHOUSE_MISMATCH');
  no500(f.app);
});

test('TPL4 منع الأصناف المسلسلة في 3PL افتراضياً (SERIAL_NOT_ALLOWED_3PL)', async () => {
  const f = await fresh('ثري بي إل 4');
  const tpl = await make3pl(f);
  const vSer = await f.product('هاتف', 1200, { track_serial: true });
  must(await f.stock(vSer, 1, 900, { serials: [{ sn: 'SN-3PL-001' }] }, tpl.storage), 200);
  const r = await f.order([{ variant: vSer, qty: 1 }], { warehouse: tpl.storage, courier: tpl.id });
  assert.equal(why(await f.run('shipments.create', { reservation: r, courier: tpl.id }), 409, 'STATE_CONFLICT'), 'SERIAL_NOT_ALLOWED_3PL');
  no500(f.app);
});

test('TPL5 السماح بالسيريال في 3PL بعد تفعيل serials_allowed وصرفه برقم القطعة وتسليمه', async () => {
  const f = await fresh('ثري بي إل 5');
  const tpl = await make3pl(f, 'فانكس سيريال', { serials_allowed: true });
  const vSer = await f.product('ساعة ذكية', 600, { track_serial: true });
  must(await f.stock(vSer, 1, 400, { serials: [{ sn: 'SN-3PL-777' }] }, tpl.storage), 200);
  const su = await f.one("SELECT id FROM app.serial_units WHERE company_id = $1 AND variant_id = $2", [vSer]);

  const r = await f.order([{ variant: vSer, qty: 1 }], { warehouse: tpl.storage, courier: tpl.id });
  const s = rid(await f.run('shipments.create', { reservation: r, courier: tpl.id }));
  // بدون تمرير أرقام القطع ⇒ SERIAL_REQUIRED
  assert.equal(why(await f.run('shipments.dispatch_tpl', { shipment: s }), 409, 'STATE_CONFLICT'), 'SERIAL_REQUIRED');
  // بتمرير القطعة ⇒ ينجح ويُسلَّم وتصير القطعة مباعة
  must(await f.run('shipments.dispatch_tpl', { shipment: s, waybill: 'WB-SER-1', lines: [{ line: 1, serials: [su.id] }] }), 200);
  must(await f.run('shipments.deliver', { shipment: s }), 200);
  const disp = (await f.one('SELECT disposition FROM app.serial_units WHERE company_id = $1 AND id = $2', [su.id])).disposition;
  assert.equal(disp, 'sold');
  no500(f.app);
});

test('TPL6 منع pack وhandover لشحنات 3PL (USE_3PL_DISPATCH) ومنع dispatch_tpl لشحنات self (NOT_3PL_SHIPMENT)', async () => {
  const f = await fresh('ثري بي إل 6');
  const tpl = await make3pl(f);
  const kSelf = await f.courier('مندوب عادي');
  const v = await f.product('عطر', 200);
  must(await f.stock(v, 3, 100), 200);
  must(await f.stock(v, 3, 100, {}, tpl.storage), 200);

  const r3 = await f.order([{ variant: v, qty: 1 }], { warehouse: tpl.storage, courier: tpl.id });
  const s3 = rid(await f.run('shipments.create', { reservation: r3, courier: tpl.id }));
  assert.equal(why(await f.run('shipments.pack', { shipment: s3, scans: [await f.barcode(v)] }), 409, 'STATE_CONFLICT'), 'USE_3PL_DISPATCH');
  assert.equal(why(await f.run('shipments.handover', { courier: tpl.id, shipments: [s3] }), 409, 'STATE_CONFLICT'), 'USE_3PL_DISPATCH');

  const rSelf = await f.order([{ variant: v, qty: 1 }], { warehouse: f.wh, courier: kSelf });
  const sSelf = rid(await f.run('shipments.create', { reservation: rSelf, courier: kSelf }));
  assert.equal(why(await f.run('shipments.dispatch_tpl', { shipment: sSelf }), 409, 'STATE_CONFLICT'), 'NOT_3PL_SHIPMENT');
  no500(f.app);
});

test('TPL7 (B1) دورة 3PL كاملة: مناقلة تزويد ← طلب بعربون ← dispatch_tpl بالبوليصة ← تسليم بقيد واحد ومطابقة العهدة', async () => {
  const f = await fresh('ثري بي إل 7');
  const tpl = await make3pl(f, 'فانكس 3PL');
  const v = await f.product('فستان سهرة', 320);
  must(await f.stock(v, 5, 180, {}, f.wh), 200);

  // 1. تزويد مخزن 3PL بمناقلة عادية من المحل الرئيسي (R6-2)
  const tr = rid(await f.run('transfers.create', { from: f.wh, to: tpl.storage, lines: [{ variant: v, qty: 3 }] }));
  must(await f.run('transfers.approve', { transfer: tr, reason: 'تزويد مخزن 3PL' }), 200);
  must(await f.run('transfers.dispatch', { transfer: tr }), 200);
  must(await f.run('transfers.receive', { transfer: tr, lines: [{ line: 1, qty: 3 }] }), 200);
  assert.equal(await f.hand(f.wh, v), 2);
  assert.equal(await f.hand(tpl.storage, v), 3);

  // 2. طلب بعربون 100 من مخزن 3PL
  const r = await f.order([{ variant: v, qty: 1 }], { warehouse: tpl.storage, courier: tpl.id, dep: 100 });
  const s = rid(await f.run('shipments.create', { reservation: r, courier: tpl.id }));
  const sCreated = await f.shipment(s);
  assert.equal(sCreated.fulfillment_mode, '3pl');
  assert.equal(sCreated.operator_party_id, tpl.id);

  // 3. صرف 3PL برقم بوليصة ومرجع خارجي ورابط ملصق
  must(await f.run('shipments.dispatch_tpl', {
    shipment: s, waybill: 'VNX-2026-991', external_ref: 'EXT-991', carrier_data: { labelUrl: 'https://vanex.example/lbl/991' },
  }), 200);
  const sOut = await f.shipment(s);
  assert.equal(sOut.status, 'out');
  assert.equal(sOut.manifest_id, null);
  assert.ok(sOut.handover_document_id && sOut.dispatched_by);
  assert.equal(sOut.waybill_no, 'VNX-2026-991');
  assert.equal(await f.hand(tpl.storage, v), 2);
  assert.equal(await f.hand(tpl.transit, v), 1);

  // 4. التسليم: فاتورة واحدة وقيد واحد (E7): م عهدة فانكس 220 · م عربون 100 · د إيراد 320 + تكلفة 180
  must(await f.run('shipments.deliver', { shipment: s }), 200);
  const sDone = await f.shipment(s);
  assert.equal(sDone.status, 'closed');
  assert.equal(sDone.result, 'delivered');
  assert.equal(await f.hand(tpl.transit, v), 0);
  const entries = await f.entriesOf('sales_invoice', sDone.invoice_id);
  assert.equal(entries.length, 1);
  assert.equal(await f.balanced(entries[0].id), 0);
  assert.equal(await f.partyNet('courier_clearing', tpl.id), 220);
  await f.sumsMatch();
  no500(f.app);
});

test('TPL8 تسليم جزئي وراجع 3PL يدخل quarantine_3pl_id (لا مخزن فحص المحل) ثم فحصه «سليم» يعيده إلى storage_warehouse_id', async () => {
  const f = await fresh('ثري بي إل 8');
  const tpl = await make3pl(f, 'فانكس 3PL');
  const v1 = await f.product('فستان 38', 320);
  const v2 = await f.product('فستان 40', 300);
  must(await f.stock(v1, 2, 180, {}, tpl.storage), 200);
  must(await f.stock(v2, 2, 170, {}, tpl.storage), 200);

  const r = await f.order([{ variant: v1, qty: 1 }, { variant: v2, qty: 1 }], { warehouse: tpl.storage, courier: tpl.id, dep: 100 });
  const s = rid(await f.run('shipments.create', { reservation: r, courier: tpl.id }));
  must(await f.run('shipments.dispatch_tpl', { shipment: s, waybill: 'VNX-PART-1' }), 200);

  // تسليم فستان 38 فقط
  must(await f.run('shipments.deliver', { shipment: s, lines: [{ line: 1, qty: 1 }] }), 200);
  assert.equal(await f.hand(tpl.transit, v1), 0);
  assert.equal(await f.hand(tpl.transit, v2), 1);

  // استلام راجع فستان 40 بالكمية (بلا مسح) ⇒ يدخل quarantine_3pl_id
  must(await f.run('shipments.receive_return', { shipment: s, lines: [{ line: 2, qty: 1 }] }), 200);
  const sRet = await f.shipment(s);
  assert.equal(sRet.quarantine_id, tpl.quarantine);
  assert.equal(await f.hand(tpl.transit, v2), 0);
  assert.equal(await f.hand(tpl.quarantine, v2), 1);

  // فحص الراجع «سليم» بلا تحديد مخزن ⇒ يعود تلقائياً إلى storage_warehouse_id لدى 3PL
  must(await f.run('shipments.inspect', { shipment: s, line: 2, qty: 1, decision: 'sound' }), 200);
  assert.equal(await f.hand(tpl.quarantine, v2), 0);
  assert.equal(await f.hand(tpl.storage, v2), 2);
  await f.sumsMatch();
  no500(f.app);
});

test('TPL9 فحص راجع 3PL: مخفّض ينقل التخفيض لـstorage_warehouse، وهالك يهلك من quarantine_3pl بقيد متوازن', async () => {
  const f = await fresh('ثري بي إل 9');
  const tpl = await make3pl(f, 'فانكس 3PL');
  const v = await f.product('معطف', 400);
  must(await f.stock(v, 4, 200, {}, tpl.storage), 200);

  const r = await f.order([{ variant: v, qty: 2 }], { warehouse: tpl.storage, courier: tpl.id });
  const s = rid(await f.run('shipments.create', { reservation: r, courier: tpl.id }));
  must(await f.run('shipments.dispatch_tpl', { shipment: s }), 200);
  must(await f.run('shipments.mark_returning', { shipment: s, reason: 'رفض الاستلام' }), 200);
  must(await f.run('shipments.receive_return', { shipment: s, lines: [{ line: 1, qty: 2 }] }), 200);

  // قطعة مخفّضة بـ50، وقطعة هالكة
  must(await f.run('shipments.inspect', { shipment: s, line: 1, qty: 1, decision: 'discounted', amount: 50, reason: 'خدش بالتغليف' }), 200);
  must(await f.run('shipments.inspect', { shipment: s, line: 1, qty: 1, decision: 'scrap', reason: 'تلف كامل بالبلل' }), 200);
  assert.equal(await f.hand(tpl.quarantine, v), 0);
  assert.equal(await f.hand(tpl.storage, v), 3);
  no500(f.app);
});

test('TPL10 فصل مهام الفقد في 3PL محفوظ عبر dispatched_by رغم غياب manifest_id', async () => {
  const f = await fresh('ثري بي إل 10');
  const tpl = await make3pl(f, 'فانكس 3PL', { liable: true });
  const v = await f.product('جاكيت', 350);
  must(await f.stock(v, 2, 160, {}, tpl.storage), 200);

  await f.su.query("UPDATE app.companies SET sod_mode = 'enforced' WHERE id = $1", [f.company]);
  const m1 = await f.staff('branch_manager');
  const m2 = await f.staff('branch_manager');
  const r = await f.order([{ variant: v, qty: 1 }], { warehouse: tpl.storage, courier: tpl.id });
  const s = rid(await m1.run('shipments.create', { reservation: r, courier: tpl.id }));
  must(await m1.run('shipments.dispatch_tpl', { shipment: s }), 200);

  // نفس الموظف m1 يحاول الإبلاغ عن فقد شحنته ⇒ 409 SOD_CONFLICT
  const same = await m1.run('shipments.report_loss', { shipment: s, reason: 'مفقودة' });
  assert.equal(same.status, 409);
  assert.equal(same.body.error, 'SOD_CONFLICT');

  // موظف ثانٍ m2 يبلّغ عن الفقد ⇒ ينجح وتُسجَّل المطالبة بطرف 3PL
  must(await m2.run('shipments.report_loss', { shipment: s, reason: 'أقرت فانكس بفقدها' }), 200);
  assert.equal(await f.partyNet('courier_claims', tpl.id), 160);
  await f.sumsMatch();
  no500(f.app);
});

test('TPL11 المعرّف نفسه لا يكرّر الصرف، وصرفان متزامنان لشحنة 3PL ⇒ واحد فقط ينجح', async () => {
  const f = await fresh('ثري بي إل 11');
  const tpl = await make3pl(f);
  const v = await f.product('حذاء', 220);
  must(await f.stock(v, 3, 110, {}, tpl.storage), 200);

  const r1 = await f.order([{ variant: v, qty: 1 }], { warehouse: tpl.storage, courier: tpl.id });
  const s1 = rid(await f.run('shipments.create', { reservation: r1, courier: tpl.id }));
  const op = v7();
  const a1 = must(await f.run('shipments.dispatch_tpl', { shipment: s1 }, { op }), 200);
  const a2 = must(await f.run('shipments.dispatch_tpl', { shipment: s1 }, { op }), 200);
  assert.deepEqual(a2.body.result, a1.body.result);
  assert.equal(await f.hand(tpl.transit, v), 1);

  const r2 = await f.order([{ variant: v, qty: 1 }], { warehouse: tpl.storage, courier: tpl.id });
  const s2 = rid(await f.run('shipments.create', { reservation: r2, courier: tpl.id }));
  const [c1, c2] = await Promise.all([
    f.run('shipments.dispatch_tpl', { shipment: s2 }),
    f.run('shipments.dispatch_tpl', { shipment: s2 }),
  ]);
  const statuses = [c1.status, c2.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);
  assert.equal((c1.status === 409 ? c1 : c2).body.details?.reason, 'SHIPMENT_OUT');
  no500(f.app);
});

test('TPL12 قراءات 3PL (list_couriers وread_courier وread_order) وقائمة الإقفال كلها ok', async () => {
  const f = await fresh('ثري بي إل 12');
  const tpl = await make3pl(f, 'فانكس 3PL');
  const v = await f.product('فستان 3PL', 300);
  must(await f.stock(v, 4, 150, {}, tpl.storage), 200);

  const r = await f.order([{ variant: v, qty: 2 }], { warehouse: tpl.storage, courier: tpl.id, dep: 50 });
  const s = rid(await f.run('shipments.create', { reservation: r, courier: tpl.id }));
  must(await f.run('shipments.dispatch_tpl', { shipment: s, waybill: 'VNX-READ-1' }), 200);
  must(await f.run('shipments.deliver', { shipment: s, lines: [{ line: 1, qty: 1 }] }), 200);
  must(await f.run('shipments.receive_return', { shipment: s, lines: [{ line: 1, qty: 1 }] }), 200);

  const couriers = must(await f.get('/couriers'), 200).body.items;
  const row = couriers.find((x) => x.id === tpl.id);
  assert.equal(row.mode, '3pl');
  assert.equal(row.storage_warehouse_id, tpl.storage);
  assert.equal(row.quarantine_3pl_id, tpl.quarantine);
  assert.equal(num(row.storage_qty), 2);
  assert.equal(num(row.storage_value), 300);

  const card = must(await f.get(`/couriers/${tpl.id}`), 200).body.courier;
  assert.equal(card.mode, '3pl');
  assert.equal(card.storageGoods.length, 1);
  assert.equal(num(card.storageGoods[0].qty), 2);
  assert.equal(card.quarantineGoods.length, 1);
  assert.equal(num(card.quarantineGoods[0].qty), 1);

  const ord = must(await f.get(`/orders/${r}`), 200).body.sales_order;
  assert.equal(ord.courierMode, '3pl');
  assert.equal(ord.shipments[0].mode, '3pl');
  assert.equal(ord.shipments[0].operator, tpl.id);
  assert.equal(ord.shipments[0].waybill, 'VNX-READ-1');

  const period = (await f.one(`SELECT id FROM app.periods WHERE company_id = $1 AND start_date <= (now() AT TIME ZONE 'Africa/Tripoli')::date
    AND end_date >= (now() AT TIME ZONE 'Africa/Tripoli')::date`)).id;
  const items = (await f.su.query('SELECT check_item, check_status FROM app_private.close_checklist($1, $2)', [f.company, period])).rows;
  const mine = Object.fromEntries(items.filter((x) => ['order_deposits', 'courier_custody', 'courier_transit'].includes(x.check_item)).map((x) => [x.check_item, x.check_status]));
  assert.deepEqual(mine, { order_deposits: 'ok', courier_custody: 'ok', courier_transit: 'ok' });
  no500(f.app);
});
