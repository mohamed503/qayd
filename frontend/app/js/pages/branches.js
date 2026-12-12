// الإدارة ← الفروع (R6-1 T7، حسب النموذج الموافَق عليه qayd-r6-1/branches-warehouses.html).
// قائمة الفروع، وتفاصيل الفرع المختار بمخازنه ونقاط البيع فيه، والإضافة من داخل الفرع:
// فرع (branches.manage)، مخزن (warehouses.manage)، نقطة بيع (registers.manage) على مخزن بيع أو رئيسي في نفس الفرع.
// بلا خانة رقم: الخادم يعطي الرقم، والنتيجة مرجع فقط فيُقرأ الرقم بإعادة تحميل القوائم.
import { h, mount } from '../dom.js';
import { command } from '../api.js';
import { getState, hasAny, setBranches } from '../state.js';
import { registerPage } from '../router.js';
import { emptyState } from '../components/empty.js';
import { openDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox, fieldErrorFor, unknownOutcomeNotice } from '../components/form.js';
import { icon } from '../icons.js';
import { loadAll } from './accounts.js';

const KINDS = [
  ['sales', 'بيع', 'يُباع منه في نقاط البيع'],
  ['central', 'رئيسي', 'مخزن رئيسي، يُباع منه أيضاً'],
  ['transit', 'بضاعة في الطريق', 'لا يُباع منه'],
  ['quarantine', 'حجر', 'لا يُباع منه'],
  ['damaged', 'تالف', 'لا يُباع منه'],
];
const KIND_LABEL = Object.fromEntries(KINDS.map(([k, l]) => [k, l]));
const sellable = (kind) => kind === 'sales' || kind === 'central';
const PREFIX = /^[A-Z][A-Z0-9]{1,4}$/;
const count = (n, one, two, few, many) => (n === 0 ? `لا ${many}` : n === 1 ? one : n === 2 ? two : n <= 10 ? `${n} ${few}` : `${n} ${many}`);
const byCode = (a, b) => String(a.code).localeCompare(String(b.code));

