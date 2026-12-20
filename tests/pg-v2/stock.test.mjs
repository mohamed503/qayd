// دفتر المخزون (R4-02 §5: S1–S10؛ R2-02 §12: 2، 8، 12، 13، 14، 17، 18).
import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, ID, token, uid } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, SABOTAGE, v7 } from './ops-kit.mjs';

const C1 = ID.company(1);
const P = (n = 1) => `/companies/${ID.company(n)}`;
const W1 = ID.warehouse(1);
const W2 = ID.warehouse(1, 2);
const W3 = ID.warehouse(1, 3);

/** شركة 1 بمالك، ومنشئ متغيرات بسيطة، وقارئ رصيد. */
async function store() {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const make = async (name = 'صنف', { activity = ID.activity(1), kind = 'goods' } = {}) => {
    const id = must(await boss.run('catalog.create_product', { kind, name, unit: 'قطعة', activity, options: [], variants: [{ values: [] }] }), 200).body.result.id;
    return (await app.su.query('SELECT id FROM app.product_variants WHERE product_id = $1', [id])).rows[0].id;
  };
  const bal = async (variant, w = W1) => (await app.su.query(`SELECT on_hand::float8 AS q, value::float8 AS v, seq::int AS seq, held_at IS NOT NULL AS held
    FROM app.stock_balances WHERE warehouse_id = $1 AND variant_id = $2`, [w, variant])).rows[0];
  const doc = (r) => must(r, 200).body.result.id;
  return { app, boss, make, bal, doc };
}
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
const role = async (boss, key, permissions) => must(await boss.run('roles.create', { key, name: key, permissions, limits: [] }), 200).body.result.id;
const ledger = async (su) => {
  const out = {};
  for (const t of ['stock_balances', 'stock_movements', 'stock_documents', 'stock_issues', 'document_counters', 'operations', 'audit_events']) {
    out[t] = (await su.query(`SELECT md5(coalesce(string_agg(x::text, ',' ORDER BY x::text), '')) AS h FROM app.${t} x`)).rows[0].h;
  }
  return out;
};

test('S1 افتتاحي ثم تلف ثم تسويات: الكمية والقيمة والمتوسط والرقم والتدقيق، والإعادة بلا أثر', async () => {
  const { app, boss, make, bal, doc } = await store();
  const a = await make('قميص');
  const op = v7();
  const open = { warehouse: W1, lines: [{ variant: a, qty: 10, cost: 20 }] };
  const d1 = doc(await boss.run('stock.open', open, { op }));
  const again = must(await boss.run('stock.open', open, { op }), 200).body;
  assert.deepEqual([again.replayed, again.result.id], [true, d1]);
  assert.deepEqual(await bal(a), { q: 10, v: 200, seq: 1, held: false });
  doc(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: a, qty: 3 }], reason: 'كسر في النقل' }));
  assert.deepEqual(await bal(a), { q: 7, v: 140, seq: 2, held: false });
  doc(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: a, qty: 2 }], reason: 'وجدت في الرف' })); // بالمتوسط 20
  assert.deepEqual(await bal(a), { q: 9, v: 180, seq: 3, held: false });
  doc(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: a, qty: 1, cost: 29 }], reason: 'فاتورة متأخرة' }));
  assert.deepEqual(await bal(a), { q: 10, v: 209, seq: 4, held: false });
  const d5 = doc(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: a, qty: -4 }], reason: 'عجز عدّ' })); // round(209 × 4 ÷ 10) = 83.6
  assert.deepEqual(await bal(a), { q: 6, v: 125.4, seq: 5, held: false });
  // القائمة: كمية وقيمة ومتوسط
  const row = must(await boss.get(`${P()}/warehouses/${W1}/stock`), 200).body.items[0];
  assert.deepEqual([row.id, Number(row.on_hand), Number(row.value), Number(row.average), row.held, row.product_name], [a, 6, 125.4, 20.9, false, 'قميص']);
  // المستند: أرقام متتالية للفرع والسنة، والسطر بقيمته
  const r = must(await boss.get(`${P()}/stock-documents/${d5}`), 200).body;
  assert.deepEqual([r.type, r.no, r.reason, r.branch_id, r.reverses_id, r.reversed_by], ['adjustment', '5', 'عجز عدّ', ID.branch(1), null, null]);
  assert.deepEqual(r.lines, [{ line: 1, warehouse: W1, variant: a, qty: -4, onHandAfter: 6, seq: 5, value: -83.6, valueAfter: 125.4 }]);
  const nos = (await app.su.query('SELECT no::int FROM app.stock_documents ORDER BY posted_at, no')).rows.map((x) => x.no);
  assert.deepEqual(nos, [1, 2, 3, 4, 5]);
  const e = (await app.su.query("SELECT action, entity_type FROM app.audit_events WHERE entity_type = 'stock_document' ORDER BY id")).rows;
  assert.deepEqual(e.map((x) => x.action), ['stock_opened', 'stock_disposed', 'stock_adjusted', 'stock_adjusted', 'stock_adjusted']);
  assert.equal((await app.su.query('SELECT count(*)::int AS n FROM app.stock_movements')).rows[0].n, 5);
  assert.equal((await app.su.query('SELECT occurred_at IS NOT NULL AS ok FROM app.stock_documents WHERE id = $1', [d1])).rows[0].ok, true);
  no500(app);
});

