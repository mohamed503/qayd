// الكتالوج الاحترافي (R6-4، K1–K18): قاموس الوحدات، سلسلة التعبئة، قفل الوحدة الأساسية، الحقول المخصصة، والاستيراد الذكي.
// كل اختبار من شركة جديدة فارغة.
import assert from 'node:assert/strict';
import test from 'node:test';
import { must, startApp } from './app.mjs';
import { person } from './ops-kit.mjs';

const rid = (r) => must(r, 200).body.result.id;
const why = (r, status, error) => { const b = must(r, status).body; assert.equal(b.error, error, JSON.stringify(b)); return { field: b.field, ...(b.details ?? {}) }; };
const SPEC = { currency: 'LYD', timezone: 'Africa/Tripoli', activity: { name: 'عام', sector: 'general' }, branch: { name: 'الرئيسي' }, warehouse: { name: 'المحل' } };
const num = (x) => (x === null || x === undefined ? null : Number(x));
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);

async function fresh(name) {
  const app = await startApp();
  const su = app.su;
  const owner = await person(app, null, { n: 0, mfa: true });
  const company = rid(await owner.run('org.create_company', { name, ...SPEC }));
  await su.query("UPDATE app.approval_policies SET status = 'retired' WHERE company_id = $1 AND status = 'active'", [company]);
  const run = (type, payload, extra = {}) => owner.run(type, payload, { company, ...extra });
  const get = (path) => owner.get(`/companies/${company}${path}`);
  const one = async (sql, params = []) => (await su.query(sql, [company, ...params])).rows[0];
  const all = async (sql, params = []) => (await su.query(sql, [company, ...params])).rows;
  const branch = (await one('SELECT id FROM app.branches WHERE company_id = $1')).id;
  const wh = (await one('SELECT id FROM app.warehouses WHERE company_id = $1')).id;
  const activity = (await one('SELECT id FROM app.activities WHERE company_id = $1')).id;
  const today = (await su.query("SELECT ((now() AT TIME ZONE 'Africa/Tripoli')::date)::text AS d")).rows[0].d;
  const product = async (pname, extra = {}) => rid(await run('catalog.create_product', { kind: 'goods', name: pname, unit: 'قطعة', activity, price: 5, options: [], variants: [{ values: [] }], ...extra }));
  const variants = async (p) => (await all('SELECT id FROM app.product_variants WHERE company_id = $1 AND product_id = $2 ORDER BY created_at, id', [p])).map((r) => r.id);
  const item = async (p) => must(await get(`/items/${p}`), 200).body;
  const version = async (p) => (await one('SELECT version FROM app.products WHERE company_id = $1 AND id = $2', [p])).version;
  const supplier = async () => rid(await run('parties.create', { kind: 'organization', name: `مورد ${Math.random().toString(36).slice(2, 7)}`, roles: ['supplier'] }));
  const onHand = async (v) => num((await one('SELECT coalesce(sum(on_hand), 0) AS q FROM app.stock_balances WHERE company_id = $1 AND variant_id = $2', [v])).q);
  return { app, su, owner, company, run, get, one, all, branch, wh, activity, today, product, variants, item, version, supplier, onHand };
}

const CHAIN = [
  { unit: 'علبة', contains: 6 },
  { unit: 'كرتونة', contains: 4, parent: 0 },
  { unit: 'صندوق', contains: 2, parent: 1, can_buy: true, buy_default: true, price: 120 },
];

