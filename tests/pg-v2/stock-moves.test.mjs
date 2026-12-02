// التحويل بين المخازن والجرد والتجميد (R4-04 §5: M1–M13؛ R2-02 §12: 1، 6، 7، 9، 13، 18).
import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, ID, ROLE, token, uid } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, SABOTAGE, v7 } from './ops-kit.mjs';

const C1 = ID.company(1);
const P = (n = 1) => `/companies/${ID.company(n)}`;
const B1 = ID.branch(1);
const B2 = ID.branch(1, 2);
const W1 = ID.warehouse(1);
const W2 = ID.warehouse(1, 2);
const W3 = ID.warehouse(1, 3);
const TR1 = uid(4401);
const TR2 = uid(4402);

async function shop() {
  const app = await startApp();
  // إنشاء مخزن عبور للفرع 1 وآخر للفرع 2
  await app.su.query(`INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) VALUES
    ('${TR1}', '${C1}', '${B1}', 'TR1', 'عبور فرع 1', 'transit'),
    ('${TR2}', '${C1}', '${B2}', 'TR2', 'عبور فرع 2', 'transit')`);
  const boss = await person(app, 'owner', { mfa: true });
  const make = async (name = 'صنف', { activity = ID.activity(1), stock = 0, w = W1, cost = 10 } = {}) => {
    const id = must(await boss.run('catalog.create_product', { kind: 'goods', name, unit: 'قطعة', activity, price: 25, options: [], variants: [{ values: [] }] }), 200).body.result.id;
    const v = (await app.su.query('SELECT id FROM app.product_variants WHERE product_id = $1', [id])).rows[0].id;
    if (stock) must(await boss.run('stock.open', { warehouse: w, lines: [{ variant: v, qty: stock, cost }] }), 200);
    return v;
  };
  let k = 0;
  const staff = async (role, scope = {}, { company = 1, mfa = true } = {}) => {
    k += 1;
    const u = await person(app, role, { n: company, scope, mfa });
    return u;
  };
  const customer = async ({ verified = true, branch = B1 } = {}) => {
    k += 1;
    const id = must(await boss.run('customers.create', { name: `زبون ${k}`, phone: `092${String(k).padStart(7, '0')}`, branch }), 200).body.result.id;
    if (verified) must(await boss.run('customers.update', { customer: id, name: `زبون ${k}`, phone: `092${String(k).padStart(7, '0')}`, verified: true }, { expected: 1 }), 200);
    return id;
  };
  const bal = async (v, w = W1) => (await app.su.query(
    'SELECT coalesce(on_hand, 0)::float8 AS q, coalesce(value, 0)::float8 AS v, coalesce(reserved, 0)::float8 AS r, held_at IS NOT NULL AS held FROM app.stock_balances WHERE warehouse_id = $1 AND variant_id = $2',
    [w, v])).rows[0] ?? { q: 0, v: 0, r: 0, held: false };
  const drain = async (kind) => {
    await app.su.query("UPDATE app.jobs SET available_at = now() - interval '1 second' WHERE kind = $1", [kind]);
    await app.worker.drain();
  };
  return { app, boss, make, staff, customer, bal, drain };
}
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
const rid = (r) => must(r, 200).body.result.id;

