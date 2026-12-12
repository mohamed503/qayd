import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { getState } from '../state.js';
import { registerPage } from '../router.js';

registerPage('home', (container) => {
  const { me, companyId } = getState();
  const company = me?.companies?.find((c) => c.company_id === companyId);
  mount(container, h('div.qd-home', {},
    h('h1', {}, `أهلاً ${me?.displayName || ''}`),
    h('p.qd-muted', {}, company ? `شركتك: ${company.name}` : ''),
    h('div.qd-cards', {},
      h('div.qd-card', {}, icon('shopping-bag'), h('h3', {}, 'مبيعات اليوم'), h('p.qd-muted', {}, 'يُستكمل في R6-6')),
      h('div.qd-card', {}, icon('wallet'), h('h3', {}, 'نقد في الأدراج'), h('p.qd-muted', {}, 'يُستكمل في R6-5')),
      h('div.qd-card', {}, icon('bell'), h('h3', {}, 'تنبيهات'), h('p.qd-muted', {}, 'يُستكمل لاحقاً')),
      h('div.qd-card', {}, icon('check-circle-2'), h('h3', {}, 'موافقات تنتظرك'), h('p.qd-muted', {}, 'يُستكمل لاحقاً')),
    ),
  ));
});
