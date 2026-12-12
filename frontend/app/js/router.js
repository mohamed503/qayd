// موجّه بالهاش: يطابق المسار بقسم من nav.js، يتحقق من الصلاحية، ويستدعي صفحة مسجَّلة بـregisterPage.
import { hasAny } from './state.js';
import { sectionForPath } from './nav.js';
import { renderForbidden } from './pages/forbidden.js';
import { pageEnter } from './motion.js';

const registry = new Map();

/** page: اسم الصفحة كما في nav.js (home, placeholder, branches...). render(container, section). */
export function registerPage(page, render) {
  registry.set(page, render);
}

export function currentPath() {
  const hash = location.hash || '#/home';
  return hash.startsWith('#/') ? hash : '#/home';
}

export function navigate(path) {
  if (location.hash === path) render();
  else location.hash = path;
}

let container = null;
let onChange = null;

/** onChange(section) يُستدعى بعد كل تصيير ناجح، لتحديث التبويب النشط في الشريط الجانبي. */
export function mountRouter(el, { onRouteChange } = {}) {
  container = el;
  onChange = onRouteChange || null;
  window.addEventListener('hashchange', render);
  render();
}

export function render() {
  if (!container) return;
  const path = currentPath();
  const section = sectionForPath(path);
  if (!section) {
    location.hash = '#/home';
    return;
  }
  if (!hasAny(section.permissions || section.tab.permissions)) {
    renderForbidden(container);
    pageEnter(container);
    onChange?.(section);
    return;
  }
  // صفحة مرخَّصة لكنها لم تُبنَ بعد (مثل accounts/branches قبل T7): تُعرَض كـ«يُبنى في R6-x»، لا كمنع صلاحية.
  const renderPage = registry.get(section.page) || registry.get('placeholder');
  if (!renderPage) {
    renderForbidden(container);
    pageEnter(container);
    onChange?.(section);
    return;
  }
  renderPage(container, section);
  pageEnter(container);
  onChange?.(section);
}
