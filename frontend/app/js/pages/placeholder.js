import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { registerPage } from '../router.js';

registerPage('placeholder', (container, section) => {
  mount(container, h('div.qd-empty', {},
    icon('layers', { size: 40 }),
    h('h2', {}, section.label),
    h('p', {}, `هذا القسم يُبنى في دفعة ${section.batch || 'قادمة'}.`),
  ));
});
