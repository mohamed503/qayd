// محرك القيود (R5-01 §4: G1–G12؛ R2-04B §10: B2، B3، B4، B5، B14، B16).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { BULK, ID, uid } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person } from './ops-kit.mjs';

const C1 = ID.company(1);
const P = (n = 1) => `/companies/${ID.company(n)}`;
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
const today = async (su, plus = 0) => (await su.query("SELECT ((now() AT TIME ZONE 'Africa/Tripoli')::date + $1::int)::text AS d", [plus])).rows[0].d;
const acc = async (su, code, c = C1) => (await su.query('SELECT id FROM app.accounts WHERE company_id = $1 AND code = $2', [c, code])).rows[0]?.id;
const resolve = async (su, role, date, b = null, a = null, cat = null, wk = null) =>
  (await su.query('SELECT app_private.resolve_account($1, $2, $3::date, $4, $5, $6, $7) AS id', [C1, role, date, b, a, cat, wk])).rows[0].id;
const effective = async (su, event, date) => (await su.query('SELECT * FROM app_private.effective_rules($1, $2, $3::date)', [C1, event, date])).rows[0];
// قاعدة البيع في القالب كما هي (للتعديل في الاختبار)
const SALE = [
  { line: 1, group: 1, side: 'debit', amount: 'total', role: 'treasury' }, { line: 2, group: 1, side: 'credit', amount: 'revenue', role: 'sales_revenue' },
  { line: 3, group: 1, side: 'debit', amount: 'discount', role: 'sales_discount' }, { line: 4, group: 1, side: 'credit', amount: 'tax', role: 'tax_payable' },
  { line: 5, group: 2, side: 'debit', amount: 'total', role: 'receivables' }, { line: 6, group: 2, side: 'credit', amount: 'revenue', role: 'sales_revenue' },
  { line: 7, group: 2, side: 'debit', amount: 'discount', role: 'sales_discount' }, { line: 8, group: 2, side: 'credit', amount: 'tax', role: 'tax_payable' },
  { line: 9, group: 3, side: 'debit', amount: 'cost', role: 'cogs' }, { line: 10, group: 3, side: 'credit', amount: 'cost', role: 'inventory' },
];
const SALE_IF = [{ group: 1, attribute: 'settlement', operator: 'eq', values: ['cash'] }, { group: 2, attribute: 'settlement', operator: 'eq', values: ['credit'] }];

async function books() {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  return { app, boss, su: app.su };
}

/** تقييم بقيم عشوائية: المبالغ الأساسية أعداد صحيحة، والمشتقة من المتطابقات. متوازنة إن كان مجموع كل مجموعة صفراً في سحبين. */
function numericBalanced(event, lines, ids) {
  for (let draw = 0; draw < 2; draw += 1) {
    const base = {};
    const val = (k) => {
      if (ids[event]?.[k]) return ids[event][k].reduce((s, [t, c]) => s + c * val(t), 0);
      base[k] ??= 1 + crypto.randomInt(1_000_000);
      return base[k];
    };
    const sums = {};
    for (const l of lines) sums[l.group] = (sums[l.group] ?? 0) + (l.side === 'debit' ? 1 : -1) * val(l.amount);
    if (Object.values(sums).some((s) => s !== 0)) return false;
  }
  return true;
}

test('G1 شركة جديدة بدفتر كامل: الدليل والملف وحساب لكل دور في القالب', async () => {
  const { app, su } = await books();
  const founder = await person(app, null, { n: 0, mfa: true });
  const spec = { name: 'متجر جديد', currency: 'LYD', timezone: 'Africa/Tripoli', activity: { name: 'عام', sector: 'general' }, branch: { name: 'الرئيسي' }, warehouse: { name: 'المحل' } };
  const c = must(await founder.run('org.create_company', spec), 200).body.result.id;
  const n = async (t, co) => (await su.query(`SELECT count(*)::int AS n FROM app.${t} WHERE company_id = $1`, [co])).rows[0].n;
  for (const co of [c, C1]) {
    assert.equal(await n('accounts', co), 83); // R6-4B: + تكاليف شراء تحت التوزيع (1103004) · R6-1: دليل v2 بأربعة مستويات
    assert.equal(await n('account_determination', co), 50); // R6-7: + مخزون الفحص (inventory_quarantine) · R6-6: + خزينة البطاقة للبيع (card_treasury) · R6-4B: + landed_cost_clearing · R6-3B: + الحساب المقابل (counter_account) · R5-3: ‏45 افتراضياً + المخزون لمخزن العبور (1121)
    const p = (await su.query('SELECT template_key, template_version, rounding_cap, tax_regime, inventory_method FROM app.accounting_profiles WHERE company_id = $1', [co])).rows[0];
    assert.deepEqual([p.template_key, p.template_version, p.rounding_cap, p.tax_regime, p.inventory_method], ['general', 2, '0.010', 'none', 'perpetual'] /* R6-1: v2 الافتراضي */);
  }
  // كل دور في قواعد القالب له حساب يطابقه نوعاً ومراقبة
  const missing = (await su.query(`SELECT DISTINCT l.role FROM app.template_rule_lines l
    WHERE app_private.resolve_account($1, l.role, current_date) IS NULL`, [c])).rows;
  assert.deepEqual(missing, []);
  const tree = (await su.query(`SELECT count(*)::int AS n FROM app.accounts a JOIN app.accounts p ON p.company_id = a.company_id AND p.id = a.parent_id
    WHERE a.company_id = $1 AND NOT p.is_posting AND p.type = a.type`, [c])).rows[0].n;
  assert.equal(tree, 78); // R6-1: كل حساب غير الجذور الخمسة تحت أب تجميعي من نوعه (83 − 5؛ R6-4B: + 1103004)
  no500(app);
});