test('CP1 سلسلة التعبئة: صندوق = 2 كرتونة × 4 علب × 6 قطع = 48، وشراء صندوق يُدخل 48 قطعة بتكلفة القطعة', async () => {
  const { app, run, get, one, all, branch, wh, today, product, variants, item, supplier, onHand } = await fresh('كتالوج 1');
  const p = await product('مياه صغيرة');
  const [v] = await variants(p);
  must(await run('catalog.set_packaging', { product: p, levels: CHAIN }), 200);

  const units = await all("SELECT id, unit, factor, contains, parent_unit_id, buy_default, status FROM app.variant_units WHERE company_id = $1 AND variant_id = $2 AND status = 'active' ORDER BY position", [v]);
  assert.deepEqual(units.map((u) => [u.unit, num(u.factor), num(u.contains)]), [['علبة', 6, 6], ['كرتونة', 24, 4], ['صندوق', 48, 2]]);
  assert.equal(units[1].parent_unit_id, units[0].id);
  assert.equal(units[2].parent_unit_id, units[1].id);
  // باركود داخلي لكل مستوى
  assert.equal((await one('SELECT count(*)::int AS n FROM app.variant_barcodes WHERE company_id = $1 AND variant_id = $2 AND unit_id IS NOT NULL', [v])).n, 3);

  // read_item: المستويات والأعلام وسبب القفل
  const card = await item(p);
  assert.equal(card.base_unit_lock, 'packaging');
  const box = card.variants[0].units.find((u) => u.unit === 'صندوق');
  assert.deepEqual([box.parent, box.contains, box.buyDefault, box.canBuy], [units[1].id, 2, true, true]);

  // إعادة الحفظ بالمستويات نفسها وسعر آخر: الصفوف نفسها (لا نسخ جديدة)
  must(await run('catalog.set_packaging', { product: p, levels: CHAIN.map((l, i) => (i === 2 ? { ...l, price: 130 } : l)) }), 200);
  assert.equal((await one('SELECT count(*)::int AS n FROM app.variant_units WHERE company_id = $1 AND variant_id = $2', [v])).n, 3);

  // شراء صندوق واحد بـ 96: 48 قطعة، والقيمة 96 (القطعة 2)
  const sup = await supplier();
  const inv = rid(await run('purchases.save', { branch, warehouse: wh, date: today, supplier: sup, supplier_no: 'W-1', lines: [{ variant: v, unit: units[2].id, qty: 1, price: 96 }] }));
  must(await run('purchases.post', { invoice: inv, version: 1 }), 200);
  assert.equal(await onHand(v), 48);
  const mv = await one('SELECT qty_delta, value_delta FROM app.stock_movements WHERE company_id = $1 AND variant_id = $2', [v]);
  assert.deepEqual([num(mv.qty_delta), num(mv.value_delta)], [48, 96]);
  assert.equal((await item(p)).base_unit_lock, 'movement');

  // تغيير محتوى العلبة بعد الحركة: المستوى القديم يُعطَّل ويبقى بباركوده، ويُنشأ مستوى جديد
  must(await run('catalog.set_packaging', { product: p, levels: [{ unit: 'علبة', contains: 12 }] }), 200);
  const after = await all('SELECT unit, factor, status FROM app.variant_units WHERE company_id = $1 AND variant_id = $2 ORDER BY created_at, position', [v]);
  assert.deepEqual(after.filter((u) => u.status === 'active').map((u) => [u.unit, num(u.factor)]), [['علبة', 12]]);
  assert.equal(after.filter((u) => u.status === 'inactive').length, 3);
  assert.equal((await one('SELECT count(*)::int AS n FROM app.variant_barcodes WHERE company_id = $1 AND variant_id = $2 AND unit_id IS NOT NULL', [v])).n, 4);
  // الفاتورة المرحّلة تُقرأ كما هي
  must(await get(`/purchase-invoices/${inv}`), 200);
  no500(app);
});

test('CP2 مستويات مرفوضة: وحدة خارج القاموس، الوحدة الأساسية، تكرار، أب لاحق، افتراضي بلا سماح، وعامل لا يساوي المحتوى × الأب في القاعدة', async () => {
  const { app, su, company, run, product, variants } = await fresh('كتالوج 2');
  const p = await product('صابون');
  const [v] = await variants(p);
  const bad = async (levels, field) => assert.equal(why(await run('catalog.set_packaging', { product: p, levels }), 422, 'VALIDATION').field, field);
  await bad([{ unit: 'شوال', contains: 10 }], 'unit');
  await bad([{ unit: 'قطعة', contains: 10 }], 'unit');
  await bad([{ unit: 'علبة', contains: 6 }, { unit: 'علبة', contains: 12 }], 'unit');
  await bad([{ unit: 'علبة', contains: 6, parent: 1 }, { unit: 'كرتونة', contains: 4 }], 'parent');
  await bad([{ unit: 'علبة', contains: 6, buy_default: true, can_buy: false }], 'defaults');
  await bad([{ unit: 'علبة', contains: 6, buy_default: true }, { unit: 'كرتونة', contains: 4, parent: 0, buy_default: true }], 'defaults');
  await bad([{ unit: 'علبة', contains: 1 }], 'contains');
  await bad([{ unit: 'علبة', contains: 6 }, { unit: 'كرتونة', contains: 1, parent: 0 }], 'contains');
  // العامل يُفحص في القاعدة لا في الأمر وحده
  must(await run('catalog.set_packaging', { product: p, levels: [{ unit: 'علبة', contains: 6 }] }), 200);
  const parent = (await su.query("SELECT id FROM app.variant_units WHERE company_id = $1 AND variant_id = $2 AND unit = 'علبة'", [company, v])).rows[0].id;
  await assert.rejects(su.query(`INSERT INTO app.variant_units (company_id, id, variant_id, unit, factor, contains, parent_unit_id)
    VALUES ($1, gen_random_uuid(), $2, 'كرتونة', 25, 4, $3)`, [company, v, parent]), (e) => e.code === 'QDVAL' && e.detail === 'factor');
  no500(app);
});

