// R6-1 T7: ما تحتاجه شاشة دليل الحسابات من الخادم: القائمة تُرجع المدة (شارة متداول/غير متداول)،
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
