// R6-8 الشحنات والكشف والتسليم والراجع والفقد (D9–D22) وضوابط المالك الثلاثة C1–C3. كل اختبار من شركة جديدة فارغة عبر HTTP.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { must } from './app.mjs';
import { v7 } from './ops-kit.mjs';
import { fresh, no500, num, rid, why } from './orders-kit.mjs';

/** ترحيل حدث مباشرة بسياق الشركة (للضوابط على سطر العهدة والمطالبات)، ثم تراجع. */
async function rawPost(f, event, amounts, context) {
  const { su } = f;
  try {
    await su.query('BEGIN');
    await su.query('SELECT * FROM app.begin_context($1, $2)', [f.owner.session, f.company]);
    await su.query("SELECT app_private.ledger_post($1, $2, 'shipment', $3, (now() AT TIME ZONE 'Africa/Tripoli')::date, $4, $5::jsonb, '{}'::jsonb, $6::jsonb)",
      [v7(), event, v7(), f.branch, JSON.stringify(amounts), JSON.stringify(context)]);
  } finally {
    await su.query('ROLLBACK').catch(() => {});
  }
}

test('SH1 (C1) مناقلة بين فرعين وفي الفرع مندوبان بمخزني طريق: المناقلة على طريق الفرع لا على طريق مندوب', async () => {
  const f = await fresh('شحن 1');
  const v = await f.product('قماش', 50);
  must(await f.stock(v, 10, 20), 200);
  const k1 = await f.courier('مندوب أ');
  const k2 = await f.courier('مندوب ب');
  const couriers = [await f.transitOf(k1), await f.transitOf(k2)];
  assert.notEqual(couriers[0], couriers[1]);
  const b2 = rid(await f.run('org.create_branch', { name: 'مصراتة' }));
  const w2 = rid(await f.run('org.create_warehouse', { branch: b2, name: 'مخزن مصراتة', kind: 'sales' }));
  const tr = rid(await f.run('transfers.create', { from: f.wh, to: w2, lines: [{ variant: v, qty: 3 }] }));
  must(await f.run('transfers.approve', { transfer: tr, reason: 'اعتماد المناقلة' }), 200);
  must(await f.run('transfers.dispatch', { transfer: tr }), 200);
  const t = await f.one('SELECT transit_warehouse_id AS w FROM app.stock_transfers WHERE company_id = $1 AND id = $2', [tr]);
  assert.ok(!couriers.includes(t.w), 'طريق المناقلة ليس مخزن مندوب');
  assert.equal(await f.hand(t.w, v), 3);
  for (const w of couriers) assert.equal(await f.hand(w, v), 0);
  // وطلب يخرج مع المندوب الثاني إلى مخزنه هو وحده
  const r = await f.order([{ variant: v, qty: 2 }], { courier: k2 });
  await f.ship(r, k2, [await f.barcode(v), await f.barcode(v)]);
  assert.deepEqual([await f.hand(couriers[0], v), await f.hand(couriers[1], v), await f.hand(t.w, v)], [0, 2, 3]);
  no500(f.app);
});

test('SH2 (C2) الفقد بمندوب ملزم: مطالبة بطرفه في party_balances؛ وسطر مطالبة أو عهدة بلا طرف أو لطرف بلا دور courier مرفوض', async () => {
  const f = await fresh('شحن 2');
  const v = await f.product('هاتف', 900);
  must(await f.stock(v, 3, 600), 200);
  const k = await f.courier('مندوب ملزم', { liable: true });
  const r = await f.order([{ variant: v, qty: 1 }], { courier: k });
  const { shipment } = await f.ship(r, k, [await f.barcode(v)]);
  must(await f.run('shipments.report_loss', { shipment, reason: 'ضاعت في الطريق' }), 200);
  const claims = await f.roleAcc('courier_claims');
  const pb = await f.one('SELECT balance FROM app.party_balances WHERE company_id = $1 AND account_id = $2 AND party_id = $3', [claims, k]);
  assert.equal(num(pb.balance), 600);
  assert.equal(await f.partyNet('courier_claims', k), 600);
  assert.equal((await f.one('SELECT control_kind FROM app.accounts WHERE company_id = $1 AND id = $2', [claims])).control_kind, 'custody');
  await f.sumsMatch();
  const transit = await f.transitOf(k);
  const customer = (await f.res(r)).customer_id;
  await assert.rejects(rawPost(f, 'courier_loss_claim', { amount: 10 }, { warehouses: { inventory_transit: transit } }));
  await assert.rejects(rawPost(f, 'courier_loss_claim', { amount: 10 }, { warehouses: { inventory_transit: transit }, parties: { courier_claims: customer } }));
  await assert.rejects(rawPost(f, 'courier_fee', { amount: 10 }, {}));
  await assert.rejects(rawPost(f, 'courier_fee', { amount: 10 }, { parties: { courier_clearing: customer } }));
  await rawPost(f, 'courier_fee', { amount: 10 }, { parties: { courier_clearing: k } }); // ضابط: طرف بدور courier يُقبل
  no500(f.app);
});

