// المبيعات ← التوريد والتسوية: كشوف التوريد، الاستثناءات، كشف الحساب الكامل، وسجل أحداث التوصيل.
import { h, mount } from '../dom.js';
import { list } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage } from '../router.js';
import { openDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox } from '../components/form.js';
import { money, dateOnly } from '../format.js';
import { base, num } from './inventory-common.js';
import { field } from './finance-common.js';
import { run, orderError } from './orders.js';

const REM_ERR = {
  REMITTANCE_SEALED: 'كشف التوريد مرحّل أو ملغى ولا يمكن تعديله.',
  EXCEPTION_CLOSED: 'هذا الاستثناء مغلق بالفعل.',
  SHIPMENT_ALREADY_SETTLED: 'إحدى الشحنات المختارة مُسوّاة بالفعل في كشف توريد سابق.',
  REMITTANCE_NEGATIVE_NET: 'صافي المبلغ الداخل للخزينة سالب. راجع العمولة والرسوم.',
  REMITTANCE_ZERO_AMOUNT: 'لا يمكن اعتماد كشف توريد بمبلغ إجمالي صفر.',
  CLAIM_OFFSET_EXCEEDS_BALANCE: 'مبلغ مقاصة المطالبات يتجاوز رصيد المطالبات المفتوح على الشركة.',
  CLAIM_COLLECT_EXCEEDS_BALANCE: 'مبلغ التحصيل يتجاوز رصيد المطالبات المفتوح على الشركة.',
  SHORT_MUST_USE_WRITEOFF: 'العجز لا يُغلق مباشرة؛ استخدم إجراء «شطب العجز» المستقل.',
  INVALID_EXCEPTION_ACTION: 'هذا الإجراء غير متاح لهذا النوع من الاستثناء.',
  NOT_A_SHORTAGE: 'هذا الاستثناء ليس عجزاً.',
  COURIER_MISMATCH: 'الشحنة المختارة لا تتبع هذه الشركة أو المندوب.',
};

function remError(e) {
  const why = e?.details?.reason;
  if (why && REM_ERR[why]) return REM_ERR[why];
  if (e?.code === 'SOD_CONFLICT') return 'يلزم موظف آخر غير من سجّل التوريد لإتمام هذا الإجراء (فصل المهام).';
  return orderError(e);
}

const REM_STATUS = { draft: 'مسودة', settled: 'مرحّل', cancelled: 'ملغى' };
const MATCH_LABEL = {
  matched: 'مطابق',
  short: 'عجز',
  over: 'زيادة',
  unknown_waybill: 'بوليصة مجهولة',
  duplicate_in_file: 'مكرر في الملف',
  already_settled: 'مسوّاة مسبقاً',
};
const EXC_KIND = { short: 'عجز', over: 'زيادة', unknown_waybill: 'بوليصة مجهولة', duplicate: 'مكرر' };
const EXC_STATUS = {
  open: 'مفتوح',
  resolved: 'محلول',
  written_off: 'مشطوب',
  refunded: 'مردود',
  income_recognized: 'إيراد آخر',
  cancelled: 'ملغى',
};
const EV_TYPE = {
  dispatched: 'خروج للتوصيل',
  in_transit: 'في الطريق',
  attempt: 'محاولة تسليم',
  delivered: 'تم التسليم',
  partial: 'تسليم جزئي',
  returning: 'قيد الإرجاع',
  returned: 'تم الإرجاع',
  lost: 'فقد أو تلف',
  remitted: 'تم التوريد',
};

const opt = (value, label, selected) => h('option', { value, selected: value === selected }, label);
const hashParam = (k) => new URLSearchParams((window.location.hash.split('?')[1]) || '').get(k);
const todayIso = () => new Date().toISOString().slice(0, 10);
const badgeClass = (st) => {
  if (st === 'settled' || st === 'matched' || st === 'applied' || st === 'resolved') return 'qd-chip qd-chip-ok';
  if (st === 'draft' || st === 'held' || st === 'over' || st === 'refunded' || st === 'income_recognized') return 'qd-chip qd-chip-info';
  return 'qd-chip qd-chip-warn';
};

/** قراءة سطور ملف جدولي بسيط (فاصلة أو فاصلة منقوطة أو تبويب): بوليصة، مبلغ مورَّد، عمولة، رسوم */
function parseTableFile(text) {
  const raw = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    const sep = raw[i].includes('\t') ? '\t' : raw[i].includes(';') ? ';' : ',';
    const cols = raw[i].split(sep).map((c) => c.trim().replace(/^"|"$/g, ''));
    if (cols.length < 2) continue;
    const amt = Number(cols[1].replace(/,/g, ''));
    if (i === 0 && Number.isNaN(amt)) continue; // سطر العناوين
    if (!cols[0] || Number.isNaN(amt) || amt < 0) continue;
    out.push({
      waybill: cols[0],
      reported_amount: amt,
      commission: cols[2] && !Number.isNaN(Number(cols[2])) ? Math.max(0, Number(cols[2])) : 0,
      fees: cols[3] && !Number.isNaN(Number(cols[3])) ? Math.max(0, Number(cols[3])) : 0,
    });
  }
  return out;
}