test('M1 دورة تحويل كاملة مع استلام جزئي وفقد، وإلغاء معتمد يحرر الحجز', async () => {
  const { app, boss, make, staff, bal } = await shop();
  const a = await make('قميص', { stock: 10, w: W1, cost: 12 });
  const mgr = await staff('branch_manager');
  const t = rid(await boss.run('transfers.create', { from: W1, to: W2, lines: [{ variant: a, qty: 5 }], note: 'شحنة بنغازي' }));
  // draft: لا أثر على المخزون
  assert.deepEqual(await bal(a, W1), { q: 10, v: 120, r: 0, held: false });
  // اعتماد من شخص آخر: المتاح ينقص والموجود لا
  must(await mgr.run('transfers.approve', { transfer: t }), 200);
  assert.deepEqual(await bal(a, W1), { q: 10, v: 120, r: 5, held: false });
  // إرسال: المصدر ينقص والعبور يزيد بالقيمة نفسها ومجموع المستند صفر
  must(await boss.run('transfers.dispatch', { transfer: t }), 200);
  assert.deepEqual(await bal(a, W1), { q: 5, v: 60, r: 0, held: false });
  assert.deepEqual(await bal(a, TR1), { q: 5, v: 60, r: 0, held: false });
  const dispDoc = (await app.su.query("SELECT id FROM app.stock_documents WHERE type = 'transfer_dispatch'")).rows[0].id;
  const sums = (await app.su.query('SELECT sum(qty_delta)::float8 AS q, sum(value_delta)::float8 AS v FROM app.stock_movements WHERE document_id = $1', [dispDoc])).rows[0];
  assert.deepEqual(sums, { q: 0, v: 0 });
  // استلام زائد يُرفض بـ 409
  must(await boss.run('transfers.receive', { transfer: t, lines: [{ line: 1, qty: 6 }] }), 409);
  // استلام جزئي 3 من 5: الحالة تبقى dispatched
  must(await boss.run('transfers.receive', { transfer: t, lines: [{ line: 1, qty: 3 }] }), 200);
  assert.equal(must(await boss.get(`${P()}/transfers/${t}`), 200).body.status, 'dispatched');
  assert.deepEqual(await bal(a, TR1), { q: 2, v: 24, r: 0, held: false });
  assert.deepEqual(await bal(a, W2), { q: 3, v: 36, r: 0, held: false });
  // استلام نهائي 1 مع فقد 1 بلا سبب ⇒ 422، ومع سبب ⇒ received والعبور = صفر
  must(await boss.run('transfers.receive', { transfer: t, lines: [{ line: 1, qty: 1 }], final: true }), 422);
  must(await boss.run('transfers.receive', { transfer: t, lines: [{ line: 1, qty: 1 }], final: true, reason: 'ضاع في الطريق' }), 200);
  assert.deepEqual(await bal(a, TR1), { q: 0, v: 0, r: 0, held: false });
  assert.deepEqual(await bal(a, W2), { q: 4, v: 48, r: 0, held: false });
  const lossVal = Number((await app.su.query("SELECT -sum(m.value_delta) AS v FROM app.stock_movements m JOIN app.stock_documents d ON d.id = m.document_id WHERE d.type = 'loss'")).rows[0].v);
  assert.equal(48 + lossVal, 60);
  const tr = must(await boss.get(`${P()}/transfers/${t}`), 200).body;
  assert.deepEqual([tr.status, tr.lines[0].received, tr.lines[0].lost, tr.lines[0].lostReason], ['received', 4, 1, 'ضاع في الطريق']);
  const list = must(await boss.get(`${P()}/transfers?warehouse=${W2}&status=received`), 200).body.items;
  assert.equal(list.length, 1);
  // إلغاء معتمد يحرر الحجز
  const t2 = rid(await boss.run('transfers.create', { from: W1, to: W2, lines: [{ variant: a, qty: 2 }] }));
  must(await mgr.run('transfers.approve', { transfer: t2 }), 200);
  assert.equal((await bal(a, W1)).r, 2);
  must(await boss.run('transfers.cancel', { transfer: t2, reason: 'ألغي الطلب' }), 200);
  assert.equal((await bal(a, W1)).r, 0);
  no500(app);
});

