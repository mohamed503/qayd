// الأستاذ العام (R5-02 §6–§7: L1–L18، والقيود الذهبية GE1–GE12 وM1).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { connect, fails, ID, token, uid } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person, v7 } from './ops-kit.mjs';

const C1 = ID.company(1);
const C2 = ID.company(2);
const B1 = ID.branch(1, 1);
const B2 = ID.branch(1, 2);
const W1 = ID.warehouse(1, 1);
const W2 = ID.warehouse(1, 2);
const P = (n = 1) => `/companies/${ID.company(n)}`;
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
const today = async (su, plus = 0) => (await su.query("SELECT ((now() AT TIME ZONE 'Africa/Tripoli')::date + $1::int)::text AS d", [plus])).rows[0].d;
const acc = async (su, code, c = C1) => (await su.query('SELECT id FROM app.accounts WHERE company_id = $1 AND code = $2', [c, code])).rows[0]?.id;

const SALE = [
  { line: 1, group: 1, side: 'debit', amount: 'total', role: 'treasury' }, { line: 2, group: 1, side: 'credit', amount: 'revenue', role: 'sales_revenue' },
  { line: 3, group: 1, side: 'debit', amount: 'discount', role: 'sales_discount' }, { line: 4, group: 1, side: 'credit', amount: 'tax', role: 'tax_payable' },
  { line: 5, group: 2, side: 'debit', amount: 'total', role: 'receivables' }, { line: 6, group: 2, side: 'credit', amount: 'revenue', role: 'sales_revenue' },
  { line: 7, group: 2, side: 'debit', amount: 'discount', role: 'sales_discount' }, { line: 8, group: 2, side: 'credit', amount: 'tax', role: 'tax_payable' },
  { line: 9, group: 3, side: 'debit', amount: 'cost', role: 'cogs' }, { line: 10, group: 3, side: 'credit', amount: 'cost', role: 'inventory' },
];
const SALE_IF = [{ group: 1, attribute: 'settlement', operator: 'eq', values: ['cash'] }, { group: 2, attribute: 'settlement', operator: 'eq', values: ['credit'] }];

async function setup() {
  const app = await startApp();
  // R5-6: السياسات الافتراضية (Q15) تحوّل القيد اليدوي والعكس والشطب إلى طلبات؛ هذا الملف يختبر الأمر المباشر (الموافقة في approvals.test.mjs)
  await app.su.query("UPDATE app.approval_policies SET status = 'retired' WHERE status = 'active'");
  const boss = await person(app, 'owner', { mfa: true });
  return { app, boss, su: app.su };
}

/**
 * R5-4: سطر الخزينة يلزمه treasuries وسطر الذمم يلزمه parties. السياق وحده يُضاف هنا (بلا تغيير مبلغ ولا حساب):
 * خزينة اختبار على 1101 من نوع غير نقدي (بلا رصيد متزامن ولا فحص نقد)، وطرف اختبار، لكل شركة لها 1101.
 */
async function subledgerContext(su, company, context) {
  const a1101 = await acc(su, '1101001', company);
  if (!a1101) return context;
  let t = (await su.query("SELECT id FROM app.treasuries WHERE company_id = $1 AND name = 'خزينة الاختبار'", [company])).rows[0]?.id;
  let p = (await su.query("SELECT id FROM app.parties WHERE company_id = $1 AND name = 'طرف الاختبار'", [company])).rows[0]?.id;
  if (!t) {
    t = crypto.randomUUID();
    const br = (await su.query('SELECT id FROM app.branches WHERE company_id = $1 ORDER BY id LIMIT 1', [company])).rows[0].id;
    await su.query("INSERT INTO app.treasuries (company_id, id, kind, name, branch_id, account_id, currency) SELECT $1, $2, 'bank', 'خزينة الاختبار', $3, $4, base_currency FROM app.companies WHERE id = $1", [company, t, br, a1101]);
  }
  if (!p) {
    p = crypto.randomUUID();
    await su.query("INSERT INTO app.parties (company_id, id, kind, name) VALUES ($1, $2, 'person', 'طرف الاختبار')", [company, p]);
  }
  // R6-8 (D11): سطر عهدة المندوب لطرف بدور courier وحده
  await su.query(`INSERT INTO app.party_roles (company_id, party_id, role, created_by) SELECT $1, $2, 'courier', m.user_id FROM app.company_memberships m
    WHERE m.company_id = $1 ORDER BY m.id LIMIT 1 ON CONFLICT DO NOTHING`, [company, p]);
  return { treasuries: { treasury: t, treasury_transit: t }, parties: { receivables: p, payables: p, courier_clearing: p }, ...context };
}

/** استدعاء ledger_post داخل معاملة بسياق الشركة (u1 مالك C1 وC2). */
async function postEvent(su, { company = C1, event, sourceType = 'sale', sourceId = v7(), date, branch = B1, amounts, attrs = {}, context: ctx = {}, book = 'main' }) {
  const d = date ?? await today(su);
  const context = await subledgerContext(su, company, ctx);
  await su.query('BEGIN');
  try {
    await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), company]);
    const r = await su.query(
      'SELECT app_private.ledger_post($1, $2, $3, $4, $5::date, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10) AS id',
      [v7(), event, sourceType, sourceId, d, branch, JSON.stringify(amounts), JSON.stringify(attrs), JSON.stringify(context), book],
    );
    await su.query('COMMIT');
    return r.rows[0].id;
  } catch (err) {
    await su.query('ROLLBACK');
    throw err;
  }
}

async function entryLines(su, entryId, company = C1) {
  return (await su.query(
    `SELECT l.line_no, a.code, l.amount::text AS amount, l.rule_line, l.rule_set_version, l.warehouse_id, l.branch_id, l.dimension_set_id
     FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
     WHERE l.company_id = $1 AND l.entry_id = $2 ORDER BY l.line_no`,
    [company, entryId],
  )).rows;
}

async function assertGolden(su, entryId, expected, { event, sourceType, sourceId, ruleSource = 'template', ruleVersion = ruleSource === 'template' ? 2 : 1, warehouses = {}, company = C1 } = {}) { // R6-1: قواعد القالب من v2
  const hdr = (await su.query('SELECT * FROM app.journal_entries WHERE company_id = $1 AND id = $2', [company, entryId])).rows[0];
  assert.ok(hdr, 'header exists');
  assert.equal(hdr.event_key, event);
  assert.equal(hdr.source_type, sourceType);
  assert.equal(hdr.source_id, sourceId);
  assert.equal(hdr.rule_source, ruleSource);
  const lines = await entryLines(su, entryId, company);
  assert.deepEqual(
    lines.map((l) => [l.code, Number(l.amount), l.rule_line]),
    expected,
  );
  const sum = lines.reduce((s, l) => s + Math.round(Number(l.amount) * 1000), 0);
  assert.equal(sum, 0, 'entry balanced');
  for (const l of lines) {
    assert.equal(l.rule_set_version, ruleVersion);
    if (l.code in warehouses) assert.equal(l.warehouse_id, warehouses[l.code]);
  }
}