test('G2 قواعد القالب كلها متوازنة رمزياً، وحالة ذهبية بأرقام', async () => {
  const { su } = await books();
  const bad = (await su.query(`SELECT s.event_key FROM app.template_rule_sets s
    WHERE app_private.rule_unbalanced(s.event_key, app_private.template_lines(s.template_key, s.version, s.event_key))`)).rows;
  assert.deepEqual(bad, []);
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.template_rule_sets')).rows[0].n, 148); // R6-9: +5 أحداث توريد × 2 // R6-8: + تحويل العربون رصيداً وتسويته ومطالبة الفقد ومصروفه (deposit_to_credit, deposit_settled, courier_loss_claim, courier_loss_expense) × 2 · R6-7: + مرتجع المبيعات (sales_return) وتحرير الفحص (stock_quarantine_release) × 2 · R6-6: + حدث فاتورة البيع (sales_invoice) × 2 · R6-4B: + 5 أحداث × 2 (فرق الشراء، التكاليف إثباتاً وتوزيعاً، المرتجع إشعاراً وإخراجاً) · R6-3B: + 8 أحداث × 2 (تسوية القبض والصرف، سندا الحساب العام، صرف العملة وفرقه، سداد السلفة) · R6-1: قواعد v1 منسوخة إلى v2 (49 × 2) · R5-8: + 8 أحداث الافتتاح · R5-5: + 5 فروق العملة · R5-3: + stock_writedown وعكسه · R5-4: + 5 (المخصص وردّه والشطب والاسترداد وعجز التحويل)
  // بيع آجل: إيراد 100، خصم 10، ضريبة 0 ⇒ إجمالي 90؛ تكلفة 60. مجموعة النقد لا تنطبق.
  const amounts = { revenue: 100, discount: 10, tax: 0, total: 90, cost: 60 };
  const lines = SALE.filter((l) => l.group !== 1).map((l) => [l.role, (l.side === 'debit' ? 1 : -1) * amounts[l.amount]]);
  assert.equal(lines.reduce((s, [, v]) => s + v, 0), 0);
  assert.deepEqual(lines.filter(([, v]) => v), [['receivables', 90], ['sales_revenue', -100], ['sales_discount', 10], ['cogs', 60], ['inventory', -60]]);
  // التسليم بعربون: محصَّل 70 + عربون 30 − ضريبة 0 = إيراد 100
  const del = (await su.query("SELECT app_private.rule_unbalanced('courier_delivered', app_private.template_lines('general', 1::smallint, 'courier_delivered')) AS u")).rows[0].u;
  assert.equal(del, false);
});

