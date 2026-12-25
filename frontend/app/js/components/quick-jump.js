// شريط القفز السريع (Ctrl+K / Cmd+K) — أسلوب ERPNext Awesome Bar / Odoo Command Palette.
// يبحث فورياً بالعربية أو المسار في الأقسام المصرّح بها للمستخدم فقط دون أي مكتبات خارجية.
import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { flatSections } from '../nav.js';
import { hasAny } from '../state.js';
import { navigate } from '../router.js';
import { openDialog } from './dialog.js';

function normAr(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .trim();
}

function authorizedItems() {
  const items = flatSections()
    .filter((s) => hasAny(s.tab.permissions) && hasAny(s.permissions || s.tab.permissions))
    .map((s) => ({
      label: s.label,
      group: s.tab.label,
      icon: s.tab.icon,
      path: s.path,
      hay: normAr(`${s.label} ${s.tab.label} ${s.path}`),
    }));
  items.push({
    label: 'حسابي والأمان',
    group: 'الحساب',
    icon: 'user-circle',
    path: '#/account',
    hay: normAr('حسابي الامان كلمة المرور account'),
  });
  return items;
}

let isOpen = false;

export function openQuickJump() {
  if (isOpen) return;
  isOpen = true;
  const all = authorizedItems();
  let query = '';
  let idx = 0;

  openDialog((panel, close) => {
    const done = () => { isOpen = false; close(); };
    const listEl = h('div.qd-qj-list', { role: 'listbox', 'aria-label': 'نتائج الانتقال السريع' });

    function filtered() {
      const q = normAr(query);
      if (!q) return all.slice(0, 12);
      return all.filter((it) => it.hay.includes(q)).slice(0, 12);
    }

    function go(item) {
      if (!item) return;
      done();
      navigate(item.path);
    }

    function paintList() {
      const rows = filtered();
      if (idx >= rows.length) idx = Math.max(0, rows.length - 1);
      if (!rows.length) {
        mount(listEl, h('div.qd-qj-empty.qd-muted', {}, 'لا يوجد قسم مطابق لصلاحياتك.'));
        return;
      }
      mount(listEl, rows.map((it, i) => h(`button.qd-qj-item${i === idx ? '.active' : ''}`, {
        type: 'button',
        role: 'option',
        'aria-selected': i === idx ? 'true' : 'false',
        on: {
          mouseenter: () => { idx = i; paintList(); },
          click: () => go(it),
        },
      },
      icon(it.icon, { size: 16 }),
      h('span.qd-qj-label', {}, it.label),
      h('span.qd-qj-group.qd-muted', {}, it.group))));
    }

    const input = h('input.qd-qj-input', {
      type: 'search',
      placeholder: 'ابحث عن أي شاشة أو قسم… (مثل: قيود، أصناف، كاشير، تقارير)',
      'aria-label': 'انتقال سريع',
      on: {
        input: (e) => { query = e.target.value; idx = 0; paintList(); },
        keydown: (e) => {
          const rows = filtered();
          if (e.key === 'ArrowDown') { e.preventDefault(); if (rows.length) { idx = (idx + 1) % rows.length; paintList(); } }
          else if (e.key === 'ArrowUp') { e.preventDefault(); if (rows.length) { idx = (idx - 1 + rows.length) % rows.length; paintList(); } }
          else if (e.key === 'Enter') { e.preventDefault(); go(rows[idx]); }
        },
      },
    });

    panel.addEventListener('close', () => { isOpen = false; });
    mount(panel, [
      h('div.qd-qj-head', {}, h('h2', {}, 'انتقال سريع'), h('span.qd-qj-kbd.qd-muted', { dir: 'ltr' }, 'Ctrl+K')),
      input,
      listEl,
    ]);
    paintList();
    queueMicrotask(() => input.focus());
  }, { onClose: () => { isOpen = false; } });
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