test('SH3 (C3) التسليم قيد واحد مصدره الفاتورة: لا قيد لحركة courier_delivery، والتكلفة مرة واحدة', async () => {
  const f = await fresh('شحن 3');
  const v = await f.product('حقيبة', 300);
  must(await f.stock(v, 3, 120), 200);
  const k = await f.courier();
  const r = await f.order([{ variant: v, qty: 1 }], { courier: k, dep: 50 });
  const { shipment } = await f.ship(r, k, [await f.barcode(v)]);
  const inv = rid(await f.run('shipments.deliver', { shipment }));
  const i = await f.invoice(inv);
  assert.deepEqual([i.channel, num(i.total), num(i.deposit), num(i.cod), num(i.delivery_fee), i.shipment_id, i.courier_id], ['delivery', 320, 50, 270, 20, shipment, k]);
  const es = await f.entriesOf('sales_invoice', inv);
  assert.equal(es.length, 1);
  assert.equal(await f.balanced(es[0].id), 0);
  const doc = await f.one("SELECT id FROM app.stock_documents WHERE company_id = $1 AND type = 'courier_delivery'");
  assert.equal(Number((await f.one("SELECT count(*) AS n FROM app.journal_entries WHERE company_id = $1 AND source_type = 'stock_document' AND source_id = $2", [doc.id])).n), 0);
  assert.equal(await f.net('cogs'), 120);
  assert.equal(await f.roleSum(es[0].id, 'customer_deposits'), 50);
  assert.equal(await f.roleSum(es[0].id, 'courier_clearing'), 270);
  assert.equal(await f.roleSum(es[0].id, 'delivery_revenue'), -20);
  assert.equal(await f.partyNet('courier_clearing', k), 270);
  assert.equal(await f.net('customer_deposits'), 0);
  assert.equal(await f.hand(await f.transitOf(k), v), 0);
  no500(f.app);
});

test('SH4 التجهيز بالمسح: صنف خارج الطلب ورمز مجهول وزيادة مرفوضة برمزها، والفكّ يعيد الصفر', async () => {
  const f = await fresh('شحن 4');
  const a = await f.product('فستان', 200);
  const b = await f.product('حزام', 30);
  must(await f.stock(a, 3, 80), 200);
  must(await f.stock(b, 3, 10), 200);
  const k = await f.courier();
  const r = await f.order([{ variant: a, qty: 1 }], { courier: k });
  const s = rid(await f.run('shipments.create', { reservation: r, courier: k }));
  assert.equal(why(await f.run('shipments.pack', { shipment: s, scans: [await f.barcode(b)] }), 409, 'STATE_CONFLICT'), 'SCAN_NOT_IN_ORDER');
  assert.equal(why(await f.run('shipments.pack', { shipment: s, scans: ['9999999999999'] }), 409, 'STATE_CONFLICT'), 'SCAN_UNKNOWN');
  assert.equal(why(await f.run('shipments.pack', { shipment: s, scans: [await f.barcode(a), await f.barcode(a)] }), 409, 'STATE_CONFLICT'), 'SCAN_EXCEEDS');
  assert.equal((await f.shipment(s)).status, 'created');
  must(await f.run('shipments.pack', { shipment: s, scans: [await f.barcode(a)] }), 200);
  assert.equal((await f.shipment(s)).status, 'packed');
  must(await f.run('shipments.unpack', { shipment: s }), 200);
  const l = await f.one('SELECT packed FROM app.shipment_lines WHERE company_id = $1 AND shipment_id = $2', [s]);
  assert.deepEqual([(await f.shipment(s)).status, num(l.packed)], ['created', 0]);
  no500(f.app);
});

