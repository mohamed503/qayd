// R6-2 الجزء ب (R6-02B-PLAN B0): البراندات، وفلاتر الأصناف لمكوّن الاختيار المشترك، والمستوى الرابع للفئات.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ID } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person } from './ops-kit.mjs';

const C1 = ID.company(1);
const W1 = ID.warehouse(1);
const W2 = ID.warehouse(1, 2);
const P = `/companies/${C1}`;
const rid = (r) => must(r, 200).body.result.id;
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);

async function shop() {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const make = async (name, extra = {}) => rid(await boss.run('catalog.create_product', { kind: 'goods', name, unit: 'قطعة', activity: ID.activity(1), price: 10, options: [], variants: [{ values: [] }], ...extra }));
  const item = async (id) => must(await boss.get(`${P}/items/${id}`), 200).body;
  const ids = async (s) => must(await boss.get(`${P}/items${s}`), 200).body.items.map((x) => x.id);
  return { app, boss, make, item, ids };
}

test('BR1 البراند: إنشاء باسم فريد بعد التطبيع، وربطه بالصنف عند الإنشاء والتعديل، وإزالته بـnone، وفرق التدقيق', async () => {
  const { app, boss, make, item } = await shop();
  const nike = rid(await boss.run('catalog.create_brand', { name: 'نايكي' }));
  assert.equal(must(await boss.run('catalog.create_brand', { name: ' نايكي ' }), 409).body.error, 'CONFLICT');
  const adidas = rid(await boss.run('catalog.create_brand', { name: 'أديداس' }));
  const shoe = await make('حذاء رياضي', { brand: nike });
  let it = await item(shoe);
  assert.deepEqual([it.brand_id, it.brand], [nike, 'نايكي']);
  // بلا brand يبقى، ثم براند آخر، ثم none يزيله
  must(await boss.run('catalog.update_product', { product: shoe, name: 'حذاء رياضي', price: 10, status: 'active' }, { expected: it.version }), 200);
  assert.equal((await item(shoe)).brand_id, nike);
  must(await boss.run('catalog.update_product', { product: shoe, name: 'حذاء رياضي', price: 10, status: 'active', brand: adidas }, { expected: it.version + 1 }), 200);
  it = await item(shoe);
  assert.equal(it.brand, 'أديداس');
  must(await boss.run('catalog.update_product', { product: shoe, name: 'حذاء رياضي', price: 10, status: 'active', brand: 'none' }, { expected: it.version }), 200);
  assert.equal((await item(shoe)).brand_id, null);
  const ch = (await app.su.query("SELECT c.field, c.old_value AS o, c.new_value AS n FROM app.audit_changes c JOIN app.audit_events e ON e.id = c.event_id WHERE e.action = 'product_updated' AND e.entity_id = $1 ORDER BY e.at, e.id", [shoe])).rows;
  assert.deepEqual(ch, [{ field: 'brand', o: nike, n: adidas }, { field: 'brand', o: adidas, n: null }]);
  // براند موقوف أو من خارج الشركة أو قيمة غير صالحة: 422 بحقل brand
  const b = must(await boss.get(`${P}/brands`), 200).body.items.find((x) => x.id === adidas);
  must(await boss.run('catalog.update_brand', { brand: adidas, name: 'أديداس', status: 'inactive' }, { expected: b.version }), 200);
  assert.equal(must(await boss.run('catalog.update_product', { product: shoe, name: 'حذاء رياضي', price: 10, status: 'active', brand: adidas }, { expected: it.version + 1 }), 422).body.field, 'brand');
  assert.equal(must(await boss.run('catalog.create_brand', { name: '' }), 422).body.field, 'name');
  const ev = (await app.su.query("SELECT entity_type FROM app.audit_events WHERE action = 'brand_created' LIMIT 1")).rows[0];
  assert.equal(ev.entity_type, 'brand');
  // أمين الصندوق يقرأ البراندات ولا ينشئها
  const cashier = await person(app, 'cashier', { mfa: true });
  must(await cashier.get(`${P}/brands`), 200);
  must(await cashier.run('catalog.create_brand', { name: 'بوما' }), 403);
  no500(app);
});

