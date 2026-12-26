// لوحة الأوامر والقفز السريع (Ctrl+K / Cmd+K) — الدفعة 3.
// تضم: آخر الشاشات المفتوحة + إجراءات سريعة (إقفال اليوم، شاشة الزبون، كشك السعر، تبديل المظهر، الاختصارات)
// + بحث فوري في الأقسام + بحث حي في الأصناف والعملاء والموردين حسب صلاحيات المستخدم فقط.
import { list } from '../api.js';
import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { flatSections } from '../nav.js';
import { getState, hasAny, setTheme } from '../state.js';
import { navigate } from '../router.js';
import { openDialog } from './dialog.js';
import { openDailyClose, canUseDailyClose } from './daily-close.js';
import { openShortcutsHelp } from './shortcuts-help.js';

function normAr(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();
}

function recentKey() {
  const { me, companyId } = getState();
  return `qayd.recent.v1:${me?.id || 'u'}:${companyId || 'c'}`;
}

function loadRecent() {
  try {
    const raw = localStorage.getItem(recentKey());
    const arr = JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr.slice(0, 5) : [];
  } catch {
    return [];
  }
}

export function recordRecentRoute(section) {
  if (!section?.path || section.path === '#/home') return;
  try {
    const prev = loadRecent().filter((r) => r.path !== section.path);
    prev.unshift({
      path: section.path,
      label: section.label || section.path,
      group: section.tab?.label || 'آخر الزيارات',
      icon: section.tab?.icon || 'clock',
    });
    localStorage.setItem(recentKey(), JSON.stringify(prev.slice(0, 5)));
  } catch { /* ignore storage quota errors */ }
}

function authorizedSections() {
  const items = flatSections()
    .filter((s) => hasAny(s.tab.permissions) && hasAny(s.permissions || s.tab.permissions))
    .map((s) => ({
      kind: 'section',
      label: s.label,
      group: s.tab.label,
      icon: s.tab.icon,
      path: s.path,
      hay: normAr(`${s.label} ${s.tab.label} ${s.path}`),
    }));
  items.push({
    kind: 'section',
    label: 'حسابي والأمان',
    group: 'الحساب',
    icon: 'user-circle',
    path: '#/account',
    hay: normAr('حسابي الامان كلمة المرور account'),
  });
  return items;
}

function buildQuickActions() {
  const actions = [];
  if (canUseDailyClose()) {
    actions.push({
      kind: 'action',
      label: 'مساعد إقفال اليوم (نهاية اليوم + ملخص واتساب)',
      group: 'إجراء سريع',
      icon: 'check-circle-2',
      hay: normAr('اقفال اليوم نهاية اليوم اغلاق ملخص واتساب daily close'),
      run: () => openDailyClose(),
    });
  }
  if (hasAny(['pos.sell', 'pos.view'])) {
    actions.push({
      kind: 'action',
      label: 'فتح شاشة الزبون (Customer Display)',
      group: 'نقطة البيع',
      icon: 'store',
      hay: normAr('شاشة الزبون عرض السلة customer display pos'),
      run: () => window.open(`${location.origin}${location.pathname}#/pos-display`, '_blank', 'noopener'),
    });
  }
  if (hasAny(['pos.sell', 'pos.view', 'catalog.view'])) {
    actions.push({
      kind: 'action',
      label: 'فتح كشك فحص السعر الذاتي (Price Kiosk)',
      group: 'نقطة البيع',
      icon: 'tag',
      hay: normAr('كشك فحص السعر الذاتي باركود سعر القطعة الصندوق price kiosk'),
      run: () => window.open(`${location.origin}${location.pathname}#/price-kiosk`, '_blank', 'noopener'),
    });
  }
  const isDark = getState().theme === 'dark';
  actions.push({
    kind: 'action',
    label: isDark ? 'التبديل إلى المظهر الفاتح' : 'التبديل إلى الوضع الليلي (الداكن)',
    group: 'المظهر',
    icon: isDark ? 'sun' : 'moon',
    hay: normAr('تبديل المظهر الوضع الليلي الداكن الفاتح theme dark light'),
    run: () => {
      const next = getState().theme === 'dark' ? 'light' : 'dark';
      setTheme(next);
      const btn = document.querySelector('.qd-topbar .qd-theme-btn');
      if (btn) btn.replaceChildren(icon(next === 'dark' ? 'sun' : 'moon'));
    },
  });
  actions.push({
    kind: 'action',
    label: 'دليل اختصارات لوحة المفاتيح (?)',
    group: 'مساعدة',
    icon: 'help-circle',
    hay: normAr('اختصارات لوحة المفاتيح مساعدة shortcuts help keyboard'),
    run: () => openShortcutsHelp(),
  });
  return actions;
}