test('CP3 قفل الوحدة الأساسية: يتغير قبل أي شيء، ويُرفض بعد التعبئة أو سطر مسودة أو حركة (BASE_UNIT_LOCKED)', async () => {
  const { app, run, branch, wh, today, product, variants, item, version, supplier } = await fresh('كتالوج 3');
  const p1 = await product('أرز');
  assert.equal((await item(p1)).base_unit_lock, null);
  must(await run('catalog.change_base_unit', { product: p1, unit: 'كجم' }, { expected: await version(p1) }), 200);
  assert.equal((await item(p1)).base_unit, 'كجم');
  assert.equal(why(await run('catalog.change_base_unit', { product: p1, unit: 'برميل' }, { expected: await version(p1) }), 422, 'VALIDATION').field, 'unit');
  must(await run('catalog.set_packaging', { product: p1, levels: [{ unit: 'صندوق', contains: 25 }] }), 200);
  assert.equal(why(await run('catalog.change_base_unit', { product: p1, unit: 'جرام' }, { expected: await version(p1) }), 409, 'STATE_CONFLICT').reason, 'BASE_UNIT_LOCKED');

  // سطر في مسودة فاتورة يقفلها أيضاً
  const p2 = await product('سكر');
  const [v2] = await variants(p2);
  must(await run('purchases.save', { branch, warehouse: wh, date: today, supplier: await supplier(), lines: [{ variant: v2, qty: 1, price: 3 }] }), 200);
  assert.equal((await item(p2)).base_unit_lock, 'document');
  assert.equal(why(await run('catalog.change_base_unit', { product: p2, unit: 'كجم' }, { expected: await version(p2) }), 409, 'STATE_CONFLICT').reason, 'BASE_UNIT_LOCKED');
  no500(app);
});

test('CP4 المتغير الجديد يرث التعبئة الفعّالة، وأكثر من وحدة مسطّحة مسموح', async () => {
  const { app, run, get, one, all, product, variants } = await fresh('كتالوج 4');
  must(await run('catalog.define_attribute', { key: 'color', name: 'اللون', values: ['أحمر', 'أزرق'] }), 200);
  const attr = must(await get('/attributes'), 200).body.items.find((a) => a.key === 'color');
  const val = Object.fromEntries(attr.values.map((x) => [x.value, x.id]));
  const p = await product('قلم', { options: [attr.id], variants: [{ values: [val['أحمر']] }] });
  // وحدتان مسطّحتان (بلا أب) معاً
  must(await run('catalog.set_packaging', { product: p, levels: [{ unit: 'علبة', contains: 10 }, { unit: 'دستة', contains: 12, can_sell: true, sell_default: true }] }), 200);
  must(await run('catalog.add_variants', { product: p, variants: [{ values: [val['أزرق']] }] }), 200);
  const [, blue] = await variants(p);
  const units = await all("SELECT unit, factor, parent_unit_id, sell_default FROM app.variant_units WHERE company_id = $1 AND variant_id = $2 AND status = 'active' ORDER BY position", [blue]);
  assert.deepEqual(units.map((u) => [u.unit, num(u.factor), u.parent_unit_id, u.sell_default]), [['علبة', 10, null, false], ['دستة', 12, null, true]]);
  assert.equal((await one('SELECT count(*)::int AS n FROM app.variant_barcodes WHERE company_id = $1 AND variant_id = $2 AND unit_id IS NOT NULL', [blue])).n, 2);
  // زيادة سعر القيمة تُحفظ وتُقرأ
  must(await run('catalog.set_value_extras', { product: p, extras: [{ value: val['أزرق'], extra: 0.5 }] }), 200);
  const extras = must(await get(`/items/${p}`), 200).body.extras;
  assert.deepEqual(extras.map((e) => [e.value, num(e.extra)]), [[val['أزرق'], 0.5]]);
  no500(app);
});