test('S2 لا سالب، التكلفة المطلوبة، الافتتاحي مرة، والمدخلات', async () => {
  const { app, boss, make, bal, doc } = await store();
  const [a, b, s] = [await make('أ'), await make('ب'), await make('تقصير', { kind: 'service' })];
  doc(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: a, qty: 6, cost: 2.5 }] }));
  const x = must(await boss.run('stock.dispose', { warehouse: W1, kind: 'loss', lines: [{ variant: a, qty: 7 }], reason: 'سرقة' }), 409).body;
  assert.equal(x.error, 'STATE_CONFLICT');
  assert.deepEqual(await bal(a), { q: 6, v: 15, seq: 1, held: false });
  // الافتتاحي أول حركة فقط، وسطر مرفوض يرد المستند كله
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: b, qty: 1, cost: 1 }, { variant: a, qty: 1, cost: 1 }] }), 409);
  assert.equal(await bal(b), undefined);
  // زيادة بلا رصيد ولا تكلفة مرجعية ⇒ 422 cost؛ ثم بالمرجعية
  assert.equal(must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: b, qty: 5 }], reason: 'فائض' }), 422).body.field, 'cost');
  must(await boss.run('catalog.set_reference_cost', { variant: b, cost: 12, source: 'آخر فاتورة' }), 200);
  doc(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: b, qty: 5 }], reason: 'فائض' }));
  assert.deepEqual(await bal(b), { q: 5, v: 60, seq: 1, held: false });
  // آخر قطعة تأخذ الباقي: 3 أثلاث لا تترك قيمة بلا كمية
  doc(await boss.run('stock.open', { warehouse: W3, lines: [{ variant: a, qty: 3, cost: 3.333 }] }));
  for (let i = 0; i < 3; i++) doc(await boss.run('stock.dispose', { warehouse: W3, kind: 'damage', lines: [{ variant: a, qty: 1 }], reason: 'تلف' }));
  assert.deepEqual(await bal(a, W3), { q: 0, v: 0, seq: 4, held: false });
  // مدخلات: خدمة، تكرار متغير، تكلفة للنقص، بلا سبب، صفر، متغير غير موجود، مخزن غير موجود
  must(await boss.run('stock.open', { warehouse: W2, lines: [{ variant: s, qty: 1, cost: 1 }] }), 422);
  must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: a, qty: 1 }, { variant: a, qty: 1 }], reason: 'تكرار' }), 422);
  must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: a, qty: -1, cost: 3 }], reason: 'تكلفة للنقص' }), 422);
  must(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: a, qty: 1 }] }), 422);
  must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: a, qty: 0 }], reason: 'صفر' }), 422);
  must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: a, qty: 1.0005 }], reason: 'منازل' }), 422);
  must(await boss.run('stock.open', { warehouse: W1, lines: [] }), 422);
  must(await boss.run('stock.open', { warehouse: W2, lines: [{ variant: uid(77), qty: 1, cost: 1 }] }), 404);
  must(await boss.run('stock.open', { warehouse: uid(78), lines: [{ variant: a, qty: 1, cost: 1 }] }), 404);
  // متغير معطل: لا وارد، والصادر مسموح
  must(await boss.run('catalog.update_product', { product: (await app.su.query('SELECT product_id FROM app.product_variants WHERE id = $1', [a])).rows[0].product_id, name: 'أ', status: 'inactive' }, { expected: 1 }), 200);
  must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: a, qty: 1 }], reason: 'وارد لمعطل' }), 409);
  doc(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: a, qty: 6 }], reason: 'تصفية' }));
  assert.deepEqual(await bal(a), { q: 0, v: 0, seq: 2, held: false });
  no500(app);
});