test('M2 لقطة العبور: تحويلان بتكلفتين مختلفتين، استلام الثاني أولاً يأخذ لقطته لا المتوسط', async () => {
  const { app, boss, make, staff, bal } = await shop();
  const a = await make('حذاء', { stock: 2, w: W1, cost: 10 });
  const mgr = await staff('branch_manager');
  // التحويل 1 بتكلفة 10 للقطعة (قيمة 20)
  const t1 = rid(await boss.run('transfers.create', { from: W1, to: W2, lines: [{ variant: a, qty: 2 }] }));
  must(await mgr.run('transfers.approve', { transfer: t1 }), 200);
  must(await boss.run('transfers.dispatch', { transfer: t1 }), 200);
  // شحنة جديدة في W1 بتكلفة 30 للقطعة ثم التحويل 2 (قيمة 60)
  must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: a, qty: 2, cost: 30 }], reason: 'دفعة جديدة' }), 200);
  const t2 = rid(await boss.run('transfers.create', { from: W1, to: W2, lines: [{ variant: a, qty: 2 }] }));
  must(await mgr.run('transfers.approve', { transfer: t2 }), 200);
  must(await boss.run('transfers.dispatch', { transfer: t2 }), 200);
  // في العبور الآن: 4 قطع بقيمة 80 (المتوسط 20)
  assert.deepEqual(await bal(a, TR1), { q: 4, v: 80, r: 0, held: false });
  // استلام الثاني أولاً: يجب أن تدخل الوجهة بقيمة 60 (لقطة الثاني)، لا 40 (المتوسط)
  must(await boss.run('transfers.receive', { transfer: t2, lines: [{ line: 1, qty: 2 }] }), 200);
  assert.deepEqual(await bal(a, W2), { q: 2, v: 60, r: 0, held: false });
  assert.deepEqual(await bal(a, TR1), { q: 2, v: 20, r: 0, held: false });
  // استلام الأول: يدخل بـ 20 والعبور يعود صفراً
  must(await boss.run('transfers.receive', { transfer: t1, lines: [{ line: 1, qty: 2 }] }), 200);
  assert.deepEqual(await bal(a, W2), { q: 4, v: 80, r: 0, held: false });
  assert.deepEqual(await bal(a, TR1), { q: 0, v: 0, r: 0, held: false });
  no500(app);
});

test('M3 SoD على الاعتماد، الإلغاء بعد الإرسال 409، وعكس مستند التحويل مرفوض', async () => {
  const { app, boss, make, staff } = await shop();
  const a = await make('حقيبة', { stock: 5, w: W1, cost: 20 });
  const mgr = await staff('branch_manager');
  // فرض SoD (enforced): المنشئ لا يعتمد نفسه
  must(await boss.run('org.set_sod_mode', { mode: 'enforced' }), 200);
  const t = rid(await boss.run('transfers.create', { from: W1, to: W2, lines: [{ variant: a, qty: 2 }] }));
  must(await boss.run('transfers.approve', { transfer: t, reason: 'حاولت الاعتماد' }), 409);
  // self_approval_logged: يقبل بسبب فقط
  must(await boss.run('org.set_sod_mode', { mode: 'self_approval_logged' }), 200);
  must(await boss.run('transfers.approve', { transfer: t }), 409);
  must(await boss.run('transfers.approve', { transfer: t, reason: 'اعتماد ذاتي مبرر' }), 200);
  must(await boss.run('transfers.dispatch', { transfer: t }), 200);
  // الإلغاء بعد الإرسال 409
  must(await boss.run('transfers.cancel', { transfer: t, reason: 'تأخر الإلغاء' }), 409);
  // عكس مستند التحويل بـ stock.reverse يُرفض (ليس يدوياً)
  const dispDoc = (await app.su.query("SELECT id FROM app.stock_documents WHERE type = 'transfer_dispatch'")).rows[0].id;
  must(await boss.run('stock.reverse', { document: dispDoc, reason: 'محاولة عكس' }), 409);
  // تأكيد أن المانح الآخر يستطيع اعتماد تحويل آخر مع enforced
  must(await boss.run('org.set_sod_mode', { mode: 'enforced' }), 200);
  const t2 = rid(await boss.run('transfers.create', { from: W1, to: W2, lines: [{ variant: a, qty: 1 }] }));
  must(await mgr.run('transfers.approve', { transfer: t2 }), 200);
  no500(app);
});

test('M4 50 اعتماد تحويل وحجزاً متزامناً على آخر قطعة ⇒ claim واحد ينجح', async () => {
  const { app, boss, make, staff, customer, bal } = await shop();
  const a = await make('آخر قطعة', { stock: 1, w: W1, cost: 50 });
  const cu = await customer();
  const mgr = await staff('branch_manager');
  const transfers = [];
  for (let i = 0; i < 25; i += 1) {
    transfers.push(rid(await boss.run('transfers.create', { from: W1, to: W2, lines: [{ variant: a, qty: 1 }] })));
  }
  const tasks = [
    ...transfers.map((t) => mgr.run('transfers.approve', { transfer: t })),
    ...Array.from({ length: 25 }, () => boss.run('reservations.reserve', { branch: B1, warehouse: W1, customer: cu, source: 'phone', lines: [{ variant: a, qty: 1 }] })),
  ];
  const res = await Promise.all(tasks);
  assert.equal(res.filter((r) => r.status === 200).length, 1);
  assert.equal(res.filter((r) => r.status === 409).length, 49);
  assert.deepEqual(await bal(a, W1), { q: 1, v: 50, r: 1, held: false });
  no500(app);
});