test('L1 الدفتر بلا تعديل ولا حذف لكل من postgres وqayd_owner وqayd_app', async () => {
  const { app, su } = await setup();
  const id = await postEvent(su, {
    event: 'sale', sourceId: v7(),
    amounts: { revenue: 1000, discount: 50, tax: 0, total: 950, cost: 600 },
    attrs: { settlement: 'cash' }, context: { warehouses: { inventory: W1 } },
  });
  for (const role of ['postgres', 'qayd_owner', 'qayd_app']) {
    const c = await connect(app.name, role === 'qayd_owner' ? 'postgres' : role);
    for (const [sql, params] of [
      ['UPDATE app.journal_entries SET description = $1 WHERE id = $2', ['تعديل', id]],
      ['DELETE FROM app.journal_entries WHERE id = $1', [id]],
      ['UPDATE app.journal_lines SET memo = $1 WHERE entry_id = $2', ['تعديل', id]],
      ['DELETE FROM app.journal_lines WHERE entry_id = $1', [id]],
    ]) {
      await c.query('BEGIN');
      if (role === 'qayd_owner') {
        await c.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
        await c.query('SET LOCAL ROLE qayd_owner');
      }
      await fails(c.query(sql, params));
      await c.query('ROLLBACK');
    }
  }
  no500(app);
});

test('L2 التوازن عند COMMIT، وسطر بلا فرع، وسطر خارج معاملة الرأس', async () => {
  const { app, su } = await setup();
  const d = await today(su);
  const per = (await su.query('SELECT id FROM app.periods WHERE company_id = $1 AND start_date <= $2::date AND end_date >= $2::date', [C1, d])).rows[0].id;
  const a5130 = await acc(su, '5202001');
  const a3101 = await acc(su, '3101001');
  const yr = Number(d.slice(0, 4));

  // ضابط: قيد متوازن مباشر داخل السياق ينجح عند COMMIT
  const e0 = v7();
  await su.query('BEGIN');
  await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
  await su.query(
    `INSERT INTO app.journal_entries (company_id, id, book, kind, branch_id, year, no, entry_date, period_id, actor_id, operation_id, reason)
     VALUES ($1, $2, 'main', 'manual', $3, $4, 9000, $5::date, $6, $7, $8, 'ضابط توازن')`,
    [C1, e0, B1, yr, d, per, ID.user(1), v7()],
  );
  await su.query(
    `INSERT INTO app.journal_lines (company_id, entry_id, line_no, book, entry_date, account_id, amount, currency, amount_tx, rate, branch_id)
     VALUES ($1, $2, 1, 'main', $3::date, $4, 100, 'LYD', 100, 1, $5), ($1, $2, 2, 'main', $3::date, $6, -100, 'LYD', -100, 1, $5)`,
    [C1, e0, d, a5130, B1, a3101],
  );
  await su.query('COMMIT');

  // 1) قيد غير متوازن (100 و -99) يفشل عند COMMIT ولا يبقى شيء
  const e1 = v7();
  await su.query('BEGIN');
  await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
  await su.query(
    `INSERT INTO app.journal_entries (company_id, id, book, kind, branch_id, year, no, entry_date, period_id, actor_id, operation_id, reason)
     VALUES ($1, $2, 'main', 'manual', $3, $4, 9001, $5::date, $6, $7, $8, 'اختبار توازن')`,
    [C1, e1, B1, yr, d, per, ID.user(1), v7()],
  );
  await su.query(
    `INSERT INTO app.journal_lines (company_id, entry_id, line_no, book, entry_date, account_id, amount, currency, amount_tx, rate, branch_id)
     VALUES ($1, $2, 1, 'main', $3::date, $4, 100, 'LYD', 100, 1, $5), ($1, $2, 2, 'main', $3::date, $6, -99, 'LYD', -99, 1, $5)`,
    [C1, e1, d, a5130, B1, a3101],
  );
  await fails(su.query('COMMIT'), '23514');
  await su.query('ROLLBACK');
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.journal_entries WHERE id = $1', [e1])).rows[0].n, 0);

  // 2) سطر واحد يفشل عند COMMIT
  const e2 = v7();
  await su.query('BEGIN');
  await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
  await su.query(
    `INSERT INTO app.journal_entries (company_id, id, book, kind, branch_id, year, no, entry_date, period_id, actor_id, operation_id, reason)
     VALUES ($1, $2, 'main', 'manual', $3, $4, 9002, $5::date, $6, $7, $8, 'سطر واحد')`,
    [C1, e2, B1, yr, d, per, ID.user(1), v7()],
  );
  await su.query(
    `INSERT INTO app.journal_lines (company_id, entry_id, line_no, book, entry_date, account_id, amount, currency, amount_tx, rate, branch_id)
     VALUES ($1, $2, 1, 'main', $3::date, $4, 50, 'LYD', 50, 1, $5)`,
    [C1, e2, d, a5130, B1],
  );
  await fails(su.query('COMMIT'), '23514');
  await su.query('ROLLBACK');

  // 3) سطر بلا فرع يُرفض
  const e3 = v7();
  await su.query('BEGIN');
  await su.query(
    `INSERT INTO app.journal_entries (company_id, id, book, kind, branch_id, year, no, entry_date, period_id, actor_id, operation_id, reason)
     VALUES ($1, $2, 'main', 'manual', $3, $4, 9003, $5::date, $6, $7, $8, 'بلا فرع')`,
    [C1, e3, B1, yr, d, per, ID.user(1), v7()],
  );
  await fails(su.query(
    `INSERT INTO app.journal_lines (company_id, entry_id, line_no, book, entry_date, account_id, amount, currency, amount_tx, rate, branch_id)
     VALUES ($1, $2, 1, 'main', $3::date, $4, 50, 'LYD', 50, 1, NULL)`,
    [C1, e3, d, a5130],
  ), '23502');
  await su.query('ROLLBACK');

  // 4) سطر يُضاف لقيد من معاملة سابقة ⇒ LEDGER_LINE_OUTSIDE_ENTRY
  const okId = await postEvent(su, {
    event: 'sale', sourceId: v7(),
    amounts: { revenue: 100, discount: 0, tax: 0, total: 100, cost: 0 },
    attrs: { settlement: 'cash' },
  });
  const err = await fails(su.query(
    `INSERT INTO app.journal_lines (company_id, entry_id, line_no, book, entry_date, account_id, amount, currency, amount_tx, rate, branch_id)
     VALUES ($1, $2, 99, 'main', $3::date, $4, 10, 'LYD', 10, 1, $5)`,
    [C1, okId, d, a5130, B1],
  ), 'QDSTA');
  assert.equal(err.detail, 'LEDGER_LINE_OUTSIDE_ENTRY');
  no500(app);
});