test('G3 (B2) 10,000 مجموعة قواعد عشوائية: حكم المحرك = التقييم بقيم عشوائية، ولا تُفعَّل غير المتوازنة', async () => {
  const { app, boss, su } = await books();
  const src = (await su.query("SELECT event_key, key FROM app.accounting_event_sources WHERE kind = 'amount'")).rows;
  const amounts = {};
  for (const r of src) (amounts[r.event_key] ??= []).push(r.key);
  const ids = {};
  for (const r of (await su.query('SELECT event_key, amount_key, term_key, coefficient FROM app.accounting_event_identities')).rows) {
    ((ids[r.event_key] ??= {})[r.amount_key] ??= []).push([r.term_key, r.coefficient]);
  }
  const events = Object.keys(amounts);
  const pick = (a) => a[crypto.randomInt(a.length)];
  const sets = [];
  for (let i = 0; i < 10_000; i += 1) {
    const event = pick(events);
    const lines = [];
    const groups = 1 + crypto.randomInt(3);
    for (let g = 1; g <= groups; g += 1) {
      const pairs = 1 + crypto.randomInt(3);
      for (let k = 0; k < pairs; k += 1) {
        const a = pick(amounts[event]);
        const d = crypto.randomInt(2) ? 'debit' : 'credit';
        lines.push({ group: g, side: d, amount: a, role: 'cogs' });
        // نصفها متوازن بالبناء: الطرف المقابل بالمبلغ نفسه أو بحدود متطابقته
        const terms = ids[event]?.[a];
        const back = d === 'debit' ? 'credit' : 'debit';
        if (terms && crypto.randomInt(2)) for (const [t, c] of terms) lines.push({ group: g, side: c > 0 ? back : d, amount: t, role: 'cogs' });
        else lines.push({ group: g, side: back, amount: a, role: 'cogs' });
      }
    }
    if (crypto.randomInt(2)) { // إفساد سطر
      const l = lines[crypto.randomInt(lines.length)];
      if (crypto.randomInt(2)) l.side = l.side === 'debit' ? 'credit' : 'debit'; else l.amount = pick(amounts[event]);
    }
    lines.forEach((l, j) => { l.line = j + 1; });
    sets.push({ event, lines });
  }
  const got = (await su.query(`SELECT app_private.rule_unbalanced(x ->> 'event', x -> 'lines') AS u
    FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS t (x, o) ORDER BY o`, [JSON.stringify(sets)])).rows.map((r) => !r.u);
  const want = sets.map((s) => numericBalanced(s.event, s.lines, ids));
  const diff = want.findIndex((w, i) => w !== got[i]);
  assert.equal(diff, -1, diff >= 0 ? JSON.stringify(sets[diff]) : '');
  const balanced = want.filter(Boolean).length;
  assert.ok(balanced > 2000 && balanced < 8000, String(balanced));
  // عبر الأوامر: مجموعة غير متوازنة تُحفظ مسودة ولا تتجاوز التحقق، فلا تفعيل
  const d = await today(su, 1);
  const lines = SALE.map((l) => (l.line === 9 ? { ...l, amount: 'revenue' } : l));
  const rs = must(await boss.run('rules.draft', { event: 'sale', valid_from: d, lines, conditions: SALE_IF }), 200).body.result.id;
  assert.equal(must(await boss.run('rules.validate', { rule_set: rs }), 409).body.error, 'STATE_CONFLICT');
  assert.equal(must(await boss.run('rules.activate', { rule_set: rs, reason: 'تجربة' }), 409).body.error, 'STATE_CONFLICT');
  assert.equal((await su.query('SELECT status FROM app.posting_rule_sets WHERE id = $1', [rs])).rows[0].status, 'draft');
  no500(app);
});

test('G4 (B3) قاعدة تحذف سطراً محمياً ⇒ رفض؛ والمرن يتغير', async () => {
  const { app, boss, su } = await books();
  const d = await today(su, 1);
  const without = SALE.filter((l) => l.line !== 10);
  assert.equal(must(await boss.run('rules.draft', { event: 'sale', valid_from: d, lines: without, conditions: SALE_IF }), 409).body.error, 'STATE_CONFLICT');
  const swapped = SALE.map((l) => (l.line === 1 ? { ...l, role: 'outstanding_receipts' } : l)); // الخزينة صارت دوراً آخر
  must(await boss.run('rules.draft', { event: 'sale', valid_from: d, lines: swapped, conditions: SALE_IF }), 409);
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.posting_rule_sets')).rows[0].n, 0);
  // الإيراد مرن: إلى «إيرادات أخرى»
  const flex = SALE.map((l) => (l.role === 'sales_revenue' ? { ...l, role: 'other_income' } : l));
  const rs = must(await boss.run('rules.draft', { event: 'sale', valid_from: d, lines: flex, conditions: SALE_IF }), 200).body.result;
  assert.equal(rs.version, 1);
  const locked = (await su.query('SELECT line_no FROM app.posting_rule_lines WHERE rule_set_id = $1 AND locked ORDER BY line_no', [rs.id])).rows.map((r) => r.line_no);
  assert.deepEqual(locked, [1, 5, 10]);
  // بنية خاطئة ⇒ 422 بالحقل
  assert.equal(must(await boss.run('rules.draft', { event: 'sale', valid_from: d, lines: SALE.map((l) => (l.line === 2 ? { ...l, amount: 'cost2' } : l)), conditions: SALE_IF }), 422).body.field, 'lines');
  assert.equal(must(await boss.run('rules.draft', { event: 'sale', valid_from: d, lines: SALE, conditions: [{ group: 1, attribute: 'settlement', operator: 'eq', values: ['barter'] }] }), 422).body.field, 'conditions');
  assert.equal(must(await boss.run('rules.draft', { event: 'sale', valid_from: d, lines: SALE, conditions: [{ group: 9, attribute: 'settlement', operator: 'eq', values: ['cash'] }] }), 422).body.field, 'conditions');
  assert.equal(must(await boss.run('rules.draft', { event: 'nothing', valid_from: d, lines: SALE }), 422).body.field, 'event');
  must(await boss.run('rules.draft', { event: 'sale', valid_from: '2031-02-30', lines: SALE }), 422);
  // السطور والشروط لا تتغير ولا تُحذف
  await assert.rejects(su.query('UPDATE app.posting_rule_lines SET role = $1 WHERE rule_set_id = $2', ['cogs', rs.id]));
  await assert.rejects(su.query('DELETE FROM app.posting_conditions WHERE rule_set_id = $1', [rs.id]));
  no500(app);
});

