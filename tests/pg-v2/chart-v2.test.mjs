// R6-1: دليل الحسابات العام إصدار 2 (R6-01-PLAN §4.3، T2): أربعة مستويات بعرض 1،1،2،3 بلا قفزة تحت أي أب،
// المتداول وغير المتداول في المستوى الثاني ويرثه الابن، والعدّادات ممتلئة بعد التطبيق، والمركز المالي يفصل المدة.
import assert from 'node:assert/strict';
import test from 'node:test';
import { database, fails, ID, token, uid, BULK } from './harness.mjs';
import { v7 } from './ops-kit.mjs';

const C1 = ID.company(1);
const B1 = ID.branch(1);
const WIDTH = { 1: 1, 2: 2, 3: 4, 4: 7 };
const accounts = async (su, company = C1) => (await su.query(`WITH RECURSIVE t AS (
    SELECT a.id, a.code, a.parent_id, a.term, a.type, a.is_posting, 1 AS level, NULL::text AS parent_code FROM app.accounts a WHERE a.company_id = $1 AND a.parent_id IS NULL
    UNION ALL SELECT a.id, a.code, a.parent_id, a.term, a.type, a.is_posting, t.level + 1, t.code FROM app.accounts a JOIN t ON a.parent_id = t.id WHERE a.company_id = $1)
  SELECT * FROM t ORDER BY code`, [company])).rows;

test('CV1 شركة جديدة ⇒ أربعة مستويات، كل رقم بعرض مستواه، لا قفزة تحت أي أب، وكل دور له حساب', async () => {
  const { su } = await database();
  const rows = await accounts(su);
  assert.equal(rows.length, 83); // R6-4B: + 1103004
  assert.deepEqual([...new Set(rows.map((r) => r.level))].sort(), [1, 2, 3, 4]);
  for (const r of rows) {
    assert.equal(r.code.length, WIDTH[r.level], `عرض ${r.code}`);
    assert.equal(r.is_posting, r.level === 4, `الترحيل في المستوى الرابع وحده: ${r.code}`);
    if (r.parent_code) assert.ok(r.code.startsWith(r.parent_code), `${r.code} تحت ${r.parent_code}`);
  }
  const byParent = Map.groupBy(rows, (r) => r.parent_code ?? '');
  for (const [parent, kids] of byParent) {
    assert.deepEqual(kids.map((k) => Number(k.code.slice(parent.length))), kids.map((_, i) => i + 1), `لا قفزة تحت ${parent || 'الجذر'}`);
  }
  // كل دور له حساب يطابقه، وعدّاد كل أب = عدد أبنائه
  const missing = (await su.query('SELECT key FROM app.posting_roles r WHERE r.status = \'active\' AND app_private.resolve_account($1, r.key, current_date) IS NULL', [C1])).rows;
  assert.deepEqual(missing, []);
  const bad = (await su.query(`SELECT p.code FROM app.accounts p
    LEFT JOIN app.code_counters k ON k.company_id = p.company_id AND k.entity = 'account' AND k.scope_id = p.id
    WHERE p.company_id = $1 AND NOT p.is_posting
      AND coalesce(k.last_no, 0) <> (SELECT count(*) FROM app.accounts x WHERE x.company_id = p.company_id AND x.parent_id = p.id)`, [C1])).rows;
  assert.deepEqual(bad, []);
  // v1 متقاعد وv2 الافتراضي بترقيم آلي
  const t = (await su.query("SELECT version, status, is_default, numbering FROM app.accounting_templates WHERE key = 'general' ORDER BY version")).rows;
  assert.deepEqual(t.map((x) => [x.version, x.status, x.is_default, x.numbering]), [[1, 'retired', false, 'legacy'], [2, 'active', true, 'auto']]);
});

test('CV2 المتداول وغير المتداول تحت 1 و2، والابن يرثه، والحساب الجديد يأخذ الرقم التالي ومدة أبيه', async () => {
  const { su } = await database();
  const rows = await accounts(su);
  const term = Object.fromEntries(rows.map((r) => [r.code, r.term]));
  assert.deepEqual(['11', '12', '21', '22'].map((c) => term[c]), ['current', 'non_current', 'current', 'non_current']);
  for (const r of rows) {
    if (r.level === 1 || !['asset', 'liability'].includes(r.type)) assert.equal(r.term, null, r.code);
    else assert.equal(r.term, term[r.code.slice(0, 2)], `${r.code} يرث مدة ${r.code.slice(0, 2)}`);
  }
  // حساب بلا رقم تحت 1101 ⇒ 1101005 متداول (لا عبرة بالمدة المرسلة)، وتحت 1201 ⇒ 1201001 غير متداول
  const add = async (parent, name, sentTerm = null) => (await su.query(`INSERT INTO app.accounts (company_id, id, name, type, parent_id, is_posting, term)
    SELECT $1, $2, $3, a.type, a.id, true, $5 FROM app.accounts a WHERE a.company_id = $1 AND a.code = $4 RETURNING code, term`, [C1, v7(), name, parent, sentTerm])).rows[0];
  assert.deepEqual(await add('1101', 'صندوق ثانٍ', 'non_current'), { code: '1101005', term: 'current' });
  assert.deepEqual(await add('1201', 'أثاث'), { code: '1201001', term: 'non_current' });
  // المدة ثابتة، ولا مدة لغير الأصول والالتزامات
  await fails(su.query("UPDATE app.accounts SET term = 'non_current' WHERE company_id = $1 AND code = '1101001'", [C1]), 'QDVAL');
  await fails(su.query("UPDATE app.accounts SET term = 'current' WHERE company_id = $1 AND code = '5202001'", [C1]), 'QDVAL');
});