test('L3 القيود الذهبية GE1–GE10 بأرقامها كما هي', async () => {
  const { app, su } = await setup();
  const d = await today(su);

  // GE1: بيع نقدي
  const s1 = v7();
  const ge1 = await postEvent(su, {
    event: 'sale', sourceType: 'sale', sourceId: s1, date: d,
    amounts: { revenue: 1000, discount: 50, tax: 0, total: 950, cost: 600 },
    attrs: { settlement: 'cash' }, context: { warehouses: { inventory: W1 } },
  });
  await assertGolden(su, ge1, [
    ['1101001', 950, 1], ['4101001', -1000, 2], ['4101003', 50, 3], ['5101001', 600, 9], ['1103001', -600, 10],
  ], { event: 'sale', sourceType: 'sale', sourceId: s1, warehouses: { '1103001': W1 } });

  // GE1 بلا مخزن ⇒ 422 warehouses
  const noWh = await fails(postEvent(su, {
    event: 'sale', sourceId: v7(), date: d,
    amounts: { revenue: 1000, discount: 50, tax: 0, total: 950, cost: 600 },
    attrs: { settlement: 'cash' },
  }), 'QDVAL');
  assert.equal(noWh.detail, 'warehouses');

  // GE2: بيع آجل بضريبة وتكلفة 0
  const s2 = v7();
  const ge2 = await postEvent(su, {
    event: 'sale', sourceType: 'sale', sourceId: s2, date: d,
    amounts: { revenue: 200, discount: 0, tax: 20, total: 220, cost: 0 },
    attrs: { settlement: 'credit' },
  });
  await assertGolden(su, ge2, [
    ['1102001', 220, 5], ['4101001', -200, 6], ['2103001', -20, 8],
  ], { event: 'sale', sourceType: 'sale', sourceId: s2 });

  // GE3: مرتجع بيع آجل
  const s3 = v7();
  const ge3 = await postEvent(su, {
    event: 'sale_return', sourceType: 'sale_return', sourceId: s3, date: d,
    amounts: { revenue: 100, discount: 10, tax: 0, total: 90, cost: 70 },
    attrs: { settlement: 'credit' }, context: { warehouses: { inventory: W1 } },
  });
  await assertGolden(su, ge3, [
    ['4101002', 100, 5], ['4101003', -10, 6], ['1102001', -90, 8], ['1103001', 70, 9], ['5101001', -70, 10],
  ], { event: 'sale_return', sourceType: 'sale_return', sourceId: s3, warehouses: { '1103001': W1 } });

  // GE4: تم التسليم (COD) — مخزن عبور
  const WT = uid(1039);
  await su.query("INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind) VALUES ($1, $2, $3, 'WT1', 'عبور', 'transit')", [WT, C1, B1]);
  const s4 = v7();
  const ge4 = await postEvent(su, {
    event: 'courier_delivered', sourceType: 'shipment', sourceId: s4, date: d,
    amounts: { collected: 300, deposit: 50, tax: 0, revenue: 350, cost: 200 },
    context: { warehouses: { inventory_transit: WT } },
  });
  await assertGolden(su, ge4, [
    ['1104001', 300, 1], ['2102001', 50, 2], ['4101001', -350, 3], ['5101001', 200, 5], ['1103002', -200, 6],
  ], { event: 'courier_delivered', sourceType: 'shipment', sourceId: s4, warehouses: { '1103002': WT } });

  // GE5: دفع رواتب
  const s5 = v7();
  const ge5 = await postEvent(su, {
    event: 'payroll_paid', sourceType: 'payroll_run', sourceId: s5, date: d,
    amounts: { payable: 1000, net: 900, advances: 100 },
  });
  await assertGolden(su, ge5, [
    ['2103002', 1000, 1], ['1101001', -900, 2], ['1105002', -100, 3],
  ], { event: 'payroll_paid', sourceType: 'payroll_run', sourceId: s5 });

  // GE6: فرق عد الصندوق (عجز ثم فائض)
  const s6a = v7();
  const ge6a = await postEvent(su, {
    event: 'cash_count_difference', sourceType: 'cash_count', sourceId: s6a, date: d,
    amounts: { amount: 5 }, attrs: { direction: 'short' },
  });
  await assertGolden(su, ge6a, [['5302001', 5, 1], ['1101001', -5, 2]], { event: 'cash_count_difference', sourceType: 'cash_count', sourceId: s6a });

  const s6b = v7();
  const ge6b = await postEvent(su, {
    event: 'cash_count_difference', sourceType: 'cash_count', sourceId: s6b, date: d,
    amounts: { amount: 3 }, attrs: { direction: 'over' },
  });
  await assertGolden(su, ge6b, [['1101001', 3, 3], ['5302001', -3, 4]], { event: 'cash_count_difference', sourceType: 'cash_count', sourceId: s6b });

  // GE7: متطابقة خاطئة (total = 951) ⇒ 422 field='total' ولا قيد ولا رقم
  const beforeEntries = (await su.query('SELECT count(*)::int AS n FROM app.journal_entries WHERE company_id = $1', [C1])).rows[0].n;
  const beforeCounter = (await su.query("SELECT last_no FROM app.document_counters WHERE company_id = $1 AND branch_id = $2 AND doc_type = 'journal'", [C1, B1])).rows[0].last_no;
  const ge7 = await fails(postEvent(su, {
    event: 'sale', sourceId: v7(), date: d,
    amounts: { revenue: 1000, discount: 50, tax: 0, total: 951, cost: 600 },
    attrs: { settlement: 'cash' }, context: { warehouses: { inventory: W1 } },
  }), 'QDVAL');
  assert.equal(ge7.detail, 'total');
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.journal_entries WHERE company_id = $1', [C1])).rows[0].n, beforeEntries);
  assert.equal((await su.query("SELECT last_no FROM app.document_counters WHERE company_id = $1 AND branch_id = $2 AND doc_type = 'journal'", [C1, B1])).rows[0].last_no, beforeCounter);

  // GE8: غياب صفة settlement ⇒ 422 field='settlement'
  const ge8 = await fails(postEvent(su, {
    event: 'sale', sourceId: v7(), date: d,
    amounts: { revenue: 1000, discount: 50, tax: 0, total: 950, cost: 600 },
    attrs: {}, context: { warehouses: { inventory: W1 } },
  }), 'QDVAL');
  assert.equal(ge8.detail, 'settlement');

  // GE9: مفتاح مجهول، سالب، أو أكثر من 3 منازل ⇒ 422 field='amounts'
  for (const badAmt of [
    { revenue: 100, total: 100, bonus: 10 },
    { revenue: -10, total: -10 },
    { revenue: 1.0001, total: 1.0001 },
  ]) {
    const e = await fails(postEvent(su, { event: 'sale', sourceId: v7(), date: d, amounts: badAmt, attrs: { settlement: 'cash' } }), 'QDVAL');
    assert.equal(e.detail, 'amounts');
  }

  // GE10: كل المبالغ 0 ⇒ NULL ولا قيد ولا رقم مستهلك
  const ge10 = await postEvent(su, {
    event: 'sale', sourceId: v7(), date: d,
    amounts: { revenue: 0, discount: 0, tax: 0, total: 0, cost: 0 },
    attrs: { settlement: 'cash' },
  });
  assert.equal(ge10, null);
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.journal_entries WHERE company_id = $1', [C1])).rows[0].n, beforeEntries);
  assert.equal((await su.query("SELECT last_no FROM app.document_counters WHERE company_id = $1 AND branch_id = $2 AND doc_type = 'journal'", [C1, B1])).rows[0].last_no, beforeCounter);
  no500(app);
});

test('L4 دور بلا حساب (في شركة مستقلة) ⇒ NO_ACCOUNT_FOR_ROLE بلا أثر ولا استهلاك عدّاد', async () => {
  const { app, su } = await setup();
  // نلغي الاشتقاق الافتراضي لدور treasury في الشركة 2 عبر su
  await su.query('ALTER TABLE app.account_determination DISABLE TRIGGER t40_keep');
  await su.query("DELETE FROM app.account_determination WHERE company_id = $1 AND role = 'treasury'", [C2]);
  await su.query('ALTER TABLE app.account_determination ENABLE TRIGGER t40_keep');

  const err = await fails(postEvent(su, {
    company: C2, branch: ID.branch(2, 1), event: 'sale', sourceId: v7(),
    amounts: { revenue: 1000, discount: 50, tax: 0, total: 950, cost: 600 },
    attrs: { settlement: 'cash' }, context: { warehouses: { inventory: ID.warehouse(2, 1) } },
  }), 'QDSTA');
  assert.equal(err.detail, 'NO_ACCOUNT_FOR_ROLE');
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.journal_entries WHERE company_id = $1', [C2])).rows[0].n, 0);
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.journal_lines WHERE company_id = $1', [C2])).rows[0].n, 0);
  assert.equal((await su.query("SELECT count(*)::int AS n FROM app.document_counters WHERE company_id = $1 AND doc_type = 'journal'", [C2])).rows[0].n, 0);
  no500(app);
});

