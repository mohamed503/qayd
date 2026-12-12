// نقطة الدخول: الدخول، اختيار الشركة والفرع، الهيكل (شريط علوي + شريط جانبي/سفلي)، والموجّه (R6-0 T4).
import { get, post, setSignInHandler } from './api.js';
import { h, mount } from './dom.js';
import { icon } from './icons.js';
import { TABS } from './nav.js';
import {
  getState, setMe, setCompany, setBranches, setBranch, setPermissions, setTheme, hasAny,
} from './state.js';
import { mountRouter, navigate, currentPath } from './router.js';
import { renderAuthFlow, setOnSignedIn } from './pages/auth.js';
import './pages/index.js';
import './pages/account.js';

const app = document.getElementById('app');

setTheme(getState().theme);

// مسارات روابط البريد (verify/reset/mfa-reset/mfa-cancel/invitation) تُقدَّم من static.js كـindex.html
// نفسه على مسار خادم حقيقي (لا هاش SPA)؛ تُميَّز هنا بـlocation.pathname، والرمز نفسه في location.hash.
const LINK_PATHS = { '/verify': 'verify', '/reset': 'reset', '/mfa-reset': 'mfa-reset', '/mfa-cancel': 'mfa-cancel', '/invitation': 'invitation' };

setOnSignedIn(() => { boot(); });

// تُستدعى عند أي SIGN_IN_REQUIRED (ليس فقط فحص الدخول الأول)؛ تعرض شاشة الدخول ولا تُعيد boot()
// مباشرة (لو أعادت boot() لعاد /auth/me فيُعيد السبب نفسه: حلقة 401 لا تنتهي — وُجدت واختُبرت).
setSignInHandler(() => {
  renderAuthFlow(app, 'login');
});

async function boot() {
  const linkKind = LINK_PATHS[location.pathname];
  if (linkKind) { renderAuthFlow(app, linkKind); return; }

  mount(app, h('div.qd-loading', {}, 'تحميل...'));
  let me;
  try {
    me = (await get('/api/v2/auth/me')).body;
  } catch (err) {
    if (err.code === 'SIGN_IN_REQUIRED') { renderAuthFlow(app, 'login'); return; }
    renderBootError(err);
    return;
  }
  setMe(me);
  const companies = me.companies || [];
  if (companies.length === 0) {
    renderOnboardingStub();
    return;
  }
  const saved = localStorage.getItem('qayd.company');
  const companyId = companies.some((c) => c.company_id === saved) ? saved : companies[0].company_id;
  try {
    await selectCompany(companyId);
  } catch (err) {
    renderBootError(err);
    return;
  }
  renderShell();
}

async function selectCompany(companyId) {
  setCompany(companyId);
  localStorage.setItem('qayd.company', companyId);
  const [branchesRes, permsRes] = await Promise.all([
    get(`/api/v2/companies/${companyId}/branches`),
    get(`/api/v2/companies/${companyId}/my-permissions`),
  ]);
  setBranches(branchesRes.body.items || []);
  setPermissions(permsRes.body.permissions || {});
}

function renderBootError(err) {
  mount(app, h('div.qd-auth-stub', {}, h('h1', {}, 'قيد'), h('p', {}, err?.message || 'تعذّر الاتصال بالخادم.')));
}

function renderOnboardingStub() {
  mount(app, h('div.qd-auth-stub', {},
    h('h1', {}, 'قيد'),
    h('p', {}, 'لا شركة لحسابك بعد.'),
    h('p.qd-muted', {}, 'إنشاء الشركة الأولى يُستكمل في R6-0 T7.'),
    h('button.qd-link-btn', { type: 'button', on: { click: async () => { await post('/api/v2/auth/logout', {}).catch(() => {}); location.reload(); } } }, 'تسجيل الخروج'),
  ));
}

function tabButton(tab, activeTabKey) {
  return h(`button.qd-nav-item${tab.key === activeTabKey ? '.active' : ''}`, {
    on: { click: () => navigate(tab.sections[0].path) },
    'aria-current': tab.key === activeTabKey ? 'page' : null,
  }, icon(tab.icon), h('span', {}, tab.label));
}

function renderShell() {
  const state = getState();
  const visibleTabs = TABS.filter((t) => hasAny(t.permissions));
  const activeSection = TABS.flatMap((t) => t.sections).find((s) => s.path === currentPath());
  let activeTabKey = activeSection?.tab?.key;

  const sidebarEl = h('nav.qd-sidebar', { 'aria-label': 'التبويبات' });
  const bottomNavEl = h('nav.qd-bottom-nav', { 'aria-label': 'التبويبات' });
  const contentEl = h('main.qd-content', { id: 'qd-main' });

  function paintNav() {
    sidebarEl.replaceChildren(...visibleTabs.map((t) => tabButton(t, activeTabKey)));
    bottomNavEl.replaceChildren(...visibleTabs.slice(0, 5).map((t) => tabButton(t, activeTabKey)));
  }
  paintNav();

  const companySelect = h('select.qd-company-select', {
    on: {
      change: (e) => {
        selectCompany(e.target.value).then(() => { navigate('#/home'); renderShell(); });
      },
    },
  }, ...(state.me.companies || []).map((c) => h('option', { value: c.company_id, selected: c.company_id === state.companyId || null }, c.name)));

  const branchSelect = h('select.qd-branch-select', {
    on: { change: (e) => setBranch(e.target.value) },
  }, ...state.branches.map((b) => h('option', { value: b.id, selected: b.id === state.branchId || null }, b.name)));

  const themeToggle = h('button.qd-icon-btn', {
    title: 'الوضع الليلي',
    on: {
      click: () => {
        setTheme(getState().theme === 'dark' ? 'light' : 'dark');
        themeToggle.replaceChildren(icon(getState().theme === 'dark' ? 'sun' : 'moon'));
      },
    },
  }, icon(getState().theme === 'dark' ? 'sun' : 'moon'));

  const userMenu = h('div.qd-user-menu', {},
    h('button.qd-icon-btn', { title: 'حسابي', on: { click: () => navigate('#/account') } }, icon('user-circle')),
    h('span', {}, state.me.displayName),
    h('button.qd-icon-btn', {
      title: 'تسجيل الخروج',
      on: {
        click: async () => {
          try { await post('/api/v2/auth/logout', {}); } catch { /* يخرج محلياً مهما كان */ }
          location.reload();
        },
      },
    }, icon('log-out')),
  );

  const topbar = h('header.qd-topbar', {},
    h('div.qd-brand', {}, icon('landmark'), h('span', {}, 'قيد')),
    companySelect,
    branchSelect,
    h('div.qd-topbar-spacer'),
    themeToggle,
    userMenu,
  );

  mount(app, h('div.qd-shell', {}, topbar, sidebarEl, contentEl, bottomNavEl));

  mountRouter(contentEl, {
    onRouteChange: (section) => {
      const tabKey = section.tab?.key ?? null;
      if (tabKey !== activeTabKey) {
        activeTabKey = tabKey;
        paintNav();
      }
    },
  });
}

boot();
