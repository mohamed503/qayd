// المخزون إلى الأستاذ (R5-03 §6–§7: القيود الذهبية S1–S7، والاختبارات P1–P11).
import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, fails, ID, token, uid } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, v7 } from './ops-kit.mjs';

const C1 = ID.company(1);
const C2 = ID.company(2);
const B1 = ID.branch(1);
const B2 = ID.branch(1, 2);
const W1 = ID.warehouse(1); // مبيعات B1
const W2 = ID.warehouse(1, 2); // مبيعات B2
const W3 = ID.warehouse(1, 3); // مركزي
const W4 = ID.warehouse(1, 4); // تالف
const TR1 = uid(5301); // عبور B1
const TR2 = uid(5302); // عبور B2
const Q1 = uid(5303); // حجر B1
const P = (n = 1) => `/companies/${ID.company(n)}`;
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
const rid = (r) => must(r, 200).body.result.id;
const n3 = (x) => (x === null || x === undefined ? null : Number(x));

async function shop() {
  const app = await startApp();
  await app.su.query(`INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) VALUES
    ('${TR1}', '${C1}', '${B1}', 'TR1', 'عبور فرع 1', 'transit'),
    ('${TR2}', '${C1}', '${B2}', 'TR2', 'عبور فرع 2', 'transit'),
    ('${Q1}', '${C1}', '${B1}', 'Q1', 'حجر فرع 1', 'quarantine')`);
  const boss = await person(app, 'owner', { mfa: true });
  const make = async (name = 'صنف', { stock = 0, w = W1, cost = 12 } = {}) => {
    const id = rid(await boss.run('catalog.create_product', { kind: 'goods', name, unit: 'قطعة', activity: ID.activity(1), price: 25, options: [], variants: [{ values: [] }] }));
    const v = (await app.su.query('SELECT id FROM app.product_variants WHERE product_id = $1', [id])).rows[0].id;
    if (stock) must(await boss.run('stock.open', { warehouse: w, lines: [{ variant: v, qty: stock, cost }] }), 200);
    return v;
  };
  const staff = (role, scope = {}) => person(app, role, { scope, mfa: true });
  const su = app.su;
  // قيود مستند: [[الحساب، المبلغ، المخزن]] بترتيب السطور، لكل قيد بترتيبه
  const entries = async (doc) => {
    const hs = (await su.query("SELECT id, kind, event_key, reverses_id, entry_date::text AS date, branch_id FROM app.journal_entries WHERE company_id = $1 AND source_type = 'stock_document' AND source_id = $2 ORDER BY entry_seq, id", [C1, doc])).rows;
    for (const h of hs) {
      h.lines = (await su.query(`SELECT a.code, l.amount, l.warehouse_id FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
        WHERE l.company_id = $1 AND l.entry_id = $2 ORDER BY l.line_no`, [C1, h.id])).rows.map((r) => [r.code, n3(r.amount), r.warehouse_id]);
    }
    return hs;
  };
  const docValue = async (doc) => (await su.query('SELECT coalesce(sum(value_delta), 0)::numeric AS s, coalesce(sum(value_delta) FILTER (WHERE value_delta > 0), 0)::numeric AS g FROM app.stock_movements WHERE document_id = $1', [doc])).rows[0];
  const lastDoc = async (type) => (await su.query('SELECT id FROM app.stock_documents WHERE company_id = $1 AND type = $2 ORDER BY posted_at DESC, id DESC LIMIT 1', [C1, type])).rows[0].id;
  const balance = async (code, w) => n3((await su.query(`SELECT coalesce(sum(l.amount), 0) AS s FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
    WHERE l.company_id = $1 AND a.code = $2 AND ($3::uuid IS NULL OR l.warehouse_id = $3)`, [C1, code, w ?? null])).rows[0].s);
  return { app, su, boss, make, staff, entries, docValue, lastDoc, balance };
}