test('L5 حدث منصة بلا مجموعة قواعد ⇒ NO_POSTING_RULE', async () => {
  const { app, su } = await setup();
  await su.query("INSERT INTO app.accounting_event_types (key, name) VALUES ('orphan_event', 'حدث يتيم')");
  await su.query("INSERT INTO app.accounting_event_sources (event_key, key, kind) VALUES ('orphan_event', 'amount', 'amount')");
  const err = await fails(postEvent(su, {
    event: 'orphan_event', sourceType: 'orphan', sourceId: v7(), amounts: { amount: 10 },
  }), 'QDSTA');
  assert.equal(err.detail, 'NO_POSTING_RULE');
  no500(app);
});

test('L6 الفترات: سنة مفتوحة مع 12 فترة، فتح السنة التالية، رفض الفجوة، NO_PERIOD، وFISCAL_YEAR_EXISTS', async () => {
  const { app, boss, su } = await setup();
  // شركة جديدة
  const founder = await person(app, null, { n: 0, mfa: true });
  const cNew = must(await founder.run('org.create_company', {
    name: 'متجر فترات', currency: 'LYD', timezone: 'Africa/Tripoli',
    activity: { name: 'عام', sector: 'general' }, branch: { name: 'رئيسي' }, warehouse: { name: 'محل' }, // R6-1: الأرقام من العدّاد
  }), 200).body.result.id;
  const d = await today(su);
  const fy = (await su.query('SELECT * FROM app.fiscal_years WHERE company_id = $1', [cNew])).rows;
  assert.equal(fy.length, 1);
  assert.equal(fy[0].status, 'open');
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.periods WHERE company_id = $1 AND start_date <= $2::date AND end_date >= $2::date', [cNew, d])).rows[0].n, 1);
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.periods WHERE company_id = $1', [cNew])).rows[0].n, 12);

  // فتح السنة التالية عبر الأمر
  const y1 = (await su.query('SELECT start_date::text, end_date::text FROM app.fiscal_years WHERE company_id = $1', [C1])).rows[0];
  const y2Id = must(await boss.run('periods.open_year', {}), 200).body.result.id;
  const y2 = (await su.query('SELECT start_date::text, end_date::text FROM app.fiscal_years WHERE company_id = $1 AND id = $2', [C1, y2Id])).rows[0];
  assert.equal((await su.query('SELECT ($1::date + 1)::text AS next', [y1.end_date])).rows[0].next, y2.start_date);
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.periods WHERE company_id = $1 AND fiscal_year_id = $2', [C1, y2Id])).rows[0].n, 12);

  // إدراج سنة بفجوة بـ su ⇒ رفض
  await fails(su.query(
    "INSERT INTO app.fiscal_years (company_id, id, start_date, end_date) VALUES ($1, $2, ($3::date + interval '2 years')::date, ($3::date + interval '3 years' - interval '1 day')::date)",
    [C1, v7(), y2.start_date],
  ), 'QDVAL');

  // تاريخ خارج كل السنوات ⇒ NO_PERIOD
  const noPer = await fails(postEvent(su, {
    event: 'sale', sourceId: v7(), date: '2015-05-05',
    amounts: { revenue: 100, discount: 0, tax: 0, total: 100, cost: 0 }, attrs: { settlement: 'cash' },
  }), 'QDSTA');
  assert.equal(noPer.detail, 'NO_PERIOD');

  // تغيير fiscal_start_month بعد وجود سنة مالية ⇒ 409 STATE_CONFLICT (FISCAL_YEAR_EXISTS)
  assert.equal(must(await boss.run('accounting.set_profile', { fiscal_start_month: 7 }, { expected: 1 }), 409).body.error, 'STATE_CONFLICT');
  // تغيير rounding_cap وحده ما زال ينجح
  must(await boss.run('accounting.set_profile', { rounding_cap: 0.005 }, { expected: 1 }), 200);
  no500(app);
});

test('L7 حالات الفترة: closed ترفض الكل؛ soft_closed ترفض الحدث وتقبل اليدوي والعكس', async () => {
  const { app, boss, su } = await setup();
  const periods = (await su.query('SELECT id, no, start_date::text FROM app.periods WHERE company_id = $1 ORDER BY start_date', [C1])).rows;
  const p1 = periods[0];
  const p2 = periods[1];
  const a5130 = await acc(su, '5202001');
  const a3101 = await acc(su, '3101001');
  const manualPayload = (date) => ({
    branch: B1, date, reason: 'تسوية فترة',
    lines: [{ account: a5130, debit: '50.000', branch: B1 }, { account: a3101, credit: '50.000', branch: B1 }],
  });

  // قيد يدوي في الفترة 1 قبل تغيير حالتها (لاستخدامه في العكس لاحقاً)
  const m1 = must(await boss.run('journal.post', manualPayload(p1.start_date)), 200).body.result.id;

  // soft_closed على الفترة 2: ترفض الحدث وتقبل اليدوي والعكس
  await su.query("UPDATE app.periods SET status = 'soft_closed' WHERE company_id = $1 AND id = $2", [C1, p2.id]);
  const evSoft = await fails(postEvent(su, {
    event: 'sale', sourceId: v7(), date: p2.start_date,
    amounts: { revenue: 100, discount: 0, tax: 0, total: 100, cost: 0 }, attrs: { settlement: 'cash' },
  }), 'QDSTA');
  assert.equal(evSoft.detail, 'PERIOD_CLOSED');
  must(await boss.run('journal.post', manualPayload(p2.start_date)), 200);
  must(await boss.run('journal.reverse', { entry: m1, date: p2.start_date, reason: 'عكس في فترة ناعمة' }), 200);

  // closed على الفترة 1: ترفض الحدث واليدوي والعكس
  const m2 = must(await boss.run('journal.post', manualPayload(p2.start_date)), 200).body.result.id;
  await su.query("UPDATE app.periods SET status = 'closed' WHERE company_id = $1 AND id = $2", [C1, p1.id]);
  const evClosed = await fails(postEvent(su, {
    event: 'sale', sourceId: v7(), date: p1.start_date,
    amounts: { revenue: 100, discount: 0, tax: 0, total: 100, cost: 0 }, attrs: { settlement: 'cash' },
  }), 'QDSTA');
  assert.equal(evClosed.detail, 'PERIOD_CLOSED');
  assert.equal(must(await boss.run('journal.post', manualPayload(p1.start_date)), 409).body.error, 'STATE_CONFLICT');
  assert.equal(must(await boss.run('journal.reverse', { entry: m2, date: p1.start_date, reason: 'عكس في مقفلة' }), 409).body.error, 'STATE_CONFLICT');
  no500(app);
});

test('L8 قفل الفرع: يقفل B1 ولا يقفل B2، وقيد مشترك يُرفض، ولا رجوع ولا غد', async () => {
  const { app, boss, su } = await setup();
  const yest = await today(su, -1);
  const tom = await today(su, 1);
  const twoAgo = await today(su, -2);
  const a5130 = await acc(su, '5202001');
  const a3101 = await acc(su, '3101001');

  // قفل للغد ⇒ 422 through
  assert.equal(must(await boss.run('periods.lock_branch', { branch: B1, through: tom }), 422).body.field, 'through');
  // قفل B1 حتى أمس
  must(await boss.run('periods.lock_branch', { branch: B1, through: yest }), 200);
  // الرجوع بالقفل ⇒ 409 STATE_CONFLICT
  assert.equal(must(await boss.run('periods.lock_branch', { branch: B1, through: twoAgo }), 409).body.error, 'STATE_CONFLICT');

  // قيد أمس في B1 يُرفض، وفي B2 يُقبل
  const lockErr = await fails(postEvent(su, {
    event: 'sale', sourceId: v7(), date: yest, branch: B1,
    amounts: { revenue: 100, discount: 0, tax: 0, total: 100, cost: 0 }, attrs: { settlement: 'cash' },
  }), 'QDSTA');
  assert.equal(lockErr.detail, 'PERIOD_CLOSED');
  assert.ok(await postEvent(su, {
    event: 'sale', sourceId: v7(), date: yest, branch: B2,
    amounts: { revenue: 100, discount: 0, tax: 0, total: 100, cost: 0 }, attrs: { settlement: 'cash' },
  }));

  // قيد يدوي برأس B2 وسطراه في B2 و B1 (المقفل) ⇒ 409 STATE_CONFLICT
  assert.equal(must(await boss.run('journal.post', {
    branch: B2, date: yest, reason: 'قيد مشترك',
    lines: [{ account: a5130, debit: '25.000', branch: B2 }, { account: a3101, credit: '25.000', branch: B1 }],
  }), 409).body.error, 'STATE_CONFLICT');
  no500(app);
});