test('G5 (B4) الاشتقاق: التعادل يُرفض عند الحفظ، والأخص يغلب، والإلغاء بتاريخ، والحساب يطابق الدور', async () => {
  const { app, boss, su } = await books();
  // R6-1: الحساب بلا رقم ولا نوع: تحت مجموعة، فيرث نوعها ويأخذ الرقم التالي
  const mk = async (parent, extra = {}) => must(await boss.run('accounts.create', { name: `حساب تحت ${parent}`, parent: await acc(su, parent), posting: true, ...extra }), 200).body.result.id;
  const byBranch = await mk('5101');
  const byActivity = await mk('5101');
  const map = (extra) => boss.run('accounting.map_role', { role: 'cogs', valid_from: '2026-01-01', ...extra });
  must(await map({ account: byBranch, branch: ID.branch(1) }), 200);
  assert.equal(must(await map({ account: byActivity, branch: ID.branch(1) }), 409).body.error, 'CONFLICT'); // المفتاح نفسه والتاريخ نفسه
  must(await map({ account: byActivity, activity: ID.activity(1) }), 200);
  const def = await acc(su, '5101001');
  assert.equal(await resolve(su, 'cogs', '2026-06-01', ID.branch(1), ID.activity(1)), byBranch); // 8 > 4
  assert.equal(await resolve(su, 'cogs', '2026-06-01', ID.branch(1, 2), ID.activity(1)), byActivity);
  assert.equal(await resolve(su, 'cogs', '2026-06-01', ID.branch(1, 2), null), def);
  assert.equal(await resolve(su, 'cogs', '2025-12-31', ID.branch(1), ID.activity(1)), def); // قبل السريان
  // إلغاء تخصيص الفرع من تاريخ: يعود الأخص التالي
  must(await map({ branch: ID.branch(1), valid_from: '2026-07-01' }), 200);
  assert.equal(await resolve(su, 'cogs', '2026-06-30', ID.branch(1), ID.activity(1)), byBranch);
  assert.equal(await resolve(su, 'cogs', '2026-07-01', ID.branch(1), ID.activity(1)), byActivity);
  // الافتراضي لا يُلغى؛ والحساب يطابق الدور نوعاً ومراقبة وقابلية ترحيل
  assert.equal(must(await boss.run('accounting.map_role', { role: 'cogs', valid_from: '2026-01-01' }), 422).body.field, 'account');
  const asset = await mk('1105');
  assert.equal(must(await map({ account: asset, warehouse_kind: 'damaged' }), 422).body.field, 'account');
  assert.equal(must(await boss.run('accounting.map_role', { role: 'inventory', account: asset, valid_from: '2026-01-01', warehouse_kind: 'damaged' }), 422).body.field, 'account');
  const ctl = await mk('1103', { control: 'inventory' });
  must(await boss.run('accounting.map_role', { role: 'inventory', account: ctl, valid_from: '2026-01-01', warehouse_kind: 'damaged' }), 200);
  assert.equal(await resolve(su, 'inventory', '2026-02-01', null, null, null, 'damaged'), ctl);
  assert.equal(await resolve(su, 'inventory', '2026-02-01', null, null, null, 'sales'), await acc(su, '1103001'));
  assert.equal(must(await map({ account: await acc(su, '5'), category: null, warehouse_kind: 'sales' }), 422).body.field, 'account'); // تجميعي
  assert.equal(must(await boss.run('accounting.map_role', { role: 'nope', account: def, valid_from: '2026-01-01', branch: ID.branch(1) }), 422).body.field, 'role');
  // إدراج فقط
  await assert.rejects(su.query('UPDATE app.account_determination SET account_id = NULL WHERE company_id = $1', [C1]));
  no500(app);
});

