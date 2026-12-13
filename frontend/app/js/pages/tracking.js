// المخزون ← الدفعات والسيريال (R6-2 الجزء ب، النموذج المعتمد). قسمان:
// الدفعات: دفعات صنف مختار بأرصدتها وحالاتها، وتتبع الدفعة (أين هي وحركتها)، وحجبها أو استدعاؤها أو تصحيح انتهائها بسبب،
// وقائمة الدفعات القريبة من الانتهاء. السيريال: البحث برقم القطعة (سيريال أو IMEI) وعرض مكانها وتاريخها كاملاً.
import { h, mount } from '../dom.js';
import { list, command } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { openDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox } from '../components/form.js';
import { pickItems } from '../components/item-picker.js';
import { reasonDialog } from '../components/doc-lines.js';
import { TYPES } from './movements.js';
import { base, loadWarehouses, qty, trackingChip } from './inventory-common.js';

const LOT = { ok: ['سليمة', 'qd-chip-success'], blocked: ['محجوبة', 'qd-chip-warn'], recalled: ['مستدعاة', 'qd-chip-danger'] };
const DISP = { stock: 'في المخزون', sold: 'مُباعة', lost: 'مفقودة', scrapped: 'مُتلفة', supplier: 'مُرجعة للمورّد' };
const lotChip = (s) => h(`span.qd-chip.${LOT[s]?.[1] || ''}`, {}, LOT[s]?.[0] || s);
const typeName = (t) => TYPES.find(([k]) => k === t)?.[1] || t;

