// R6-2 الجزء ب (R6-02B-PLAN B1–B4): قطع التحويل (V5) وسجلها، وفاتورة المناقلة بمسوداتها، وطلب الفرع متعدد السطور، وجرد الدفعات والقطع (V4)، والتخفيض بالرمز.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ID, token, uid } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person } from './ops-kit.mjs';

const C1 = ID.company(1);
const B1 = ID.branch(1);
const W1 = ID.warehouse(1);
const W2 = ID.warehouse(1, 2);
const TR1 = uid(7801);
const P = `/companies/${C1}`;
const rid = (r) => must(r, 200).body.result.id;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tripoli' }).format(new Date());
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);

async function shop() {
  const app = await startApp();
  await app.su.query(`INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) VALUES ('${TR1}', '${C1}', '${B1}', 'TRB1', 'عبور ب', 'transit')`);
  const boss = await person(app, 'owner', { mfa: true });
  const mgr = await person(app, 'branch_manager', { mfa: true });
  const make = async (name, tracking) => {
    const prod = rid(await boss.run('catalog.create_product', { kind: 'goods', name, unit: 'قطعة', activity: ID.activity(1), price: 20, options: [], variants: [{ values: [] }], ...(tracking ? { tracking } : {}) }));
    return (await app.su.query('SELECT id FROM app.product_variants WHERE product_id = $1', [prod])).rows[0].id;
  };
  const phone = async (name, sns, w = W1) => {
    const v = await make(name, { track_serial: true });
    must(await boss.run('stock.open', { warehouse: w, lines: [{ variant: v, qty: sns.length, cost: 100, serials: sns.map((sn) => ({ sn })) }] }), 200);
    return v;
  };
  const unit = async (sn) => (await app.su.query('SELECT u.id, u.disposition, u.warehouse_id FROM app.serial_units u JOIN app.serial_identifiers s ON s.unit_id = u.id WHERE s.value = $1', [sn])).rows[0];
  const history = async (sn) => (await app.su.query(
    `SELECT d.type, ms.warehouse_id AS w, m.qty_delta::int AS q FROM app.movement_serials ms
     JOIN app.stock_movements m ON m.company_id = ms.company_id AND m.warehouse_id = ms.warehouse_id AND m.variant_id = ms.variant_id AND m.seq = ms.seq
     JOIN app.stock_documents d ON d.company_id = m.company_id AND d.id = m.document_id WHERE ms.unit_id = $1 ORDER BY d.id, m.qty_delta`, [(await unit(sn)).id])).rows
    .map((r) => `${r.type}:${r.w === W1 ? 'W1' : r.w === W2 ? 'W2' : r.w === TR1 ? 'TR' : '?'}:${r.q > 0 ? '+' : '-'}`); // اتجاه حركة السطر الذي مرت به القطعة
  const approve = async (t) => must(await mgr.run('transfers.approve', { transfer: t }), 200);
  return { app, boss, mgr, make, phone, unit, history, approve, su: app.su };
}