test('G6 (B5) و G7 دورة القاعدة: تفعيل للأمام فقط، والقاعدة السابقة تبقى لتاريخها', async () => {
  const { app, boss, su } = await books();
  const d0 = await today(su);
  const d10 = await today(su, 10);
  const flex = (role) => SALE.map((l) => (l.role === 'sales_revenue' ? { ...l, role } : l));
  assert.equal((await effective(su, 'sale', d0)).source, 'template');
  const v1 = must(await boss.run('rules.draft', { event: 'sale', valid_from: d0, lines: flex('other_income'), conditions: SALE_IF }), 200).body.result.id;
  assert.equal(must(await boss.run('rules.activate', { rule_set: v1, reason: 'قبل التحقق' }), 409).body.error, 'STATE_CONFLICT');
  must(await boss.run('rules.validate', { rule_set: v1 }), 200);
  assert.equal(must(await boss.run('rules.validate', { rule_set: v1 }), 409).body.error, 'STATE_CONFLICT');
  assert.equal(must(await boss.run('rules.activate', { rule_set: v1 }), 422).body.field, 'reason'); // السبب إلزامي
  must(await boss.run('rules.activate', { rule_set: v1, reason: 'إيراد المتجر الثاني' }), 200);
  const e0 = await effective(su, 'sale', d0);
  assert.deepEqual([e0.source, e0.rule_set_id, e0.version], ['company', v1, 1]);
  assert.equal((await effective(su, 'sale', await today(su, -1))).source, 'template'); // ما قبله لم يتغير
  assert.equal((await effective(su, 'expense', d0)).source, 'template'); // الحدث الآخر من القالب
  const v2 = must(await boss.run('rules.draft', { event: 'sale', valid_from: d10, lines: flex('delivery_revenue'), conditions: SALE_IF }), 200).body.result;
  assert.equal(v2.version, 2);
  must(await boss.run('rules.validate', { rule_set: v2.id }), 200);
  must(await boss.run('rules.activate', { rule_set: v2.id, reason: 'تغيير من الشهر القادم' }), 200);
  assert.equal((await effective(su, 'sale', d0)).version, 1);
  assert.equal((await effective(su, 'sale', d10)).version, 2);
  // قبل آخر سريان فعال، أو بتاريخ ماضٍ ⇒ رفض
  const v3 = must(await boss.run('rules.draft', { event: 'sale', valid_from: await today(su, 5), lines: SALE, conditions: SALE_IF }), 200).body.result.id;
  must(await boss.run('rules.validate', { rule_set: v3 }), 200);
  assert.equal(must(await boss.run('rules.activate', { rule_set: v3, reason: 'متأخرة' }), 409).body.error, 'STATE_CONFLICT');
  const old = must(await boss.run('rules.draft', { event: 'expense', valid_from: '2020-01-01', lines: [
    { line: 1, group: 1, side: 'debit', amount: 'total', role: 'expense_general' }, { line: 2, group: 1, side: 'credit', amount: 'total', role: 'treasury' },
    { line: 3, group: 2, side: 'debit', amount: 'total', role: 'expense_general' }, { line: 4, group: 2, side: 'credit', amount: 'total', role: 'payables' }] }), 200).body.result.id;
  must(await boss.run('rules.validate', { rule_set: old }), 200);
  assert.equal(must(await boss.run('rules.activate', { rule_set: old, reason: 'ماضٍ' }), 409).body.error, 'STATE_CONFLICT');
  const rows = (await su.query('SELECT status, review_kind, reviewed_at IS NOT NULL AS r, activated_by FROM app.posting_rule_sets WHERE id = $1', [v1])).rows[0];
  assert.deepEqual([rows.status, rows.review_kind, rows.r, rows.activated_by], ['active', 'company_accountant', true, boss.id]);
  // الحالة للأمام فقط حتى للمالك
  await assert.rejects(su.query("UPDATE app.posting_rule_sets SET status = 'draft', validated_at = NULL WHERE id = $1", [v1]));
  await assert.rejects(su.query("UPDATE app.posting_rule_sets SET valid_from = '2020-01-01' WHERE id = $1", [v1]));
  // القراءة والتدقيق
  const list = must(await boss.get(`${P()}/accounting/rule-sets?event=sale`), 200).body.items;
  assert.deepEqual(list.map((x) => x.version).sort(), [1, 2, 3]);
  assert.equal(list.find((x) => x.id === v1).lines.length, 10);
  const audit = (await su.query("SELECT action FROM app.audit_events WHERE entity_type = 'posting_rule_set' AND entity_id = $1 ORDER BY at, id", [v1])).rows.map((r) => r.action);
  assert.deepEqual(audit, ['rule_set_drafted', 'rule_set_validated', 'rule_set_activated']);
  no500(app);
});

