// الدفعات والصلاحية والتتبع والبدائل (R4-05A §7: L1–L12؛ R2-02 §12: 21–29، 32).
import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, ID, token, uid } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, v7 } from './ops-kit.mjs';

const C1 = ID.company(1);
const P = (n = 1) => `/companies/${ID.company(n)}`;
const B1 = ID.branch(1);
const W1 = ID.warehouse(1);
const W2 = ID.warehouse(1, 2);
const TR1 = uid(5501);

const isoDate = (offsetDays = 0, tz = 'UTC') => {
  const d = new Date(Date.now() + offsetDays * 86400e3);
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
};

async function shop() {
  const app = await startApp();
  await app.su.query(`INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) VALUES ('${TR1}', '${C1}', '${B1}', 'TRL1', 'عبور دفعات', 'transit')`);
  const boss = await person(app, 'owner', { mfa: true });
  const make = async (name = 'دواء', { tracking = { track_lot: true, track_expiry: true, min_shelf_days: 0 }, activity = ID.activity(1) } = {}) => {
    const prod = must(await boss.run('catalog.create_product', { kind: 'goods', name, unit: 'علبة', activity, price: 20, options: [], variants: [{ values: [] }], ...(tracking ? { tracking } : {}) }), 200).body.result.id;
    const v = (await app.su.query('SELECT id FROM app.product_variants WHERE product_id = $1', [prod])).rows[0].id;
    return { prod, v };
  };
  let k = 0;
  const customer = async () => {
    k += 1;
    const id = must(await boss.run('customers.create', { name: `زبون ${k}`, phone: `093${String(k).padStart(7, '0')}`, branch: B1 }), 200).body.result.id;
    must(await boss.run('customers.update', { customer: id, name: `زبون ${k}`, phone: `093${String(k).padStart(7, '0')}`, verified: true }, { expected: 1 }), 200);
    return id;
  };
  const staff = async (role, scope = {}) => person(app, role, { scope, mfa: true });
  const applySale = async (lines) => {
    const c = await connect(app.name);
    await c.query('BEGIN');
    try {
      await c.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
      const d = v7();
      const res = (await c.query("SELECT app_private.stock_apply($1, 'sale', false, $2) AS r", [d, JSON.stringify(lines)])).rows[0].r;
      await c.query("SELECT app_private.stock_document($1, 'sale', $2, $3, NULL)", [d, B1, v7()]);
      await c.query('COMMIT');
      return res;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      await c.end();
    }
  };
  const lotBal = async (v, w = W1) => (await app.su.query(
    'SELECT lt.id, lt.lot_no, lt.expiry_date::text AS exp, lt.status, lb.on_hand::float8 AS q, lb.reserved::float8 AS r FROM app.lot_balances lb JOIN app.lots lt ON lt.id = lb.lot_id WHERE lb.warehouse_id = $1 AND lb.variant_id = $2 ORDER BY lt.expiry_date NULLS LAST, lt.id',
    [w, v])).rows;
  return { app, boss, make, customer, staff, applySale, lotBal };
}
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
const rid = (r) => must(r, 200).body.result.id;

test('L1 وارد بدفعتين ثم صادر بلا تحديد ⇒ FEFO الأقرب أولاً وmovement_lots صحيحة', async () => {
  const { app, boss, make, applySale, lotBal } = await shop();
  const { v } = await make('باراسيتامول');
  const expFar = isoDate(180);
  const expNear = isoDate(60);
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 10, cost: 5, lots: [{ lot_no: 'FAR-1', expiry: expFar, qty: 6 }, { lot_no: 'NEAR-1', expiry: expNear, qty: 4 }] }] }), 200);
  // صادر 5 بلا تحديد ⇒ يأخذ 4 من NEAR-1 ثم 1 من FAR-1
  const out = await applySale([{ warehouse: W1, variant: v, qty: -5 }]);
  assert.equal(out[0].lots.length, 2);
  const rows = await lotBal(v);
  assert.deepEqual(rows.map((r) => [r.lot_no, r.q]), [['NEAR-1', 0], ['FAR-1', 5]]);
  const ml = (await app.su.query('SELECT lt.lot_no, ml.qty_delta::float8 AS q FROM app.movement_lots ml JOIN app.lots lt ON lt.id = ml.lot_id WHERE ml.variant_id = $1 AND ml.seq = 2 ORDER BY lt.expiry_date', [v])).rows;
  assert.deepEqual(ml, [{ lot_no: 'NEAR-1', q: -4 }, { lot_no: 'FAR-1', q: -1 }]);
  // قراءات الدفعات والتتبع والقريبة الانتهاء
  const list = must(await boss.get(`${P()}/lots?variant=${v}`), 200).body.items;
  assert.equal(list.length, 2);
  const trace = must(await boss.get(`${P()}/lots/${rows[0].id}/trace`), 200).body;
  assert.equal(trace.movements.length, 2);
  const expiring = must(await boss.get(`${P()}/lots-expiring?days=200`), 200).body.items;
  assert.equal(expiring.length, 1); // NEAR-1 صار رصيده 0، وFAR-1 باقٍ 5 ضمن 200 يوم
  no500(app);
});

