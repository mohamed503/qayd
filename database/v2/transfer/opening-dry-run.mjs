// تطبيق ورقة الافتتاح المعتمدة على قاعدة v2 تجريبية ومطابقتها (R5-08 §4–§5). على نسخة وهمية فقط.
// الدليل والسنة خطوة النقل نفسها (الشركة المنقولة بأداة R3-5 تُدرج بلا دليل: R5-01 §6 البند 6)، وكل كتابة مالية بعدها عبر app.run_command
// بمفتاح عملية حتمي من الشركة وتاريخ القطع ورقم البند، فإعادة التشغيل تُعاد من سجل العمليات ولا تكرر، والأداة تعلن ما تخطته.
import crypto from 'node:crypto';
import { m3, milli } from './opening-plan.mjs';

/** UUIDv7 حتمي: زمنه منتصف ليل يوم القطع (UTC)، وبقيته من الشركة وتاريخ القطع ومفتاح البند. */
export function openingOpId(companyId, cutoff, key) {
  const h = crypto.createHash('sha256').update(`r58-op:${companyId}:${cutoff}:${key}`).digest();
  const b = Buffer.alloc(16);
  b.writeUIntBE(Date.parse(`${cutoff}T00:00:00Z`), 0, 6);
  h.copy(b, 6, 0, 10);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const x = b.toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/** الاعتماد: علامة المالك على الورقة نفسها (بصمتها)، لا على المشروع. */
export const isApproved = (plan, approval) => Boolean(approval && approval.approved === true && approval.projectId === plan.projectId && approval.digest === plan.digest);

const one = async (su, sql, params) => (await su.query(sql, params)).rows[0];

/** الدليل والسنة: يفتح السنة التي تحوي تاريخ القطع إن لم تكن للشركة سنة، ثم يطبق القالب الافتراضي (apply_accounting_template(company, NULL, NULL)). */
export async function ensureBooks(su, companyId, cutoff) {
  await su.query('BEGIN');
  try {
    if (!(await one(su, 'SELECT 1 AS x FROM app.accounting_profiles WHERE company_id = $1', [companyId]))) {
      if (!(await one(su, 'SELECT 1 AS x FROM app.fiscal_years WHERE company_id = $1', [companyId]))) {
        await su.query("SELECT app_private.open_fiscal_year($1, date_trunc('year', $2::date)::date)", [companyId, cutoff]);
      }
      await su.query('SELECT app_private.apply_accounting_template($1, NULL, NULL)', [companyId]);
    }
    await su.query('COMMIT');
  } catch (err) {
    await su.query('ROLLBACK');
    throw err;
  }
  const per = await one(su, 'SELECT id, status FROM app.periods WHERE company_id = $1 AND start_date <= $2::date AND end_date >= $2::date', [companyId, cutoff]);
  if (!per) throw new Error(`NO_PERIOD:${cutoff}`);
  return per.id;
}

async function roleAccount(su, companyId, role) {
  const r = await one(su, `SELECT account_id FROM app.account_determination WHERE company_id = $1 AND role = $2
    AND num_nonnulls(branch_id, activity_id, category_id, warehouse_kind) = 0 ORDER BY valid_from DESC LIMIT 1`, [companyId, role]);
  if (!r) throw new Error(`NO_ACCOUNT_FOR_ROLE:${role}`);
  return r.account_id;
}

/**
 * ctx: { token, companyId, branchId, activityId, warehouses: { <v1 warehouse id>: <v2 id> } }
 * الناتج: { status: 'stopped' | 'not_approved' | 'applied', applied, skipped, log, maps, period, checklist }
 */
export async function applyOpening(app, su, ctx, plan, approval) {
  if (plan.status !== 'ready') return { status: 'stopped', reasons: plan.reasons, applied: 0, skipped: 0, log: [] };
  if (!isApproved(plan, approval)) return { status: 'not_approved', applied: 0, skipped: 0, log: [] };
  const { companyId, branchId, activityId } = ctx;
  const cutoff = plan.cutoff;
  const log = [];
  let applied = 0;
  let skipped = 0;
  const cmd = async (key, type, payload, occurred = null) => {
    const { rows } = await app.query('SELECT * FROM app.run_command($1, $2, $3, $4, 1, $5, NULL, $6, NULL)',
      [ctx.token, companyId, openingOpId(companyId, cutoff, key), type, JSON.stringify(payload), occurred]);
    const r = rows[0];
    if (r.replayed) skipped += 1;
    else applied += 1;
    log.push({ key, type, replayed: r.replayed, result: r.result });
    return r.result;
  };

  // 1. الدليل والفترات
  const period = await ensureBooks(su, companyId, cutoff);
  const { endOfDay } = await one(su, `SELECT ((($2::date + 1)::timestamp AT TIME ZONE timezone) - interval '1 second') AS "endOfDay" FROM app.companies WHERE id = $1`, [companyId, cutoff]);

  // 2. الخزائن: الصندوق على حساب دور الخزينة، والبنك على حساب خزينة لا دور له (البنك في القالب)
  const cashAccount = await roleAccount(su, companyId, 'treasury');
  const bankAccount = (await one(su, `SELECT a.id FROM app.accounts a WHERE a.company_id = $1 AND a.control_kind = 'treasury' AND a.is_posting AND a.status = 'active'
    AND NOT EXISTS (SELECT 1 FROM app.account_determination d WHERE d.company_id = a.company_id AND d.account_id = a.id) ORDER BY a.code LIMIT 1`, [companyId]))?.id ?? cashAccount;
  const maps = { treasuries: {}, parties: {}, variants: {} };
  for (const it of plan.items.filter((x) => x.treasury)) {
    const t = it.treasury;
    maps.treasuries[t.ref] = (await cmd(`treasury:${t.ref}`, 'treasuries.create', { kind: t.type === 'bank' ? 'bank' : 'safe', name: t.name, branch: branchId,
      account: t.type === 'bank' ? bankAccount : cashAccount })).id;
  }

  // 3. الأطراف (طرف واحد لكل مرجع v1 ودوره)
  const parties = new Map();
  for (const it of plan.items) {
    const p = it.party ?? (it.employee ? { ...it.employee, role: 'employee' } : null);
    if (p && !parties.has(p.ref)) parties.set(p.ref, p);
  }
  for (const p of [...parties.values()].sort((a, b) => String(a.ref).localeCompare(String(b.ref)))) {
    maps.parties[p.ref] = (await cmd(`party:${p.ref}`, 'parties.create', { kind: 'person', name: p.name.slice(0, 120), roles: [p.role] })).id;
  }

  // 4. سعر يوم القطع المعتمد لكل عملة أجنبية في الورقة
  for (const [cur, rate] of Object.entries(plan.rates ?? {})) {
    await cmd(`fx:policy:${cur}`, 'fx.set_policy', { currency: cur, rate_type: 'official', max_age_hours: 24, max_deviation_pct: 100 });
    const r = await cmd(`fx:rate:${cur}`, 'fx.enter', { currency: cur, rate_type: 'official', rate, effective_at: new Date(new Date(endOfDay).getTime() - 3600000).toISOString() });
    await cmd(`fx:approve:${cur}`, 'fx.approve', { rate: r.id, decision: 'approve', reason: 'سعر يوم القطع المعتمد في ورقة الافتتاح' });
  }

  // 5. المخزون: صنف لكل سطر جرد، ثم stock.open لكل مخزن بتاريخ القطع (يرحّل stock_opening تلقائياً)
  for (const it of plan.items.filter((x) => x.kind === 'inventory')) {
    const wh = ctx.warehouses[it.warehouse.ref];
    if (!wh) throw new Error(`NO_WAREHOUSE:${it.warehouse.ref}`);
    const lines = [];
    for (const l of it.lines) {
      const pr = await cmd(`product:${it.ref}:${l.sku}`, 'catalog.create_product', { kind: 'goods', name: l.name, unit: 'قطعة', activity: activityId, price: Number(l.cost),
        options: [], variants: [{ values: [], sku: l.sku, price: Number(l.cost) }] });
      const v = (await one(su, 'SELECT id FROM app.product_variants WHERE company_id = $1 AND product_id = $2', [companyId, pr.id])).id;
      maps.variants[`${it.ref}:${l.sku}`] = v;
      lines.push({ variant: v, qty: Number(l.qty), cost: Number(l.cost) });
    }
    await cmd(`item:${it.no}`, 'stock.open', { warehouse: wh, lines, reason: `رصيد افتتاحي بالجرد في ${cutoff}` }, endOfDay);
  }

  // 6. بقية البنود: بند لكل عملية
  for (const it of plan.items.filter((x) => x.kind !== 'inventory')) {
    const p = {
      event: it.event, branch: branchId, date: cutoff, amount: Number(it.amountTx ?? it.approved), description: `${it.label}`.slice(0, 300),
      ...(it.treasury ? { treasury_id: maps.treasuries[it.treasury.ref] } : {}),
      ...(it.party ? { party: maps.parties[it.party.ref] } : {}),
      ...(it.employee ? { employee: maps.parties[it.employee.ref] } : {}),
      ...(it.dueDate ? { due_date: it.dueDate } : {}),
      ...(it.currency && it.currency !== plan.currency ? { currency: it.currency } : {}),
      ...(it.direction ? { direction: it.direction } : {}),
      ...(it.advance ? { advance: true } : {}),
    };
    await cmd(`item:${it.no}`, 'opening.post', p);
  }

  // 7. إعادة تقييم نهاية يوم القطع إن وُجد بند أجنبي (قائمة الإقفال تطلبها)
  if (plan.items.some((it) => it.currency && it.currency !== plan.currency)) await cmd('revalue', 'fx.revalue', { as_of: cutoff });

  // 8. تصفية opening_equity بقيد يدوي إلى حساب اختيار المالك، عبر journal.post وموافقته. المبلغ من الورقة لا من القاعدة (حتمي).
  const e = milli(plan.equity.amount);
  if (e !== 0n) {
    const oe = await roleAccount(su, companyId, 'opening_equity');
    const to = await roleAccount(su, companyId, plan.closeTo);
    const a = m3(e < 0n ? -e : e);
    const lines = e > 0n
      ? [{ account: oe, debit: a, branch: branchId }, { account: to, credit: a, branch: branchId }]
      : [{ account: to, debit: a, branch: branchId }, { account: oe, credit: a, branch: branchId }];
    const r = await cmd('clear', 'journal.post', { branch: branchId, date: cutoff, lines, description: 'تصفية أرصدة افتتاحية', reason: 'اعتماد المالك لورقة الافتتاح' });
    if (r.type === 'approval_request') await cmd('clear:approve', 'approvals.decide', { request: r.id, decision: 'approve', reason: 'اعتماد المالك لورقة الافتتاح' });
  }

  // 9. قائمة الإقفال لفترة القطع
  const checklist = (await su.query('SELECT check_item AS item, check_status AS status, check_detail AS detail FROM app_private.close_checklist($1, $2)', [companyId, period])).rows;
  return { status: 'applied', applied, skipped, log, maps, period, checklist };
}

/** المطابقة (نمط reconcile في R3-5): ما في v2 = المعتمد في الورقة. فرق صفر ⇒ ok وبلا بنود؛ وإلا بند لكل فرق بنوعه. */
export async function reconcileOpening(su, companyId, plan, maps, ctx) {
  const diffs = [];
  const rows = async (sql, params) => (await su.query(sql, params)).rows;
  const ne = (a, b) => milli(String(a)) !== milli(String(b));

  // 1. كل خزينة: سطورها على حسابها (وبرصيدها المخزن إن وُجد) = المعتمد
  for (const it of plan.items.filter((x) => x.treasury)) {
    const t = maps.treasuries[it.treasury.ref];
    const [r] = await rows(`SELECT coalesce((SELECT sum(l.amount_tx) FROM app.journal_lines l JOIN app.treasuries x ON x.company_id = l.company_id AND x.id = l.treasury_id
        WHERE l.company_id = $1 AND l.treasury_id = $2 AND l.account_id = x.account_id AND l.book = 'main'), 0)::numeric(18,3)::text AS lines,
      (SELECT b.balance::numeric(18,3)::text FROM app.treasury_balances b WHERE b.company_id = $1 AND b.treasury_id = $2) AS stored`, [companyId, t]);
    if (ne(r.lines, it.approved)) diffs.push({ kind: 'treasury', ref: it.ref, expected: it.approved, actual: r.lines });
    if (r.stored !== null && ne(r.stored, it.approved)) diffs.push({ kind: 'treasury', ref: it.ref, expected: it.approved, actual: r.stored, source: 'treasury_balances' });
  }

  // 2. كل طرف: party_balances = سطوره = صافي بنوده المفتوحة = المعتمد (موقّعاً: مدين موجب)
  const want = new Map();
  for (const it of plan.items.filter((x) => x.party)) {
    const s = it.side === 'asset' ? milli(it.approved) : -milli(it.approved);
    want.set(it.party.ref, (want.get(it.party.ref) ?? 0n) + s);
  }
  for (const [ref, w] of want) {
    const id = maps.parties[ref];
    const [r] = await rows(`SELECT coalesce((SELECT sum(b.balance) FROM app.party_balances b WHERE b.company_id = $1 AND b.party_id = $2), 0)::numeric(18,3)::text AS bal,
      coalesce((SELECT sum(l.amount) FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
        WHERE l.company_id = $1 AND l.party_id = $2 AND l.book = 'main' AND a.control_kind IS NOT NULL), 0)::numeric(18,3)::text AS lines,
      coalesce((SELECT sum(CASE o.side WHEN 'debit' THEN o.open ELSE -o.open END) FROM app.open_items o WHERE o.company_id = $1 AND o.party_id = $2), 0)::numeric(18,3)::text AS open`, [companyId, id]);
    for (const k of ['bal', 'lines', 'open']) if (milli(r[k]) !== w) diffs.push({ kind: 'party', ref, source: k, expected: m3(w), actual: r[k] });
  }
  // البند المفتوح لكل فاتورة: بعملتها ومبلغها وتاريخ استحقاقها، والدفعة المقدمة غير نقدية
  for (const it of plan.items.filter((x) => x.party && x.kind !== 'courier_custody')) {
    const id = maps.parties[it.party.ref];
    const side = it.side === 'asset' ? 'debit' : 'credit';
    const amountTx = it.amountTx ?? it.approved;
    const found = await rows(`SELECT 1 FROM app.open_items o WHERE o.company_id = $1 AND o.party_id = $2 AND o.side = $3 AND o.currency = $4
      AND o.open_tx = $5::numeric AND o.open = $6::numeric AND o.due_date IS NOT DISTINCT FROM $7::date AND o.monetary = $8`,
    [companyId, id, side, it.currency ?? plan.currency, amountTx, it.approved, it.dueDate ?? null, !it.advance]);
    if (found.length !== 1) diffs.push({ kind: 'open_item', ref: it.ref, expected: { side, amountTx, due: it.dueDate ?? null, monetary: !it.advance }, actual: found.length });
  }

  // 3. كل مخزن: قيمة المخزون = الجرد المعتمد
  for (const it of plan.items.filter((x) => x.kind === 'inventory')) {
    const [r] = await rows('SELECT coalesce(sum(value), 0)::numeric(18,3)::text AS v FROM app.stock_balances WHERE company_id = $1 AND warehouse_id = $2', [companyId, ctx.warehouses[it.warehouse.ref]]);
    if (ne(r.v, it.approved)) diffs.push({ kind: 'inventory', ref: it.ref, expected: it.approved, actual: r.v });
  }

  // 4. سلف الموظفين في جدولها، والعربون على حسابه
  for (const it of plan.items.filter((x) => x.kind === 'employee_advance')) {
    const [r] = await rows('SELECT coalesce(sum(amount - recovered), 0)::numeric(18,3)::text AS v FROM app.employee_advances WHERE company_id = $1 AND employee_id = $2',
      [companyId, maps.parties[it.employee.ref]]);
    if (ne(r.v, it.approved)) diffs.push({ kind: 'employee_advance', ref: it.ref, expected: it.approved, actual: r.v });
  }
  const balanceOf = async (role) => (await rows(`SELECT coalesce(sum(l.amount), 0)::numeric(18,3)::text AS v FROM app.journal_lines l
    JOIN app.account_determination d ON d.company_id = l.company_id AND d.account_id = l.account_id AND d.role = $2
      AND num_nonnulls(d.branch_id, d.activity_id, d.category_id, d.warehouse_kind) = 0
    WHERE l.company_id = $1 AND l.book = 'main'`, [companyId, role]))[0].v;
  const deposits = plan.items.filter((x) => x.kind === 'customer_deposit').reduce((s, x) => s + milli(x.approved), 0n);
  const dep = await balanceOf('customer_deposits');
  if (milli(dep) !== -deposits) diffs.push({ kind: 'customer_deposit', expected: m3(-deposits), actual: dep });

  // 5. الحقوق: opening_equity صفر بعد التصفية، والفرق كله في حساب اختيار المالك؛ والأصول − الالتزامات = الحقوق
  const oe = await balanceOf('opening_equity');
  if (milli(oe) !== 0n) diffs.push({ kind: 'opening_equity', expected: '0.000', actual: oe });
  const to = await balanceOf(plan.closeTo);
  if (milli(to) !== -milli(plan.equity.amount)) diffs.push({ kind: 'equity', expected: m3(-milli(plan.equity.amount)), actual: to });
  const [t] = await rows(`SELECT coalesce(sum(l.amount) FILTER (WHERE a.type IN ('asset', 'liability')), 0)::numeric(18,3)::text AS al,
      coalesce(sum(l.amount) FILTER (WHERE a.type = 'equity'), 0)::numeric(18,3)::text AS eq,
      coalesce(sum(l.amount) FILTER (WHERE a.type IN ('income', 'expense')), 0)::numeric(18,3)::text AS pl
    FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id WHERE l.company_id = $1 AND l.book = 'main'`, [companyId]);
  if (milli(t.al) !== milli(plan.equity.amount) || milli(t.al) + milli(t.eq) + milli(t.pl) !== 0n) diffs.push({ kind: 'balance_sheet', expected: plan.equity.amount, actual: t });
  return { ok: diffs.length === 0, diffs };
}
