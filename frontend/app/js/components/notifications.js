// مركز التنبيهات الذكي بالجرس (عاجل / مهم / للمتابعة) مع إجراءات: فتح · تم ✓ · ذكّرني (غداً / أسبوع / شهر).
// يعتمد على نقاط القراءة الحالية فقط حسب صلاحيات الدور (0 طلبات 403، وصديق للطبقة المجانية بلا Polling دوري).
import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { list } from '../api.js';
import { int, money } from '../format.js';
import { getState, hasAny } from '../state.js';
import { navigate } from '../router.js';
import { openDialog } from './dialog.js';

const TIER = {
  urgent: { label: 'عاجل', order: 0 },
  important: { label: 'مهم', order: 1 },
  followup: { label: 'للمتابعة', order: 2 },
};

const SNOOZE_OPTIONS = [
  { key: 'day', label: 'غداً', ms: 24 * 60 * 60 * 1000 },
  { key: 'week', label: 'أسبوع', ms: 7 * 24 * 60 * 60 * 1000 },
  { key: 'month', label: 'شهر', ms: 30 * 24 * 60 * 60 * 1000 },
];

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function storeKey() {
  const { me, companyId } = getState();
  return `qayd.notif.v1.${me?.id || 'anon'}.${companyId || 'none'}`;
}

function readPrefs() {
  try {
    const raw = localStorage.getItem(storeKey());
    const obj = raw ? JSON.parse(raw) : {};
    return obj && typeof obj === 'object' ? obj : {};
  } catch { return {}; }
}

function writePrefs(prefs) {
  try { localStorage.setItem(storeKey(), JSON.stringify(prefs)); } catch { /* ignore quota */ }
}

function isSuppressed(alert, prefs, now = Date.now()) {
  const rec = prefs[alert.id];
  if (!rec) return false;
  // إذا تغيّرت البصمة (مثلاً زاد عدد الأصناف أو الموافقات)، يظهر التنبيه من جديد فوراً
  if (rec.sig && rec.sig !== alert.sig) return false;
  if (rec.until && now < rec.until) return true;
  return false;
}

function summarizeNames(items, pick, max = 3) {
  const names = items.map(pick).filter(Boolean);
  if (!names.length) return '';
  const shown = names.slice(0, max).join('، ');
  return names.length > max ? `${shown} و${int(names.length - max)} غيرها` : shown;
}