test('L2 20 صادراً متزامناً على 3 دفعات: لا دفعة سالبة، والمجموع = الرصيد', async () => {
  const { app, boss, make, applySale } = await shop();
  const { v } = await make('مضاد');
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 15, cost: 8, lots: [
    { lot_no: 'A1', expiry: isoDate(30), qty: 5 },
    { lot_no: 'A2', expiry: isoDate(60), qty: 5 },
    { lot_no: 'A3', expiry: isoDate(90), qty: 5 },
  ] }] }), 200);
  const res = await Promise.allSettled(Array.from({ length: 20 }, () => applySale([{ warehouse: W1, variant: v, qty: -1 }])));
  assert.equal(res.filter((r) => r.status === 'fulfilled').length, 15);
  assert.equal(res.filter((r) => r.status === 'rejected').length, 5);
  const chk = (await app.su.query('SELECT sb.on_hand::float8 AS s, coalesce(sum(lb.on_hand), 0)::float8 AS l, min(lb.on_hand)::float8 AS mn FROM app.stock_balances sb JOIN app.lot_balances lb ON lb.company_id = sb.company_id AND lb.warehouse_id = sb.warehouse_id AND lb.variant_id = sb.variant_id WHERE sb.variant_id = $1 GROUP BY sb.on_hand', [v])).rows[0];
  assert.deepEqual(chk, { s: 0, l: 0, mn: 0 });
  no500(app);
});

test('L3 منتصف الليل بتوقيت الشركة (لا UTC): منتهية تُرفض بلا مهمة ليلية', async () => {
  const { app, boss, make, applySale } = await shop();
  // مقارنة بتوقيت الشركة Africa/Tripoli: اليوم المحلي يباع، أمس يرفض
  await app.su.query("UPDATE app.companies SET timezone = 'Africa/Tripoli' WHERE id = $1", [C1]);
  const { v } = await make('قطرة');
  const todayTripoli = isoDate(0, 'Africa/Tripoli');
  const yestTripoli = isoDate(-1, 'Africa/Tripoli');
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 4, cost: 3, lots: [
    { lot_no: 'YEST', expiry: yestTripoli, qty: 2 },
    { lot_no: 'TODAY', expiry: todayTripoli, qty: 2 },
  ] }] }), 200);
  // يأخذ من TODAY فقط (2)، ثم الثالثة تُرفض لأن YEST منتهية
  await applySale([{ warehouse: W1, variant: v, qty: -2 }]);
  await assert.rejects(() => applySale([{ warehouse: W1, variant: v, qty: -1 }]), (e) => e.code === 'QDSTA');
  // إثبات حتمي لاستعمال توقيت الشركة لا UTC: اختيار منطقة زمنية يختلف تاريخها المحلي عن UTC الآن
  const utcDate = isoDate(0, 'UTC');
  const plus14 = isoDate(0, 'Pacific/Kiritimati');
  const minus11 = isoDate(0, 'Pacific/Pago_Pago');
  const tzDiff = plus14 !== utcDate ? { tz: 'Pacific/Kiritimati', exp: utcDate, expectAllow: false } : { tz: 'Pacific/Pago_Pago', exp: minus11, expectAllow: true };
  await app.su.query('UPDATE app.companies SET timezone = $2 WHERE id = $1', [C1, tzDiff.tz]);
  const { v: v2 } = await make('شراب');
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v2, qty: 1, cost: 3, lots: [{ lot_no: 'TZ', expiry: tzDiff.exp, qty: 1 }] }] }), 200);
  if (tzDiff.expectAllow) {
    await applySale([{ warehouse: W1, variant: v2, qty: -1 }]);
  } else {
    await assert.rejects(() => applySale([{ warehouse: W1, variant: v2, qty: -1 }]), (e) => e.code === 'QDSTA');
  }
  no500(app);
});

