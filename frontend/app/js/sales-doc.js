// طباعة فاتورة البيع الموحدة (R6-6، P27): فاتورة A4، وإيصال 80mm، وإذن تسليم بلا أسعار، بطراز print-doc.
// غير المرحّلة تُطبع بعلامة «مسودة» ظاهرة، والإعادة من الكاشير تُطبع «نسخة رقم n».
import { h } from './dom.js';
import { money } from './format.js';
import { printPurchaseDoc } from './print-doc.js';

const q3 = (v) => String(Math.round(Number(v || 0) * 1000) / 1000);
const at = (v) => (v ? new Date(v).toLocaleString('ar-LY', { timeZone: 'Africa/Tripoli' }) : '—');
export const SALE_STATUS = { draft: ['مسودة', 'qd-chip-warn'], posted: ['مرحّلة', 'qd-chip-success'] };
export const PAY_METHOD = { cash: 'نقداً', card: 'بطاقة', credit: 'آجل' };

/** مجاميع الفاتورة: المرحّلة من الخادم، والمسودة من صافي سطورها المسعّرة على الخادم (قبل خصم الفاتورة). */
export function saleTotals(inv) {
  if (inv.status === 'posted') return { subtotal: Number(inv.subtotal), discount: Number(inv.discount), total: Number(inv.total) };
  const net = (inv.lines || []).reduce((s, l) => s + (l.net == null ? 0 : Number(l.net)), 0);
  const d = Number(inv.discountPct || 0);
  const total = Math.round(net * (1 - d / 100) * 1000) / 1000;
  return { subtotal: net, discount: Math.round((net - total) * 1000) / 1000, total };
}

/** kind: 'a4' | 'receipt' | 'grn' (بلا أسعار). copy: رقم النسخة عند إعادة الطباعة. */
export function printSale(inv, kind = 'a4', { copy = 0 } = {}) {
  const posted = inv.status === 'posted';
  const priced = kind !== 'grn';
  const T = saleTotals(inv);
  const name = (l) => `${l.name || '—'}${l.label ? ` · ${l.label}` : ''}`;
  const head = !priced ? ['م', 'الصنف', 'الوحدة', 'الكمية'] : kind === 'receipt' ? ['الصنف', 'الكمية', 'السعر', 'الصافي'] : ['م', 'الصنف', 'الوحدة', 'الكمية', 'السعر', 'الخصم', 'الصافي'];
  const rows = (inv.lines || []).map((l, i) => (!priced ? [i + 1, name(l), l.unit, q3(l.qty)]
    : kind === 'receipt' ? [`${name(l)} (${l.unit || ''})`, q3(l.qty), l.price == null ? '—' : money(l.price), l.net == null ? '—' : money(l.net)]
      : [i + 1, name(l), l.unit, q3(l.qty), l.price == null ? '—' : money(l.price), Number(l.discount) ? `${q3(l.discount)}%` : '—', l.net == null ? '—' : money(l.net)]));
  const title = !priced ? 'إذن تسليم بضاعة' : kind === 'receipt' ? (inv.store?.name || 'إيصال بيع') : 'فاتورة بيع';
  const meta = [['الرقم', inv.number || 'مسودة'], ['التاريخ', posted && inv.postedAt ? at(inv.postedAt) : inv.date],
    inv.customerName ? ['الزبون', inv.customerName] : (kind === 'receipt' ? null : ['الزبون', 'زبون نقدي']),
    inv.registerName ? ['نقطة البيع', inv.registerName] : (inv.branchName ? ['الفرع', inv.branchName] : null),
    inv.cashier && kind === 'receipt' ? ['الكاشير', inv.cashier] : null,
    Number(inv.credit) && inv.dueDate ? ['الاستحقاق', inv.dueDate] : null,
    inv.repName && kind !== 'receipt' ? ['المندوب', inv.repName] : null,
    copy > 1 ? ['النسخة', `نسخة رقم ${copy}`] : null].filter(Boolean);
  const line = (k, v, strong = false) => h(strong ? 'b' : 'div', {}, `${k} ${v}`);
  const pays = posted ? (inv.payments || []).map((p) => line(PAY_METHOD[p.method] || p.method, money(p.amount))) : [];
  const sums = priced ? h('div.qd-pi-psum', {},
    line('المجموع', money(T.subtotal)), T.discount ? line('الخصم', `−${money(T.discount)}`) : null,
    line(posted ? 'الإجمالي' : 'الإجمالي التقديري', `${money(T.total)} د.ل`, true),
    ...pays,
    posted && Number(inv.rounding) ? line('تقريب النقد', money(inv.rounding)) : null,
    posted && Number(inv.tendered) ? line('المدفوع نقداً', money(inv.tendered)) : null,
    posted && Number(inv.change) ? line('الباقي', money(inv.change)) : null,
    kind === 'receipt' && inv.store?.footer ? h('p', {}, inv.store.footer) : null) : null;
  const signs = kind === 'receipt' ? null : h('div.qd-pi-psign', {}, h('div', {}, priced ? 'توقيع الزبون: ____________' : 'المستلم: ____________'), h('div', {}, 'البائع: ____________'));
  // P27/التحذير 3: غير المرحّلة لا تُطبع بلا علامة «مسودة»
  const chip = posted ? (copy > 1 ? h('span.qd-chip', {}, `نسخة رقم ${copy}`) : null) : h('span.qd-chip.qd-chip-warn', {}, 'مسودة، ليست فاتورة نهائية');
  printPurchaseDoc({ kind: kind === 'receipt' ? 'receipt' : 'a4', title, statusChip: chip, meta, head, rows, sums, signs });
}

