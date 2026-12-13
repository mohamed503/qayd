// الكتالوج (R4-01 §6: K1–K10؛ R2-02 §12: 15، 16، 28؛ معايير §13: 1–5، 12، 14).
import assert from 'node:assert/strict';
import test from 'node:test';
import { ID, uid } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, v7 } from './ops-kit.mjs';

const C1 = ID.company(1);
const P = (n = 1) => `/companies/${ID.company(n)}`;

/** شركة 1 بمالك ومقاس ولون. */
async function shop() {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  await boss.run('catalog.define_attribute', { key: 'size', name: 'المقاس', values: ['S', 'M', 'L'] }, { status: 200 });
  await boss.run('catalog.define_attribute', { key: 'color', name: 'اللون', values: ['أزرق', 'أبيض'] }, { status: 200 });
  const attrs = Object.fromEntries(must(await boss.get(`${P()}/attributes`), 200).body.items.map((a) => [a.key, { id: a.id, v: Object.fromEntries(a.values.map((x) => [x.value, x.id])) }]));
  const product = async (variants, extra = {}) => must(await boss.run('catalog.create_product', { kind: 'goods', name: 'قميص', unit: 'قطعة', price: 45, options: [attrs.size.id, attrs.color.id], variants, ...extra }), 200).body.result.id;
  const v = (s, c, extra = {}) => ({ values: [attrs.size.v[s], attrs.color.v[c]], ...extra });
  const read = async (id, who = boss) => must(await who.get(`${P()}/products/${id}`), 200).body;
  return { app, boss, attrs, product, v, read };
}
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);

test('K1 منتج بسمتين وأربعة متغيرات: توليفات وأسعار ومصدرها، وإعادة بلا أثر، وتدقيق', async () => {
  const { app, boss, attrs, v, read } = await shop();
  const op = v7();
  const body = { kind: 'goods', name: 'قميص كلاسيك', unit: 'قطعة', price: 45, options: [attrs.size.id, attrs.color.id],
    variants: [v('M', 'أزرق', { barcodes: ['6221000001'] }), v('L', 'أزرق'), v('M', 'أبيض', { price: 50, sku: 'SH-M-W' }), v('S', 'أبيض')] };
  const r = must(await boss.run('catalog.create_product', body, { op }), 200).body;
  const again = must(await boss.run('catalog.create_product', body, { op }), 200).body;
  assert.deepEqual([again.replayed, again.result], [true, r.result]);
  assert.equal((await app.su.query('SELECT count(*)::int AS n FROM app.products')).rows[0].n, 1);
  const p = await read(r.result.id);
  assert.deepEqual([p.name, p.kind, p.base_unit, Number(p.price), p.options.map((o) => o.key)], ['قميص كلاسيك', 'goods', 'قطعة', 45, ['size', 'color']]);
  assert.equal(p.variants.length, 4);
  const mw = p.variants.find((x) => x.sku === 'SH-M-W');
  assert.deepEqual([mw.price, mw.priceSource, mw.values.map((x) => x.name)], [50, 'variant', ['M', 'أبيض']]);
  const mb = p.variants.find((x) => x.barcodes.length);
  assert.deepEqual([mb.price, mb.priceSource, mb.barcodes[0].barcode], [45, 'product', '6221000001']);
  // مفتاح التوليفة بترتيب السمات، والقاعدة تفحصه
  const combos = (await app.su.query('SELECT combo_key FROM app.product_variants')).rows.map((x) => x.combo_key);
  assert.ok(combos.every((k) => k.split(',').length === 2));
  assert.equal(must(await boss.get(`${P()}/products`), 200).body.items[0].variants, 4);
  const e = (await app.su.query("SELECT action, entity_type, operation_id FROM app.audit_events WHERE entity_id = $1", [r.result.id])).rows;
  assert.deepEqual(e, [{ action: 'product_created', entity_type: 'product', operation_id: op }]);
  // منتج بلا سمات: متغير واحد بلا قيم، والثاني تكرار
  const simple = must(await boss.run('catalog.create_product', { kind: 'goods', name: 'عصير', unit: 'علبة', price: 2.5, options: [], variants: [{ values: [] }] }), 200).body.result.id;
  assert.equal((await read(simple)).variants.length, 1);
  assert.equal(must(await boss.run('catalog.add_variants', { product: simple, variants: [{ values: [] }] }), 409).body.error, 'CONFLICT');
  // خدمة بلا مخزون مقبولة؛ ومال بأكثر من 3 منازل مرفوض
  must(await boss.run('catalog.create_product', { kind: 'service', name: 'تقصير', unit: 'خدمة', price: 5, options: [], variants: [{ values: [] }] }), 200);
  must(await boss.run('catalog.create_product', { kind: 'goods', name: 'x', unit: 'قطعة', price: 1.2345, options: [], variants: [{ values: [] }] }), 422);
  no500(app);
});