test('SH5 الكشف: رقم CM، والبضاعة إلى مخزن المندوب بتكلفتها بقيد متوازن، والقراءة بمجموع التحصيل', async () => {
  const f = await fresh('شحن 5');
  const v = await f.product('عطر', 150);
  must(await f.stock(v, 4, 60), 200);
  const k = await f.courier();
  const r1 = await f.order([{ variant: v, qty: 1 }], { courier: k });
  const r2 = await f.order([{ variant: v, qty: 2 }], { courier: k, dep: 100 });
  const s1 = rid(await f.run('shipments.create', { reservation: r1, courier: k }));
  const s2 = rid(await f.run('shipments.create', { reservation: r2, courier: k }));
  must(await f.run('shipments.pack', { shipment: s1, scans: [await f.barcode(v)] }), 200);
  must(await f.run('shipments.pack', { shipment: s2, scans: [await f.barcode(v), await f.barcode(v)] }), 200);
  const m = rid(await f.run('shipments.handover', { courier: k, shipments: [s1, s2] }));
  const row = await f.one('SELECT * FROM app.courier_manifests WHERE company_id = $1 AND id = $2', [m]);
  assert.deepEqual([row.shipments, num(row.cost_total), num(row.cod_total)], [2, 180, 170 + 320 - 100]);
  assert.equal(await f.hand(await f.transitOf(k), v), 3);
  assert.equal(await f.hand(f.wh, v), 1);
  const e = await f.one("SELECT e.id FROM app.journal_entries e WHERE e.company_id = $1 AND e.source_type = 'stock_document' AND e.source_id = $2", [row.stock_document_id]);
  assert.equal(await f.balanced(e.id), 0);
  assert.equal(await f.net('inventory_transit'), 180);
  const read = must(await f.get(`/manifests/${m}`), 200).body;
  assert.deepEqual([read.manifest.shipments, read.manifest.lines.length, num(read.manifest.codTotal)], [2, 2, 390]);
  assert.match(read.manifest.number, /CM/);
  no500(f.app);
});

test('SH6 كشف يفشل في منتصفه (شحنة غير مجهزة) ⇒ لا كشف ولا حركة ولا تغيير على الشحنة الأولى', async () => {
  const f = await fresh('شحن 6');
  const v = await f.product('حذاء', 250);
  must(await f.stock(v, 3, 100), 200);
  const k = await f.courier();
  const r1 = await f.order([{ variant: v, qty: 1 }], { courier: k });
  const r2 = await f.order([{ variant: v, qty: 1 }], { courier: k });
  const s1 = rid(await f.run('shipments.create', { reservation: r1, courier: k }));
  const s2 = rid(await f.run('shipments.create', { reservation: r2, courier: k }));
  must(await f.run('shipments.pack', { shipment: s1, scans: [await f.barcode(v)] }), 200);
  assert.equal(why(await f.run('shipments.handover', { courier: k, shipments: [s1, s2] }), 409, 'STATE_CONFLICT'), 'SHIPMENT_NOT_PACKED');
  assert.equal(Number((await f.one('SELECT count(*) AS n FROM app.courier_manifests WHERE company_id = $1')).n), 0);
  assert.deepEqual([(await f.shipment(s1)).status, await f.hand(f.wh, v), await f.hand(await f.transitOf(k), v)], ['packed', 3, 0]);
  no500(f.app);
});

test('SH7 تسليم كامل بطلب بسطرين: فاتورة واحدة بقيد واحد، والطلب مغلق «سُلّم»، ومحاولة مسجلة', async () => {
  const f = await fresh('شحن 7');
  const a = await f.product('فستان', 300);
  const b = await f.product('حقيبة', 100);
  must(await f.stock(a, 3, 120), 200);
  must(await f.stock(b, 3, 40), 200);
  const k = await f.courier();
  const r = await f.order([{ variant: a, qty: 1 }, { variant: b, qty: 2 }], { courier: k });
  const { shipment } = await f.ship(r, k, [await f.barcode(a), await f.barcode(b), await f.barcode(b)]);
  must(await f.run('shipments.record_attempt', { shipment, result: 'postponed', note: 'غداً' }), 200);
  const inv = rid(await f.run('shipments.deliver', { shipment }));
  assert.equal(Number((await f.one('SELECT count(*) AS n FROM app.sales_invoices WHERE company_id = $1')).n), 1);
  assert.deepEqual([num((await f.invoice(inv)).total), num((await f.invoice(inv)).cod)], [520, 520]);
  assert.equal((await f.entriesOf('sales_invoice', inv)).length, 1);
  const s = await f.shipment(shipment);
  assert.deepEqual([s.status, s.result, s.attempts], ['closed', 'delivered', 2]);
  assert.deepEqual([(await f.res(r)).stage, (await f.res(r)).close_reason], ['closed', 'delivered']);
  await f.sumsMatch();
  no500(f.app);
});