test('S3 العكس: مرة واحدة ولو متزامناً، لا عكس للعكس، وعكس ما استُهلك مرفوض', async () => {
  const { app, boss, make, bal, doc } = await store();
  const [a, b] = [await make('أ'), await make('ب')];
  doc(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: a, qty: 10, cost: 5 }, { variant: b, qty: 5, cost: 10 }] }));
  const d2 = doc(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: a, qty: 4 }], reason: 'رطوبة' }));
  assert.deepEqual(await bal(a), { q: 6, v: 30, seq: 2, held: false });
  must(await boss.run('stock.reverse', { document: d2 }), 422); // السبب إلزامي
  const r2 = doc(await boss.run('stock.reverse', { document: d2, reason: 'سُجّل خطأ' }));
  assert.deepEqual(await bal(a), { q: 10, v: 50, seq: 3, held: false });
  assert.equal(must(await boss.get(`${P()}/stock-documents/${d2}`), 200).body.reversed_by, r2);
  const rr = must(await boss.get(`${P()}/stock-documents/${r2}`), 200).body;
  assert.deepEqual([rr.type, rr.reverses_id, rr.lines[0].qty, rr.lines[0].value], ['damage', d2, 4, 20]);
  must(await boss.run('stock.reverse', { document: d2, reason: 'مرة ثانية' }), 409);
  must(await boss.run('stock.reverse', { document: r2, reason: 'عكس العكس' }), 409);
  // خمسة متزامنة ⇒ واحد
  const d3 = doc(await boss.run('stock.dispose', { warehouse: W1, kind: 'loss', lines: [{ variant: a, qty: 1 }], reason: 'فقد' }));
  const all = await Promise.all(Array.from({ length: 5 }, () => boss.run('stock.reverse', { document: d3, reason: 'وُجدت' })));
  assert.deepEqual(all.map((x) => x.status).sort(), [200, 409, 409, 409, 409]);
  assert.deepEqual(await bal(a), { q: 10, v: 50, seq: 5, held: false });
  // افتتاحي ب استُهلك منه ⇒ عكسه يُرفض بلا أثر
  const ob = (await app.su.query("SELECT id FROM app.stock_documents WHERE type = 'opening'")).rows[0].id;
  doc(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: b, qty: 2 }], reason: 'كسر' }));
  must(await boss.run('stock.reverse', { document: ob, reason: 'افتتاحي خطأ' }), 409);
  assert.deepEqual(await bal(b), { q: 3, v: 30, seq: 2, held: false });
  must(await boss.run('stock.reverse', { document: uid(79), reason: 'غير موجود' }), 404);
  // عكس بقيمة صريحة يصفّر الكمية والقيمة مختلفة: الباقي يُؤخذ كله (لا قيمة بلا كمية)
  const c = await make('ج');
  const oc = doc(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: c, qty: 10, cost: 5 }] }));
  doc(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: c, qty: 4 }], reason: 'كسر' }));
  doc(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: c, qty: 4, cost: 10 }], reason: 'وارد متأخر' }));
  assert.deepEqual(await bal(c), { q: 10, v: 70, seq: 3, held: false });
  const rc = doc(await boss.run('stock.reverse', { document: oc, reason: 'افتتاحي خطأ' }));
  assert.deepEqual(await bal(c), { q: 0, v: 0, seq: 4, held: false });
  assert.equal(must(await boss.get(`${P()}/stock-documents/${rc}`), 200).body.lines[0].value, -70);
  no500(app);
});

