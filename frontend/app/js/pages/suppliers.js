// المشتريات ← الموردون (R6-4 الجزء أ): قائمة الموردين، وإضافة مورد، وملف المورد (مدة السداد، العملة، أساس سعر الصرف،
// ترقيم فواتيره السنوي) مع رصيده المستحق ودفعاته المقدمة. على الجوال يظهر زر الإضافة عائماً.
import { h, mount } from '../dom.js';
import { list, command } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { openDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox } from '../components/form.js';
import { accountingError } from '../labels.js';
import { money } from '../format.js';
import { base } from './inventory-common.js';

const BASIS = { official: 'رسمي', market: 'السوق الموازي', actual: 'فعلي' };

registerPage('suppliers', (container) => {
  const canManage = hasAny(['procurement.manage_suppliers']);
  const canSummary = hasAny(['inventory.receive', 'procurement.view', 'payments.disburse']);
  const page = h('div.qd-page');
  mount(container, page);

  function showList() {
    const box = h('div');
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'الموردون'),
        canManage ? h('button.qd-btn-primary.qd-pi-headadd', { type: 'button', on: { click: addSupplier } }, '+ مورد') : null),
      box,
      canManage ? h('button.qd-btn-primary.qd-coa-fab', { type: 'button', on: { click: addSupplier } }, '+ مورد') : null,
    ]);
    const table = renderTable(box, {
      columns: [
        { key: 'code', label: 'الرمز', render: (o) => (o.code ? h('span.qd-code', { dir: 'ltr' }, o.code) : '—') },
        { key: 'name', label: 'المورد', render: (o) => h('div.qd-inv-name', {}, o.name) },
        { key: 'kind', label: 'النوع', render: (o) => (o.kind === 'organization' ? 'شركة' : 'شخص') },
      ],
      fetchPage: (after) => list(`${base()}/parties?role=supplier`, { after }),
      emptyTitle: 'لا موردين بعد',
      emptyMessage: canManage ? 'أضف أول مورد بـ«+ مورد».' : undefined,
    });
    box.addEventListener('click', (e) => {
      const tr = e.target.closest('tbody tr');
      if (!tr) return;
      const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
      if (row) openSupplier(row);
    });
  }

  async function addSupplier() {
    const done = await openDialog((panel, close) => {
      const msg = h('div');
      const name = h('input', { maxlength: 120, 'aria-label': 'اسم المورد', required: true });
      const phone = h('input', { dir: 'ltr', inputmode: 'tel', placeholder: '+218…', 'aria-label': 'الهاتف' });
      const kind = h('select', { 'aria-label': 'النوع' }, h('option', { value: 'organization' }, 'شركة'), h('option', { value: 'person' }, 'شخص'));
      const save = async () => {
        if (name.value.trim().length < 2) { mount(msg, errorBox('اكتب اسم المورد.')); return; }
        const r = await command(`${base()}/commands/parties.create`, { kind: kind.value, name: name.value.trim(), roles: ['supplier'], ...(phone.value.trim() ? { phone: phone.value.trim() } : {}) },
          { intent: `parties.create:supplier:${name.value.trim()}` });
        if (r.ok) close(true);
        else mount(msg, errorBox(r.unknown ? 'تعذّر التأكد من الحفظ. حدّث القائمة قبل المحاولة مرة أخرى.' : (accountingError(r.error) || r.error.message)));
      };
      mount(panel, [h('h2', {}, 'مورد جديد'),
        h('label.qd-inv-field', {}, h('span', {}, 'الاسم *'), name), h('label.qd-inv-field', {}, h('span', {}, 'النوع'), kind),
        h('label.qd-inv-field', {}, h('span', {}, 'الهاتف'), phone), msg,
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(false) } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: save } }, 'حفظ'))]);
      setTimeout(() => name.focus(), 20);
    });
    if (done) { toast('أُضيف المورد.', { kind: 'success' }); showList(); }
  }

  async function openSupplier(row) {
    let sm = null;
    if (canSummary) sm = await list(`${base()}/suppliers/${row.id}/summary`).catch(() => null);
    const p = { payment_terms_days: sm?.payment_terms_days ?? '', currency: sm?.currency || '', rate_basis: sm?.rate_basis || '', renumbers_yearly: Boolean(sm?.renumbers_yearly), note: sm?.note || '' };
    const done = await openDialog((panel, close) => {
      const msg = h('div');
      const dis = !canManage;
      const terms = h('input.qd-inv-num', { inputmode: 'numeric', dir: 'ltr', value: String(p.payment_terms_days), disabled: dis, 'aria-label': 'مدة السداد بالأيام' });
      const cur = h('input', { dir: 'ltr', maxlength: 3, value: p.currency, placeholder: 'LYD', disabled: dis, 'aria-label': 'عملة المورد' });
      const basis = h('select', { disabled: dis, 'aria-label': 'أساس سعر الصرف' }, h('option', { value: '', selected: !p.rate_basis }, 'حسب الفاتورة'),
        ...Object.entries(BASIS).map(([k, l]) => h('option', { value: k, selected: p.rate_basis === k }, l)));
      const yearly = h('input', { type: 'checkbox', checked: p.renumbers_yearly, disabled: dis });
      const note = h('textarea', { rows: 2, maxlength: 300, disabled: dis, value: p.note, 'aria-label': 'ملاحظة' });
      const save = async () => {
        const t = terms.value.trim();
        const c = cur.value.trim().toUpperCase();
        if (t && !/^\d{1,3}$/.test(t)) { mount(msg, errorBox('مدة السداد عدد أيام من 0 إلى 365.')); return; }
        if (c && !/^[A-Z]{3}$/.test(c)) { mount(msg, errorBox('العملة ثلاثة أحرف لاتينية مثل USD.')); return; }
        const body = { party: row.id, ...(sm?.profile_version ? { version: sm.profile_version } : {}), ...(t ? { payment_terms_days: Number(t) } : {}),
          ...(c ? { currency: c } : {}), ...(basis.value ? { rate_basis: basis.value } : {}), renumbers_yearly: yearly.checked, ...(note.value.trim() ? { note: note.value.trim() } : {}) };
        const r = await command(`${base()}/commands/suppliers.set_profile`, body, { intent: `suppliers.set_profile:${row.id}` });
        if (r.ok) close(true);
        else mount(msg, errorBox(r.unknown ? 'تعذّر التأكد من الحفظ. أعد فتح المورد.' : (accountingError(r.error) || r.error.message)));
      };
      mount(panel, [h('h2', {}, row.name),
        sm ? h('div.qd-pi-sumbox', {}, h('div', {}, h('span.qd-muted', {}, 'الرصيد المستحق '), h('b', {}, `${money(sm.balance)} د.ل`)),
          (sm.advances || []).length ? h('div', {}, h('span.qd-muted', {}, 'دفعات مقدمة متاحة '),
            h('b', {}, sm.advances.map((a) => `${money(a.open_tx)} ${a.currency === 'LYD' ? 'د.ل' : a.currency}`).join('، '))) : null) : null,
        h('fieldset.qd-inv-fs', {}, h('legend', {}, 'ملف المورد'),
          h('label.qd-inv-field', {}, h('span', {}, 'مدة السداد (يوم)'), terms),
          h('label.qd-inv-field', {}, h('span', {}, 'عملة فواتيره'), cur),
          h('label.qd-inv-field', {}, h('span', {}, 'أساس سعر الصرف'), basis),
          h('label.qd-inv-radio', {}, yearly, 'يبدأ ترقيم فواتيره من جديد كل سنة'),
          h('label.qd-inv-field', {}, h('span', {}, 'ملاحظة'), note)),
        msg,
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(false) } }, dis ? 'إغلاق' : 'إلغاء'),
          dis ? null : h('button.qd-btn-primary', { type: 'button', on: { click: save } }, 'حفظ'))]);
    });
    if (done) toast('حُفظ ملف المورد.', { kind: 'success' });
  }

  showList();
});