// ثابت DEC-09: لكل مخزن قيمة أرصدته = مجموع سطور حسابات المخزون بمخزنه؛ ولكل مخزن حساب مخزون واحد، ولكل حساب: Σ قيمة مخازنه = رصيده
async function dec09(su, company = C1) {
  const bad = (await su.query(`WITH s AS (SELECT warehouse_id AS w, sum(value) AS v FROM app.stock_balances WHERE company_id = $1 GROUP BY 1),
    j AS (SELECT l.warehouse_id AS w, sum(l.amount) AS v FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
          WHERE l.company_id = $1 AND a.control_kind = 'inventory' GROUP BY 1)
    SELECT coalesce(s.w, j.w) AS w, coalesce(s.v, 0)::text AS stock, coalesce(j.v, 0)::text AS ledger FROM s FULL JOIN j ON j.w = s.w
    WHERE coalesce(s.v, 0) <> coalesce(j.v, 0)`, [company])).rows;
  assert.deepEqual(bad, [], 'كل مخزن = حسابه');
  const multi = (await su.query(`SELECT l.warehouse_id FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
    WHERE l.company_id = $1 AND a.control_kind = 'inventory' GROUP BY 1 HAVING count(DISTINCT l.account_id) > 1`, [company])).rows;
  assert.deepEqual(multi, [], 'لكل مخزن حساب مخزون واحد');
  const acc = (await su.query(`WITH wa AS (SELECT DISTINCT l.warehouse_id AS w, l.account_id AS a FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
          WHERE l.company_id = $1 AND a.control_kind = 'inventory')
    SELECT wa.a, (SELECT coalesce(sum(l.amount), 0) FROM app.journal_lines l WHERE l.company_id = $1 AND l.account_id = wa.a)::text AS ledger,
      sum(coalesce((SELECT sum(b.value) FROM app.stock_balances b WHERE b.company_id = $1 AND b.warehouse_id = wa.w), 0))::text AS stock
    FROM wa GROUP BY wa.a`, [company])).rows;
  for (const r of acc) assert.equal(Number(r.ledger), Number(r.stock), `حساب ${r.a}`);
}

/** معالج أمر مباشرة داخل معاملة بسياق u1 (مالك C1 وC2)، لرؤية DETAIL الذي لا يظهر في HTTP. */
async function direct(su, company, handler, payload) {
  await su.query('BEGIN');
  try {
    await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), company]);
    const r = await su.query(`SELECT app_private.${handler}($1, $2::jsonb, NULL) AS r`, [v7(), JSON.stringify(payload)]);
    await su.query('COMMIT');
    return r.rows[0].r;
  } catch (err) {
    await su.query('ROLLBACK');
    throw err;
  }
}

test('P1 (S1–S4) الافتتاحي والتسوية بقيدين والتلف والتحويل مع الفقد: الأرقام الذهبية، والمبلغ = Σ value_delta، وعبور 1121 = صفر', async () => {
  const { app, boss, make, staff, entries, docValue, lastDoc, balance, su } = await shop();
  // S1
  const a = await make('قميص');
  const s1 = rid(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: a, qty: 10, cost: 12 }] }));
  let e = await entries(s1);
  assert.equal(e.length, 1);
  assert.deepEqual(e[0].lines, [['1103001', 120, W1], ['3102002', -120, null]]);
  assert.equal(e[0].event_key, 'stock_opening');
  assert.equal(e[0].branch_id, B1);
  assert.equal(Number((await docValue(s1)).s), 120);
  // S2: زيادة 2 بتكلفة 12 (متغير) ونقص 1 (آخر) في مستند واحد ⇒ قيدان لا صافي
  const b = await make('بنطال', { stock: 10 });
  const s2 = rid(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: a, qty: 2, cost: 12 }, { variant: b, qty: -1 }], reason: 'تسوية' }));
  e = await entries(s2);
  assert.deepEqual(e.map((x) => [x.event_key, x.lines]), [
    ['stock_gain', [['1103001', 24, W1], ['4201001', -24, null]]],
    ['stock_loss', [['5101004', 12, null], ['1103001', -12, W1]]]]);
  const v2 = await docValue(s2);
  assert.deepEqual([Number(v2.g), Number(v2.g) - Number(v2.s)], [24, 12]);
  // S3
  const s3 = rid(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: a, qty: 1 }], reason: 'تلف' }));
  assert.deepEqual((await entries(s3)).map((x) => x.lines), [[['5101004', 12, null], ['1103001', -12, W1]]]);
  assert.equal(Number((await docValue(s3)).s), -12);
  // S4: تحويل 5 من W1 إلى W2 عبر TR1: إرسال، ثم استلام 4 وفقد 1
  const c = await make('حذاء', { stock: 10 });
  const mgr = await staff('branch_manager');
  const t = rid(await boss.run('transfers.create', { from: W1, to: W2, transit: TR1, lines: [{ variant: c, qty: 5 }] }));
  must(await mgr.run('transfers.approve', { transfer: t }), 200);
  must(await boss.run('transfers.dispatch', { transfer: t }), 200);
  const disp = await lastDoc('transfer_dispatch');
  e = await entries(disp);
  assert.deepEqual(e.map((x) => [x.event_key, x.lines]), [['stock_transfer_out', [['1103002', 60, TR1], ['1103001', -60, W1]]]]);
  must(await boss.run('transfers.receive', { transfer: t, lines: [{ line: 1, qty: 4 }], final: true, reason: 'ضاع في الطريق' }), 200);
  const rec = await lastDoc('transfer_receive');
  e = await entries(rec);
  assert.deepEqual(e.map((x) => [x.event_key, x.lines, x.branch_id]), [['stock_transfer_in', [['1103001', 48, W2], ['1103002', -48, TR1]], B2]]);
  const loss = await lastDoc('loss');
  assert.deepEqual((await entries(loss)).map((x) => [x.event_key, x.lines]), [['stock_loss', [['5101004', 12, null], ['1103002', -12, TR1]]]]);
  assert.equal(await balance('1103002', TR1), 0);
  assert.equal(await balance('1103002'), 0);
  await dec09(su);
  no500(app);
});

