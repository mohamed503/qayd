// بيانات v1 مالية وهمية حتمية لـ50 مشروعاً، وورقة المعدود لكل مشروع (R5-08 §2). لا بيانات حقيقية.
// المشروع 0 يجمع كل الحالات المقصودة القابلة للتطبيق؛ وبقية الشذوذ موزع بفهارس OPENING_ANOMALY.
import crypto from 'node:crypto';

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const OPENING_ANOMALY = {
  F46: [0, 3, 13, 23, 33, 43], // رصيد الخزينة القديمة ≠ الدفتر القديم
  partial: [0, 5, 15], // فاتورة مدفوعة جزئياً
  foreign: [0, 7, 27], // فاتورة بالدولار
  customerCredit: [0, 9, 29], // زبون رصيده دائن (دفعة مقدمة)
  supplierAdvance: [0, 11, 31],
  employeeAdvance: [0, 17, 37],
  courier: [0, 19, 39], // 0: مندوبان بإشارتين، 19 مدين، 39 دائن (عكسي)
  deposit: [0, 21, 41], // عربون حجز مفتوح
  invoiceWithoutCustomer: [25], // ناقص البيانات ⇒ موقوف
  treasuryNotCounted: [45], // ناقص البيانات ⇒ موقوف
  noRate: [47], // فاتورة أجنبية بلا سعر يوم القطع ⇒ موقوف
  confirmationMismatch: [49], // تأكيد الزبون يخالف الفواتير المفتوحة ⇒ موقوف
};
export const STOPPED = { 25: 'INVOICE_WITHOUT_CUSTOMER', 45: 'TREASURY_NOT_COUNTED', 47: 'FX_RATE_MISSING', 49: 'CONFIRMATION_MISMATCH' };

const NAMES = ['سالم', 'فاطمة', 'علي', 'مريم', 'خالد', 'نور', 'يوسف', 'هدى', 'أحمد', 'سارة', 'عمر', 'ليلى'];
const m3 = (n) => (Math.round(n * 1000) / 1000).toFixed(3);