test('IB1 تحويل قطع بعينها: تُختار ثم تُرسل وتُستلم جزئياً، والباقي فاقد بعينه، وسجلها بلا «فقد» مؤقت', async () => {
  const { app, boss, phone, unit, history, approve, su } = await shop();
  const v = await phone('هاتف نقل', ['IB1A', 'IB1B', 'IB1C']);
  const t = rid(await boss.run('transfers.create', { from: W1, to: W2, transit: TR1, lines: [{ variant: v, qty: 2, units: ['IB1A'] }] }));
  await approve(t);
  // قطعة ناقصة: لا إرسال
  assert.equal(must(await boss.run('transfers.dispatch', { transfer: t }), 409).body.error, 'STATE_CONFLICT');
  must(await boss.run('transfers.pick', { transfer: t, line: 1, units: ['IB1A', (await unit('IB1C')).id] }), 200);
  must(await boss.run('transfers.dispatch', { transfer: t }), 200);
  assert.deepEqual([(await unit('IB1A')).disposition, (await unit('IB1A')).warehouse_id], ['stock', TR1]);
  assert.equal((await unit('IB1B')).warehouse_id, W1);
  // الاستلام بقطعة مسماة، ثم الإقفال يسجل الأخرى فاقداً
  assert.equal(must(await boss.run('transfers.receive', { transfer: t, lines: [{ line: 1, qty: 1 }] }), 422).body.field, 'units');
  assert.equal(must(await boss.run('transfers.receive', { transfer: t, lines: [{ line: 1, qty: 1, units: ['IB1B'] }] }), 422).body.field, 'units');
  must(await boss.run('transfers.receive', { transfer: t, lines: [{ line: 1, qty: 1, units: ['IB1C'] }] }), 200);
  must(await boss.run('transfers.receive', { transfer: t, lines: [], final: true, reason: 'سقط في الطريق' }), 200);
  assert.deepEqual([(await unit('IB1C')).disposition, (await unit('IB1C')).warehouse_id], ['stock', W2]);
  assert.equal((await unit('IB1A')).disposition, 'lost');
  assert.deepEqual(await history('IB1C'), ['opening:W1:+', 'transfer_dispatch:W1:-', 'transfer_dispatch:TR:+', 'transfer_receive:TR:-', 'transfer_receive:W2:+']);
  assert.deepEqual(await history('IB1A'), ['opening:W1:+', 'transfer_dispatch:W1:-', 'transfer_dispatch:TR:+', 'loss:TR:-']);
  assert.deepEqual((await su.query('SELECT state, count(*)::int AS n FROM app.stock_transfer_units WHERE transfer_id = $1 GROUP BY 1 ORDER BY 1', [t])).rows.map((r) => [r.state, r.n]),
    [['lost', 1], ['received', 1]]);
  // الفاتورة تعرض القطع بمعرّفاتها وحالتها
  const doc = must(await boss.get(`${P}/transfer-docs/${t}`), 200).body;
  assert.equal(doc.status, 'received');
  assert.deepEqual(doc.lines[0].serials.map((s) => [s.ids[0], s.state]).sort(), [['IB1A', 'lost'], ['IB1C', 'received']]);
  // «moving» لا تبقى بعد الالتزام
  const b = (await unit('IB1A')).id; // المفقودة: لا تدخل في عدّ الرصيد، فالحارس وحده يرفض
  await su.query('BEGIN');
  await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
  await su.query(`UPDATE app.serial_units SET disposition = 'moving', warehouse_id = NULL WHERE id = '${b}'`);
  await assert.rejects(su.query('COMMIT'), /transit state/);
  await su.query('ROLLBACK').catch(() => {});
  no500(app);
});