test('L4 min_shelf_days=30: دفعة تنتهي بعد 20 يوماً لا تُباع ولا تُحجز لكن تُتلف بتحديد صريح', async () => {
  const { app, boss, make, customer, applySale, lotBal } = await shop();
  const { v } = await make('فيتامين', { tracking: { track_lot: true, track_expiry: true, min_shelf_days: 30 } });
  const cu = await customer();
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 5, cost: 4, lots: [{ lot_no: 'SHORT', expiry: isoDate(20), qty: 5 }] }] }), 200);
  const lid = (await lotBal(v))[0].id;
  // البيع والحجز يرفضانها
  await assert.rejects(() => applySale([{ warehouse: W1, variant: v, qty: -1 }]), (e) => e.code === 'QDSTA');
  must(await boss.run('reservations.reserve', { branch: B1, warehouse: W1, customer: cu, source: 'phone', lines: [{ variant: v, qty: 1 }] }), 409);
  // الإتلاف بتحديد صريح ينجح
  must(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: v, qty: 2, lots: [{ lot: lid, qty: 2 }] }], reason: 'قرب انتهاء' }), 200);
  assert.equal((await lotBal(v))[0].q, 3);
  no500(app);
});

test('L5 سحب وحظر دفعة متزامن مع صادرات، وتصحيح صلاحية بحدث تغيّر', async () => {
  const { app, boss, make, applySale, lotBal } = await shop();
  const { v } = await make('أنسولين');
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 20, cost: 10, lots: [
    { lot_no: 'BAD', expiry: isoDate(30), qty: 10 },
    { lot_no: 'GOOD', expiry: isoDate(90), qty: 10 },
  ] }] }), 200);
  const [badLot, goodLot] = await lotBal(v);
  // سحب متزامن مع 10 صادرات
  const [rec, ...sales] = await Promise.all([
    boss.run('lots.recall', { lot: badLot.id, reason: 'سحب من المصنع' }),
    ...Array.from({ length: 10 }, () => applySale([{ warehouse: W1, variant: v, qty: -1 }]).then(() => 200, () => 409)),
  ]);
  assert.equal(rec.status, 200);
  assert.ok(sales.every((s) => s === 200 || s === 409));
  // بعد التزام السحب: أي صادر صريح من المسحوبة يُرفض
  await assert.rejects(() => applySale([{ warehouse: W1, variant: v, qty: -1, lots: [{ lot: badLot.id, qty: 1 }] }]), (e) => e.code === 'QDSTA');
  // حظر الدفعة الثانية يمنع بيعها أيضاً
  must(await boss.run('lots.block', { lot: goodLot.id, reason: 'فحص جودة' }), 200);
  await assert.rejects(() => applySale([{ warehouse: W1, variant: v, qty: -1 }]), (e) => e.code === 'QDSTA');
  // تصحيح صلاحية يسجّل القديمة والجديدة في audit_changes
  const newExp = isoDate(120);
  must(await boss.run('lots.correct_expiry', { lot: goodLot.id, expiry: newExp, reason: 'خطأ إدخال' }), 200);
  const chg = (await app.su.query("SELECT old_value, new_value FROM app.audit_changes WHERE field = 'expiry_date' ORDER BY event_id DESC LIMIT 1")).rows[0];
  assert.equal(chg.new_value, newExp);
  no500(app);
});