test('S4 مخزن واحد لا يتسلسل: متغيران متوازيان، والمتغير نفسه ينتظر، والقفل الحصري يوقف، و200 أمر بلا deadlock', async () => {
  const { app, boss, make, bal, doc } = await store();
  const vs = [];
  for (let i = 0; i < 20; i++) vs.push(await make(`ص${i}`));
  doc(await boss.run('stock.open', { warehouse: W1, lines: vs.map((variant) => ({ variant, qty: 100, cost: 1.5 })) }));
  const hold = await connect(app.name);
  await hold.query('BEGIN');
  await hold.query('SELECT 1 FROM app.stock_balances WHERE warehouse_id = $1 AND variant_id = $2 FOR UPDATE', [W1, vs[0]]);
  const t0 = Date.now();
  doc(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: vs[1], qty: 1 }], reason: 'متغير آخر' }));
  assert.ok(Date.now() - t0 < 1500, `other variant waited ${Date.now() - t0}ms`);
  assert.equal(must(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: vs[0], qty: 1 }], reason: 'المقفل' }), 409).body.error, 'LOCK_TIMEOUT');
  await hold.query('ROLLBACK');
  // قفل المخزن الحصري (بدء جرد R4-4) يوقف كل حركة فيه، ولا يمس مخزناً آخر
  await hold.query('BEGIN');
  await hold.query("SELECT pg_advisory_xact_lock(hashtextextended('stock:' || $1 || ':' || $2, 0))", [C1, W1]);
  assert.equal(must(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: vs[2], qty: 1 }], reason: 'أثناء الجرد' }), 409).body.error, 'LOCK_TIMEOUT');
  doc(await boss.run('stock.open', { warehouse: W3, lines: [{ variant: vs[2], qty: 1, cost: 1 }] }));
  await hold.query('ROLLBACK');
  // حركة أخرى قائمة في المخزن (قفل مشترك) لا توقف حركة جديدة فيه
  await hold.query('BEGIN');
  await hold.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('stock:' || $1 || ':' || $2, 0))", [C1, W1]);
  const t1 = Date.now();
  doc(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: vs[3], qty: 1 }], reason: 'مع حركة قائمة' }));
  assert.ok(Date.now() - t1 < 1500, `shared lock waited ${Date.now() - t1}ms`);
  await hold.query('ROLLBACK');
  // 200 متزامنة على 20 متغيراً، بعضها بسطرين بترتيب معكوس
  const jobs = Array.from({ length: 200 }, (_, i) => {
    const [x, y] = [vs[i % 20], vs[(i * 7 + 3) % 20]];
    const lines = i % 4 === 0 && x !== y ? (i % 8 === 0 ? [{ variant: x, qty: 1 }, { variant: y, qty: 1 }] : [{ variant: y, qty: 1 }, { variant: x, qty: 1 }]) : [{ variant: x, qty: 1 }];
    return boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines, reason: 'حمل' });
  });
  const res = await Promise.all(jobs);
  assert.deepEqual([...new Set(res.map((x) => x.status))], [200]);
  const used = new Map();
  res.forEach((_, i) => {
    const [x, y] = [vs[i % 20], vs[(i * 7 + 3) % 20]];
    for (const v of i % 4 === 0 && x !== y ? [x, y] : [x]) used.set(v, (used.get(v) ?? 0) + 1);
  });
  for (const [i, v] of vs.entries()) {
    const out = (used.get(v) ?? 0) + (i === 1 || i === 3 ? 1 : 0);
    const b = await bal(v);
    assert.equal(b.q, 100 - out, `variant ${i}`);
    assert.equal(b.v, Math.round((100 - out) * 1.5 * 1000) / 1000, `variant ${i} value`);
  }
  no500(app);
});