test('IB2 القطع المختارة: من المصدر، من الصنف نفسه، لا في تحويلين، والإلغاء يحررها', async () => {
  const { app, boss, make, phone, unit, approve, su } = await shop();
  const v = await phone('هاتف اختيار', ['IB2A', 'IB2B']);
  const other = await phone('هاتف آخر', ['IB2X']);
  await phone('هاتف بعيد', ['IB2Z'], W2);
  const plain = await make('قميص');
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: plain, qty: 5, cost: 3 }] }), 200);
  const t1 = rid(await boss.run('transfers.create', { from: W1, to: W2, transit: TR1, lines: [{ variant: v, qty: 1, units: ['IB2A'] }, { variant: plain, qty: 2 }] }));
  // قطعة في تحويل مفتوح آخر، قطعة صنف آخر، قطعة في مخزن آخر، معرّف مجهول، أكثر من الكمية، وسطر بلا سيريال
  assert.equal(must(await boss.run('transfers.create', { from: W1, to: W2, transit: TR1, lines: [{ variant: v, qty: 1, units: ['IB2A'] }] }), 409).body.error, 'STATE_CONFLICT');
  assert.equal(must(await boss.run('transfers.pick', { transfer: t1, line: 1, units: ['IB2X'] }), 422).body.field, 'units');
  must(await boss.run('transfers.create', { from: W1, to: W2, transit: TR1, lines: [{ variant: other, qty: 1, units: ['IB2Z'] }] }), 422);
  // قطعة من الصنف نفسه لكنها في مخزن الوجهة
  must(await boss.run('stock.open', { warehouse: W2, lines: [{ variant: v, qty: 1, cost: 100, serials: [{ sn: 'IB2V' }] }] }), 200);
  assert.equal(must(await boss.run('transfers.pick', { transfer: t1, line: 1, units: ['IB2V'] }), 409).body.error, 'STATE_CONFLICT');
  assert.equal(must(await boss.run('transfers.pick', { transfer: t1, line: 1, units: ['NO-SUCH'] }), 422).body.field, 'units');
  assert.equal(must(await boss.run('transfers.pick', { transfer: t1, line: 1, units: ['IB2A', 'IB2B'] }), 422).body.field, 'units');
  assert.equal(must(await boss.run('transfers.pick', { transfer: t1, line: 2, units: [] }), 422).body.field, 'units');
  const z = await phone('هاتف عند الوجهة', ['IB2W']);
  must(await boss.run('stock.dispose', { warehouse: W1, kind: 'loss', lines: [{ variant: z, qty: 1, serials: ['IB2W'] }], reason: 'ضاع' }), 200);
  const t3 = rid(await boss.run('transfers.create', { from: W1, to: W2, transit: TR1, lines: [{ variant: z, qty: 1 }] }));
  assert.equal(must(await boss.run('transfers.pick', { transfer: t3, line: 1, units: ['IB2W'] }), 409).body.error, 'STATE_CONFLICT');
  // إعادة الاختيار تستبدل، والإلغاء يحرر القطعة لتحويل جديد
  must(await boss.run('transfers.pick', { transfer: t1, line: 1, units: ['IB2B'] }), 200);
  const t2 = rid(await boss.run('transfers.create', { from: W1, to: W2, transit: TR1, lines: [{ variant: v, qty: 1, units: ['IB2A'] }] }));
  must(await boss.run('transfers.cancel', { transfer: t1, reason: 'تراجع' }), 200);
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.stock_transfer_units WHERE transfer_id = $1', [t1])).rows[0].n, 0);
  must(await boss.run('transfers.pick', { transfer: t2, line: 1, units: ['IB2B'] }), 200);
  await approve(t2);
  must(await boss.run('transfers.dispatch', { transfer: t2 }), 200);
  assert.equal(must(await boss.run('transfers.pick', { transfer: t2, line: 1, units: ['IB2A'] }), 409).body.error, 'STATE_CONFLICT');
  assert.equal((await unit('IB2B')).warehouse_id, TR1);
  // قطعة مرسلة لا تُحذف من سجل التحويل
  await assert.rejects(su.query('DELETE FROM app.stock_transfer_units WHERE transfer_id = $1', [t2]), /transfer unit is sent/);
  no500(app);
});