test('L9 (F48) عكس قيد فترة مقفلة بتاريخ مفتوح ينجح مرة واحدة؛ ومنع التكرار وعكس العكس وعكس الحدث', async () => {
  const { app, boss, su } = await setup();
  const periods = (await su.query('SELECT id, start_date::text FROM app.periods WHERE company_id = $1 ORDER BY start_date', [C1])).rows;
  const dClosed = periods[0].start_date;
  const dOpen = periods[1].start_date;
  const a5130 = await acc(su, '5202001');
  const a3101 = await acc(su, '3101001');

  const orig = must(await boss.run('journal.post', {
    branch: B1, date: dClosed, reason: 'قيد أصلي',
    lines: [{ account: a5130, debit: '120.500', branch: B1 }, { account: a3101, credit: '120.500', branch: B1 }],
  }), 200).body.result.id;

  // إقفال الفترة الأولى
  await su.query("UPDATE app.periods SET status = 'closed' WHERE company_id = $1 AND id = $2", [C1, periods[0].id]);

  // عكس بتاريخ الفترة المقفلة ⇒ 409
  assert.equal(must(await boss.run('journal.reverse', { entry: orig, date: dClosed, reason: 'محاولة في مقفلة' }), 409).body.error, 'STATE_CONFLICT');

  // عكس بتاريخ مفتوح ⇒ ينجح والسطور معكوسة والرصيد صفر
  const rev = must(await boss.run('journal.reverse', { entry: orig, date: dOpen, reason: 'تصحيح خطأ' }), 200).body.result.id;
  const revLines = await entryLines(su, rev);
  assert.deepEqual(revLines.map((l) => [l.code, Number(l.amount)]), [['5202001', -120.5], ['3101001', 120.5]]);
  const net = (await su.query('SELECT sum(amount)::text AS s FROM app.journal_lines WHERE company_id = $1 AND account_id = $2', [C1, a5130])).rows[0].s;
  assert.equal(Number(net), 0);

  // عكس ثانٍ ⇒ 409
  assert.equal(must(await boss.run('journal.reverse', { entry: orig, date: dOpen, reason: 'عكس مكرر' }), 409).body.error, 'STATE_CONFLICT');
  // عكس العكس ⇒ 409
  assert.equal(must(await boss.run('journal.reverse', { entry: rev, date: dOpen, reason: 'عكس العكس' }), 409).body.error, 'STATE_CONFLICT');
  // عكس قيد حدث عبر journal.reverse ⇒ 409 (SOURCE_DOCUMENT)
  const evId = await postEvent(su, {
    event: 'sale', sourceId: v7(), date: dOpen,
    amounts: { revenue: 100, discount: 0, tax: 0, total: 100, cost: 0 }, attrs: { settlement: 'cash' },
  });
  assert.equal(must(await boss.run('journal.reverse', { entry: evId, date: dOpen, reason: 'عكس حدث' }), 409).body.error, 'STATE_CONFLICT');
  no500(app);
});

test('L10 القيد اليدوي M1، ومنع المراقبة وغير المتوازن والأب وغير النشط والنطاق والسبب وMFA', async () => {
  const { app, boss, su } = await setup();
  const d = await today(su);
  const a5130 = await acc(su, '5202001');
  const a3101 = await acc(su, '3101001');
  const a1101 = await acc(su, '1101001'); // مراقبة خزينة
  const a5 = await acc(su, '5'); // أب تجميعي

  // M1 ينجح
  const m1 = must(await boss.run('journal.post', {
    branch: B1, date: d, description: 'مصروف افتتاحي', reason: 'إثبات مصروف',
    lines: [{ account: a5130, debit: '100.000', branch: B1 }, { account: a3101, credit: '100.000', branch: B1 }],
  }), 200).body.result.id;
  const hdr = (await su.query('SELECT kind, book FROM app.journal_entries WHERE id = $1', [m1])).rows[0];
  assert.deepEqual([hdr.kind, hdr.book], ['manual', 'main']);
  const m1Lines = await entryLines(su, m1);
  assert.deepEqual(m1Lines.map((l) => [l.code, Number(l.amount), l.rule_line, l.rule_set_version]), [
    ['5202001', 100, null, null], ['3101001', -100, null, null],
  ]);

  // حساب مراقبة (1101) ⇒ 422 lines
  assert.equal(must(await boss.run('journal.post', {
    branch: B1, date: d, reason: 'مراقبة',
    lines: [{ account: a1101, debit: '10', branch: B1 }, { account: a3101, credit: '10', branch: B1 }],
  }), 422).body.field, 'lines');

  // غير متوازن ⇒ 422 lines
  assert.equal(must(await boss.run('journal.post', {
    branch: B1, date: d, reason: 'غير متوازن',
    lines: [{ account: a5130, debit: '10', branch: B1 }, { account: a3101, credit: '9', branch: B1 }],
  }), 422).body.field, 'lines');

  // حساب أب تجميعي ⇒ 422 lines
  assert.equal(must(await boss.run('journal.post', {
    branch: B1, date: d, reason: 'أب تجميعي',
    lines: [{ account: a5, debit: '10', branch: B1 }, { account: a3101, credit: '10', branch: B1 }],
  }), 422).body.field, 'lines');

  // حساب غير نشط ⇒ 422 lines
  const dead = must(await boss.run('accounts.create', { name: 'موقوف', parent: await acc(su, '5101'), posting: true }), 200).body.result.id;
  must(await boss.run('accounts.set_status', { account: dead, status: 'inactive' }, { expected: 1 }), 200);
  assert.equal(must(await boss.run('journal.post', {
    branch: B1, date: d, reason: 'غير نشط',
    lines: [{ account: dead, debit: '10', branch: B1 }, { account: a3101, credit: '10', branch: B1 }],
  }), 422).body.field, 'lines');

  // بلا سبب ⇒ 422 reason
  assert.equal(must(await boss.run('journal.post', {
    branch: B1, date: d,
    lines: [{ account: a5130, debit: '10', branch: B1 }, { account: a3101, credit: '10', branch: B1 }],
  }), 422).body.field, 'reason');

  // فرع خارج نطاق المستخدم ⇒ 403
  const acctB1 = await person(app, 'accountant', { mfa: true, scope: { branch: B1 } });
  assert.equal(must(await acctB1.run('journal.post', {
    branch: B1, date: d, reason: 'فرع آخر',
    lines: [{ account: a5130, debit: '10', branch: B1 }, { account: a3101, credit: '10', branch: B2 }],
  }), 403).body.error, 'FORBIDDEN');

  // MFA للخطر العالي: محاسب بلا MFA بعد انتهاء فترة السماح يُرفض
  const acctNoMfa = await person(app, 'accountant', { mfa: false });
  await su.query('ALTER TABLE app.users DISABLE TRIGGER t30_grace');
  await su.query("UPDATE app.users SET mfa_grace_started_at = now() - interval '15 days' WHERE id = $1", [acctNoMfa.id]);
  await su.query('ALTER TABLE app.users ENABLE TRIGGER t30_grace');
  assert.equal(must(await acctNoMfa.run('journal.reverse', {
    entry: m1, date: d, reason: 'عكس بلا mfa',
  }), 403).body.error, 'MFA_REQUIRED');
  // مراجعة R5-2 (قرار المالك): القيد اليدوي نفسه خطر عالٍ ⇒ MFA
  assert.equal(must(await acctNoMfa.run('journal.post', {
    branch: B1, date: d, reason: 'قيد بلا mfa',
    lines: [{ account: a5130, debit: '1.000', branch: B1 }, { account: a3101, credit: '1.000', branch: B1 }],
  }), 403).body.error, 'MFA_REQUIRED');
  no500(app);
});