test('P1 (S5–S7) الجرد بقيدي زيادة ونقص، وعكس التلف، والتخفيض وعكسه وحده', async () => {
  const { app, boss, make, staff, entries, docValue, su } = await shop();
  const a = await make('أ', { stock: 10 });
  const c = await make('ج', { stock: 10 });
  const d = await make('د', { stock: 10 });
  // S5: جرد W1 يعتمد +1 (ج) و−2 (د)
  const acc = await staff('accountant');
  const s = rid(await boss.run('counts.start', { warehouse: W1, policy: 'freeze', scope: 'lines', variants: [c, d] }));
  must(await boss.run('counts.record', { session: s, lines: [{ variant: c, qty: 11 }, { variant: d, qty: 8 }] }), 200);
  must(await acc.run('counts.approve', { session: s }), 200);
  const cdoc = (await su.query("SELECT id FROM app.stock_documents WHERE company_id = $1 AND type = 'count_adjust'", [C1])).rows[0].id;
  const ce = await entries(cdoc);
  assert.deepEqual(ce.map((x) => [x.event_key, x.lines]), [
    ['stock_gain', [['1103001', 12, W1], ['4201001', -12, null]]],
    ['stock_loss', [['5101004', 24, null], ['1103001', -24, W1]]]]);
  const cv = await docValue(cdoc);
  assert.deepEqual([Number(cv.g), Number(cv.g) - Number(cv.s)], [12, 24]);
  // S6: عكس تلف قطعة
  const s3 = rid(await boss.run('stock.dispose', { warehouse: W1, kind: 'damage', lines: [{ variant: a, qty: 1 }], reason: 'تلف' }));
  const [orig] = await entries(s3);
  const s6 = rid(await boss.run('stock.reverse', { document: s3, reason: 'خطأ في التلف' }));
  const r6 = await entries(s6);
  assert.equal(r6.length, 1);
  assert.deepEqual([r6[0].kind, r6[0].reverses_id, r6[0].lines], ['reversal', orig.id, [['5101004', -12, null], ['1103001', 12, W1]]]);
  // عكس العكس ممنوع في المخزون نفسه (NOT_REVERSIBLE)، فلا قيد ثالث
  must(await boss.run('stock.reverse', { document: s6, reason: 'عكس العكس' }), 409);
  // S7: تخفيض 10، ثم عكس 4، ثم عكس 7 ⇒ 409 (الصافي 6)
  const wd = rid(await boss.run('stock.writedown', { warehouse: W1, variant: a, amount: 10, reason: 'هبوط السعر' }));
  const wdLines = async (id) => (await su.query(`SELECT a.code, l.amount, l.warehouse_id FROM app.inventory_writedowns w
    JOIN app.journal_lines l ON l.company_id = w.company_id AND l.entry_id = w.entry_id JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
    WHERE w.id = $1 ORDER BY l.line_no`, [id])).rows.map((r) => [r.code, n3(r.amount), r.warehouse_id]);
  assert.deepEqual(await wdLines(wd), [['5101003', 10, null], ['1103003', -10, null]]);
  const hdr = (await su.query('SELECT e.event_key, e.source_type, e.source_id FROM app.inventory_writedowns w JOIN app.journal_entries e ON e.company_id = w.company_id AND e.id = w.entry_id WHERE w.id = $1', [wd])).rows[0];
  assert.deepEqual(hdr, { event_key: 'stock_writedown', source_type: 'stock_writedown', source_id: wd });
  const wr = rid(await boss.run('stock.writedown_reverse', { warehouse: W1, variant: a, amount: 4, reason: 'تعافى السعر' }));
  assert.deepEqual(await wdLines(wr), [['1103003', 4, null], ['5101003', -4, null]]);
  assert.equal(must(await boss.run('stock.writedown_reverse', { warehouse: W1, variant: a, amount: 7, reason: 'أكثر من الصافي' }), 409).body.error, 'STATE_CONFLICT');
  const err = await fails(direct(su, C1, 'do_stock_writedown_reverse', { warehouse: W1, variant: a, amount: 7, reason: 'أكثر من الصافي' }), 'QDSTA');
  assert.equal(err.detail, 'WRITEDOWN_EXCEEDED');
  // التخفيض فوق (القيمة − الصافي) ⇒ 422 amount. قيمة أ في W1 = 10 × 12 = 120 (التلف عُكس)، والصافي 6 ⇒ الحد 114
  assert.equal(must(await boss.run('stock.writedown', { warehouse: W1, variant: a, amount: 114.001, reason: 'فوق القيمة' }), 422).body.field, 'amount');
  must(await boss.run('stock.writedown', { warehouse: W1, variant: a, amount: 114, reason: 'حتى القيمة' }), 200);
  // متغير بلا رصيد في المخزن ⇒ 422
  assert.equal(must(await boss.run('stock.writedown', { warehouse: W3, variant: a, amount: 1, reason: 'لا رصيد' }), 422).body.field, 'amount');
  // التخفيض لا يمس حسابات المخزون: الثابت قائم
  await dec09(su);
  // الجدول إدراج فقط
  await assert.rejects(su.query('UPDATE app.inventory_writedowns SET amount = 1 WHERE id = $1', [wd]));
  await assert.rejects(su.query('DELETE FROM app.inventory_writedowns WHERE id = $1', [wd]));
  no500(app);
});