test('M5 تحويلان متعاكسان متزامنان (W1↔W2) × 30 جولة ⇒ صفر deadlock', async () => {
  const { app, boss, make, staff } = await shop();
  const v1 = await make('أ', { stock: 100, w: W1, cost: 10 });
  const v2 = await make('ب', { stock: 100, w: W1, cost: 10 });
  must(await boss.run('stock.open', { warehouse: W2, lines: [{ variant: v1, qty: 100, cost: 10 }, { variant: v2, qty: 100, cost: 10 }] }), 200);
  const mgr = await staff('branch_manager');
  for (let i = 0; i < 30; i += 1) {
    const tA = rid(await boss.run('transfers.create', { from: W1, to: W2, transit: TR1, lines: [{ variant: v1, qty: 1 }, { variant: v2, qty: 1 }] }));
    const tB = rid(await boss.run('transfers.create', { from: W2, to: W1, transit: TR2, lines: [{ variant: v2, qty: 1 }, { variant: v1, qty: 1 }] }));
    must(await mgr.run('transfers.approve', { transfer: tA }), 200);
    must(await mgr.run('transfers.approve', { transfer: tB }), 200);
    const [dA, dB] = await Promise.all([boss.run('transfers.dispatch', { transfer: tA }), boss.run('transfers.dispatch', { transfer: tB })]);
    assert.deepEqual([dA.status, dB.status], [200, 200]);
    const [rA, rB] = await Promise.all([
      boss.run('transfers.receive', { transfer: tA, lines: [{ line: 1, qty: 1 }, { line: 2, qty: 1 }] }),
      boss.run('transfers.receive', { transfer: tB, lines: [{ line: 1, qty: 1 }, { line: 2, qty: 1 }] }),
    ]);
    assert.deepEqual([rA.status, rB.status], [200, 200]);
  }
  // إرسال W1→TR1 بالتزامن مع استلام TR1→W1: ترتيب معاكس للمخزنين لو غاب lock_stock المسبق
  for (let i = 0; i < 15; i += 1) {
    const tIn = rid(await boss.run('transfers.create', { from: W2, to: W1, transit: TR1, lines: [{ variant: v1, qty: 1 }, { variant: v2, qty: 1 }] }));
    must(await mgr.run('transfers.approve', { transfer: tIn }), 200);
    must(await boss.run('transfers.dispatch', { transfer: tIn }), 200);
    const tOut = rid(await boss.run('transfers.create', { from: W1, to: W2, transit: TR1, lines: [{ variant: v1, qty: 1 }, { variant: v2, qty: 1 }] }));
    must(await mgr.run('transfers.approve', { transfer: tOut }), 200);
    const [d1, r1] = await Promise.all([
      boss.run('transfers.dispatch', { transfer: tOut }),
      boss.run('transfers.receive', { transfer: tIn, lines: [{ line: 1, qty: 1 }, { line: 2, qty: 1 }] }),
    ]);
    assert.deepEqual([d1.status, r1.status], [200, 200]);
    must(await boss.run('transfers.receive', { transfer: tOut, lines: [{ line: 1, qty: 1 }, { line: 2, qty: 1 }] }), 200);
  }
  // إثبات حتمي لترتيب الأقفال في dispatch: مخزن عبور بمعرّف أصغر من W1 يُقفل أولاً قبل W1
  const TR0 = uid(100); // أصغر من W1 (...1031)
  await app.su.query("INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) VALUES ($1, $2, $3, 'TR0', 'عبور أصغر', 'transit')", [TR0, C1, B1]);
  const tOrd = rid(await boss.run('transfers.create', { from: W1, to: W2, transit: TR0, lines: [{ variant: v1, qty: 1 }] }));
  must(await mgr.run('transfers.approve', { transfer: tOrd }), 200);
  await app.su.query('INSERT INTO app.stock_balances (company_id, warehouse_id, variant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [C1, TR0, v1]);
  const h1 = await connect(app.name);
  await h1.query('BEGIN');
  await h1.query('SELECT 1 FROM app.stock_balances WHERE company_id = $1 AND warehouse_id = $2 AND variant_id = $3 FOR UPDATE', [C1, TR0, v1]);
  const pDisp = boss.run('transfers.dispatch', { transfer: tOrd });
  await new Promise((r) => setTimeout(r, 150));
  // بوجود lock_stock المسبق: dispatch ينتظر على TR0 (الأصغر) ولم يقفل W1 بعد؛ بدونه يكون قد قفل W1!
  const h2 = await connect(app.name);
  await h2.query('BEGIN');
  await h2.query('SELECT 1 FROM app.stock_balances WHERE company_id = $1 AND warehouse_id = $2 AND variant_id = $3 FOR UPDATE NOWAIT', [C1, W1, v1]);
  await h2.query('COMMIT');
  await h2.end();
  await h1.query('COMMIT');
  await h1.end();
  assert.equal((await pDisp).status, 200);
  no500(app);
});

test('M6 جرد مجمّد: الحركة 409 والحجز ينجح والمخزن الآخر لا يتأثر، وجلستان مفتوحتان 409', async () => {
  const { app, boss, make, staff, customer, bal } = await shop();
  const a = await make('ساعة', { stock: 10, w: W1, cost: 20 });
  must(await boss.run('stock.open', { warehouse: W2, lines: [{ variant: a, qty: 5, cost: 20 }] }), 200);
  const cu = await customer();
  const acc = await staff('accountant');
  const s = rid(await boss.run('counts.start', { warehouse: W1, policy: 'freeze', scope: 'warehouse' }));
  // جلسة ثانية مفتوحة على المخزن نفسه ⇒ 409
  must(await boss.run('counts.start', { warehouse: W1, policy: 'live', scope: 'warehouse' }), 409);
  // الحركة على المخزن المجمّد ⇒ 409
  must(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: a, qty: 1 }], reason: 'تلف' }), 409);
  // الحجز مسموح
  must(await boss.run('reservations.reserve', { branch: B1, warehouse: W1, customer: cu, source: 'phone', lines: [{ variant: a, qty: 1 }] }), 200);
  // المخزن الآخر لا يتأثر
  must(await boss.run('stock.dispose', { warehouse: W2, kind: 'damage', lines: [{ variant: a, qty: 1 }], reason: 'تلف' }), 200);
  // عدّ ثم اعتماد: يرجع المخزن للعمل
  must(await boss.run('counts.record', { session: s, lines: [{ variant: a, qty: 9 }] }), 200);
  must(await acc.run('counts.approve', { session: s }), 200);
  assert.deepEqual(await bal(a, W1), { q: 9, v: 180, r: 1, held: false });
  must(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: a, qty: 1 }], reason: 'بعد الجرد' }), 200);
  // إلغاء جلسة مجمّدة يفك التجميد أيضاً
  const s2 = rid(await boss.run('counts.start', { warehouse: W1, policy: 'freeze', scope: 'warehouse' }));
  must(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: a, qty: 1 }], reason: 'تلف' }), 409);
  must(await boss.run('counts.cancel', { session: s2, reason: 'تأجل الجرد' }), 200);
  must(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: a, qty: 1 }], reason: 'تلف' }), 200);
  // إثبات أن counts.start يأخذ L2 حصرياً: يتوقف أثناء قفل مشترك في اتصال آخر
  const hold = await connect(app.name);
  await hold.query('BEGIN');
  await hold.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('stock:' || $1 || ':' || $2, 0))", [C1, W1]);
  let done = false;
  const pStart = boss.run('counts.start', { warehouse: W1, policy: 'live', scope: 'warehouse' }).then((r) => { done = true; return r; });
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(done, false, 'counts.start must wait for exclusive L2 lock');
  await hold.query('COMMIT');
  await hold.end();
  assert.equal((await pStart).status, 200);
  no500(app);
});