async function fetchSmartAlerts(cid, baseCurrency) {
  const base = `/api/v2/companies/${cid}`;
  const today = todayIso();
  const tasks = [];

  // 1 & 3. صلاحية الدفعات: منتهية (عاجل) + قريبة خلال 30 يوماً (مهم)
  if (hasAny(['inventory.view'])) {
    tasks.push(
      list(`${base}/lots-expiring?days=30`).then((res) => {
        const items = res.items || [];
        if (!items.length) return [];
        const expired = items.filter((x) => x.expiry_date && String(x.expiry_date).slice(0, 10) <= today);
        const soon = items.filter((x) => !x.expiry_date || String(x.expiry_date).slice(0, 10) > today);
        const out = [];
        if (expired.length) {
          const sample = summarizeNames(expired, (x) => x.product_name || x.variant_name || x.lot_no);
          out.push({
            id: 'expired_lots',
            tier: 'urgent',
            icon: 'alert-triangle',
            title: `${int(expired.length)} دفعة منتهية الصلاحية ما زالت في المخزن`,
            desc: sample ? `أزلها من الرفوف أو أعدمها: ${sample}` : 'راجع الدفعات المنتهية في شاشة التتبع والصلاحية.',
            href: '#/inventory/tracking',
            sig: `exp:${expired.length}`,
          });
        }
        if (soon.length) {
          const sample = summarizeNames(soon, (x) => x.product_name || x.variant_name || x.lot_no);
          out.push({
            id: 'expiring_lots',
            tier: 'important',
            icon: 'clock',
            title: `${int(soon.length)} دفعة تنتهي صلاحيتها خلال 30 يوماً`,
            desc: sample ? `تحتاج أولوية صرف (FEFO): ${sample}` : 'راجع الدفعات القريبة من الانتهاء.',
            href: '#/inventory/tracking',
            sig: `soon:${soon.length}`,
          });
        }
        return out;
      }).catch(() => []),
    );
  }

  // 2. فروقات/عجز ورديات بانتظار اعتماد المشرف (عاجل)
  if (hasAny(['pos.shift.close_any'])) {
    tasks.push(
      list(`${base}/pos-shifts?status=pending`).then((res) => {
        const items = res.items || [];
        if (!items.length) return [];
        const sample = summarizeNames(items, (s) => s.number || s.register_name);
        return [{
          id: 'pending_shifts',
          tier: 'urgent',
          icon: 'store',
          title: `${int(items.length)} وردية كاشير بفرق صندوق بانتظار الاعتماد`,
          desc: sample ? `الورديات المعلّقة: ${sample}` : 'راجع فروقات الدرج واعتمدها لفتح البيع.',
          href: '#/pos/shift',
          sig: `sh:${items.length}`,
        }];
      }).catch(() => []),
    );
  }

  // 4. موافقات معلّقة (مهم)
  if (hasAny(['approvals.manage', 'writeoff.approve', 'payroll.approve'])) {
    tasks.push(
      list(`${base}/approvals?status=pending`).then((res) => {
        const items = res.items || [];
        if (!items.length) return [];
        return [{
          id: 'pending_approvals',
          tier: 'important',
          icon: 'check-circle-2',
          title: `${int(items.length)}${res.next ? '+' : ''} طلب موافقة بانتظار الاعتماد`,
          desc: 'توجد مستندات أو تسويات مالية معلّقة تحتاج قرارك في مركز الموافقات.',
          href: '#/accounting/approvals',
          sig: `ap:${items.length}`,
        }];
      }).catch(() => []),
    );
  }

  // 5. ديون وفواتير عملاء متأخرة أكثر من 30 يوماً (مهم)
  if (hasAny(['reports.finance'])) {
    tasks.push(
      list(`${base}/reports/aging?kind=receivable&as_of=${today}`).then((res) => {
        const items = res.items || [];
        const overdue = items.filter((r) => {
          const v = Number(r.d31_60 || r.bucket_31_60 || 0) + Number(r.d61_90 || r.bucket_61_90 || 0) + Number(r.d90_plus || r.over_90 || r.bucket_90_plus || 0);
          return v > 0;
        });
        if (!overdue.length) return [];
        const sum = overdue.reduce((s, r) => s + Number(r.d31_60 || r.bucket_31_60 || 0) + Number(r.d61_90 || r.bucket_61_90 || 0) + Number(r.d90_plus || r.over_90 || r.bucket_90_plus || 0), 0);
        return [{
          id: 'overdue_receivables',
          tier: 'important',
          icon: 'receipt',
          title: `${int(overdue.length)} عميل بديون متأخرة (أكثر من 30 يوماً)`,
          desc: `إجمالي المتأخرات: ${money(sum, baseCurrency)}. راجع تقرير أعمار الذمم للمتابعة والتحصيل.`,
          href: '#/accounting/reports',
          sig: `ar:${overdue.length}:${Math.round(sum)}`,
        }];
      }).catch(() => []),
    );
  }

  // 6. استثناءات وفروقات توريد شركات الشحن COD (مهم)
  if (hasAny(['logistics.view', 'courier.manage', 'courier.remittance.record', 'courier.remittance.settle', 'courier.remittance.resolve', 'courier.short.writeoff', 'reports.finance'])) {
    tasks.push(
      list(`${base}/remittance-exceptions`).then((res) => {
        const items = res.items || [];
        if (!items.length) return [];
        return [{
          id: 'cod_exceptions',
          tier: 'important',
          icon: 'truck',
          title: `${int(items.length)} استثناء/فرق في توريد شركات التوصيل (COD)`,
          desc: 'توجد شحنات بفروقات تحصيل تحتاج تسوية أو معالجة في شاشة التوريد.',
          href: '#/sales/remittances',
          sig: `cod:${items.length}`,
        }];
      }).catch(() => []),
    );
  }

  // 7. مرتجعات في مخزن الحجر بانتظار الفحص (للمتابعة)
  if (hasAny(['returns.inspect'])) {
    tasks.push(
      list(`${base}/quarantine`).then((res) => {
        const items = res.items || [];
        if (!items.length) return [];
        return [{
          id: 'quarantine_returns',
          tier: 'followup',
          icon: 'package',
          title: `${int(items.length)} صنف مرتجع في مخزن الفحص`,
          desc: 'مرتجعات بانتظار الفحص للبتّ بإعادتها للمخزون الصالح أو إعدامها.',
          href: '#/inventory/inspection',
          sig: `qr:${items.length}`,
        }];
      }).catch(() => []),
    );
  }

  // 8. دفعات مقدمة غير مخصصة على فواتير (للمتابعة)
  if (hasAny(['reports.finance', 'payments.collect', 'payments.disburse'])) {
    tasks.push(
      list(`${base}/unallocated-parties`).then((res) => {
        const items = res.items || [];
        if (!items.length) return [];
        return [{
          id: 'unallocated_parties',
          tier: 'followup',
          icon: 'wallet',
          title: `${int(items.length)} طرف لديه دفعات غير مخصصة على فواتير`,
          desc: 'خصّص الدفعات المقدمة لتظهر أعمار الذمم وكشوف الحساب بدقة.',
          href: '#/accounting/payments',
          sig: `unalloc:${items.length}`,
        }];
      }).catch(() => []),
    );
  }

  // 9. تنبيهات تغيّر تكلفة الاستبدال (للمتابعة)
  if (hasAny(['procurement.view', 'procurement.invoice', 'reports.finance'])) {
    tasks.push(
      list(`${base}/replacement-costs?alerts=only`).then((res) => {
        const items = res.items || [];
        if (!items.length) return [];
        const sample = summarizeNames(items, (x) => x.product_name || x.variant_name);
        return [{
          id: 'replacement_alerts',
          tier: 'followup',
          icon: 'bar-chart-3',
          title: `${int(items.length)} صنف تغيّرت تكلفة استبداله`,
          desc: sample ? `راجع هوامش الربح وأسعار البيع لـ: ${sample}` : 'راجع تكلفة الاستبدال مقارنة بأسعار البيع الحالية.',
          href: '#/purchases/invoices',
          sig: `rep:${items.length}`,
        }];
      }).catch(() => []),
    );
  }

  const nested = await Promise.all(tasks);
  return nested.flat().sort((a, b) => TIER[a.tier].order - TIER[b.tier].order);
}