test('S5 عشرة آلاف حركة عشوائية: القيمة = مجموع الحركات، والمتوسط لا ينجرف، والصفر = صفر', async () => {
  const { app, boss, make } = await store();
  for (let i = 0; i < 5; i++) await make(`ع${i}`);
  await app.su.query('BEGIN');
  await app.su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
  await app.su.query(`DO $$
  DECLARE
    vs uuid[] := (SELECT array_agg(id ORDER BY id) FROM app.product_variants);
    ws uuid[] := ARRAY['${W1}', '${W3}']::uuid[];
    w uuid; v uuid; h numeric; q numeric; d uuid;
  BEGIN
    PERFORM setseed(0.42);
    FOR i IN 1 .. 10000 LOOP
      w := ws[1 + floor(random() * 2)::int];
      v := vs[1 + floor(random() * cardinality(vs))::int];
      h := coalesce((SELECT s.on_hand FROM app.stock_balances s WHERE s.warehouse_id = w AND s.variant_id = v), 0);
      d := app_private.new_id();
      IF h > 0 AND random() < 0.55 THEN
        q := -CASE WHEN random() < 0.15 THEN h ELSE least(h, (1 + floor(random() * 20)) / 4.0) END; -- أحياناً كل الموجود
        PERFORM app_private.stock_apply(d, 'adjustment', false, jsonb_build_array(jsonb_build_object('warehouse', w, 'variant', v, 'qty', q)));
      ELSE
        q := (1 + floor(random() * 40)) / 4.0;
        PERFORM app_private.stock_apply(d, 'adjustment', false, jsonb_build_array(jsonb_build_object('warehouse', w, 'variant', v, 'qty', q,
          'value', round(q * (10 + random() * 10)::numeric, 3))));
      END IF;
      INSERT INTO app.stock_documents (company_id, id, type, branch_id, year, no, occurred_at, actor_id, operation_id)
      VALUES (app.company_id(), d, 'adjustment', '${ID.branch(1)}', 2000, i, now(), app.user_id(), app_private.new_id());
    END LOOP;
  END $$`);
  await app.su.query('COMMIT');
  const q = async (sql) => (await app.su.query(sql)).rows[0];
  assert.equal((await q('SELECT count(*)::int AS n FROM app.stock_movements')).n, 10000);
  // الرصيد = مجموع حركاته = آخر حركة، لكل رصيد
  assert.equal((await q(`SELECT count(*)::int AS n FROM app.stock_balances s, LATERAL (SELECT sum(m.qty_delta) AS q, sum(m.value_delta) AS v, count(*) AS c
    FROM app.stock_movements m WHERE m.warehouse_id = s.warehouse_id AND m.variant_id = s.variant_id) x WHERE x.q <> s.on_hand OR x.v <> s.value OR x.c <> s.seq`)).n, 0);
  // التكلفة بين 10 و20 لكل وحدة واردة: المتوسط لا يخرج منها إلا بتقريب
  const avg = await q('SELECT min(value / on_hand)::float8 AS lo, max(value / on_hand)::float8 AS hi, count(*)::int AS n FROM app.stock_balances WHERE on_hand > 0');
  assert.ok(avg.n > 0 && avg.lo >= 9.99 && avg.hi <= 20.01, JSON.stringify(avg));
  assert.equal((await q('SELECT count(*)::int AS n FROM app.stock_movements WHERE on_hand_after = 0 AND value_after <> 0')).n, 0);
  assert.ok((await q('SELECT count(*)::int AS n FROM app.stock_movements WHERE on_hand_after = 0')).n > 10, 'reached zero often');
  // كل صادر بالمتوسط: انحرافه عن متوسط ما قبله ≤ نصف وحدة تقريب للسطر
  assert.equal((await q(`SELECT count(*)::int AS n FROM app.stock_movements m JOIN app.stock_movements p
    ON p.company_id = m.company_id AND p.warehouse_id = m.warehouse_id AND p.variant_id = m.variant_id AND p.seq = m.seq - 1
    WHERE m.qty_delta < 0 AND m.on_hand_after > 0 AND abs(m.value_delta - p.value_after * m.qty_delta / p.on_hand_after) > 0.0005`)).n, 0);
  assert.equal((await q("SELECT app.worker_check_stock('{}') AS next")).next, null);
  assert.equal((await q('SELECT count(*)::int AS n FROM app.stock_issues')).n, 0);
  must(await boss.get(`${P()}/warehouses/${W1}/stock`), 200);
});

test('S6 فشل بعد كل مستوى قفل ⇒ لا أثر، ثم الأمر نفسه ينجح', async () => {
  const { app, boss, make, bal, doc } = await store();
  const a = await make('أ');
  doc(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: a, qty: 50, cost: 2 }] }));
  await app.su.query(SABOTAGE);
  const steps = [['app.stock_balances', 'BEFORE UPDATE'], ['app.stock_movements', 'AFTER INSERT'], ['app.stock_documents', 'AFTER INSERT'],
    ['app.document_counters', 'AFTER UPDATE'], ['app.audit_events', 'AFTER INSERT'], ['app.operations', 'AFTER UPDATE']];
  for (const [t, when] of steps) {
    const op = v7();
    const before = await ledger(app.su);
    await app.su.query(`CREATE TRIGGER zz_sab ${when} ON ${t} FOR EACH ROW EXECUTE FUNCTION public.boom()`);
    const body = { warehouse: W1, kind: 'damage', lines: [{ variant: a, qty: 1 }], reason: 'حقن' };
    assert.equal(must(await boss.run('stock.dispose', body, { op }), 500).body.error, 'INTERNAL', `${t} ${when}`);
    await app.su.query(`DROP TRIGGER zz_sab ON ${t}`);
    assert.deepEqual(await ledger(app.su), before, `${t} ${when}`);
    doc(await boss.run('stock.dispose', body, { op }));
  }
  assert.deepEqual(await bal(a), { q: 44, v: 88, seq: 7, held: false });
});

