// R6-9 اختبارات التوريد وتسوية شركات التوصيل وكشف الحساب والاستثناءات (الترحيلات 0113–0116)
import test from 'node:test';
import assert from 'node:assert/strict';
import { must } from './app.mjs';
import { fresh, no500, num, rid, why } from './orders-kit.mjs';

const readRem = async (f, id) => must(await f.get(`/remittances/${id}`), 200).body.remittance;
const readExc = async (f, id) => (await f.su.query('SELECT status, entry_id FROM app.remittance_exceptions WHERE company_id = $1 AND id = $2', [f.company, id])).rows[0];
const lastEntry = async (f, ev) => (await f.su.query('SELECT id FROM app.journal_entries WHERE company_id = $1 AND event_key = $2 ORDER BY posted_at DESC, id DESC LIMIT 1', [f.company, ev])).rows[0].id;



async function treasurySum(f, entry) {
  return num((await f.one('SELECT coalesce(sum(amount), 0) AS s FROM app.journal_lines WHERE company_id = $1 AND entry_id = $2 AND treasury_id = $3', [entry, f.safe])).s);
}

/** تجهيز شحنة مسلَّمة بعهدة COD محددة */
async function deliverOrder(f, courierId, variant, price, { waybill } = {}) {
  const r = await f.order([{ variant, qty: 1 }], { courier: courierId, fee: 0 });
  const sh = await f.ship(r, courierId, [await f.barcode(variant)]);
  if (waybill) {
    await f.su.query('UPDATE app.shipments SET waybill_no = $3 WHERE company_id = $1 AND id = $2', [f.company, sh.shipment, waybill]);
  }
  must(await f.run('shipments.deliver', { shipment: sh.shipment }), 200);
  return { order: r, shipment: sh.shipment, expected: price };
}

test('REM1 توريد مطابق كامل يصفر العهدة ويدخل الصافي الخزينة ويحقق توازن القيد ومطابقة العهدة', async () => {
  const f = await fresh('توريد 1');
  const k = await f.courier('توصيل السريع', { kind: 'company', principal: 'courier', liable: true });
  const v = await f.product('سماعة', 150);
  must(await f.stock(v, 5, 80), 200);

  const d1 = await deliverOrder(f, k, v, 150, { waybill: 'WB-101' });
  const d2 = await deliverOrder(f, k, v, 150, { waybill: 'WB-102' });
  assert.equal(await f.partyNet('courier_clearing', k), 300);

  const recId = rid(await f.run('courier.record_remittance', {
    courier: k, treasury: f.safe, source: 'manual', external_ref: 'STMT-01',
    lines: [
      { shipment: d1.shipment, reported_amount: 150 },
      { waybill: 'WB-102', reported_amount: 150 },
    ],
  }));
  const rec = await readRem(f, recId);
  assert.equal(rec.lines.filter((l) => l.matchStatus === 'matched').length, 2);
  assert.equal(rec.lines.filter((l) => l.matchStatus !== 'matched').length, 0);
  assert.equal(num(rec.gross), 300);
  assert.equal(num(rec.net), 300);

  must(await f.run('courier.settle_remittance', { remittance: recId, version: 1 }), 200);
  const settled = await readRem(f, recId);
  assert.equal(settled.exceptions.length, 0);
  assert.equal(await f.balanced(settled.entry), 0);
  assert.equal(await treasurySum(f, settled.entry), 300);
  assert.equal(await f.roleSum(settled.entry, 'courier_clearing'), -300);
  assert.equal(await f.partyNet('courier_clearing', k), 0);
  assert.equal((await f.sumsMatch()).matches, true);
  no500(f.app);
});