test('IB3 فاتورة المناقلة: مسودة بلا رقم بوحدتها، تُعدَّل وتُحذف، والإرسال يعطي الرقم ويحذف المسودة', async () => {
  const { app, boss, make, phone, su } = await shop();
  const juice = rid(await boss.run('catalog.create_product', { kind: 'goods', name: 'عصير', unit: 'قطعة', activity: ID.activity(1), price: 2, options: [], variants: [{ values: [] }], units: [{ unit: 'كرتونة', factor: 12 }] }));
  const jv = (await su.query('SELECT id FROM app.product_variants WHERE product_id = $1', [juice])).rows[0].id;
  const ctn = (await su.query("SELECT id FROM app.variant_units WHERE variant_id = $1 AND unit = 'كرتونة'", [jv])).rows[0].id;
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: jv, qty: 50, cost: 1 }] }), 200);
  const v = await phone('هاتف فاتورة', ['IB3A']);
  const lines = [{ variant: jv, unit: ctn, qty: 2 }, { variant: jv, qty: 3 }, { variant: v, qty: 1, serials: ['IB3A'] }];
  const d = rid(await boss.run('transfer_drafts.save', { from: W1, to: W2, date: today, note: 'لفرع 2', lines }));
  let list = must(await boss.get(`${P}/transfer-docs?status=draft`), 200).body.items;
  assert.deepEqual(list.map((x) => [x.id, x.kind, x.number, x.lines]), [[d, 'draft', null, 3]]);
  const inv = must(await boss.get(`${P}/transfer-docs/${d}`), 200).body;
  assert.deepEqual(inv.lines.map((l) => [l.name, l.unitName, Number(l.qty)]), [['عصير', 'كرتونة', 2], ['عصير', 'قطعة', 3], ['هاتف فاتورة', 'قطعة', 1]]);
  // أوامر أول المدة لا تمس مسودة مناقلة، وقراءتها لا تعرضها
  must(await boss.run('opening_stock.post', { draft: d, version: 1 }), 404);
  must(await boss.get(`${P}/opening-stock/${d}`), 404);
  assert.deepEqual(must(await boss.get(`${P}/opening-stock`), 200).body.items, []);
  must(await boss.run('transfer_drafts.save', { draft: d, version: 1, from: W1, to: W2, date: today, lines }), 200);
  must(await boss.run('transfer_drafts.submit', { draft: d, version: 1 }), 409);
  must(await boss.run('transfer_drafts.save', { from: W1, to: W1, date: today, lines }), 422);
  must(await boss.run('transfer_drafts.save', { from: W1, to: W2, date: today, lines: [{ variant: jv, qty: 1, cost: 2 }] }), 422);
  const t = rid(await boss.run('transfer_drafts.submit', { draft: d, version: 2 }));
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.stock_drafts WHERE id = $1', [d])).rows[0].n, 0);
  const tl = (await su.query('SELECT variant_id, qty::float8 AS q FROM app.stock_transfer_lines WHERE transfer_id = $1 ORDER BY line_no', [t])).rows;
  assert.deepEqual(tl.map((r) => Number(r.q)).sort((a, b) => a - b), [1, 27]);
  list = must(await boss.get(`${P}/transfer-docs`), 200).body.items;
  assert.deepEqual(list.map((x) => [x.id, x.kind, x.status]), [[t, 'transfer', 'pending']]);
  assert.match(list[0].number, /-2026-|-20\d\d-/);
  assert.equal(must(await boss.get(`${P}/transfer-docs/${t}`), 200).body.lines.find((l) => l.variant === v).serials[0].state, 'picked');
  // الحذف بنسخته، ومن لا يملك المصدر لا يرى المسودة
  const d2 = rid(await boss.run('transfer_drafts.save', { from: W1, to: W2, date: today, lines: [] }));
  const far = await person(app, 'warehouse_keeper', { scope: { warehouse: W2 }, mfa: true });
  must(await far.get(`${P}/transfer-docs/${d2}`), 404);
  must(await far.run('transfer_drafts.delete', { draft: d2, version: 1 }), 404);
  must(await boss.run('transfer_drafts.submit', { draft: d2, version: 1 }), 422);
  must(await boss.run('transfer_drafts.delete', { draft: d2, version: 1 }), 200);
  await make('لا شيء');
  no500(app);
});