test('S7 إفساد رصيد وحركة: يكشفه الفحص بدفعات، ويوقف الكتابة على الرصيد وحده', async () => {
  const { app, boss, make, bal, doc } = await store();
  const [a, b, c] = [await make('أ'), await make('ب'), await make('ج')];
  doc(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: a, qty: 5, cost: 4 }, { variant: b, qty: 5, cost: 4 }, { variant: c, qty: 5, cost: 4 }] }));
  const run = async () => {
    await app.su.query("UPDATE app.jobs SET available_at = now() - interval '1 second' WHERE kind = 'stock.check'");
    await app.worker.drain();
    return (await app.su.query("SELECT cursor, last_code FROM app.jobs WHERE kind = 'stock.check'")).rows[0];
  };
  assert.deepEqual(await run(), { cursor: {}, last_code: null });
  assert.equal((await app.su.query('SELECT count(*)::int AS n FROM app.stock_issues')).rows[0].n, 0);
  await app.su.query('BEGIN; SET LOCAL session_replication_role = replica');
  await app.su.query('UPDATE app.stock_balances SET on_hand = on_hand + 1, value = value + 4 WHERE variant_id = $1', [a]);
  await app.su.query('UPDATE app.stock_movements SET qty_delta = qty_delta + 2 WHERE variant_id = $1', [b]);
  await app.su.query('COMMIT');
  assert.deepEqual(await run(), { cursor: {}, last_code: null });
  const issues = (await app.su.query('SELECT variant_id, on_hand::float8 AS q, ledger_on_hand::float8 AS lq FROM app.stock_issues ORDER BY ledger_on_hand')).rows;
  assert.deepEqual(issues.map((x) => [x.variant_id, x.q, x.lq]).sort(), [[a, 6, 5], [b, 5, 7]].sort());
  assert.deepEqual([(await bal(a)).held, (await bal(b)).held, (await bal(c)).held], [true, true, false]);
  for (const v of [a, b]) must(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: v, qty: 1 }], reason: 'بعد الإيقاف' }), 409);
  doc(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: c, qty: 1 }], reason: 'سليم' }));
  const items = must(await boss.get(`${P()}/warehouses/${W1}/stock`), 200).body.items;
  assert.deepEqual(items.filter((x) => x.held).map((x) => x.id).sort(), [a, b].sort());
  // الفحص التالي لا يكرر الإنذار، والإيقاف لا يُرفع بتعديل مباشر
  await run();
  assert.equal((await app.su.query('SELECT count(*)::int AS n FROM app.stock_issues')).rows[0].n, 2);
  await assert.rejects(app.su.query('UPDATE app.stock_balances SET held_at = NULL WHERE variant_id = $1', [a]), (e) => e.code === '23514');
  // الدفعات: مؤشر يعبر الشركات ثم يعود فارغاً
  await app.su.query('SET ROLE qayd_worker');
  try {
    assert.equal((await app.su.query("SELECT app.worker_check_stock('{}') AS next")).rows[0].next, null);
    const far = { c: 'ffffffff-ffff-7fff-bfff-ffffffffffff', w: C1, v: C1 };
    assert.equal((await app.su.query('SELECT app.worker_check_stock($1) AS next', [far])).rows[0].next, null);
  } finally {
    await app.su.query('RESET ROLE');
  }
});

test('S8 لا منفذ كتابة: qayd_app بلا امتياز، stock_apply بلا باب، والحراس تمنع المالك نفسه', async () => {
  const { app, boss, make, doc } = await store();
  const a = await make('أ');
  doc(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: a, qty: 5, cost: 1 }] }));
  const q = async (sql, p) => (await app.su.query(sql, p)).rows[0];
  for (const t of ['stock_balances', 'stock_movements', 'stock_documents', 'stock_issues', 'stock_movement_types']) {
    for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) {
      assert.equal((await q('SELECT has_table_privilege($1, $2, $3) AS ok', ['qayd_app', `app.${t}`, p])).ok, false, `${t} ${p}`);
    }
  }
  const fn = 'app_private.stock_apply(uuid, text, boolean, jsonb)';
  assert.equal((await q("SELECT has_schema_privilege('qayd_app', 'app_private', 'USAGE') AND has_function_privilege('qayd_app', $1, 'EXECUTE') AS ok", [fn])).ok, false);
  assert.equal((await q("SELECT has_function_privilege('qayd_worker', $1, 'EXECUTE') AND has_schema_privilege('qayd_worker', 'app_private', 'USAGE') AS ok", [fn])).ok, false);
  const no = (sql, p) => assert.rejects(app.su.query(sql, p), (e) => ['23514', '23001'].includes(e.code) || /forbid|not allowed|cannot/i.test(e.message), sql);
  await assert.rejects(app.su.query('UPDATE app.stock_balances SET on_hand = 9, value = 9 WHERE variant_id = $1', [a]), (e) => e.code === '23514');
  await assert.rejects(app.su.query('UPDATE app.stock_balances SET seq = seq + 1 WHERE variant_id = $1', [a]), (e) => e.code === '23514');
  await assert.rejects(app.su.query(`INSERT INTO app.stock_balances (company_id, warehouse_id, variant_id, on_hand, value) VALUES ($1, $2, $3, 5, 5)`, [C1, W3, a]), (e) => e.code === '23514');
  await assert.rejects(app.su.query(`INSERT INTO app.stock_movements (company_id, warehouse_id, variant_id, seq, document_id, line_no, qty_delta, value_delta, on_hand_after, value_after)
    SELECT company_id, warehouse_id, variant_id, 5, $2, 1, 1, 1, 6, 6 FROM app.stock_balances WHERE variant_id = $1`, [a, uid(80)]), (e) => e.code === '23514');
  await no('UPDATE app.stock_movements SET qty_delta = 4 WHERE variant_id = $1', [a]);
  await no('DELETE FROM app.stock_movements WHERE variant_id = $1', [a]);
  await no('DELETE FROM app.stock_documents');
  await no('DELETE FROM app.stock_balances');
  await no('TRUNCATE app.stock_movements CASCADE');
  await no("UPDATE app.stock_documents SET reason = 'تعديل'");
  assert.equal((await q('SELECT on_hand::float8 AS n FROM app.stock_balances WHERE variant_id = $1', [a])).n, 5);
});