test('SH8 تسليم جزئي: الإيراد للمسلَّم وحده، والباقي راجع بمهلة السياسة إلى الفحص', async () => {
  const f = await fresh('شحن 8');
  const a = await f.product('فستان', 300);
  const b = await f.product('حقيبة', 100);
  must(await f.stock(a, 3, 120), 200);
  must(await f.stock(b, 3, 40), 200);
  const k = await f.courier();
  const r = await f.order([{ variant: a, qty: 1 }, { variant: b, qty: 2 }], { courier: k, dep: 50 });
  const { shipment } = await f.ship(r, k, [await f.barcode(a), await f.barcode(b), await f.barcode(b)]);
  const inv = rid(await f.run('shipments.deliver', { shipment, lines: [{ line: 1, qty: 1 }] }));
  const i = await f.invoice(inv);
  assert.deepEqual([num(i.subtotal), num(i.total), num(i.deposit), num(i.cod)], [300, 320, 50, 270]);
  assert.equal(await f.net('sales_revenue'), -300);
  const s = await f.shipment(shipment);
  assert.equal(s.status, 'returning');
  assert.ok(s.return_due_at);
  assert.equal((await f.res(r)).stage, 'returning');
  must(await f.run('shipments.receive_return', { shipment, scans: [await f.barcode(b), await f.barcode(b)] }), 200);
  assert.deepEqual([await f.kindHand('quarantine', b), await f.hand(f.wh, b), await f.hand(await f.transitOf(k), b)], [2, 1, 0]);
  assert.deepEqual([(await f.shipment(shipment)).result, (await f.res(r)).stage], ['partial', 'closed']);
  await f.sumsMatch();
  no500(f.app);
});

test('SH9 خصم الطلب على ثلاث شحنات بالنسبة التراكمية، وآخر جزء يأخذ الباقي (10 على 3 × 100 ⇒ 3.333 و3.334 و3.333)', async () => {
  const f = await fresh('شحن 9');
  const v = await f.product('قميص', 100);
  must(await f.stock(v, 5, 40), 200);
  const k = await f.courier();
  const r = await f.order([{ variant: v, qty: 3 }], { courier: k, discount: 10, fee: 0 });
  const ships = [];
  for (let i = 0; i < 3; i += 1) {
    const s = rid(await f.run('shipments.create', { reservation: r, courier: k, lines: [{ line: 1, qty: 1 }] }));
    must(await f.run('shipments.pack', { shipment: s, scans: [await f.barcode(v)] }), 200);
    ships.push(s);
  }
  must(await f.run('shipments.handover', { courier: k, shipments: ships }), 200);
  const invs = [];
  for (const s of ships) invs.push(await f.invoice(rid(await f.run('shipments.deliver', { shipment: s }))));
  assert.deepEqual(invs.map((i) => num(i.discount)), [3.333, 3.334, 3.333]);
  assert.equal(Math.round(invs.reduce((t, i) => t + num(i.discount), 0) * 1000), 10000);
  assert.deepEqual(invs.map((i) => num(i.total)), [96.667, 96.666, 96.667]);
  assert.equal((await f.res(r)).close_reason, 'delivered');
  no500(f.app);
});