test('G8 الحسابات: شجرة، نوع الأب، المراقبة، والحساب المستعمل لا يُعطَّل', async () => {
  const { app, boss, su } = await books();
  // R6-1: لا رقم ولا نوع في الأمر: النوع من الأب، والرقم التالي تحته يعود في النتيجة
  const add = (body) => boss.run('accounts.create', { name: 'x', posting: true, ...body });
  const code = async (r) => (await su.query('SELECT code FROM app.accounts WHERE id = $1', [must(r, 200).body.result.id])).rows[0].code;
  const top = must(await add({ name: 'مصروفات أخرى', parent: await acc(su, '5'), posting: false }), 200).body.result.id;
  const child = must(await add({ name: 'ضيافة', parent: top }), 200).body.result.id;
  assert.deepEqual((await su.query('SELECT code FROM app.accounts WHERE id = ANY ($1) ORDER BY code', [[top, child]])).rows.map((r) => r.code), ['54', '5401']);
  assert.equal((await su.query('SELECT type FROM app.accounts WHERE id = $1', [child])).rows[0].type, 'expense');
  assert.equal(must(await add({ parent: child }), 422).body.field, 'parent'); // تحت ترحيلي
  assert.equal(must(await add({ parent: uid(1) }), 422).body.field, 'parent');
  assert.equal(must(await add({ parent: top, posting: false, control: 'inventory' }), 422).body.field, 'control');
  assert.equal(must(await add({ code: '5402', parent: top }), 422).body.field, 'code'); // الرقم ليس حقلاً
  assert.equal(must(await add({ type: 'income', parent: top }), 422).body.field, 'type');
  // المستوى الخامس ممتلئ العمق ⇒ parent؛ ومدة المستوى الثاني للأصول والالتزامات وحدها
  const g = must(await add({ parent: await acc(su, '5'), posting: false }), 200).body.result.id;
  const g3 = must(await add({ parent: g, posting: false }), 200).body.result.id;
  const g4 = must(await add({ parent: g3, posting: false }), 200).body.result.id;
  assert.equal((await su.query('SELECT code FROM app.accounts WHERE id = $1', [g4])).rows[0].code, '5501001');
  assert.equal(must(await add({ parent: g4 }), 422).body.field, 'parent');
  assert.equal(must(await add({ parent: await acc(su, '1'), posting: false }), 422).body.field, 'term');
  assert.equal(must(await add({ parent: await acc(su, '1101'), term: 'current' }), 422).body.field, 'term');
  assert.equal(await code(await add({ parent: await acc(su, '1'), posting: false, term: 'non_current' })), '13');
  assert.equal(await code(await add({ parent: await acc(su, '1101') })), '1101005');
  // تعديل الاسم بالنسخة
  must(await boss.run('accounts.update', { account: child, name: 'ضيافة وضيوف' }, { expected: 1 }), 200);
  assert.equal(must(await boss.run('accounts.update', { account: child, name: 'ضيافة' }, { expected: 1 }), 409).body.error, 'VERSION_CONFLICT');
  // المستعمل في الاشتقاق، والأب بابن نشط ⇒ لا تعطيل
  const cogs = await acc(su, '5101001');
  assert.equal(must(await boss.run('accounts.set_status', { account: cogs, status: 'inactive' }, { expected: 1 }), 409).body.error, 'STATE_CONFLICT');
  must(await boss.run('accounts.set_status', { account: top, status: 'inactive' }, { expected: 1 }), 409);
  must(await boss.run('accounts.set_status', { account: child, status: 'inactive' }, { expected: 2 }), 200);
  must(await boss.run('accounts.set_status', { account: top, status: 'inactive' }, { expected: 1 }), 200);
  // النوع والأب والكود ثابتة، ولا حذف
  await assert.rejects(su.query("UPDATE app.accounts SET type = 'asset' WHERE id = $1", [child]));
  await assert.rejects(su.query('DELETE FROM app.accounts WHERE id = $1', [child]));
  const items = must(await boss.get(`${P()}/accounts`), 200).body.items;
  assert.ok(items.length >= 89); // R6-1: ‏82 + 7
  assert.equal(items.find((x) => x.id === child).status, 'inactive');
  assert.equal((await su.query("SELECT entity_type FROM app.audit_events WHERE action = 'account_created' AND entity_id = $1", [child])).rows[0].entity_type, 'account');
  no500(app);
});

test('G9 الأبعاد ومراكز التكلفة', async () => {
  const { app, boss } = await books();
  const dim = must(await boss.run('dimensions.define', { key: 'truck', name: 'الشاحنة', values: [{ name: 'شاحنة 1' }, { name: 'شاحنة 2' }] }), 200).body.result.id; // R6-1: بلا رقم
  must(await boss.run('dimensions.add_value', { dimension: dim, name: 'شاحنة 3' }), 200);
  assert.equal(must(await boss.run('dimensions.add_value', { dimension: dim, code: 'T4', name: 'x' }), 422).body.field, 'code');
  must(await boss.run('dimensions.add_value', { dimension: uid(1), name: 'x' }), 404);
  must(await boss.run('dimensions.define', { key: 'truck', name: 'مكرر' }), 409);
  const dims = must(await boss.get(`${P()}/dimensions`), 200).body.items;
  assert.deepEqual(dims[0].values.map((v) => v.code), ['001', '002', '003']);
  const top = must(await boss.run('cost_centers.create', { name: 'الإدارة' }), 200).body.result.id;
  must(await boss.run('cost_centers.create', { name: 'المبيعات', parent: top }), 200);
  must(await boss.run('cost_centers.create', { name: 'x', parent: uid(1) }), 422);
  const cc = must(await boss.get(`${P()}/cost-centers`), 200).body.items;
  assert.equal(cc.find((x) => x.code === '0101').parent_id, top);
  no500(app);
});