test('CV3 المركز المالي يعيد المدة ومجموعها لكل قسم بمبالغ قيد حقيقي', async () => {
  const { su } = await database();
  const d = (await su.query("SELECT (now() AT TIME ZONE 'Africa/Tripoli')::date::text AS d")).rows[0].d;
  const per = (await su.query('SELECT id FROM app.periods WHERE company_id = $1 AND start_date <= $2::date AND end_date >= $2::date', [C1, d])).rows[0].id;
  const acc = async (code) => (await su.query('SELECT id FROM app.accounts WHERE company_id = $1 AND code = $2', [C1, code])).rows[0].id;
  for (const [parent, n] of [['1201', 'معدات'], ['2201', 'قرض بنكي']]) {
    await su.query(`INSERT INTO app.accounts (company_id, id, name, type, parent_id, is_posting)
      SELECT $1, $2, $3, a.type, a.id, true FROM app.accounts a WHERE a.company_id = $1 AND a.code = $4`, [C1, v7(), n, parent]);
  }
  // معدات 500 = قرض 300 + رأس مال 200؛ ضريبة قابلة للخصم 100 = ضريبة مستحقة 100
  const lines = [['1201001', 500], ['2201001', -300], ['3101001', -200], ['1105001', 100], ['2103001', -100]];
  const e = v7();
  await su.query('BEGIN');
  await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
  await su.query(`INSERT INTO app.journal_entries (company_id, id, book, kind, branch_id, year, no, entry_date, period_id, actor_id, operation_id, reason)
    VALUES ($1, $2, 'main', 'manual', $3, $4, 9100, $5::date, $6, $7, $8, 'مدة')`, [C1, e, B1, Number(d.slice(0, 4)), d, per, ID.user(1), v7()]);
  let i = 0;
  for (const [code, amount] of lines) {
    i += 1;
    await su.query(`INSERT INTO app.journal_lines (company_id, entry_id, line_no, book, entry_date, account_id, amount, currency, amount_tx, rate, branch_id)
      VALUES ($1, $2, $3, 'main', $4::date, $5, $6, 'LYD', $6, 1, $7)`, [C1, e, i, d, await acc(code), amount, B1]);
  }
  await su.query('COMMIT');
  await su.query('BEGIN');
  await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
  const bs = (await su.query('SELECT code, section, term, balance::float8 AS b, term_total::float8 AS t FROM app.report_balance_sheet($1, NULL)', [d])).rows;
  await su.query('ROLLBACK');
  const row = Object.fromEntries(bs.map((r) => [r.code, [r.section, r.term, r.b, r.t]]));
  assert.deepEqual(row['1201001'], ['asset', 'non_current', 500, 500]);
  assert.deepEqual(row['1105001'], ['asset', 'current', 100, 100]);
  assert.deepEqual(row['2201001'], ['liability', 'non_current', 300, 300]);
  assert.deepEqual(row['2103001'], ['liability', 'current', 100, 100]);
  assert.deepEqual(row['3101001'], ['equity', null, 200, 200]);
});

test('CV4 شركة على v1 (ترقيم قديم) لا تُرقّى إلى v2 ⇒ TEMPLATE_RENUMBERED، ولا أثر', async () => {
  const { su } = await database();
  const old = uid(970100);
  await su.query(BULK);
  await su.query("INSERT INTO app.companies (id, group_id, name, status, base_currency, timezone) VALUES ($1, $2, 'قديمة', 'active', 'LYD', 'Africa/Tripoli')", [old, uid(1)]);
  await su.query("UPDATE app.accounting_templates SET status = 'active' WHERE key = 'general' AND version = 1");
  await su.query("INSERT INTO app.accounting_profiles (company_id, template_key, template_version) VALUES ($1, 'general', 1)", [old]);
  const n = async () => (await su.query('SELECT count(*)::int AS n FROM app.accounts WHERE company_id = $1', [old])).rows[0].n;
  const err = await fails(su.query("SELECT app_private.apply_accounting_template($1, 'general', NULL)", [old]), 'QDSTA');
  assert.equal(err.detail, 'TEMPLATE_RENUMBERED');
  assert.equal(await n(), 0);
});