test('M7 جرد حي: حركة بين البدء والعدّ ثم بين العدّ والاعتماد، الفرق = المعدود − المتوقع لحظة العدّ', async () => {
  const { app, boss, make, staff, bal } = await shop();
  const a = await make('عطر', { stock: 10, w: W1, cost: 15 });
  const acc = await staff('accountant');
  const s = rid(await boss.run('counts.start', { warehouse: W1, policy: 'live', scope: 'warehouse' }));
  // بيع 2 بين البدء والعدّ ⇒ المتوقع لحظة العدّ = 8
  must(await boss.run('stock.dispose', { warehouse: W1, kind: 'loss', lines: [{ variant: a, qty: 2 }], reason: 'خروج 1' }), 200);
  // العادّ يعدّ 7 ⇒ delta = 7 - 8 = -1
  must(await boss.run('counts.record', { session: s, lines: [{ variant: a, qty: 7 }] }), 200);
  // بيع 3 بين العدّ والاعتماد ⇒ الرصيد قبل الاعتماد = 5
  must(await boss.run('stock.dispose', { warehouse: W1, kind: 'loss', lines: [{ variant: a, qty: 3 }], reason: 'خروج 2' }), 200);
  // الاعتماد يطبّق delta = -1 على الرصيد الحالي (5) ⇒ 4
  must(await acc.run('counts.approve', { session: s }), 200);
  assert.deepEqual(await bal(a, W1), { q: 4, v: 60, r: 0, held: false });
  no500(app);
});