test('P2 الذرية: بلا حساب لدور المخزون (شركة مستقلة) ⇒ NO_ACCOUNT_FOR_ROLE بلا حركة ولا رصيد ولا مستند ولا قيد', async () => {
  const { app, su } = await shop();
  const owner2 = await person(app, 'owner', { n: 2, mfa: true });
  const pid = rid(await owner2.run('catalog.create_product', { kind: 'goods', name: 'ق', unit: 'قطعة', activity: ID.activity(2), price: 5, options: [], variants: [{ values: [] }] }, { company: C2 }));
  const v = (await su.query('SELECT id FROM app.product_variants WHERE product_id = $1', [pid])).rows[0].id;
  await su.query('ALTER TABLE app.account_determination DISABLE TRIGGER t40_keep');
  await su.query("DELETE FROM app.account_determination WHERE company_id = $1 AND role = 'inventory'", [C2]);
  await su.query('ALTER TABLE app.account_determination ENABLE TRIGGER t40_keep');
  const body = { warehouse: ID.warehouse(2), lines: [{ variant: v, qty: 3, cost: 5 }] };
  assert.equal(must(await owner2.run('stock.open', body, { company: C2 }), 409).body.error, 'STATE_CONFLICT');
  const err = await fails(direct(su, C2, 'do_stock_open', body), 'QDSTA');
  assert.equal(err.detail, 'NO_ACCOUNT_FOR_ROLE');
  const count = async (t) => (await su.query(`SELECT count(*)::int AS n FROM app.${t} WHERE company_id = $1`, [C2])).rows[0].n;
  assert.deepEqual([await count('stock_movements'), await count('stock_balances'), await count('stock_documents'), await count('journal_entries')], [0, 0, 0, 0]);
  no500(app);
});

