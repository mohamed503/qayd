import { mount } from '../dom.js';
import { emptyState } from '../components/empty.js';

export function renderForbidden(container) {
  mount(container, emptyState({
    icon: 'lock',
    title: 'ليست لديك صلاحية',
    message: 'اطلب من مالك الشركة أو المحاسب إعطاءك الصلاحية المناسبة لفتح هذا القسم.',
  }));
}
