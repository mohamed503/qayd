// شجرة بلوحة مفاتيح (R6-0 T6): لدليل الحسابات والفئات. ↓/↑ تنقّل، Home/End أول/آخر، وفي RTL: ← يفتح/ينزل
// لابن، → يغلق/يصعد لأب (معكوسة في LTR)، Enter/Space يُفعِّل العقدة. لا style مباشرة: العمق بقطع فارغة.
import { h, mount } from '../dom.js';
import { icon } from '../icons.js';

/**
 * renderTree(container, roots, { getChildren(node), getLabel(node), getKey(node,i), getIcon(node), onActivate(node, depth),
 *   renderLabel(node, depth), isSelected(node), toggleOnActivate })
 * renderLabel يعيد عناصر بدل نص getLabel. expandAll يفتح كل الفروع (لنتائج البحث). toggleOnActivate=false (R6-1 T7): التفعيل يفتح الفرع ولا يغلقه،
 * والإغلاق بالسهم المرسوم أو لوحة المفاتيح.
 * يعيد {reload(), expandPath(keys)}: expandPath يفتح الفروع على مفاتيح getKey من الجذر حتى العقدة ويضع التركيز عليها.
 */
export function renderTree(container, roots, opts = {}) {
  const {
    getChildren = () => [], getLabel = (n) => String(n), getKey = (n, i) => n.id ?? i, getIcon, onActivate,
    renderLabel, isSelected, toggleOnActivate = true, expandAll = false,
  } = opts;
  const expanded = new Set();
  let focusKey = null;

  function flatten(nodes, depth, parentKey) {
    const out = [];
    nodes.forEach((node, i) => {
      const key = `${parentKey}/${getKey(node, i)}`;
      const children = getChildren(node) || [];
      const row = { node, depth, key, hasChildren: children.length > 0, isExpanded: expandAll || expanded.has(key) };
      out.push(row);
      if (row.hasChildren && row.isExpanded) out.push(...flatten(children, depth + 1, key));
    });
    return out;
  }

  function toggle(row) {
    expanded.has(row.key) ? expanded.delete(row.key) : expanded.add(row.key);
    paint();
  }

  function activate(row) {
    if (row.hasChildren && (toggleOnActivate || !row.isExpanded)) toggle(row);
    onActivate?.(row.node, row.depth);
  }

  function handleKey(e, rows, row) {
    const i = rows.findIndex((r) => r.key === row.key);
    // في صفحة RTL يتبادل السهمان (نمط WAI-ARIA للشجرة): ← يفتح/ينزل، → يغلق/يصعد، كما يشير السهم المرسوم.
    const rtl = getComputedStyle(container).direction === 'rtl';
    const openKey = rtl ? 'ArrowLeft' : 'ArrowRight';
    const closeKey = rtl ? 'ArrowRight' : 'ArrowLeft';
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      focusKey = rows[Math.min(i + 1, rows.length - 1)].key; paint();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      focusKey = rows[Math.max(i - 1, 0)].key; paint();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      focusKey = rows[e.key === 'Home' ? 0 : rows.length - 1].key; paint();
    } else if (e.key === openKey) {
      e.preventDefault();
      if (row.hasChildren && !row.isExpanded) { expanded.add(row.key); paint(); }
      else if (rows[i + 1] && rows[i + 1].depth > row.depth) { focusKey = rows[i + 1].key; paint(); }
    } else if (e.key === closeKey) {
      e.preventDefault();
      if (row.hasChildren && row.isExpanded) { expanded.delete(row.key); paint(); }
      else {
        for (let j = i - 1; j >= 0; j -= 1) { if (rows[j].depth < row.depth) { focusKey = rows[j].key; break; } }
        paint();
      }
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      activate(row);
    }
  }

  function paint() {
    const rows = flatten(roots, 0, '');
    if ((!focusKey || !rows.some((r) => r.key === focusKey)) && rows[0]) focusKey = rows[0].key;
    const els = rows.map((row) => h(`div.qd-tree-row${isSelected?.(row.node) ? '.qd-selected' : ''}`, {
      role: 'treeitem',
      'aria-selected': isSelected ? String(Boolean(isSelected(row.node))) : null,
      'aria-level': String(row.depth + 1),
      tabindex: row.key === focusKey ? '0' : '-1',
      'aria-expanded': row.hasChildren ? String(row.isExpanded) : null,
      on: {
        keydown: (e) => handleKey(e, rows, row),
        click: () => { focusKey = row.key; activate(row); },
        focus: () => { focusKey = row.key; },
      },
    },
      ...Array.from({ length: row.depth }, () => h('span.qd-tree-indent')),
      row.hasChildren
        ? h('span.qd-tree-twisty', { 'aria-hidden': 'true', on: { click: (e) => { e.stopPropagation(); focusKey = row.key; toggle(row); } } },
          icon(row.isExpanded ? 'chevron-down' : 'chevron-left', { size: 14 }))
        : h('span.qd-tree-spacer'),
      getIcon ? icon(getIcon(row.node), { size: 16 }) : null,
      ...(renderLabel ? [].concat(renderLabel(row.node, row.depth)) : [h('span', {}, getLabel(row.node))]),
    ));
    // يُفحص قبل mount: إعادة الرسم تحذف الصف المركَّز فيقع التركيز على body، فلو فُحص بعدها لضاع التركيز
    // بعد أول سهم (خطأ وُجد حياً في T6).
    const hadFocus = container.contains(document.activeElement);
    mount(container, h('div.qd-tree', { role: 'tree' }, ...els));
    const toFocus = container.querySelector('[tabindex="0"]');
    if (toFocus && hadFocus) toFocus.focus();
  }

  function expandPath(keys) {
    let path = '';
    keys.forEach((k) => { path = `${path}/${k}`; expanded.add(path); });
    focusKey = path;
    paint();
    const row = container.querySelector('[tabindex="0"]');
    row?.focus({ preventScroll: true });
    row?.scrollIntoView?.({ block: 'center' });
    return row;
  }

  paint();
  return { reload: paint, expandPath };
}