test('L11 (B17) البعد الإلزامي وتوحيد dimension_set_id', async () => {
  const { app, boss, su } = await setup();
  const d = await today(su);
  const a5130 = await acc(su, '5202001');
  const a3101 = await acc(su, '3101001');

  must(await boss.run('dimensions.define', { key: 'project', name: 'المشروع', values: [{ name: 'مشروع 1' }, { name: 'مشروع 2' }] }), 200);
  must(await boss.run('accounts.require_dimension', { account: a5130, dimension: 'project' }), 200);
  assert.equal(must(await boss.run('accounts.require_dimension', { account: a5130, dimension: 'project' }), 409).body.error, 'CONFLICT');

  // M1 بلا البُعد ⇒ 422 dimensions
  assert.equal(must(await boss.run('journal.post', {
    branch: B1, date: d, reason: 'بلا بعد',
    lines: [{ account: a5130, debit: '100', branch: B1 }, { account: a3101, credit: '100', branch: B1 }],
  }), 422).body.field, 'dimensions');

  // قيدان بنفس الأبعاد يشتركان في dimension_set_id واحد
  const e1 = must(await boss.run('journal.post', {
    branch: B1, date: d, reason: 'قيد 1 ببعد',
    lines: [{ account: a5130, debit: '100', branch: B1, dimensions: { project: '001' } }, { account: a3101, credit: '100', branch: B1 }],
  }), 200).body.result.id;
  const e2 = must(await boss.run('journal.post', {
    branch: B1, date: d, reason: 'قيد 2 ببعد',
    lines: [{ account: a5130, debit: '50', branch: B1, dimensions: { project: '001' } }, { account: a3101, credit: '50', branch: B1 }],
  }), 200).body.result.id;
  const ds1 = (await entryLines(su, e1))[0].dimension_set_id;
  const ds2 = (await entryLines(su, e2))[0].dimension_set_id;
  assert.ok(ds1);
  assert.equal(ds1, ds2);
  assert.equal((await su.query('SELECT count(*)::int AS n FROM app.dimension_sets WHERE company_id = $1', [C1])).rows[0].n, 1);
  no500(app);
});

test('L12 الاشتقاق والإصدار: GE11 وGE12 و/accounting/why في 200 سياق عشوائي', async () => {
  const { app, boss, su } = await setup();
  const d0 = await today(su);
  const d1 = await today(su, 1);
  // إن كان الغد في سنة مالية جديدة، افتحها أولاً
  if (d1.slice(0, 4) !== d0.slice(0, 4)) must(await boss.run('periods.open_year', {}), 200);

  // GE11: اشتقاق بالفرع 4105 في B2
  const a4105 = must(await boss.run('accounts.create', { name: 'مبيعات الفرع 2', parent: await acc(su, '4101'), posting: true }), 200).body.result.id;
  must(await boss.run('accounting.map_role', { role: 'sales_revenue', branch: B2, account: a4105, valid_from: '2026-01-01' }), 200);
  const s11 = v7();
  const ge11 = await postEvent(su, {
    event: 'sale', sourceType: 'sale', sourceId: s11, date: d0, branch: B2,
    amounts: { revenue: 1000, discount: 50, tax: 0, total: 950, cost: 600 },
    attrs: { settlement: 'cash' }, context: { warehouses: { inventory: W2 } },
  });
  await assertGolden(su, ge11, [
    ['1101001', 950, 1], ['4101004', -1000, 2], ['4101003', 50, 3], ['5101001', 600, 9], ['1103001', -600, 10],
  ], { event: 'sale', sourceType: 'sale', sourceId: s11, warehouses: { '1103001': W2 } });

  const why = must(await boss.get(`${P()}/accounting/why?role=sales_revenue&branch=${B2}`), 200).body;
  assert.equal(why.role, 'sales_revenue');
  assert.equal(why.account.code, '4101004');
  assert.equal(why.candidates.length, 2);
  const win = why.candidates.find((x) => x.winner);
  assert.equal(win.account, a4105);
  assert.equal(win.weight, 8);

  // GE12: قاعدة شركة v1 تبدل سطري الخصم (3 و7) إلى expense_general من الغد
  const modSale = SALE.map((l) => (l.line === 3 || l.line === 7 ? { ...l, role: 'expense_general' } : l));
  const rsId = must(await boss.run('rules.draft', { event: 'sale', valid_from: d1, lines: modSale, conditions: SALE_IF }), 200).body.result.id;
  must(await boss.run('rules.validate', { rule_set: rsId }), 200);
  must(await boss.run('rules.activate', { rule_set: rsId, reason: 'تحويل خصم المبيعات' }), 200);

  const s12a = v7();
  const ge12Today = await postEvent(su, {
    event: 'sale', sourceType: 'sale', sourceId: s12a, date: d0, branch: B1,
    amounts: { revenue: 1000, discount: 50, tax: 0, total: 950, cost: 600 },
    attrs: { settlement: 'cash' }, context: { warehouses: { inventory: W1 } },
  });
  await assertGolden(su, ge12Today, [
    ['1101001', 950, 1], ['4101001', -1000, 2], ['4101003', 50, 3], ['5101001', 600, 9], ['1103001', -600, 10],
  ], { event: 'sale', sourceType: 'sale', sourceId: s12a, ruleSource: 'template', ruleVersion: 2 /* R6-1 */, warehouses: { '1103001': W1 } });

  const s12b = v7();
  const ge12Tom = await postEvent(su, {
    event: 'sale', sourceType: 'sale', sourceId: s12b, date: d1, branch: B1,
    amounts: { revenue: 1000, discount: 50, tax: 0, total: 950, cost: 600 },
    attrs: { settlement: 'cash' }, context: { warehouses: { inventory: W1 } },
  });
  await assertGolden(su, ge12Tom, [
    ['1101001', 950, 1], ['4101001', -1000, 2], ['5202001', 50, 3], ['5101001', 600, 9], ['1103001', -600, 10],
  ], { event: 'sale', sourceType: 'sale', sourceId: s12b, ruleSource: 'company', ruleVersion: 1, warehouses: { '1103001': W1 } });
  const tomHdr = (await su.query('SELECT rule_set_id FROM app.journal_entries WHERE id = $1', [ge12Tom])).rows[0];
  assert.equal(tomHdr.rule_set_id, rsId);
  // قيد اليوم لم يتغير
  assert.equal((await entryLines(su, ge12Today))[2].code, '4101003');

  // 200 سياق عشوائي: /accounting/why يطابق resolve_account
  const cat1 = must(await boss.run('catalog.create_category', { name: 'ملابس' }), 200).body.result.id;
  const a5109 = must(await boss.run('accounts.create', { name: 'تكلفة نشاط', parent: await acc(su, '5101'), posting: true }), 200).body.result.id;
  const a5108 = must(await boss.run('accounts.create', { name: 'تكلفة تصنيف', parent: await acc(su, '5101'), posting: true }), 200).body.result.id;
  must(await boss.run('accounting.map_role', { role: 'cogs', activity: ID.activity(1, 1), account: a5109, valid_from: '2026-01-01' }), 200);
  must(await boss.run('accounting.map_role', { role: 'cogs', category: cat1, account: a5108, valid_from: '2026-01-01' }), 200);
  const branches = [null, B1, B2];
  const acts = [null, ID.activity(1, 1), ID.activity(1, 2)];
  const cats = [null, cat1];
  const wks = [null, 'sales', 'central', 'damaged'];
  const roles = ['sales_revenue', 'cogs', 'inventory'];
  const pick = (arr) => arr[crypto.randomInt(arr.length)];
  for (let i = 0; i < 200; i += 1) {
    const role = pick(roles);
    const br = pick(branches);
    const ac = pick(acts);
    const ct = pick(cats);
    const wk = pick(wks);
    const qs = new URLSearchParams({ role, date: d0 });
    if (br) qs.set('branch', br);
    if (ac) qs.set('activity', ac);
    if (ct) qs.set('category', ct);
    if (wk) qs.set('warehouse_kind', wk);
    const res = must(await boss.get(`${P()}/accounting/why?${qs}`), 200).body;
    const direct = (await su.query('SELECT app_private.resolve_account($1, $2, $3::date, $4, $5, $6, $7) AS id', [C1, role, d0, br, ac, ct, wk])).rows[0].id;
    assert.equal(res.account?.id ?? null, direct);
  }
  no500(app);
});

