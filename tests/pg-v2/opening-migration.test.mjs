// dry-run الأرصدة الافتتاحية على 50 مشروعاً وهمياً (R5-08 §6: O1–O8).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { connect, database, ID, ROLE, token, uid } from './harness.mjs';
import { v7 } from './ops-kit.mjs';
import { fakeV1Opening, OPENING_ANOMALY, shuffled, STOPPED } from './fixtures/v1-opening.mjs';

// مسار بديل للطفرات فقط (نسخة مؤقتة)، والافتراضي المستودع نفسه
const DIR = process.env.PGV2_TRANSFER || path.resolve(import.meta.dirname, '../../database/v2/transfer');
const { planOpening, summarize, milli } = await import(pathToFileURL(path.join(DIR, 'opening-plan.mjs')).href);
const { applyOpening, reconcileOpening } = await import(pathToFileURL(path.join(DIR, 'opening-dry-run.mjs')).href);

const FIXED = fakeV1Opening({ cutoff: '2026-11-30' });
const PLANS = FIXED.projects.map((p, i) => planOpening(p, FIXED.counts[i]));
const approve = (plan) => ({ projectId: plan.projectId, digest: plan.digest, approved: true, by: 'المالك', at: '2026-12-01T09:00:00Z' });

/** شركة كما تُدرجها أداة النقل R3-5: بلا دليل ولا سنة، وu1 مالكها. k يميّز الشركات في القاعدة الواحدة. */
async function transferred(su, k) {
  const b = 7000 + k * 100;
  const ids = { company: uid(b), group: uid(b + 1), branch: uid(b + 11), activity: uid(b + 21), warehouse: uid(b + 31), membership: uid(b + 51), grant: uid(b + 61) };
  await su.query('BEGIN');
  await su.query('INSERT INTO app.company_groups (id, name) VALUES ($1, $2)', [ids.group, `مجموعة منقولة ${k}`]);
  await su.query("INSERT INTO app.companies (id, group_id, name, base_currency, timezone, created_by) VALUES ($1, $2, $3, 'LYD', 'Africa/Tripoli', $4)", [ids.company, ids.group, `شركة منقولة ${k}`, ID.user(1)]);
  await su.query("INSERT INTO app.activities (id, company_id, code, name, sector_key) VALUES ($1, $2, 'A1', 'نشاط', 'clothing')", [ids.activity, ids.company]);
  await su.query("INSERT INTO app.branches (id, company_id, code, name, status, is_default) VALUES ($1, $2, 'B1', 'الفرع الرئيسي', 'active', true)", [ids.branch, ids.company]);
  await su.query('INSERT INTO app.branch_activities (company_id, branch_id, activity_id) VALUES ($1, $2, $3)', [ids.company, ids.branch, ids.activity]);
  await su.query("INSERT INTO app.warehouses (id, company_id, home_branch_id, code, name, kind, status) VALUES ($1, $2, $3, 'W1', 'المخزن', 'sales', 'active')", [ids.warehouse, ids.company, ids.branch]);
  await su.query('INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) VALUES ($1, $2, $3)', [ids.company, ids.branch, ids.warehouse]);
  await su.query("INSERT INTO app.company_memberships (id, company_id, user_id, status) VALUES ($1, $2, $3, 'active')", [ids.membership, ids.company, ID.user(1)]);
  await su.query('INSERT INTO app.role_grants (id, company_id, membership_id, role_id, granted_by) VALUES ($1, $2, $3, $4, $5)', [ids.grant, ids.company, ids.membership, ROLE.owner, ID.user(1)]);
  await su.query('COMMIT');
  return ids;
}