test('REM2 العمولة والرسوم تُرحَّل منفصلة في مصروف التوصيل ولا تُطرح صامتاً من العهدة', async () => {
  const f = await fresh('توريد 2');
  const k = await f.courier('شركة البرق', { kind: 'company', principal: 'courier' });
  const v = await f.product('قميص', 200);
  must(await f.stock(v, 5, 100), 200);

  const d = await deliverOrder(f, k, v, 200, { waybill: 'WB-201' });
  const recId = rid(await f.run('courier.record_remittance', {
    courier: k, treasury: f.safe, commission: 15, fees: 5,
    lines: [{ shipment: d.shipment, reported_amount: 200 }],
  }));
  const rec = await readRem(f, recId);
  assert.equal(num(rec.gross), 200);
  assert.equal(num(rec.net), 180);

  must(await f.run('courier.settle_remittance', { remittance: recId }), 200);
  const settled = await readRem(f, recId);
  assert.equal(await f.balanced(settled.entry), 0);
  assert.equal(await treasurySum(f, settled.entry), 180);
  assert.equal(await f.roleSum(settled.entry, 'delivery_expense'), 20);
  assert.equal(await f.roleSum(settled.entry, 'courier_clearing'), -200);
  assert.equal(await f.partyNet('courier_clearing', k), 0);

  // رفض صافي سالب عند تجاوز العمولة والرسوم لإجمالي التحصيل
  assert.equal(why(await f.run('courier.record_remittance', {
    courier: k, treasury: f.safe, commission: 250,
    lines: [{ waybill: 'WB-NEG', reported_amount: 100 }],
  }), 422, 'VALIDATION'), 'REMITTANCE_NEGATIVE_NET');
  no500(f.app);
});

test('REM3 منع تسوية نفس الشحنة مرتين في كشفين (already_settled وSHIPMENT_ALREADY_SETTLED)', async () => {
  const f = await fresh('توريد 3');
  const k = await f.courier('شركة النجم', { kind: 'company', principal: 'courier' });
  const v = await f.product('حذاء', 120);
  must(await f.stock(v, 5, 60), 200);

  const d = await deliverOrder(f, k, v, 120, { waybill: 'WB-301' });
  // مسودتان لنفس الشحنة قبل التسوية
  const r1 = rid(await f.run('courier.record_remittance', { courier: k, treasury: f.safe, lines: [{ shipment: d.shipment, reported_amount: 120 }] }));
  const r2 = rid(await f.run('courier.record_remittance', { courier: k, treasury: f.safe, lines: [{ shipment: d.shipment, reported_amount: 120 }] }));
  must(await f.run('courier.settle_remittance', { remittance: r1 }), 200);
  // تسوية الثانية تفشل بـ SHIPMENT_ALREADY_SETTLED
  assert.equal(why(await f.run('courier.settle_remittance', { remittance: r2 }), 409, 'STATE_CONFLICT'), 'SHIPMENT_ALREADY_SETTLED');

  // كشف جديد بعد التسوية يصنّف السطر already_settled ولا يحتسبه في gross
  const r3Id = rid(await f.run('courier.record_remittance', {
    courier: k, treasury: f.safe, lines: [{ waybill: 'WB-301', reported_amount: 120 }],
  }));
  const det = await readRem(f, r3Id);
  assert.equal(num(det.gross), 0);
  assert.equal(det.lines.filter((l) => l.matchStatus !== 'matched').length, 1);
  assert.equal(det.lines[0].matchStatus, 'already_settled');
  no500(f.app);
});

test('REM4 استيراد كشف يحتوي مطابق وعجز وزيادة وبوليصة مجهولة ومكرر يفتح استثناء لكل حالة', async () => {
  const f = await fresh('توريد 4');
  const k = await f.courier('شركة المدار', { kind: 'company', principal: 'courier' });
  const v = await f.product('ساعة', 100);
  must(await f.stock(v, 10, 50), 200);

  const dMatch = await deliverOrder(f, k, v, 100, { waybill: 'WB-M' });
  const dShort = await deliverOrder(f, k, v, 100, { waybill: 'WB-S' });
  const dOver = await deliverOrder(f, k, v, 100, { waybill: 'WB-O' });

  const recId = rid(await f.run('courier.record_remittance', {
    courier: k, treasury: f.safe, source: 'import',
    lines: [
      { waybill: 'WB-M', reported_amount: 100 },
      { waybill: 'WB-S', reported_amount: 85 },
      { waybill: 'WB-O', reported_amount: 115 },
      { waybill: 'WB-UNKNOWN', reported_amount: 50 },
      { waybill: 'WB-M', reported_amount: 100 },
    ],
  }));
  const rec = await readRem(f, recId);
  assert.equal(rec.lines.filter((l) => l.matchStatus === 'matched').length, 1);
  assert.equal(rec.lines.filter((l) => l.matchStatus !== 'matched').length, 4);
  // 100 + 85 + 115 + 50 = 350 (المكرر لا يُحتسب)
  assert.equal(num(rec.gross), 350);

  must(await f.run('courier.settle_remittance', { remittance: recId }), 200);
  const settled = await readRem(f, recId);
  assert.equal(settled.exceptions.length, 4);

  const excs = must(await f.get(`/remittance-exceptions?courier=${k}&status=open`), 200).body.items;
  const byKind = Object.fromEntries(excs.map((e) => [e.kind, num(e.amount)]));
  assert.deepEqual(byKind, { short: 15, over: 15, unknown_waybill: 50, duplicate: 100 });
  assert.equal((await f.sumsMatch()).matches, true);
  no500(f.app);
});