test('M8 بلا تجويع: 100 حركة متزامنة + بدء جرد + اعتماده خلال lock_timeout بلا 500', async () => {
  const { app, boss, make, staff } = await shop();
  const a = await make('ماء', { stock: 500, w: W1, cost: 2 });
  const acc = await staff('accountant');
  const moves = Array.from({ length: 100 }, () => boss.run('stock.dispose', { warehouse: W1, kind: 'loss', lines: [{ variant: a, qty: 1 }], reason: 'حركة' }));
  const startPromise = boss.run('counts.start', { warehouse: W1, policy: 'live', scope: 'warehouse' });
  const [startRes, ...moveRes] = await Promise.all([startPromise, ...moves]);
  assert.equal(startRes.status, 200);
  assert.ok(moveRes.every((r) => r.status === 200 || r.status === 409));
  const s = startRes.body.result.id;
  must(await boss.run('counts.record', { session: s, lines: [{ variant: a, qty: 400 }] }), 200);
  const more = Array.from({ length: 30 }, () => boss.run('stock.dispose', { warehouse: W1, kind: 'loss', lines: [{ variant: a, qty: 1 }], reason: 'حركة 2' }));
  const appPromise = acc.run('counts.approve', { session: s });
  const [appRes, ...moreRes] = await Promise.all([appPromise, ...more]);
  assert.equal(appRes.status, 200);
  assert.ok(moreRes.every((r) => r.status === 200 || r.status === 409));
  no500(app);
});

test('M9 جرد تحت المحجوز ⇒ 409، ثم الأمر نفسه مع release ينجح ذرياً، ولا يحرر مخزناً آخر', async () => {
  const { app, boss, make, staff, customer, bal } = await shop();
  const a = await make('جهاز', { stock: 5, w: W1, cost: 100 });
  must(await boss.run('stock.open', { warehouse: W2, lines: [{ variant: a, qty: 5, cost: 100 }] }), 200);
  const cu = await customer();
  const acc = await staff('accountant');
  const r1 = rid(await boss.run('reservations.reserve', { branch: B1, warehouse: W1, customer: cu, source: 'phone', lines: [{ variant: a, qty: 4 }] }));
  const r2 = rid(await boss.run('reservations.reserve', { branch: B2, warehouse: W2, customer: cu, source: 'phone', lines: [{ variant: a, qty: 2 }] }));
  const s = rid(await boss.run('counts.start', { warehouse: W1, policy: 'freeze', scope: 'warehouse' }));
  must(await boss.run('counts.record', { session: s, lines: [{ variant: a, qty: 2 }] }), 200);
  // نقص إلى 2 وتحت المحجوز (4) ⇒ 409
  must(await acc.run('counts.approve', { session: s }), 409);
  // محاولة تحرير حجز مخزن آخر ⇒ 404 ولا يتأثر r2
  must(await acc.run('counts.approve', { session: s, release: [r2] }), 404);
  assert.equal((await bal(a, W2)).r, 2);
  // تحرير r1 ذرياً مع الاعتماد ينجح
  must(await acc.run('counts.approve', { session: s, release: [r1] }), 200);
  assert.deepEqual(await bal(a, W1), { q: 2, v: 200, r: 0, held: false });
  assert.equal((await bal(a, W2)).r, 2);
  const ev = (await app.su.query("SELECT type, reason FROM app.reservation_events WHERE reservation_id = $1 ORDER BY id DESC LIMIT 1", [r1])).rows[0];
  assert.deepEqual(ev, { type: 'released', reason: 'count' });
  no500(app);
});