test('L13 (B13) دفتر tax لا يغيّر main ويستعمل عدّاد journal_tax ولا يظهر في /ledger و/journal', async () => {
  const { app, boss, su } = await setup();
  const a1101 = await acc(su, '1101001');
  const taxId = await postEvent(su, {
    event: 'sale', sourceId: v7(), book: 'tax',
    amounts: { revenue: 500, discount: 0, tax: 0, total: 500, cost: 0 },
    attrs: { settlement: 'cash' },
  });
  assert.ok(taxId);
  const mainSum = (await su.query("SELECT coalesce(sum(amount), 0)::text AS s FROM app.journal_lines WHERE company_id = $1 AND book = 'main'", [C1])).rows[0].s;
  assert.equal(Number(mainSum), 0);
  const cntTax = (await su.query("SELECT last_no FROM app.document_counters WHERE company_id = $1 AND doc_type = 'journal_tax'", [C1])).rows[0].last_no;
  assert.equal(Number(cntTax), 1);
  assert.equal(must(await boss.get(`${P()}/ledger/${a1101}`), 200).body.items.length, 0);
  assert.equal(must(await boss.get(`${P()}/journal`), 200).body.items.length, 0);
  no500(app);
});

test('L14 إقفال × ترحيل متزامنان: كل ترحيل إما ينجح قبل الإقفال أو يُرفض بـPERIOD_CLOSED', async () => {
  const { app, su } = await setup();
  const d = await today(su);
  const perId = (await su.query('SELECT id FROM app.periods WHERE company_id = $1 AND start_date <= $2::date AND end_date >= $2::date', [C1, d])).rows[0].id;

  const conns = await Promise.all(Array.from({ length: 20 }, () => connect(app.name)));
  const closer = await connect(app.name);

  const posters = conns.map(async (c, i) => {
    if (i >= 10) await new Promise((r) => setTimeout(r, 15));
    try {
      await postEvent(c, {
        event: 'sale', sourceId: v7(), date: d,
        amounts: { revenue: 100, discount: 0, tax: 0, total: 100, cost: 0 },
        attrs: { settlement: 'cash' },
      });
      return 'ok';
    } catch (e) {
      if (e.code === 'QDSTA' && e.detail === 'PERIOD_CLOSED') return 'closed';
      throw e;
    }
  });

  const closeJob = (async () => {
    await new Promise((r) => setTimeout(r, 5));
    await closer.query('BEGIN');
    await closer.query('SELECT app_private.lock_period_exclusive($1)', [C1]);
    await closer.query("UPDATE app.periods SET status = 'closed' WHERE company_id = $1 AND id = $2", [C1, perId]);
    await closer.query('COMMIT');
  })();

  const results = await Promise.all([...posters, closeJob]);
  const outcomes = results.slice(0, 20);
  const okCount = outcomes.filter((x) => x === 'ok').length;
  const closedCount = outcomes.filter((x) => x === 'closed').length;
  assert.equal(okCount + closedCount, 20);
  const inDb = (await su.query('SELECT count(*)::int AS n FROM app.journal_entries WHERE company_id = $1 AND period_id = $2', [C1, perId])).rows[0].n;
  assert.equal(inDb, okCount);
  // أي ترحيل بعد الإقفال يُرفض
  const afterClose = await fails(postEvent(su, {
    event: 'sale', sourceId: v7(), date: d,
    amounts: { revenue: 100, discount: 0, tax: 0, total: 100, cost: 0 }, attrs: { settlement: 'cash' },
  }), 'QDSTA');
  assert.equal(afterClose.detail, 'PERIOD_CLOSED');
  no500(app);
});

test('L15 200 ترحيل متزامن لـGE1 على 8 اتصالات: بلا deadlock ومجموع 4101 = -200,000 وأرقام متصلة', async () => {
  const { app, su } = await setup();
  const d = await today(su);
  const conns = await Promise.all(Array.from({ length: 8 }, () => connect(app.name)));
  await Promise.all(conns.map(async (c) => {
    for (let i = 0; i < 25; i += 1) {
      await postEvent(c, {
        event: 'sale', sourceId: v7(), date: d,
        amounts: { revenue: 1000, discount: 50, tax: 0, total: 950, cost: 600 },
        attrs: { settlement: 'cash' }, context: { warehouses: { inventory: W1 } },
      });
    }
  }));
  const a4101 = await acc(su, '4101001');
  const sum = (await su.query('SELECT sum(amount)::text AS s FROM app.journal_lines WHERE company_id = $1 AND account_id = $2', [C1, a4101])).rows[0].s;
  assert.equal(sum, '-200000.000');
  const nos = (await su.query('SELECT no::int AS n FROM app.journal_entries WHERE company_id = $1 AND branch_id = $2 ORDER BY no', [C1, B1])).rows.map((r) => r.n);
  assert.equal(nos.length, 200);
  assert.equal(nos[0], 1);
  assert.equal(nos[199], 200);
  assert.equal(new Set(nos).size, 200);
  no500(app);
});