test('REM5 العجز لا يُغلق صامتاً عبر resolve_exception ويبقى مفتوحاً', async () => {
  const f = await fresh('توريد 5');
  const k = await f.courier('شركة الوادي', { kind: 'company', principal: 'courier' });
  const v = await f.product('عطر', 100);
  must(await f.stock(v, 5, 40), 200);

  const d = await deliverOrder(f, k, v, 100, { waybill: 'WB-501' });
  const r = rid(await f.run('courier.record_remittance', { courier: k, treasury: f.safe, lines: [{ shipment: d.shipment, reported_amount: 90 }] }));
  must(await f.run('courier.settle_remittance', { remittance: r }), 200);
  const exc = must(await f.get(`/remittance-exceptions?courier=${k}&kind=short`), 200).body.items[0];
  assert.equal(num(exc.amount), 10);

  assert.equal(why(await f.run('courier.resolve_exception', {
    exception: exc.id, action: 'close', reason: 'محاولة إغلاق مباشر',
  }), 422, 'VALIDATION'), 'SHORT_MUST_USE_WRITEOFF');
  no500(f.app);
});

test('REM6 شطب العجز بأمر مستقل يرحّل خسائر المندوبين ويفرض فصل المهام (SoD)', async () => {
  const f = await fresh('توريد 6');
  await f.su.query("UPDATE app.companies SET sod_mode = 'enforced' WHERE id = $1", [f.company]);
  const acc2 = await f.staff('accountant');
  const k = await f.courier('شركة الجبل', { kind: 'company', principal: 'courier' });
  const v = await f.product('نظارة', 100);
  must(await f.stock(v, 5, 40), 200);

  const d = await deliverOrder(f, k, v, 100, { waybill: 'WB-601' });
  // المالك يسجل التوريد ويسوّيه
  const r = rid(await f.run('courier.record_remittance', { courier: k, treasury: f.safe, lines: [{ shipment: d.shipment, reported_amount: 80 }] }));
  must(await f.run('courier.settle_remittance', { remittance: r }), 200);
  const exc = must(await f.get(`/remittance-exceptions?courier=${k}&kind=short`), 200).body.items[0];
  assert.equal(await f.partyNet('courier_clearing', k), 20);

  // المالك نفسه يُرفض بسبب فصل المهام
  must(await f.run('courier.write_off_short', { exception: exc.id, reason: 'شطب ذاتي مرفوض' }), 409, 'SOD_CONFLICT');

  // المحاسب الآخر يشطب العجز بنجاح بعد تحقق
  must(await acc2.run('courier.write_off_short', { exception: exc.id, reason: 'فقدان فرق نقدي غير قابل للتحصيل' }), 200);
  const wo = await readExc(f, exc.id);
  assert.equal(wo.status, 'written_off');
  assert.equal(await f.balanced(wo.entry_id), 0);
  assert.equal(await f.roleSum(wo.entry_id, 'courier_loss'), 20);
  assert.equal(await f.roleSum(wo.entry_id, 'courier_clearing'), -20);
  assert.equal(await f.partyNet('courier_clearing', k), 0);
  assert.equal((await f.sumsMatch()).matches, true);
  no500(f.app);
});

