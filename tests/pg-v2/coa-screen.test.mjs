// R6-1 T7: ما تحتاجه شاشتا دليل الحسابات وشجرة الفئات من الخادم. الحسابات: القائمة تُرجع المدة (شارة متداول/غير متداول)،
// والإضافة بلا رقم تأخذ التالي تحت الأب، وابن جذر الأصول يحتاج المدة، ولا مستوى خامس (لذا الواجهة تفرض «ترحيلي» في الرابع).
import assert from 'node:assert/strict';
import test from 'node:test';
import { must, startApp } from './app.mjs';
import { person } from './ops-kit.mjs';

const rid = (r) => must(r, 200).body.result.id;

test('S1 القائمة تُرجع المدة، والإضافة تأخذ الرقم التالي، والمستوى الخامس مرفوض', async () => {
  const app = await startApp();
  const founder = await person(app, null, { n: 0, mfa: true });
  const spec = { name: 'شاشة الدليل', currency: 'LYD', timezone: 'Africa/Tripoli', activity: { name: 'عام', sector: 'general' }, branch: { name: 'الرئيسي' }, warehouse: { name: 'المحل' } };
  const company = rid(await founder.run('org.create_company', spec));
  const run = (type, payload) => founder.run(type, payload, { company });
  const all = async () => {
    const out = [];
    let after = '';
    for (;;) {
      const page = must(await founder.get(`/companies/${company}/accounts${after}`), 200).body;
      out.push(...page.items);
      if (!page.next) return new Map(out.map((a) => [a.code, a]));
      after = `?after=${page.next}`;
    }
  };

  let byCode = await all();
  assert.equal(byCode.get('11').term, 'current');
  assert.equal(byCode.get('12').term, 'non_current');
  assert.equal(byCode.get('1').term, null);
  assert.ok('term' in byCode.get('4'));

  const id = rid(await run('accounts.create', { name: 'صندوق فرع بنغازي', parent: byCode.get('1101').id, posting: true }));
  byCode = await all();
  assert.equal(byCode.get('1101005').id, id);
  assert.equal(byCode.get('1101005').term, 'current'); // يرث مدة أبيه

  assert.equal(must(await run('accounts.create', { name: 'بلا مدة', parent: byCode.get('1').id, posting: false }), 422).body.field, 'term');
  const l2 = rid(await run('accounts.create', { name: 'أصول أخرى', parent: byCode.get('1').id, posting: false, term: 'non_current' }));
  byCode = await all();
  assert.equal(byCode.get('13').id, l2);

  const l4 = rid(await run('accounts.create', { name: 'تجميعي رابع', parent: byCode.get('1101').id, posting: false }));
  assert.equal(must(await run('accounts.create', { name: 'خامس', parent: l4, posting: true }), 422).body.field, 'parent');
  assert.equal(must(await run('accounts.create', { name: 'تحت ترحيلي', parent: id, posting: true }), 422).body.field, 'parent');
});

test('S2 الفئات بثلاثة أرقام لكل مستوى: 001 ثم 001001 ثم 001001001، ولا مستوى رابع', async () => {
  const app = await startApp();
  const founder = await person(app, null, { n: 0, mfa: true });
  const spec = { name: 'شاشة الفئات', currency: 'LYD', timezone: 'Africa/Tripoli', activity: { name: 'عام', sector: 'general' }, branch: { name: 'الرئيسي' }, warehouse: { name: 'المحل' } };
  const company = rid(await founder.run('org.create_company', spec));
  const run = (payload) => founder.run('catalog.create_category', payload, { company });
  const l1 = rid(await run({ name: 'ملابس رجالية' }));
  rid(await run({ name: 'ملابس نسائية' }));
  const l2 = rid(await run({ name: 'قمصان', parent: l1 }));
  const l3 = rid(await run({ name: 'قمصان رسمية', parent: l2 }));
  const r4 = await run({ name: 'رابع', parent: l3 });
  assert.equal(r4.status, 422, JSON.stringify(r4.body));
  const items = must(await founder.get(`/companies/${company}/categories`), 200).body.items;
  assert.deepEqual(items.map((c) => c.code).sort(), ['001', '001001', '001001001', '002']);
  assert.deepEqual(items.find((c) => c.id === l3).depth, 3);
});

test('S3 إعدادات الترقيم: العروض لكل كيان وأنواع المستندات، والفروع تُرجع اختصارها', async () => {
  const app = await startApp();
  const founder = await person(app, null, { n: 0, mfa: true });
  const spec = { name: 'شاشة الترقيم', currency: 'LYD', timezone: 'Africa/Tripoli', activity: { name: 'عام', sector: 'general' }, branch: { name: 'الرئيسي' }, warehouse: { name: 'المحل' } };
  const company = rid(await founder.run('org.create_company', spec));
  const { items, next } = must(await founder.get(`/companies/${company}/numbering`), 200).body;
  assert.equal(next, null);
  const widths = (e) => items.filter((r) => r.kind === 'scheme' && r.key === e).map((r) => r.width);
  assert.deepEqual(widths('account'), [1, 1, 2, 3]);
  assert.deepEqual(widths('category'), [3, 3, 3]);
  const si = items.find((r) => r.kind === 'document' && r.key === 'invoice');
  assert.deepEqual([si.prefix, si.name], ['SI', 'فاتورة مبيعات']);
  const branches = must(await founder.get(`/companies/${company}/branches`), 200).body.items;
  assert.deepEqual(branches.map((b) => b.doc_prefix), ['B01']);
});