test('SH10 الرسم: المحل أصيل ⇒ إيراد التوصيل في الفاتورة؛ شركة توصيل أصيلة ⇒ لا إيراد ولا رسم في التحصيل', async () => {
  const f = await fresh('شحن 10');
  const v = await f.product('ساعة', 200);
  must(await f.stock(v, 3, 90), 200);
  const own = await f.courier('مندوب المحل');
  const co = await f.courier('شركة التوصيل', { kind: 'company', principal: 'courier', liable: false });
  const r1 = await f.order([{ variant: v, qty: 1 }], { courier: own, fee: 20 });
  const r2 = await f.order([{ variant: v, qty: 1 }], { courier: co, fee: 25 });
  const a = await f.ship(r1, own, [await f.barcode(v)]);
  const b = await f.ship(r2, co, [await f.barcode(v)]);
  const i1 = await f.invoice(rid(await f.run('shipments.deliver', { shipment: a.shipment })));
  const i2 = await f.invoice(rid(await f.run('shipments.deliver', { shipment: b.shipment })));
  assert.deepEqual([num(i1.delivery_fee), num(i1.cod)], [20, 220]);
  assert.deepEqual([num(i2.delivery_fee), num(i2.cod)], [0, 200]);
  assert.equal(await f.net('delivery_revenue'), -20);
  assert.equal(await f.net('delivery_expense'), 0);
  await f.sumsMatch();
  no500(f.app);
});

test('SH11 توصيل مجاني (الرسم على المحل) ⇒ مصروف التوصيل 5203002 بقيد courier_fee يخفض عهدة المندوب؛ والدعم الجزئي بقدره', async () => {
  const f = await fresh('شحن 11');
  const v = await f.product('عباءة', 400);
  must(await f.stock(v, 3, 150), 200);
  const k = await f.courier('شركة توصيل', { kind: 'company', principal: 'courier', liable: false });
  const r1 = await f.order([{ variant: v, qty: 1 }], { courier: k, fee: 25, fee_payer: 'store' });
  const r2 = await f.order([{ variant: v, qty: 1 }], { courier: k, fee: 25, fee_payer: 'split', store_share: 10 });
  const a = await f.ship(r1, k, [await f.barcode(v)]);
  const b = await f.ship(r2, k, [await f.barcode(v)]);
  must(await f.run('shipments.deliver', { shipment: a.shipment }), 200);
  must(await f.run('shipments.deliver', { shipment: b.shipment }), 200);
  const exp = await f.roleAcc('delivery_expense');
  assert.equal((await f.one('SELECT code FROM app.accounts WHERE company_id = $1 AND id = $2', [exp])).code, '5203002');
  assert.equal(await f.net('delivery_expense'), 35);
  assert.equal(await f.partyNet('courier_clearing', k), 800 - 35);
  const fee = await f.one('SELECT fee_entry_id FROM app.shipments WHERE company_id = $1 AND id = $2', [a.shipment]);
  assert.equal((await f.one('SELECT event_key FROM app.journal_entries WHERE company_id = $1 AND id = $2', [fee.fee_entry_id])).event_key, 'courier_fee');
  await f.sumsMatch();
  no500(f.app);
});

test('SH12 + SH13 الراجع إلى مخزن الفحص لا إلى المتاح، ثم الفحص (سليم ⇒ للمتاح بتكلفته، هالك بسبب)', async () => {
  const f = await fresh('شحن 12');
  const v = await f.product('بلوزة', 120);
  must(await f.stock(v, 4, 50), 200);
  const k = await f.courier();
  const r = await f.order([{ variant: v, qty: 2 }], { courier: k });
  const { shipment } = await f.ship(r, k, [await f.barcode(v), await f.barcode(v)]);
  must(await f.run('shipments.mark_returning', { shipment, reason: 'العنوان خطأ', refusal_fee: false }), 200);
  must(await f.run('shipments.receive_return', { shipment }), 200);
  assert.deepEqual([await f.kindHand('quarantine', v), await f.hand(f.wh, v)], [2, 2]);
  assert.equal(await f.net('delivery_expense'), 0);
  must(await f.run('shipments.inspect', { shipment, line: 1, qty: 1, decision: 'sound' }), 200);
  assert.deepEqual([await f.kindHand('quarantine', v), await f.hand(f.wh, v)], [1, 3]);
  must(await f.run('shipments.inspect', { shipment, line: 1, qty: 1, decision: 'scrap' }), 422);
  must(await f.run('shipments.inspect', { shipment, line: 1, qty: 1, decision: 'scrap', reason: 'ممزقة' }), 200);
  assert.equal(why(await f.run('shipments.inspect', { shipment, line: 1, qty: 1, decision: 'sound' }), 409, 'STATE_CONFLICT'), 'INSPECT_QTY_EXCEEDED');
  assert.equal(await f.net('inventory_transit'), 0);
  no500(f.app);
});