test('REM7 رد الزيادة (refund) يرحّل من العهدة إلى الخزينة ويغلق الاستثناء', async () => {
  const f = await fresh('توريد 7');
  const k = await f.courier('شركة الساحل', { kind: 'company', principal: 'courier' });
  const v = await f.product('حزام', 100);
  must(await f.stock(v, 5, 40), 200);

  const d = await deliverOrder(f, k, v, 100, { waybill: 'WB-701' });
  const r = rid(await f.run('courier.record_remittance', { courier: k, treasury: f.safe, lines: [{ shipment: d.shipment, reported_amount: 125 }] }));
  must(await f.run('courier.settle_remittance', { remittance: r }), 200);
  assert.equal(await f.partyNet('courier_clearing', k), -25);

  const exc = must(await f.get(`/remittance-exceptions?courier=${k}&kind=over`), 200).body.items[0];
  must(await f.run('courier.resolve_exception', {
    exception: exc.id, action: 'refund', treasury: f.safe, reason: 'رد الزيادة لشركة التوصيل',
  }), 200);
  const res = await readExc(f, exc.id);
  assert.equal(res.status, 'refunded');
  assert.equal(await f.balanced(res.entry_id), 0);
  assert.equal(await f.roleSum(res.entry_id, 'courier_clearing'), 25);
  assert.equal(await treasurySum(f, res.entry_id), -25);
  assert.equal(await f.partyNet('courier_clearing', k), 0);
  no500(f.app);
});

test('REM8 إثبات الزيادة كإيراد آخر (income) يرحّل other_income ويفرض فصل المهام', async () => {
  const f = await fresh('توريد 8');
  await f.su.query("UPDATE app.companies SET sod_mode = 'enforced' WHERE id = $1", [f.company]);
  const acc2 = await f.staff('accountant');
  const k = await f.courier('شركة الصحراء', { kind: 'company', principal: 'courier' });
  const v = await f.product('قبعة', 100);
  must(await f.stock(v, 5, 40), 200);

  const d = await deliverOrder(f, k, v, 100, { waybill: 'WB-801' });
  const r = rid(await f.run('courier.record_remittance', { courier: k, treasury: f.safe, lines: [{ shipment: d.shipment, reported_amount: 110 }] }));
  must(await f.run('courier.settle_remittance', { remittance: r }), 200);
  const exc = must(await f.get(`/remittance-exceptions?courier=${k}&kind=over`), 200).body.items[0];

  // مسجّل التوريد نفسه يُمنع بـ SoD
  must(await f.run('courier.resolve_exception', { exception: exc.id, action: 'income', reason: 'إيراد ذاتي مرفوض' }), 409, 'SOD_CONFLICT');

  must(await acc2.run('courier.resolve_exception', {
    exception: exc.id, action: 'income', reason: 'زيادة غير مطالب بها بعد المراجعة',
  }), 200);
  const res = await readExc(f, exc.id);
  assert.equal(res.status, 'income_recognized');
  assert.equal(await f.balanced(res.entry_id), 0);
  assert.equal(await f.roleSum(res.entry_id, 'courier_clearing'), 10);
  assert.equal(await f.roleSum(res.entry_id, 'other_income'), -10);
  assert.equal(await f.partyNet('courier_clearing', k), 0);
  no500(f.app);
});

