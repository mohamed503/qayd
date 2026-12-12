// صفحة تجربة الطباعة (R6-0 T6): تثبت أن ورقة A4 والإيصال 80mm تُخفيان كل شيء غيرهما عند الطباعة
// الفعلية (page.emulateMedia({media:'print'}) في T9 يتحقق من هذا آلياً). بيانات العرض وهمية ثابتة.
import { h, mount } from '../dom.js';
import { registerPage } from '../router.js';
import { printSheetA4, printReceipt80mm } from '../print.js';

registerPage('print-test', (container) => {
  const a4 = printSheetA4(
    h('h1', {}, 'فاتورة تجريبية'),
    h('p', {}, 'محل تجريبي — طرابلس'),
    h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'الصنف'), h('th', {}, 'الكمية'), h('th', {}, 'السعر'))),
      h('tbody', {}, h('tr', {}, h('td', {}, 'قهوة'), h('td', {}, '2'), h('td', {}, '15.000'))),
    ),
    h('p', {}, 'الإجمالي: 30.000 د.ل'),
  );
  a4.classList.add('qd-print-active');

  const receipt = printReceipt80mm(
    h('p', {}, 'محل تجريبي'),
    h('p', {}, 'قهوة × 2 = 30.000'),
    h('p', {}, 'الإجمالي: 30.000 د.ل'),
  );

  function showAndPrint(which) {
    a4.classList.toggle('qd-print-active', which === 'a4');
    receipt.classList.toggle('qd-print-active', which === 'receipt');
    requestAnimationFrame(() => window.print());
  }

  mount(container, h('div.qd-print-preview', {},
    h('h1', {}, 'تجربة الطباعة'),
    h('p.qd-muted', {}, 'ورقة A4 وإيصال 80mm وهميّان لاختبار @media print: عند الطباعة يختفي كل شيء غير الورقة المختارة.'),
    h('div.qd-row-actions', {},
      h('button.qd-btn-primary', { type: 'button', on: { click: () => showAndPrint('a4') } }, 'طباعة نموذج A4'),
      h('button.qd-btn-secondary', { type: 'button', on: { click: () => showAndPrint('receipt') } }, 'طباعة نموذج الإيصال'),
    ),
    a4,
    receipt,
  ));
});