registerPage('remittances', (container) => {
  const canRecord = hasAny(['courier.remittance.record']);
  const canSettle = hasAny(['courier.remittance.settle']);
  const canResolve = hasAny(['courier.remittance.resolve']);
  const canWriteOff = hasAny(['courier.short.writeoff']);
  const canOverIncome = hasAny(['courier.over.income']);
  const canEvent = hasAny(['courier.events.record']);

  let activeTab = hashParam('tab') || 'remittances';
  if (!['remittances', 'exceptions', 'statement', 'events'].includes(activeTab)) activeTab = 'remittances';
  let filterCourier = hashParam('courier') || '';
  let filterStatus = '';
  let filterKind = '';
  let filterQ = '';
  let stmtFrom = '';
  let stmtTo = '';

  let couriers = [];
  let treasuries = [];

  const page = h('div.qd-page.qd-or');
  mount(container, page);

  async function ensureLookups() {
    const [cRes, tRes] = await Promise.all([
      list(`${base()}/couriers`).then((b) => b.items || []).catch(() => []),
      list(`${base()}/treasuries`).then((b) => b.items || []).catch(() => []),
    ]);
    couriers = cRes;
    treasuries = tRes.filter((t) => t.status !== 'inactive');
  }

  function setTab(tab) {
    activeTab = tab;
    load();
  }

  function headerAndTabs() {
    const tabs = [
      { key: 'remittances', label: 'كشوف التوريد' },
      { key: 'exceptions', label: 'الاستثناءات' },
      { key: 'statement', label: 'كشف الحساب الكامل' },
      { key: 'events', label: 'سجل أحداث التوصيل' },
    ];
    return [
      h('div.qd-or-head', {},
        h('h1', {}, 'التوريد والتسوية'),
        h('div.qd-actions', {},
          canRecord ? h('button.qd-btn.qd-btn-primary', { type: 'button', on: { click: () => openNewRemittance('manual') } }, '+ كشف توريد جديد') : null,
          canRecord ? h('button.qd-btn', { type: 'button', on: { click: () => openNewRemittance('import') } }, 'استيراد ملف كشف') : null,
          canResolve ? h('button.qd-btn', { type: 'button', on: { click: () => openCollectClaim() } }, 'تحصيل تعويض فقد') : null,
          canEvent ? h('button.qd-btn', { type: 'button', on: { click: () => openRecordEvent() } }, '+ تسجيل حدث توصيل') : null)),
      h('div.qd-tabs', { role: 'tablist' }, ...tabs.map((t) => h('button.qd-tab' + (activeTab === t.key ? '.active' : ''), {
        type: 'button',
        role: 'tab',
        'aria-selected': activeTab === t.key ? 'true' : 'false',
        on: { click: () => setTab(t.key) },
      }, t.label))),
    ];
  }

  async function load() {
    mount(page, [...headerAndTabs(), h('p.qd-muted', {}, 'جارٍ التحميل…')]);
    if (!couriers.length) await ensureLookups();
    if (activeTab === 'remittances') await renderRemittances();
    else if (activeTab === 'exceptions') await renderExceptions();
    else if (activeTab === 'statement') await renderStatement();
    else await renderEvents();
  }

  // ---- تبويب 1: كشوف التوريد ----
  async function renderRemittances() {
    const qs = new URLSearchParams();
    if (filterQ) qs.set('q', filterQ);
    if (filterCourier) qs.set('courier', filterCourier);
    if (filterStatus) qs.set('status', filterStatus);
    let rows = [];
    let openExc = [];
    try {
      [rows, openExc] = await Promise.all([
        list(`${base()}/remittances${qs.toString() ? `?${qs}` : ''}`).then((b) => b.items || []),
        list(`${base()}/remittance-exceptions?status=open`).then((b) => b.items || []).catch(() => []),
      ]);
    } catch (e) { mount(page, [...headerAndTabs(), errorBox(remError(e))]); return; }

    const settledGross = rows.filter((r) => r.status === 'settled').reduce((a, r) => a + Number(r.gross_amount || 0), 0);
    const settledFees = rows.filter((r) => r.status === 'settled').reduce((a, r) => a + Number(r.commission || 0) + Number(r.fees || 0), 0);
    const draftsCnt = rows.filter((r) => r.status === 'draft').length;

    const strip = h('div.qd-or-strip', {},
      h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'إجمالي المورَّد المرحّل'), h('b', {}, money(settledGross))),
      h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'العمولات والرسوم'), h('b', {}, money(settledFees))),
      h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'مسودات بانتظار الاعتماد'), h('b', {}, String(draftsCnt))),
      h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'استثناءات مفتوحة'), h('b', { class: openExc.length ? 'qd-or-bad' : 'qd-or-ok' }, String(openExc.length))));

    const filters = h('div.qd-card.qd-filters', {},
      h('select', { 'aria-label': 'شركة التوصيل أو المندوب', on: { change: (e) => { filterCourier = e.target.value; renderRemittances(); } } },
        opt('', 'كل شركات التوصيل والمناديب', filterCourier),
        ...couriers.map((c) => opt(c.id, c.name, filterCourier))),
      h('select', { 'aria-label': 'الحالة', on: { change: (e) => { filterStatus = e.target.value; renderRemittances(); } } },
        opt('', 'كل الحالات', filterStatus),
        opt('draft', 'مسودة', filterStatus),
        opt('settled', 'مرحّل', filterStatus),
        opt('cancelled', 'ملغى', filterStatus)),
      h('input', { type: 'search', placeholder: 'بحث برقم السند أو المرجع…', value: filterQ, on: { change: (e) => { filterQ = e.target.value.trim(); renderRemittances(); } } }));

    const table = rows.length
      ? h('div.qd-table-wrap', {}, h('table.qd-table', {},
        h('thead', {}, h('tr', {},
          h('th', {}, 'رقم السند'), h('th', {}, 'الشركة / المندوب'), h('th', {}, 'التاريخ'),
          h('th', {}, 'إجمالي المحصّل'), h('th', {}, 'العمولة والرسوم'), h('th', {}, 'صافي الخزينة'),
          h('th', {}, 'الحالة'), h('th', {}, 'الاستثناءات'), h('th', {}, ''))),
        h('tbody', {}, ...rows.map((r) => h('tr', {},
          h('td', {}, h('b', {}, r.number)),
          h('td', {}, r.courier_name),
          h('td', {}, dateOnly(r.remittance_date)),
          h('td', {}, money(r.gross_amount)),
          h('td', {}, money(Number(r.commission || 0) + Number(r.fees || 0))),
          h('td', {}, h('b', {}, money(r.net_amount))),
          h('td', {}, h('span', { class: badgeClass(r.status) }, REM_STATUS[r.status] || r.status)),
          h('td', {}, r.exceptions_count > 0 ? h('span.qd-chip.qd-chip-warn', {}, String(r.exceptions_count)) : '—'),
          h('td', {}, h('button.qd-btn.qd-btn-sm', { type: 'button', on: { click: () => openRemittanceDetail(r.id) } }, 'عرض')))))))
      : h('div.qd-card.qd-empty', {}, 'لا توجد كشوف توريد بعد.');

    mount(page, [...headerAndTabs(), strip, filters, table]);
  }

  async function openRemittanceDetail(remId) {
    let data;
    try { data = (await list(`${base()}/remittances/${remId}`)).remittance; }
    catch (e) { toast(remError(e)); return; }
    if (!data) return;

    openDialog((panel, close) => {
      const msg = h('div');
      const settleBtn = data.status === 'draft' && canSettle ? h('button.qd-btn.qd-btn-primary', {
        type: 'button',
        on: {
          click: async () => {
            const r = await run('courier.settle_remittance', { remittance: data.id, version: data.version }, msg);
            if (!r.ok) { mount(msg, [errorBox(remError(r.error))]); return; }
            toast('تم اعتماد وترحيل كشف التوريد.');
            close();
            load();
          },
        },
      }, 'اعتماد وترحيل القيد') : null;

      const cancelBtn = data.status === 'draft' && (canSettle || canRecord) ? h('button.qd-btn', {
        type: 'button',
        on: {
          click: async () => {
            const r = await run('courier.cancel_remittance', { remittance: data.id, reason: 'إلغاء المسودة قبل الاعتماد' }, msg);
            if (!r.ok) { mount(msg, [errorBox(remError(r.error))]); return; }
            toast('تم إلغاء المسودة.');
            close();
            load();
          },
        },
      }, 'إلغاء المسودة') : null;

      mount(panel, [
        h('div.qd-inv-wbtop', {},
          h('h2', {}, `كشف توريد ${data.number}`),
          data.entry && hasAny(['accounting.rules.manage', 'reports.finance'])
            ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => { close(); location.hash = `#/accounting/journal?entry=${data.entry}`; } } }, 'عرض القيد المحاسبي')
            : null),
        h('div.qd-or-kvgrid', {},
          h('div.qd-or-kv', {}, h('span', {}, 'الشركة / المندوب'), h('b', {}, data.courierName)),
          h('div.qd-or-kv', {}, h('span', {}, 'الخزينة'), h('b', {}, data.treasuryName)),
          h('div.qd-or-kv', {}, h('span', {}, 'التاريخ'), h('b', {}, dateOnly(data.date))),
          h('div.qd-or-kv', {}, h('span', {}, 'الحالة'), h('b', {}, REM_STATUS[data.status] || data.status)),
          h('div.qd-or-kv', {}, h('span', {}, 'إجمالي المحصّل'), h('b', {}, money(data.gross))),
          h('div.qd-or-kv', {}, h('span', {}, 'العمولة'), h('b', {}, money(data.commission))),
          h('div.qd-or-kv', {}, h('span', {}, 'الرسوم'), h('b', {}, money(data.fees))),
          h('div.qd-or-kv', {}, h('span', {}, 'مقاصة المطالبات'), h('b', {}, money(data.claimOffset))),
          h('div.qd-or-kv', {}, h('span', {}, 'صافي الداخل للخزينة'), h('b', {}, money(data.net)))),
        h('div.qd-table-wrap', {}, h('table.qd-table', {},
          h('thead', {}, h('tr', {},
            h('th', {}, '#'), h('th', {}, 'الشحنة / البوليصة'), h('th', {}, 'المتوقع'),
            h('th', {}, 'المورَّد'), h('th', {}, 'الفرق'), h('th', {}, 'المطابقة'))),
          h('tbody', {}, ...(data.lines || []).map((l) => h('tr', {},
            h('td', {}, String(l.line)),
            h('td', {}, l.shipmentNumber || l.waybill || '—'),
            h('td', {}, money(l.expected)),
            h('td', {}, money(l.reported)),
            h('td', {}, money(l.variance)),
            h('td', {}, h('span', { class: badgeClass(l.matchStatus) }, MATCH_LABEL[l.matchStatus] || l.matchStatus))))))),
        msg,
        h('div.qd-dialog-actions', {}, settleBtn, cancelBtn, h('button.qd-btn', { type: 'button', on: { click: close } }, 'إغلاق')),
      ]);
    });
  }

  function openNewRemittance(mode) {
    if (!couriers.length) { toast('أضف شركة توصيل أو مندوباً أولاً.'); return; }
    if (!treasuries.length) { toast('أضف خزينة نشطة أولاً.'); return; }

    openDialog((panel, close) => {
      const msg = h('div');
      let selCourier = filterCourier || couriers[0].id;
      let selTreasury = treasuries[0].id;
      let remDate = todayIso();
      let extRef = '';
      let claimOffset = 0;
      let hdrComm = '';
      let hdrFees = '';
      let note = '';
      let lines = [];
      let unsettled = [];

      const linesBox = h('div');
      const previewBox = h('div.qd-or-strip');

      async function loadUnsettled() {
        unsettled = await list(`${base()}/unsettled-shipments?courier=${selCourier}`).then((b) => b.items || []).catch(() => []);
        if (mode === 'manual') {
          lines = unsettled.map((s) => ({
            selected: true,
            shipment: s.id,
            waybill: s.waybill_no || s.number,
            expected: Number(s.cod_amount || 0),
            reported_amount: Number(s.cod_amount || 0),
            commission: Number(s.store_fee || 0),
            fees: 0,
          }));
        }
        paintLines();
      }

      function computeTotals() {
        const active = lines.filter((l) => l.selected !== false);
        const gross = active.reduce((a, l) => a + Number(l.reported_amount || 0), 0);
        const sumComm = active.reduce((a, l) => a + Number(l.commission || 0), 0);
        const sumFees = active.reduce((a, l) => a + Number(l.fees || 0), 0);
        const comm = hdrComm !== '' ? num(hdrComm) : sumComm;
        const fees = hdrFees !== '' ? num(hdrFees) : sumFees;
        const net = gross + Number(claimOffset || 0) - comm - fees;
        return { count: active.length, gross, comm, fees, net };
      }

      function paintPreview() {
        const t = computeTotals();
        mount(previewBox, [
          h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'السطور المختارة'), h('b', {}, String(t.count))),
          h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'إجمالي المحصّل'), h('b', {}, money(t.gross))),
          h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'العمولة + الرسوم'), h('b', {}, money(t.comm + t.fees))),
          h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'صافي الخزينة'), h('b', { class: t.net < 0 ? 'qd-or-bad' : 'qd-or-ok' }, money(t.net))),
        ]);
      }

      function paintLines() {
        paintPreview();
        if (!lines.length) {
          mount(linesBox, [h('p.qd-muted', {}, mode === 'import' ? 'اختر ملف كشف التوريد الجدولي لمعاينة السطور.' : 'لا توجد شحنات مسلَّمة غير مورَّدة لهذا المندوب. يمكنك إضافة سطر يدوي.')]);
          return;
        }
        mount(linesBox, [h('div.qd-table-wrap', {}, h('table.qd-table', {},
          h('thead', {}, h('tr', {},
            h('th', {}, ''), h('th', {}, 'البوليصة / الشحنة'), h('th', {}, 'المتوقع'),
            h('th', {}, 'المورَّد'), h('th', {}, 'العمولة'), h('th', {}, 'الرسوم'))),
          h('tbody', {}, ...lines.map((l, idx) => h('tr', {},
            h('td', {}, h('input', { type: 'checkbox', checked: l.selected !== false, on: { change: (e) => { l.selected = e.target.checked; paintPreview(); } } })),
            h('td', {}, l.shipment ? (l.waybill || '—') : h('input', { value: l.waybill || '', placeholder: 'رقم البوليصة', on: { input: (e) => { l.waybill = e.target.value.trim(); } } })),
            h('td', {}, l.expected !== undefined ? money(l.expected) : '—'),
            h('td', {}, h('input', { type: 'number', step: '0.001', dir: 'ltr', value: String(l.reported_amount), on: { input: (e) => { l.reported_amount = num(e.target.value); paintPreview(); } } })),
            h('td', {}, h('input', { type: 'number', step: '0.001', dir: 'ltr', value: String(l.commission || 0), on: { input: (e) => { l.commission = num(e.target.value); paintPreview(); } } })),
            h('td', {}, h('input', { type: 'number', step: '0.001', dir: 'ltr', value: String(l.fees || 0), on: { input: (e) => { l.fees = num(e.target.value); paintPreview(); } } })))))))]);
      }

      const fileInput = mode === 'import' ? field('ملف الكشف الجدولي (بوليصة، مبلغ، عمولة، رسوم)', h('input', {
        type: 'file',
        accept: '.csv,.txt,text/csv,text/plain',
        on: {
          change: async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const text = await f.text();
            const parsed = parseTableFile(text);
            lines = parsed.map((p) => ({ selected: true, ...p }));
            paintLines();
          },
        },
      })) : null;

      async function save(andSettle) {
        const active = lines.filter((l) => l.selected !== false).map((l) => ({
          ...(l.shipment ? { shipment: l.shipment } : {}),
          ...(l.waybill ? { waybill: l.waybill } : {}),
          reported_amount: Number(l.reported_amount || 0),
          commission: Number(l.commission || 0),
          fees: Number(l.fees || 0),
        }));
        if (!active.length) { mount(msg, [errorBox('اختر سطراً واحداً على الأقل.')]); return; }
        const payload = {
          courier: selCourier,
          treasury: selTreasury,
          date: remDate,
          source: mode,
          ...(extRef ? { external_ref: extRef } : {}),
          ...(hdrComm !== '' ? { commission: num(hdrComm) } : {}),
          ...(hdrFees !== '' ? { fees: num(hdrFees) } : {}),
          ...(claimOffset > 0 ? { claim_offset: claimOffset } : {}),
          ...(note ? { note } : {}),
          lines: active,
        };
        const r = await run('courier.record_remittance', payload, msg);
        if (!r.ok) { mount(msg, [errorBox(remError(r.error))]); return; }
        if (andSettle && canSettle) {
          const s = await run('courier.settle_remittance', { remittance: r.result.id, version: 1 }, msg);
          if (!s.ok) { mount(msg, [errorBox(remError(s.error))]); return; }
          toast('تم تسجيل واعتماد كشف التوريد.');
        } else {
          toast('تم حفظ مسودة كشف التوريد.');
        }
        close();
        load();
      }

      mount(panel, [
        h('h2', {}, mode === 'import' ? 'استيراد كشف توريد من ملف' : 'كشف توريد جديد'),
        h('div.qd-form-grid', {},
          field('شركة التوصيل / المندوب', h('select', { on: { change: (e) => { selCourier = e.target.value; loadUnsettled(); } } },
            ...couriers.map((c) => opt(c.id, c.name, selCourier)))),
          field('الخزينة المستقبلة', h('select', { on: { change: (e) => { selTreasury = e.target.value; } } },
            ...treasuries.map((t) => opt(t.id, t.name, selTreasury)))),
          field('تاريخ التوريد', h('input', { type: 'date', value: remDate, on: { change: (e) => { remDate = e.target.value; } } })),
          field('مرجع كشف الشركة (اختياري)', h('input', { value: extRef, placeholder: 'رقم الكشف أو الحوالة', on: { input: (e) => { extRef = e.target.value.trim(); } } })),
          field('عمولة إجمالية (اتركها فارغة لمجموع السطور)', h('input', { type: 'number', step: '0.001', dir: 'ltr', on: { input: (e) => { hdrComm = e.target.value; paintPreview(); } } })),
          field('رسوم إضافية (اختياري)', h('input', { type: 'number', step: '0.001', dir: 'ltr', on: { input: (e) => { hdrFees = e.target.value; paintPreview(); } } })),
          field('مقاصة من مطالبات الفقد (اختياري)', h('input', { type: 'number', step: '0.001', dir: 'ltr', value: '0', on: { input: (e) => { claimOffset = num(e.target.value); paintPreview(); } } })),
          field('ملاحظة', h('input', { on: { input: (e) => { note = e.target.value.trim(); } } }))),
        fileInput,
        previewBox,
        h('div.qd-actions', {},
          h('button.qd-btn.qd-btn-sm', {
            type: 'button',
            on: { click: () => { lines.push({ selected: true, waybill: '', reported_amount: 0, commission: 0, fees: 0 }); paintLines(); } },
          }, '+ إضافة سطر بوليصة يدوي')),
        linesBox,
        msg,
        h('div.qd-dialog-actions', {},
          h('button.qd-btn', { type: 'button', on: { click: () => save(false) } }, 'حفظ كمسودة'),
          canSettle ? h('button.qd-btn.qd-btn-primary', { type: 'button', on: { click: () => save(true) } }, 'حفظ واعتماد فوري') : null,
          h('button.qd-btn', { type: 'button', on: { click: close } }, 'إلغاء')),
      ]);
      loadUnsettled();
    });
  }

  // ---- تبويب 2: الاستثناءات ----
  async function renderExceptions() {
    const qs = new URLSearchParams();
    if (filterCourier) qs.set('courier', filterCourier);
    if (filterStatus) qs.set('status', filterStatus);
    if (filterKind) qs.set('kind', filterKind);
    let rows = [];
    try { rows = await list(`${base()}/remittance-exceptions${qs.toString() ? `?${qs}` : ''}`).then((b) => b.items || []); }
    catch (e) { mount(page, [...headerAndTabs(), errorBox(remError(e))]); return; }

    const filters = h('div.qd-card.qd-filters', {},
      h('select', { 'aria-label': 'الشركة أو المندوب', on: { change: (e) => { filterCourier = e.target.value; renderExceptions(); } } },
        opt('', 'كل شركات التوصيل والمناديب', filterCourier),
        ...couriers.map((c) => opt(c.id, c.name, filterCourier))),
      h('select', { 'aria-label': 'نوع الاستثناء', on: { change: (e) => { filterKind = e.target.value; renderExceptions(); } } },
        opt('', 'كل الأنواع', filterKind),
        opt('short', 'عجز', filterKind),
        opt('over', 'زيادة', filterKind),
        opt('unknown_waybill', 'بوليصة مجهولة', filterKind),
        opt('duplicate', 'مكرر', filterKind)),
      h('select', { 'aria-label': 'الحالة', on: { change: (e) => { filterStatus = e.target.value; renderExceptions(); } } },
        opt('', 'كل الحالات', filterStatus),
        opt('open', 'مفتوح', filterStatus),
        opt('resolved', 'محلول', filterStatus),
        opt('written_off', 'مشطوب', filterStatus),
        opt('refunded', 'مردود', filterStatus),
        opt('income_recognized', 'إيراد آخر', filterStatus)));

    const table = rows.length
      ? h('div.qd-table-wrap', {}, h('table.qd-table', {},
        h('thead', {}, h('tr', {},
          h('th', {}, 'كشف التوريد'), h('th', {}, 'الشركة / المندوب'), h('th', {}, 'البوليصة'),
          h('th', {}, 'النوع'), h('th', {}, 'المبلغ'), h('th', {}, 'الحالة'), h('th', {}, 'الإجراء'))),
        h('tbody', {}, ...rows.map((r) => h('tr', {},
          h('td', {}, r.remittance_number),
          h('td', {}, r.courier_name),
          h('td', {}, r.shipment_number || r.waybill_no || '—'),
          h('td', {}, h('span.qd-chip.qd-chip-warn', {}, EXC_KIND[r.kind] || r.kind)),
          h('td', {}, h('b', {}, money(r.amount))),
          h('td', {}, h('span', { class: badgeClass(r.status) }, EXC_STATUS[r.status] || r.status)),
          h('td', {}, r.status === 'open' ? exceptionActions(r) : (r.resolution || '—')))))))
      : h('div.qd-card.qd-empty', {}, 'لا توجد استثناءات مطابقة للتصفية الحالية.');

    mount(page, [...headerAndTabs(), filters, table]);
  }

  function exceptionActions(r) {
    const btns = [];
    if (r.kind === 'short' && canWriteOff) {
      btns.push(h('button.qd-btn.qd-btn-sm', { type: 'button', on: { click: () => openWriteOffShort(r) } }, 'شطب العجز'));
    }
    if (r.kind === 'over') {
      if (canResolve) btns.push(h('button.qd-btn.qd-btn-sm', { type: 'button', on: { click: () => openResolveException(r, 'refund') } }, 'رد الزيادة'));
      if (canOverIncome) btns.push(h('button.qd-btn.qd-btn-sm', { type: 'button', on: { click: () => openResolveException(r, 'income') } }, 'إثبات كإيراد آخر'));
    }
    if (r.kind === 'unknown_waybill' && canResolve) {
      btns.push(h('button.qd-btn.qd-btn-sm', { type: 'button', on: { click: () => openResolveException(r, 'match') } }, 'ربط بشحنة'));
      btns.push(h('button.qd-btn.qd-btn-sm', { type: 'button', on: { click: () => openResolveException(r, 'refund') } }, 'رد المبلغ'));
    }
    if (r.kind === 'duplicate' && canResolve) {
      btns.push(h('button.qd-btn.qd-btn-sm', { type: 'button', on: { click: () => openResolveException(r, 'close') } }, 'إغلاق المكرر'));
    }
    return h('div.qd-actions', {}, ...btns);
  }

  function openWriteOffShort(exc) {
    openDialog((panel, close) => {
      const msg = h('div');
      let reason = '';
      mount(panel, [
        h('h2', {}, `شطب عجز توريد (${money(exc.amount)})`),
        h('p.qd-muted', {}, 'يتطلب شطب العجز تحققاً إضافياً وموظفاً مختلفاً عن من سجّل كشف التوريد.'),
        field('سبب الشطب (إلزامي)', h('input', { placeholder: 'اشرح سبب الشطب…', on: { input: (e) => { reason = e.target.value.trim(); } } })),
        msg,
        h('div.qd-dialog-actions', {},
          h('button.qd-btn.qd-btn-primary', {
            type: 'button',
            on: { click: async () => {
              const r = await run('courier.write_off_short', { exception: exc.id, reason }, msg, { mfa: true });
              if (!r.ok) { mount(msg, [errorBox(remError(r.error))]); return; }
              toast('تم شطب العجز وترحيل قيده.');
              close();
              load();
            } },
          }, 'تأكيد الشطب'),
          h('button.qd-btn', { type: 'button', on: { click: close } }, 'إلغاء')),
      ]);
    });
  }

  function openResolveException(exc, action) {
    const titles = { match: 'ربط البوليصة بشحنة', close: 'إغلاق سطر مكرر', refund: 'رد مبلغ الزيادة للشركة', income: 'إثبات الزيادة كإيراد آخر' };
    openDialog(async (panel, close) => {
      const msg = h('div');
      let reason = '';
      let selTreasury = treasuries[0]?.id || '';
      let selShipment = '';
      let unsettled = [];
      if (action === 'match') {
        unsettled = await list(`${base()}/unsettled-shipments?courier=${exc.courier_id}`).then((b) => b.items || []).catch(() => []);
        selShipment = unsettled[0]?.id || '';
      }
      mount(panel, [
        h('h2', {}, `${titles[action]} (${money(exc.amount)})`),
        action === 'match' ? field('الشحنة المطابقة', h('select', { on: { change: (e) => { selShipment = e.target.value; } } },
          ...unsettled.map((s) => opt(s.id, `${s.number} — ${s.customer_name} (${money(s.cod_amount)})`, selShipment)))) : null,
        action === 'refund' ? field('الخزينة', h('select', { on: { change: (e) => { selTreasury = e.target.value; } } },
          ...treasuries.map((t) => opt(t.id, t.name, selTreasury)))) : null,
        field('السبب / التوضيح (إلزامي)', h('input', { placeholder: 'اكتب سبب المعالجة…', on: { input: (e) => { reason = e.target.value.trim(); } } })),
        msg,
        h('div.qd-dialog-actions', {},
          h('button.qd-btn.qd-btn-primary', {
            type: 'button',
            on: { click: async () => {
              const payload = {
                exception: exc.id,
                action,
                reason,
                ...(action === 'match' ? { shipment: selShipment } : {}),
                ...(action === 'refund' ? { treasury: selTreasury } : {}),
              };
              const r = await run('courier.resolve_exception', payload, msg, { mfa: action === 'income' });
              if (!r.ok) { mount(msg, [errorBox(remError(r.error))]); return; }
              toast('تمت معالجة الاستثناء بنجاح.');
              close();
              load();
            } },
          }, 'تنفيذ'),
          h('button.qd-btn', { type: 'button', on: { click: close } }, 'إلغاء')),
      ]);
    });
  }

  function openCollectClaim() {
    if (!couriers.length || !treasuries.length) { toast('تأكد من وجود شركة توصيل وخزينة نشطة.'); return; }
    openDialog((panel, close) => {
      const msg = h('div');
      let selCourier = filterCourier || couriers[0].id;
      let selTreasury = treasuries[0].id;
      let amount = 0;
      let note = '';
      mount(panel, [
        h('h2', {}, 'تحصيل تعويض فقد أو تلف'),
        h('div.qd-form-grid', {},
          field('شركة التوصيل / المندوب', h('select', { on: { change: (e) => { selCourier = e.target.value; } } },
            ...couriers.map((c) => opt(c.id, `${c.name} (المطالبات: ${money(c.claims)})`, selCourier)))),
          field('الخزينة المستقبلة', h('select', { on: { change: (e) => { selTreasury = e.target.value; } } },
            ...treasuries.map((t) => opt(t.id, t.name, selTreasury)))),
          field('المبلغ المحصّل', h('input', { type: 'number', step: '0.001', dir: 'ltr', on: { input: (e) => { amount = num(e.target.value); } } })),
          field('ملاحظة (اختياري)', h('input', { on: { input: (e) => { note = e.target.value.trim(); } } }))),
        msg,
        h('div.qd-dialog-actions', {},
          h('button.qd-btn.qd-btn-primary', {
            type: 'button',
            on: { click: async () => {
              const r = await run('courier.collect_claim', { courier: selCourier, treasury: selTreasury, amount, ...(note ? { note } : {}) }, msg);
              if (!r.ok) { mount(msg, [errorBox(remError(r.error))]); return; }
              toast('تم تحصيل التعويض وإيداعه في الخزينة.');
              close();
              load();
            } },
          }, 'تحصيل'),
          h('button.qd-btn', { type: 'button', on: { click: close } }, 'إلغاء')),
      ]);
    });
  }

  // ---- تبويب 3: كشف الحساب الكامل ----
  async function renderStatement() {
    if (!couriers.length) { mount(page, [...headerAndTabs(), h('div.qd-card.qd-empty', {}, 'لا توجد شركات توصيل أو مناديب بعد.')]); return; }
    if (!filterCourier) filterCourier = couriers[0].id;

    const qs = new URLSearchParams();
    if (stmtFrom) qs.set('from', stmtFrom);
    if (stmtTo) qs.set('to', stmtTo);

    let st;
    try { st = (await list(`${base()}/couriers/${filterCourier}/statement${qs.toString() ? `?${qs}` : ''}`)).statement; }
    catch (e) { mount(page, [...headerAndTabs(), errorBox(remError(e))]); return; }

    const controls = h('div.qd-card.qd-filters', {},
      h('select', { 'aria-label': 'الشركة أو المندوب', on: { change: (e) => { filterCourier = e.target.value; renderStatement(); } } },
        ...couriers.map((c) => opt(c.id, c.name, filterCourier))),
      h('input', { type: 'date', 'aria-label': 'من تاريخ', value: stmtFrom, on: { change: (e) => { stmtFrom = e.target.value; renderStatement(); } } }),
      h('input', { type: 'date', 'aria-label': 'إلى تاريخ', value: stmtTo, on: { change: (e) => { stmtTo = e.target.value; renderStatement(); } } }),
      h('button.qd-btn', { type: 'button', on: { click: () => window.print() } }, 'طباعة كشف الحساب'),
      h('button.qd-btn', {
        type: 'button',
        on: {
          click: () => {
            const summary = `كشف حساب: ${st.name}\nالمسلَّم: ${money(st.delivered)}\nالمورَّد: ${money(st.remitted)}\nالعمولات والرسوم: ${money(Number(st.commissions) + Number(st.fees))}\nالمطالبات المفتوحة: ${money(st.claimsBalance)}\nصافي الرصيد: ${money(st.netBalance)} ${st.currency}`;
            navigator.clipboard?.writeText(summary).then(() => toast('تم نسخ ملخص كشف الحساب لمشاركته.')).catch(() => toast(summary));
          },
        },
      }, 'نسخ ملخص الكشف'));

    const strip = h('div.qd-or-strip', {},
      h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'المسلَّم للزبائن'), h('b', {}, money(st.delivered))),
      h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'المورَّد'), h('b', {}, money(st.remitted))),
      h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'العمولات والرسوم'), h('b', {}, money(Number(st.commissions) + Number(st.fees)))),
      h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'مطالبات الفقد (المتبقي)'), h('b', {}, money(st.claimsBalance))),
      h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'العجز المشطوب'), h('b', {}, money(st.shortWrittenOff))),
      h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'الاستثناءات المفتوحة'), h('b', {}, money(st.openExceptions?.total))),
      h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'صافي الرصيد'), h('b', {}, money(st.netBalance))),
      h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'مطابقة حساب العهدة'),
        st.clearingReconciled ? h('b.qd-or-ok', {}, 'مطابق ✓') : h('b.qd-or-bad', {}, 'يوجد فرق')));

    const moves = st.movements || [];
    const table = moves.length
      ? h('div.qd-table-wrap', {}, h('table.qd-table', {},
        h('thead', {}, h('tr', {},
          h('th', {}, 'التاريخ'), h('th', {}, 'البيان'), h('th', {}, 'الحساب'),
          h('th', {}, 'مدين'), h('th', {}, 'دائن'), h('th', {}, 'الرصيد الجاري'))),
        h('tbody', {}, ...moves.map((m) => h('tr', {},
          h('td', {}, dateOnly(m.date)),
          h('td', {}, m.description || '—'),
          h('td', {}, m.account),
          h('td', {}, Number(m.debit) > 0 ? money(m.debit) : '—'),
          h('td', {}, Number(m.credit) > 0 ? money(m.credit) : '—'),
          h('td', {}, h('b', {}, money(m.balance))))))))
      : h('div.qd-card.qd-empty', {}, 'لا توجد حركات مالية مسجّلة في هذه الفترة.');

    mount(page, [...headerAndTabs(), controls, strip, table]);
  }

  // ---- تبويب 4: سجل أحداث التوصيل ----
  async function renderEvents() {
    const qs = new URLSearchParams();
    if (filterCourier) qs.set('courier', filterCourier);
    if (filterStatus === 'applied' || filterStatus === 'held') qs.set('status', filterStatus);
    let rows = [];
    try { rows = await list(`${base()}/courier-events${qs.toString() ? `?${qs}` : ''}`).then((b) => b.items || []); }
    catch (e) { mount(page, [...headerAndTabs(), errorBox(remError(e))]); return; }

    const filters = h('div.qd-card.qd-filters', {},
      h('select', { 'aria-label': 'الشركة أو المندوب', on: { change: (e) => { filterCourier = e.target.value; renderEvents(); } } },
        opt('', 'كل شركات التوصيل والمناديب', filterCourier),
        ...couriers.map((c) => opt(c.id, c.name, filterCourier))),
      h('select', { 'aria-label': 'الحالة', on: { change: (e) => { filterStatus = e.target.value; renderEvents(); } } },
        opt('', 'كل الحالات', filterStatus),
        opt('applied', 'مطبّق', filterStatus),
        opt('held', 'معلّق (بانتظار حدث سابق)', filterStatus)));

    const table = rows.length
      ? h('div.qd-table-wrap', {}, h('table.qd-table', {},
        h('thead', {}, h('tr', {},
          h('th', {}, 'معرّف الحدث'), h('th', {}, 'الشركة / المندوب'), h('th', {}, 'الشحنة / البوليصة'),
          h('th', {}, 'الحدث'), h('th', {}, 'الحالة'), h('th', {}, 'التفاصيل'))),
        h('tbody', {}, ...rows.map((r) => h('tr', {},
          h('td', {}, h('code', {}, r.event_id)),
          h('td', {}, r.courier_name),
          h('td', {}, r.shipment_number || r.waybill_no || '—'),
          h('td', {}, EV_TYPE[r.event_type] || r.event_type),
          h('td', {}, h('span', { class: badgeClass(r.status) }, r.status === 'applied' ? 'مطبّق' : 'معلّق')),
          h('td', {}, r.held_reason || '—'))))))
      : h('div.qd-card.qd-empty', {}, 'لا توجد أحداث توصيل مسجّلة بعد.');

    mount(page, [...headerAndTabs(), filters, table]);
  }

  function openRecordEvent() {
    if (!couriers.length) { toast('أضف شركة توصيل أولاً.'); return; }
    openDialog((panel, close) => {
      const msg = h('div');
      let selCourier = filterCourier || couriers[0].id;
      let eventId = '';
      let waybill = '';
      let eventType = 'dispatched';
      mount(panel, [
        h('h2', {}, 'تسجيل حدث توصيل'),
        h('div.qd-form-grid', {},
          field('شركة التوصيل / المندوب', h('select', { on: { change: (e) => { selCourier = e.target.value; } } },
            ...couriers.map((c) => opt(c.id, c.name, selCourier)))),
          field('معرّف الحدث الفريد', h('input', { placeholder: 'مثال: EV-1001', on: { input: (e) => { eventId = e.target.value.trim(); } } })),
          field('رقم الشحنة أو البوليصة', h('input', { placeholder: 'رقم البوليصة', on: { input: (e) => { waybill = e.target.value.trim(); } } })),
          field('نوع الحدث', h('select', { on: { change: (e) => { eventType = e.target.value; } } },
            ...Object.entries(EV_TYPE).map(([k, v]) => opt(k, v, eventType))))),
        msg,
        h('div.qd-dialog-actions', {},
          h('button.qd-btn.qd-btn-primary', {
            type: 'button',
            on: { click: async () => {
              const r = await run('courier.record_event', { courier: selCourier, event_id: eventId, waybill, event_type: eventType }, msg);
              if (!r.ok) { mount(msg, [errorBox(remError(r.error))]); return; }
              toast('تم تسجيل الحدث بنجاح.');
              close();
              load();
            } },
          }, 'تسجيل'),
          h('button.qd-btn', { type: 'button', on: { click: close } }, 'إلغاء')),
      ]);
    });
  }

  load();
});