test('REM9 ربط بوليصة مجهولة بشحنة غير مسوّاة (match) وإغلاق المكرر (close)', async () => {
  const f = await fresh('توريد 9');
  const k = await f.courier('شركة الأفق', { kind: 'company', principal: 'courier' });
  const v = await f.product('حقيبة', 100);
  must(await f.stock(v, 5, 50), 200);

  const d1 = await deliverOrder(f, k, v, 100, { waybill: 'WB-901' });
  const d2 = await deliverOrder(f, k, v, 100, { waybill: 'WB-902' });

  const r = rid(await f.run('courier.record_remittance', {
    courier: k, treasury: f.safe,
    lines: [
      { waybill: 'WB-901', reported_amount: 100 },
      { waybill: 'WB-901', reported_amount: 100 },
      { waybill: 'WB-TYPO-902', reported_amount: 100 },
    ],
  }));
  must(await f.run('courier.settle_remittance', { remittance: r }), 200);
  const excs = must(await f.get(`/remittance-exceptions?courier=${k}&status=open`), 200).body.items;
  const unk = excs.find((e) => e.kind === 'unknown_waybill');
  const dup = excs.find((e) => e.kind === 'duplicate');

  must(await f.run('courier.resolve_exception', { exception: unk.id, action: 'match', shipment: d2.shipment, reason: 'تصحيح خطأ مطبعي في البوليصة' }), 200);
  must(await f.run('courier.resolve_exception', { exception: dup.id, action: 'close', reason: 'سطر مكرر في ملف الشركة' }), 200);

  // بعد الربط أصبحت d2 مسوّاة ولا تظهر في الشحنات غير المورَّدة
  const unsettled = must(await f.get(`/unsettled-shipments?courier=${k}`), 200).body.items;
  assert.equal(unsettled.length, 0);
  no500(f.app);
});

test('REM10 مقاصة مطالبة الفقد داخل كشف التوريد (claim_offset) ورفض تجاوز الرصيد', async () => {
  const f = await fresh('توريد 10');
  const k = await f.courier('شركة الضمان', { kind: 'company', principal: 'courier', liable: true });
  const v = await f.product('جهاز', 200);
  must(await f.stock(v, 5, 60), 200);

  // شحنة مفقودة تفتح مطالبة 60 على الشركة الملزمة
  const oLost = await f.order([{ variant: v, qty: 1 }], { courier: k, fee: 0 });
  const sLost = await f.ship(oLost, k, [await f.barcode(v)]);
  must(await f.run('shipments.report_loss', { shipment: sLost.shipment, reason: 'تلف أثناء النقل', acknowledged: true }), 200);
  assert.equal(await f.partyNet('courier_claims', k), 60);

  const d = await deliverOrder(f, k, v, 200, { waybill: 'WB-1001' });

  // رفض مقاصة أكبر من رصيد المطالبات
  assert.equal(why(await f.run('courier.record_remittance', {
    courier: k, treasury: f.safe, claim_offset: 70,
    lines: [{ shipment: d.shipment, reported_amount: 200 }],
  }), 422, 'VALIDATION'), 'CLAIM_OFFSET_EXCEEDS_BALANCE');

  // مقاصة 60 كاملة مع عمولة 10 => صافي الخزينة = 200 + 60 - 10 = 250
  const recId = rid(await f.run('courier.record_remittance', {
    courier: k, treasury: f.safe, commission: 10, claim_offset: 60,
    lines: [{ shipment: d.shipment, reported_amount: 200 }],
  }));
  const rec = await readRem(f, recId);
  assert.equal(num(rec.net), 250);

  must(await f.run('courier.settle_remittance', { remittance: recId }), 200);
  const settled = await readRem(f, recId);
  assert.equal(await f.balanced(settled.entry), 0);
  assert.equal(await treasurySum(f, settled.entry), 250);
  assert.equal(await f.roleSum(settled.entry, 'delivery_expense'), 10);
  assert.equal(await f.roleSum(settled.entry, 'courier_clearing'), -200);
  assert.equal(await f.roleSum(settled.entry, 'courier_claims'), -60);
  assert.equal(await f.partyNet('courier_claims', k), 0);
  assert.equal(await f.partyNet('courier_clearing', k), 0);
  no500(f.app);
});