test('K2 توليفة مكررة: عشرة متزامنة ⇒ واحدة، والمكررة في الطلب نفسه ⇒ لا شيء', async () => {
  const { app, boss, v, product, read } = await shop();
  const id = await product([v('S', 'أزرق')]);
  const r = await Promise.all(Array.from({ length: 10 }, () => boss.run('catalog.add_variants', { product: id, variants: [v('M', 'أزرق')] })));
  assert.deepEqual(r.map((x) => x.status).sort(), [200, ...Array(9).fill(409)]);
  assert.ok(r.filter((x) => x.status === 409).every((x) => x.body.error === 'CONFLICT'));
  assert.equal((await read(id)).variants.length, 2);
  assert.equal(must(await boss.run('catalog.add_variants', { product: id, variants: [v('L', 'أبيض'), v('L', 'أبيض')] }), 409).body.error, 'CONFLICT');
  assert.equal((await read(id)).variants.length, 2);
  // المعطّل يحرر توليفته، والإعادة إلى النشط مع وجود بديل نشط ⇒ تعارض
  const m = (await read(id)).variants.find((x) => x.values[0].name === 'M');
  must(await boss.run('catalog.update_variant', { variant: m.id, status: 'inactive' }, { expected: 1 }), 200);
  must(await boss.run('catalog.add_variants', { product: id, variants: [v('M', 'أزرق')] }), 200);
  assert.equal(must(await boss.run('catalog.update_variant', { variant: m.id, status: 'active' }, { expected: 2 }), 409).body.error, 'CONFLICT');
  no500(app);
});