registerPage('branches', (container) => {
  const companyId = getState().companyId;
  const base = `/api/v2/companies/${companyId}`;
  const canBranch = hasAny(['branches.manage']);
  const canWarehouse = hasAny(['warehouses.manage']);
  const canRegister = hasAny(['registers.manage']);
  let branches = [];
  let warehouses = [];
  let registers = [];
  let registersHidden = false;
  let selectedId = null;
  let query = '';

  const countEl = h('span.qd-muted');
  const searchBox = h('input.qd-search-input', { type: 'search', placeholder: 'ابحث بالاسم أو الرقم', autocomplete: 'off', 'aria-label': 'بحث في الفروع' });
  const listBox = h('section.qd-card.qd-coa-tree.qd-br-list', { 'aria-label': 'الفروع' }, h('div.qd-loading', {}, 'تحميل...'));
  const detail = h('aside.qd-card.qd-br-detail', { 'aria-live': 'polite' });
  const grid = h('div.qd-coa-grid.qd-br-grid', {}, listBox, detail);
  const fab = canBranch ? h('button.qd-btn-primary.qd-coa-fab', { type: 'button', on: { click: () => openBranch() } }, '+ فرع') : null;

  mount(container, h('div.qd-page', {},
    h('div.qd-coa-head', {}, h('h1', {}, 'الفروع'), countEl,
      canBranch ? h('button.qd-btn-primary', { type: 'button', on: { click: () => openBranch() } }, '+ فرع') : null,
      h('label.qd-search.qd-coa-search', {}, icon('search', { size: 16 }), searchBox)),
    grid,
    fab,
  ));

  searchBox.addEventListener('input', () => { query = searchBox.value.trim(); paintList(); });

  const whsOf = (b) => warehouses.filter((w) => w.home_branch_id === b.id).sort(byCode);
  const regsOf = (b) => registers.filter((r) => r.branch_id === b.id).sort(byCode);
  const warehouseName = (id) => warehouses.find((w) => w.id === id)?.name;

  function paintList(flashId) {
    const q = query.toUpperCase();
    const shown = branches.filter((b) => !q || b.name.includes(query) || String(b.code).includes(q) || String(b.doc_prefix || '').includes(q));
    if (!shown.length) {
      mount(listBox, query ? emptyState({ icon: 'search', title: 'لا نتائج' }) : emptyState({ icon: 'layers', title: 'لا فروع ظاهرة لك' }));
      return;
    }
    mount(listBox, h('div', { role: 'listbox', 'aria-label': 'الفروع' }, ...shown.map((b) => {
      const n = whsOf(b).length;
      return h('div.qd-tree-row.qd-br-row', {
        role: 'option', tabindex: '0', 'aria-selected': String(b.id === selectedId),
        class: [b.id === selectedId ? 'qd-selected' : '', b.id === flashId ? 'qd-flash' : ''],
        on: {
          click: () => select(b.id),
          keydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(b.id); } },
        },
      },
      h('span.qd-coa-code', { dir: 'ltr' }, b.code),
      h('span.qd-coa-name', {}, b.name),
      b.is_default ? h('span.qd-chip.qd-chip-accent', {}, 'الافتراضي') : null,
      b.status === 'active' ? null : h('span.qd-chip.qd-chip-danger', {}, 'موقوف'),
      h('span.qd-chip', {}, count(n, 'مخزن', 'مخزنان', 'مخازن', 'مخزن')));
    })));
  }

  function select(id) {
    selectedId = id;
    paintList();
    paintDetail();
    grid.classList.add('qd-br-show-detail');
  }

  function fact(label, value, ltr) {
    return h('div.qd-coa-fact', {}, h('span.qd-muted', {}, label), h('b', ltr ? { dir: 'ltr' } : {}, value));
  }

  function paintDetail(flash) {
    const b = branches.find((x) => x.id === selectedId);
    if (!b) { mount(detail, h('p.qd-muted', {}, 'اختر فرعاً لترى مخازنه ونقاط البيع فيه.')); return; }
    const active = b.status === 'active';
    const ws = whsOf(b);
    const rs = regsOf(b);
    const canReg = ws.some((w) => w.status === 'active' && sellable(w.kind));
    const mini = (key, code, name, chip) => h('div.qd-br-mini', { class: key === flash ? 'qd-flash' : '' },
      h('span.qd-coa-code', { dir: 'ltr' }, code), h('span.qd-coa-name', {}, name), chip);
    mount(detail, [
      h('button.qd-btn-secondary.qd-br-back', { type: 'button', on: { click: () => grid.classList.remove('qd-br-show-detail') } }, '→ الفروع'),
      h('span.qd-muted', {}, 'فرع'),
      h('h2', {}, b.name),
      h('p.qd-muted.qd-coa-crumbs', {}, b.is_default ? 'الفرع الافتراضي للشركة' : active ? 'فرع نشط' : 'فرع موقوف'),
      h('div.qd-coa-facts', {},
        fact('رقم الفرع', b.code, true),
        fact('اختصار المستندات', b.doc_prefix || '—', true)),
      b.doc_prefix ? h('p.qd-muted.qd-coa-hint', {}, 'مثال: ', h('span', { dir: 'ltr' }, `${b.doc_prefix}-SI-${new Date().getFullYear()}-000001`)) : null,

      h('section.qd-br-sub', { 'aria-label': 'المخازن' },
        h('div.qd-br-subhead', {}, h('h3', {}, 'المخازن'),
          canWarehouse && active ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => openWarehouse(b) } }, '+ مخزن') : null),
        ws.length ? ws.map((w) => mini(w.id, w.code, w.name,
          h('span.qd-chip', { class: sellable(w.kind) ? 'qd-chip-success' : '' }, KIND_LABEL[w.kind] || w.kind)))
          : h('p.qd-muted', {}, 'لا مخازن في هذا الفرع بعد.')),

      h('section.qd-br-sub', { 'aria-label': 'نقاط البيع' },
        h('div.qd-br-subhead', {}, h('h3', {}, 'نقاط البيع'),
          canRegister && active ? h('button.qd-btn-secondary', { type: 'button', disabled: !canReg, on: { click: () => openRegister(b) } }, '+ نقطة بيع') : null),
        canRegister && active && !canReg ? h('p.qd-muted.qd-coa-hint', {}, 'أضف مخزن «بيع» أو «رئيسي» لهذا الفرع أولاً، فنقطة البيع تبيع منه.') : null,
        registersHidden ? h('p.qd-muted', {}, 'لا تملك صلاحية عرض نقاط البيع.')
          : rs.length ? rs.map((r) => mini(r.id, r.code, r.name,
            warehouseName(r.warehouse_id) ? h('span.qd-chip', {}, `من ${warehouseName(r.warehouse_id)}`) : null))
            : canReg ? h('p.qd-muted', {}, 'لا نقاط بيع في هذا الفرع بعد.') : null),
    ]);
  }

  async function load() {
    const [b, w, r] = await Promise.all([
      loadAll(`${base}/branches`),
      loadAll(`${base}/warehouses`).catch(() => []),
      loadAll(`${base}/registers`).then((x) => { registersHidden = false; return x; }, () => { registersHidden = true; return []; }),
    ]);
    branches = b.sort(byCode);
    warehouses = w;
    registers = r;
    countEl.textContent = count(branches.length, 'فرع واحد', 'فرعان', 'فروع', 'فرع');
    if (!branches.some((x) => x.id === selectedId)) selectedId = (branches.find((x) => x.is_default) || branches[0])?.id ?? null;
  }

  /** نافذة إضافة: الاسم وحقول إضافية، والأمر يُرسل بـ intent ثابت للنافذة. */
  function addDialog({ title, sub, placeholder, nameLabel, extra = [], extraField, validate, type, payload, intent }) {
    return openDialog((panel, close) => {
      let busy = false;
      const name = h('input', { autocomplete: 'off', placeholder, required: true, 'aria-describedby': 'br-name-err' });
      const nameErr = h('span.qd-field-error#br-name-err', { role: 'alert' });
      const status = h('div');
      const save = h('button.qd-btn-primary', { type: 'submit' }, 'حفظ');
      name.addEventListener('input', () => { nameErr.textContent = ''; });
      const fail = (err) => {
        const nameMsg = fieldErrorFor(err, 'name');
        const extraMsg = extraField ? fieldErrorFor(err, extraField.key) || (err?.status === 409 && extraField.conflict) : null;
        if (nameMsg) { nameErr.textContent = nameMsg; name.focus(); mount(status, []); } else if (extraMsg) { extraField.show(extraMsg); mount(status, []); } else mount(status, errorBox(err.message));
      };
      const done = (result) => close(result?.result?.id);
      async function submit(e) {
        e.preventDefault();
        if (busy) return;
        const value = name.value.trim();
        let bad = false;
        if (!value) { nameErr.textContent = 'اكتب الاسم'; name.focus(); bad = true; }
        if (validate && !validate()) bad = true;
        if (bad) return;
        busy = true; save.disabled = true; mount(status, []);
        const r = await command(`${base}/commands/${type}`, payload(value), { intent });
        busy = false; save.disabled = false;
        if (r.ok) done(r.result);
        else if (r.unknown) mount(status, unknownOutcomeNotice(r.retry, { onSuccess: done, onError: fail }));
        else fail(r.error);
      }
      mount(panel, h('form.qd-coa-form', { novalidate: true, on: { submit } },
        h('h2', {}, title),
        sub ? h('p.qd-muted', {}, sub) : null,
        h('label', {}, nameLabel, name, nameErr),
        ...extra,
        h('p.qd-form-notice.qd-coa-numnote', {}, icon('key', { size: 16 }), 'الرقم يُعطى تلقائياً عند الحفظ.'),
        status,
        h('div.qd-modal-actions', {},
          h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'),
          save),
      ));
      requestAnimationFrame(() => name.focus());
    });
  }

  async function afterAdd(id, kind) {
    await load();
    if (kind === 'branch') {
      selectedId = id;
      setBranches(branches.filter((x) => x.status === 'active'));
    }
    query = ''; searchBox.value = '';
    paintList(kind === 'branch' ? id : null);
    paintDetail(kind === 'branch' ? null : id);
    grid.classList.add('qd-br-show-detail');
    const list = { branch: branches, warehouse: warehouses, register: registers }[kind];
    const item = list.find((x) => x.id === id);
    if (!item) return;
    const what = { branch: 'أُضيف الفرع', warehouse: 'أُضيف المخزن', register: 'أُضيفت نقطة البيع' }[kind];
    toast(`${what} برقم ${item.code}`, { kind: 'success' });
  }
  const then = (kind) => (id) => { if (id) afterAdd(id, kind).catch((err) => toast(err.message, { kind: 'error' })); };

  function openBranch() {
    if (!canBranch) return;
    const prefix = h('input.qd-br-prefix', { autocomplete: 'off', maxlength: '5', dir: 'ltr', placeholder: 'B01', 'aria-describedby': 'br-prefix-err br-prefix-help' });
    const prefixErr = h('span.qd-field-error#br-prefix-err', { role: 'alert' });
    const show = (msg) => { prefixErr.textContent = msg; prefix.focus(); };
    prefix.addEventListener('input', () => { prefix.value = prefix.value.toUpperCase(); prefixErr.textContent = ''; });
    const clean = () => prefix.value.trim().toUpperCase();
    addDialog({
      title: 'فرع جديد', nameLabel: 'اسم الفرع', placeholder: 'مثلاً: مصراتة',
      extra: [h('label', {}, 'اختصار المستندات (اختياري)', prefix, prefixErr,
        h('small.qd-muted#br-prefix-help', {}, 'حرف إنجليزي ثم حتى 4 حروف أو أرقام. يظهر أول أرقام مستندات الفرع ولا يتغير بعد الحفظ. إن تركته فارغاً يكون B ثم رقم الفرع.'))],
      extraField: { key: 'prefix', conflict: 'هذا الاختصار لفرع آخر، اختر غيره', show },
      validate: () => {
        const p = clean();
        if (p && !PREFIX.test(p)) { show('حرف إنجليزي ثم حرف أو رقم، من 2 إلى 5'); return false; }
        if (p && branches.some((b) => b.doc_prefix === p)) { show(`الاختصار ${p} لفرع آخر، اختر غيره`); return false; }
        return true;
      },
      type: 'org.create_branch',
      payload: (name) => (clean() ? { name, prefix: clean() } : { name }),
      intent: 'org.create_branch',
    }).then(then('branch'));
  }

  function openWarehouse(b) {
    const inputs = KINDS.map(([k], i) => h('input', { type: 'radio', name: 'br-kind', value: k, checked: i === 0 }));
    addDialog({
      title: 'مخزن جديد', sub: `في فرع ${b.name}`, nameLabel: 'اسم المخزن', placeholder: 'مثلاً: المحل',
      extra: [h('fieldset.qd-br-fieldset', {}, h('legend', {}, 'نوع المخزن'),
        h('div.qd-coa-options.qd-br-kinds', {}, ...KINDS.map(([, l, s], i) =>
          h('label.qd-coa-option', {}, h('span', {}, inputs[i], l), h('small.qd-muted', {}, s)))))],
      type: 'org.create_warehouse',
      payload: (name) => ({ branch: b.id, name, kind: inputs.find((x) => x.checked).value }),
      intent: `org.create_warehouse:${b.id}`,
    }).then(then('warehouse'));
  }

  function openRegister(b) {
    const ws = whsOf(b).filter((w) => w.status === 'active' && sellable(w.kind));
    const pick = h('select', { 'aria-describedby': 'br-wh-help' }, ...ws.map((w) => h('option', { value: w.id }, `${w.name} (${KIND_LABEL[w.kind]})`)));
    addDialog({
      title: 'نقطة بيع جديدة', sub: `في فرع ${b.name}`, nameLabel: 'اسم نقطة البيع', placeholder: 'مثلاً: الكاشير 3',
      extra: [h('label', {}, 'تبيع من مخزن', pick, h('small.qd-muted#br-wh-help', {}, 'مخازن البيع والرئيسية في هذا الفرع فقط.'))],
      type: 'org.create_register',
      payload: (name) => ({ branch: b.id, warehouse: pick.value, name }),
      intent: `org.create_register:${b.id}`,
    }).then(then('register'));
  }

  load().then(() => { paintList(); paintDetail(); })
    .catch((err) => mount(listBox, errorBox(err?.message || 'تعذر تحميل الفروع')));
});
