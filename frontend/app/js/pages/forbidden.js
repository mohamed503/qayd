import { h, mount } from '../dom.js';
import { icon } from '../icons.js';

export function renderForbidden(container) {
  mount(container, h('div.qd-empty', {},
    icon('lock', { size: 40 }),
    h('h2', {}, 'ليست لديك صلاحية'),
    h('p', {}, 'اطلب من مالك الشركة أو المحاسب إعطاءك الصلاحية المناسبة لفتح هذا القسم.'),
  ));
}