test('K3 الباركود: أرقام عربية = لاتينية، واحد لمتغير واحد، عدة للمتغير، وحدة بسعرها، وSKU بلا حالة أحرف', async () => {
  const { app, boss, v, product, read } = await shop();
  const id = await product([v('M', 'أزرق', { barcodes: ['٦٢٢١٠٠٠٠٠١'] }), v('L', 'أزرق', { sku: 'sh-01' })]);
  const [m, l] = (await read(id)).variants.sort((a, b) => (a.values[0].name === 'M' ? -1 : 1));
  assert.equal(m.barcodes[0].barcode, '6221000001');
  for (const code of ['6221000001', '٦٢٢١٠٠٠٠٠١', ' 6221000001 ', '۶۲۲۱۰۰۰۰۰۱']) {
    const f = must(await boss.get(`${P()}/barcodes?code=${encodeURIComponent(code)}`), 200).body;
    assert.deepEqual([f.variant_id, Number(f.price), f.price_source, f.factor * 1, f.unit], [m.id, 45, 'product', 1, 'قطعة'], code);
  }
  assert.equal(must(await boss.run('catalog.add_barcode', { variant: l.id, barcode: '6221000001' }), 409).body.error, 'CONFLICT');
  must(await boss.run('catalog.add_barcode', { variant: m.id, barcode: 'ALT-77' }), 200); // عدة للمتغير
  must(await boss.run('catalog.add_barcode', { variant: l.id, barcode: 'alt-77' }), 200); // الحالة محفوظة: باركود آخر
  must(await boss.run('catalog.add_barcode', { variant: l.id, barcode: '62 21' }), 422);
  // كرتونة 12 بسعرها، وأخرى بلا سعر ⇒ سعر المتغير × العامل
  const unit = must(await boss.run('catalog.add_unit', { variant: m.id, unit: 'كرتونة', factor: 12, price: 500 }), 200).body.result.id;
  must(await boss.run('catalog.add_barcode', { variant: m.id, barcode: 'CTN-1', unit }), 200);
  const half = must(await boss.run('catalog.add_unit', { variant: m.id, unit: 'نصف', factor: 6 }), 200).body.result.id;
  must(await boss.run('catalog.add_barcode', { variant: m.id, barcode: 'HALF-1', unit: half }), 200);
  const ctn = must(await boss.get(`${P()}/barcodes?code=CTN-1`), 200).body;
  assert.deepEqual([ctn.unit, Number(ctn.factor), Number(ctn.price), ctn.price_source], ['كرتونة', 12, 500, 'unit']);
  const hf = must(await boss.get(`${P()}/barcodes?code=HALF-1`), 200).body;
  assert.deepEqual([Number(hf.price), hf.price_source], [270, 'product']);
  must(await boss.run('catalog.add_unit', { variant: m.id, unit: 'كرتونة ', factor: 24 }), 409);
  must(await boss.run('catalog.add_unit', { variant: m.id, unit: 'حبة', factor: 1 }), 422);
  // وحدة متغير آخر لا تُربط بباركود هذا
  must(await boss.run('catalog.add_barcode', { variant: l.id, barcode: 'X-1', unit }), 422);
  must(await boss.run('catalog.remove_barcode', { barcode: 'CTN-1' }), 200);
  must(await boss.get(`${P()}/barcodes?code=CTN-1`), 404);
  must(await boss.get(`${P()}/barcodes?code=`), 404);
  must(await boss.get(`${P()}/barcodes?code=${'9'.repeat(80)}`), 404);
  // SKU بلا حالة أحرف
  assert.equal(must(await boss.run('catalog.add_variants', { product: id, variants: [v('S', 'أزرق', { sku: 'SH-01' })] }), 409).body.error, 'CONFLICT');
  // شركة أخرى: الباركود نفسه مسموح، ولا يُرى منها
  const other = await person(app, 'owner', { n: 2, mfa: true });
  must(await other.run('catalog.create_product', { kind: 'goods', name: 'آخر', unit: 'قطعة', price: 1, options: [], variants: [{ values: [], barcodes: ['6221000001'] }] }, { company: ID.company(2) }), 200);
  assert.notEqual(must(await other.get(`${P(2)}/barcodes?code=6221000001`), 200).body.variant_id, m.id);
  no500(app);
});

test('K4 الثوابت: قيمة لكل سمة ومن سماته، آخر متغير نشط، والسمات لا تتغير، والقاعدة نفسها تفحص', async () => {
  const { app, boss, attrs, v, product, read } = await shop();
  await boss.run('catalog.define_attribute', { key: 'fabric', name: 'الخامة', values: ['قطن'] }, { status: 200 });
  const fabric = must(await boss.get(`${P()}/attributes`), 200).body.items.find((a) => a.key === 'fabric').values[0].id;
  const base = { kind: 'goods', name: 'x', unit: 'قطعة', price: 1, options: [attrs.size.id, attrs.color.id] };
  for (const values of [[attrs.size.v.M], [attrs.size.v.M, attrs.size.v.L], [attrs.size.v.M, fabric], [attrs.size.v.M, attrs.color.v['أزرق'], fabric], [uid(5), attrs.color.v['أزرق']]]) {
    const r = must(await boss.run('catalog.create_product', { ...base, variants: [{ values }] }), 422).body;
    assert.deepEqual([r.error, r.field], ['VALIDATION', 'variants']);
  }
  must(await boss.run('catalog.create_product', { ...base, variants: [] }), 422);
  must(await boss.run('catalog.create_product', { ...base, options: [attrs.size.id, attrs.size.id], variants: [v('M', 'أزرق')] }), 409);
  assert.equal((await app.su.query('SELECT count(*)::int AS n FROM app.products')).rows[0].n, 0);
  const id = await product([v('M', 'أزرق')]);
  const only = (await read(id)).variants[0];
  assert.equal(must(await boss.run('catalog.update_variant', { variant: only.id, status: 'inactive' }, { expected: 1 }), 409).body.error, 'STATE_CONFLICT');
  must(await boss.run('catalog.update_product', { product: id, name: 'x', price: 1, status: 'inactive' }, { expected: 1 }), 200);
  must(await boss.run('catalog.update_variant', { variant: only.id, status: 'inactive' }, { expected: 1 }), 200);
  assert.equal(must(await boss.run('catalog.update_product', { product: id, name: 'x', price: 1, status: 'active' }, { expected: 2 }), 422).body.error, 'VALIDATION');
  // القاعدة: توليفة لا تطابق، سمة تتغير، قيمة تُحذف، منتج يُحذف
  const tx = async (sql, params) => { await app.su.query('BEGIN'); try { await app.su.query(sql, params); await app.su.query('COMMIT'); } catch (e) { await app.su.query('ROLLBACK'); throw e; } };
  await assert.rejects(tx('UPDATE app.product_variants SET combo_key = $1 WHERE id = $2', ['', only.id]), (e) => e.code === '23514');
  await assert.rejects(tx('DELETE FROM app.variant_values WHERE variant_id = $1', [only.id]));
  await assert.rejects(tx('DELETE FROM app.product_options WHERE product_id = $1', [id]));
  await assert.rejects(tx('DELETE FROM app.products WHERE id = $1', [id]));
  await assert.rejects(tx('UPDATE app.products SET activity_id = $1 WHERE id = $2', [ID.activity(1), id]), (e) => e.code === '23514');
  no500(app);
});

