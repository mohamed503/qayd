// المحاسبة ← دليل الحسابات (R6-0 T7، والإضافة في R6-1 T7 حسب النموذج الموافَق عليه qayd-r6-1/chart-of-accounts.html).
// الشجرة تحتاج كل الحسابات لربط الآباء بالأبناء، فتُقرأ كل صفحات /accounts (100 لكل صفحة) قبل الرسم.
// الإضافة: بلا خانة رقم؛ الخادم يعطي الرقم التالي تحت الأب، والنتيجة مرجع فقط فيُقرأ الرقم بإعادة تحميل الدليل.
// R6-3 الجزء أ: تعديل الاسم، والإيقاف والتفعيل بسبب، والبُعد الإلزامي للحساب الترحيلي. على الجوال تفتح التفاصيل
// في ورقة من الأسفل عند النقر على الحساب (كنافذة الإضافة في R6-1)، وعلى الشاشات الأعرض تبقى في العمود الجانبي.
import { h, mount } from '../dom.js';
import { list, command } from '../api.js';
import { getState, hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { renderTree } from '../components/tree.js';
import { emptyState } from '../components/empty.js';
import { openDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox, fieldErrorFor, unknownOutcomeNotice } from '../components/form.js';
import { icon } from '../icons.js';
import { accountTypeLabel, statusLabel, accountingError } from '../labels.js';
import { reasonDialog } from '../components/doc-lines.js';

const MAX_PAGES = 50; // 5000 حساب: سقف أمان ضد حلقة لا تنتهي، أكبر بكثير من أي دليل حقيقي
const MAX_LEVEL = 4; // عروض الأرقام 1،1،2،3: المستوى الرابع آخر مستوى
const TERM = { current: 'متداول', non_current: 'غير متداول' };
const CURRENCIES = ['USD', 'EUR', 'GBP', 'TND', 'EGP', 'TRY', 'AED', 'SAR'];
const CONTROL = { treasury: 'رقابي: خزائن', receivable: 'رقابي: ذمم مدينة', payable: 'رقابي: ذمم دائنة', inventory: 'رقابي: مخزون', custody: 'رقابي: عهدة' };
const isPhone = () => window.matchMedia('(max-width: 768px)').matches;

export async function loadAll(path) {
  const items = [];
  let after = null;
  for (let i = 0; i < MAX_PAGES; i += 1) {
    const page = await list(path, { after });
    items.push(...page.items);
    if (!page.next) return items;
    after = page.next;
  }
  return items;
}

/** يبني جذوراً بأبنائها من parent_id، مرتبة بالرمز. حساب أبوه غير موجود يُعامل كجذر بدل أن يضيع. */
export function buildTree(accounts) {
  const byId = new Map(accounts.map((a) => [a.id, { ...a, children: [] }]));
  const roots = [];
  for (const node of byId.values()) {
    const parent = node.parent_id ? byId.get(node.parent_id) : null;
    (parent ? parent.children : roots).push(node);
  }
  const sort = (list2) => { list2.sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true })); list2.forEach((n) => sort(n.children)); };
  sort(roots);
  return roots;
}

/** نسخة من الشجرة فيها ما يطابق البحث (بالاسم، أو ببداية الرقم) وآباؤه فقط. */
export function filterTree(roots, query) {
  const q = query.trim();
  if (!q) return roots;
  const walk = (nodes) => nodes.flatMap((n) => {
    const kids = walk(n.children);
    return n.name.includes(q) || n.code.startsWith(q) || kids.length ? [{ ...n, children: kids }] : [];
  });
  return walk(roots);
}

