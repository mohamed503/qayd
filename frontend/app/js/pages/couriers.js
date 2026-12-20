// المبيعات ← المناديب والعربون (R6-8): ملفات المناديب وشركات التوصيل، وأرصدتهم مع سطر «المجموع = حساب العهدة ✓»،
// والبضاعة مع كل مندوب (مخزنه «في الطريق»)، والمطالبات عليه، والعربون المفتوح على الطلبات ومطابقته بحسابه.
// على الجوال: بطاقة لكل مندوب فيها «بضاعة معه» و«المطالبات» أيضاً، لا الجدول.
import { h, mount } from '../dom.js';
import { list } from '../api.js';
import { hasAny, getState } from '../state.js';
import { registerPage } from '../router.js';
import { openDialog } from '../components/dialog.js';
import { toast } from '../components/toast.js';
import { errorBox } from '../components/form.js';
import { money, dateOnly } from '../format.js';
import { base, qty, num } from './inventory-common.js';
import { field } from './finance-common.js';
import { run, orderError, stageName, lookups } from './orders.js';

const KIND = { company: 'شركة توصيل', private: 'مندوب المحل' };
const PRINCIPAL = { courier: 'المندوب (الرسم له)', store: 'المحل (الرسم إيراد)' };
const tel = (p) => (p ? h('span.qd-or-tel', { dir: 'ltr' }, p) : '—');
const kv = (label, value) => h('div.qd-or-kv', {}, h('span', {}, label), h('b', {}, value ?? '—'));
const opt = (value, label, selected) => h('option', { value, selected: value === selected }, label);
const goOrders = (id) => { window.location.hash = `#/sales/orders?stage=out&courier=${id}`; };