test('SH14 الاستبدال عند الباب: رصيد الزبون يُستعمل بقدر الفاتورة فقط، فلا تحصيل سالب، والزائد يبقى رصيداً', async () => {
  const f = await fresh('شحن 14');
  const v = await f.product('حذاء', 150);
  must(await f.stock(v, 4, 60), 200);
  const k = await f.courier();
  const old = await f.order([{ variant: v, qty: 1 }], { dep: 200, fulfillment: 'pickup', city: null, fee: 0 });
  const cu = (await f.res(old)).customer_id;
  must(await f.run('orders.close', { reservation: old, deposit: 'credit', reason: 'رصيد للاستبدال' }), 200);
  assert.equal(await f.credit(cu), 200);
  const r = rid(await f.run('orders.create', { branch: f.branch, warehouse: f.wh, customer: cu, source: 'phone', lines: [{ variant: v, qty: 1 }], fulfillment: 'courier', city: 1,
    area: 'حي', street: 'شارع', fee: 20, courier: k }));
  must(await f.run('reservations.confirm', { reservation: r }), 200);
  const { shipment } = await f.ship(r, k, [await f.barcode(v)]);
  const res = must(await f.run('shipments.deliver', { shipment, store_credit: 500 }), 200).body.result;
  assert.deepEqual([res.store_credit, res.cod], [170, 0]);
  const i = await f.invoice(res.id);
  assert.deepEqual([num(i.store_credit), num(i.cod)], [170, 0]);
  assert.equal(await f.credit(cu), 30);
  no500(f.app);
});

test('SH15 الفقد: ملزم ⇒ مطالبة بالتكلفة؛ غير ملزم ⇒ خسائر المندوبين؛ والإقرار الكتابي يجعله مطالبة', async () => {
  const f = await fresh('شحن 15');
  const v = await f.product('جاكيت', 500);
  must(await f.stock(v, 5, 180), 200);
  const yes = await f.courier('ملزم', { liable: true });
  const no = await f.courier('غير ملزم', { liable: false });
  const lose = async (k, extra = {}) => {
    const r = await f.order([{ variant: v, qty: 1 }], { courier: k });
    const { shipment } = await f.ship(r, k, [await f.barcode(v)]);
    must(await f.run('shipments.report_loss', { shipment, reason: 'ضاعت', ...extra }), 200);
    return { r, shipment };
  };
  const a = await lose(yes);
  assert.deepEqual([await f.net('courier_claims'), await f.net('courier_loss')], [180, 0]);
  await lose(no);
  assert.deepEqual([await f.net('courier_claims'), await f.net('courier_loss')], [180, 180]);
  await lose(no, { acknowledged: true });
  assert.deepEqual([await f.net('courier_claims'), await f.net('courier_loss')], [360, 180]);
  assert.equal(await f.partyNet('courier_claims', no), 180);
  assert.equal(await f.net('inventory_transit'), 0);
  assert.deepEqual([(await f.shipment(a.shipment)).result, (await f.res(a.r)).stage], ['lost', 'closed']);
  await f.sumsMatch();
  no500(f.app);
});

test('SH16 تسليمان متزامنان للشحنة نفسها ⇒ فاتورة واحدة، والآخر يُرفض برمز الحالة', async () => {
  const f = await fresh('شحن 16');
  const v = await f.product('خاتم', 250);
  must(await f.stock(v, 1, 100), 200);
  const k = await f.courier();
  const r = await f.order([{ variant: v, qty: 1 }], { courier: k });
  const { shipment } = await f.ship(r, k, [await f.barcode(v)]);
  const tries = await Promise.all([1, 2].map(() => f.run('shipments.deliver', { shipment })));
  assert.equal(tries.filter((x) => x.status === 200).length, 1);
  const lost = tries.find((x) => x.status !== 200);
  assert.ok(['SHIPMENT_NOT_OUT', 'SHIPMENT_CLOSED'].includes(why(lost, 409, 'STATE_CONFLICT')));
  assert.equal(Number((await f.one('SELECT count(*) AS n FROM app.sales_invoices WHERE company_id = $1')).n), 1);
  no500(f.app);
});