test('G10 (B16) تطبيق قالب ينقطع في منتصفه ⇒ لا أثر؛ والتطبيق المكرر 409', async () => {
  const { app, boss, su } = await books();
  // شركة بلا دفتر، وقالب يفشل آخره (دور التكلفة على حساب أصل)
  const bare = uid(970000);
  await su.query(BULK);
  await su.query("INSERT INTO app.companies (id, group_id, name, status, base_currency, timezone) VALUES ($1, $2, 'بلا دفتر', 'active', 'LYD', 'Africa/Tripoli')", [bare, uid(1)]);
  await su.query(`INSERT INTO app.accounting_templates (key, version, name, review_kind, reviewed_at) VALUES ('broken', 1, 'معطوب', 'claude_professional', now());
    UPDATE app.accounting_templates SET numbering = 'legacy' WHERE key = 'broken'; -- R6-1: أرقامه يدوية، والفشل المقصود في الدور
    INSERT INTO app.template_accounts (template_key, version, code, name, type, parent_code, is_posting, control_kind) VALUES
      ('broken', 1, '1', 'أ', 'asset', NULL, false, NULL), ('broken', 1, '1001', 'ب', 'asset', '1', true, NULL), ('broken', 1, '1002', 'ج', 'asset', '1', true, NULL);
    INSERT INTO app.template_role_accounts (template_key, version, role, code) VALUES ('broken', 1, 'courier_claims', '1001'), ('broken', 1, 'cogs', '1002');`);
  await assert.rejects(su.query("SELECT app_private.apply_accounting_template($1, 'broken', NULL)", [bare]));
  const n = async (t) => (await su.query(`SELECT count(*)::int AS n FROM app.${t} WHERE company_id = $1`, [bare])).rows[0].n;
  assert.deepEqual([await n('accounts'), await n('account_determination'), await n('accounting_profiles')], [0, 0, 0]);
  await su.query("SELECT app_private.apply_accounting_template($1, 'general', NULL)", [bare]);
  assert.deepEqual([await n('accounts'), await n('account_determination'), await n('accounting_profiles')], [83, 50, 1]); // R6-7: + اشتقاق مخزن الفحص · R6-6: + خزينة البطاقة للبيع · R6-4B: + 1103004 واشتقاقه · R6-3B: + الحساب المقابل · R5-3: + اشتقاق مخزن العبور · R6-1: دليل v2 بأربعة مستويات (82 حساباً)
  // عبر الأمر: القالب نفسه مطبق ⇒ 409، وقالب آخر ⇒ 409، وغير موجود ⇒ 404؛ ولا أثر
  const before = (await su.query('SELECT count(*)::int AS n FROM app.accounts')).rows[0].n;
  assert.equal(must(await boss.run('accounting.apply_template', { template: 'general' }), 409).body.error, 'STATE_CONFLICT');
  must(await boss.run('accounting.apply_template', { template: 'broken' }), 409);
  must(await boss.run('accounting.apply_template', { template: 'nothing' }), 404);
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.accounts')).rows[0].n, before);
  // إصدار أحدث من القالب: يضيف الجديد ولا يمس ما عدّله التاجر
  must(await boss.run('accounts.update', { account: await acc(su, '1101001'), name: 'الصندوق الرئيسي' }, { expected: 1 }), 200);
  // R6-1: الإصدار الأحدث صار 3 (v2 هو الافتراضي)، والحساب الجديد يأخذ رقمه التالي تحت أبيه بلا قفزة
  await su.query(`INSERT INTO app.accounting_templates (key, version, name, review_kind, reviewed_at) VALUES ('general', 3, 'عام 3', 'claude_professional', now());
    INSERT INTO app.template_accounts SELECT template_key, 3, code, name, type, parent_code, is_posting, control_kind, term FROM app.template_accounts WHERE template_key = 'general' AND version = 2;
    INSERT INTO app.template_accounts (template_key, version, code, name, type, parent_code, is_posting, control_kind) VALUES ('general', 3, '4201004', 'إيراد عمولات', 'income', '4201', true, NULL);
    INSERT INTO app.template_role_accounts SELECT template_key, 3, role, code FROM app.template_role_accounts WHERE template_key = 'general' AND version = 2;`);
  assert.equal(must(await boss.run('accounting.apply_template', { template: 'general' }), 200).body.result.version, 3);
  assert.equal((await su.query("SELECT name FROM app.accounts WHERE company_id = $1 AND code = '1101001'", [C1])).rows[0].name, 'الصندوق الرئيسي');
  assert.ok(await acc(su, '4201004'));
  assert.equal((await su.query('SELECT template_version FROM app.accounting_profiles WHERE company_id = $1', [C1])).rows[0].template_version, 3);
  no500(app);
});

