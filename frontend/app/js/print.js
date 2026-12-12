// أوراق الطباعة (R6-0 T6): ورقة A4 وإيصال 80mm، بـ@media print/@page في app.css فقط (لا مكتبة، لا نافذة منفصلة).
// window.print() يطبع المستند الحالي؛ CSS يخفي كل شيء غير .qd-print-sheet.qd-print-active عند الطباعة.
import { h } from './dom.js';

/** printSheetA4(...children) → عنصر ورقة A4 كاملة (تقرير أو فاتورة). */
export function printSheetA4(...children) {
  return h('div.qd-print-sheet.qd-print-a4', {}, ...children);
}

/** printReceipt80mm(...children) → عنصر إيصال نقطة بيع بعرض 80mm. */
export function printReceipt80mm(...children) {
  return h('div.qd-print-sheet.qd-print-receipt', {}, ...children);
}
