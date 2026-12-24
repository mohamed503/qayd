// اختبارات انحدار الترحيل 0123:
// 1) P0: إقفال فترة بوجود خزينة بعملة أجنبية (USD) بعد إعادة التقييم (close_checklist treasury = ok)
// 2) P1: sales.return_save بلا فاتورة وبلا زبون يعيد 422 للحقل customer بدلاً من 500
import assert from 'node:assert/strict';
import test from 'node:test';
import { ID } from './harness.mjs';
import { must, startApp } from './app.mjs';
import { person } from './ops-kit.mjs';

const C1 = ID.company(1);
const B1 = ID.branch(1);
const W1 = ID.warehouse(1);
const rid = (r) => must(r, 200).body.result.id;
const no500 = (app) => assert.equal(app.logs.filter((l) => l.status === 500).length, 0);
const SPEC = {
  currency: 'LYD',
  timezone: 'Africa/Tripoli',
  activity: { name: 'تجارة عامة', sector: 'general' },
  branch: { name: 'طرابلس الرئيسي' },
  warehouse: { name: 'بيعي طرابلس' },
};

test('0123-P1 حفظ مرتجع مبيعات بلا فاتورة وبلا زبون يعيد 422 للحقل customer بدون خطأ 500', async () => {
  const app = await startApp();
  const boss = await person(app, 'owner', { mfa: true });
  const prod = rid(await boss.run('catalog.create_product', {
    kind: 'goods',
    name: 'صنف اختبار مرتجع',
    unit: 'قطعة',
    activity: ID.activity(1),
    price: 25,
    options: [],
    variants: [{ values: [] }],
  }));
  const { rows: [v] } = await app.su.query('SELECT id FROM app.product_variants WHERE company_id = $1 AND product_id = $2 LIMIT 1', [C1, prod]);
  const r = must(await boss.run('sales.return_save', {
    branch: B1,
    warehouse: W1,
    date: '2026-01-15',
    lines: [{ variant: v.id, qty: 1 }],
    refund: 'store_credit',
  }), 422);
  assert.equal(r.body.field, 'customer');
  no500(app);
});

test('0123-P0 إقفال فترة مع خزينة بعملة أجنبية (USD) ينجح ومطابقة رصيد الخزينة بعملتها تعيد ok', async () => {
  const app = await startApp();
  const owner = await person(app, null, { n: 0, mfa: true });
  const company = rid(await owner.run('org.create_company', { name: 'شركة الأفق FX', ...SPEC }));
  await app.su.query("UPDATE app.approval_policies SET status = 'retired' WHERE company_id = $1 AND status = 'active'", [company]);
  const run = (type, payload) => owner.run(type, payload, { company });
  const { rows: [br] } = await app.su.query('SELECT id FROM app.branches WHERE company_id = $1 LIMIT 1', [company]);
  const { rows: [per] } = await app.su.query(
    `SELECT id, start_date::text AS s, end_date::text AS e
       FROM app.periods
      WHERE company_id = $1 AND status = 'open'
      ORDER BY start_date LIMIT 1`,
    [company],
  );
  assert.ok(per, 'يجب وجود فترة مفتوحة');

  // سياسة وسعر صرف USD (رسمي وموازٍ) قبل 3 أيام
  must(await run('fx.set_policy', { currency: 'USD', rate_type: 'market', max_deviation_pct: 20, max_age_hours: 720 }), 200);
  const at = new Date(Date.now() - 3 * 86400_000).toISOString();
  for (const [t, r] of [['official', '5.0'], ['market', '6.2']]) {
    const id = rid(await run('fx.enter', { currency: 'USD', rate_type: t, rate: r, effective_at: at }));
    must(await run('fx.approve', { rate: id, decision: 'approve', reason: 'اعتماد سعر الصرف' }), 200);
  }

  // إنشاء خزينة دولارية
  const trUsd = rid(await run('treasuries.create', {
    kind: 'safe',
    name: 'خزينة الدولار',
    branch: br.id,
    currency: 'USD',
  }));

  // رصيد افتتاحي للخزينة الدولارية (10,000 USD @ 6.20 = 62,000 LYD)
  const yday = (await app.su.query("SELECT ((now() AT TIME ZONE 'Africa/Tripoli')::date - 1)::text AS d")).rows[0].d;
  must(await run('opening.post', {
    event: 'opening_treasury',
    branch: br.id,
    date: yday,
    amount: 10000,
    treasury_id: trUsd,
    currency: 'USD',
  }), 200);

  // التحقق من وجود رصيد 10,000 USD في treasury_balances مقابل 62,000 LYD في journal_lines
  const { rows: [tb] } = await app.su.query('SELECT balance::numeric AS b FROM app.treasury_balances WHERE company_id = $1 AND treasury_id = $2', [company, trUsd]);
  assert.equal(Number(tb.b), 10000);
  const { rows: [gl] } = await app.su.query(
    "SELECT sum(amount)::numeric AS base_sum, sum(amount_tx)::numeric AS tx_sum FROM app.journal_lines WHERE company_id = $1 AND treasury_id = $2 AND book = 'main'",
    [company, trUsd],
  );
  assert.equal(Number(gl.base_sum), 62000);
  assert.equal(Number(gl.tx_sum), 10000);

  // فحص بند الخزينة في close_checklist: يجب أن يكون ok رغم اختلاف العملة (10,000 USD مقابل 62,000 LYD)
  const { rows: checks } = await app.su.query(
    'SELECT check_item, check_status, check_detail FROM app_private.close_checklist($1::uuid, $2::uuid) ORDER BY check_item',
    [company, per.id],
  );
  const trCheck = checks.find((x) => x.check_item === 'treasury');
  assert.equal(trCheck.check_status, 'ok', `بند الخزينة يجب أن يكون ok: ${JSON.stringify(trCheck)}`);

  // إقفال الفترة الأولى ينجح بوجود الخزينة الدولارية
  must(await run('periods.close', { period: per.id }), 200);
  no500(app);
});