test('S9 النطاق: المخزن ونشاط المنتج، التلف صلاحية منفصلة، القيمة لمن يملك التسوية، وعزل الشركات', async () => {
  const { app, boss, make, bal, doc } = await store();
  const [a, b] = [await make('أ'), await make('ب', { activity: ID.activity(1, 2) })];
  const d = doc(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: a, qty: 8, cost: 3 }, { variant: b, qty: 8, cost: 3 }] }));
  doc(await boss.run('stock.open', { warehouse: W2, lines: [{ variant: a, qty: 1, cost: 1 }] }));
  // أمين مخزن 1: تسوية وعرض فيه فقط، بلا تلف
  const keeper = await person(app, null);
  await app.grant(keeper.id, 1, await role(boss, 'stock_w', ['inventory.view', 'inventory.adjust']), { warehouse: W1 });
  doc(await keeper.run('stock.adjust', { warehouse: W1, lines: [{ variant: a, qty: 1 }], reason: 'عدّ' }));
  must(await keeper.run('stock.adjust', { warehouse: W2, lines: [{ variant: a, qty: 1 }], reason: 'ليس مخزني' }), 403);
  must(await keeper.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: a, qty: 1 }], reason: 'تلف' }), 403);
  assert.equal(must(await keeper.get(`${P()}/warehouses/${W1}/stock`), 200).body.items.length, 2);
  assert.equal(must(await keeper.get(`${P()}/warehouses/${W2}/stock`), 200).body.items.length, 0);
  // مختص تلف في مخزن 1
  const disposer = await person(app, null);
  await app.grant(disposer.id, 1, await role(boss, 'stock_d', ['inventory.dispose']), { warehouse: W1 });
  doc(await disposer.run('stock.dispose', { warehouse: W1, kind: 'loss', lines: [{ variant: a, qty: 1 }], reason: 'فقد' }));
  must(await disposer.run('stock.adjust', { warehouse: W1, lines: [{ variant: a, qty: 1 }], reason: 'عدّ' }), 403);
  must(await disposer.run('stock.reverse', { document: d, reason: 'ليس لي' }), 403);
  // بنشاط 1 فقط: صنف نشاط 2 لا يُمس ولا يظهر، ومستند يجمعهما لا يُقرأ
  const lead = await person(app, null);
  await app.grant(lead.id, 1, await role(boss, 'stock_a', ['inventory.view', 'inventory.adjust']), { activity: ID.activity(1) });
  doc(await lead.run('stock.adjust', { warehouse: W1, lines: [{ variant: a, qty: -1 }], reason: 'عدّ' }));
  must(await lead.run('stock.adjust', { warehouse: W1, lines: [{ variant: b, qty: -1 }], reason: 'عدّ' }), 403);
  must(await lead.run('stock.adjust', { warehouse: W1, lines: [{ variant: a, qty: -1 }, { variant: b, qty: -1 }], reason: 'عدّ' }), 403);
  assert.deepEqual(must(await lead.get(`${P()}/warehouses/${W1}/stock`), 200).body.items.map((x) => x.id), [a]);
  must(await lead.get(`${P()}/stock-documents/${d}`), 404);
  // الكاشير يرى الكمية بلا قيمة، ولا يكتب
  const cashier = await person(app, 'cashier', { scope: { branch: ID.branch(1) } });
  const seen = must(await cashier.get(`${P()}/warehouses/${W1}/stock`), 200).body.items;
  assert.deepEqual(seen.map((x) => [Number(x.on_hand), x.value, x.average]).sort(), [[7, null, null], [8, null, null]]);
  assert.equal(must(await cashier.get(`${P()}/stock-documents/${d}`), 200).body.lines.every((l) => !('value' in l)), true);
  for (const [type, payload] of [['stock.open', { warehouse: W1, lines: [{ variant: a, qty: 1, cost: 1 }] }], ['stock.reverse', { document: d, reason: 'كاشير' }]]) {
    assert.equal((await cashier.run(type, payload)).status, 403, type);
  }
  // شركة أخرى
  const other = await person(app, 'owner', { n: 2, mfa: true });
  must(await other.get(`${P(2)}/stock-documents/${d}`), 404);
  must(await other.get(`${P()}/stock-documents/${d}`), 403);
  must(await other.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: a, qty: 1 }], reason: 'غريب' }, { company: ID.company(2) }), 404);
  assert.deepEqual(await bal(a), { q: 7, v: 21, seq: 4, held: false });
  no500(app);
});

