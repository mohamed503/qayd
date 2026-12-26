// مساعد الإقفال اليومي (Daily Close Assistant) — الدفعة 3.
// يفحص جاهزية إقفال اليوم بالتوازي حسب صلاحيات المستخدم، ويعرض ملخص المبيعات والسيولة
// مع زر نسخ ملخص يومي مرتب جاهز للإرسال عبر واتساب للمالك أو المدير.
import { list } from '../api.js';
import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { money, int } from '../format.js';
import { getState, hasAny } from '../state.js';
import { navigate } from '../router.js';
import { openDialog } from './dialog.js';
import { toast } from './toast.js';

const DAILY_CLOSE_PERMS = [
  'pos.shift.close_any',
  'pos.sell',
  'sales.view',
  'sales.create',
  'sales.post',
  'reports.finance',
  'approvals.manage',
  'writeoff.approve',
  'payroll.approve',
  'treasury.count',
  'logistics.view',
  'courier.remittance.settle',
  'inventory.view',
];

export function canUseDailyClose() {
  return hasAny(DAILY_CLOSE_PERMS);
}

function todayIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function runDailyCloseAudit(cid, baseCurrency) {
  const base = `/api/v2/companies/${cid}`;
  const today = todayIso();

  const summary = { salesTotal: null, salesCount: 0, salesCredit: 0, cashTotal: null, cashCount: 0 };
  const checks = [];
  const tasks = [];

  // ملخص مبيعات اليوم المرحّلة
  if (hasAny(['sales.view', 'sales.create', 'sales.post'])) {
    tasks.push(
      (async () => {
        const items = [];
        let after = null;
        for (let pg = 0; pg < 10; pg += 1) {
          const res = await list(`${base}/sales-invoices?status=posted&from=${today}&to=${today}`, after ? { after } : {});
          items.push(...(res.items || []));
          if (!res.next) break;
          after = res.next;
        }
        summary.salesCount = items.length;
        summary.salesTotal = items.reduce((s, r) => s + (Number(r.total) || 0), 0);
        summary.salesCredit = items.reduce((s, r) => s + (Number(r.credit) || 0), 0);
      })().catch(() => {}),
    );
  }

  // ملخص السيولة بالخزائن والمصارف
  if (hasAny(['reports.finance', 'treasury.count', 'bank.reconcile', 'courier.remittance.settle'])) {
    tasks.push(
      list(`${base}/treasuries`).then((res) => {
        const active = (res.items || []).filter((t) => t.status === 'active');
        const main = active.filter((t) => !baseCurrency || t.currency === baseCurrency);
        summary.cashCount = main.length;
        summary.cashTotal = main.reduce((s, t) => s + (Number(t.balance) || 0), 0);
      }).catch(() => {}),
    );
  }

  // 1. ورديات الكاشير المفتوحة أو المعلّقة بفروقات
  if (hasAny(['pos.shift.close_any', 'pos.sell'])) {
    tasks.push(
      Promise.all([
        list(`${base}/pos-shifts?status=open`).catch(() => ({ items: [] })),
        hasAny(['pos.shift.close_any']) ? list(`${base}/pos-shifts?status=pending`).catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
      ]).then(([openRes, pendRes]) => {
        const openN = (openRes.items || []).length;
        const pendN = (pendRes.items || []).length;
        const ok = openN === 0 && pendN === 0;
        const parts = [];
        if (openN) parts.push(`${int(openN)} وردية ما زالت مفتوحة`);
        if (pendN) parts.push(`${int(pendN)} بفرق درج بانتظار الاعتماد`);
        checks.push({
          order: 1,
          id: 'shifts',
          icon: 'store',
          title: 'ورديات الكاشير والدرج',
          status: ok ? 'ok' : (pendN > 0 ? 'bad' : 'warn'),
          statusLabel: ok ? 'مغلق ومطابق' : 'يحتاج إغلاق',
          detail: ok ? 'جميع ورديات الكاشير مغلقة ولا توجد فروقات معلّقة.' : parts.join(' · '),
          href: '#/pos/shift',
          actionLabel: 'فتح الورديات',
        });
      }),
    );
  }

  // 2. مسوّدات فواتير البيع اليوم غير المرحّلة
  if (hasAny(['sales.view', 'sales.create', 'sales.post'])) {
    tasks.push(
      list(`${base}/sales-invoices?status=draft&from=${today}&to=${today}`).then((res) => {
        const n = (res.items || []).length;
        const ok = n === 0;
        checks.push({
          order: 2,
          id: 'draft_sales',
          icon: 'receipt',
          title: 'مسوّدات فواتير البيع اليوم',
          status: ok ? 'ok' : 'warn',
          statusLabel: ok ? 'لا مسوّدات' : `${int(n)} مسوّدة`,
          detail: ok ? 'كل فواتير اليوم مرحّلة ولا توجد مسوّدات منسية.' : `${int(n)} فاتورة بيع بحالة مسوّدة من اليوم تحتاج ترحيلاً أو إلغاءً.`,
          href: '#/sales/invoices',
          actionLabel: 'مراجعة الفواتير',
        });
      }).catch(() => {}),
    );
  }

  // 3. طلبات الموافقات المعلّقة
  if (hasAny(['approvals.manage', 'writeoff.approve', 'payroll.approve'])) {
    tasks.push(
      list(`${base}/approvals?status=pending`).then((res) => {
        const n = (res.items || []).length;
        const ok = n === 0;
        checks.push({
          order: 3,
          id: 'approvals',
          icon: 'check-circle-2',
          title: 'مركز الموافقات',
          status: ok ? 'ok' : 'warn',
          statusLabel: ok ? 'لا معلّقات' : `${int(n)} معلّق`,
          detail: ok ? 'لا توجد تسويات أو طلبات اعتماد معلّقة.' : `${int(n)}${res.next ? '+' : ''} طلب موافقة بانتظار قرارك قبل نهاية اليوم.`,
          href: '#/accounting/approvals',
          actionLabel: 'فتح الموافقات',
        });
      }).catch(() => {}),
    );
  }

  // 4. استثناءات توريد شركات التوصيل (COD)
  if (hasAny(['logistics.view', 'courier.manage', 'courier.remittance.record', 'courier.remittance.settle', 'courier.remittance.resolve', 'reports.finance'])) {
    tasks.push(
      list(`${base}/remittance-exceptions`).then((res) => {
        const n = (res.items || []).length;
        const ok = n === 0;
        checks.push({
          order: 4,
          id: 'cod',
          icon: 'truck',
          title: 'توريد شركات التوصيل (COD)',
          status: ok ? 'ok' : 'warn',
          statusLabel: ok ? 'مسوّى' : `${int(n)} استثناء`,
          detail: ok ? 'لا توجد فروقات أو استثناءات تحصيل معلّقة لدى المناديب.' : `${int(n)} شحنة بفرق توريد تحتاج مراجعة وتسوية.`,
          href: '#/sales/remittances',
          actionLabel: 'التوريد والتسوية',
        });
      }).catch(() => {}),
    );
  }

  // 5. دفعات منتهية الصلاحية ما زالت بالمخزن
  if (hasAny(['inventory.view'])) {
    tasks.push(
      list(`${base}/lots-expiring?days=1`).then((res) => {
        const expired = (res.items || []).filter((x) => x.expiry_date && String(x.expiry_date).slice(0, 10) <= today);
        const n = expired.length;
        const ok = n === 0;
        checks.push({
          order: 5,
          id: 'expired',
          icon: 'alert-triangle',
          title: 'صلاحية الدفعات بالمخزن',
          status: ok ? 'ok' : 'bad',
          statusLabel: ok ? 'سليم' : `${int(n)} منتهية`,
          detail: ok ? 'لا توجد دفعات منتهية الصلاحية متبقية في الأرصدة.' : `${int(n)} دفعة منتهية الصلاحية يجب سحبها من الرفوف.`,
          href: '#/inventory/tracking',
          actionLabel: 'التتبع والصلاحية',
        });
      }).catch(() => {}),
    );
  }

  await Promise.all(tasks);
  checks.sort((a, b) => a.order - b.order);
  return { today, summary, checks };
}