/** قاعدة وشركات منقولة، وتاريخ قطع = آخر يوم في الشهر الماضي بتوقيت الشركة، والورقة لكل مشروع مطلوب. */
async function world(indexes) {
  const { name, su } = await database();
  const app = await connect(name, 'qayd_app');
  const cutoff = (await su.query("SELECT (date_trunc('month', now() AT TIME ZONE 'Africa/Tripoli') - interval '1 day')::date::text AS d")).rows[0].d;
  const data = fakeV1Opening({ cutoff });
  // R6-3: تصفية opening_equity عبر journal.post صارت تطلب الرمز؛ مشغّل الأداة يدخل برمز الهاتف
  await su.query('UPDATE app.sessions SET mfa_at = now(), reauth_at = now() WHERE user_id = $1', [ID.user(1)]);
  const out = [];
  for (const [k, i] of indexes.entries()) {
    const ids = await transferred(su, k + 1);
    const plan = planOpening(data.projects[i], data.counts[i]);
    const ctx = { token: token('u1'), companyId: ids.company, branchId: ids.branch, activityId: ids.activity, warehouses: { [data.projects[i].warehouses[0].id]: ids.warehouse } };
    out.push({ i, ids, plan, ctx });
  }
  return { su, app, cutoff, out };
}

const snapshot = async (su, c) => {
  const o = {};
  for (const t of ['journal_entries', 'journal_lines', 'open_items', 'party_balances', 'treasury_balances', 'parties', 'treasuries', 'stock_documents', 'products',
    'employee_advances', 'fx_rates', 'approval_requests', 'operations', 'accounts', 'fiscal_years']) {
    o[t] = (await su.query(`SELECT count(*)::int AS n FROM app.${t} WHERE company_id = $1`, [c])).rows[0].n;
  }
  return o;
};
const balanceOfRole = async (su, c, role) => (await su.query(`SELECT coalesce(sum(l.amount), 0)::numeric(18,3)::text AS v FROM app.journal_lines l
  JOIN app.account_determination d ON d.company_id = l.company_id AND d.account_id = l.account_id AND d.role = $2
    AND num_nonnulls(d.branch_id, d.activity_id, d.category_id, d.warehouse_kind) = 0 WHERE l.company_id = $1`, [c, role])).rows[0].v;

test('O1 الورقة تعلن كل شذوذ مقصود، والمعتمد هو المعدود، والمشروع الناقص موقوف بسببه لا مخمَّن', () => {
  const stopped = Object.fromEntries(PLANS.map((p, i) => [i, p]).filter(([, p]) => p.status === 'stopped').map(([i, p]) => [i, p.reasons.map((r) => r.code).join(',')]));
  assert.deepEqual(stopped, Object.fromEntries(Object.entries(STOPPED).map(([i, c]) => [i, c])));
  for (const i of Object.keys(STOPPED)) assert.equal(PLANS[i].items, undefined, `${i}: موقوف بلا بنود`);
  assert.equal(PLANS.filter((p) => p.status === 'ready').length, 50 - Object.keys(STOPPED).length);
  const codes = (i) => new Set(PLANS[i].anomalies.map((a) => a.code));
  for (const i of OPENING_ANOMALY.F46) assert.ok(codes(i).has('F46_TREASURY_MISMATCH'), `F46 ${i}`);
  for (const i of OPENING_ANOMALY.partial) assert.ok(codes(i).has('PARTIALLY_PAID'), `partial ${i}`);
  for (const i of OPENING_ANOMALY.foreign) assert.ok(codes(i).has('FOREIGN_CURRENCY'), `foreign ${i}`);
  for (const i of OPENING_ANOMALY.customerCredit) assert.ok(codes(i).has('CUSTOMER_CREDIT'), `credit ${i}`);
  // لا شذوذ F46 في مشروع سليم الدفترين
  assert.ok(!codes(1).has('F46_TREASURY_MISMATCH'));
  // المعتمد = المعدود (لا الدفتر ولا الخزينة القديمة)، والأرقام الثلاثة جنباً إلى جنب
  for (const [i, plan] of PLANS.entries()) {
    if (plan.status !== 'ready') continue;
    const p = FIXED.projects[i];
    const c = FIXED.counts[i];
    for (const t of p.treasuries) {
      const it = plan.items.find((x) => x.ref === t.id);
      const counted = t.type === 'bank' ? c.bank[t.id] : c.cash[t.id];
      assert.equal(it.approved, counted, `${i} ${t.type}`);
      assert.ok(it.ledger !== null && it.subledger === t.balance_lyd && it.counted === counted);
    }
    const inv = plan.items.find((x) => x.kind === 'inventory');
    assert.equal(milli(inv.approved), c.stock[p.warehouses[0].id].reduce((s, l) => s + milli(l.qty) * milli(l.cost) / 1000n, 0n));
  }
  const f46 = PLANS[3].items.find((x) => x.kind === 'treasury');
  assert.notEqual(f46.ledger, f46.subledger);
  // الرصيد الدائن للزبون بند التزام غير نقدي، والعهدة العكسية التزام بإشارتها
  const credit = PLANS[0].items.find((x) => x.kind === 'customer_credit');
  assert.deepEqual([credit.side, credit.advance, credit.event], ['liability', true, 'opening_customer_credit']);
  const couriers = PLANS[0].items.filter((x) => x.kind === 'courier_custody').map((x) => [x.direction, x.side]).sort();
  assert.deepEqual(couriers, [['credit', 'liability'], ['debit', 'asset']]);
  assert.deepEqual(PLANS[39].items.filter((x) => x.kind === 'courier_custody').map((x) => x.direction), ['credit']);
  // البند المفتوح يحمل تاريخ استحقاق فاتورته
  for (const it of PLANS[0].items.filter((x) => x.kind === 'receivable' || x.kind === 'payable')) {
    const src = [...FIXED.projects[0].invoices, ...FIXED.projects[0].purchase_invoices].find((x) => x.id === it.ref);
    assert.equal(it.dueDate, src.due_date);
  }
  const md = summarize(PLANS[0]);
  assert.match(md, /الدفتر القديم \| المساعد القديم \| المعدود \| المعتمد/);
  assert.match(summarize(PLANS[25]), /INVOICE_WITHOUT_CUSTOMER/);
});