// ذاكرة مؤقتة (60 ثانية) لقائمة العملاء والموردين لتسريع البحث الحي دون تكرار الطلبات.
let partiesCache = { uid: null, cid: null, ts: 0, items: [] };

export function clearQuickJumpCache() {
  partiesCache = { uid: null, cid: null, ts: 0, items: [] };
}

async function getCachedParties(cid) {
  const now = Date.now();
  const uid = getState().me?.id || null;
  if (partiesCache.uid === uid && partiesCache.cid === cid && now - partiesCache.ts < 60_000) return partiesCache.items;
  const res = await list(`/api/v2/companies/${cid}/parties`).catch(() => ({ items: [] }));
  partiesCache = { uid, cid, ts: now, items: res.items || [] };
  return partiesCache.items;
}

async function fetchLiveRecords(cid, rawQuery) {
  const q = rawQuery.trim();
  const nq = normAr(q);
  if (nq.length < 2 || !cid) return [];

  const tasks = [];
  if (hasAny(['catalog.view'])) {
    tasks.push(
      list(`/api/v2/companies/${cid}/items?q=${encodeURIComponent(q)}`).then((res) => (res.items || []).slice(0, 4).map((it) => ({
        kind: 'record',
        label: it.name || it.sku || 'صنف',
        sub: [it.sku, it.barcode].filter(Boolean).join(' · '),
        group: 'صنف',
        icon: 'package',
        path: '#/inventory/products',
      }))).catch(() => []),
    );
  }
  const canCust = hasAny(['customers.view', 'sales.view', 'reports.finance']);
  const canSup = hasAny(['procurement.view', 'procurement.manage_suppliers', 'reports.finance']);
  if (canCust || canSup) {
    tasks.push(
      getCachedParties(cid).then((parties) => {
        const out = [];
        for (const p of parties) {
          const hay = normAr(`${p.name || ''} ${p.phone || ''} ${p.code || ''}`);
          if (!hay.includes(nq)) continue;
          const roles = Array.isArray(p.roles) ? p.roles : [];
          const isCust = roles.includes('customer');
          const isSup = roles.includes('supplier');
          if (isCust && canCust) {
            out.push({
              kind: 'record',
              label: p.name,
              sub: p.phone || '',
              group: 'عميل',
              icon: 'users',
              path: '#/sales/customers',
            });
          } else if (isSup && canSup) {
            out.push({
              kind: 'record',
              label: p.name,
              sub: p.phone || '',
              group: 'مورد',
              icon: 'truck',
              path: '#/purchases/suppliers',
            });
          }
          if (out.length >= 4) break;
        }
        return out;
      }).catch(() => []),
    );
  }
  const chunks = await Promise.all(tasks);
  return chunks.flat();
}

let isOpen = false;

