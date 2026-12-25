import { mount } from '../dom.js';
import { emptyState } from '../components/empty.js';
import { navigate } from '../router.js';

export function renderForbidden(container) {
  mount(container, emptyState({
    icon: 'lock',
    title: 'ليست لديك صلاحية',
    message: 'اطلب من مالك الشركة أو مدير النظام منحك الصلاحية المناسبة لفتح هذا القسم.',
    action: { label: 'العودة إلى الرئيسية', onClick: () => navigate('#/home') },
  }));
}