test('SH17 Σ أرصدة المناديب = حساب العهدة بعد كل خطوة (تسليم، رسم رفض، رسم على المحل، فقد) لمندوبين', async () => {
  const f = await fresh('شحن 17');
  const v = await f.product('حقيبة', 200);
  must(await f.stock(v, 10, 70), 200);
  const k1 = await f.courier('مندوب أ', { refusal_fee: 15 });
  const k2 = await f.courier('شركة', { kind: 'company', principal: 'courier', liable: false });
  const step = async (fn) => { must(await fn(), 200); await f.sumsMatch(); };
  const r1 = await f.order([{ variant: v, qty: 1 }], { courier: k1, dep: 30 });
  const a = await f.ship(r1, k1, [await f.barcode(v)]);
  await step(() => f.run('shipments.deliver', { shipment: a.shipment }));
  const r2 = await f.order([{ variant: v, qty: 1 }], { courier: k1 });
  const b = await f.ship(r2, k1, [await f.barcode(v)]);
  await step(() => f.run('shipments.mark_returning', { shipment: b.shipment, reason: 'رفض' }));
  const r3 = await f.order([{ variant: v, qty: 1 }], { courier: k2, fee: 25, fee_payer: 'store' });
  const c = await f.ship(r3, k2, [await f.barcode(v)]);
  await step(() => f.run('shipments.deliver', { shipment: c.shipment }));
  const r4 = await f.order([{ variant: v, qty: 1 }], { courier: k2 });
  const d = await f.ship(r4, k2, [await f.barcode(v)]);
  await step(() => f.run('shipments.report_loss', { shipment: d.shipment, reason: 'ضاعت', acknowledged: true }));
  assert.deepEqual([await f.partyNet('courier_clearing', k1), await f.partyNet('courier_clearing', k2)], [220 - 30 - 15, 200 - 25]);
  const list = must(await f.get('/couriers'), 200).body.items;
  assert.equal(list.length, 2);
  const card = must(await f.get(`/couriers/${k2}`), 200).body.courier;
  assert.equal(num(card.claims), 70);
  no500(f.app);
});

test('SH18 قائمة الإقفال: بنود العربون والعهدة ومخزن الطريق ok بعد دورة كاملة', async () => {
  const f = await fresh('شحن 18');
  const v = await f.product('فستان', 300);
  must(await f.stock(v, 5, 120), 200);
  const k = await f.courier();
  const r1 = await f.order([{ variant: v, qty: 1 }], { courier: k, dep: 40 });
  const a = await f.ship(r1, k, [await f.barcode(v)]);
  must(await f.run('shipments.deliver', { shipment: a.shipment }), 200);
  const r2 = await f.order([{ variant: v, qty: 1 }], { courier: k });
  await f.ship(r2, k, [await f.barcode(v)]); // مع المندوب حتى الإقفال
  await f.order([{ variant: v, qty: 1 }], { dep: 25 }); // عربون مفتوح
  const period = (await f.one(`SELECT id FROM app.periods WHERE company_id = $1 AND start_date <= (now() AT TIME ZONE 'Africa/Tripoli')::date
    AND end_date >= (now() AT TIME ZONE 'Africa/Tripoli')::date`)).id;
  const items = (await f.su.query('SELECT check_item, check_status FROM app_private.close_checklist($1, $2)', [f.company, period])).rows;
  const mine = Object.fromEntries(items.filter((x) => ['order_deposits', 'courier_custody', 'courier_transit'].includes(x.check_item)).map((x) => [x.check_item, x.check_status]));
  assert.deepEqual(mine, { order_deposits: 'ok', courier_custody: 'ok', courier_transit: 'ok' });
  no500(f.app);
});