function buildWhatsappText(data, companyName, branchName, baseCurrency) {
  const lines = [
    `📊 ملخص إقفال اليوم — ${companyName || 'قيد'}`,
    branchName ? `🏢 الفرع: ${branchName}` : null,
    `📅 التاريخ: ${data.today}`,
    '',
  ].filter((x) => x !== null);

  if (data.summary.salesTotal !== null) {
    lines.push(`🧾 مبيعات اليوم المرحّلة: ${money(data.summary.salesTotal, baseCurrency)} (${int(data.summary.salesCount)} فاتورة${data.summary.salesCredit > 0 ? ` · آجل ${money(data.summary.salesCredit, baseCurrency)}` : ''})`);
  }
  if (data.summary.cashTotal !== null) {
    lines.push(`💰 السيولة بالخزائن والمصارف: ${money(data.summary.cashTotal, baseCurrency)} (${int(data.summary.cashCount)} خزينة/مصرف)`);
  }

  if (data.checks.length) {
    const done = data.checks.filter((c) => c.status === 'ok').length;
    lines.push('', `✅ جاهزية الإقفال: ${int(done)} / ${int(data.checks.length)}`);
    for (const c of data.checks) {
      const mark = c.status === 'ok' ? '✅' : (c.status === 'bad' ? '🔴' : '⚠️');
      lines.push(`${mark} ${c.title}: ${c.statusLabel} — ${c.detail}`);
    }
  }
  return lines.join('\n');
}

let isOpen = false;