test('P3 الفترة المقفلة: مستند مخزون بتاريخها ⇒ 409 PERIOD_CLOSED ولا حركة', async () => {
  const { app, boss, make, su } = await shop();
  const a = await make('أ', { stock: 5 });
  const before = (await su.query('SELECT count(*)::int AS n FROM app.stock_movements WHERE company_id = $1', [C1])).rows[0].n;
  await su.query("UPDATE app.periods SET status = 'closed' WHERE company_id = $1 AND start_date <= (now() AT TIME ZONE 'Africa/Tripoli')::date AND end_date >= (now() AT TIME ZONE 'Africa/Tripoli')::date", [C1]);
  const body = { warehouse: W1, lines: [{ variant: a, qty: 1, cost: 12 }], reason: 'زيادة' };
  assert.equal(must(await boss.run('stock.adjust', body), 409).body.error, 'STATE_CONFLICT');
  const err = await fails(direct(su, C1, 'do_stock_adjust', body), 'QDSTA');
  assert.equal(err.detail, 'PERIOD_CLOSED');
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.stock_movements WHERE company_id = $1', [C1])).rows[0].n, before);
  no500(app);
});

test('P4–P5 ثابت DEC-09 بعد 10,000 حركة عشوائية على 4 مخازن بأنواع مختلفة، ولكل مستند ذي قيمة قيد ولكل قيد مستند', async () => {
  const { app, boss, make, staff, su } = await shop();
  const vs = [];
  for (let i = 0; i < 12; i += 1) vs.push(await make(`ص${i}`));
  for (const w of [W1, W3, W4]) must(await boss.run('stock.open', { warehouse: w, lines: vs.map((v) => ({ variant: v, qty: 500, cost: 10 + (vs.indexOf(v) % 5) })) }), 200);
  // تحويلات كاملة وجزئية مع فقد عبر TR1 (من W1 وW3 إلى W4 وبالعكس)، وجرد، وعكس: عبر الأوامر
  const mgr = await staff('branch_manager');
  const acc = await staff('accountant');
  let k = 0;
  for (const [from, to] of [[W1, W4], [W3, W1], [W4, W3], [W1, W3], [W3, W4], [W4, W1]]) {
    for (let r = 0; r < 4; r += 1) {
      k += 1;
      const lines = [0, 1, 2].map((j) => ({ variant: vs[(k + j * 5) % vs.length], qty: 3 + ((k + j) % 4) }));
      const t = rid(await boss.run('transfers.create', { from, to, transit: TR1, lines }));
      must(await mgr.run('transfers.approve', { transfer: t }), 200);
      must(await boss.run('transfers.dispatch', { transfer: t }), 200);
      const full = r % 2 === 0;
      must(await boss.run('transfers.receive', { transfer: t, lines: lines.map((l, j) => ({ line: j + 1, qty: full ? l.qty : l.qty - 1 })), final: true, ...(full ? {} : { reason: 'فقد جزئي' }) }), 200);
    }
  }
  for (const w of [W1, W3]) {
    const s = rid(await boss.run('counts.start', { warehouse: w, policy: 'freeze', scope: 'lines', variants: vs.slice(0, 4) }));
    const onHand = async (v) => Number((await su.query('SELECT on_hand FROM app.stock_balances WHERE warehouse_id = $1 AND variant_id = $2', [w, v])).rows[0].on_hand);
    const lines = [];
    for (const [j, v] of vs.slice(0, 4).entries()) lines.push({ variant: v, qty: (await onHand(v)) + [2, -3, 0.5, -1][j] });
    must(await boss.run('counts.record', { session: s, lines }), 200);
    must(await acc.run('counts.approve', { session: s }), 200);
  }
  // الكتلة: تسويات وتلف وفقد وعكس بالمعالجات نفسها داخل معاملة بسياق u1 حتى 10,000 حركة
  await su.query('BEGIN');
  await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
  await su.query(`DO $$
  DECLARE
    vs uuid[] := ARRAY[${vs.map((v) => `'${v}'`).join(',')}]::uuid[];
    ws uuid[] := ARRAY['${W1}', '${W3}', '${W4}', '${TR1}']::uuid[];
    w uuid; v uuid; h numeric; q numeric; ls jsonb; res jsonb; n integer := 0; docs uuid[] := '{}'; pick uuid;
  BEGIN
    PERFORM setseed(0.31);
    PERFORM set_config('app.op_reason', 'حركة عشوائية', true); -- السبب يمرره run_command للأوامر التي تطلبه
    WHILE (SELECT count(*) FROM app.stock_movements m WHERE m.company_id = app.company_id()) < 10000 LOOP
      n := n + 1;
      w := ws[1 + floor(random() * 4)::int];
      ls := '[]';
      FOR j IN 1 .. 1 + floor(random() * 6)::int LOOP
        v := vs[1 + floor(random() * cardinality(vs))::int];
        CONTINUE WHEN ls @> jsonb_build_array(jsonb_build_object('variant', v::text));
        h := coalesce((SELECT s.on_hand FROM app.stock_balances s WHERE s.warehouse_id = w AND s.variant_id = v), 0);
        IF h > 1 AND random() < 0.5 THEN
          q := -least(h, (1 + floor(random() * 12)) / 4.0);
          ls := ls || jsonb_build_array(jsonb_build_object('variant', v::text, 'qty', q));
        ELSE
          q := (1 + floor(random() * 40)) / 4.0;
          ls := ls || jsonb_build_array(jsonb_build_object('variant', v::text, 'qty', q, 'cost', round((8 + random() * 10)::numeric, 3)));
        END IF;
      END LOOP;
      IF random() < 0.15 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(ls) x WHERE (x ->> 'qty')::numeric > 0) THEN
        res := app_private.do_stock_dispose(gen_random_uuid(), jsonb_build_object('warehouse', w, 'kind', CASE WHEN random() < 0.5 THEN 'damage' ELSE 'loss' END,
          'lines', (SELECT jsonb_agg(jsonb_build_object('variant', x ->> 'variant', 'qty', -(x ->> 'qty')::numeric)) FROM jsonb_array_elements(ls) x)), NULL);
      ELSE
        res := app_private.do_stock_adjust(gen_random_uuid(), jsonb_build_object('warehouse', w, 'lines', ls), NULL);
      END IF;
      docs := docs || (res ->> 'id')::uuid;
      -- عكس عرضي لمستند سابق ما زال ممكناً (الكميات تكفي)
      IF n % 25 = 0 THEN
        pick := docs[1 + floor(random() * cardinality(docs))::int];
        BEGIN
          PERFORM app_private.do_stock_reverse(gen_random_uuid(), jsonb_build_object('document', pick), NULL);
        EXCEPTION WHEN SQLSTATE 'QDSTA' OR check_violation THEN NULL;
        END;
      END IF;
    END LOOP;
  END $$`);
  await su.query('COMMIT');
  const q1 = async (sql) => (await su.query(sql, [C1])).rows[0];
  assert.ok((await q1('SELECT count(*)::int AS n FROM app.stock_movements WHERE company_id = $1')).n >= 10000);
  assert.ok((await q1("SELECT count(*)::int AS n FROM app.stock_documents WHERE company_id = $1 AND reverses_id IS NOT NULL")).n > 5, 'reversals happened');
  assert.deepEqual((await su.query('SELECT array_agg(DISTINCT type ORDER BY type) AS t FROM app.stock_documents WHERE company_id = $1', [C1])).rows[0].t,
    ['adjustment', 'count_adjust', 'damage', 'loss', 'opening', 'transfer_dispatch', 'transfer_receive']);
  await dec09(su);
  // P5: كل مستند ذو قيمة له قيد مصدره هو، وكل قيد مصدره مستند له مستند موجود
  assert.equal((await q1(`SELECT count(*)::int AS n FROM app.stock_documents d
    WHERE d.company_id = $1 AND (d.reverses_id IS NOT NULL OR EXISTS (SELECT 1 FROM app.stock_posting_rules r WHERE r.stock_type = d.type))
      AND EXISTS (SELECT 1 FROM app.stock_movements m WHERE m.company_id = d.company_id AND m.document_id = d.id AND m.value_delta <> 0)
      AND NOT EXISTS (SELECT 1 FROM app.journal_entries e WHERE e.company_id = d.company_id AND e.source_type = 'stock_document' AND e.source_id = d.id)`)).n, 0);
  assert.equal((await q1(`SELECT count(*)::int AS n FROM app.journal_entries e WHERE e.company_id = $1 AND e.source_type = 'stock_document'
      AND NOT EXISTS (SELECT 1 FROM app.stock_documents d WHERE d.company_id = e.company_id AND d.id = e.source_id)`)).n, 0);
  no500(app);
});

