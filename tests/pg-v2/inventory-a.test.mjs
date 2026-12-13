// R6-2 الجزء أ (R6-02-PLAN A1–A4): الباركود الداخلي، والصنف بوحداته، وقراءات تبويب المخزون، وفاتورة أول المدة بمسوداتها.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ID } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person } from './ops-kit.mjs';

const C1 = ID.company(1);
const W1 = ID.warehouse(1); // مبيعات فرع 1
const W4 = ID.warehouse(1, 4); // تالف
const P = `/companies/${C1}`;
const rid = (r) => must(r, 200).body.result.id;
const n3 = (x) => (x === null || x === undefined ? null : Number(x));
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tripoli' }).format(new Date());
const ean = (b) => {
  const d = [...b.slice(0, 12)].map(Number);
  return (10 - (d.reduce((s, x, i) => s + x * (i % 2 ? 3 : 1), 0) % 10)) % 10 === Number(b[12]);
};
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);

async function shop() {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const make = async (name, extra = {}) => rid(await boss.run('catalog.create_product', { kind: 'goods', name, unit: 'قطعة', activity: ID.activity(1), price: 10, options: [], variants: [{ values: [] }], ...extra }));
  const item = async (id) => must(await boss.get(`${P}/items/${id}`), 200).body;
  return { app, boss, make, item, su: app.su };
}

test('IA1 الباركود الداخلي: EAN-13 يبدأ بـ200 متتالٍ، للمتغير ولكل وحدة تُضاف مع الصنف، لا للخدمة ولا لمن له باركود', async () => {
  const { app, boss, make, item, su } = await shop();
  const juice = await make('عصير برتقال', { units: [{ unit: 'كرتونة', factor: 12, price: 100 }, { unit: 'نصف كرتونة', factor: 6 }] });
  const it = await item(juice);
  const bc = it.variants[0].barcodes;
  assert.deepEqual(bc.map((b) => b.unitName), ['قطعة', 'كرتونة', 'نصف كرتونة']);
  assert.ok(bc.every((b) => /^200\d{10}$/.test(b.barcode) && ean(b.barcode) && b.internal), JSON.stringify(bc));
  const nums = bc.map((b) => Number(b.barcode.slice(3, 12))).sort((a, b) => a - b);
  assert.deepEqual(nums, [nums[0], nums[0] + 1, nums[0] + 2]);
  assert.deepEqual(it.variants[0].units.map((u) => [u.unit, n3(u.factor)]), [['نصف كرتونة', 6], ['كرتونة', 12]]);
  // باركود الكرتونة يعطي الوحدة ومعاملها وسعرها في نقطة البيع
  const ctn = bc.find((b) => b.unitName === 'كرتونة').barcode;
  const f = must(await boss.get(`${P}/barcodes?code=${ctn}`), 200).body;
  assert.deepEqual([f.unit, n3(f.factor), n3(f.price)], ['كرتونة', 12, 100]);
  // المكتوب يبقى وحده، والخدمة بلا رمز
  const own = await make('صنف بباركوده', { variants: [{ values: [], barcodes: ['6221000009'] }] });
  assert.deepEqual((await item(own)).variants[0].barcodes.map((b) => [b.barcode, b.internal]), [['6221000009', false]]);
  const svc = rid(await boss.run('catalog.create_product', { kind: 'service', name: 'توصيل', unit: 'مرة', price: 5, options: [], variants: [{ values: [] }], units: [{ unit: 'باقة', factor: 10 }] }));
  assert.deepEqual((await item(svc)).variants[0].barcodes, []);
  // كل شركة لها مخطط الباركود، ووحدة غير صالحة ترفض الأمر كله
  assert.deepEqual((await su.query("SELECT count(*)::int AS n FROM app.numbering_schemes WHERE entity = 'barcode' AND width = 9")).rows[0].n, 3);
  const before = (await su.query('SELECT count(*)::int AS n FROM app.products')).rows[0].n;
  assert.equal(must(await boss.run('catalog.create_product', { kind: 'goods', name: 'معامل واحد', unit: 'قطعة', options: [], variants: [{ values: [] }], units: [{ unit: 'علبة', factor: 1 }] }), 422).body.field, 'units');
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.products')).rows[0].n, before);
  // رمز مكتوب يدوياً يطابق القادم يُتخطّى
  const next = (await su.query("SELECT last_no + 1 AS n FROM app.code_counters WHERE company_id = $1 AND entity = 'barcode'", [C1])).rows[0].n;
  const body = '200' + String(next).padStart(9, '0');
  const taken = body + [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(String).find((d) => ean(body + d));
  must(await boss.run('catalog.add_barcode', { variant: (await item(own)).variants[0].id, barcode: taken }), 200);
  const skip = await make('بعد المحجوز');
  assert.notEqual((await item(skip)).variants[0].barcodes[0].barcode, taken);
  no500(app);
});

test('IA2 الأصناف: بحث بالاسم والرقم والباركود، وفلتر التتبع، والرصيد من المخازن المرئية', async () => {
  const { app, boss, make, item } = await shop();
  const a = await make('قميص قطني');
  const b = await make('دواء شراب', { tracking: { track_lot: true, track_expiry: true } });
  const ia = await item(a);
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: ia.variants[0].id, qty: 7, cost: 4 }] }), 200);
  const q = async (s) => must(await boss.get(`${P}/items${s}`), 200).body.items.map((x) => x.id);
  assert.deepEqual(await q('?q=' + encodeURIComponent('قطني')), [a]);
  assert.deepEqual(await q('?q=' + ia.code), [a]);
  assert.deepEqual(await q('?q=' + ia.variants[0].barcodes[0].barcode), [a]);
  assert.deepEqual(await q('?tracking=lot'), [b]);
  const row = must(await boss.get(`${P}/items?q=${ia.code}`), 200).body.items[0];
  assert.deepEqual([n3(row.on_hand), row.tracking, row.base_unit, row.barcode], [7, 'none', 'قطعة', ia.variants[0].barcodes[0].barcode]);
  assert.deepEqual(ia.balances.map((x) => [x.warehouse, n3(x.onHand)]), []);
  const after = await item(a);
  assert.deepEqual(after.balances.map((x) => [x.warehouse, n3(x.onHand), n3(x.value)]), [[W1, 7, 28]]);
  // أمين صندوق فرع 2 لا يرى مخزن فرع 1: الرصيد صفر ولا صف رصيد في البطاقة
  const cashier = await person(app, 'cashier', { scope: { branch: ID.branch(1, 2) }, mfa: true });
  const seen = must(await cashier.get(`${P}/items/${a}`), 200).body;
  assert.deepEqual(seen.balances, []);
  no500(app);
});