test('K5 النطاق: الكاشير يقرأ ولا يكتب، مدير نشاط أ لا يمس نشاط ب، والتكلفة لمن يملك الإدارة', async () => {
  const { app, boss, v, product, read } = await shop();
  const cashier = await person(app, 'cashier', { scope: { branch: ID.branch(1) } });
  const id = await product([v('M', 'أزرق')]);
  const variant = (await read(id)).variants[0].id;
  must(await boss.run('catalog.set_reference_cost', { variant, cost: 22.5, source: 'آخر فاتورة مورد' }), 200);
  assert.equal((await read(id)).variants[0].referenceCost, 22.5);
  const seen = await read(id, cashier);
  assert.equal('referenceCost' in seen.variants[0], false);
  must(await cashier.get(`${P()}/barcodes?code=nothing`), 404);
  for (const [type, payload, expected] of [['catalog.create_product', { kind: 'goods', name: 'x', unit: 'قطعة', options: [], variants: [{ values: [] }] }],
    ['catalog.update_product', { product: id, name: 'x', status: 'active' }, 1], ['catalog.set_reference_cost', { variant, cost: 1, source: 'تخريب' }],
    ['catalog.define_attribute', { key: 'zz', name: 'x', values: [] }], ['templates.apply', { template: 'clothing', activity: ID.activity(1) }]]) {
    assert.equal((await cashier.run(type, payload, { expected })).status, 403, type);
  }
  // مدير بنشاط 1 فقط
  const role = must(await boss.run('roles.create', { key: 'cat_a', name: 'كتالوج نشاط', permissions: ['catalog.manage', 'catalog.view'], limits: [] }), 200).body.result.id;
  const lead = await person(app, null, { mfa: true });
  await app.grant(lead.id, 1, role, { activity: ID.activity(1) });
  const mine = must(await lead.run('catalog.create_product', { kind: 'goods', name: 'لي', unit: 'قطعة', activity: ID.activity(1), options: [], variants: [{ values: [] }] }), 200).body.result.id;
  must(await lead.run('catalog.create_product', { kind: 'goods', name: 'ليس لي', unit: 'قطعة', activity: ID.activity(1, 2), options: [], variants: [{ values: [] }] }), 403);
  must(await lead.run('catalog.create_product', { kind: 'goods', name: 'بلا نشاط', unit: 'قطعة', options: [], variants: [{ values: [] }] }), 403);
  const b = must(await boss.run('catalog.create_product', { kind: 'goods', name: 'ب', unit: 'قطعة', activity: ID.activity(1, 2), options: [], variants: [{ values: [] }] }), 200).body.result.id;
  const x = must(await lead.run('catalog.update_product', { product: b, name: 'y', status: 'active' }, { expected: 1 }), 404).body;
  const y = must(await lead.run('catalog.update_product', { product: uid(77), name: 'y', status: 'active' }, { expected: 1 }), 404).body;
  assert.deepEqual([x.error, x.message], [y.error, y.message]);
  must(await lead.run('catalog.update_product', { product: mine, name: 'لي 2', status: 'active' }, { expected: 1 }), 200);
  assert.equal('referenceCost' in (await read(b, lead)).variants[0], false);
  // شركة أخرى: لا ترى المنتج
  const other = await person(app, 'owner', { n: 2, mfa: true });
  must(await other.get(`${P(2)}/products/${id}`), 404);
  must(await other.get(`${P()}/products/${id}`), 403);
  no500(app);
});