test('O2 opening_equity = الأصول − الالتزامات المعتمدة، مشروح بنداً بنداً ومجموع الشرح = الفرق بالضبط', () => {
  for (const plan of PLANS.filter((p) => p.status === 'ready')) {
    const assets = plan.items.filter((x) => x.side === 'asset').reduce((s, x) => s + milli(x.approved), 0n);
    const liabilities = plan.items.filter((x) => x.side === 'liability').reduce((s, x) => s + milli(x.approved), 0n);
    assert.equal(milli(plan.equity.amount), assets - liabilities);
    assert.equal(plan.equity.lines.length, plan.items.length);
    assert.deepEqual(plan.equity.lines.map((l) => l.no), plan.items.map((x) => x.no));
    assert.equal(plan.equity.lines.reduce((s, l) => s + milli(l.effect), 0n), milli(plan.equity.amount));
    assert.equal(plan.equity.sum, plan.equity.amount);
    for (const l of plan.equity.lines) {
      const it = plan.items[l.no - 1];
      assert.equal(milli(l.effect), it.side === 'asset' ? milli(it.approved) : -milli(it.approved));
    }
  }
});

test('O5 حتمية: نفس المدخلات بترتيب صفوف مختلف ⇒ نفس الورقة ونفس البصمة', () => {
  for (const [i, plan] of PLANS.entries()) {
    for (const seed of [7, 11]) {
      const s = shuffled(FIXED.projects[i], FIXED.counts[i], seed);
      const again = planOpening(s.project, s.count);
      assert.equal(again.status, plan.status);
      if (plan.status === 'ready') {
        assert.equal(again.digest, plan.digest, `${i}`);
        assert.deepEqual(again.items, plan.items);
      } else {
        assert.deepEqual(again.reasons, plan.reasons);
      }
    }
  }
  // تغيير رقم واحد يغيّر البصمة
  const c = structuredClone(FIXED.counts[1]);
  const t = Object.keys(c.cash)[0];
  c.cash[t] = (Number(c.cash[t]) + 1).toFixed(3);
  assert.notEqual(planOpening(FIXED.projects[1], c).digest, PLANS[1].digest);
});