registerPage('tracking', (container) => {
  const canAdjust = hasAny(['inventory.adjust']);
  const page = h('div.qd-page');
  let section = 'lots';
  let item = null; // { item, variant }
  let warehouses = [];
  mount(container, page);
  const whName = (id) => warehouses.find((w) => w.id === id)?.name || 'في الطريق';

  async function paint() {
    if (!warehouses.length) warehouses = await loadWarehouses().catch(() => []);
    const body = h('div');
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'الدفعات والسيريال')),
      h('div.qd-section-tabs', { role: 'tablist' }, ...[['lots', 'الدفعات'], ['expiring', 'قريبة الانتهاء'], ['serials', 'السيريال']].map(([k, l]) => h(`button.qd-section-tab${section === k ? '.active' : ''}`, {
        type: 'button', role: 'tab', 'aria-selected': section === k ? 'true' : 'false', on: { click: () => { section = k; paint(); } } }, l))),
      body,
    ]);
    if (section === 'lots') lotsView(body);
    else if (section === 'expiring') expiringView(body);
    else serialsView(body);
  }

  // ——— دفعات صنف ———
  function lotsView(body) {
    const tableBox = h('div');
    mount(body, [
      h('div.qd-inv-filters', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: async () => {
        const got = await pickItems({ title: 'اختر صنفاً بدفعات', withQty: false });
        const lot = got.find((g) => g.item.tracking?.kind === 'lot') || got[0];
        if (lot) { item = lot; paint(); }
      } } }, item ? 'تغيير الصنف' : 'اختيار الصنف'),
      item ? h('span.qd-inv-name', {}, item.item.name, item.variant.label && (item.item.variants || []).length > 1 ? ` — ${item.variant.label}` : '', ' ', trackingChip(item.item.tracking?.kind, { expiry: item.item.tracking?.expiry })) : h('span.qd-muted', {}, 'اختر صنفاً لعرض دفعاته.')),
      tableBox,
    ]);
    if (!item) return;
    const table = renderTable(tableBox, {
      columns: [
        { key: 'lot_no', label: 'الدفعة', render: (o) => h('span.qd-code', { dir: 'ltr' }, o.lot_no) },
        { key: 'expiry_date', label: 'تنتهي', render: (o) => (o.expiry_date ? String(o.expiry_date).slice(0, 10) : '—') },
        { key: 'on_hand', label: 'الرصيد', render: (o) => qty(o.on_hand || 0) },
        { key: 'reserved', label: 'محجوز', render: (o) => qty(o.reserved || 0) },
        { key: 'status', label: 'الحالة', render: (o) => h('span', { title: o.status_reason || '' }, lotChip(o.status)) },
      ],
      fetchPage: (after) => list(`${base()}/lots?variant=${item.variant.id}`, { after }),
      emptyTitle: 'لا دفعات لهذا الصنف',
    });
    tableBox.addEventListener('click', (e) => {
      const tr = e.target.closest('tbody tr');
      if (!tr) return;
      const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
      if (row) trace(row);
    });
  }

  async function trace(lot) {
    let t;
    try { t = await list(`${base()}/lots/${lot.id}/trace`); t = Array.isArray(t.items) ? t.items[0] : t; } catch (err) { toast(err.message, { kind: 'error' }); return; }
    const act = await openDialog((panel, close) => mount(panel, [
      h('h2', {}, `الدفعة ${t.lot_no}`, ' ', lotChip(t.status)),
      h('p.qd-muted', {}, t.expiry_date ? `تنتهي ${String(t.expiry_date).slice(0, 10)}` : 'بلا تاريخ انتهاء', t.status_reason ? ` · ${t.status_reason}` : ''),
      h('h3', {}, 'أين هي'),
      (t.balances || []).length ? h('ul', {}, ...(t.balances || []).map((b) => h('li', {}, `${whName(b.warehouse)}: ${qty(b.onHand)}${Number(b.reserved) ? ` (محجوز ${qty(b.reserved)})` : ''}`))) : h('p.qd-muted', {}, 'لا رصيد لها الآن.'),
      h('h3', {}, 'حركتها'),
      h('div.qd-table-wrap', {}, h('table.qd-table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'التاريخ'), h('th', {}, 'الحركة'), h('th', {}, 'المخزن'), h('th', {}, 'الكمية'))),
        h('tbody', {}, ...(t.movements || []).map((m) => h('tr', {}, h('td', {}, String(m.at || '').slice(0, 10)), h('td', {}, typeName(m.type)), h('td', {}, whName(m.warehouse)), h('td', { dir: 'ltr' }, qty(m.qty))))))),
      h('div.qd-modal-actions', {},
        canAdjust && t.status === 'ok' ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => close('block') } }, 'حجب الدفعة') : null,
        canAdjust && t.status !== 'recalled' ? h('button.qd-btn-danger', { type: 'button', on: { click: () => close('recall') } }, 'استدعاء') : null,
        canAdjust && item?.item.tracking?.expiry ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => close('expiry') } }, 'تصحيح الانتهاء') : null,
        h('button.qd-btn-primary', { type: 'button', on: { click: () => close(null) } }, 'إغلاق')),
    ]));
    if (!act) return;
    let payload = { lot: lot.id };
    let type = `lots.${act}`;
    if (act === 'expiry') {
      const got = await openDialog((panel, close) => {
        const d = h('input', { type: 'date', value: t.expiry_date ? String(t.expiry_date).slice(0, 10) : '', 'aria-label': 'تاريخ الانتهاء الصحيح' });
        const why = h('input', { maxlength: 300, 'aria-label': 'السبب' });
        mount(panel, [h('h2', {}, 'تصحيح تاريخ الانتهاء'), h('label.qd-inv-field', {}, h('span', {}, 'التاريخ الصحيح'), d), h('label.qd-inv-field', {}, h('span', {}, 'السبب'), why),
          h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(undefined) } }, 'إلغاء'),
            h('button.qd-btn-primary', { type: 'button', on: { click: () => close({ expiry: d.value, reason: why.value.trim() }) } }, 'تصحيح'))]);
      });
      if (!got?.expiry || (got.reason || '').length < 3) return;
      payload = { ...payload, ...got };
      type = 'lots.correct_expiry';
    } else {
      const why = await reasonDialog({ title: act === 'block' ? 'حجب الدفعة' : 'استدعاء الدفعة', message: act === 'block' ? 'لا تُباع الدفعة المحجوبة حتى يُرفع الحجب.' : 'تُمنع الدفعة من البيع في كل المخازن.', danger: act === 'recall', confirmLabel: act === 'block' ? 'حجب' : 'استدعاء' });
      if (!why) return;
      payload.reason = why;
    }
    const r = await command(`${base()}/commands/${type}`, payload, { intent: `${type}:${lot.id}` });
    if (r.ok) { toast('تمّ.', { kind: 'success' }); paint(); } else toast(r.unknown ? 'لم تتأكد النتيجة. أعد فتح الصفحة للتحقق.' : r.error.message, { kind: 'error' });
  }

  function expiringView(body) {
    let days = 30;
    const tableBox = h('div');
    const draw = () => renderTable(tableBox, {
      columns: [
        { key: 'lot_no', label: 'الدفعة', render: (o) => h('span.qd-code', { dir: 'ltr' }, o.lot_no) },
        { key: 'expiry_date', label: 'تنتهي', render: (o) => String(o.expiry_date || '').slice(0, 10) },
        { key: 'on_hand', label: 'الرصيد', render: (o) => qty(o.on_hand || 0) },
        { key: 'status', label: 'الحالة', render: (o) => lotChip(o.status) },
      ],
      fetchPage: (after) => list(`${base()}/lots-expiring?days=${days}`, { after }),
      emptyTitle: 'لا دفعات تنتهي في هذه المدة',
    });
    mount(body, [h('div.qd-inv-filters', {}, ...[7, 30, 90].map((d) => h(`button.qd-inv-fchip${days === d ? '.qd-on' : ''}`, { type: 'button', on: { click: (e) => {
      days = d; body.querySelectorAll('.qd-inv-fchip').forEach((x) => x.classList.toggle('qd-on', x === e.currentTarget)); draw();
    } } }, `خلال ${d} يوماً`))), tableBox]);
    draw();
  }

  // ——— السيريال ———
  function serialsView(body) {
    const out = h('div');
    const input = h('input', { dir: 'ltr', placeholder: 'رقم السيريال أو IMEI', 'aria-label': 'رقم القطعة', autocomplete: 'off',
      on: { keydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); find(input.value.trim()); } } } });
    async function find(value) {
      if (!value) return;
      mount(out, h('div.qd-loading', {}, 'بحث...'));
      try {
        const f = await list(`${base()}/serial-lookup?value=${encodeURIComponent(value)}`);
        const u = Array.isArray(f.items) ? f.items[0] : f;
        if (!u?.id) { mount(out, h('p.qd-muted', {}, 'لا قطعة بهذا الرقم.')); return; }
        let hist = await list(`${base()}/serials/${u.id}/history`);
        hist = Array.isArray(hist.items) ? hist.items[0] : hist;
        mount(out, h('section.qd-card', {},
          h('p', {}, ...(u.identifiers || []).map((x) => h('span.qd-code', { dir: 'ltr' }, `${x.kind === 'imei' ? 'IMEI ' : ''}${x.value} `))),
          h('p', {}, h('b', {}, DISP[u.disposition] || u.disposition), u.disposition === 'stock' ? ` في ${whName(u.warehouse_id)}` : ''),
          h('div.qd-table-wrap', {}, h('table.qd-table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'التاريخ'), h('th', {}, 'الحركة'), h('th', {}, 'المخزن'), h('th', {}, ''))),
            h('tbody', {}, ...((hist?.history) || []).map((m) => h('tr', {}, h('td', {}, String(m.at || '').slice(0, 10)), h('td', {}, typeName(m.type)), h('td', {}, whName(m.warehouse)), h('td', {}, Number(m.qty) > 0 ? 'دخول' : 'خروج'))))))));
      } catch (err) { mount(out, err.code === 'NOT_FOUND' ? h('p.qd-muted', {}, 'لا قطعة بهذا الرقم.') : errorBox(err.message)); }
    }
    mount(body, [h('div.qd-inv-filters', {}, h('label.qd-inv-field', {}, h('span', {}, 'ابحث بالرقم'), input),
      h('button.qd-btn-primary', { type: 'button', on: { click: () => find(input.value.trim()) } }, 'بحث')), out]);
    setTimeout(() => input.focus(), 30);
  }

  paint();
});
