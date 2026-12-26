// دليل اختصارات لوحة المفاتيح التفاعلي (?) — الدفعة 3.
import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { openDialog } from './dialog.js';

const GROUPS = [
  {
    title: 'التنقل والأوامر السريعة',
    items: [
      { keys: 'Ctrl + K', desc: 'فتح لوحة الأوامر والبحث الحي في الشاشات والأصناف والعملاء' },
      { keys: '?', desc: 'فتح دليل اختصارات لوحة المفاتيح من أي شاشة' },
      { keys: 'Esc', desc: 'إغلاق النافذة أو اللوحة المفتوحة حالياً' },
      { keys: '↑ / ↓', desc: 'التنقل السريع بين نتائج البحث والأوامر' },
      { keys: 'Enter', desc: 'فتح النتيجة المحدّدة فوراً' },
    ],
  },
  {
    title: 'نقطة البيع والكاشير (POS)',
    items: [
      { keys: 'باركود', desc: 'امسح أي باركود مباشرة لإضافته للسلة أو فحص سعره في الكشك' },
      { keys: 'F2', desc: 'التركيز السريع على خانة البحث والباركود' },
      { keys: 'F4', desc: 'تعليق الفاتورة الحالية أو استرجاع فاتورة معلّقة' },
      { keys: 'F9 / Enter', desc: 'فتح شاشة الدفع وتأكيد التحصيل السريع' },
    ],
  },
];

let isOpen = false;

export function openShortcutsHelp() {
  if (isOpen) return;
  isOpen = true;
  openDialog((panel, close) => {
    const done = () => { isOpen = false; close(); };
    panel.addEventListener('close', () => { isOpen = false; });
    mount(panel, [
      h('div.qd-dc-head', {},
        h('div', {},
          h('h2', {}, 'اختصارات لوحة المفاتيح'),
          h('p.qd-muted', {}, 'اختصارات سريعة لتسريع العمل اليومي في قيد.'),
        ),
        h('button.qd-icon-btn', { type: 'button', title: 'إغلاق', 'aria-label': 'إغلاق', on: { click: done } }, icon('x', { size: 18 })),
      ),
      h('div.qd-kbd-groups', {}, ...GROUPS.map((g) => h('div.qd-kbd-group', {},
        h('h3.qd-kbd-group-title', {}, g.title),
        h('div.qd-kbd-list', {}, ...g.items.map((it) => h('div.qd-kbd-row', {},
          h('span', {}, it.desc),
          h('kbd.qd-kbd-key', { dir: 'ltr' }, it.keys),
        ))),
      ))),
    ]);
  }).finally(() => { isOpen = false; });
}

let bound = false;

export function bindShortcutsHelp() {
  if (bound) return;
  bound = true;
  document.addEventListener('keydown', (e) => {
    if ((e.key !== '?' && e.key !== '؟') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!document.querySelector('.qd-shell')) return;
    const tag = (e.target?.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;
    if (document.querySelector('dialog[open]')) return;
    e.preventDefault();
    openShortcutsHelp();
  });
}