/** cutoff: تاريخ القطع (آخر يوم في شهر). الناتج: { projects, counts } بالترتيب نفسه. */
export function fakeV1Opening({ projects: count = 50, seed = 20261210, cutoff = '2026-11-30' } = {}) {
  const r = rng(seed);
  let n = 0;
  const id = () => {
    const h = crypto.createHash('sha256').update(`fake-opening:${seed}:${n += 1}`).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[parseInt(h[16], 16) % 4]}${h.slice(17, 20)}-${h.slice(20, 32)}`;
  };
  const amt = (lo, hi) => lo + Math.floor(r() * (hi - lo)) + Math.floor(r() * 1000) / 1000;
  const name = () => NAMES[Math.floor(r() * NAMES.length)];
  const projects = [];
  const counts = [];
  const has = (k, i) => OPENING_ANOMALY[k].includes(i);
  const day = (d) => {
    const x = new Date(`${cutoff}T00:00:00Z`);
    x.setUTCDate(x.getUTCDate() + d);
    return x.toISOString().slice(0, 10);
  };

  for (let i = 0; i < count; i += 1) {
    const p = { index: i, id: id(), name: `مشروع ${i}`, base_currency: 'LYD', treasuries: [], financial_ledger: [], warehouses: [], customers: [], invoices: [], payments: [],
      bookings: [], suppliers: [], purchase_invoices: [], supplier_advances: [], employees: [], employee_advances: [], courier_custody: [] };
    const c = { projectId: p.id, cutoff, cash: {}, bank: {}, stock: {}, confirmations: {}, rates: {}, closeTo: 'retained_earnings' };

    // الخزائن: صندوق وبنك. الدفتر القديم = حركات financial_ledger، والخزينة القديمة رصيدها المخزن، والمعدود من الورقة.
    const cash = { id: id(), name: 'الصندوق', type: 'cash' };
    const bank = { id: id(), name: 'المصرف', type: 'bank' };
    for (const t of [cash, bank]) {
      const ins = amt(500, 5000);
      const outs = amt(10, 400);
      p.financial_ledger.push({ id: id(), entry_type: 'cash_in', category: 'sales', title: 'مقبوضات', amount_lyd: m3(ins), direction: 'debit', reference_type: 'treasury', reference_id: t.id, entry_date: day(-10) });
      p.financial_ledger.push({ id: id(), entry_type: 'cash_out', category: 'opex', title: 'مصروفات', amount_lyd: m3(outs), direction: 'credit', reference_type: 'treasury', reference_id: t.id, entry_date: day(-5) });
      const ledger = ins - outs;
      t.balance_lyd = m3(t === cash && has('F46', i) ? ledger + 75.5 : ledger); // F46: الدفتران لا يتطابقان
      p.treasuries.push(t);
    }
    if (!has('treasuryNotCounted', i)) c.cash[cash.id] = m3(Number(cash.balance_lyd) - (i % 2 ? 1.25 : 0)); // فرق عد صغير في الفردي
    c.bank[bank.id] = m3(Number(bank.balance_lyd) + 0.5);

    // المخزن والجرد
    const wh = { id: id(), code: 'W1', name: 'المخزن الرئيسي', stock_value_lyd: '0.000' };
    p.warehouses.push(wh);
    const lines = [];
    let old = 0;
    for (let j = 0; j < 3; j += 1) {
      const qty = 2 + Math.floor(r() * 9);
      const cost = 5 + Math.floor(r() * 40) + (j === 0 ? 0.25 : 0);
      lines.push({ sku: `P${i}-${j}`, name: `صنف ${i}-${j}`, qty: String(qty), cost: m3(cost) });
      old += qty * cost;
    }
    wh.stock_value_lyd = m3(old + (i % 3 === 0 ? 12 : 0)); // قيمة قديمة تختلف أحياناً عن الجرد
    c.stock[wh.id] = lines;

    // الزبائن والفواتير المفتوحة (بتاريخ استحقاق)
    for (let j = 0; j < 2; j += 1) {
      const cu = { id: id(), name: `زبون ${name()} ${i}-${j}`, phone: `0912${String(i).padStart(3, '0')}${j}00` };
      p.customers.push(cu);
      const total = amt(100, 900);
      const partial = j === 0 && has('partial', i);
      const paid = partial ? Math.floor(total / 3) : 0;
      p.invoices.push({ id: id(), invoice_no: `INV-${i}-${j}`, customer_id: cu.id, customer_name: cu.name, currency: 'LYD', total_lyd: m3(total), paid_lyd: m3(paid),
        status: partial ? 'partial' : 'unpaid', issued_at: day(-20 - j), due_date: day(10 + 5 * j) });
      // فاتورة مدفوعة بالكامل: لا بند
      p.invoices.push({ id: id(), invoice_no: `INV-${i}-${j}-P`, customer_id: cu.id, customer_name: cu.name, currency: 'LYD', total_lyd: m3(50), paid_lyd: m3(50), status: 'paid', issued_at: day(-40), due_date: day(-30) });
    }
    if (has('foreign', i) || has('noRate', i)) {
      const cu = p.customers[1];
      p.invoices.push({ id: id(), invoice_no: `INV-${i}-USD`, customer_id: cu.id, customer_name: cu.name, currency: 'USD', total_tx: '250.125000', paid_tx: '50.000000',
        total_lyd: '0.000', paid_lyd: '0.000', status: 'partial', issued_at: day(-15), due_date: day(20) });
      if (has('foreign', i)) c.rates.USD = '4.8500000000';
    }
    if (has('customerCredit', i)) {
      const cu = { id: id(), name: `زبون دائن ${i}`, phone: `0925${String(i).padStart(3, '0')}000` };
      p.customers.push(cu);
      p.payments.push({ id: id(), customer_id: cu.id, invoice_id: null, payment_type: 'deposit', method: 'cash', amount_lyd: m3(amt(40, 200)) });
    }
    if (has('invoiceWithoutCustomer', i)) {
      p.invoices.push({ id: id(), invoice_no: `INV-${i}-X`, customer_id: null, customer_name: '', currency: 'LYD', total_lyd: m3(80), paid_lyd: '0.000', status: 'unpaid', issued_at: day(-3), due_date: day(7) });
    }
    if (has('confirmationMismatch', i)) c.confirmations[p.customers[0].id] = '1.000';
    if (has('deposit', i)) p.bookings.push({ id: id(), customer_name: `حاجز ${i}`, status: 'open', deposit_lyd: m3(amt(20, 90)) });

    // الموردون
    const su = { id: id(), name: `مورد ${i}` };
    p.suppliers.push(su);
    const ptotal = amt(200, 1500);
    p.purchase_invoices.push({ id: id(), invoice_no: `PUR-${i}`, supplier_id: su.id, supplier_name: su.name, total_amount_lyd: m3(ptotal), paid_amount_lyd: m3(ptotal / 4),
      remaining_amount_lyd: m3(ptotal - ptotal / 4), status: 'credit', invoice_date: day(-12), due_date: day(18) });
    if (has('supplierAdvance', i)) {
      const s2 = { id: id(), name: `مورد مقدم ${i}` };
      p.suppliers.push(s2);
      p.supplier_advances.push({ id: id(), supplier_id: s2.id, amount_lyd: m3(amt(60, 300)), payment_method: 'cash' });
    }
    if (has('employeeAdvance', i)) {
      const e = { id: id(), name: `موظف ${name()} ${i}` };
      p.employees.push(e);
      const a = amt(100, 400);
      p.employee_advances.push({ id: id(), employee_id: e.id, employee_name: e.name, amount_lyd: m3(a), settled_amount_lyd: m3(30), advance_date: day(-25) });
    }
    if (has('courier', i)) {
      if (i !== 39) p.courier_custody.push({ id: id(), courier_name: `مندوب ${i}-أ`, balance_lyd: m3(amt(50, 300)) });
      if (i !== 19) p.courier_custody.push({ id: id(), courier_name: `مندوب ${i}-ب`, balance_lyd: m3(-amt(10, 60)) });
    }
    projects.push(p);
    counts.push(c);
  }
  return { projects, counts };
}

/** خلط حتمي لترتيب الصفوف (O5): نفس المحتوى بترتيب آخر. */
export function shuffled(project, count, seed = 7) {
  const r = rng(seed);
  const mix = (a) => a.map((x) => [r(), x]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
  const p = Object.fromEntries(Object.entries(project).map(([k, v]) => [k, Array.isArray(v) ? mix(v) : v]));
  const flip = (o) => Object.fromEntries(mix(Object.entries(o)));
  const c = { ...count, cash: flip(count.cash), bank: flip(count.bank), confirmations: flip(count.confirmations), rates: flip(count.rates),
    stock: Object.fromEntries(mix(Object.entries(count.stock)).map(([k, v]) => [k, mix(v)])) };
  return { project: p, count: c };
}
