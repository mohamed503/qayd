// المخزون ← القاموس والحقول (الكتالوج الاحترافي K8، K10–K12، حسب النموذج المعتمد a9cb01b).
// قاموس الوحدات الموحّد للشركة (إضافة وإيقاف)، والسمات الخاصة وقيمها، والحقول المخصصة للصنف (حتى 30 حقلاً):
// النوع ثابت، والعمود الاختياري في فاتورة الشراء (⚙) والظهور في الطباعة والتفعيل تتغير بأمر واحد لكل حقل.
import { h, mount } from '../dom.js';
import { command } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { toast } from '../components/toast.js';
import { errorBox, unknownOutcomeNotice } from '../components/form.js';
import { base, loadAll } from './inventory-common.js';
import { errorText, forgetCatalogLookups } from './item-card.js';

const KINDS = [['count', 'عدد'], ['weight', 'وزن'], ['length', 'طول'], ['volume', 'حجم']];
const KIND_WORD = Object.fromEntries(KINDS);
const TYPES = [['text', 'نص'], ['number', 'رقم'], ['list', 'قائمة'], ['date', 'تاريخ'], ['bool', 'نعم/لا']];
const TYPE_WORD = Object.fromEntries(TYPES);

const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');

registerPage('catalog-settings', (container) => {
  const own = hasAny(['catalog.manage']);
  const page = h('div.qd-page.qd-kd');
  const unitsBox = h('section.qd-card');
  const attrsBox = h('section.qd-card');
  const fieldsBox = h('section.qd-card');
  mount(container, page);
  mount(page, [h('div.qd-inv-head', {}, h('h1', {}, 'القاموس والحقول')), h('div.qd-inv-two', {}, unitsBox, attrsBox), fieldsBox]);

  async function exec(box, type, payload, opts = {}) {
    const r = await command(`${base()}/commands/${type}`, payload, { intent: `${type}:${JSON.stringify(payload).slice(0, 80)}`, ...opts });
    if (r.ok) { mount(box, null); return true; }
    if (r.unknown) { mount(box, unknownOutcomeNotice(r.retry, { onSuccess: () => { mount(box, null); paintAll(); }, onError: (e) => mount(box, errorBox(errorText(e))) })); return false; }
    mount(box, errorBox(errorText(r.error)));
    return false;
  }

  // ——— قاموس الوحدات ———
  async function paintUnits() {
    const rows = (await loadAll('/unit-names').catch(() => [])).sort((a, b) => String(a.name).localeCompare(String(b.name), 'ar'));
    const err = h('div');
    const name = h('input', { maxlength: 20, placeholder: 'وحدة جديدة، مثلاً: شوال', 'aria-label': 'وحدة جديدة', disabled: !own });
    const kind = h('select', { 'aria-label': 'نوع الوحدة', disabled: !own }, ...KINDS.map(([k, l]) => h('option', { value: k }, l)));
    mount(unitsBox, [
      h('h2', {}, 'قاموس الوحدات ', h('small.qd-muted', {}, 'موحّد للشركة')),
      h('div.qd-kc-flags', {}, ...rows.map((u) => h(`span.qd-chip.qd-kd-unit${u.status === 'active' ? '' : '.qd-kd-off'}`, {},
        u.name, ' ', h('small.qd-muted', {}, `${KIND_WORD[u.kind] || ''}${u.uses ? ` · ${u.uses}` : ''}`),
        own ? h('button.qd-link-btn', { type: 'button', 'aria-label': `${u.status === 'active' ? 'إيقاف' : 'إعادة'} ${u.name}`, on: { click: async () => {
          if (await exec(err, 'catalog.set_unit_name_status', { unit_name: u.id, status: u.status === 'active' ? 'inactive' : 'active' }, { expectedVersion: u.version })) {
            forgetCatalogLookups(); toast(u.status === 'active' ? 'أُوقفت الوحدة.' : 'أُعيدت الوحدة.', { kind: 'success' }); paintUnits();
          }
        } } }, u.status === 'active' ? '✕' : '↺') : null))),
      h('small.qd-muted', {}, 'الوحدة الموقوفة لا تُختار في صنف جديد أو تعبئة جديدة، وتبقى على ما استُعملت فيه.'),
      own ? h('form.qd-kc-row', { novalidate: true, on: { submit: async (e) => {
        e.preventDefault();
        if (!name.value.trim()) return;
        if (await exec(err, 'catalog.add_unit_name', { name: name.value.trim(), kind: kind.value })) {
          forgetCatalogLookups(); toast('أُضيفت الوحدة.', { kind: 'success' }); paintUnits();
        }
      } } }, name, kind, h('button.qd-btn-secondary', { type: 'submit' }, 'أضف')) : null,
      err,
    ]);
  }

  // ——— السمات الخاصة ———
  async function paintAttrs() {
    const rows = await loadAll('/attributes').catch(() => []);
    const err = h('div');
    const name = h('input', { maxlength: 60, placeholder: 'سمة خاصة، مثلاً: النكهة', 'aria-label': 'سمة جديدة', disabled: !own });
    const vals = h('input', { maxlength: 600, placeholder: 'القيم مفصولة بفاصلة', 'aria-label': 'قيم السمة', disabled: !own });
    mount(attrsBox, [
      h('h2', {}, 'السمات وقيمها'),
      rows.length ? h('ul.qd-kd-attrs', {}, ...rows.map((a) => h('li', {}, h('b', {}, a.name), ' ', h('small.qd-muted', {}, (a.values || []).map((v) => v.value).join('، ') || '—'))))
        : h('p.qd-muted', {}, 'لا سمات بعد.'),
      own ? h('form.qd-kc-row', { novalidate: true, on: { submit: async (e) => {
        e.preventDefault();
        const list = [...new Set(vals.value.split(/[,،]/).map((s) => s.trim()).filter(Boolean))];
        if (!name.value.trim() || !list.length) { mount(err, errorBox('اكتب اسم السمة وقيمة واحدة على الأقل.')); return; }
        if (await exec(err, 'catalog.define_attribute', { key: `attr_${rid()}`, name: name.value.trim(), values: list })) {
          toast('أُضيفت السمة.', { kind: 'success' }); paintAttrs();
        }
      } } }, name, vals, h('button.qd-btn-secondary', { type: 'submit' }, 'أضف')) : null,
      err,
    ]);
  }

  // ——— الحقول المخصصة ———
  async function paintFields() {
    const rows = (await loadAll('/item-fields').catch(() => [])).sort((a, b) => a.position - b.position);
    const err = h('div');
    const toggle = (f, k, label) => h('input', { type: 'checkbox', checked: k === 'status' ? f.status === 'active' : Boolean(f[k]), disabled: !own, 'aria-label': `${label}: ${f.name}`,
      on: { change: async (e) => {
        const v = e.target.checked;
        const payload = { field: f.id, ...(k === 'status' ? { status: v ? 'active' : 'inactive' } : { [k]: v }) };
        if (await exec(err, 'catalog.update_field', payload, { expectedVersion: f.version })) { forgetCatalogLookups(); toast('حُفظ الحقل.', { kind: 'success' }); }
        paintFields();
      } } });
    const name = h('input', { maxlength: 60, placeholder: 'اسم حقل جديد، مثلاً: بلد المنشأ', 'aria-label': 'اسم الحقل', disabled: !own });
    const type = h('select', { 'aria-label': 'نوع الحقل', disabled: !own, on: { change: () => { opts.hidden = type.value !== 'list'; } } }, ...TYPES.map(([k, l]) => h('option', { value: k }, l)));
    const opts = h('input', { maxlength: 2000, placeholder: 'الخيارات مفصولة بفاصلة', 'aria-label': 'خيارات القائمة' });
    opts.hidden = true;
    const col = h('input', { type: 'checkbox', 'aria-label': 'عمود في الفاتورة للحقل الجديد' });
    const pr = h('input', { type: 'checkbox', 'aria-label': 'يظهر في الطباعة للحقل الجديد' });
    mount(fieldsBox, [
      h('h2', {}, 'الحقول المخصصة للصنف ', h('small.qd-muted', {}, `${rows.length} من 30`)),
      rows.length ? h('div.qd-table-wrap', {}, h('table.stack.qd-kd-fields', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'الحقل'), h('th', {}, 'النوع'), h('th', {}, 'عمود في الفاتورة (⚙)'), h('th', {}, 'في الطباعة'), h('th', {}, 'مفعّل'), h('th', {}, 'أصناف'))),
        h('tbody', {}, ...rows.map((f) => h('tr', {},
          h('td.line', { 'data-l': 'الحقل' }, h('b', {}, f.name), (f.options || []).length ? h('div.qd-muted.qd-inv-sub', {}, f.options.join('، ')) : null),
          h('td.line', { 'data-l': 'النوع' }, TYPE_WORD[f.type] || f.type),
          h('td.line', { 'data-l': 'في الفاتورة' }, toggle(f, 'invoice_column', 'عمود في الفاتورة')),
          h('td.line', { 'data-l': 'في الطباعة' }, toggle(f, 'print', 'في الطباعة')),
          h('td.line', { 'data-l': 'مفعّل' }, toggle(f, 'status', 'مفعّل')),
          h('td.line', { 'data-l': 'أصناف' }, String(f.uses || 0))))))) : h('p.qd-muted', {}, 'لا حقول بعد.'),
      own ? h('form.qd-kc-row', { novalidate: true, on: { submit: async (e) => {
        e.preventDefault();
        if (!name.value.trim()) return;
        const options = type.value === 'list' ? [...new Set(opts.value.split(/[,،]/).map((s) => s.trim()).filter(Boolean))] : undefined;
        const payload = { key: `f_${rid()}`, name: name.value.trim(), type: type.value, ...(options ? { options } : {}), invoice_column: col.checked, print: pr.checked };
        if (await exec(err, 'catalog.define_field', payload)) { forgetCatalogLookups(); toast('أُضيف الحقل.', { kind: 'success' }); paintFields(); }
      } } }, name, type, opts, h('label.qd-kc-tgl', {}, col, ' عمود في الفاتورة'), h('label.qd-kc-tgl', {}, pr, ' في الطباعة'),
      h('button.qd-btn-secondary', { type: 'submit' }, 'أضف حقلاً')) : null,
      h('small.qd-muted', {}, 'الإيقاف يخفي الحقل ويُبقي قيمه. علّم «عمود في الفاتورة» ثم افتح ⚙ في فاتورة الشراء لتراه.'),
      err,
    ]);
  }

  function paintAll() { paintUnits(); paintAttrs(); paintFields(); }
  paintAll();
});