test('K6 القوالب بيانات: تطبيق الملابس، الإعادة بلا تكرار، ما عدّله التاجر باقٍ، ولا اسم قطاع في المنطق', async () => {
  const { app, boss } = await shop();
  // التاجر أضاف لوناً خاصاً قبل القالب
  const color = must(await boss.get(`${P()}/attributes`), 200).body.items.find((a) => a.key === 'color');
  must(await boss.run('catalog.add_attribute_values', { definition: color.id, values: ['زيتي'] }), 200);
  must(await boss.run('templates.apply', { template: 'clothing', activity: ID.activity(1) }), 200);
  const once = must(await boss.get(`${P()}/attributes`), 200).body.items;
  assert.deepEqual(once.map((a) => a.key).sort(), ['color', 'material', 'model', 'season', 'size']);
  const vals = (k) => once.find((a) => a.key === k).values.map((x) => x.value);
  assert.ok(vals('color').includes('زيتي') && vals('color').includes('أسود') && vals('color').filter((x) => x === 'أزرق').length === 1);
  assert.deepEqual(vals('size'), ['S', 'M', 'L', 'XS', 'XL', 'XXL']);
  must(await boss.run('templates.apply', { template: 'clothing', activity: ID.activity(1) }), 200);
  assert.deepEqual(must(await boss.get(`${P()}/attributes`), 200).body.items, once);
  assert.equal((await app.su.query('SELECT count(*)::int AS n FROM app.template_applications')).rows[0].n, 1);
  must(await boss.run('templates.apply', { template: 'shoes', activity: ID.activity(1, 2) }), 200);
  must(await boss.run('templates.apply', { template: 'cars', activity: ID.activity(1) }), 404);
  must(await boss.run('templates.apply', { template: 'bags', activity: uid(9) }), 404);
  // قطاع جديد = بذور فقط، ولا شرط باسم قطاع في أي دالة
  const named = await app.su.query(`SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname LIKE 'app%' AND p.prosrc ~* '(clothing|shoes|bags|pharmacy|phones|electronics|''general'')'`);
  assert.deepEqual(named.rows, []);
  no500(app);
});

test('K7 التركيبة بلا دورات: مباشرة وغير مباشرة ومن نفسه، والاستبدال كامل', async () => {
  const { app, boss } = await shop();
  const mk = async (name) => { const id = must(await boss.run('catalog.create_product', { kind: 'goods', name, unit: 'قطعة', options: [], variants: [{ values: [] }] }), 200).body.result.id;
    return must(await boss.get(`${P()}/products/${id}`), 200).body.variants[0].id; };
  const [a, b, c] = [await mk('طقم'), await mk('قميص'), await mk('بنطال')];
  must(await boss.run('catalog.set_recipe', { variant: a, components: [{ variant: b, qty: 1 }, { variant: c, qty: 1, wastePct: 2.5 }] }), 200);
  must(await boss.run('catalog.set_recipe', { variant: b, components: [{ variant: c, qty: 2 }] }), 200);
  for (const [v, comp] of [[c, a], [b, a], [a, a]]) assert.equal(must(await boss.run('catalog.set_recipe', { variant: v, components: [{ variant: comp, qty: 1 }] }), 422).body.field, 'components');
  // متزامنان يصنعان دورة لو مرّا معاً: واحد فقط
  const [d, e] = [await mk('د'), await mk('هـ')];
  const r = await Promise.all([boss.run('catalog.set_recipe', { variant: d, components: [{ variant: e, qty: 1 }] }), boss.run('catalog.set_recipe', { variant: e, components: [{ variant: d, qty: 1 }] })]);
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 422]);
  must(await boss.run('catalog.set_recipe', { variant: a, components: [{ variant: c, qty: 3 }] }), 200);
  assert.deepEqual((await app.su.query('SELECT component_variant_id AS c, qty FROM app.recipes WHERE output_variant_id = $1', [a])).rows.map((x) => [x.c, Number(x.qty)]), [[c, 3]]);
  no500(app);
});