test('G11 (B14، 26) لا كود حساب ولا اسم قطاع في دوال المحرك', async () => {
  const { su } = await books();
  const fns = (await su.query(`SELECT p.proname, p.prosrc FROM pg_proc p WHERE p.pronamespace = 'app_private'::regnamespace
    AND (p.proname IN ('rule_problem', 'rule_unbalanced', 'template_lines', 'effective_rules', 'resolve_account', 'apply_accounting_template',
      'prove_rule_set', 'rule_set_lines', 'guard_rule_set', 'check_determination', 'check_account_parent', 'guard_account',
      'open_fiscal_year', 'period_lock_key', 'lock_period_shared', 'lock_period_exclusive', 'check_posting_date',
      'dimension_set', 'account_candidates', 'parse_amount', 'ledger_post', 'ledger_reverse', 'ledger_manual',
      'check_fiscal_year', 'check_journal_line', 'check_journal_balance', 'forbid_update')
      OR p.proname ~ '^do_(accounts|accounting|rules|cost_centers|dimensions|journal|periods|opening)_')`)).rows;
  assert.equal(fns.length, 60); // R5-7: ‏5 لأوامر الفترات؛ R5-8: do_opening_post؛ R6-3: ‏9 (أغلفة الرمز 3، مسودة القيد 3، مسودة الافتتاح 3) + 1 (do_accounts_release_dimension)
  const sectors = (await su.query('SELECT key FROM app.sector_templates')).rows.map((r) => r.key);
  const roles = (await su.query('SELECT key FROM app.posting_roles')).rows.map((r) => r.key);
  for (const f of fns) {
    assert.doesNotMatch(f.prosrc, /'[0-9]{1,6}'/, `${f.proname}: كود حساب حرفي`);
    for (const s of [...sectors, 'pharmacy', 'bakery', 'laundry']) assert.ok(!new RegExp(`'${s}'`).test(f.prosrc), `${f.proname}: قطاع ${s}`);
    const clean = f.prosrc.replace(/(control_kind|v_acc_ctl)\s*(=|IS DISTINCT FROM)\s*'(inventory|treasury)'/g, ''); // R5-4: نوع مراقبة لا دور
    for (const r of roles) assert.ok(!new RegExp(`'${r}'`).test(clean), `${f.proname}: دور ${r} حرفي`);
  }
});

test('G12 الملف المحاسبي ونطاق الصلاحيات والقراءات', async () => {
  const { app, boss } = await books();
  // بعد فتح السنة المالية (R5-2) يُرفض تغيير fiscal_start_month بـ409، ويبقى تعديل rounding_cap متاحاً
  assert.equal(must(await boss.run('accounting.set_profile', { fiscal_start_month: 7 }, { expected: 1 }), 409).body.error, 'STATE_CONFLICT');
  must(await boss.run('accounting.set_profile', { rounding_cap: 0.005 }, { expected: 1 }), 200);
  assert.equal(must(await boss.run('accounting.set_profile', { rounding_cap: 0.02 }, { expected: 1 }), 409).body.error, 'VERSION_CONFLICT');
  assert.equal(must(await boss.run('accounting.set_profile', { rounding_cap: 2 }, { expected: 2 }), 422).body.field, 'rounding_cap');
  must(await boss.run('accounting.set_profile', { fiscal_start_month: 13 }, { expected: 2 }), 422);
  const p = (await app.su.query('SELECT rounding_cap, fiscal_start_month, version FROM app.accounting_profiles WHERE company_id = $1', [C1])).rows[0];
  assert.deepEqual([p.rounding_cap, p.fiscal_start_month, p.version], ['0.005', 1, 2]);
  // المحاسب يقرأ الدليل ولا يعدله ولا يعدل القواعد؛ والكاشير لا يقرأ
  const acct = await person(app, 'accountant', { mfa: true });
  assert.ok(must(await acct.get(`${P()}/accounts`), 200).body.items.length >= 51);
  must(await acct.get(`${P()}/accounting/rule-sets`), 200);
  assert.equal(must(await acct.run('accounts.create', { name: 'x', parent: uid(1), posting: true }), 403).body.error, 'FORBIDDEN');
  must(await acct.run('accounting.map_role', { role: 'cogs', account: uid(1), branch: ID.branch(1), valid_from: '2026-01-01' }), 403);
  must(await acct.run('rules.validate', { rule_set: uid(1) }), 403);
  const cashier = await person(app, 'cashier', { mfa: true, scope: { branch: ID.branch(1) } });
  must(await cashier.get(`${P()}/accounts`), 403);
  must(await cashier.get(`${P()}/dimensions`), 403);
  // عزل الشركة: الشركة 2 لا ترى قواعد الشركة 1
  must(await boss.run('rules.draft', { event: 'sale', valid_from: '2030-01-01', lines: SALE, conditions: SALE_IF }), 200);
  const other = await person(app, 'owner', { n: 2, mfa: true });
  assert.equal(must(await other.get(`${P(2)}/accounting/rule-sets`), 200).body.items.length, 0);
  must(await other.run('rules.validate', { rule_set: (await app.su.query('SELECT id FROM app.posting_rule_sets LIMIT 1')).rows[0].id }), 404);
  no500(app);
});