registerPage('accounts', (container) => {
  const companyId = getState().companyId;
  const path = `/api/v2/companies/${companyId}/accounts`;
  const canManage = hasAny(['coa.manage']);
  let byId = new Map();
  let roots = [];
  let selectedId = null;
  let query = '';
  let tree = null;
  let rules = new Map(); // معرّف الحساب ← أبعاده الإلزامية
  let dimensions = [];

  const count = h('span.qd-muted');
  const searchBox = h('input.qd-search-input', { type: 'search', placeholder: 'ابحث بالاسم أو الرقم', autocomplete: 'off', 'aria-label': 'بحث في الدليل' });
  const treeBox = h('section.qd-card.qd-coa-tree', { 'aria-label': 'دليل الحسابات' }, h('div.qd-loading', {}, 'تحميل...'));
  const detail = h('aside.qd-card.qd-coa-detail', { 'aria-live': 'polite' });
  const fab = h('button.qd-btn-primary.qd-coa-fab.qd-acc-fab', { type: 'button', on: { click: () => openAdd(byId.get(selectedId)) } });
  fab.hidden = true;

  mount(container, h('div.qd-page', {},
    h('div.qd-coa-head', {}, h('h1', {}, 'دليل الحسابات'), count,
      h('label.qd-search.qd-coa-search', {}, icon('search', { size: 16 }), searchBox)),
    h('div.qd-coa-grid', {}, treeBox, detail),
    fab,
  ));

  const ancestors = (node) => { const out = []; let x = node; while (x) { out.unshift(x); x = byId.get(x.parent_id); } return out; };
  const levelOf = (node) => ancestors(node).length;
  const canAdd = (node) => canManage && Boolean(node) && !node.is_posting && node.status === 'active' && levelOf(node) < MAX_LEVEL;

  function rowLabel(node, depth) {
    return [
      h('span.qd-coa-code', { dir: 'ltr' }, node.code),
      h('span.qd-coa-name', {}, node.name),
      depth === 1 && node.term ? h(`span.qd-chip.qd-chip-${node.term === 'current' ? 'info' : 'warn'}`, {}, TERM[node.term]) : null,
      node.is_posting ? null : h('span.qd-chip', {}, 'تجميعي'),
      node.status === 'active' ? null : h('span.qd-chip.qd-chip-danger', {}, statusLabel(node.status)),
      node.control_kind ? h('span.qd-chip.qd-chip-info', {}, 'رقابي') : null,
    ];
  }

  function paintTree() {
    const shown = filterTree(roots, query);
    if (!shown.length) { tree = null; mount(treeBox, emptyState({ icon: 'search', title: 'لا نتائج' })); return; }
    tree = renderTree(treeBox, shown, {
      getChildren: (a) => a.children,
      getKey: (a) => a.id,
      renderLabel: rowLabel,
      isSelected: (a) => a.id === selectedId,
      toggleOnActivate: false,
      expandAll: Boolean(query.trim()),
      onActivate: (a) => { selectedId = a.id; tree.reload(); paintDetail(); if (isPhone()) openSheet(a); },
    });
  }

  function fact(label, value, ltr) {
    return h('div.qd-coa-fact', {}, h('span.qd-muted', {}, label), h('b', ltr ? { dir: 'ltr' } : {}, value));
  }

  function paintDetail() {
    const a = byId.get(selectedId);
    fab.hidden = !canAdd(a);
    if (!a) { mount(detail, h('p.qd-muted', {}, 'اختر حساباً من الشجرة لترى تفاصيله.')); return; }
    fab.textContent = `+ إضافة تحت «${a.name}»`;
    mount(detail, detailContent(a, (go) => go()));
  }

  /** محتوى التفاصيل: في العمود الجانبي، أو في ورقة الجوال. run(go) ينفّذ go فوراً في العمود الجانبي، وفي الورقة
   *  يُغلقها أولاً ثم ينفّذ go بعد انتهاء الإغلاق فعلاً، فلا تجتمع نافذتان مفتوحتان (R6-3). */
  function detailContent(a, run) {
    const chain = ancestors(a).slice(0, -1).map((x) => x.name).join(' ‹ ') || 'المستوى الأول';
    const reason = !canManage ? 'لا تملك صلاحية إضافة حسابات.'
      : a.is_posting ? 'هذا حساب ترحيلي، لا تُضاف تحته حسابات.'
        : a.status !== 'active' ? 'الحساب موقوف، لا تُضاف تحته حسابات.'
          : 'المستوى الرابع هو الأخير.';
    const required = rules.get(a.id) || [];
    const btn = (label, fn, cls = 'qd-btn-secondary') => h(`button.${cls}`, { type: 'button', on: { click: () => run(() => fn(a)) } }, label);
    return [
      h('span.qd-muted', {}, 'الحساب المختار'),
      h('h2', {}, a.name),
      h('p.qd-muted.qd-coa-crumbs', {}, chain),
      h('div.qd-coa-facts', {},
        fact('الرقم', a.code, true),
        fact('النوع', a.is_posting ? 'ترحيلي' : 'تجميعي'),
        fact('المستوى', `${levelOf(a)} من ${MAX_LEVEL}`),
        fact('التصنيف', a.term ? TERM[a.term] : accountTypeLabel(a.type)),
        fact('الحالة', statusLabel(a.status)),
        a.control_kind ? fact('القيد اليدوي', CONTROL[a.control_kind] || 'رقابي') : null,
      ),
      a.is_posting ? h('div.qd-coa-dims', {}, h('span.qd-muted', {}, 'أبعاد إلزامية: '),
        required.length ? required.map((d) => h('span.qd-chip.qd-chip-info', {}, d.name,
          // R6-3: إلغاء الإلزام بسبب، لبُعد أُضيف بالخطأ
          canManage ? h('button.qd-chip-x', { type: 'button', 'aria-label': `إلغاء إلزام «${d.name}»`, on: { click: () => run(() => releaseDimension(a, d)) } }, '✕') : null))
          : h('span.qd-muted', {}, 'لا شيء')) : null,
      canAdd(a)
        ? [btn(`+ إضافة حساب تحت «${a.name}»`, openAdd, 'qd-btn-primary.qd-btn-block'),
          h('p.qd-muted.qd-coa-hint', {}, 'الرقم يُعطى تلقائياً عند الحفظ.')]
        : h('p.qd-muted', {}, reason),
      canManage ? h('div.qd-coa-actions', {},
        btn('تعديل الاسم', openRename),
        btn(a.status === 'active' ? 'إيقاف الحساب' : 'تفعيل الحساب', toggleStatus, a.status === 'active' ? 'qd-btn-danger' : 'qd-btn-secondary'),
        a.is_posting ? btn('+ بُعد إلزامي', openRequire) : null) : null,
    ];
  }

  function openSheet(a) {
    // الإجراء المختار يُعاد من وعد الورقة، فيُنفَّذ بعد إغلاقها لا قبله
    openDialog((panel, close) => {
      mount(panel, h('div.qd-coa-sheet', {}, detailContent(a, (go) => close(go)),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إغلاق'))));
    }).then((go) => { if (typeof go === 'function') go(); });
  }

  async function act(type, payload, expected, ok) {
    const r = await command(`/api/v2/companies/${companyId}/commands/${type}`, payload, { intent: `${type}:${payload.account}`, expectedVersion: expected });
    if (r.ok) { toast(ok, { kind: 'success' }); await refresh(); return true; }
    toast(r.unknown ? 'لم تتأكد النتيجة. أعد تحميل الدليل قبل الإعادة.' : accountingError(r.error), { kind: 'error' });
    return false;
  }

  async function refresh() {
    await load();
    paintTree();
    paintDetail();
  }

  function openRename(a) {
    openDialog((panel, close) => {
      const name = h('input', { value: a.name, maxlength: 120, autocomplete: 'off', 'aria-label': 'الاسم الجديد' });
      const why = h('input', { maxlength: 300, placeholder: 'سبب التعديل (اختياري)', 'aria-label': 'سبب التعديل' });
      const save = h('button.qd-btn-primary', { type: 'submit', disabled: true }, 'حفظ');
      // الزر يتفعّل مع الكتابة نفسها (input)، لا عند مغادرة الحقل
      name.addEventListener('input', () => { save.disabled = !name.value.trim() || name.value.trim() === a.name; });
      mount(panel, h('form', { on: { submit: async (e) => {
        e.preventDefault();
        save.disabled = true;
        const payload = { account: a.id, name: name.value.trim(), ...(why.value.trim().length >= 3 ? { reason: why.value.trim() } : {}) };
        if (await act('accounts.update', payload, a.version, 'عُدّل اسم الحساب.')) close(true); else save.disabled = false;
      } } }, h('h2', {}, 'تعديل اسم الحساب'), h('p.qd-muted', {}, h('span', { dir: 'ltr' }, a.code), ' · الرقم لا يتغير.'),
      h('label', {}, 'الاسم', name), h('label', {}, 'السبب', why),
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(false) } }, 'إلغاء'), save)));
      requestAnimationFrame(() => name.focus());
    });
  }

  async function toggleStatus(a) {
    const off = a.status === 'active';
    const why = await reasonDialog({ title: off ? `إيقاف «${a.name}»` : `تفعيل «${a.name}»`,
      message: off ? 'الحساب الموقوف لا يُقيَّد عليه، ويبقى رصيده وقيوده كما هي.' : 'يعود الحساب متاحاً للقيود.',
      confirmLabel: off ? 'إيقاف' : 'تفعيل', danger: off });
    if (why === undefined) return;
    await act('accounts.set_status', { account: a.id, status: off ? 'inactive' : 'active', reason: why }, a.version, off ? 'أُوقف الحساب.' : 'فُعّل الحساب.');
  }

  function openRequire(a) {
    const have = new Set((rules.get(a.id) || []).map((d) => d.id));
    const options = dimensions.filter((d) => d.status === 'active' && !have.has(d.id));
    openDialog((panel, close) => {
      if (!options.length) {
        mount(panel, [h('h2', {}, 'بُعد إلزامي'), h('p.qd-muted', {}, have.size ? 'كل الأبعاد المعرّفة إلزامية على هذا الحساب.' : 'لا أبعاد معرّفة بعد. عرّفها من «مراكز التكلفة والأبعاد».'),
          h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(false) } }, 'إغلاق'))]);
        return;
      }
      const pick = h('select', { 'aria-label': 'البُعد' }, ...options.map((d) => h('option', { value: d.key }, d.name)));
      mount(panel, [h('h2', {}, `بُعد إلزامي على «${a.name}»`),
        h('p.qd-muted', {}, 'كل قيد على هذا الحساب يجب أن يحدد قيمة لهذا البُعد. يمكن إلغاء الإلزام لاحقاً بسبب من بطاقة الحساب.'),
        h('label', {}, 'البُعد', pick),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(false) } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
            if (await act('accounts.require_dimension', { account: a.id, dimension: pick.value }, undefined, 'أصبح البُعد إلزامياً على الحساب.')) close(true);
          } } }, 'إضافة'))]);
    });
  }

  async function releaseDimension(a, d) {
    const why = await reasonDialog({ title: `إلغاء إلزام «${d.name}» على «${a.name}»`,
      message: 'لا تُطلب قيمة لهذا البُعد في القيود الجديدة على الحساب. القيود السابقة تبقى كما هي، والسبب يُسجَّل في التدقيق.',
      confirmLabel: 'إلغاء الإلزام', danger: true });
    if (why === undefined) return;
    await act('accounts.release_dimension', { account: a.id, dimension: d.key, reason: why }, undefined, 'أُلغي إلزام البُعد على الحساب.');
  }

  async function load() {
    // تُجلب في كل تحميل: الدليل وقواعد الأبعاد والأبعاد معاً، بلا نسخة محفوظة من فتح سابق
    const base = `/api/v2/companies/${companyId}`;
    const [accounts, ruleRows, dims] = await Promise.all([loadAll(path), loadAll(`${base}/dimension-rules`).catch(() => []), loadAll(`${base}/dimensions`).catch(() => [])]);
    rules = new Map(ruleRows.map((r) => [r.id, r.dimensions || []]));
    dimensions = dims;
    byId = new Map();
    roots = buildTree(accounts);
    const index = (nodes) => nodes.forEach((n) => { byId.set(n.id, n); index(n.children); });
    index(roots);
    count.textContent = `${accounts.length} حساباً`;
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
    toast(`أُضيف برقم ${added.code}`, { kind: 'success' });
  }

  function openAdd(parent) {
    if (!canAdd(parent)) return;
    const lastLevel = levelOf(parent) === MAX_LEVEL - 1; // الابن في المستوى الرابع: ترحيلي دائماً
    const needsTerm = !parent.parent_id && (parent.type === 'asset' || parent.type === 'liability');
    openDialog((panel, close) => {
      let busy = false;
      const name = h('input', { autocomplete: 'off', placeholder: 'مثلاً: صندوق فرع بنغازي', required: true, 'aria-describedby': 'coa-name-err' });
      const nameErr = h('span.qd-field-error#coa-name-err', { role: 'alert' });
      const posting = h('input', { type: 'radio', name: 'coa-kind', value: 'posting', checked: true });
      const summary = h('input', { type: 'radio', name: 'coa-kind', value: 'summary', disabled: lastLevel });
      const current = h('input', { type: 'radio', name: 'coa-term', value: 'current', checked: true });
      const nonCurrent = h('input', { type: 'radio', name: 'coa-term', value: 'non_current' });
      const currency = h('select', {}, h('option', { value: '' }, 'عملة الشركة'), ...CURRENCIES.map((c) => h('option', { value: c }, c)));
      const status = h('div');
      const save = h('button.qd-btn-primary', { type: 'submit' }, 'حفظ');
      const sync = () => { currency.disabled = summary.checked; if (summary.checked) currency.value = ''; };
      summary.addEventListener('change', sync);
      posting.addEventListener('change', sync);
      name.addEventListener('input', () => { nameErr.textContent = ''; });

      const option = (input, title, sub) => h('label.qd-coa-option', {}, h('span', {}, input, title), h('small.qd-muted', {}, sub));
      const fail = (err) => {
        const field = fieldErrorFor(err, 'name');
        if (field) { nameErr.textContent = field; name.focus(); mount(status, []); } else mount(status, errorBox(err.message));
      };
      const done = (result) => close(result?.result?.id);

      async function submit(e) {
        e.preventDefault();
        if (busy) return;
        const value = name.value.trim();
        if (!value) { nameErr.textContent = 'اكتب اسم الحساب'; name.focus(); return; }
        const payload = { name: value, parent: parent.id, posting: posting.checked };
        if (needsTerm) payload.term = current.checked ? 'current' : 'non_current';
        if (posting.checked && currency.value) payload.currency = currency.value;
        busy = true; save.disabled = true; mount(status, []);
        const r = await command(`/api/v2/companies/${companyId}/commands/accounts.create`, payload, { intent: `accounts.create:${parent.id}` });
        busy = false; save.disabled = false;
        if (r.ok) done(r.result);
        else if (r.unknown) mount(status, unknownOutcomeNotice(r.retry, { onSuccess: done, onError: fail }));
        else fail(r.error);
      }

      mount(panel, h('form.qd-coa-form', { novalidate: true, on: { submit } },
        h('h2', {}, 'حساب جديد'),
        h('p.qd-muted', {}, h('span', { dir: 'ltr' }, parent.code), ` · تحت: ${parent.name}`),
        h('label', {}, 'اسم الحساب', name, nameErr),
        h('fieldset.qd-coa-fieldset', {}, h('legend', {}, 'نوع الحساب'),
          h('div.qd-coa-options', {}, option(posting, 'ترحيلي', 'تُسجَّل عليه القيود'), option(summary, 'تجميعي', 'يجمع حسابات تحته')),
          lastLevel ? h('p.qd-muted.qd-coa-hint', {}, 'هذا المستوى الرابع والأخير، فالحساب ترحيلي دائماً.') : null),
        needsTerm ? h('fieldset.qd-coa-fieldset', {}, h('legend', {}, 'التصنيف'),
          h('div.qd-coa-options', {}, option(current, 'متداول', 'خلال سنة'), option(nonCurrent, 'غير متداول', 'أكثر من سنة'))) : null,
        h('label', {}, 'العملة (اختياري)', currency),
        h('p.qd-form-notice.qd-coa-numnote', {}, icon('key', { size: 16 }), 'الرقم يُعطى تلقائياً عند الحفظ، بالتسلسل وبلا فجوات.'),
        status,
        h('div.qd-modal-actions', {},
          h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'),
          save),
      ));
      requestAnimationFrame(() => name.focus());
    }).then((id) => { if (id) afterAdd(id).catch((err) => toast(err.message, { kind: 'error' })); });
  }

  searchBox.addEventListener('input', () => { query = searchBox.value; if (roots.length) paintTree(); });

  load().then(() => {
    if (!roots.length) { mount(treeBox, emptyState({ icon: 'landmark', title: 'لا حسابات بعد' })); return; }
    paintTree();
    paintDetail();
  }).catch((err) => {
    mount(treeBox, emptyState({ icon: 'alert-triangle', title: 'تعذّر التحميل', message: err.message }));
  });
});