// R6-7: المرتجع. إيصال مرتجع 80mm من الكاشير، وإشعار دائن A4 من المكتب. المسودة بعلامتها كالفاتورة.
export const RETURN_STATUS = SALE_STATUS;
export const REFUND_METHOD = { cash: 'نقداً', store_credit: 'رصيد للزبون', credit: 'تخفيض الآجل' };

/** kind: 'receipt' | 'a4'. copy: رقم النسخة عند إعادة الطباعة. */
export function printReturn(r, kind = 'receipt', { copy = 0 } = {}) {
  const posted = r.status === 'posted';
  const name = (l) => `${l.name || '—'}${l.label ? ` · ${l.label}` : ''}`;
  const receipt = kind === 'receipt';
  const head = receipt ? ['الصنف', 'الكمية', 'الصافي'] : ['م', 'الصنف', 'الوحدة', 'الكمية', 'السعر', 'الصافي'];
  const rows = (r.lines || []).map((l, i) => (receipt ? [`${name(l)} (${l.unit || ''})`, q3(l.qty), l.net == null ? '—' : money(l.net)]
    : [i + 1, name(l), l.unit, q3(l.qty), l.price == null ? '—' : money(l.price), l.net == null ? '—' : money(l.net)]));
  const title = receipt ? `${r.store?.name ? `${r.store.name} · ` : ''}إيصال مرتجع` : 'إشعار دائن: مرتجع مبيعات';
  const meta = [['الرقم', r.number || 'مسودة'], ['التاريخ', posted && r.postedAt ? at(r.postedAt) : r.date],
    ['الفاتورة الأصلية', r.invoiceNumber || 'بلا فاتورة'],
    r.customerName ? ['الزبون', r.customerName] : (receipt ? null : ['الزبون', 'زبون نقدي']),
    r.registerName ? ['نقطة البيع', r.registerName] : (r.branchName ? ['الفرع', r.branchName] : null),
    r.cashier && receipt ? ['الكاشير', r.cashier] : null,
    r.exchangeInvoice ? ['فاتورة الاستبدال', r.exchangeInvoice.number] : null,
    copy > 1 ? ['النسخة', `نسخة رقم ${copy}`] : null].filter(Boolean);
  const line = (k, v, strong = false) => h(strong ? 'b' : 'div', {}, `${k} ${v}`);
  const refunds = posted ? [Number(r.credit) ? line(REFUND_METHOD.credit, money(r.credit)) : null,
    Number(r.storeCredit) ? line(REFUND_METHOD.store_credit, money(r.storeCredit)) : null,
    Number(r.cash) ? line(r.exchange ? 'حُسب من البديل' : 'رُدّ نقداً', money(r.cash)) : null,
    Number(r.rounding) ? line('تقريب النقد', money(r.rounding)) : null] : [];
  const sums = h('div.qd-pi-psum', {},
    Number(r.discount) ? line('حصة الخصم', `−${money(r.discount)}`) : null,
    line(posted ? 'قيمة المرتجع' : 'القيمة التقديرية', `${money(r.total ?? 0)} د.ل`, true), ...refunds,
    receipt && r.store?.footer ? h('p', {}, r.store.footer) : null);
  const signs = receipt ? null : h('div.qd-pi-psign', {}, h('div', {}, 'توقيع الزبون: ____________'), h('div', {}, 'المستلم: ____________'));
  const chip = posted ? (copy > 1 ? h('span.qd-chip', {}, `نسخة رقم ${copy}`) : null) : h('span.qd-chip.qd-chip-warn', {}, 'مسودة، ليست إشعاراً نهائياً');
  printPurchaseDoc({ kind: receipt ? 'receipt' : 'a4', title, statusChip: chip, meta, head, rows, sums, signs });
}
