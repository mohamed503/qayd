// R6-1 T4: الرقم المقروء للمستند (R6-01-PLAN §4.4): اختصار الفرع ثابت وفريد، ولكل نوع مستند اختصار،
// والرقم الفرع-النوع-السنة-التسلسل يظهر في قراءة القيد والسند.
import assert from 'node:assert/strict';
import test from 'node:test';
import { database, fails, ID, inContext, token } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, v7 } from './ops-kit.mjs';

const C1 = ID.company(1);
const B1 = ID.branch(1);
const P = `/companies/${C1}`;
const rid = (r) => must(r, 200).body.result.id;
const pad = (n) => String(n).padStart(6, '0');

const branch = async (su, prefix) => (await su.query(`INSERT INTO app.branches (company_id, id, name, doc_prefix) VALUES ($1, $2, $3, $4) RETURNING id, code, doc_prefix`,
  [C1, v7(), `فرع ${Math.random().toString(36).slice(2, 7)}`, prefix])).rows[0];

test('DN1 لكل نوع مستند اختصار، ولا عدّاد لنوع غير معرّف', async () => {
  const { su } = await database();
  const t = (await su.query('SELECT doc_type, prefix FROM app.document_types ORDER BY doc_type')).rows;
  assert.equal(t.length, 26); // R6-9: RM لكشف التوريد؛ R6-8: DP للعربون وDL للشحنة وCM لكشف المندوب؛ R6-7: SR لمرتجع المبيعات؛ R6-3B: TT وPY وAV وFX؛ R6-4A: PI؛ R6-4B: PO وGR وLC وPR؛ R6-5: SH للوردية
  for (const r of t) assert.match(r.prefix, /^[A-Z]{2}$/);
  const used = (await su.query('SELECT DISTINCT doc_type FROM app.document_counters')).rows.map((r) => r.doc_type);
  for (const u of used) assert.ok(t.some((r) => r.doc_type === u), u);
  await fails(su.query("INSERT INTO app.document_counters (company_id, branch_id, doc_type, year, last_no) VALUES ($1, $2, 'mystery', 2026, 1)", [C1, B1]), '23503');
});

test('DN2 اختصار الفرع: افتراضي من رقمه، صريح يُحفظ، فريد في الشركة، وثابت', async () => {
  const { su } = await database();
  const b1 = (await su.query('SELECT doc_prefix FROM app.branches WHERE company_id = $1 AND id = $2', [C1, B1])).rows[0];
  assert.equal(b1.doc_prefix, 'BB1'); // رمز قديم B1
  const auto = await branch(su, null);
  assert.equal(auto.doc_prefix, `B${auto.code}`);
  const trp = await branch(su, 'TRP');
  assert.equal(trp.doc_prefix, 'TRP');
  await fails(branch(su, 'TRP'), '23505');
  await fails(branch(su, 'trp'), '23514');
  await fails(su.query("UPDATE app.branches SET doc_prefix = 'TRX' WHERE company_id = $1 AND id = $2", [C1, trp.id]), 'QDVAL');
});

test('DN3 الرقم: تسلسل لكل فرع ونوع وسنة، ستة أرقام على الأقل', async () => {
  const { su } = await database();
  const trp = await branch(su, 'TRP');
  const other = await branch(su, 'BEN');
  const r = await inContext(su, token('u1'), C1, async () => {
    const q = async (sql, args) => Object.values((await su.query(sql, args)).rows[0])[0];
    const next = (b, type, year) => q('SELECT app_private.next_document_no($1, $2, $3)', [b, type, year]);
    const num = (b, type, year, no) => q('SELECT app_private.document_number($1, $2, $3, $4)', [b, type, year, no]);
    const jv1 = await next(trp.id, 'journal', 2026);
    const jv2 = await next(trp.id, 'journal', 2026);
    const rv1 = await next(trp.id, 'receipt', 2026);
    const jvNext = await next(trp.id, 'journal', 2027);
    const ben = await next(other.id, 'journal', 2026);
    return [await num(trp.id, 'journal', 2026, jv1), await num(trp.id, 'journal', 2026, jv2), await num(trp.id, 'receipt', 2026, rv1),
      await num(trp.id, 'journal', 2027, jvNext), await num(other.id, 'journal', 2026, ben), await num(trp.id, 'journal_tax', 2026, 1234567)];
  });
  assert.deepEqual(r, ['TRP-JV-2026-000001', 'TRP-JV-2026-000002', 'TRP-RV-2026-000001', 'TRP-JV-2027-000001', 'BEN-JV-2026-000001', 'TRP-JT-2026-1234567']);
});

test('DN4 قراءة القيد اليدوي والسند تحمل الرقم', async () => {
  const app = await startApp();
  const su = app.su;
  await su.query("UPDATE app.approval_policies SET status = 'retired' WHERE status = 'active'");
  const boss = await person(app, 'owner', { mfa: true });
  const acc = async (code) => (await su.query('SELECT id FROM app.accounts WHERE company_id = $1 AND code = $2', [C1, code])).rows[0].id;
  const date = (await su.query('SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM app.companies WHERE id = $1', [C1])).rows[0].d;
  const [a5, a3, cash] = [await acc('5202001'), await acc('3101001'), await acc('1101001')];
  const entry = rid(await boss.run('journal.post', { branch: B1, date, reason: 'تسوية', lines: [{ account: a5, debit: '50.000', branch: B1 }, { account: a3, credit: '50.000', branch: B1 }] }));
  const je = must(await boss.get(`${P}/journal/${entry}`), 200).body;
  assert.equal(je.number, `BB1-JV-${je.year}-${pad(je.no)}`);
  const listed = must(await boss.get(`${P}/journal?from=${date}&to=${date}`), 200).body.items.find((x) => x.id === entry);
  assert.equal(listed.number, je.number);
  const safe = rid(await boss.run('treasuries.create', { kind: 'safe', name: 'صندوق', branch: B1, account: cash }));
  const party = rid(await boss.run('parties.create', { kind: 'person', name: 'عميل', roles: ['customer'] }));
  const pay = rid(await boss.run('payments.receive', { party, branch: B1, date, splits: [{ treasury: safe, amount: 100, channel: 'cash' }] }));
  const p = must(await boss.get(`${P}/payments/${pay}`), 200).body;
  assert.equal(p.number, `BB1-RV-${p.year}-${pad(p.no)}`);
});