test('K8 التصنيف: أربعة مستويات (R6-2B)، والاسم فريد تحت أبيه بعد التطبيع', async () => {
  const { app, boss } = await shop();
  const cat = (name, parent) => boss.run('catalog.create_category', { name, parent });
  const root = must(await cat('ملابس'), 200).body.result.id;
  const mid = must(await cat('رجالي', root), 200).body.result.id;
  const leaf = must(await cat('قمصان', mid), 200).body.result.id;
  const l4 = must(await cat('أكمام قصيرة', leaf), 200).body.result.id; // R6-2B: الرابع مقبول، والخامس مرفوض
  assert.equal(must(await cat('قطن', l4), 422).body.error, 'VALIDATION');
  assert.equal(must(await cat('رجالي  ', root), 409).body.error, 'CONFLICT');
  must(await cat('رجالي', mid), 200);
  must(await cat('ملابس'), 409);
  must(await cat('x', uid(3)), 422);
  assert.deepEqual(must(await boss.get(`${P()}/categories`), 200).body.items.map((x) => x.depth).sort(), [1, 2, 3, 3, 4]);
  const id = must(await boss.run('catalog.create_product', { kind: 'goods', name: 'قميص', unit: 'قطعة', category: leaf, options: [], variants: [{ values: [] }] }), 200).body.result.id;
  assert.equal((await app.su.query('SELECT category_id FROM app.products WHERE id = $1', [id])).rows[0].category_id, leaf);
  no500(app);
});

test('K9 التعديل بالنسخة: فروق التدقيق للسعر والحالة، والمتغير يرث سعر المنتج ما لم يُحدَّد', async () => {
  const { app, boss, v, product, read } = await shop();
  const id = await product([v('M', 'أزرق'), v('L', 'أزرق')]);
  must(await boss.run('catalog.update_product', { product: id, name: 'قميص', price: 40, status: 'active', reason: 'تخفيض الموسم' }, { expected: 1 }), 200);
  assert.deepEqual(must(await boss.run('catalog.update_product', { product: id, name: 'قميص', price: 30, status: 'active' }, { expected: 1 }), 409).body.details, { currentVersion: 2 });
  const ch = (await app.su.query("SELECT c.field, c.old_value AS o, c.new_value AS n, e.reason FROM app.audit_changes c JOIN app.audit_events e ON e.id = c.event_id WHERE e.action = 'product_updated'")).rows;
  assert.deepEqual(ch, [{ field: 'price', o: 45, n: 40, reason: 'تخفيض الموسم' }]);
  const [m] = (await read(id)).variants;
  assert.deepEqual([m.price, m.priceSource], [40, 'product']);
  must(await boss.run('catalog.update_variant', { variant: m.id, price: 38, label: 'عرض', status: 'active' }, { expected: 1 }), 200);
  const after = (await read(id)).variants.find((x) => x.id === m.id);
  assert.deepEqual([after.price, after.priceSource, after.label], [38, 'variant', 'عرض']);
  const vc = (await app.su.query("SELECT c.field FROM app.audit_changes c JOIN app.audit_events e ON e.id = c.event_id WHERE e.action = 'variant_updated' ORDER BY 1")).rows.map((x) => x.field);
  assert.deepEqual(vc, ['label', 'price']);
  no500(app);
});

test('K10 خطة الباركود على 200 ألف: مسح فهرس المفتاح وحده', async () => {
  const { app, product, v } = await shop();
  const id = await product([v('M', 'أزرق')]);
  const variant = (await app.su.query('SELECT id FROM app.product_variants WHERE product_id = $1', [id])).rows[0].id;
  await app.su.query(`INSERT INTO app.variant_barcodes (company_id, barcode, variant_id) SELECT $1, 'B' || g, $2 FROM generate_series(1, 200000) g`, [C1, variant]);
  await app.su.query('ANALYZE app.variant_barcodes');
  const plan = (await app.su.query(`EXPLAIN (FORMAT JSON) SELECT variant_id FROM app.variant_barcodes b WHERE b.company_id = $1 AND b.barcode = app_private.norm_code($2)`, [C1, 'B77777'])).rows[0]['QUERY PLAN'][0].Plan;
  assert.match(plan['Node Type'], /Index (Only )?Scan/);
  assert.equal(plan['Index Name'], 'variant_barcodes_pkey');
});