test('REM11 تحصيل تعويض الفقد المباشر (courier.collect_claim) ورفض تجاوز الرصيد', async () => {
  const f = await fresh('توريد 11');
  const k = await f.courier('شركة الثقة', { kind: 'company', principal: 'courier', liable: true });
  const v = await f.product('كاميرا', 300);
  must(await f.stock(v, 5, 120), 200);

  const oLost = await f.order([{ variant: v, qty: 1 }], { courier: k, fee: 0 });
  const sLost = await f.ship(oLost, k, [await f.barcode(v)]);
  must(await f.run('shipments.report_loss', { shipment: sLost.shipment, reason: 'فقد طرد', acknowledged: true }), 200);
  assert.equal(await f.partyNet('courier_claims', k), 120);

  assert.equal(why(await f.run('courier.collect_claim', {
    courier: k, treasury: f.safe, amount: 150,
  }), 422, 'VALIDATION'), 'CLAIM_COLLECT_EXCEEDS_BALANCE');

  must(await f.run('courier.collect_claim', {
    courier: k, treasury: f.safe, amount: 120, note: 'تعويض نقدي كامل',
  }), 200);
  const colEntry = await lastEntry(f, 'courier_claim_collected');
  assert.equal(await f.balanced(colEntry), 0);
  assert.equal(await treasurySum(f, colEntry), 120);
  assert.equal(await f.roleSum(colEntry, 'courier_claims'), -120);
  assert.equal(await f.partyNet('courier_claims', k), 0);
  assert.equal((await f.sumsMatch()).matches, true);
  no500(f.app);
});

test('REM12 إلغاء مسودة التوريد ومنع إلغاء أو تسوية كشف مرحّل (REMITTANCE_SEALED)', async () => {
  const f = await fresh('توريد 12');
  const k = await f.courier('مندوب عمر');
  const v = await f.product('كتاب', 50);
  must(await f.stock(v, 5, 20), 200);

  const d = await deliverOrder(f, k, v, 50);
  const rDraft = rid(await f.run('courier.record_remittance', { courier: k, treasury: f.safe, lines: [{ shipment: d.shipment, reported_amount: 50 }] }));
  must(await f.run('courier.cancel_remittance', { remittance: rDraft, reason: 'خطأ في الإدخال' }), 200);
  assert.equal(why(await f.run('courier.settle_remittance', { remittance: rDraft }), 409, 'STATE_CONFLICT'), 'REMITTANCE_SEALED');

  // الشحنة ما زالت متاحة بعد إلغاء المسودة
  const r2 = rid(await f.run('courier.record_remittance', { courier: k, treasury: f.safe, lines: [{ shipment: d.shipment, reported_amount: 50 }] }));
  must(await f.run('courier.settle_remittance', { remittance: r2 }), 200);
  assert.equal(why(await f.run('courier.cancel_remittance', { remittance: r2, reason: 'محاولة إلغاء مرحّل' }), 409, 'STATE_CONFLICT'), 'REMITTANCE_SEALED');
  no500(f.app);
});

test('REM13 سجل الأحداث: منع التكرار بالـ event_id وتعليق الحدث خارج الترتيب وتحريره عند وصول سابقه', async () => {
  const f = await fresh('توريد 13');
  const k = await f.courier('شركة التتبع', { kind: 'company', principal: 'courier' });
  const v = await f.product('قلم', 30);
  must(await f.stock(v, 5, 10), 200);

  const o = await f.order([{ variant: v, qty: 1 }], { courier: k, fee: 0 });
  const shId = rid(await f.run('shipments.create', { reservation: o, courier: k, waybill: 'EV-WB-1' }));

  // حدث تسليم وصل قبل الخروج للتوصيل => يُعلَّق (held)
  const e1Id = rid(await f.run('courier.record_event', {
    courier: k, event_id: 'E-DELIV-1', waybill: 'EV-WB-1', event_type: 'delivered',
  }));
  const ev1 = must(await f.get(`/courier-events?courier=${k}`), 200).body.items;
  assert.equal(ev1.length, 1);
  assert.equal(ev1[0].status, 'held');

  // تكرار نفس event_id => no-op يعيد نفس المعرف ولا يضيف صفاً ثانياً
  const eDupId = rid(await f.run('courier.record_event', {
    courier: k, event_id: 'E-DELIV-1', waybill: 'EV-WB-1', event_type: 'delivered',
  }));
  assert.equal(eDupId, e1Id);
  assert.equal(must(await f.get(`/courier-events?courier=${k}`), 200).body.items.length, 1);

  // وصول حدث الخروج للتوصيل (dispatched) => يطبّق ويحرّر الحدث المعلّق تلقائياً
  must(await f.run('courier.record_event', {
    courier: k, event_id: 'E-DISP-1', shipment: shId, event_type: 'dispatched',
  }), 200);

  const events = must(await f.get(`/courier-events?courier=${k}`), 200).body.items;
  assert.equal(events.length, 2);
  assert.ok(events.every((ev) => ev.status === 'applied'));
  no500(f.app);
});