test('M10 جرد أعمى، وفائض بلا تكلفة 422 ومع costs ينجح، ونطاق lines يرفض غير المحدد', async () => {
  const { app, boss, make, staff, bal } = await shop();
  const a = await make('كتاب', { stock: 0 });
  const b = await make('قلم', { stock: 0 });
  const keeper = await staff('warehouse_keeper');
  const acc = await staff('accountant');
  const s = rid(await keeper.run('counts.start', { warehouse: W1, policy: 'freeze', scope: 'lines', variants: [a] }));
  // متغير خارج النطاق في scope='lines' ⇒ 422
  must(await keeper.run('counts.record', { session: s, lines: [{ variant: b, qty: 1 }] }), 422);
  must(await keeper.run('counts.record', { session: s, lines: [{ variant: a, qty: 3 }] }), 200);
  // جرد أعمى: العادّ يرى expected_qty وsnapshot_qty وdelta = null
  const blind = must(await keeper.get(`${P()}/counts/${s}`), 200).body.items[0];
  assert.deepEqual([blind.counted_qty, blind.expected_qty, blind.snapshot_qty, blind.delta], ['3.000', null, null, null]);
  // صاحب audit.approve يراها
  const full = must(await acc.get(`${P()}/counts/${s}`), 200).body.items[0];
  assert.deepEqual([full.counted_qty, full.expected_qty, full.snapshot_qty, full.delta], ['3.000', '0.000', '0.000', '3.000']);
  // فائض بلا تكلفة مرجعية ⇒ 422
  must(await acc.run('counts.approve', { session: s }), 422);
  // مع costs ينجح
  must(await acc.run('counts.approve', { session: s, costs: [{ variant: a, unit_cost: 7 }] }), 200);
  assert.deepEqual(await bal(a, W1), { q: 3, v: 21, r: 0, held: false });
  no500(app);
});

test('M11 حقن فشل بعد كل قفل في الاعتماد والإرسال والاستلام ⇒ لا أثر', async () => {
  const { app, boss, make, staff, bal } = await shop();
  const a = await make('سلك', { stock: 10, w: W1, cost: 5 });
  const mgr = await staff('branch_manager');
  const t = rid(await boss.run('transfers.create', { from: W1, to: W2, lines: [{ variant: a, qty: 4 }] }));
  await app.su.query(SABOTAGE);
  const failAfter = async (table, fn) => {
    await app.su.query(`CREATE TRIGGER t99_boom AFTER INSERT OR UPDATE ON app.${table} FOR EACH ROW EXECUTE FUNCTION public.boom()`);
    try {
      const r = await fn();
      assert.equal(r.status, 500);
    } finally {
      await app.su.query(`DROP TRIGGER t99_boom ON app.${table}`);
    }
  };
  await failAfter('stock_claims', () => mgr.run('transfers.approve', { transfer: t }));
  assert.deepEqual(await bal(a, W1), { q: 10, v: 50, r: 0, held: false });
  must(await mgr.run('transfers.approve', { transfer: t }), 200);
  await failAfter('stock_documents', () => boss.run('transfers.dispatch', { transfer: t }));
  assert.deepEqual(await bal(a, W1), { q: 10, v: 50, r: 4, held: false });
  assert.deepEqual(await bal(a, TR1), { q: 0, v: 0, r: 0, held: false });
  must(await boss.run('transfers.dispatch', { transfer: t }), 200);
  await failAfter('stock_documents', () => boss.run('transfers.receive', { transfer: t, lines: [{ line: 1, qty: 4 }] }));
  assert.deepEqual(await bal(a, TR1), { q: 4, v: 20, r: 0, held: false });
  assert.deepEqual(await bal(a, W2), { q: 0, v: 0, r: 0, held: false });
});

