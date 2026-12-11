// ورقة الأرصدة الافتتاحية من v1 (R5-08 §3؛ R2-04 §12، Q13، F46). دالة نقية حتمية بلا قاعدة:
// لكل بند رقم الدفتر القديم، ورقم الدفتر المساعد القديم، والمعدود، والمعتمد، والفرق مشروحاً. لا تُنقل حركات v1.
// opening_equity = الأصول المعتمدة − الالتزامات المعتمدة، مشروحاً بنداً بنداً (مجموع الشرح = الفرق بالضبط). المبالغ بأعداد صحيحة بالألف.
import crypto from 'node:crypto';

// ترتيب الأنواع في الورقة، وحدثها، وجانبها. الترتيب داخل النوع بمعرّف v1، فلا أثر لترتيب الصفوف (O5).
export const KINDS = {
  treasury: { order: 1, event: 'opening_treasury', side: 'asset' },
  bank: { order: 2, event: 'opening_treasury', side: 'asset' },
  inventory: { order: 3, event: 'stock_opening', side: 'asset' },
  receivable: { order: 4, event: 'opening_receivable', side: 'asset' },
  customer_credit: { order: 5, event: 'opening_customer_credit', side: 'liability' },
  customer_deposit: { order: 6, event: 'opening_customer_deposit', side: 'liability' },
  payable: { order: 7, event: 'opening_payable', side: 'liability' },
  supplier_advance: { order: 8, event: 'opening_supplier_advance', side: 'asset' },
  courier_custody: { order: 9, event: 'opening_courier_custody', side: null }, // الجانب بالإشارة
  employee_advance: { order: 10, event: 'opening_employee_advance', side: 'asset' },
};

// ---- أعداد صحيحة: الألف للأساس، والمليون لعملة المعاملة، و10^10 للسعر ----
const scaled = (s, places, field) => {
  const v = String(s ?? '').trim();
  if (!new RegExp(`^-?[0-9]{1,15}(\\.[0-9]{1,${places}})?$`).test(v)) throw new Error(`bad amount ${field}: ${s}`);
  const neg = v.startsWith('-');
  const [i, f = ''] = v.replace('-', '').split('.');
  const x = BigInt(i) * 10n ** BigInt(places) + BigInt((f + '0'.repeat(places)).slice(0, places));
  return neg ? -x : x;
};
export const milli = (s, field = 'amount') => scaled(s, 3, field);
const micro = (s, field) => scaled(s, 6, field);
const fmt = (x, places) => {
  const neg = x < 0n;
  const a = neg ? -x : x;
  const d = 10n ** BigInt(places);
  return `${neg ? '-' : ''}${a / d}.${String(a % d).padStart(places, '0')}`;
};
export const m3 = (x) => fmt(x, 3);
const m6 = (x) => fmt(x, 6);
// round(tx × rate، 3) نصف لأعلى كما numeric في PostgreSQL (الموجب)
const fxBase = (txMicro, rate) => {
  const p = txMicro * scaled(rate, 10, 'rate'); // 10^-16
  const d = 10n ** 13n;
  return (p + d / 2n) / d;
};
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** سجل مرتب بمفاتيح مرتبة (بصمة لا تتأثر بترتيب المفاتيح). */
function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
  return v;
}
export const digestOf = (x) => crypto.createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex');

/**
 * project: بيانات v1 للمشروع؛ count: ورقة المعدود (cutoff، cash، bank، stock، confirmations، rates، closeTo).
 * الناتج: { status: 'stopped', projectId, reasons } أو { status: 'ready', projectId, cutoff, currency, closeTo, items, equity, anomalies, digest }.
 */
