// حالة فارغة مشتركة (R6-0 T6): تُستعمل لجدول بلا صفوف، بحث بلا نتائج، أو قسم بلا بيانات بعد.
import { h } from '../dom.js';
import { icon } from '../icons.js';

export function emptyState({ icon: iconName = 'package', title, message, action } = {}) {
  return h('div.qd-empty', {},
    icon(iconName, { size: 40 }),
    title ? h('h3', {}, title) : null,
    message ? h('p.qd-muted', {}, message) : null,
    action ? h('button.qd-btn-primary', { type: 'button', on: { click: action.onClick } }, action.label) : null,
  );
}
