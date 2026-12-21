import { mount } from '../dom.js';
import { emptyState } from '../components/empty.js';
import { registerPage } from '../router.js';

registerPage('placeholder', (container, section) => {
  mount(container, emptyState({
    icon: 'layers',
    title: section.label,
    message: 'هذا القسم قيد التطوير وسيتوفر قريباً.',
  }));
});