test('IB4 طلب من فرع: حتى 200 بند، من الفرع بلا نقطة بيع، ومسودة بلا رقم بوحدتها، والإرسال ينشئ الطلب برقمه', async () => {
  const { app, boss, make, su } = await shop();
  const B2 = ID.branch(1, 2);
  const R1 = ID.register(1);
  const vs = [];
  for (let i = 0; i < 25; i += 1) vs.push(await make(`طلب ${i}`));
  const many = vs.map((v) => ({ variant: v, qty: 1 }));
  // الطالب نقطة بيع أو فرع، واحد منهما فقط
  assert.equal(must(await boss.run('stock_requests.create', { supplier_branch: B2, kind: 'ship_here', lines: many }), 422).body.field, 'register');
  assert.equal(must(await boss.run('stock_requests.create', { register: R1, branch: B1, supplier_branch: B2, kind: 'ship_here', lines: many }), 422).body.field, 'register');
  assert.equal(must(await boss.run('stock_requests.create', { branch: B2, supplier_branch: B2, kind: 'ship_here', lines: many }), 422).body.field, 'supplier_branch');
  const r1 = rid(await boss.run('stock_requests.create', { branch: B1, supplier_branch: B2, kind: 'ship_here', lines: many }));
  const row = (await su.query('SELECT requester_branch_id AS b, requester_register_id AS r, (SELECT count(*)::int FROM app.stock_request_lines l WHERE l.request_id = s.id) AS n FROM app.stock_requests s WHERE id = $1', [r1])).rows[0];
  assert.deepEqual([row.b, row.r, row.n], [B1, null, 25]);
  // مسار نقطة البيع باقٍ، وبأكثر من 20 بنداً
  const cash = await person(app, 'cashier', { scope: { register: R1 }, mfa: true });
  const r0 = rid(await cash.run('stock_requests.create', { register: R1, supplier_branch: B2, kind: 'pickup_there', lines: many }));
  must(await boss.run('stock.open', { warehouse: W2, lines: vs.map((v) => ({ variant: v, qty: 2, cost: 5 })) }), 200);
  const keep = await person(app, 'warehouse_keeper', { scope: { warehouse: W2 }, mfa: true });
  must(await keep.run('stock_requests.accept', { request: r0, lines: vs.map((_, i) => ({ line: i + 1, qty: 1 })) }), 200);
  // صاحب صلاحية الفرع يرى طلب الفرع ويلغيه، وصاحب نقطة البيع وحدها لا يراه
  const clerk = await person(app, 'cashier', { scope: { branch: B1 }, mfa: true });
  assert.ok(must(await clerk.get(`${P}/stock-requests?box=outgoing`), 200).body.items.some((x) => x.id === r1));
  assert.equal(must(await clerk.get(`${P}/stock-requests/${r1}`), 200).body.requester_branch_id, B1);
  must(await clerk.run('stock_requests.cancel', { request: r1, reason: 'لم نعد نحتاجه' }), 200);
  // المسودة: بوحدتها، لا رقم، تُعدَّل وتُرسل
  const juice = rid(await boss.run('catalog.create_product', { kind: 'goods', name: 'عصير طلب', unit: 'قطعة', activity: ID.activity(1), price: 2, options: [], variants: [{ values: [] }], units: [{ unit: 'كرتونة', factor: 12 }] }));
  const jv = (await su.query('SELECT id FROM app.product_variants WHERE product_id = $1', [juice])).rows[0].id;
  const ctn = (await su.query("SELECT id FROM app.variant_units WHERE variant_id = $1 AND unit = 'كرتونة'", [jv])).rows[0].id;
  const head = { branch: B1, supplier_branch: B2, kind: 'ship_here', date: today };
  const d = rid(await clerk.run('request_drafts.save', { ...head, note: 'للمعرض', lines: [{ variant: jv, unit: ctn, qty: 2 }, { variant: jv, qty: 3 }] }));
  assert.deepEqual(must(await clerk.get(`${P}/request-drafts`), 200).body.items.map((x) => [x.id, x.supplier_branch_id, x.kind, x.lines]), [[d, B2, 'ship_here', 2]]);
  const inv = must(await clerk.get(`${P}/request-drafts/${d}`), 200).body;
  assert.deepEqual(inv.lines.map((l) => [l.name, l.unitName, Number(l.qty)]), [['عصير طلب', 'كرتونة', 2], ['عصير طلب', 'قطعة', 3]]);
  must(await clerk.run('request_drafts.save', { ...head, lines: [{ variant: jv, qty: 1, serials: ['X1'] }] }), 422);
  must(await clerk.run('request_drafts.save', { ...head, supplier_branch: B1, lines: [] }), 422);
  must(await clerk.run('request_drafts.save', { draft: d, version: 1, ...head, note: 'للمعرض', lines: [{ variant: jv, unit: ctn, qty: 2 }, { variant: jv, qty: 3 }] }), 200);
  must(await clerk.run('request_drafts.submit', { draft: d, version: 1 }), 409);
  const far = await person(app, 'warehouse_keeper', { scope: { warehouse: W2 }, mfa: true });
  must(await far.get(`${P}/request-drafts/${d}`), 404);
  must(await far.run('request_drafts.delete', { draft: d, version: 2 }), 404);
  const r2 = rid(await clerk.run('request_drafts.submit', { draft: d, version: 2 }));
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.stock_drafts WHERE id = $1', [d])).rows[0].n, 0);
  const req = must(await clerk.get(`${P}/stock-requests/${r2}`), 200).body;
  assert.deepEqual([req.kind, req.note, req.lines.map((l) => Number(l.qty))], ['ship_here', 'للمعرض', [27]]);
  // 0067: سطر الطلب يحمل اسم الصنف ووحدته لتعرضه الواجهة
  assert.deepEqual(req.lines.map((l) => [l.name, l.baseUnit, l.tracking]), [['عصير طلب', 'قطعة', 'none']]);
  const d2 = rid(await clerk.run('request_drafts.save', { ...head, lines: [] }));
  must(await clerk.run('request_drafts.submit', { draft: d2, version: 1 }), 422);
  must(await clerk.run('request_drafts.delete', { draft: d2, version: 1 }), 200);
  no500(app);
});