test('BR2 فلاتر الأصناف: الفئة ببادئة رقمها حتى المستوى الرابع، والبراند وبلا براند، والرصيد في المخزن in/out/le', async () => {
  const { app, boss, make, ids } = await shop();
  const cat = (name, parent) => boss.run('catalog.create_category', { name, parent });
  const l1 = rid(await cat('ملابس'));
  const l2 = rid(await cat('ملابس رجالية', l1));
  const l3 = rid(await cat('سراويل', l2));
  const l4 = rid(await cat('جينز', l3));
  assert.equal(must(await cat('أزرق', l4), 422).body.error, 'VALIDATION');
  const cats = must(await boss.get(`${P}/categories`), 200).body.items;
  const code = (id) => cats.find((x) => x.id === id).code;
  assert.equal(code(l4).length, 12);
  assert.ok(code(l4).startsWith(code(l3)) && code(l3).startsWith(code(l2)) && code(l2).startsWith(code(l1)));
  const nike = rid(await boss.run('catalog.create_brand', { name: 'ليفايز' }));
  const jeans = await make('جينز أزرق', { category: l4, brand: nike });
  const cloth = await make('سروال قماش', { category: l3 });
  const shirt = await make('قميص', { category: l2 });
  const v = async (id) => must(await boss.get(`${P}/items/${id}`), 200).body.variants[0].id;
  must(await boss.run('stock.open', { warehouse: W1, lines: [{ variant: await v(jeans), qty: 3, cost: 20 }, { variant: await v(shirt), qty: 9, cost: 5 }] }), 200);
  const s = (x) => x.sort();
  assert.deepEqual(s(await ids(`?category=${code(l1)}`)), s([jeans, cloth, shirt]));
  assert.deepEqual(s(await ids(`?category=${code(l3)}`)), s([jeans, cloth]));
  assert.deepEqual(await ids(`?category=${code(l4)}`), [jeans]);
  assert.deepEqual(await ids(`?category=${code(l1)}&brand=${nike}`), [jeans]);
  assert.deepEqual(s(await ids(`?category=${code(l1)}&brand=none`)), s([cloth, shirt]));
  assert.deepEqual(s(await ids(`?category=${code(l1)}&warehouse=${W1}&stock=in`)), s([jeans, shirt]));
  assert.deepEqual(await ids(`?category=${code(l1)}&warehouse=${W1}&stock=out`), [cloth]);
  assert.deepEqual(s(await ids(`?category=${code(l1)}&warehouse=${W1}&stock=le&le=3`)), s([jeans, cloth]));
  assert.deepEqual(s(await ids(`?category=${code(l1)}&warehouse=${W2}&stock=out`)), s([jeans, cloth, shirt]));
  const row = must(await boss.get(`${P}/items?category=${code(l4)}&warehouse=${W1}`), 200).body.items[0];
  assert.deepEqual([row.category_code, row.brand, Number(row.on_hand)], [code(l4), 'ليفايز', 3]);
  // قيم غير صالحة: 422 بحقلها
  assert.equal(must(await boss.get(`${P}/items?category=ab`), 422).body.field, 'category');
  assert.equal(must(await boss.get(`${P}/items?brand=x`), 422).body.field, 'brand');
  assert.equal(must(await boss.get(`${P}/items?stock=low`), 422).body.field, 'stock');
  assert.equal(must(await boss.get(`${P}/items?warehouse=bad`), 422).body.field, 'warehouse');
  // مخزن لا يراه السائل: 404
  const cashier = await person(app, 'cashier', { scope: { branch: ID.branch(1, 2) }, mfa: true });
  must(await cashier.get(`${P}/items?warehouse=${W1}&stock=out`), 404);
  no500(app);
});
