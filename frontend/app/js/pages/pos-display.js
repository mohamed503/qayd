// شاشة الزبون (Customer Display) — نافذة مستقلة تتحدث لحظياً من شاشة الكاشير عبر BroadcastChannel دون أي حمل على الخادم.
import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { money } from '../format.js';

export const DISPLAY_CHANNEL = 'qayd-pos-display';

export function renderCustomerDisplay(container) {
  let state = { type: 'idle', store: 'قيد', register: '' };
  let idleTimer = null;
  const host = h('div.qp-cdisp');
  mount(container, host);

  function paint() {
    if (state.type === 'paid') {
      mount(host, [
        h('header.qp-cd-hdr', {},
          h('div.qp-cd-brand', {}, icon('store', { size: 24 }), h('span', {}, state.store || 'قيد')),
          state.register ? h('span.qp-cd-reg', {}, state.register) : null),
        h('main.qp-cd-paid', {},
          h('div.qp-cd-check', {}, icon('check-circle-2', { size: 56 })),
          h('h1', {}, 'شكراً لتسوقكم معنا'),
          state.number ? h('p.qp-cd-num', { dir: 'ltr' }, state.number) : null,
          h('div.qp-cd-paid-grid', {},
            h('div.qp-cd-stat', {}, h('span', {}, 'الإجمالي'), h('b', {}, money(state.total || 0))),
            h('div.qp-cd-stat', {}, h('span', {}, 'المدفوع'), h('b', {}, money(state.paid || 0))),
            Number(state.change) > 0
              ? h('div.qp-cd-stat.is-change', {}, h('span', {}, 'الباقي للزبون'), h('b', {}, money(state.change)))
              : null)),
      ]);
      return;
    }

    if (state.type === 'cart' && (state.lines || []).length > 0) {
      const lines = state.lines || [];
      mount(host, [
        h('header.qp-cd-hdr', {},
          h('div.qp-cd-brand', {}, icon('store', { size: 24 }), h('span', {}, state.store || 'قيد')),
          h('div.qp-cd-meta', {},
            state.customerName ? h('span.qp-cd-cust', {}, state.customerName) : null,
            state.register ? h('span.qp-cd-reg', {}, state.register) : null)),
        h('main.qp-cd-cart', {},
          h('section.qp-cd-items', { 'aria-label': 'أصناف الفاتورة' },
            h('table.qp-cd-tbl', {},
              h('thead', {}, h('tr', {}, h('th', {}, 'الصنف'), h('th', {}, 'الكمية'), h('th', {}, 'السعر'), h('th', {}, 'الإجمالي'))),
              h('tbody', {}, ...lines.map((l, idx) => h(`tr${idx === lines.length - 1 ? '.is-latest' : ''}`, {},
                h('td', {}, h('b', {}, l.name || '—'), l.unit ? h('span.qp-cd-unit', {}, ` · ${l.unit}`) : null),
                h('td.num', { dir: 'ltr' }, String(l.qty)),
                h('td.num', { dir: 'ltr' }, money(l.price || 0)),
                h('td.num.bold', { dir: 'ltr' }, money(l.total || 0))))))),
          h('aside.qp-cd-summary', {},
            h('div.qp-cd-sum-row', {}, h('span', {}, 'عدد الأصناف'), h('b', {}, String(lines.length))),
            Number(state.disc) > 0
              ? h('div.qp-cd-sum-row.is-disc', {}, h('span', {}, 'الخصم'), h('b', { dir: 'ltr' }, `−${money(state.disc)}`))
              : null,
            h('div.qp-cd-grand', {},
              h('span', {}, 'الإجمالي المطلوب'),
              h('strong', { dir: 'ltr' }, `${money(state.total || 0)} ${state.currency || 'د.ل'}`)))),
      ]);
      return;
    }

    // وضع الاستعداد / الترحيب
    mount(host, [
      h('header.qp-cd-hdr', {},
        h('div.qp-cd-brand', {}, icon('store', { size: 24 }), h('span', {}, state.store || 'قيد')),
        state.register ? h('span.qp-cd-reg', {}, state.register) : null),
      h('main.qp-cd-idle', {},
        h('div.qp-cd-idle-ic', {}, icon('shopping-bag', { size: 52 })),
        h('h1', {}, `أهلاً بكم في ${state.store || 'قيد'}`),
        h('p', {}, 'ستظهر أصناف فاتورتك والإجمالي هنا لحظياً أثناء المسح.')),
    ]);
  }

  paint();

  if (typeof BroadcastChannel === 'undefined') return;
  const ch = new BroadcastChannel(DISPLAY_CHANNEL);
  ch.onmessage = (ev) => {
    const msg = ev.data;
    if (!msg || typeof msg !== 'object' || msg.type === 'hello') return;
    clearTimeout(idleTimer);
    state = msg;
    paint();
    if (msg.type === 'paid') {
      idleTimer = setTimeout(() => {
        state = { type: 'idle', store: msg.store || state.store, register: msg.register || state.register };
        paint();
      }, 8000);
    }
  };
  // طلب مزامنة فورية إن كانت هناك سلة مفتوحة حالياً على شاشة الكاشير
  ch.postMessage({ type: 'hello' });
  return () => { clearTimeout(idleTimer); ch.close(); };
}