test('IA3 فاتورة أول المدة: مسودة بلا رقم، وتعديل بنسخة، وترحيل يجمع الوحدات ويعطي الرقم والقيد، ولا تعديل بعده', async () => {
  const { app, boss, make, item, su } = await shop();
  const juice = await make('عصير', { units: [{ unit: 'كرتونة', factor: 12 }] });
  const syrup = await make('شراب', { tracking: { track_lot: true, track_expiry: true } });
  const ij = await item(juice);
  const vj = ij.variants[0].id;
  const ctn = ij.variants[0].units[0].id;
  const vs = (await item(syrup)).variants[0].id;
  const lines = [
    { variant: vj, unit: ctn, qty: 2, cost: 30.5 }, // 24 قطعة بـ61
    { variant: vj, qty: 5, cost: 2.333 }, // 5 قطع بـ11.665
    { variant: vs, qty: 10, cost: 1.25, lots: [{ lot_no: 'L-1', expiry: '2031-05-01', qty: 6 }] }, // ناقص 4
  ];
  const save = await boss.run('opening_stock.save', { warehouse: W1, date: today, note: 'جرد افتتاح المحل', lines });
  const draft = rid(save);
  assert.equal(save.body.result.version, 1);
  let list = must(await boss.get(`${P}/opening-stock?status=draft`), 200).body.items;
  assert.deepEqual(list.map((x) => [x.id, x.number, x.lines, n3(x.total)]), [[draft, null, 3, 85.165]]);
  // الترحيل يرفض الدفعات الناقصة ولا يترك أثراً
  assert.equal(must(await boss.run('opening_stock.post', { draft, version: 1 }, { occurredAt: `${today}T12:00:00Z` }), 422).body.field, 'lots');
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.stock_movements')).rows[0].n, 0);
  // تعديل بنسخة قديمة مرفوض، وبالصحيحة يكمل الدفعات
  // الدفعة نفسها بكتابة أخرى (مسافة، حرف صغير) تُجمع في دفعة واحدة
  lines[2].lots.push({ lot_no: 'L-2', qty: 3, expiry: '2032-01-01' }, { lot_no: ' l-2 ', qty: 1, expiry: '2032-01-01' });
  must(await boss.run('opening_stock.save', { draft, version: 1, warehouse: W1, date: today, lines }), 200);
  assert.equal(must(await boss.run('opening_stock.save', { draft, version: 1, warehouse: W1, date: today, lines }), 409).body.error, 'VERSION_CONFLICT');
  // تاريخ العملية غير تاريخ الفاتورة مرفوض
  assert.equal(must(await boss.run('opening_stock.post', { draft, version: 2 }, { occurredAt: '2020-01-01T12:00:00Z' }), 422).body.field, 'date');
  const post = must(await boss.run('opening_stock.post', { draft, version: 2 }, { occurredAt: `${today}T12:00:00Z` }), 200).body;
  assert.equal(post.result.version, 3);
  const inv = must(await boss.get(`${P}/opening-stock/${draft}`), 200).body;
  assert.equal(inv.status, 'posted');
  assert.match(inv.number, /^[A-Z0-9]+-ST-\d{4}-\d{6}$/);
  assert.deepEqual(inv.lines.map((l) => [l.name, l.unitName, n3(l.factor)]), [['عصير', 'كرتونة', 12], ['عصير', 'قطعة', 1], ['شراب', 'قطعة', 1]]);
  // سطرا العصير صارا حركة واحدة: 29 قطعة بقيمة 72.665 بالضبط
  const bal = (await su.query('SELECT variant_id, on_hand, value FROM app.stock_balances WHERE company_id = $1 AND warehouse_id = $2 ORDER BY variant_id', [C1, W1])).rows;
  assert.deepEqual(bal.map((r) => [r.variant_id, n3(r.on_hand), n3(r.value)]).sort(), [[vj, 29, 72.665], [vs, 10, 12.5]].sort());
  const lots = (await su.query('SELECT l.lot_no, b.on_hand FROM app.lot_balances b JOIN app.lots l ON l.company_id = b.company_id AND l.id = b.lot_id WHERE b.company_id = $1 ORDER BY 1', [C1])).rows;
  assert.deepEqual(lots.map((r) => [r.lot_no, n3(r.on_hand)]), [['L-1', 6], ['L-2', 4]]);
  // القيد المرفق: مخزون مدين ومقابل دائن بالمجموع، بتاريخ الفاتورة
  assert.equal(inv.journal.length, 1);
  assert.equal(inv.journal[0].date, today);
  const amounts = inv.journal[0].lines.map((l) => n3(l.amount));
  assert.equal(amounts.reduce((s, x) => s + x, 0).toFixed(3), '0.000');
  assert.equal(Math.max(...amounts), 85.165);
  // المرحّلة: لا تعديل ولا حذف ولا ترحيل ثانٍ؛ القائمة تفصل المسودات عن المرحّلة
  assert.equal(must(await boss.run('opening_stock.save', { draft, version: 3, warehouse: W1, date: today, lines }), 409).body.error, 'STATE_CONFLICT');
  assert.equal(must(await boss.run('opening_stock.delete', { draft, version: 3 }), 409).body.error, 'STATE_CONFLICT');
  assert.deepEqual(must(await boss.get(`${P}/opening-stock?status=draft`), 200).body.items, []);
  list = must(await boss.get(`${P}/opening-stock?status=posted`), 200).body.items;
  assert.deepEqual(list.map((x) => [x.id, x.number]), [[draft, inv.number]]);
  // مسودة ثانية لصنف مفتوح: الترحيل يُرفض ALREADY_OPENED، والحذف يمسحها
  const d2 = rid(await boss.run('opening_stock.save', { warehouse: W1, date: today, lines: [{ variant: vj, qty: 1, cost: 2 }] }));
  const again = must(await boss.run('opening_stock.post', { draft: d2, version: 1 }, { occurredAt: `${today}T12:00:00Z` }), 409).body;
  assert.equal(again.error, 'STATE_CONFLICT');
  must(await boss.run('opening_stock.delete', { draft: d2, version: 1 }), 200);
  must(await boss.get(`${P}/opening-stock/${d2}`), 404);
  // مخزن تالف لا يقبل أول مدة، وسطر بلا تكلفة مسموح في المسودة لا في الترحيل
  assert.equal(must(await boss.run('opening_stock.save', { warehouse: W4, date: today, lines: [] }), 422).body.field, 'warehouse');
  const other = await make('بلا تكلفة');
  const d3 = rid(await boss.run('opening_stock.save', { warehouse: W1, date: today, lines: [{ variant: (await item(other)).variants[0].id, qty: 3 }] }));
  assert.equal(must(await boss.run('opening_stock.post', { draft: d3, version: 1 }, { occurredAt: `${today}T12:00:00Z` }), 422).body.field, 'cost');
  // التدقيق: كيان المسودة stock_draft، والمستند stock_document
  const ev = (await su.query("SELECT action, entity_type FROM app.audit_events WHERE company_id = $1 AND action LIKE 'stock\\_%' ORDER BY id", [C1])).rows;
  assert.ok(ev.some((e) => e.action === 'stock_draft_posted' && e.entity_type === 'stock_draft'));
  assert.ok(ev.some((e) => e.action === 'stock_opened' && e.entity_type === 'stock_document'));
  assert.ok(ev.some((e) => e.action === 'stock_draft_deleted' && e.entity_type === 'stock_draft'));
  no500(app);
});