test('SH19 الصلاحيات: أمين المخزن يجهّز ويستلم الراجع ولا يسلّم؛ الكاشير يقبض العربون من الوردية ولا يشحن', async () => {
  const f = await fresh('شحن 19');
  const v = await f.product('حذاء', 200);
  must(await f.stock(v, 4, 80), 200);
  const k = await f.courier();
  const keeper = await f.staff('warehouse_keeper', { scope: { warehouse: f.wh } });
  const r = await f.order([{ variant: v, qty: 1 }], { courier: k });
  const s = rid(await f.run('shipments.create', { reservation: r, courier: k }));
  must(await keeper.run('shipments.pack', { shipment: s, scans: [await f.barcode(v)] }), 200);
  must(await keeper.run('shipments.handover', { courier: k, shipments: [s] }), 403);
  must(await f.run('shipments.handover', { courier: k, shipments: [s] }), 200);
  must(await keeper.run('shipments.deliver', { shipment: s }), 403);
  const t = await f.till();
  const r2 = await f.order([{ variant: v, qty: 1 }], { confirm: false, fulfillment: 'pickup', city: null, fee: 0 });
  must(await t.dev.op('pos.take_deposit', { shift: t.shift, reservation: r2, amount: 50, method: 'cash' }), 200);
  const d = await f.one("SELECT register_id, shift_id, treasury_id FROM app.order_deposits WHERE company_id = $1 AND reservation_id = $2 AND kind = 'received'", [r2]);
  assert.deepEqual([d.register_id, d.shift_id, d.treasury_id], [t.reg, t.shift, t.drawer]);
  must(await t.cashier.run('shipments.create', { reservation: r2, courier: k }), 403);
  no500(f.app);
});

test('SH20 السيريال: التجهيز برقم القطعة، والتسليم يعلّمها مباعة، والرقم من مخزن آخر مرفوض', async () => {
  const f = await fresh('شحن 20');
  const v = await f.product('هاتف', 1200, { track_serial: true });
  must(await f.stock(v, 2, 800, { serials: [{ sn: 'SN-A1' }, { sn: 'SN-A2' }] }), 200);
  const k = await f.courier();
  const r = await f.order([{ variant: v, qty: 1 }], { courier: k });
  const s = rid(await f.run('shipments.create', { reservation: r, courier: k }));
  assert.equal(why(await f.run('shipments.pack', { shipment: s, scans: [await f.barcode(v)] }), 409, 'STATE_CONFLICT'), 'SERIAL_REQUIRED');
  must(await f.run('shipments.pack', { shipment: s, scans: ['SN-A2'] }), 200);
  must(await f.run('shipments.handover', { courier: k, shipments: [s] }), 200);
  must(await f.run('shipments.deliver', { shipment: s }), 200);
  const u = await f.one("SELECT su.disposition FROM app.serial_units su JOIN app.serial_identifiers si ON si.company_id = su.company_id AND si.unit_id = su.id WHERE su.company_id = $1 AND si.value = app_private.norm_serial('SN-A2')");
  assert.equal(u.disposition, 'sold');
  no500(f.app);
});

test('SH21 الأداء: p95 لتسليم شحنة بسطرين ≤ 120ms، وكشف بخمسين شحنة ≤ 4s', async () => {
  const f = await fresh('شحن 21');
  const a = await f.product('أ', 50);
  const b = await f.product('ب', 30);
  must(await f.stock(a, 200, 20), 200);
  must(await f.stock(b, 200, 10), 200);
  const k = await f.courier();
  const ships = [];
  for (let i = 0; i < 50; i += 1) {
    const r = await f.order([{ variant: a, qty: 1 }, { variant: b, qty: 1 }], { courier: k });
    const s = rid(await f.run('shipments.create', { reservation: r, courier: k }));
    must(await f.run('shipments.pack', { shipment: s, scans: [await f.barcode(a), await f.barcode(b)] }), 200);
    ships.push(s);
  }
  const t0 = performance.now();
  must(await f.run('shipments.handover', { courier: k, shipments: ships }), 200);
  const manifestMs = performance.now() - t0;
  const times = [];
  for (const s of ships.slice(0, 40)) {
    const t1 = performance.now();
    must(await f.run('shipments.deliver', { shipment: s }), 200);
    times.push(performance.now() - t1);
  }
  times.sort((x, y) => x - y);
  const p95 = times[Math.ceil(times.length * 0.95) - 1];
  console.log(`shipments.handover 50: ${manifestMs.toFixed(0)}ms; shipments.deliver p50 ${times[Math.floor(times.length / 2)].toFixed(1)}ms p95 ${p95.toFixed(1)}ms`);
  assert.ok(manifestMs <= 4000, `manifest ${manifestMs.toFixed(0)}ms`);
  assert.ok(p95 <= 120, `p95 ${p95.toFixed(1)}ms`);
  await f.sumsMatch();
  no500(f.app);
});
