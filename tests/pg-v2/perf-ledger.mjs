// قياس الأستاذ العام (R5-02 §9):
// حجم L: 100,000 قيد سابق × 5 سطور (500,000 سطر)، ثم:
// 1) ledger_post لـ GE1 على 500 ترحيل: p95 ≤ 15ms
// 2) كلفة المحرك فوق قيد يدوي بـ 5 سطور مماثلة: p95(GE1) − p95(manual) ≤ 5ms
// 3) app.list_account_ledger (الصفحة الأولى لحساب 1101): p95 ≤ 50ms
// 4) R5-07 §6: ميزان شهر ≤ 300ms، ميزان سنة ≤ 800ms، إقفال شهر ≤ 60 ثانية
import assert from 'node:assert/strict';
import test from 'node:test';
import { connect, database, ID, token } from './harness.mjs';
import { v7 } from './ops-kit.mjs';

const pct = (a, q) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.ceil(a.length * q) - 1)];
const ms = (t) => Number(process.hrtime.bigint() - t) / 1e6;
const C1 = ID.company(1);
const B1 = ID.branch(1, 1);
const W1 = ID.warehouse(1, 1);

test('perf: ledger (حجم L: 100,000 قيد × 5 سطور)', { timeout: 900000 }, async () => {
  const { name, su } = await database();
  const tok = token('u1');
  const d = (await su.query("SELECT (now() AT TIME ZONE 'Africa/Tripoli')::date::text AS d")).rows[0].d;
  const yr = Number(d.slice(0, 4));
  const per = (await su.query('SELECT id FROM app.periods WHERE company_id = $1 AND start_date <= $2::date AND end_date >= $2::date', [C1, d])).rows[0].id;
  const accs = Object.fromEntries(
    (await su.query("SELECT code, id FROM app.accounts WHERE company_id = $1 AND code IN ('1101001','4101001','4101003','5101001','1103001')", [C1])).rows
      .map((r) => [r.code, r.id]),
  );
  const manualAccs = (await su.query("SELECT id FROM app.accounts WHERE company_id = $1 AND is_posting AND status = 'active' AND control_kind IS NULL ORDER BY code LIMIT 5", [C1])).rows.map((r) => r.id);

  // R5-4: سطر 1101 يحمل خزينته. خزنة نقدية برصيد متزامن (يُقاس قفل رصيدها وفحص النقد في كل ترحيل)
  const T1 = '00000000-0000-4000-8000-00000000a101';
  await su.query(`INSERT INTO app.treasuries (company_id, id, kind, name, branch_id, account_id, currency) VALUES ('${C1}', '${T1}', 'safe', 'خزنة القياس', '${B1}', '${accs['1101001']}', 'LYD');
    INSERT INTO app.treasury_balances (company_id, treasury_id, balance) VALUES ('${C1}', '${T1}', 95000000);`);

  // 1) زرع 100,000 قيد × 5 سطور (500,000 سطر) بحجم L
  const tSeed = process.hrtime.bigint();
  await su.query(`BEGIN;
    SET LOCAL session_replication_role = replica;
    INSERT INTO app.journal_entries (
      company_id, id, book, kind, branch_id, year, no, entry_date, period_id, actor_id,
      operation_id, entry_seq, event_key, source_type, source_id, rule_source, template_key, template_version
    )
    SELECT
      '${C1}', md5('je' || i)::uuid, 'main', 'event', '${B1}', ${yr}, i,
      ('${yr}-01-01'::date + (i % 360)), '${per}', '${ID.user(1)}',
      md5('op' || i)::uuid, 1, 'sale', 'sale', md5('sr' || i)::uuid, 'template', 'general', 1
    FROM generate_series(1, 100000) i;

    INSERT INTO app.journal_lines (
      company_id, entry_id, line_no, book, entry_date, account_id, amount, currency, amount_tx, rate,
      branch_id, warehouse_id, treasury_id, rule_set_version, rule_line
    )
    SELECT
      '${C1}', md5('je' || i)::uuid, v.ln, 'main', ('${yr}-01-01'::date + (i % 360)),
      v.acc::uuid, v.amt, 'LYD', v.amt, 1, '${B1}', v.wh::uuid, CASE v.ln WHEN 1 THEN '${T1}'::uuid END, 1, v.rl
    FROM generate_series(1, 100000) i
    CROSS JOIN (VALUES
      (1, '${accs['1101001']}',  950.000, NULL,    1),
      (2, '${accs['4101001']}', -1000.000, NULL,   2),
      (3, '${accs['4101003']}',   50.000, NULL,    3),
      (4, '${accs['5101001']}',  600.000, NULL,    9),
      (5, '${accs['1103001']}', -600.000, '${W1}', 10)
    ) AS v(ln, acc, amt, wh, rl);

    INSERT INTO app.document_counters (company_id, branch_id, doc_type, year, last_no)
    VALUES ('${C1}', '${B1}', 'journal', ${yr}, 100000)
    ON CONFLICT (company_id, branch_id, doc_type, year) DO UPDATE SET last_no = 100000;
    COMMIT;`);
  await su.query('VACUUM ANALYZE app.journal_entries, app.journal_lines, app.document_counters, app.periods, app.account_determination, app.posting_rule_sets');
  const seedMs = Math.round(ms(tSeed));
  const size = (await su.query(`SELECT
    (SELECT count(*)::int FROM app.journal_entries WHERE company_id = $1) AS entries,
    (SELECT count(*)::int FROM app.journal_lines WHERE company_id = $1) AS lines,
    pg_total_relation_size('app.journal_lines') AS bytes`, [C1])).rows[0];

  // 2) قياس ledger_post لـ GE1 (50 إحماء + 500 مقيسة مع COMMIT الكامل)
  const c = await connect(name);
  const ge1Amounts = JSON.stringify({ revenue: 1000, discount: 50, tax: 0, total: 950, cost: 600 });
  const ge1Attrs = JSON.stringify({ settlement: 'cash' });
  const ge1Ctx = JSON.stringify({ warehouses: { inventory: W1 }, treasuries: { treasury: T1 } });
  const ge1Times = [];
  for (let i = 0; i < 550; i += 1) {
    await c.query('BEGIN');
    await c.query('SELECT * FROM app.begin_context($1, $2)', [tok, C1]);
    const t = process.hrtime.bigint();
    await c.query(
      "SELECT app_private.ledger_post($1, 'sale', 'sale', $2, $3::date, $4, $5::jsonb, $6::jsonb, $7::jsonb, 'main')",
      [v7(), v7(), d, B1, ge1Amounts, ge1Attrs, ge1Ctx],
    );
    await c.query('COMMIT');
    if (i >= 50) ge1Times.push(ms(t));
  }

  // 3) قياس القيد اليدوي بـ 5 سطور مماثلة (50 إحماء + 500 مقيسة مع COMMIT الكامل)
  const manualLines = JSON.stringify([
    { account: manualAccs[0], debit: '300.000', branch: B1 },
    { account: manualAccs[1], debit: '250.000', branch: B1 },
    { account: manualAccs[2], debit: '200.000', branch: B1 },
    { account: manualAccs[3], debit: '250.000', branch: B1 },
    { account: manualAccs[4], credit: '1000.000', branch: B1 },
  ]);
  const manualTimes = [];
  for (let i = 0; i < 550; i += 1) {
    await c.query('BEGIN');
    await c.query('SELECT * FROM app.begin_context($1, $2)', [tok, C1]);
    const t = process.hrtime.bigint();
    await c.query(
      "SELECT app_private.ledger_manual($1, $2, $3::date, $4::jsonb, 'قياس يدوي', 'قياس سرعة')",
      [v7(), B1, d, manualLines],
    );
    await c.query('COMMIT');
    if (i >= 50) manualTimes.push(ms(t));
  }

  // 4) قياس الصفحة الأولى من /ledger/{account} لحساب 1101 كـ qayd_app (20 إحماء + 200 مقيسة)
  const appConn = await connect(name, 'qayd_app');
  const readTimes = [];
  for (let i = 0; i < 220; i += 1) {
    await appConn.query('BEGIN READ ONLY');
    await appConn.query('SELECT * FROM app.begin_context($1, $2)', [tok, C1]);
    const t = process.hrtime.bigint();
    const r = await appConn.query('SELECT * FROM app.list_account_ledger($1, NULL, NULL, NULL)', [accs['1101001']]);
    await appConn.query('COMMIT');
    assert.equal(r.rows.length, 101);
    if (i >= 20) readTimes.push(ms(t));
  }

  // 5) R5-07 §6: الميزان والإقفال بحجم L (إن وُجدت دوالها؛ الأساس بلا 0050/0051 يتخطاها)
  let closing = null;
  if ((await su.query("SELECT to_regprocedure('app.report_trial_balance(date,date,uuid,uuid)') IS NOT NULL AS ok")).rows[0].ok) {
    const per1 = (await su.query('SELECT id, start_date::text AS s, end_date::text AS e FROM app.periods WHERE company_id = $1 AND start_date <= $2::date AND end_date >= $2::date', [C1, `${yr}-01-15`])).rows[0];
    const curP = (await su.query('SELECT start_date::text AS s FROM app.periods WHERE id = $1', [per])).rows[0].s;
    const tb = async (from, to, n = 20) => {
      const t = [];
      for (let i = 0; i < n + 3; i += 1) {
        await appConn.query('BEGIN READ ONLY');
        await appConn.query('SELECT * FROM app.begin_context($1, $2)', [tok, C1]);
        const t0 = process.hrtime.bigint();
        await appConn.query('SELECT * FROM app.report_trial_balance($1, $2, NULL, NULL)', [from, to]);
        await appConn.query('COMMIT');
        if (i >= 3) t.push(ms(t0));
      }
      return { p50: Number(pct(t, 0.5).toFixed(1)), p95: Number(pct(t, 0.95).toFixed(1)) };
    };
    // كل السطور ذيل (قبل أي تجميع): أسوأ حالة
    const tailYear = await tb(`${yr}-01-01`, d, 5);
    // التجميع اليومي الأول على 500,000 سطر (مهمة العامل)
    const w = await connect(name, 'qayd_worker');
    const tBuild = process.hrtime.bigint();
    await w.query('SELECT app.worker_ledger_daily_totals()');
    const buildMs = Math.round(ms(tBuild));
    await su.query('ANALYZE app.account_daily_totals, app.ledger_watermarks');
    const month = await tb(curP, d);
    const year = await tb(`${yr}-01-01`, d);
    // إقفال شهر بحجم L: القائمة + اللقطة + الختم (بالمسار نفسه في معاملة تُلغى؛ قائمة الحجم المزروع غير متسقة مع المخزون عمداً)
    const tClose = process.hrtime.bigint();
    await su.query('BEGIN');
    await su.query('SELECT * FROM app.begin_context($1, $2)', [tok, C1]);
    await su.query('SELECT count(*) FROM app_private.close_checklist($1, $2)', [C1, per]);
    const checklistMs = Math.round(ms(tClose));
    await su.query(`INSERT INTO app.period_balances (company_id, period_id, account_id, branch_id, debit, credit, seal)
      SELECT $1::uuid, $2::uuid, l.account_id, l.branch_id, sum(greatest(l.amount, 0)), sum(greatest(-l.amount, 0)), md5('x')
      FROM app.journal_lines l WHERE l.company_id = $1::uuid AND l.book = 'main' AND l.entry_date >= $3::date AND l.entry_date <= $4::date GROUP BY l.account_id, l.branch_id`, [C1, per1.id, per1.s, per1.e]);
    await su.query('SELECT app_private.ledger_seal($1, $2)', [C1, per1.id]);
    const closeMs = Math.round(ms(tClose));
    await su.query('ROLLBACK');
    await w.end();
    closing = { tailYear, buildMs, month, year, checklistMs, closeMs };
  }

  const ge1P95 = pct(ge1Times, 0.95);
  const manualP95 = pct(manualTimes, 0.95);
  const overheadP95 = Number((ge1P95 - manualP95).toFixed(2));
  // زيادة المحرك على الوسيط (قرار المالك بعد R5-4): الفرق بين مئينين p95 متذبذب، وفشل قبل R5-4 في 2 من 5 جولات.
  // الوسيط يقيس كلفة المحرك الثابتة. وp95 يبقى مُبلَّغاً للاطلاع.
  const overheadP50 = Number((pct(ge1Times, 0.5) - pct(manualTimes, 0.5)).toFixed(2));
  const readP95 = pct(readTimes, 0.95);

  const report = {
    size: { entries: size.entries, lines: size.lines, bytesMB: Number((Number(size.bytes) / 1048576).toFixed(1)), seedMs },
    ge1: { n: ge1Times.length, p50: Number(pct(ge1Times, 0.5).toFixed(2)), p95: Number(ge1P95.toFixed(2)), p99: Number(pct(ge1Times, 0.99).toFixed(2)) },
    manual5: { n: manualTimes.length, p50: Number(pct(manualTimes, 0.5).toFixed(2)), p95: Number(manualP95.toFixed(2)), p99: Number(pct(manualTimes, 0.99).toFixed(2)) },
    engineOverheadMs: overheadP50,
    engineOverheadP95Ms: overheadP95,
    closing,
    ledgerPage1: { n: readTimes.length, p50: Number(pct(readTimes, 0.5).toFixed(2)), p95: Number(readP95.toFixed(2)), p99: Number(pct(readTimes, 0.99).toFixed(2)) },
  };
  console.log('PERF_LEDGER', JSON.stringify(report));

  assert.ok(ge1P95 <= 15, `ledger_post GE1 p95 ${ge1P95.toFixed(2)}ms > 15ms`);
  assert.ok(overheadP50 <= 5, `engine overhead (p50) ${overheadP50.toFixed(2)}ms > 5ms`);
  assert.ok(readP95 <= 50, `ledger page 1 p95 ${readP95.toFixed(2)}ms > 50ms`);
  if (closing) {
    assert.ok(closing.month.p95 <= 300, `trial balance month p95 ${closing.month.p95}ms > 300ms`);
    assert.ok(closing.year.p95 <= 800, `trial balance year p95 ${closing.year.p95}ms > 800ms`);
    assert.ok(closing.closeMs <= 60000, `month close ${closing.closeMs}ms > 60s`);
  }
});