test('P6 مستند قيمته صفر ⇒ بلا قيد', async () => {
  const { app, boss, make, entries } = await shop();
  const a = await make('أ', { stock: 5 });
  const d = rid(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: a, qty: 1, cost: 0 }], reason: 'هدية بلا تكلفة' }));
  assert.deepEqual(await entries(d), []);
  no500(app);
});

test('P7 حساب مخزون خاص بنوع المخزن (quarantine ← 1104003)، والثابت قائم', async () => {
  const { app, boss, make, entries, su } = await shop();
  const parent = (await su.query("SELECT id FROM app.accounts WHERE company_id = $1 AND code = '1104'", [C1])).rows[0].id; // R6-1: تحت مجموعة المخزون، الرقم من العدّاد
  const q = rid(await boss.run('accounts.create', { name: 'مخزون محجور', parent, posting: true, control: 'inventory' }));
  must(await boss.run('accounting.map_role', { role: 'inventory', account: q, warehouse_kind: 'quarantine', valid_from: '2000-01-01' }), 200);
  const a = await make('أ', { stock: 4 });
  const d = rid(await boss.run('stock.open', { warehouse: Q1, lines: [{ variant: a, qty: 3, cost: 7 }] }));
  assert.deepEqual((await entries(d)).map((x) => x.lines), [[['1104003', 21, Q1], ['3102002', -21, null]]]);
  must(await boss.run('stock.dispose', { warehouse: Q1, kind: 'loss', lines: [{ variant: a, qty: 1 }], reason: 'فقد' }), 200);
  await dec09(su);
  no500(app);
});