test('O3 + O4 + O6 التطبيق: قائمة الإقفال كلها ok، والفاحص صفر فروق، و3120 صفر؛ وإعادة التشغيل لا تكرر؛ والفاحص يكشف الكسر', async () => {
  const { su, app, out } = await world([0, 19, 39]);
  try {
    for (const w of out) {
      const r = await applyOpening(app, su, w.ctx, w.plan, approve(w.plan));
      assert.equal(r.status, 'applied');
      assert.equal(r.skipped, 0);
      assert.deepEqual(r.checklist.filter((k) => k.status !== 'ok'), [], `${w.i}`);
      assert.equal(r.checklist.length, 16); // R6-9: + بندا التوريد · R6-8: + ثلاثة بنود
      const rec = await reconcileOpening(su, w.ids.company, w.plan, r.maps, w.ctx);
      assert.deepEqual(rec, { ok: true, diffs: [] }, `${w.i}`);
      assert.equal(await balanceOfRole(su, w.ids.company, 'opening_equity'), '0.000');
      assert.equal(milli(await balanceOfRole(su, w.ids.company, 'retained_earnings')), -milli(w.plan.equity.amount));
      // الدليل طُبق على الشركة المنقولة، وكل قيد بتاريخ القطع
      assert.ok((await su.query('SELECT count(*)::int AS n FROM app.accounts WHERE company_id = $1', [w.ids.company])).rows[0].n >= 51);
      const dates = (await su.query("SELECT DISTINCT entry_date::text AS d FROM app.journal_entries WHERE company_id = $1 AND coalesce(source_type, '') <> 'fx_revaluation'", [w.ids.company])).rows.map((x) => x.d);
      assert.deepEqual(dates, [w.plan.cutoff]);
      w.first = r;
    }
    // O4: تشغيل ثانٍ لا يضيف قيداً ولا بنداً ولا عملية، ويعلن أن كل خطوة طُبقت من قبل
    const w = out[0];
    const before = await snapshot(su, w.ids.company);
    const again = await applyOpening(app, su, w.ctx, w.plan, approve(w.plan));
    assert.equal(again.applied, 0);
    assert.equal(again.skipped, w.first.log.length);
    assert.ok(again.log.every((x) => x.replayed));
    assert.deepEqual(again.maps, w.first.maps);
    assert.deepEqual(await snapshot(su, w.ids.company), before);
    assert.deepEqual(await reconcileOpening(su, w.ids.company, w.plan, again.maps, w.ctx), { ok: true, diffs: [] });
    // الرصيد الدائن للزبون بند دائن غير نقدي، والعهدة العكسية دائنة على المندوب، وسلفة الموظف في جدولها بلا خزينة
    const credit = w.plan.items.find((x) => x.kind === 'customer_credit');
    const oi = (await su.query('SELECT side, monetary, due_date FROM app.open_items WHERE company_id = $1 AND party_id = $2', [w.ids.company, w.first.maps.parties[credit.party.ref]])).rows;
    assert.deepEqual(oi, [{ side: 'credit', monetary: false, due_date: null }]);
    const rev = w.plan.items.find((x) => x.kind === 'courier_custody' && x.direction === 'credit');
    assert.equal(milli((await su.query('SELECT sum(balance)::text AS b FROM app.party_balances WHERE company_id = $1 AND party_id = $2', [w.ids.company, w.first.maps.parties[rev.party.ref]])).rows[0].b), -milli(rev.approved));
    const adv = (await su.query('SELECT treasury_id, amount::text AS a FROM app.employee_advances WHERE company_id = $1', [w.ids.company])).rows;
    assert.deepEqual(adv, [{ treasury_id: null, a: w.plan.items.find((x) => x.kind === 'employee_advance').approved }]);

    // O6: كسر متعمد ⇒ الفاحص يكشفه بنوعه
    const brk = async (sql, params) => {
      await su.query('BEGIN');
      await su.query('SET LOCAL session_replication_role = replica');
      await su.query(sql, params);
      await su.query('COMMIT');
    };
    const tr = w.first.maps.treasuries[w.plan.items.find((x) => x.kind === 'treasury').treasury.ref];
    await brk('UPDATE app.treasury_balances SET balance = balance + 1 WHERE company_id = $1 AND treasury_id = $2', [w.ids.company, tr]);
    let bad = await reconcileOpening(su, w.ids.company, w.plan, w.first.maps, w.ctx);
    assert.equal(bad.ok, false);
    assert.deepEqual(bad.diffs.map((d) => d.kind), ['treasury']);
    await brk('UPDATE app.treasury_balances SET balance = balance - 1 WHERE company_id = $1 AND treasury_id = $2', [w.ids.company, tr]);
    const rc = w.plan.items.find((x) => x.kind === 'receivable' && !x.currency?.match(/USD/));
    const pid = w.first.maps.parties[rc.party.ref];
    await brk("DELETE FROM app.open_items WHERE company_id = $1 AND party_id = $2 AND side = 'debit' AND due_date = $3", [w.ids.company, pid, rc.dueDate]);
    bad = await reconcileOpening(su, w.ids.company, w.plan, w.first.maps, w.ctx);
    assert.equal(bad.ok, false);
    assert.ok(bad.diffs.some((d) => d.kind === 'party' && d.ref === rc.party.ref && d.source === 'open'), JSON.stringify(bad.diffs));
    assert.ok(bad.diffs.some((d) => d.kind === 'open_item' && d.ref === rc.ref));
    const s2 = w.plan.items.find((x) => x.kind === 'payable');
    await brk('UPDATE app.party_balances SET balance = balance - 5 WHERE company_id = $1 AND party_id = $2', [w.ids.company, w.first.maps.parties[s2.party.ref]]);
    bad = await reconcileOpening(su, w.ids.company, w.plan, w.first.maps, w.ctx);
    assert.ok(bad.diffs.some((d) => d.kind === 'party' && d.ref === s2.party.ref && d.source === 'bal'), JSON.stringify(bad.diffs));
  } finally {
    await app.end();
  }
});