export function openDailyClose() {
  if (isOpen || !canUseDailyClose()) return;
  const { me, companyId, branches, branchId } = getState();
  if (!companyId) return;
  isOpen = true;

  const company = me?.companies?.find((c) => c.company_id === companyId);
  const branch = branches.find((b) => b.id === branchId) || branches[0] || null;
  const baseCurrency = company?.base_currency || 'LYD';

  openDialog((panel, close) => {
    const finish = () => { isOpen = false; close(); };
    const bodyEl = h('div.qd-dc-body');
    let latestData = null;

    const copyBtn = h('button.qd-btn-primary', {
      type: 'button',
      disabled: true,
      on: {
        click: async () => {
          if (!latestData) return;
          const text = buildWhatsappText(latestData, company?.name, branch?.name, baseCurrency);
          try {
            await navigator.clipboard.writeText(text);
            toast('تم نسخ ملخص اليوم بنجاح — الصقه مباشرة في واتساب.', 'ok');
          } catch {
            toast('تعذّر النسخ التلقائي من المتصفح.', 'err');
          }
        },
      },
    }, icon('copy', { size: 15 }), ' نسخ ملخص اليوم (واتساب)');

    const refreshBtn = h('button.qd-btn-secondary', {
      type: 'button',
      on: { click: () => load() },
    }, icon('clock', { size: 15 }), ' تحديث الفحص');

    async function load() {
      const cid = getState().companyId;
      refreshBtn.disabled = true;
      copyBtn.disabled = true;
      mount(bodyEl, h('div.qd-dc-loading.qd-muted', {}, 'جارٍ فحص بنود إقفال اليوم…'));

      const data = await runDailyCloseAudit(cid, baseCurrency);
      if (!panel.isConnected || getState().companyId !== cid) return;
      latestData = data;
      refreshBtn.disabled = false;
      copyBtn.disabled = false;

      const total = data.checks.length;
      const okCount = data.checks.filter((c) => c.status === 'ok').length;
      const allReady = total > 0 && okCount === total;

      const kpiStrip = (data.summary.salesTotal !== null || data.summary.cashTotal !== null)
        ? h('div.qd-dc-kpis', {},
            data.summary.salesTotal !== null ? h('div.qd-dc-kpi', {},
              h('span.qd-muted', {}, 'مبيعات اليوم المرحّلة'),
              h('strong.qd-num', {}, money(data.summary.salesTotal, baseCurrency)),
              h('small.qd-muted', {}, `${int(data.summary.salesCount)} فاتورة${data.summary.salesCredit > 0 ? ` · آجل ${money(data.summary.salesCredit, baseCurrency)}` : ''}`),
            ) : null,
            data.summary.cashTotal !== null ? h('div.qd-dc-kpi', {},
              h('span.qd-muted', {}, 'السيولة بالخزائن والمصارف'),
              h('strong.qd-num', {}, money(data.summary.cashTotal, baseCurrency)),
              h('small.qd-muted', {}, `${int(data.summary.cashCount)} خزينة/مصرف نشط`),
            ) : null,
          )
        : null;

      const banner = total ? h(`div.qd-dc-banner${allReady ? '.is-ready' : '.is-pending'}`, {},
        icon(allReady ? 'check-circle-2' : 'alert-triangle', { size: 18 }),
        h('div.qd-dc-banner-text', {},
          h('strong', {}, allReady ? 'جاهز لإقفال اليوم بالكامل' : `متبقّي ${int(total - okCount)} بند للمراجعة قبل الإقفال`),
          h('span.qd-muted', {}, `اكتمل ${int(okCount)} من ${int(total)} فحوصات تلقائية بتاريخ `, h('span', { dir: 'ltr' }, data.today)),
        ),
      ) : null;

      const listEl = total
        ? h('div.qd-dc-list', {}, ...data.checks.map((c) => h(`div.qd-dc-item.is-${c.status}`, {},
            h('div.qd-dc-icon', {}, icon(c.icon, { size: 17 })),
            h('div.qd-dc-info', {},
              h('div.qd-dc-row-top', {},
                h('strong', {}, c.title),
                h(`span.qd-dc-pill.is-${c.status}`, {}, c.statusLabel),
              ),
              h('p.qd-muted', {}, c.detail),
            ),
            c.status !== 'ok' ? h('button.qd-btn-secondary.qd-dc-go', {
              type: 'button',
              on: { click: () => { finish(); navigate(c.href); } },
            }, c.actionLabel) : null,
          )))
        : h('div.qd-dc-loading.qd-muted', {}, 'لا توجد بنود إقفال مرتبطة بصلاحيات دورك الحالي.');

      mount(bodyEl, [kpiStrip, banner, listEl].filter(Boolean));
    }

    panel.addEventListener('close', () => { isOpen = false; });
    mount(panel, [
      h('div.qd-dc-head', {},
        h('div', {},
          h('h2', {}, 'مساعد إقفال اليوم'),
          h('p.qd-muted', {}, [company?.name, branch?.name].filter(Boolean).join(' · '), (company?.name || branch?.name) ? ' · ' : '', h('span', { dir: 'ltr' }, todayIso())),
        ),
        h('button.qd-icon-btn', { type: 'button', title: 'إغلاق', 'aria-label': 'إغلاق', on: { click: finish } }, icon('x', { size: 18 })),
      ),
      bodyEl,
      h('div.qd-dc-foot', {},
        refreshBtn,
        copyBtn,
      ),
    ]);
    load();
  }).finally(() => { isOpen = false; });
}