test('S10 قائمة الأنواع واحدة تغطي R2-02 (F40)، وبطاقة الصنف من المفتاح نفسه', async () => {
  const { app, make } = await store();
  const keys = (await app.su.query('SELECT key, manual FROM app.stock_movement_types ORDER BY key')).rows;
  const r202 = 'opening, purchase_receipt, purchase_return, sale, sale_return, transfer_out, transfer_in, transfer_dispatch, transfer_receive, handover, courier_return, courier_delivery, count_adjust, damage, loss, production_out, production_in, repair_consume, repair_return'.split(', ');
  const r204b = ['production_consume', 'production_output', 'coproduct', 'byproduct', 'custody', 'cost_adjust']; // R6-4B: + cost_adjust (آلي)
  assert.deepEqual(keys.map((x) => x.key).sort(), [...r202, ...r204b, 'adjustment', 'quarantine_release', 'courier_loss'].sort()); // R6-8: + courier_loss (فقد شحنة مع المندوب، آلي) · R6-7: + quarantine_release (تحرير مخزن الفحص، آلي)
  assert.deepEqual(keys.filter((x) => x.manual).map((x) => x.key), ['adjustment', 'damage', 'loss', 'opening']);
  // لا نوع حركة نصي في جدول آخر: المستند يشير إلى القائمة
  const fk = (await app.su.query(`SELECT conrelid::regclass::text AS t FROM pg_constraint WHERE contype = 'f' AND confrelid = 'app.stock_movement_types'::regclass`)).rows.map((x) => x.t);
  assert.deepEqual(fk.sort(), ['app.stock_documents', 'app.stock_posting_rules']); // R5-3: قاعدة ترحيل المخزون تشير إلى القائمة نفسها
  // بطاقة الصنف على 200 ألف حركة: مسح عكسي لمفتاح الرصيد
  const v = await make('بطاقة');
  await app.su.query('BEGIN; SET LOCAL session_replication_role = replica');
  await app.su.query(`INSERT INTO app.stock_balances (company_id, warehouse_id, variant_id) SELECT $1, w.id, $2 FROM app.warehouses w WHERE w.company_id = $1`, [C1, v]);
  await app.su.query(`INSERT INTO app.stock_movements (company_id, warehouse_id, variant_id, seq, document_id, line_no, qty_delta, value_delta, on_hand_after, value_after)
    SELECT $1, w.id, $2, g, gen_random_uuid(), 1, 1, 1, g, g FROM app.warehouses w, generate_series(1, 50000) g WHERE w.company_id = $1`, [C1, v]);
  await app.su.query('COMMIT');
  await app.su.query('ANALYZE app.stock_movements');
  const plan = (await app.su.query(`EXPLAIN (FORMAT JSON) SELECT * FROM app.stock_movements m WHERE m.company_id = $1 AND m.warehouse_id = $2 AND m.variant_id = $3
    ORDER BY m.seq DESC LIMIT 50`, [C1, W1, v])).rows[0]['QUERY PLAN'][0].Plan;
  const scan = JSON.stringify(plan);
  assert.match(scan, /"Index Name":"stock_movements_pkey"/);
  assert.match(scan, /"Scan Direction":"Backward"/);
  assert.doesNotMatch(scan, /"Node Type":"Sort"/);
});