test('IB5 جرد الدفعات والقطع (V4): بالتجميد فقط، دفعة لكل سطر ومسح القطع، أعمى للعادّ، والاعتماد يطبق الفروق', async () => {
  const { app, boss, make, phone, unit, su } = await shop();
  const day = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);
  const med = await make('دواء جرد ب', { track_lot: true, track_expiry: true, min_shelf_days: 0 });
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: med, qty: 10, cost: 5, lots: [{ lot_no: 'IB5-A', expiry: day(100), qty: 6 }, { lot_no: 'IB5-B', expiry: day(200), qty: 4 }] }] }), 200);
  const ph = await phone('هاتف جرد ب', ['IB5A', 'IB5B', 'IB5C']);
  must(await boss.run('stock.open', { warehouse: W2, lines: [{ variant: ph, qty: 1, cost: 100, serials: [{ sn: 'IB5W' }] }] }), 200);
  must(await boss.run('stock.dispose', { warehouse: W1, kind: 'loss', lines: [{ variant: ph, qty: 1, serials: ['IB5C'] }], reason: 'فقدت قبل الجرد' }), 200);

  // الجرد الحي لا يقبل المتتبع
  assert.deepEqual(must(await boss.run('counts.start', { warehouse: W1, policy: 'live', scope: 'lines', variants: [med] }), 409).body.details, { reason: 'TRACKED_COUNT_NEEDS_FREEZE' });
  const live = rid(await boss.run('counts.start', { warehouse: W1, policy: 'live', scope: 'warehouse' }));
  must(await boss.run('counts.record', { session: live, lines: [{ variant: med, lots: [{ lot_no: 'IB5-A', qty: 6 }] }] }), 409);
  must(await boss.run('counts.cancel', { session: live, reason: 'تجربة' }), 200);

  const s = rid(await boss.run('counts.start', { warehouse: W1, policy: 'freeze', scope: 'lines', variants: [med, ph] }));
  const keep = await person(app, 'warehouse_keeper', { scope: { warehouse: W1 }, mfa: true });
  const rec = (lines) => keep.run('counts.record', { session: s, lines });
  assert.deepEqual(must(await rec([{ variant: ph, units: ['NOPE1'] }]), 409).body.details, { reason: 'SERIAL_UNKNOWN', serial: 'NOPE1' });
  assert.deepEqual(must(await rec([{ variant: ph, units: ['IB5W'] }]), 409).body.details, { reason: 'SERIAL_ELSEWHERE', warehouse: W2, serial: 'IB5W' });
  assert.equal(must(await rec([{ variant: ph, qty: 2 }]), 422).body.field, 'units');
  assert.equal(must(await rec([{ variant: ph, units: ['IB5A', 'IB5A'] }]), 422).body.field, 'units');
  assert.equal(must(await rec([{ variant: med, qty: 7 }]), 422).body.field, 'lots');
  assert.equal(must(await rec([{ variant: med, lots: [{ lot_no: 'IB5-N', qty: 1 }] }]), 422).body.field, 'expiry');
  assert.equal(must(await rec([{ variant: med, lots: [{ lot_no: 'IB5-A', qty: 1 }, { lot_no: 'ib5-a', qty: 1 }] }]), 422).body.field, 'lots');
  must(await rec([{ variant: med, lots: [{ lot_no: 'IB5-A', qty: 6 }, { lot_no: 'IB5-B', qty: 1 }, { lot_no: 'IB5-N', expiry: day(300), qty: 2 }] },
    { variant: ph, units: ['IB5A', 'ib5-c'] }]), 200);

  // العادّ لا يرى المتوقع، والمعتمد يراه
  const k = must(await keep.get(`${P}/counts/${s}`), 200).body.items.find((x) => x.id === med);
  assert.equal(k.expected_qty, null);
  assert.equal(k.expected_lots, null);
  assert.equal(k.counted_lots.length, 3);
  assert.equal(k.item.name, (await su.query('SELECT p.name FROM app.products p JOIN app.product_variants v ON v.product_id = p.id WHERE v.id = $1', [med])).rows[0].name);
  const b = must(await boss.get(`${P}/counts/${s}`), 200).body.items;
  assert.equal(b.find((x) => x.id === med).expected_lots.length, 2);
  assert.deepEqual(b.find((x) => x.id === ph).expected_units.map((x) => x.code).sort(), ['IB5A', 'IB5B']);

  must(await boss.run('counts.approve', { session: s, reason: 'اعتماد جرد الدفعات' }), 200);
  const lots = (await su.query(`SELECT lt.lot_no, lb.on_hand::int AS q FROM app.lot_balances lb JOIN app.lots lt ON lt.company_id = lb.company_id AND lt.id = lb.lot_id
    WHERE lb.warehouse_id = $1 AND lb.variant_id = $2 ORDER BY lt.lot_no`, [W1, med])).rows;
  assert.deepEqual(lots, [{ lot_no: 'IB5-A', q: 6 }, { lot_no: 'IB5-B', q: 1 }, { lot_no: 'IB5-N', q: 2 }]);
  const bal = async (v) => Number((await su.query('SELECT on_hand FROM app.stock_balances WHERE warehouse_id = $1 AND variant_id = $2', [W1, v])).rows[0].on_hand);
  assert.equal(await bal(med), 9);
  assert.equal(await bal(ph), 2);
  assert.deepEqual([(await unit('IB5A')).disposition, (await unit('IB5B')).disposition, (await unit('IB5C')).disposition], ['stock', 'lost', 'stock']);
  assert.equal((await unit('IB5C')).warehouse_id, W1);
  assert.deepEqual([(await unit('IB5W')).disposition, (await unit('IB5W')).warehouse_id], ['stock', W2]);
  no500(app);
});