test('M12 النطاق: موظف مخزن آخر 403، الاستلام بصلاحية الوجهة فقط، وعزل شركتين', async () => {
  const { app, boss, make, staff } = await shop();
  const a = await make('مصباح', { stock: 10, w: W1, cost: 8 });
  const k1 = await staff('warehouse_keeper', { warehouse: W1 });
  const k2 = await staff('warehouse_keeper', { warehouse: W2 });
  const k3 = await staff('warehouse_keeper', { warehouse: W3 });
  const mgr1 = await staff('branch_manager', { warehouse: W1 });
  const otherCo = await staff('owner', {}, { company: 2 });
  const t = rid(await k1.run('transfers.create', { from: W1, to: W2, lines: [{ variant: a, qty: 3 }] }));
  // موظف W3 لا يرى ولا ينفذ
  must(await k3.run('transfers.dispatch', { transfer: t }), 403);
  must(await k3.get(`${P()}/transfers/${t}`), 404);
  assert.equal(must(await k3.get(`${P()}/transfers`), 200).body.items.length, 0);
  // اعتماد وإرسال
  must(await mgr1.run('transfers.approve', { transfer: t }), 200);
  must(await k1.run('transfers.dispatch', { transfer: t }), 200);
  // الاستلام بصلاحية المصدر (k1) ⇒ 403! بصلاحية الوجهة (k2) ⇒ 200
  must(await k1.run('transfers.receive', { transfer: t, lines: [{ line: 1, qty: 3 }] }), 403);
  must(await k2.run('transfers.receive', { transfer: t, lines: [{ line: 1, qty: 3 }] }), 200);
  // الجرد: k3 على W1 ⇒ 403
  const s = rid(await k1.run('counts.start', { warehouse: W1, policy: 'live', scope: 'warehouse' }));
  must(await k3.run('counts.record', { session: s, lines: [{ variant: a, qty: 7 }] }), 403);
  must(await k3.get(`${P()}/counts/${s}`), 404);
  assert.equal(must(await k3.get(`${P()}/counts`), 200).body.items.length, 0);
  // عزل شركتين
  must(await otherCo.get(`${P(1)}/transfers/${t}`), 403);
  must(await otherCo.get(`${P(2)}/transfers/${t}`), 404);
  no500(app);
});

test('M13 فحص الثوابت يكشف رصيد عبور مفسداً (session_replication_role=replica)', async () => {
  const { app, boss, make, staff, bal, drain } = await shop();
  const a = await make('بطارية', { stock: 5, w: W1, cost: 10 });
  const mgr = await staff('branch_manager');
  const t = rid(await boss.run('transfers.create', { from: W1, to: W2, lines: [{ variant: a, qty: 3 }] }));
  must(await mgr.run('transfers.approve', { transfer: t }), 200);
  must(await boss.run('transfers.dispatch', { transfer: t }), 200);
  // إفساد سطر التحويل ليخالف رصيد العبور (الحركات سليمة لكن العبور لا يطابق التحويل المرسل)
  await app.su.query('BEGIN');
  await app.su.query('SET LOCAL session_replication_role = replica');
  await app.su.query('UPDATE app.stock_transfer_lines SET received_qty = 1 WHERE transfer_id = $1', [t]);
  await app.su.query('COMMIT');
  await drain('stock.check');
  assert.equal((await bal(a, TR1)).held, true);
  const issues = (await app.su.query('SELECT count(*)::int AS n FROM app.stock_issues WHERE warehouse_id = $1', [TR1])).rows[0].n;
  assert.equal(issues, 1);
  no500(app);
});
