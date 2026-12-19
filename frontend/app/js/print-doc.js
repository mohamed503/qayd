// مكون الطباعة الموحدة لمستندات المشتريات (R6-4 الجزء ب — B13):
// يدعم A4، إيصال 80mm، وإذن استلام بلا أسعار، مع زر رمز QR معطّل حتى اعتماد مكتبته.
// يبني DOM بالكامل عبر h() (بلا innerHTML) للامتثال التام لـ check-ui-safety.mjs.
import { h } from './dom.js';
import { printSheetA4, printReceipt80mm } from './print.js';

/** عناصر قائمة الطباعة الموحدة لجميع مستندات المشتريات الخمسة. */
export function printMenuItems(onPrint, { a4Label = 'طباعة A4', showNoPrice = true } = {}) {
  return [
    { label: a4Label, onClick: () => onPrint('a4') },
    { label: 'إيصال 80mm', onClick: () => onPrint('receipt') },
    showNoPrice ? { label: 'إذن استلام بدون أسعار', onClick: () => onPrint('grn') } : null,
    { label: 'رمز QR (معطّل مؤقتاً)', disabled: true, title: 'يُفعَّل بعد اعتماد مكتبة رمز QR' },
  ].filter(Boolean);
}

/**
 * يبني ورقة الطباعة ويطلق window.print() ثم يزيل الورقة بعد الطباعة.
 * opts: { kind: 'a4'|'receipt'|'grn', title, statusChip, meta: [[k,v]], head: [], rows: [[]], sums: Node|null, signs: Node|null }
 */
export function printPurchaseDoc({ kind = 'a4', title, statusChip = null, meta = [], head = [], rows = [], sums = null, signs = null }) {
  const table = h('table.qd-pi-ptable', {},
    h('thead', {}, h('tr', {}, ...head.map((x) => h('th', {}, String(x))))),
    h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((x) => h('td', {}, x == null ? '—' : x instanceof Node ? x : String(x)))))));
  const body = [
    h('div.qd-pi-phead', {}, h('h2', {}, title), statusChip),
    h('div.qd-pi-pmeta', {}, ...meta.map(([k, v]) => h('div', {}, h('span', {}, `${k}: `), h('b', {}, v == null ? '—' : String(v))))),
    table,
    sums,
    signs,
  ];
  const sheet = kind === 'receipt' ? printReceipt80mm(...body) : printSheetA4(...body);
  sheet.classList.add('qd-print-active', 'qd-pi-print');
  // R6-7: ورقة طباعة سابقة (إيصال بيع ثم إيصال مرتجع) تُزال حتى لا تتراكم الأوراق النشطة
  document.querySelectorAll('.qd-print-sheet.qd-pi-print').forEach((el) => el.remove());
  document.body.appendChild(sheet);
  const done = () => { sheet.remove(); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
  setTimeout(done, 60000);
}
