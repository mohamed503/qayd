// حالة التطبيق: المستخدم، الشركة، الفرع، الصلاحيات، النمط. تخزين الفرع والنمط في localStorage.
const listeners = new Set();
const state = {
  me: null,
  companyId: null,
  branchId: null,
  branches: [],
  permissions: {},
  theme: (localStorage.getItem('qayd.theme') === 'dark') ? 'dark' : 'light',
};

export function getState() {
  return state;
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify() {
  for (const fn of listeners) fn(state);
}

export function setMe(me) {
  state.me = me;
  notify();
}

export function setCompany(companyId) {
  state.companyId = companyId;
  state.branchId = companyId ? (localStorage.getItem(`qayd.branch.${companyId}`) || null) : null;
  state.branches = [];
  state.permissions = {};
  notify();
}

export function setBranches(branches) {
  state.branches = branches || [];
  if (state.branchId && !branches.some((b) => b.id === state.branchId)) state.branchId = null;
  if (!state.branchId && branches && branches.length) {
    const def = branches.find((b) => b.is_default) || branches[0];
    state.branchId = def.id;
  }
  if (state.companyId && state.branchId) localStorage.setItem(`qayd.branch.${state.companyId}`, state.branchId);
  notify();
}

export function setBranch(branchId) {
  state.branchId = branchId;
  if (state.companyId) localStorage.setItem(`qayd.branch.${state.companyId}`, branchId || '');
  notify();
}

export function setPermissions(permissions) {
  state.permissions = permissions || {};
  notify();
}

/** صلاحية واحدة تكفي؛ قائمة فارغة أو غير مُعطاة = بلا قيد (عضوية فقط). */
export function hasAny(keys) {
  if (!keys || keys.length === 0) return true;
  return keys.some((k) => Object.hasOwn(state.permissions, k) && state.permissions[k] !== null);
}

export function setTheme(theme) {
  state.theme = theme === 'dark' ? 'dark' : 'light';
  localStorage.setItem('qayd.theme', state.theme);
  document.documentElement.classList.toggle('dark', state.theme === 'dark');
  notify();
}