test('IA4 الأرصدة والحركات: صف لكل متغير بأعمدة مخازنه، وحركة برقم مستندها والرصيد بعدها، وفلاتر وترقيم', async () => {
  const { app, boss, make, item } = await shop();
  const vs = [];
  for (let i = 0; i < 3; i++) vs.push((await item(await make(`صنف ${i}`))).variants[0].id);
  must(await boss.run('stock.open', { warehouse: W1, lines: vs.map((v, i) => ({ variant: v, qty: i + 1, cost: 2 })) }), 200);
  must(await boss.run('stock.adjust', { warehouse: W1, lines: [{ variant: vs[0], qty: -1 }], reason: 'جرد يدوي' }), 200);
  const bal = must(await boss.get(`${P}/stock-balances`), 200).body.items;
  assert.deepEqual(bal.map((r) => [r.id, n3(r.total), r.warehouses.map((w) => w.warehouse)]), [[vs[0], 0, [W1]], [vs[1], 2, [W1]], [vs[2], 3, [W1]]]);
  const mv = must(await boss.get(`${P}/stock-movements?variant=${vs[0]}`), 200).body.items;
  assert.deepEqual(mv.map((m) => [m.type, n3(m.qty), n3(m.on_hand_after)]), [['adjustment', -1, 0], ['opening', 1, 1]]);
  assert.match(mv[1].number, /-ST-\d{4}-\d{6}$/);
  assert.equal(must(await boss.get(`${P}/stock-movements?type=adjustment`), 200).body.items.length, 1);
  assert.equal(must(await boss.get(`${P}/stock-movements?from=2000-01-01&to=2000-12-31`), 200).body.items.length, 0);
  // الترقيم: الصفحة التالية تبدأ بعد آخر معرّف بلا تكرار
  const all = must(await boss.get(`${P}/stock-movements`), 200).body.items.map((m) => m.id);
  assert.equal(new Set(all).size, 4);
  const rest = must(await boss.get(`${P}/stock-movements?after=${all[1]}`), 200).body.items.map((m) => m.id);
  assert.deepEqual(rest, all.slice(2));
  // أمين صندوق فرع 2 لا يرى حركات فرع 1
  const cashier = await person(app, 'cashier', { scope: { branch: ID.branch(1, 2) }, mfa: true });
  const r = await cashier.get(`${P}/stock-movements`);
  assert.ok(r.status === 403 || r.body.items.length === 0, JSON.stringify(r.body));
  // ولا يرى أرصدة مخزن فرع 1 في الأرصدة
  const cb = must(await cashier.get(`${P}/stock-balances`), 200).body.items;
  assert.ok(cb.every((x) => x.warehouses.every((w) => w.warehouse !== W1)), JSON.stringify(cb));
  no500(app);
});