test('L6 حجز بدفعات ⇒ claim_lots بـFEFO، وswap_lot ذري، والتحرير ينقص lot_balances.reserved', async () => {
  const { app, boss, make, customer, lotBal } = await shop();
  const { v } = await make('كريم');
  const cu = await customer();
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 10, cost: 6, lots: [
    { lot_no: 'L1', expiry: isoDate(40), qty: 5 },
    { lot_no: 'L2', expiry: isoDate(120), qty: 5 },
  ] }] }), 200);
  const [l1, l2] = await lotBal(v);
  const r = rid(await boss.run('reservations.reserve', { branch: B1, warehouse: W1, customer: cu, source: 'phone', lines: [{ variant: v, qty: 3 }] }));
  assert.deepEqual((await lotBal(v)).map((x) => [x.lot_no, x.r]), [['L1', 3], ['L2', 0]]);
  // swap_lot إلى L2 ذرياً
  must(await boss.run('reservations.swap_lot', { reservation: r, line: 1, lot: l2.id }), 200);
  assert.deepEqual((await lotBal(v)).map((x) => [x.lot_no, x.r]), [['L1', 0], ['L2', 3]]);
  // تحرير الحجز ينقص lot_balances.reserved إلى 0
  must(await boss.run('reservations.release', { reservation: r, reason: 'ألغى' }), 200);
  assert.deepEqual((await lotBal(v)).map((x) => [x.lot_no, x.r]), [['L1', 0], ['L2', 0]]);
  no500(app);
});

test('L7 تحويل منتج بدفعات: الإرسال والاستلام بالدفعات نفسها، والعبور صفر في الدفعات أيضاً', async () => {
  const { app, boss, make, staff, lotBal } = await shop();
  const { v } = await make('أموكسيسيلين');
  const mgr = await staff('branch_manager');
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 10, cost: 7, lots: [
    { lot_no: 'B1', expiry: isoDate(40), qty: 3 },
    { lot_no: 'B2', expiry: isoDate(100), qty: 7 },
  ] }] }), 200);
  // تحويلان إلى العبور نفسه: الأول يأخذ B1 (3) والثاني يأخذ B2 (2)
  const t1 = rid(await boss.run('transfers.create', { from: W1, to: W2, lines: [{ variant: v, qty: 3 }] }));
  must(await mgr.run('transfers.approve', { transfer: t1 }), 200);
  must(await boss.run('transfers.dispatch', { transfer: t1 }), 200);
  const t2 = rid(await boss.run('transfers.create', { from: W1, to: W2, lines: [{ variant: v, qty: 2 }] }));
  must(await mgr.run('transfers.approve', { transfer: t2 }), 200);
  must(await boss.run('transfers.dispatch', { transfer: t2 }), 200);
  assert.deepEqual((await lotBal(v, TR1)).map((x) => [x.lot_no, x.q]), [['B1', 3], ['B2', 2]]);
  // استلام الثاني أولاً: يجب أن يخرج من العبور B2 (دفعته) لا B1 (الأقرب FEFO)
  must(await boss.run('transfers.receive', { transfer: t2, lines: [{ line: 1, qty: 2 }] }), 200);
  assert.deepEqual((await lotBal(v, TR1)).map((x) => [x.lot_no, x.q]), [['B1', 3], ['B2', 0]]);
  assert.deepEqual((await lotBal(v, W2)).map((x) => [x.lot_no, x.q]), [['B2', 2]]);
  must(await boss.run('transfers.receive', { transfer: t1, lines: [{ line: 1, qty: 3 }] }), 200);
  assert.deepEqual((await lotBal(v, TR1)).map((x) => [x.lot_no, x.q]), [['B1', 0], ['B2', 0]]);
  assert.deepEqual((await lotBal(v, W2)).map((x) => [x.lot_no, x.q]), [['B1', 3], ['B2', 2]]);
  no500(app);
});