registerPage('couriers', (container) => {
  const canManage = hasAny(['courier.manage']);
  const page = h('div.qd-page.qd-or');
  mount(container, page);

  async function load() {
    mount(page, [h('h1', {}, 'المناديب والعربون'), h('p.qd-muted', {}, 'جارٍ التحميل…')]);
    let rows = [];
    let tot = null;
    let dt = null;
    let deps = [];
    try {
      [rows, tot, dt, deps] = await Promise.all([list(`${base()}/couriers`).then((b) => b.items || []), list(`${base()}/courier-totals`).catch(() => null),
        list(`${base()}/deposit-totals`).catch(() => null), list(`${base()}/open-deposits`).then((b) => b.items || []).catch(() => [])]);
    } catch (e) { mount(page, [h('h1', {}, 'المناديب والعربون'), errorBox(orderError(e))]); return; }
    const sum = (k) => rows.reduce((a, r) => a + Number(r[k] || 0), 0);
    const strip = h('div.qd-or-strip', {},
      h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'عهدة المناديب في الدليل'), h('b', {}, money(tot?.custody_account))),
      h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'مجموع أرصدة المناديب'), h('b', {}, money(tot?.custody_parties))),
      h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'المطابقة'), tot?.matches ? h('b.qd-or-ok', {}, 'مطابق ✓') : h('b.qd-or-bad', {}, 'فرق')),
      h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'مطالبات على المناديب'), h('b', {}, money(tot?.claims_account))),
      h('div.qd-card.qd-or-kpi', {}, h('span', {}, 'عربون الزبائن'), h('b', {}, money(dt?.account)), dt && !dt.matches ? h('span.qd-or-bad', {}, ` الطلبات ${money(dt.orders)}`) : null));
    const actions = (r) => [h('button.qd-btn-secondary', { type: 'button', on: { click: () => goOrders(r.id) } }, 'الطلبات'),
      h('button.qd-btn-secondary', { type: 'button', on: { click: () => detail(r) } }, 'التفاصيل'),
      canManage ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => profile(r) } }, 'تعديل') : null];
    const table = h('div.qd-table-wrap.qd-or-ctable', {}, h('table.qd-table', {},
      h('thead', {}, h('tr', {}, ...['المندوب', 'النوع', 'الأصيل في التوصيل', 'الهاتف', 'شحنات معه', 'بضاعة معه', 'المطالبات', 'الرصيد غير المورَّد', ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, ...rows.map((r) => h('tr', {}, h('td', {}, h('b', {}, r.name), r.status !== 'active' ? h('span.qd-chip', {}, ' موقوف') : null), h('td', {}, KIND[r.kind] || r.kind),
        h('td', {}, PRINCIPAL[r.principal] || r.principal), h('td', {}, tel(r.phone)), h('td', {}, String(r.shipments_out)), h('td', {}, money(r.goods_value)),
        h('td', {}, money(r.claims)), h('td', {}, h('b', {}, money(r.custody))), h('td', {}, h('div.qd-or-actions', {}, ...actions(r))))),
      rows.length ? h('tr.qd-or-total', {}, h('td', { colspan: 5 }, h('b', {}, 'الإجمالي = رصيد حسابَي العهدة والمطالبات')), h('td', {}, money(sum('goods_value'))),
        h('td', {}, h('b', {}, money(sum('claims')))), h('td', {}, h('b', {}, money(sum('custody')))), h('td', {})) : null)));
    const cardsEl = h('div.qd-or-ccards', {}, ...rows.map((r) => h('section.qd-card.qd-or-box', { 'aria-label': r.name },
      h('div.qd-or-r', {}, h('b', {}, r.name), h('b', {}, money(r.custody))),
      h('div.qd-or-r.qd-muted', {}, h('span', {}, KIND[r.kind] || r.kind), tel(r.phone)),
      kv('شحنات معه', String(r.shipments_out)), kv('بضاعة معه', `${money(r.goods_value)} (${qty(r.goods_qty)} قطعة)`), kv('المطالبات', money(r.claims)),
      kv('الرصيد غير المورَّد', money(r.custody)), h('p.qd-muted', {}, r.principal === 'courier' ? 'الرسم للمندوب' : 'الرسم إيراد للمحل'),
      h('div.qd-or-actions', {}, ...actions(r)))));
    const depTable = h('div.qd-table-wrap', {}, h('table.qd-table.qd-or-deps', {},
      h('thead', {}, h('tr', {}, ...['الطلب', 'الزبون', 'الهاتف', 'المرحلة', 'الإجمالي', 'العربون'].map((x) => h('th', {}, x)))),
      h('tbody', {}, ...deps.map((d) => h('tr.qd-or-click', { tabindex: '0', on: { click: () => { window.location.hash = `#/sales/orders?open=${d.id}`; } } },
        h('td', {}, h('span.qd-code', { dir: 'ltr' }, d.number)), h('td', {}, d.customer_name), h('td', {}, tel(d.phone)), h('td', {}, stageName(d.stage)),
        h('td', {}, money(d.total)), h('td', {}, money(d.deposit_balance)))),
      h('tr.qd-or-total', {}, h('td', { colspan: 5 }, h('b', {}, 'المجموع = رصيد عربون الزبائن')), h('td', {}, h('b', {}, money(deps.reduce((a, d) => a + Number(d.deposit_balance), 0))))))));
    mount(page, [
      h('div.qd-inv-head', {}, h('h1', {}, 'المناديب والعربون'),
        h('div.qd-inv-wbtools', {}, canManage ? h('button.qd-btn-primary.qd-pi-headadd', { type: 'button', on: { click: () => profile(null) } }, '+ مندوب') : null)),
      strip,
      h('p.qd-muted', {}, 'حساب واحد للعهدة في الدليل وكشف لكل مندوب، كما مع الزبائن: كل حركة على العهدة تحمل طرفها، ولا تُقبل حركة بلا طرف. ولكل مندوب مخزن «في الطريق» خاص به.'),
      rows.length ? [table, cardsEl] : h('div.qd-card', {}, h('p', {}, 'لا مناديب بعد. أضف مندوب المحل أو شركة التوصيل.')),
      h('h2.qd-or-h2', {}, 'العربون المفتوح'),
      deps.length ? depTable : h('p.qd-muted', {}, 'لا عربون مفتوح.'),
      canManage ? h('button.qd-btn-primary.qd-coa-fab', { type: 'button', on: { click: () => profile(null) } }, '+ مندوب') : null,
    ]);
  }

  async function detail(r) {
    let c;
    try { c = (await list(`${base()}/couriers/${r.id}`)).courier; } catch (e) { toast(orderError(e), { kind: 'error' }); return; }
    await openDialog((panel, close) => {
      panel.parentElement?.classList.add('qp-wide-dlg');
      mount(panel, [h('h2', {}, c.name), kv('الرصيد غير المورَّد', money(c.custody)), kv('المطالبات', money(c.claims)),
        h('h3', {}, 'بضاعة معه'), (c.goods || []).length ? h('div.qd-table-wrap', {}, h('table.qd-table', {}, h('thead', {}, h('tr', {}, ...['الصنف', 'الكمية', 'القيمة'].map((x) => h('th', {}, x)))),
          h('tbody', {}, ...c.goods.map((g) => h('tr', {}, h('td', {}, `${g.name}${g.label ? ` · ${g.label}` : ''}`), h('td', {}, qty(g.qty)), h('td', {}, money(g.value))))))) : h('p.qd-muted', {}, 'لا بضاعة معه.'),
        h('h3', {}, 'شحنات معه'), (c.shipments || []).length ? h('div.qd-table-wrap', {}, h('table.qd-table', {}, h('thead', {}, h('tr', {}, ...['الشحنة', 'الحالة', 'التحصيل', 'محاولات'].map((x) => h('th', {}, x)))),
          h('tbody', {}, ...c.shipments.map((s) => h('tr', {}, h('td', {}, h('span.qd-code', { dir: 'ltr' }, s.number)), h('td', {}, s.status === 'out' ? 'مع المندوب' : 'راجعة'),
            h('td', {}, money(s.cod)), h('td', {}, String(s.attempts))))))) : h('p.qd-muted', {}, 'لا شحنات معه.'),
        h('h3', {}, 'كشف الحساب'), (c.lines || []).length ? h('div.qd-table-wrap', {}, h('table.qd-table', {}, h('thead', {}, h('tr', {}, ...['التاريخ', 'البيان', 'المبلغ'].map((x) => h('th', {}, x)))),
          h('tbody', {}, ...c.lines.slice(-50).map((l) => h('tr', {}, h('td', {}, dateOnly(l.date)), h('td', {}, l.description || l.event || '—'), h('td', {}, money(l.amount))))))) : h('p.qd-muted', {}, 'لا حركات.'),
        h('p.qd-muted', {}, 'التوريد وكشف الحساب الكامل والاستثناءات في الدفعة التالية (R6-9).'),
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إغلاق'))]);
    });
  }

  async function profile(r) {
    const { branches } = await lookups();
    const st = getState();
    const d = r ? { name: r.name, phone: r.phone || '', kind: r.kind, principal: r.principal, fee: String(Number(r.fee)), refusal: String(Number(r.refusal_fee)), liable: !!r.liable,
      branch: r.branch_id, status: r.status }
      : { name: '', phone: '', kind: 'private', principal: 'store', fee: '10', refusal: '0', liable: false, branch: branches.find((b) => b.id === st.branchId)?.id || branches[0]?.id || '', status: 'active' };
    const done = await openDialog((panel, close) => {
      const msg = h('div');
      const s = (k) => (e) => { d[k] = e.target.value; };
      const paint = () => mount(panel, [h('h2', {}, r ? `ملف ${r.name}` : 'مندوب جديد'), msg,
        r ? null : field('الاسم', h('input', { value: d.name, maxlength: '120', 'aria-label': 'الاسم', on: { input: s('name') } })),
        field('الهاتف', h('input', { value: d.phone, dir: 'ltr', inputmode: 'tel', 'aria-label': 'الهاتف', on: { input: s('phone') } })),
        field('النوع', h('select', { 'aria-label': 'النوع', on: { change: (e) => { d.kind = e.target.value; if (d.kind === 'private') d.principal = 'store'; paint(); } } },
          opt('private', KIND.private, d.kind), opt('company', KIND.company, d.kind))),
        field('الأصيل في التوصيل', h('select', { 'aria-label': 'الأصيل في التوصيل', on: { change: (e) => { d.principal = e.target.value; } } },
          opt('store', 'المحل: ما يدفعه الزبون من الرسم إيراد للمحل', d.principal), opt('courier', 'المندوب: الرسم له لا للمحل', d.principal))),
        field('الرسم المعتاد (د.ل)', h('input', { value: d.fee, inputmode: 'decimal', dir: 'ltr', 'aria-label': 'الرسم المعتاد', on: { input: s('fee') } })),
        field('رسم الرفض (د.ل)', h('input', { value: d.refusal, inputmode: 'decimal', dir: 'ltr', 'aria-label': 'رسم الرفض', on: { input: s('refusal') } })),
        h('label.qd-or-check', {}, h('input', { type: 'checkbox', checked: d.liable, on: { change: (e) => { d.liable = e.target.checked; } } }), ' مسؤول عن الفقد (قيمة الفقد مطالبة عليه)'),
        r ? null : field('الفرع (مخزن «في الطريق» يُنشأ فيه)', h('select', { 'aria-label': 'الفرع', on: { change: s('branch') } }, ...branches.map((b) => opt(b.id, b.name, d.branch)))),
        r ? field('الحالة', h('select', { 'aria-label': 'الحالة', on: { change: s('status') } }, opt('active', 'فعّال', d.status), opt('inactive', 'موقوف', d.status))) : null,
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => close() } }, 'إلغاء'),
          h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
            if (!r && d.name.trim().length < 2) { mount(msg, errorBox('اكتب اسم المندوب.')); return; }
            const p = { ...(r ? { party: r.id, status: d.status } : { name: d.name.trim(), branch: d.branch }), ...(d.phone.trim() ? { phone: d.phone.trim() } : {}),
              kind: d.kind, principal: d.principal, mode: 'self', fee: num(d.fee) || 0, refusal_fee: num(d.refusal) || 0, liable: d.liable };
            if ((await run('courier.set_profile', p, msg)).ok) close(true);
          } } }, 'احفظ'))]);
      paint();
    });
    if (done) { toast('حُفظ ملف المندوب', { kind: 'success' }); await lookups(true); load(); }
  }

  load();
});