test('REM14 كشف الحساب الكامل يعرض كل البنود ويؤكد مطابقة Σ أرصدة المناديب = حساب العهدة', async () => {
  const f = await fresh('توريد 14');
  const k = await f.courier('شركة البيان', { kind: 'company', principal: 'courier', liable: true });
  const v = await f.product('حقيبة سفر', 250);
  must(await f.stock(v, 5, 100), 200);

  const d1 = await deliverOrder(f, k, v, 250, { waybill: 'WB-1401' });
  const d2 = await deliverOrder(f, k, v, 250, { waybill: 'WB-1402' });
  const r = rid(await f.run('courier.record_remittance', {
    courier: k, treasury: f.safe, commission: 20, fees: 5,
    lines: [{ shipment: d1.shipment, reported_amount: 240 }], // عجز 10
  }));
  must(await f.run('courier.settle_remittance', { remittance: r }), 200);

  const st = must(await f.get(`/couriers/${k}/statement`), 200).body.statement;
  assert.equal(num(st.delivered), 500);
  assert.equal(num(st.remitted), 240);
  assert.equal(num(st.commissions), 20);
  assert.equal(num(st.fees), 5);
  assert.equal(num(st.openExceptions.short), 10);
  assert.equal(num(st.custodyBalance), 260); // 500 - 240
  assert.equal(st.clearingReconciled, true);
  assert.ok(st.movements.length >= 3);
  no500(f.app);
});

test('REM15 عزل الشركات (RLS): شركة أخرى لا تقرأ ولا تسوّي كشوف التوريد', async () => {
  const f1 = await fresh('توريد عزل 1');
  const f2 = await fresh('توريد عزل 2');
  const k1 = await f1.courier('شركة أ', { kind: 'company', principal: 'courier' });
  const v1 = await f1.product('صنف أ', 100);
  must(await f1.stock(v1, 5, 40), 200);

  const d1 = await deliverOrder(f1, k1, v1, 100);
  const r1 = rid(await f1.run('courier.record_remittance', { courier: k1, treasury: f1.safe, lines: [{ shipment: d1.shipment, reported_amount: 100 }] }));

  // شركة 2 لا ترى كشف شركة 1 ولا تستطيع تسويته
  must(await f2.get(`/remittances/${r1}`), 404);
  must(await f2.run('courier.settle_remittance', { remittance: r1 }), 404);
  no500(f1.app);
  no500(f2.app);
});

test('REM16 فحص الإقفال يعيد remittance_drafts وremittance_exceptions_open مع ok لكافة البنود', async () => {
  const f = await fresh('توريد 16');
  const k = await f.courier('شركة الإقفال', { kind: 'company', principal: 'courier' });
  const v = await f.product('سجادة', 100);
  must(await f.stock(v, 5, 50), 200);

  const d = await deliverOrder(f, k, v, 100);
  const r = rid(await f.run('courier.record_remittance', { courier: k, treasury: f.safe, lines: [{ shipment: d.shipment, reported_amount: 100 }] }));
  must(await f.run('courier.settle_remittance', { remittance: r }), 200);

  const period = (await f.su.query("SELECT id FROM app.periods WHERE company_id = $1 AND status = 'open' ORDER BY start_date LIMIT 1", [f.company])).rows[0].id;
  const cl = (await f.su.query('SELECT check_item, check_status, check_detail FROM app_private.close_checklist($1, $2)', [f.company, period])).rows;
  const byItem = Object.fromEntries(cl.map((x) => [x.check_item, x]));
  assert.equal(byItem.remittance_drafts.check_status, 'ok');
  assert.equal(byItem.remittance_drafts.check_detail.count, 0);
  assert.equal(byItem.remittance_exceptions_open.check_status, 'ok');
  assert.equal(byItem.remittance_exceptions_open.check_detail.count, 0);
  assert.ok(cl.every((x) => x.check_status === 'ok'));
  no500(f.app);
});