test('IB6 التخفيض يطلب جلسة بالرمز وإعادة تحقق حديثة، وعكسه كذلك', async () => {
  const { app, boss, make, su } = await shop();
  const v = await make('بضاعة هابطة');
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: v, qty: 10, cost: 10 }] }), 200);
  const wd = { warehouse: W1, variant: v, amount: 5, reason: 'هبوط السعر' };
  await su.query("UPDATE app.sessions SET reauth_at = now() - interval '11 minutes' WHERE user_id = $1", [boss.id]);
  assert.equal(must(await boss.run('stock.writedown', wd), 403).body.error, 'REAUTH_REQUIRED');
  await su.query('UPDATE app.sessions SET reauth_at = now() WHERE user_id = $1', [boss.id]);
  must(await boss.run('stock.writedown', wd), 200);
  await su.query("UPDATE app.sessions SET reauth_at = now() - interval '11 minutes' WHERE user_id = $1", [boss.id]);
  assert.equal(must(await boss.run('stock.writedown_reverse', { ...wd, amount: 2 }), 403).body.error, 'REAUTH_REQUIRED');
  await su.query('UPDATE app.sessions SET reauth_at = now(), mfa_at = NULL WHERE user_id = $1', [boss.id]);
  assert.equal(must(await boss.run('stock.writedown_reverse', { ...wd, amount: 2 }), 403).body.error, 'MFA_REQUIRED');
  no500(app);
});