test('IA5 الصلاحية: أول المدة لمن يعدّل المخزن، وأمين الصندوق لا يرى المسودات ولا يحفظها', async () => {
  const { app, boss, make, item } = await shop();
  const v = (await item(await make('صنف'))).variants[0].id;
  const draft = rid(await boss.run('opening_stock.save', { warehouse: W1, date: today, lines: [{ variant: v, qty: 1, cost: 1 }] }));
  const cashier = await person(app, 'cashier', { scope: { branch: ID.branch(1) }, mfa: true });
  must(await cashier.get(`${P}/opening-stock`), 403);
  must(await cashier.get(`${P}/opening-stock/${draft}`), 403);
  assert.equal(must(await cashier.run('opening_stock.save', { warehouse: W1, date: today, lines: [] }), 403).body.error, 'FORBIDDEN');
  assert.equal(must(await cashier.run('opening_stock.delete', { draft, version: 1 }), 403).body.error, 'FORBIDDEN');
  // مدير فرع 2 يعدّل مخازن فرعه فقط: مسودة مخزن فرع 1 غير موجودة عنده
  const keeper = await person(app, 'branch_manager', { scope: { branch: ID.branch(1, 2) }, mfa: true });
  must(await keeper.get(`${P}/opening-stock/${draft}`), 404);
  must(await keeper.run('opening_stock.delete', { draft, version: 1 }), 404);
  must(await keeper.run('opening_stock.post', { draft, version: 1 }, { occurredAt: `${today}T12:00:00Z` }), 404);
  no500(app);
});
