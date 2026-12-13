// المخزون ← شجرة الفئات (R6-1 T7، حسب النموذج الموافَق عليه qayd-r6-1/category-tree.html، بثلاثة أرقام لكل مستوى).
// فئة رئيسية من زر الرأس، وفرعية تحت المختارة حتى المستوى الثالث، لصاحب catalog.manage. بلا خانة رقم:
// الخادم يعطي الرقم التالي تحت الأب، والنتيجة مرجع فقط فيُقرأ الرقم بإعادة تحميل الشجرة.
import { h, mount } from '../dom.js';
import { command } from '../api.js';
import { getState, hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { renderTree } from '../components/tree.js';
import { emptyState } from '../components/empty.js';
import { openDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox, fieldErrorFor, unknownOutcomeNotice } from '../components/form.js';
import { icon } from '../icons.js';
import { buildTree, filterTree, loadAll } from './accounts.js';

const MAX_LEVEL = 4; // R6-2B: أربعة مستويات بثلاثة أرقام لكل مستوى (002001001001)
const kidsLabel = (n) => (n === 1 ? 'فئة واحدة' : n === 2 ? 'فئتان' : n <= 10 ? `${n} فئات` : `${n} فئة`);

registerPage('categories', (container) => {
  const companyId = getState().companyId;
  const path = `/api/v2/companies/${companyId}/categories`;
  const canManage = hasAny(['catalog.manage']);
  let byId = new Map();
  let roots = [];
  let selectedId = null;
  let query = '';
  let tree = null;

  const count = h('span.qd-muted');
  const searchBox = h('input.qd-search-input', { type: 'search', placeholder: 'ابحث بالاسم أو الرقم', autocomplete: 'off', 'aria-label': 'بحث في الفئات' });
  const treeBox = h('section.qd-card.qd-coa-tree', { 'aria-label': 'شجرة الفئات' }, h('div.qd-loading', {}, 'تحميل...'));
  const detail = h('aside.qd-card.qd-coa-detail', { 'aria-live': 'polite' });
  const fab = h('button.qd-btn-primary.qd-coa-fab', { type: 'button', on: { click: () => openAdd(byId.get(selectedId)) } });
  fab.hidden = true;
  const addRoot = canManage ? h('button.qd-btn-primary', { type: 'button', on: { click: () => openAdd(null) } }, '+ فئة رئيسية') : null;

  mount(container, h('div.qd-page', {},
    h('div.qd-coa-head', {}, h('h1', {}, 'شجرة الفئات'), count, addRoot,
      h('label.qd-search.qd-coa-search', {}, icon('search', { size: 16 }), searchBox)),
    h('div.qd-coa-grid', {}, treeBox, detail),
    fab,
  ));

  const ancestors = (node) => { const out = []; let x = node; while (x) { out.unshift(x); x = byId.get(x.parent_id); } return out; };
  const canAddUnder = (node) => canManage && Boolean(node) && node.status === 'active' && node.depth < MAX_LEVEL;

  function rowLabel(node) {
    return [
      h('span.qd-coa-code', { dir: 'ltr' }, node.code),
      h('span.qd-coa-name', {}, node.name),
      node.children.length ? h('span.qd-chip', {}, kidsLabel(node.children.length)) : null,
      node.status === 'active' ? null : h('span.qd-chip.qd-chip-danger', {}, 'موقوفة'),
    ];
  }

  function paintTree() {
    const shown = filterTree(roots, query);
    if (!shown.length) {
      tree = null;
      mount(treeBox, query.trim() ? emptyState({ icon: 'search', title: 'لا نتائج' }) : emptyState({ icon: 'layers', title: 'لا فئات بعد' }));
      return;
    }
    tree = renderTree(treeBox, shown, {
      getChildren: (c) => c.children,
      getKey: (c) => c.id,
      renderLabel: rowLabel,
      isSelected: (c) => c.id === selectedId,
      toggleOnActivate: false,
      expandAll: Boolean(query.trim()),
      onActivate: (c) => { selectedId = c.id; tree.reload(); paintDetail(); },
    });
  }

  function fact(label, value, ltr) {
    return h('div.qd-coa-fact', {}, h('span.qd-muted', {}, label), h('b', ltr ? { dir: 'ltr' } : {}, value));
  }

  function paintDetail() {
    const c = byId.get(selectedId);
    fab.hidden = !canAddUnder(c);
    if (!c) { mount(detail, h('p.qd-muted', {}, 'اختر فئة من الشجرة لترى تفاصيلها.')); return; }
    fab.textContent = `+ فرعية تحت «${c.name}»`;
    const chain = ancestors(c).slice(0, -1).map((x) => x.name).join(' ‹ ') || 'فئة رئيسية';
    const reason = !canManage ? 'لا تملك صلاحية إضافة فئات.'
      : c.status !== 'active' ? 'الفئة موقوفة، لا تُضاف تحتها فئات.' : 'المستوى الثالث هو الأخير.';
    mount(detail, [
      h('span.qd-muted', {}, 'الفئة المختارة'),
      h('h2', {}, c.name),
      h('p.qd-muted.qd-coa-crumbs', {}, chain),
      h('div.qd-coa-facts', {},
        fact('الرقم', c.code, true),
        fact('المستوى', `${c.depth} من ${MAX_LEVEL}`),
        fact('الفئات تحتها', String(c.children.length)),
        fact('الحالة', c.status === 'active' ? 'نشطة' : 'موقوفة'),
      ),
      canAddUnder(c)
        ? [h('button.qd-btn-primary.qd-btn-block', { type: 'button', on: { click: () => openAdd(c) } }, `+ إضافة فئة فرعية تحت «${c.name}»`),
          h('p.qd-muted.qd-coa-hint', {}, 'الرقم يُعطى تلقائياً عند الحفظ.')]
        : h('p.qd-muted', {}, reason),
    ]);
  }

  async function load() {
    const items = await loadAll(path);
    byId = new Map();
    roots = buildTree(items);
    const index = (nodes) => nodes.forEach((n) => { byId.set(n.id, n); index(n.children); });
    index(roots);
    count.textContent = `${items.length} فئة`;
  }

  async function afterAdd(id) {
    await load();
    const added = byId.get(id);
    query = ''; searchBox.value = '';
    selectedId = id;
    paintTree();
    paintDetail();
    if (!added) return;
    tree?.expandPath(ancestors(added).map((x) => x.id))?.classList.add('qd-flash');
    toast(`أُضيفت برقم ${added.code}`, { kind: 'success' });
  }

  function openAdd(parent) {
    if (!canManage || (parent && !canAddUnder(parent))) return;
    openDialog((panel, close) => {
      let busy = false;
      const name = h('input', { autocomplete: 'off', placeholder: 'مثلاً: قمصان', required: true, 'aria-describedby': 'cat-name-err' });
      const nameErr = h('span.qd-field-error#cat-name-err', { role: 'alert' });
      const status = h('div');
      const save = h('button.qd-btn-primary', { type: 'submit' }, 'حفظ');
      name.addEventListener('input', () => { nameErr.textContent = ''; });
      const fail = (err) => {
        const field = fieldErrorFor(err, 'name');
        if (field) { nameErr.textContent = field; name.focus(); mount(status, []); } else mount(status, errorBox(err.message));
      };
      const done = (result) => close(result?.result?.id);

      async function submit(e) {
        e.preventDefault();
        if (busy) return;
        const value = name.value.trim();
        if (!value) { nameErr.textContent = 'اكتب اسم الفئة'; name.focus(); return; }
        const payload = parent ? { name: value, parent: parent.id } : { name: value };
        busy = true; save.disabled = true; mount(status, []);
        const r = await command(`/api/v2/companies/${companyId}/commands/catalog.create_category`, payload, { intent: `catalog.create_category:${parent?.id ?? 'root'}` });
        busy = false; save.disabled = false;
        if (r.ok) done(r.result);
        else if (r.unknown) mount(status, unknownOutcomeNotice(r.retry, { onSuccess: done, onError: fail }));
        else fail(r.error);
      }

      mount(panel, h('form.qd-coa-form', { novalidate: true, on: { submit } },
        h('h2', {}, parent ? 'فئة فرعية جديدة' : 'فئة رئيسية جديدة'),
        parent ? h('p.qd-muted', {}, h('span', { dir: 'ltr' }, parent.code), ` · تحت: ${parent.name}`) : h('p.qd-muted', {}, 'في المستوى الأول من الشجرة'),
        h('label', {}, 'اسم الفئة', name, nameErr),
        h('p.qd-form-notice.qd-coa-numnote', {}, icon('key', { size: 16 }), 'الرقم يُعطى تلقائياً عند الحفظ، بالتسلسل وبلا فجوات.'),
        status,
        h('div.qd-modal-actions', {},
          h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'),
          save),
      ));
      requestAnimationFrame(() => name.focus());
    }).then((id) => { if (id) afterAdd(id).catch((err) => toast(err.message, { kind: 'error' })); });
  }

  searchBox.addEventListener('input', () => { query = searchBox.value; paintTree(); });

  load().then(() => { paintTree(); paintDetail(); }).catch((err) => {
    mount(treeBox, emptyState({ icon: 'alert-triangle', title: 'تعذّر التحميل', message: err.message }));
  });
});