export function planOpening(project, count) {
  const reasons = [];
  const anomalies = [];
  const items = [];
  const base = project.base_currency || 'LYD';
  const cutoff = count?.cutoff;
  if (!cutoff || !/^\d{4}-\d{2}-\d{2}$/.test(cutoff)) reasons.push({ code: 'MISSING_CUTOFF' });
  const rates = count?.rates ?? {};

  // 1) الخزائن والبنك: الدفتر القديم من financial_ledger، والمساعد من الخزينة، والمعتمد هو المعدود (أو كشف البنك)
  for (const t of project.treasuries ?? []) {
    const ledger = (project.financial_ledger ?? []).filter((e) => e.reference_type === 'treasury' && e.reference_id === t.id)
      .reduce((s, e) => s + (e.direction === 'debit' ? 1n : -1n) * milli(e.amount_lyd, 'financial_ledger'), 0n);
    const sub = milli(t.balance_lyd ?? '0', 'treasury');
    const isBank = t.type === 'bank';
    const counted = isBank ? count?.bank?.[t.id] : count?.cash?.[t.id];
    if (ledger !== sub) anomalies.push({ code: 'F46_TREASURY_MISMATCH', ref: t.id, ledger: m3(ledger), subledger: m3(sub) });
    if (counted === undefined || counted === null) {
      reasons.push({ code: isBank ? 'BANK_NO_STATEMENT' : 'TREASURY_NOT_COUNTED', ref: t.id });
      continue;
    }
    const c = milli(counted, 'count');
    if (c < 0n) {
      reasons.push({ code: 'NEGATIVE_COUNT', ref: t.id });
      continue;
    }
    if (c !== ledger) anomalies.push({ code: 'COUNT_DIFFERS_FROM_LEDGER', ref: t.id, ledger: m3(ledger), counted: m3(c), difference: m3(c - ledger) });
    if (c > 0n) {
      items.push({ kind: isBank ? 'bank' : 'treasury', ref: t.id, label: t.name, treasury: { ref: t.id, name: t.name, type: isBank ? 'bank' : 'cash' },
        ledger: m3(ledger), subledger: m3(sub), counted: m3(c), approved: c, basis: isBank ? 'statement' : 'counted',
        note: c === ledger ? 'المعدود = الدفتر' : `المعدود يخالف الدفتر بـ${m3(c - ledger)}` });
    }
  }

  // 2) المخزون لكل مخزن: المعتمد = الجرد (كمية × تكلفة)، والقيمة القديمة للمقارنة
  for (const w of project.warehouses ?? []) {
    const lines = [...(count?.stock?.[w.id] ?? [])].sort((a, b) => String(a.sku).localeCompare(String(b.sku)));
    let value = 0n;
    let bad = false;
    for (const l of lines) {
      const q = milli(l.qty, 'qty');
      const k = l.cost === undefined || l.cost === null || l.cost === '' ? 0n : milli(l.cost, 'cost');
      if (q <= 0n || k <= 0n) {
        reasons.push({ code: 'STOCK_COST_MISSING', ref: w.id, sku: l.sku });
        bad = true;
        continue;
      }
      value += (q * k) / 1000n;
    }
    if (bad) continue;
    const old = milli(w.stock_value_lyd ?? '0', 'stock_value');
    if (old !== value) anomalies.push({ code: 'INVENTORY_DIFFERS', ref: w.id, subledger: m3(old), counted: m3(value) });
    if (value > 0n) {
      items.push({ kind: 'inventory', ref: w.id, label: w.name, warehouse: { ref: w.id, name: w.name }, ledger: null, subledger: m3(old), counted: m3(value),
        approved: value, basis: 'stock_count', lines: lines.map((l) => ({ sku: String(l.sku), name: l.name, qty: m3(milli(l.qty)), cost: m3(milli(l.cost)) })),
        note: old === value ? 'الجرد = القيمة القديمة' : `الجرد يخالف القيمة القديمة بـ${m3(value - old)}` });
    }
  }

  // 3) الزبائن: بند لكل فاتورة مفتوحة بتاريخ استحقاقها وعملتها؛ والدفعة المقدمة رصيد دائن غير نقدي
  const customers = new Map((project.customers ?? []).map((c) => [c.id, c]));
  const net = new Map();
  for (const inv of project.invoices ?? []) {
    if (['paid', 'void', 'refunded'].includes(inv.status)) continue;
    const cu = customers.get(inv.customer_id);
    if (!cu) {
      reasons.push({ code: 'INVOICE_WITHOUT_CUSTOMER', ref: inv.id });
      continue;
    }
    const cur = inv.currency || base;
    let approved;
    let tx = null;
    let rate = null;
    if (cur !== base) {
      tx = micro(inv.total_tx, 'total_tx') - micro(inv.paid_tx ?? '0', 'paid_tx');
      if (tx <= 0n) continue;
      rate = rates[cur];
      if (!rate) {
        reasons.push({ code: 'FX_RATE_MISSING', ref: inv.id, currency: cur });
        continue;
      }
      approved = fxBase(tx, rate);
      anomalies.push({ code: 'FOREIGN_CURRENCY', ref: inv.id, currency: cur, amount_tx: m6(tx), rate });
    } else {
      approved = milli(inv.total_lyd, 'total_lyd') - milli(inv.paid_lyd ?? '0', 'paid_lyd');
      if (approved <= 0n) continue;
    }
    if (inv.status === 'partial') anomalies.push({ code: 'PARTIALLY_PAID', ref: inv.id, open: m3(approved) });
    net.set(cu.id, (net.get(cu.id) ?? 0n) + approved);
    items.push({ kind: 'receivable', ref: inv.id, label: inv.invoice_no, party: { ref: cu.id, name: cu.name, role: 'customer' }, ledger: null,
      subledger: m3(approved), counted: null, approved, currency: cur, amountTx: tx === null ? null : m6(tx), rate, dueDate: inv.due_date ?? null,
      basis: 'open_invoices', note: inv.status === 'partial' ? 'فاتورة مدفوعة جزئياً: المفتوح فقط' : 'فاتورة مفتوحة' });
  }
  for (const pay of project.payments ?? []) {
    if (pay.invoice_id || pay.payment_type !== 'deposit') continue;
    const cu = customers.get(pay.customer_id);
    if (!cu) {
      reasons.push({ code: 'PAYMENT_WITHOUT_CUSTOMER', ref: pay.id });
      continue;
    }
    const a = milli(pay.amount_lyd, 'payment');
    net.set(cu.id, (net.get(cu.id) ?? 0n) - a);
    anomalies.push({ code: 'CUSTOMER_CREDIT', ref: pay.id, customer: cu.id, amount: m3(a) });
    items.push({ kind: 'customer_credit', ref: pay.id, label: `دفعة مقدمة ${cu.name}`, party: { ref: cu.id, name: cu.name, role: 'customer' }, ledger: null,
      subledger: m3(a), counted: null, approved: a, advance: true, basis: 'open_invoices', note: 'رصيد زبون دائن: بند دائن غير نقدي' });
  }
  // تأكيد الطرف يخالف الفواتير المفتوحة ⇒ قرار المالك، لا تخمين
  for (const [cid, conf] of Object.entries(count?.confirmations ?? {})) {
    const mine = net.get(cid) ?? 0n;
    if (milli(conf, 'confirmation') !== mine) reasons.push({ code: 'CONFIRMATION_MISMATCH', ref: cid, open: m3(mine), confirmed: conf });
  }

  // 4) عربون كل حجز مفتوح
  for (const b of project.bookings ?? []) {
    if (b.status !== 'open') continue;
    const a = milli(b.deposit_lyd ?? '0', 'deposit');
    if (a <= 0n) continue;
    items.push({ kind: 'customer_deposit', ref: b.id, label: `عربون ${b.customer_name}`, ledger: null, subledger: m3(a), counted: null, approved: a, basis: 'bookings', note: 'عربون حجز مفتوح' });
  }

  // 5) الموردون: بند لكل فاتورة شراء متبقية، ودفعة مقدمة لكل مورد
  const suppliers = new Map((project.suppliers ?? []).map((s) => [s.id, s]));
  for (const pi of project.purchase_invoices ?? []) {
    const a = milli(pi.remaining_amount_lyd ?? '0', 'remaining');
    if (a <= 0n) continue;
    const s = suppliers.get(pi.supplier_id);
    if (!s) {
      reasons.push({ code: 'SUPPLIER_MISSING', ref: pi.id });
      continue;
    }
    items.push({ kind: 'payable', ref: pi.id, label: pi.invoice_no, party: { ref: s.id, name: s.name, role: 'supplier' }, ledger: null, subledger: m3(a), counted: null,
      approved: a, dueDate: pi.due_date ?? null, basis: 'open_invoices', note: 'فاتورة شراء متبقية' });
  }
  for (const sa of project.supplier_advances ?? []) {
    const s = suppliers.get(sa.supplier_id);
    if (!s) {
      reasons.push({ code: 'SUPPLIER_MISSING', ref: sa.id });
      continue;
    }
    const a = milli(sa.amount_lyd, 'supplier_advance');
    if (a <= 0n) continue;
    items.push({ kind: 'supplier_advance', ref: sa.id, label: `دفعة مقدمة لـ${s.name}`, party: { ref: s.id, name: s.name, role: 'supplier' }, ledger: null, subledger: m3(a),
      counted: null, approved: a, advance: true, basis: 'supplier_advances', note: 'دفعة مقدمة لمورد: بند مدين غير نقدي' });
  }

  // 6) عهدة كل مندوب (بإشارتها)، وسلفة كل موظف (الباقي غير المسترد)
  for (const k of project.courier_custody ?? []) {
    const a = milli(k.balance_lyd, 'courier');
    if (a === 0n) continue;
    items.push({ kind: 'courier_custody', ref: k.id, label: `عهدة ${k.courier_name}`, party: { ref: `courier:${k.courier_name}`, name: k.courier_name, role: 'courier' },
      ledger: null, subledger: m3(a), counted: null, approved: a < 0n ? -a : a, direction: a > 0n ? 'debit' : 'credit', basis: 'courier_custody',
      note: a > 0n ? 'المندوب يحمل مالنا' : 'رصيد عكسي: لنا عليه التزام' });
  }
  const employees = new Map((project.employees ?? []).map((e) => [e.id, e]));
  for (const ea of project.employee_advances ?? []) {
    const e = employees.get(ea.employee_id);
    if (!e) {
      reasons.push({ code: 'EMPLOYEE_MISSING', ref: ea.id });
      continue;
    }
    const a = milli(ea.amount_lyd, 'advance') - milli(ea.settled_amount_lyd ?? '0', 'settled');
    if (a <= 0n) continue;
    items.push({ kind: 'employee_advance', ref: ea.id, label: `سلفة ${e.name}`, employee: { ref: e.id, name: e.name }, ledger: null, subledger: m3(a), counted: null,
      approved: a, basis: 'employee_advances', note: 'الباقي غير المسترد' });
  }

  if (reasons.length > 0) {
    reasons.sort((a, b) => a.code.localeCompare(b.code) || String(a.ref).localeCompare(String(b.ref)));
    return { status: 'stopped', projectId: project.id, reasons };
  }

  // 7) الترتيب والترقيم ثم الشرح: الأصل يزيد الحقوق والالتزام ينقصها
  items.sort((a, b) => KINDS[a.kind].order - KINDS[b.kind].order || String(a.ref).localeCompare(String(b.ref)));
  const sideOf = (it) => KINDS[it.kind].side ?? (it.direction === 'debit' ? 'asset' : 'liability');
  const lines = [];
  let total = 0n;
  items.forEach((it, i) => {
    it.no = i + 1;
    it.event = KINDS[it.kind].event;
    it.side = sideOf(it);
    const effect = it.side === 'asset' ? it.approved : -it.approved;
    total += effect;
    lines.push({ no: it.no, kind: it.kind, ref: it.ref, effect: m3(effect) });
    it.approved = m3(it.approved);
  });
  const sum = lines.reduce((s, l) => s + milli(l.effect), 0n);
  anomalies.sort((a, b) => a.code.localeCompare(b.code) || String(a.ref).localeCompare(String(b.ref)));
  const sheet = {
    projectId: project.id, cutoff, currency: base, closeTo: count?.closeTo === 'owner_capital' ? 'owner_capital' : 'retained_earnings',
    rates: Object.fromEntries(Object.entries(rates).filter(([cur]) => items.some((it) => it.currency === cur)).sort(([a], [b]) => cmp(a, b))),
    items, equity: { amount: m3(total), lines, sum: m3(sum) }, anomalies,
  };
  return { status: 'ready', ...sheet, digest: digestOf(sheet) };
}