/** ينشئ زر الجرس للشريط العلوي ويدير لوحة مركز التنبيهات الذكي. */
export function createNotificationsBell() {
  let alerts = [];
  let loaded = false;
  let loading = false;

  const badge = h('span.qd-bell-badge', { hidden: true });
  const button = h('button.qd-icon-btn.qd-bell-btn', {
    type: 'button',
    title: 'مركز التنبيهات',
    'aria-label': 'مركز التنبيهات',
    on: { click: () => openPanel() },
  }, icon('bell'), badge);

  function updateBadge() {
    const prefs = readPrefs();
    const active = alerts.filter((a) => !isSuppressed(a, prefs));
    const urgentCount = active.filter((a) => a.tier === 'urgent').length;
    badge.hidden = active.length === 0;
    badge.textContent = active.length > 99 ? '99+' : String(active.length);
    badge.classList.toggle('is-urgent', urgentCount > 0);
    button.setAttribute('aria-label', active.length ? `مركز التنبيهات (${active.length} تنبيه نشط)` : 'مركز التنبيهات');
  }

  async function refresh() {
    const { companyId, me } = getState();
    if (!companyId || loading) return;
    loading = true;
    const company = me?.companies?.find((c) => c.company_id === companyId);
    try {
      alerts = await fetchSmartAlerts(companyId, company?.base_currency || 'LYD');
      loaded = true;
    } finally {
      loading = false;
      updateBadge();
    }
  }

  function openPanel() {
    openDialog((panel, close) => {
      let filter = 'all';
      let showSnoozed = false;

      const snoozeAlert = (a, ms, mode) => {
        const prefs = readPrefs();
        prefs[a.id] = { until: Date.now() + ms, sig: a.sig, mode };
        writePrefs(prefs);
        updateBadge();
        paint();
      };

      const unsnoozeAlert = (a) => {
        const prefs = readPrefs();
        delete prefs[a.id];
        writePrefs(prefs);
        updateBadge();
        paint();
      };

      const renderCard = (a, suppressed) => h(`article.qd-nf-card.tier-${a.tier}`, {},
        h('div.qd-nf-top', {},
          h('div.qd-nf-ttl-wrap', {},
            h('span.qd-nf-ic', { 'aria-hidden': 'true' }, icon(a.icon, { size: 17 })),
            h('h3', {}, a.title)),
          h(`span.qd-nf-tier.tier-${a.tier}`, {}, TIER[a.tier].label)),
        h('p.qd-nf-desc', {}, a.desc),
        h('div.qd-nf-actions', {},
          h('button.qd-btn-primary.qd-nf-open', {
            type: 'button',
            on: { click: () => { close(); navigate(a.href); } },
          }, 'فتح'),
          suppressed
            ? h('button.qd-btn-secondary', { type: 'button', on: { click: () => unsnoozeAlert(a) } }, 'إلغاء التأجيل')
            : [
                h('button.qd-btn-secondary.qd-nf-done', {
                  type: 'button',
                  on: { click: () => snoozeAlert(a, 24 * 60 * 60 * 1000, 'done') },
                }, 'تم ✓'),
                h('span.qd-nf-snooze', {},
                  h('span.qd-nf-sn-lbl', {}, 'ذكّرني:'),
                  ...SNOOZE_OPTIONS.map((opt) => h('button.qd-nf-sn-btn', {
                    type: 'button',
                    on: { click: () => snoozeAlert(a, opt.ms, opt.key) },
                  }, opt.label))),
              ]));

      const paint = () => {
        const prefs = readPrefs();
        const active = alerts.filter((a) => !isSuppressed(a, prefs));
        const snoozed = alerts.filter((a) => isSuppressed(a, prefs));
        const pool = showSnoozed ? snoozed : active;
        const shown = filter === 'all' ? pool : pool.filter((a) => a.tier === filter);

        const countOf = (t) => pool.filter((a) => a.tier === t).length;
        const tabBtn = (key, label, cnt) => h(`button.qd-nf-tab${filter === key ? '.on' : ''}`, {
          type: 'button',
          on: { click: () => { filter = key; paint(); } },
        }, label, cnt > 0 ? h('b', {}, String(cnt)) : null);

        mount(panel, [
          h('div.qd-nf-head', {},
            h('div.qd-nf-htitle', {}, icon('bell', { size: 19 }), h('h2', {}, `مركز التنبيهات (${int(active.length)})`)),
            h('div.qd-nf-htools', {},
              snoozed.length ? h('button.qd-link-btn', {
                type: 'button',
                on: { click: () => { showSnoozed = !showSnoozed; filter = 'all'; paint(); } },
              }, showSnoozed ? `النشطة (${int(active.length)})` : `المؤجّلة (${int(snoozed.length)})`) : null,
              h('button.qd-btn-secondary', {
                type: 'button',
                disabled: loading,
                on: { click: async () => { await refresh(); paint(); } },
              }, loading ? 'جاري التحديث…' : 'تحديث'),
              h('button.qd-icon-btn', { type: 'button', 'aria-label': 'إغلاق', on: { click: () => close() } }, icon('x')))),
          h('div.qd-nf-tabs', { role: 'tablist', 'aria-label': 'تصفية التنبيهات' },
            tabBtn('all', 'الكل', pool.length),
            tabBtn('urgent', 'عاجل', countOf('urgent')),
            tabBtn('important', 'مهم', countOf('important')),
            tabBtn('followup', 'للمتابعة', countOf('followup'))),
          loading && !loaded
            ? h('p.qd-muted.qd-nf-empty', {}, 'جاري فحص التنبيهات…')
            : shown.length
              ? h('div.qd-nf-list', {}, ...shown.map((a) => renderCard(a, showSnoozed)))
              : h('div.qd-nf-empty', {},
                  icon('check-circle-2', { size: 36 }),
                  h('b', {}, showSnoozed ? 'لا توجد تنبيهات مؤجّلة' : 'كل شيء على ما يرام'),
                  h('p.qd-muted', {}, showSnoozed ? 'كل التنبيهات النشطة معروضة في القائمة الرئيسية.' : 'لا توجد تنبيهات تتطلب انتباهك حالياً في هذا التصنيف.')),
        ]);
      };

      paint();
      if (!loaded) refresh().then(paint);
    }, { wide: true });
  }

  // فحص أولي هادئ بعد استقرار الصفحة الأولى بدون إبطاء التحميل
  setTimeout(() => { if (document.body.contains(button)) refresh(); }, 350);

  return { button, refresh, open: openPanel };
}