export function openQuickJump() {
  if (isOpen) return;
  isOpen = true;
  const allSections = authorizedSections();
  const validPaths = new Set(allSections.map((s) => s.path));
  const recent = loadRecent().filter((r) => validPaths.has(r.path)).map((r) => ({ ...r, kind: 'recent' }));
  const actions = buildQuickActions();
  const cid = getState().companyId;

  let query = '';
  let idx = 0;
  let liveRecords = [];
  let searching = false;
  let timer = null;
  let reqSeq = 0;

  openDialog((panel, close) => {
    const done = () => {
      if (timer) clearTimeout(timer);
      isOpen = false;
      close();
    };
    const listEl = h('div.qd-qj-list', { role: 'listbox', 'aria-label': 'نتائج الأوامر والبحث السريع' });

    function visibleGroups() {
      const q = normAr(query);
      const groups = [];
      if (!q) {
        if (recent.length) groups.push({ title: 'آخر الشاشات المفتوحة', items: recent });
        if (actions.length) groups.push({ title: 'إجراءات سريعة', items: actions });
        groups.push({ title: 'الشاشات والأقسام', items: allSections.slice(0, 8) });
        return groups;
      }
      const matchedActions = actions.filter((a) => a.hay.includes(q));
      if (matchedActions.length) groups.push({ title: 'إجراءات سريعة', items: matchedActions });
      const matchedSections = allSections.filter((s) => s.hay.includes(q)).slice(0, 8);
      if (matchedSections.length) groups.push({ title: 'الشاشات والأقسام', items: matchedSections });
      if (liveRecords.length) groups.push({ title: 'نتائج البحث الحي (أصناف / جهات)', items: liveRecords });
      return groups;
    }

    function flatRows() {
      return visibleGroups().flatMap((g) => g.items);
    }

    function go(item) {
      if (!item) return;
      done();
      if (typeof item.run === 'function') item.run();
      else if (item.path) navigate(item.path);
    }

    function paintList() {
      const groups = visibleGroups();
      const rows = groups.flatMap((g) => g.items);
      if (idx >= rows.length) idx = Math.max(0, rows.length - 1);
      if (!rows.length) {
        mount(listEl, h('div.qd-qj-empty.qd-muted', {}, searching ? 'جارٍ البحث في السجلات…' : 'لا توجد نتائج مطابقة لصلاحياتك.'));
        return;
      }
      const children = [];
      let cursor = 0;
      for (const grp of groups) {
        children.push(h('div.qd-qj-section-title', {}, grp.title));
        for (const it of grp.items) {
          const myIdx = cursor++;
          children.push(h(`button.qd-qj-item${myIdx === idx ? '.active' : ''}`, {
            type: 'button',
            role: 'option',
            'aria-selected': myIdx === idx ? 'true' : 'false',
            on: {
              mouseenter: () => { idx = myIdx; paintList(); },
              click: () => go(it),
            },
          },
          icon(it.icon || 'search', { size: 16 }),
          h('span.qd-qj-label', {},
            it.label,
            it.sub ? h('small.qd-qj-sub.qd-muted', {}, ` · ${it.sub}`) : null,
          ),
          h(`span.qd-qj-group${it.kind === 'action' ? '.is-action' : '.qd-muted'}`, {}, it.group)));
        }
      }
      if (searching) children.push(h('div.qd-qj-searching.qd-muted', {}, 'جارٍ البحث الحي في الأصناف والجهات…'));
      mount(listEl, children);
    }

    function scheduleLiveSearch(val) {
      if (timer) clearTimeout(timer);
      const trimmed = val.trim();
      if (normAr(trimmed).length < 2) {
        reqSeq += 1;
        liveRecords = [];
        searching = false;
        paintList();
        return;
      }
      searching = true;
      paintList();
      const seq = ++reqSeq;
      timer = setTimeout(async () => {
        const res = await fetchLiveRecords(cid, trimmed);
        if (seq !== reqSeq || !panel.isConnected) return;
        liveRecords = res;
        searching = false;
        paintList();
      }, 220);
    }

    const input = h('input.qd-qj-input', {
      type: 'search',
      placeholder: 'ابحث عن شاشة، إجراء سريع، صنف، عميل، أو مورد…',
      'aria-label': 'لوحة الأوامر والبحث السريع',
      on: {
        input: (e) => {
          query = e.target.value;
          idx = 0;
          paintList();
          scheduleLiveSearch(query);
        },
        keydown: (e) => {
          const rows = flatRows();
          if (e.key === 'ArrowDown') { e.preventDefault(); if (rows.length) { idx = (idx + 1) % rows.length; paintList(); } }
          else if (e.key === 'ArrowUp') { e.preventDefault(); if (rows.length) { idx = (idx - 1 + rows.length) % rows.length; paintList(); } }
          else if (e.key === 'Enter') { e.preventDefault(); go(rows[idx]); }
          else if (e.key === 'Escape') { e.preventDefault(); done(); }
        },
      },
    });

    panel.addEventListener('close', () => {
      if (timer) clearTimeout(timer);
      isOpen = false;
    });
    mount(panel, [
      h('div.qd-qj-head', {},
        h('h2', {}, 'لوحة الأوامر والبحث السريع'),
        h('span.qd-qj-kbd.qd-muted', { dir: 'ltr' }, 'Ctrl+K · ?'),
      ),
      input,
      listEl,
    ]);
    paintList();
    queueMicrotask(() => input.focus());
  }).finally(() => { if (timer) clearTimeout(timer); isOpen = false; });
}

let bound = false;
export function bindQuickJumpShortcut() {
  if (bound) return;
  bound = true;
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      if (!document.querySelector('.qd-shell')) return;
      e.preventDefault();
      openQuickJump();
    }
  });
}