test('O7 ورقة غير معتمدة (أو اعتماد ورقة أخرى) لا تُطبق ولا تترك أثراً؛ وأمر الافتتاح لا يقبل حدثاً غير افتتاحي', async () => {
  const { su, app, out } = await world([1]);
  try {
    const [w] = out;
    const before = await snapshot(su, w.ids.company);
    for (const a of [null, { ...approve(w.plan), approved: false }, { ...approve(w.plan), digest: PLANS[2].digest }, { ...approve(w.plan), projectId: PLANS[2].projectId }]) {
      const r = await applyOpening(app, su, w.ctx, w.plan, a);
      assert.equal(r.status, 'not_approved');
      assert.equal(r.applied, 0);
    }
    const stoppedPlan = planOpening(fakeV1Opening({ cutoff: w.plan.cutoff }).projects[25], fakeV1Opening({ cutoff: w.plan.cutoff }).counts[25]);
    assert.equal((await applyOpening(app, su, w.ctx, stoppedPlan, approve(stoppedPlan))).status, 'stopped');
    assert.deepEqual(await snapshot(su, w.ids.company), before);
    // بعد الاعتماد تُطبق
    assert.equal((await applyOpening(app, su, w.ctx, w.plan, approve(w.plan))).status, 'applied');
    // opening.post: حدث غير افتتاحي ⇒ QDVAL بحقل event بلا أثر
    const n = (await su.query('SELECT count(*)::int AS n FROM app.journal_entries WHERE company_id = $1', [w.ids.company])).rows[0].n;
    const post = (payload) => app.query('SELECT * FROM app.run_command($1, $2, $3, $4, 1, $5, NULL, NULL, NULL)', [w.ctx.token, w.ids.company, v7(), 'opening.post', JSON.stringify(payload)]);
    const err = await post({ event: 'expense', branch: w.ctx.branchId, date: w.plan.cutoff, amount: 5 }).catch((e) => e);
    assert.equal(err.code, 'QDVAL');
    assert.match(err.detail ?? err.message, /event/);
    const err2 = await post({ event: 'opening_customer_deposit', branch: w.ctx.branchId, date: w.plan.cutoff, amount: 5, employee: w.ctx.branchId }).catch((e) => e);
    assert.equal(err2.code, 'QDVAL');
    assert.equal((await su.query('SELECT count(*)::int AS n FROM app.journal_entries WHERE company_id = $1', [w.ids.company])).rows[0].n, n);
  } finally {
    await app.end();
  }
});