test('CP5 الحقول المخصصة: نوع وقائمة وحد، وقيمة «في الفاتورة» تظهر في سطر فاتورة الشراء cf، والقاموس يقبل اسماً جديداً ويرفض المكرر', async () => {
  const { app, run, get, branch, wh, today, product, variants, supplier } = await fresh('كتالوج 5');
  const fid = rid(await run('catalog.define_field', { key: 'origin', name: 'بلد المنشأ', type: 'list', options: ['ليبيا', 'تركيا'], invoice_column: true, print: true }));
  const wid = rid(await run('catalog.define_field', { key: 'weight', name: 'الوزن', type: 'number' }));
  assert.equal(why(await run('catalog.define_field', { key: 'origin2', name: 'بلد المنشأ', type: 'text' }), 409, 'STATE_CONFLICT').reason, 'DUPLICATE_NAME');
  const p = await product('زيت');
  const [v] = await variants(p);
  assert.equal(why(await run('catalog.set_field_values', { product: p, values: [{ field: fid, value: 'مصر' }] }), 422, 'VALIDATION').reason, 'FIELD_TYPE');
  assert.equal(why(await run('catalog.set_field_values', { product: p, values: [{ field: wid, value: 'ثقيل' }] }), 422, 'VALIDATION').reason, 'FIELD_TYPE');
  must(await run('catalog.set_field_values', { product: p, values: [{ field: fid, value: 'تركيا' }, { field: wid, value: '١٫٥' }] }), 200);
  const fields = must(await get(`/items/${p}`), 200).body.fields;
  assert.deepEqual(fields.map((f) => f.text).sort(), ['1.5', 'تركيا']);
  // خيار مستعمل لا يُحذف
  const ver = must(await get('/item-fields'), 200).body.items.find((f) => f.id === fid).version;
  assert.equal(why(await run('catalog.update_field', { field: fid, options: ['ليبيا'] }, { expected: ver }), 422, 'VALIDATION').reason, 'OPTION_IN_USE');

  const inv = rid(await run('purchases.save', { branch, warehouse: wh, date: today, supplier: await supplier(), lines: [{ variant: v, qty: 2, price: 7 }] }));
  const line = must(await get(`/purchase-invoices/${inv}`), 200).body.lines[0];
  assert.deepEqual(line.cf, { origin: 'تركيا' });

  // قاموس الوحدات: 13 بذرة، إضافة، ورفض المكرر مطبَّعاً
  const names = must(await get('/unit-names'), 200).body.items;
  assert.equal(names.length, 13);
  must(await run('catalog.add_unit_name', { name: 'شوال', kind: 'count' }), 200);
  assert.equal(why(await run('catalog.add_unit_name', { name: ' كرتونة ', kind: 'count' }), 409, 'STATE_CONFLICT').reason, 'DUPLICATE_NAME');
  no500(app);
});

const ROWS = [
  { row: 2, name: 'قميص', sku: 'SH-R', attrs: { اللون: 'أحمر' }, price: 45, cost: 30, packs: [{ unit: 'كرتونة', contains: 12 }], fields: { origin: 'تركيا' } },
  { row: 3, name: 'قميص', sku: 'SH-B', attrs: { اللون: 'أزرق' }, price: 45, cost: 30, packs: [{ unit: 'كرتونة', contains: 12 }] },
  { row: 4, name: 'عصير', barcode: '6221000000017', unit: 'علبة', price: 2.5 },
];
const NEW_FIELDS = [{ key: 'origin', name: 'بلد المنشأ', type: 'list', options: ['ليبيا', 'تركيا'] }];

