// المحاسبة ← مراكز التكلفة والأبعاد (R6-3 الجزء أ، حسب النموذج المعتمد).
// مراكز التكلفة شجرة برقم يعطيه الخادم، والأبعاد (مشروع، قسم، ...) بقيمها. نافذة «+ بُعد» تطلب الاسم فقط:
// المفتاح الإنجليزي يولّده الخادم (dim_1، dim_2، ...) فلا يُطلب من المستخدم.
import { h, mount } from '../dom.js';
import { command } from '../api.js';
import { getState, hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { openDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { emptyState } from '../components/empty.js';
import { errorBox } from '../components/form.js';
import { accountingError, statusLabel } from '../labels.js';
import { loadAll } from './accounts.js';

registerPage('centers', (container) => {
  const base = `/api/v2/companies/${getState().companyId}`;
  const canManage = hasAny(['coa.manage']);
  const page = h('div.qd-page');
  mount(container, page);

  async function run(type, payload, ok) {
    const r = await command(`${base}/commands/${type}`, payload, { intent: `${type}:${JSON.stringify(payload)}` });
    if (r.ok) { toast(ok, { kind: 'success' }); return true; }
    toast(r.unknown ? 'لم تتأكد النتيجة. أعد تحميل الصفحة قبل الإعادة.' : accountingError(r.error), { kind: 'error' });
    return false;
  }

  /** نافذة باسم واحد (مركز، بُعد، قيمة). الحفظ يتفعّل مع الكتابة. */
  function nameDialog({ title, hint, label, placeholder, extra = null, submit }) {
    return openDialog((panel, close) => {
      const name = h('input', { maxlength: 60, autocomplete: 'off', placeholder, 'aria-label': label });
      const err = h('div');
      const save = h('button.qd-btn-primary', { type: 'submit', disabled: true }, 'حفظ');
      name.addEventListener('input', () => { save.disabled = !name.value.trim(); mount(err, []); });
      mount(panel, h('form', { novalidate: true, on: { submit: async (e) => {
        e.preventDefault();
        if (!name.value.trim()) return;
        save.disabled = true;
        if (await submit(name.value.trim())) close(true); else save.disabled = false;
      } } }, h('h2', {}, title), hint ? h('p.qd-muted', {}, hint) : null, h('label', {}, label, name), extra, err,
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(false) } }, 'إلغاء'), save)));
      requestAnimationFrame(() => name.focus());
    });
  }

  async function paint() {
    mount(page, h('div.qd-loading', {}, 'تحميل...'));
    let centers;
    let dims;
    try {
      [centers, dims] = await Promise.all([loadAll(`${base}/cost-centers`), loadAll(`${base}/dimensions`)]);
    } catch (err) { mount(page, errorBox(err.message)); return; }
    const byParent = new Map();
    for (const c of centers) { const k = c.parent_id || ''; if (!byParent.has(k)) byParent.set(k, []); byParent.get(k).push(c); }
    const rows = [];
    const walk = (parent, depth) => (byParent.get(parent) || []).sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true })).forEach((c) => {
      rows.push(h('tr', {},
        h('td', {}, h('span.qd-code', { dir: 'ltr' }, c.code)),
        h('td', {}, h('span', { class: `qd-cc-depth-${Math.min(depth, 3)}` }, c.name)),
        h('td', {}, c.status === 'active' ? h('span.qd-chip.qd-chip-success', {}, 'نشط') : h('span.qd-chip.qd-chip-danger', {}, statusLabel(c.status))),
        h('td', {}, canManage && depth < 3 ? h('button.qd-link-btn', { type: 'button', on: { click: () => addCenter(c) } }, '+ فرعي') : null)));
      walk(c.id, depth + 1);
    });
    walk('', 0);

    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'مراكز التكلفة والأبعاد')),
      h('section.qd-card.qd-acc-block', {},
        h('div.qd-acc-blockhead', {}, h('h2', {}, 'مراكز التكلفة'),
          canManage ? h('button.qd-btn-primary', { type: 'button', on: { click: () => addCenter(null) } }, '+ مركز تكلفة') : null),
        rows.length ? h('div.qd-table-wrap', {}, h('table.qd-table', {},
          h('thead', {}, h('tr', {}, ...['الرقم', 'المركز', 'الحالة', ''].map((t) => h('th', {}, t)))), h('tbody', {}, ...rows)))
          : emptyState({ icon: 'landmark', title: 'لا مراكز تكلفة بعد', message: 'المركز يوزّع المصروف والإيراد على قسم أو نشاط في التقارير.' })),
      h('section.qd-card.qd-acc-block', {},
        h('div.qd-acc-blockhead', {}, h('h2', {}, 'الأبعاد'),
          canManage ? h('button.qd-btn-primary', { type: 'button', on: { click: addDimension } }, '+ بُعد') : null),
        dims.length ? h('div.qd-acc-dims', {}, ...dims.map((d) => h('div.qd-acc-dim', {},
          h('div.qd-acc-dimhead', {}, h('b', {}, d.name), h('span.qd-muted.qd-code', { dir: 'ltr' }, d.key),
            canManage ? h('button.qd-link-btn', { type: 'button', on: { click: () => addValue(d) } }, '+ قيمة') : null),
          h('div.qd-acc-values', {}, ...((d.values || []).length ? d.values.map((v) => h('span.qd-chip', {}, v.name)) : [h('span.qd-muted', {}, 'لا قيم بعد')])))))
          : emptyState({ icon: 'landmark', title: 'لا أبعاد بعد', message: 'البُعد تصنيف إضافي للسطر، مثل المشروع أو الحملة.' }),
        h('p.qd-muted', {}, 'لجعل بُعد إلزامياً على حساب، افتح الحساب من «دليل الحسابات».')),
    ]);
  }

  async function addCenter(parent) {
    const ok = await nameDialog({ title: parent ? `مركز تحت «${parent.name}»` : 'مركز تكلفة جديد', hint: 'الرقم يُعطى تلقائياً عند الحفظ.',
      label: 'اسم المركز', placeholder: 'مثلاً: فرع بنغازي',
      submit: (name) => run('cost_centers.create', { name, ...(parent ? { parent: parent.id } : {}) }, 'أُضيف المركز.') });
    if (ok) paint();
  }

  async function addDimension() {
    const ok = await nameDialog({ title: 'بُعد جديد', hint: 'اكتب اسم البُعد فقط، والمعرّف الداخلي يُولَّد تلقائياً.',
      label: 'اسم البُعد', placeholder: 'مثلاً: المشروع',
      submit: (name) => run('dimensions.define', { name }, 'عُرّف البُعد. أضف قيمه من «+ قيمة».') });
    if (ok) paint();
  }

  async function addValue(d) {
    const ok = await nameDialog({ title: `قيمة في «${d.name}»`, label: 'القيمة', placeholder: 'مثلاً: مشروع الواجهة البحرية',
      submit: (name) => run('dimensions.add_value', { dimension: d.id, name }, 'أُضيفت القيمة.') });
    if (ok) paint();
  }

  paint();
});