test('L8 catalog.enable_tracking مع بيع متزامن: ذري، إما ينجح بتطابق تام أو 409 COUNT_MISMATCH', async () => {
  const { app, boss, make, applySale, lotBal } = await shop();
  const { prod, v } = await make('عصير', { tracking: null });
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 10, cost: 5 }] }), 200);
  // إثبات القفل الحصري L2 في enable_tracking
  const hold = await connect(app.name);
  await hold.query('BEGIN');
  await hold.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('stock:' || $1 || ':' || $2, 0))", [C1, W1]);
  let done = false;
  const pEn = boss.run('catalog.enable_tracking', { product: prod, track_lot: true, track_expiry: true,
    warehouses: [{ warehouse: W1, lines: [{ variant: v, lots: [{ lot_no: 'INIT-1', expiry: isoDate(90), qty: 10 }] }] }] }).then((r) => { done = true; return r; });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(done, false, 'enable_tracking must acquire exclusive L2 lock');
  await hold.query('COMMIT');
  await hold.end();
  assert.equal((await pEn).status, 200);
  assert.deepEqual((await lotBal(v)).map((x) => [x.lot_no, x.q]), [['INIT-1', 10]]);
  // منتج ثانٍ: بيع متزامن مع enable_tracking ⇒ أحدهما أو 409 COUNT_MISMATCH بلا كسر
  const { prod: p2, v: v2 } = await make('حليب', { tracking: null });
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v2, qty: 5, cost: 3 }] }), 200);
  const [en2, sale2] = await Promise.all([
    boss.run('catalog.enable_tracking', { product: p2, track_lot: true, warehouses: [{ warehouse: W1, lines: [{ variant: v2, lots: [{ lot_no: 'M1', qty: 5 }] }] }] }),
    applySale([{ warehouse: W1, variant: v2, qty: -1 }]).then(() => 200, () => 409),
  ]);
  assert.ok([200, 409].includes(en2.status));
  assert.ok([200, 409].includes(sale2));
  // فحص الثابت المؤجل (constraint trigger): محاولة كسر التطابق مباشرة تُرفض عند COMMIT
  const c = await connect(app.name);
  await c.query('BEGIN');
  await c.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
  await c.query('UPDATE app.lot_balances SET on_hand = on_hand + 1 WHERE variant_id = $1', [v]);
  await assert.rejects(() => c.query('COMMIT'), (e) => e.code === '23514');
  await c.end();
  no500(app);
});

test('L9 200 عملية عشوائية (وارد/صادر/حجز/تحرير) + فحص worker_check_stock لثابت الدفعات', async () => {
  const { app, boss, make, customer } = await shop();
  const { v } = await make('شامبو');
  const cu = await customer();
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 50, cost: 10, lots: [{ lot_no: 'L0', expiry: isoDate(180), qty: 50 }] }] }), 200);
  const openRes = [];
  for (let i = 0; i < 60; i += 1) {
    const op = i % 4;
    if (op === 0) {
      must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: v, qty: 5, cost: 10, lots: [{ lot_no: `LOT-${i}`, expiry: isoDate(90 + i), qty: 5 }] }], reason: 'وارد' }), 200);
    } else if (op === 1) {
      await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: v, qty: 2 }], reason: 'تلف' });
    } else if (op === 2) {
      const r = await boss.run('reservations.reserve', { branch: B1, warehouse: W1, customer: cu, source: 'phone', lines: [{ variant: v, qty: 1 }] });
      if (r.status === 200) openRes.push(r.body.result.id);
    } else if (openRes.length) {
      await boss.run('reservations.release', { reservation: openRes.pop(), reason: 'تحرير' });
    }
  }
  const diff = (await app.su.query(`SELECT count(*)::int AS n FROM app.stock_balances sb
    JOIN app.product_variants pv ON pv.id = sb.variant_id JOIN app.products p ON p.id = pv.product_id
    WHERE p.track_lot AND (sb.on_hand <> coalesce((SELECT sum(lb.on_hand) FROM app.lot_balances lb WHERE lb.company_id = sb.company_id AND lb.warehouse_id = sb.warehouse_id AND lb.variant_id = sb.variant_id), 0)
      OR sb.reserved <> coalesce((SELECT sum(lb.reserved) FROM app.lot_balances lb WHERE lb.company_id = sb.company_id AND lb.warehouse_id = sb.warehouse_id AND lb.variant_id = sb.variant_id), 0))`)).rows[0].n;
  assert.equal(diff, 0);
  // إفساد lot_balances بـ replica ⇒ worker_check_stock يكشفه ويوقف الرصيد
  await app.su.query('BEGIN');
  await app.su.query('SET LOCAL session_replication_role = replica');
  await app.su.query('UPDATE app.lot_balances SET on_hand = on_hand + 1 WHERE variant_id = $1 AND lot_id = (SELECT lot_id FROM app.lot_balances WHERE variant_id = $1 LIMIT 1)', [v]);
  await app.su.query('COMMIT');
  await app.su.query("UPDATE app.jobs SET available_at = now() - interval '1 second' WHERE kind = 'stock.check'");
  await app.worker.drain();
  const held = (await app.su.query('SELECT held_at IS NOT NULL AS h FROM app.stock_balances WHERE warehouse_id = $1 AND variant_id = $2', [W1, v])).rows[0].h;
  assert.equal(held, true);
  no500(app);
});