/** ملخص Markdown للمالك. */
export function summarize(plan) {
  if (plan.status !== 'ready') {
    return [`# ورقة افتتاح المشروع ${plan.projectId}: موقوفة`, '', ...plan.reasons.map((r) => `- ${r.code} (${r.ref ?? ''})`)].join('\n');
  }
  const row = (it) => `| ${it.no} | ${it.kind} | ${it.label} | ${it.ledger ?? ''} | ${it.subledger ?? ''} | ${it.counted ?? ''} | ${it.approved}${it.currency && it.currency !== plan.currency ? ` (${it.amountTx} ${it.currency} × ${it.rate})` : ''} | ${it.note} |`;
  return [
    `# ورقة افتتاح المشروع ${plan.projectId} بتاريخ ${plan.cutoff}`, '',
    '| # | البند | الاسم | الدفتر القديم | المساعد القديم | المعدود | المعتمد | الشرح |', '|---|---|---|---|---|---|---|---|',
    ...plan.items.map(row), '',
    `**opening_equity = ${plan.equity.amount}** (مجموع الشرح ${plan.equity.sum})، يُصفّى إلى ${plan.closeTo}.`, '',
    '## الشذوذ', ...plan.anomalies.map((a) => `- ${a.code} (${a.ref})`), '', `البصمة: ${plan.digest}`,
  ].join('\n');
}