test('IB7 (0068) جرد مخزن فارغ يُقرأ قائمة فارغة لا 404، والطلب من فرع لا يشارك أو بلا مخزن بيع يرجع سبباً واضحاً', async () => {
  const { app, boss, make, su } = await shop();
  // مخزن بلا رصيد: الجلسة تُنشأ وتُقرأ بلا سطور، والجلسة المجهولة 404
  const s = rid(await boss.run('counts.start', { warehouse: W2, policy: 'freeze', scope: 'warehouse' }));
  assert.deepEqual(must(await boss.get(`${P}/counts/${s}`), 200).body, { items: [], next: null });
  must(await boss.get(`${P}/counts/${uid(99901)}`), 404);
  // صنف وُجد في المخزن الفارغ يُضاف بالعدّ
  const v = await make('صنف وجدته');
  must(await boss.run('counts.record', { session: s, lines: [{ variant: v, qty: 2 }] }), 200);
  assert.equal(Number(must(await boss.get(`${P}/counts/${s}`), 200).body.items[0].counted_qty), 2);
  // الفرع المورّد بلا مخزن بيع، ثم لا يشارك التوفر
  const B2 = ID.branch(1, 2);
  const lines = [{ variant: v, qty: 1 }];
  await su.query("UPDATE app.warehouses SET status = 'inactive' WHERE id IN (SELECT warehouse_id FROM app.branch_warehouses WHERE branch_id = $1)", [B2]);
  assert.deepEqual(must(await boss.run('stock_requests.create', { branch: B1, supplier_branch: B2, kind: 'ship_here', lines }), 409).body.details, { reason: 'SUPPLIER_NO_WAREHOUSE' });
  must(await boss.run('stock_requests.set_settings', { branch: B2, shares: false }), 200);
  assert.deepEqual(must(await boss.run('stock_requests.create', { branch: B1, supplier_branch: B2, kind: 'ship_here', lines }), 409).body.details, { reason: 'BRANCH_NOT_SHARING' });
  no500(app);
});

test('IB8 (0069) أول مناقلة من فرع جديد بلا مخزن طريق تنجح برقم، ويُنشأ مخزن «في الطريق» واحد يُعاد استعماله', async () => {
  const { app, boss, make, su } = await shop();
  const br = rid(await boss.run('org.create_branch', { name: 'فرع بلا عبور' }));
  const wa = rid(await boss.run('org.create_warehouse', { branch: br, name: 'مخزن أ', kind: 'central' }));
  const wb = rid(await boss.run('org.create_warehouse', { branch: br, name: 'مخزن ب', kind: 'central' }));
  const transit = async () => (await su.query("SELECT id, name FROM app.warehouses WHERE home_branch_id = $1 AND kind = 'transit'", [br])).rows;
  assert.deepEqual(await transit(), []);
  const v = await make('صنف فرع جديد');
  must(await boss.run('stock.open', { warehouse: wa, lines: [{ variant: v, qty: 10, cost: 1 }] }), 200);
  const d = rid(await boss.run('transfer_drafts.save', { from: wa, to: wb, date: today, lines: [{ variant: v, qty: 2 }] }));
  const t = rid(await boss.run('transfer_drafts.submit', { draft: d, version: 1 }));
  const tr = await transit();
  assert.deepEqual(tr.map((x) => x.name), ['في الطريق']);
  assert.equal((await su.query('SELECT transit_warehouse_id AS w FROM app.stock_transfers WHERE id = $1', [t])).rows[0].w, tr[0].id);
  assert.match(must(await boss.get(`${P}/transfer-docs/${t}`), 200).body.number, /\d/);
  // الثانية تستعمل المخزن نفسه
  const t2 = rid(await boss.run('transfers.create', { from: wa, to: wb, lines: [{ variant: v, qty: 1 }] }));
  assert.equal((await su.query('SELECT transit_warehouse_id AS w FROM app.stock_transfers WHERE id = $1', [t2])).rows[0].w, tr[0].id);
  assert.equal((await transit()).length, 1);
  // مخزنا طريق للفرع: لا اختيار عشوائي
  await su.query(`INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) VALUES ('${uid(7802)}', '${C1}', '${br}', 'TRX2', 'عبور ثانٍ', 'transit')`);
  assert.equal(must(await boss.run('transfers.create', { from: wa, to: wb, lines: [{ variant: v, qty: 1 }] }), 422).body.field, 'transit');
  no500(app);
});