test('P8 عكس مستند تسوية له قيدان ⇒ قيدا عكس، والأرصدة كما قبل المستند', async () => {
  const { app, boss, make, entries, balance, su } = await shop();
  const a = await make('أ', { stock: 10 });
  const b = await make('ب', { stock: 10 });
  const snap = async () => [await balance('1103001', W1), await balance('4201001'), await balance('5101004'),
    Number((await su.query('SELECT sum(value) AS v FROM app.stock_balances WHERE warehouse_id = $1', [W1])).rows[0].v)];
  const before = await snap();
  const d = rid(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: a, qty: 3, cost: 12 }, { variant: b, qty: -2 }], reason: 'تسوية' }));
  const orig = await entries(d);
  assert.equal(orig.length, 2);
  const r = rid(await boss.run('stock.reverse', { document: d, reason: 'تسوية خاطئة' }));
  const rev = await entries(r);
  assert.deepEqual(rev.map((x) => [x.kind, x.reverses_id]), orig.map((x) => ['reversal', x.id]));
  assert.deepEqual(rev.map((x) => x.lines), orig.map((x) => x.lines.map(([c, amt, w]) => [c, -amt, w])));
  assert.deepEqual(await snap(), before);
  await dec09(su);
  no500(app);
});

test('P9 التخفيض: نطاق مخزن آخر 403، بلا سبب 422، وتخفيضان متزامنان فوق القيمة ⇒ الثاني ينتظر القفل ثم يُرفض', async () => {
  const { app, boss, make, staff, su } = await shop();
  const a = await make('أ', { stock: 10 }); // القيمة 120
  const other = await staff('branch_manager', { branch: B2 });
  assert.equal(must(await other.run('stock.writedown', { warehouse: W1, variant: a, amount: 5, reason: 'خارج نطاقي' }), 403).body.error, 'FORBIDDEN');
  assert.equal(must(await boss.run('stock.writedown', { warehouse: W1, variant: a, amount: 5 }), 422).body.field, 'reason');
  // تزامن حتمي: A يخفّض 70 ويبقي معاملته مفتوحة؛ B يطلب 70 فينتظر قفل صف الرصيد، ثم يرى صافي A بعد التزامه فيُرفض.
  // (بلا القفل يمر فحص B قبل التزام A، ثم ينتظر عدّاد القيد وينجح: 140 > 120)
  const [ca, cb] = [await connect(app.name), await connect(app.name)];
  const wd = (c) => c.query('SELECT app_private.do_stock_writedown($1, $2::jsonb, NULL)', [v7(), JSON.stringify({ warehouse: W1, variant: a, amount: 70, reason: 'تزامن' })]);
  for (const c of [ca, cb]) {
    await c.query('BEGIN');
    await c.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
  }
  await wd(ca);
  let settled = false;
  const pb = wd(cb).then(() => 'ok', (e) => e).finally(() => { settled = true; });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(settled, false, 'B ينتظر قفل صف الرصيد');
  await ca.query('COMMIT');
  const rb = await pb;
  assert.notEqual(rb, 'ok', 'B يُرفض بعد التزام A');
  assert.deepEqual([rb.code, rb.detail], ['QDVAL', 'amount']);
  await cb.query('ROLLBACK');
  await Promise.all([ca.end(), cb.end()]);
  assert.equal(Number((await su.query('SELECT sum(amount) AS s FROM app.inventory_writedowns WHERE company_id = $1', [C1])).rows[0].s), 70);
  no500(app);
});