test('O8 البند الأجنبي بسعر يوم القطع المعتمد (لا بآخر سعر)، وبلا سعر ⇒ المشروع موقوف ومعلن', async () => {
  // بلا سعر
  assert.equal(PLANS[47].status, 'stopped');
  assert.deepEqual(PLANS[47].reasons.map((r) => [r.code, r.currency]), [['FX_RATE_MISSING', 'USD']]);
  const { su, app, out } = await world([7]);
  try {
    const [w] = out;
    const usd = w.plan.items.find((x) => x.currency === 'USD');
    assert.equal(usd.rate, '4.8500000000');
    assert.equal(usd.approved, (Math.round(Number(usd.amountTx) * 4.85 * 1000) / 1000).toFixed(3));
    // سعر أحدث معتمد اليوم (5.2) قبل التطبيق: الافتتاح يبقى بسعر يوم القطع
    const { ensureBooks } = await import(pathToFileURL(path.join(DIR, 'opening-dry-run.mjs')).href);
    await ensureBooks(su, w.ids.company, w.plan.cutoff);
    const cmd = async (type, p) => (await app.query('SELECT * FROM app.run_command($1, $2, $3, $4, 1, $5, NULL, NULL, NULL)', [w.ctx.token, w.ids.company, v7(), type, JSON.stringify(p)])).rows[0].result;
    await cmd('fx.set_policy', { currency: 'USD', rate_type: 'official', max_deviation_pct: 100 });
    const today = await cmd('fx.enter', { currency: 'USD', rate_type: 'official', rate: '5.2', effective_at: new Date(Date.now() - 1000).toISOString() });
    await cmd('fx.approve', { rate: today.id, decision: 'approve', reason: 'سعر اليوم' });
    const r = await applyOpening(app, su, w.ctx, w.plan, approve(w.plan));
    assert.equal(r.status, 'applied');
    assert.deepEqual(r.checklist.filter((k) => k.status !== 'ok'), []);
    const oi = (await su.query("SELECT currency, open_tx::text AS tx, open::text AS base, rate::text AS rate FROM app.open_items WHERE company_id = $1 AND currency = 'USD'", [w.ids.company])).rows;
    assert.deepEqual(oi, [{ currency: 'USD', tx: usd.amountTx, base: usd.approved, rate: '4.8500000000' }]);
    assert.deepEqual(await reconcileOpening(su, w.ids.company, w.plan, r.maps, w.ctx), { ok: true, diffs: [] });
  } finally {
    await app.end();
  }
});

test('O0 الأداة لا تكتب في جداول app مباشرة إلا خطوة الدليل والسنة (كل كتابة مالية عبر app.run_command)', () => {
  const src = fs.readFileSync(path.join(DIR, 'opening-dry-run.mjs'), 'utf8');
  assert.equal(/INSERT\s+INTO|UPDATE\s+app\.|DELETE\s+FROM/i.test(src), false);
  assert.deepEqual([...src.matchAll(/app_private\.([a-z_]+)\(/g)].map((m) => m[1]).sort(), ['apply_accounting_template', 'close_checklist', 'open_fiscal_year']);
});