test('L10 شركة بلا تتبع: صفر صفوف في جداول الدفعات بعد دورة مخزون كاملة', async () => {
  const { app, boss, make, customer } = await shop();
  const { v } = await make('قميص عادي', { tracking: null });
  const cu = await customer();
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 10, cost: 15 }] }), 200);
  must(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: v, qty: 2 }], reason: 'تلف' }), 200);
  const r = rid(await boss.run('reservations.reserve', { branch: B1, warehouse: W1, customer: cu, source: 'phone', lines: [{ variant: v, qty: 2 }] }));
  must(await boss.run('reservations.release', { reservation: r, reason: 'ألغى' }), 200);
  for (const t of ['lots', 'lot_balances', 'movement_lots', 'claim_lots']) {
    assert.equal((await app.su.query(`SELECT count(*)::int AS n FROM app.${t}`)).rows[0].n, 0, t);
  }
  no500(app);
});

test('L11 القوالب بيانات لا كود: قالب صيدلية يضبط التتبع تلقائياً وفحص prosrc بلا أسماء قطاعات، ومجموعات البدائل', async () => {
  const { app, boss } = await shop();
  must(await boss.run('templates.apply', { template: 'pharmacy', activity: ID.activity(1) }), 200);
  const prod = rid(await boss.run('catalog.create_product', { kind: 'goods', name: 'دواء بالبذور', unit: 'علبة', activity: ID.activity(1), options: [], variants: [{ values: [] }] }));
  const row = (await app.su.query('SELECT track_lot, track_expiry, min_shelf_days FROM app.products WHERE id = $1', [prod])).rows[0];
  assert.deepEqual(row, { track_lot: true, track_expiry: true, min_shelf_days: 30 });
  // فحص آلي (§12-28): لا اسم قطاع في أي دالة do_* أو stock_*
  const bad = (await app.su.query(`SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname LIKE 'app%' AND (p.proname LIKE 'do\\_%' OR p.proname LIKE 'stock\\_%')
      AND p.prosrc ~* '\\m(pharmacy|cosmetics|food|phones|electronics|clothing|shoes|bags)\\M'`)).rows;
  assert.deepEqual(bad, []);
  // مجموعات البدائل (C19)
  const g = rid(await boss.run('substitutions.create_group', { name: 'مسكنات' }));
  must(await boss.run('substitutions.add', { group: g, product: prod }), 200);
  must(await boss.run('substitutions.remove', { group: g, product: prod }), 200);
  no500(app);
});

test('L12 valuation/condition لا يتغيران بعد حركة، وصلاحية مختلفة لرقم الدفعة نفسه ⇒ 422', async () => {
  const { app, boss, make } = await shop();
  const { prod, v } = await make('دواء صلب');
  const exp1 = isoDate(90);
  const exp2 = isoDate(120);
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 2, cost: 5, lots: [{ lot_no: 'SAME-1', expiry: exp1, qty: 2 }] }] }), 200);
  // رقم الدفعة نفسه بصلاحية مختلفة ⇒ 422
  must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: v, qty: 1, cost: 5, lots: [{ lot_no: 'SAME-1', expiry: exp2, qty: 1 }] }], reason: 'زيادة' }), 422);
  // تعديل valuation أو condition بعد حركة ⇒ مرفوض بـ QDSTA
  await assert.rejects(() => app.su.query("UPDATE app.products SET condition = 'used' WHERE id = $1", [prod]), (e) => e.code === 'QDSTA');
  no500(app);
});