test('التاريخ بتوقيت الشركة: حركة 00:30 بتوقيت طرابلس (22:30 UTC أمس) تُقيَّد بتاريخ اليوم المحلي', async () => {
  const { app, boss, make, entries, su } = await shop();
  const a = await make('أ');
  const local = (await su.query("SELECT (now() AT TIME ZONE 'Africa/Tripoli')::date::text AS d")).rows[0].d;
  const at = new Date(`${local}T00:30:00+02:00`).toISOString();
  const d = rid(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: a, qty: 1, cost: 3 }] }, { occurredAt: at }));
  const [e] = await entries(d);
  assert.equal(e.date, local);
  no500(app);
});

test('move بقيمتين مختلفتين ⇒ STOCK_VALUE_MISMATCH، ولا شيء يُكتب', async () => {
  const { app, su, make } = await shop();
  const a = await make('أ', { stock: 5 });
  const d = uid(5399);
  await su.query('BEGIN');
  const err = await fails((async () => {
    await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
    await su.query(`SELECT app_private.stock_apply($1, 'transfer_dispatch', false, $2::jsonb)`, [d, JSON.stringify([
      { warehouse: W1, variant: a, qty: -1, value: -12, line: 1 }, { warehouse: TR1, variant: a, qty: 1, value: 11, line: 2 }])]);
    await su.query("SELECT app_private.stock_document($1, 'transfer_dispatch', $2, $3, NULL)", [d, B1, v7()]);
  })(), 'QDSTA');
  await su.query('ROLLBACK');
  assert.equal(err.detail, 'STOCK_VALUE_MISMATCH');
  no500(app);
});

test('P11 (G11 موسّع) لا كود حساب ولا اسم قطاع ولا دور حرفي في ترحيل المخزون وأوامر التخفيض', async () => {
  const { su } = await shop();
  const fns = (await su.query(`SELECT p.proname, p.prosrc FROM pg_proc p WHERE p.pronamespace = 'app_private'::regnamespace
    AND p.proname IN ('post_stock_document', 'on_stock_document', 'stock_writedown', 'do_stock_writedown', 'do_stock_writedown_reverse', 'apply_accounting_template')`)).rows;
  assert.equal(fns.length, 6);
  const sectors = (await su.query('SELECT key FROM app.sector_templates')).rows.map((r) => r.key);
  const roles = (await su.query('SELECT key FROM app.posting_roles')).rows.map((r) => r.key);
  const templates = (await su.query('SELECT DISTINCT key FROM app.accounting_templates')).rows.map((r) => r.key);
  for (const f of fns) {
    assert.doesNotMatch(f.prosrc, /'[0-9]{1,6}'/, `${f.proname}: كود حساب حرفي`);
    for (const s of [...sectors, ...templates]) assert.ok(!new RegExp(`'${s}'`).test(f.prosrc), `${f.proname}: ${s}`);
    const clean = f.prosrc.replace(/control_kind\s*=\s*'inventory'/g, '');
    for (const r of roles) assert.ok(!new RegExp(`'${r}'`).test(clean), `${f.proname}: دور ${r} حرفي`);
  }
  // القادح غير مؤجل
  const t = (await su.query("SELECT tgdeferrable FROM pg_trigger WHERE tgname = 't50_post' AND tgrelid = 'app.stock_documents'::regclass")).rows[0];
  assert.equal(t.tgdeferrable, false);
});