test('CP6 الاستيراد: المعاينة تعدّ وتعيد الأخطاء برقم الصف بلا كتابة، وصف خاطئ واحد يمنع الحفظ كله، والبصمة تمنع حفظ ملف تغيّر', async () => {
  const { app, one, run, get } = await fresh('كتالوج 6');
  const count = async () => one('SELECT (SELECT count(*) FROM app.products WHERE company_id = $1)::int AS p, (SELECT count(*) FROM app.item_field_definitions WHERE company_id = $1)::int AS f');
  const before = await count();
  const preview = async (body) => must(await run('catalog.import_preview', body), 200).body.result.preview;

  const ok = await preview({ rows: ROWS, new_fields: NEW_FIELDS });
  assert.deepEqual(ok.errors, []);
  assert.deepEqual([ok.counts.products, ok.counts.variants, ok.counts.packs, ok.counts.new_fields, ok.counts.new_attributes, ok.counts.new_values], [2, 3, 1, 1, 1, 2]);

  const broken = [...ROWS, { row: 5, name: 'ماء', unit: 'شوال', price: -1 }, { row: 6, name: 'شاي', barcode: '6221000000017' }, { row: 7, name: '' }];
  const bad = await preview({ rows: broken, new_fields: NEW_FIELDS });
  assert.deepEqual(bad.errors.map((e) => [e.row, e.reason]), [[5, 'BAD_PRICE'], [5, 'UNKNOWN_UNIT'], [6, 'DUPLICATE_BARCODE'], [7, 'EMPTY_NAME']]);
  assert.deepEqual(await count(), before, 'المعاينة لا تكتب');

  // صف خاطئ واحد: لا شيء يُكتب
  assert.equal(why(await run('catalog.import', { rows: broken, new_fields: NEW_FIELDS, fingerprint: bad.fingerprint }), 409, 'STATE_CONFLICT').reason, 'IMPORT_HAS_ERRORS');
  // بصمة ملف آخر
  assert.equal(why(await run('catalog.import', { rows: ROWS.slice(0, 2), new_fields: NEW_FIELDS, fingerprint: ok.fingerprint }), 409, 'STATE_CONFLICT').reason, 'IMPORT_CHANGED');
  assert.deepEqual(await count(), before);
  no500(app);
});

test('CP7 الاستيراد الناجح: أصناف بمتغيراتها وتعبئتها وتكلفتها المرجعية وحقولها، والمطابقة تُحفظ، وإعادة الملف تتجاهل الموجود', async () => {
  const { app, one, all, run, get } = await fresh('كتالوج 7');
  const mapping = { 'اسم الصنف': 'name', 'اللون': 'attr' };
  const body = { rows: ROWS, new_fields: NEW_FIELDS, mapping };
  const pre = must(await run('catalog.import_preview', body), 200).body.result.preview;
  const done = must(await run('catalog.import', { ...body, fingerprint: pre.fingerprint }), 200).body.result.imported;
  assert.deepEqual([done.products, done.variants, done.packs], [2, 3, 1]);

  const shirt = await one("SELECT id, base_unit FROM app.products WHERE company_id = $1 AND name = 'قميص'");
  const vs = await all("SELECT v.id, v.sku FROM app.product_variants v WHERE v.company_id = $1 AND v.product_id = $2 ORDER BY v.sku", [shirt.id]);
  assert.deepEqual(vs.map((x) => x.sku), ['SH-B', 'SH-R']);
  for (const x of vs) {
    const u = await one("SELECT unit, factor FROM app.variant_units WHERE company_id = $1 AND variant_id = $2 AND status = 'active'", [x.id]);
    assert.deepEqual([u.unit, num(u.factor)], ['كرتونة', 12]);
    const c = await one('SELECT cost, source FROM app.variant_reference_costs WHERE company_id = $1 AND variant_id = $2', [x.id]);
    assert.deepEqual([num(c.cost), c.source], [30, 'استيراد ملف']);
  }
  const card = must(await get(`/items/${shirt.id}`), 200).body;
  assert.deepEqual(card.fields.map((f) => f.text), ['تركيا']);
  assert.equal(card.options.length, 1);
  const juice = await one("SELECT p.base_unit, b.barcode FROM app.products p JOIN app.product_variants v ON v.company_id = p.company_id AND v.product_id = p.id JOIN app.variant_barcodes b ON b.company_id = v.company_id AND b.variant_id = v.id WHERE p.company_id = $1 AND p.name = 'عصير'");
  assert.deepEqual([juice.base_unit, juice.barcode], ['علبة', '6221000000017']);
  assert.deepEqual(must(await get('/import-mapping'), 200).body.mapping, mapping);

  // الملف نفسه مرة ثانية: كل الأصناف «موجود» ولا شيء جديد
  const again = must(await run('catalog.import_preview', body), 200).body.result.preview;
  assert.deepEqual([again.counts.products, again.counts.exists, again.errors.length], [0, 3, 0]);
  assert.deepEqual(again.exists, [2, 3, 4]);
  must(await run('catalog.import', { ...body, fingerprint: again.fingerprint }), 200);
  assert.equal((await one('SELECT count(*)::int AS n FROM app.products WHERE company_id = $1')).n, 2);
  // الاسم وحده يكفي ليُعدّ الصنف موجوداً (K17)، ولو بلا باركود ولا SKU
  const byName = must(await run('catalog.import_preview', { rows: [{ row: 2, name: ' عصير ' }, { row: 3, name: 'ماء' }] }), 200).body.result.preview;
  assert.deepEqual([byName.exists, byName.counts.products], [[2], 1]);
  no500(app);
});