test('L16 القراءات: الأستاذ بالصفحات، نطاق الفرع، المصدر، تفاصيل القيد، تواريخ خاطئة، والصلاحيات', async () => {
  const { app, boss, su } = await setup();
  const d = await today(su);
  const a1101 = await acc(su, '1101001');
  const src1 = v7();
  const e1 = await postEvent(su, {
    event: 'sale', sourceType: 'sale', sourceId: src1, date: d, branch: B1,
    amounts: { revenue: 1000, discount: 50, tax: 0, total: 950, cost: 600 },
    attrs: { settlement: 'cash' }, context: { warehouses: { inventory: W1 } },
  });
  const e2 = await postEvent(su, {
    event: 'sale', sourceType: 'sale', sourceId: v7(), date: d, branch: B2,
    amounts: { revenue: 200, discount: 0, tax: 0, total: 200, cost: 0 },
    attrs: { settlement: 'cash' },
  });

  // الأستاذ لحساب 1101
  const led = must(await boss.get(`${P()}/ledger/${a1101}?from=${d}&to=${d}`), 200).body;
  assert.equal(led.items.length, 2);
  assert.equal(Number(led.items[0].amount), 950);
  assert.equal(Number(led.items[1].amount), 200);

  // ترقيم الصفحات (after)
  const page2 = must(await boss.get(`${P()}/ledger/${a1101}?after=${led.items[0].id}`), 200).body;
  assert.equal(page2.items.length, 1);
  assert.equal(page2.items[0].entry_id, e2);

  // نطاق الفرع: محاسب B1 لا يرى سطور أو قيود B2
  const acctB1 = await person(app, 'accountant', { mfa: true, scope: { branch: B1 } });
  const b1Led = must(await acctB1.get(`${P()}/ledger/${a1101}`), 200).body.items;
  assert.equal(b1Led.length, 1);
  assert.equal(b1Led[0].branch_id, B1);
  const b1J = must(await acctB1.get(`${P()}/journal`), 200).body.items;
  assert.equal(b1J.length, 1);
  assert.equal(b1J[0].id, e1);
  must(await acctB1.get(`${P()}/journal/${e2}`), 404);

  // من المستند إلى قيده، وتفاصيل القيد، والسنوات المالية
  const bySrc = must(await boss.get(`${P()}/journal-sources?type=sale&source=${src1}`), 200).body.items;
  assert.equal(bySrc.length, 1);
  assert.equal(bySrc[0].id, e1);
  const det = must(await boss.get(`${P()}/journal/${e1}`), 200).body;
  assert.equal(det.id, e1);
  assert.equal(det.lines.length, 5);
  const fys = must(await boss.get(`${P()}/fiscal-years`), 200).body.items;
  assert.equal(fys.length, 1);
  assert.equal(fys[0].periods.length, 12);

  // تاريخ خاطئ ⇒ 422
  must(await boss.get(`${P()}/ledger/${a1101}?from=2026-02-30`), 422);
  must(await boss.get(`${P()}/journal?to=not-a-date`), 422);

  // بلا صلاحية ⇒ 403
  const cashier = await person(app, 'cashier', { mfa: true, scope: { branch: B1 } });
  must(await cashier.get(`${P()}/ledger/${a1101}`), 403);
  must(await cashier.get(`${P()}/journal`), 403);
  must(await cashier.get(`${P()}/fiscal-years`), 403);
  no500(app);
});

test('L17 العزل بين شركتين في المجموعة نفسها', async () => {
  const { app, su } = await setup();
  const d = await today(su);
  const e1 = await postEvent(su, {
    company: C1, branch: B1, event: 'sale', sourceId: v7(), date: d,
    amounts: { revenue: 100, discount: 0, tax: 0, total: 100, cost: 0 }, attrs: { settlement: 'cash' },
  });
  const owner2 = await person(app, 'owner', { n: 2, mfa: true });
  assert.equal(must(await owner2.get(`${P(2)}/journal`), 200).body.items.length, 0);
  must(await owner2.get(`${P(2)}/journal/${e1}`), 404);
  // ledger_post في سياق الشركة 2 لا يقبل فرع الشركة 1 أو مخزن الشركة 1
  await fails(postEvent(su, {
    company: C2, branch: B1, event: 'sale', sourceId: v7(), date: d,
    amounts: { revenue: 100, discount: 0, tax: 0, total: 100, cost: 0 }, attrs: { settlement: 'cash' },
  }));
  await fails(postEvent(su, {
    company: C2, branch: ID.branch(2, 1), event: 'sale', sourceId: v7(), date: d,
    amounts: { revenue: 100, discount: 0, tax: 0, total: 100, cost: 50 },
    attrs: { settlement: 'cash' }, context: { warehouses: { inventory: W1 } },
  }), 'QDVAL');
  no500(app);
});

test('L18 (G11 موسّع) لا كود حساب ولا اسم قطاع ولا اسم قالب ولا دور حرفي في دوال الأستاذ الجديدة', async () => {
  const { app, su } = await setup();
  const fns = (await su.query(`SELECT p.proname, p.prosrc FROM pg_proc p WHERE p.pronamespace = 'app_private'::regnamespace
    AND (p.proname IN ('open_fiscal_year', 'period_lock_key', 'lock_period_shared', 'lock_period_exclusive', 'check_posting_date',
      'dimension_set', 'account_candidates', 'parse_amount', 'ledger_post', 'ledger_reverse', 'ledger_manual',
      'check_fiscal_year', 'check_journal_line', 'check_journal_balance', 'forbid_update')
      OR p.proname ~ '^do_(journal|periods|opening)_' OR p.proname = 'do_accounts_require_dimension')`)).rows;
  assert.equal(fns.length, 35); // R5-7: ‏5 لأوامر الفترات؛ R5-8: do_opening_post؛ R6-3: ‏3 أغلفة رمز + 3 لمسودة القيد + 3 لمسودة الافتتاح
  const sectors = (await su.query('SELECT key FROM app.sector_templates')).rows.map((r) => r.key);
  const templates = (await su.query('SELECT DISTINCT key FROM app.accounting_templates')).rows.map((r) => r.key);
  const roles = (await su.query('SELECT key FROM app.posting_roles')).rows.map((r) => r.key);
  for (const f of fns) {
    assert.doesNotMatch(f.prosrc, /'[0-9]{1,6}'/, `${f.proname}: كود حساب حرفي`);
    for (const s of [...sectors, ...templates, 'pharmacy', 'bakery', 'laundry']) {
      assert.ok(!new RegExp(`'${s}'`).test(f.prosrc), `${f.proname}: قطاع/قالب ${s}`);
    }
    // نوع المراقبة ليس دوراً (R5-4: 'treasury' نوع مراقبة واسم دور معاً)
    const clean = f.prosrc.replace(/(control_kind|v_acc_ctl)\s*(=|IS DISTINCT FROM)\s*'(inventory|treasury)'/g, '');
    for (const r of roles) {
      assert.ok(!new RegExp(`'${r}'`).test(clean), `${f.proname}: دور ${r} حرفي`);
    }
  }
  no500(app);
});

test('L19 (مراجعة R5-2) ترقيم كشف الحساب بالسطر: قيد بسطرين على الحساب نفسه لا يُقطع بين صفحتين', async () => {
  const { app, boss, su } = await setup();
  const d = await today(su);
  const a5130 = await acc(su, '5202001');
  const a3101 = await acc(su, '3101001');
  // 51 قيداً يدوياً، في كل منها سطران مدينان على 5130 ⇒ 102 سطر: الحد بين الصفحتين يقع داخل القيد الخمسين
  await su.query('BEGIN');
  await su.query('SELECT * FROM app.begin_context($1, $2)', [token('u1'), C1]);
  for (let i = 0; i < 51; i += 1) {
    await su.query('SELECT app_private.ledger_manual($1, $2, $3::date, $4::jsonb, NULL, $5)', [v7(), B1, d, JSON.stringify([
      { account: a5130, debit: '1.000', branch: B1 }, { account: a5130, debit: '2.000', branch: B1 }, { account: a3101, credit: '3.000', branch: B1 },
    ]), 'ترقيم L19']);
  }
  await su.query('COMMIT');
  const want = (await su.query('SELECT count(*)::int AS n FROM app.journal_lines WHERE company_id = $1 AND account_id = $2', [C1, a5130])).rows[0].n;
  assert.ok(want >= 102);
  const seen = new Set();
  let after = null;
  let pages = 0;
  do {
    const body = must(await boss.get(`${P()}/ledger/${a5130}${after ? `?after=${after}` : ''}`), 200).body;
    for (const it of body.items) seen.add(`${it.entry_id}:${it.line_no}`);
    after = body.next;
    pages += 1;
  } while (after && pages < 10);
  assert.equal(pages, 2);
  assert.equal(seen.size, want);
  no500(app);
});
