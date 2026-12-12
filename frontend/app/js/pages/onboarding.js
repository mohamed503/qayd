// «أنشئ شركتك» (R6-0 T7): أول أمر كتابة في الواجهة. مستخدم بلا شركة يرى هذه الشاشة بدل الهيكل.
// الإرسال عبر command() بنية ثابتة: لو انقطع الاتصال بعد وصول الطلب تظهر «نتيجة غير معروفة»، و«تحقّق»
// يعيد الطلب بنفس operationId فيعيد الخادم الشركة نفسها لا شركة ثانية (idempotency في الخادم).
import { h, mount } from '../dom.js';
import { command, forgetIntent, post } from '../api.js';
import { errorBox, unknownOutcomeNotice } from '../components/form.js';

const INTENT = 'onboarding:create-company';
// القطاع نص حر في القاعدة (sector_key)؛ هذه قائمة المحلات الشائعة لا قيد خادم.
const SECTORS = [
  ['retail', 'تجزئة عامة'], ['grocery', 'مواد غذائية'], ['clothing', 'ملابس وأحذية'],
  ['electronics', 'هواتف وإلكترونيات'], ['pharmacy', 'صيدلية'], ['restaurant', 'مطعم ومقهى'],
];

export function renderOnboarding(container, { me, onCreated }) {
  const f = {
    name: h('input', { name: 'name', required: true, maxlength: 120, autocomplete: 'organization' }),
    currency: h('select', { name: 'currency' }, h('option', { value: 'LYD', selected: true }, 'دينار ليبي (LYD)'), h('option', { value: 'USD' }, 'دولار أمريكي (USD)'), h('option', { value: 'EUR' }, 'يورو (EUR)')),
    timezone: h('select', { name: 'timezone' }, h('option', { value: 'Africa/Tripoli', selected: true }, 'ليبيا (Africa/Tripoli)')),
    sector: h('select', { name: 'sector' }, ...SECTORS.map(([v, label]) => h('option', { value: v }, label))),
    branch: h('input', { name: 'branch', required: true, maxlength: 120, value: 'الفرع الرئيسي' }),
    warehouse: h('input', { name: 'warehouse', required: true, maxlength: 120, value: 'المخزن الرئيسي' }),
  };
  let busy = false;
  let error = null;
  let unknown = null; // retry() من command() عند «نتيجة غير معروفة»

  function payload() {
    const sector = f.sector.value;
    return {
      name: f.name.value.trim(),
      currency: f.currency.value,
      timezone: f.timezone.value,
      activity: { code: sector.toUpperCase().slice(0, 32), name: SECTORS.find(([v]) => v === sector)[1], sector },
      branch: { code: 'B1', name: f.branch.value.trim() },
      warehouse: { code: 'W1', name: f.warehouse.value.trim() },
    };
  }

  function done(body) {
    forgetIntent(INTENT);
    onCreated(body.result.id);
  }

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    busy = true; error = null; unknown = null; paint();
    const r = await command('/api/v2/account/commands/org.create_company', payload(), { intent: INTENT });
    busy = false;
    if (r.ok) { done(r.result); return; }
    if (r.unknown) unknown = r.retry;
    else error = r.error;
    paint();
  }

  // الخادم قد يسمّي حقلاً متداخلاً (branch.name)؛ يُطابَق بأول جزء، وأي حقل لا صف له يظهر في الصندوق العام.
  const FIELDS = ['name', 'activity', 'currency', 'timezone', 'branch', 'warehouse'];
  const topField = () => (error?.field ? String(error.field).split('.')[0] : null);
  const fieldRow = (label, input, field) => h('label', {}, label, input, errorBox(topField() === field ? error.message : null));

  function paint() {
    mount(container, h('div.qd-auth', {},
      h('div.qd-auth-card.qd-onboarding', {},
        h('div.qd-brand.qd-auth-brand', {}, 'قيد'),
        h('h1', {}, 'أنشئ شركتك'),
        h('p.qd-muted', {}, `أهلاً ${me.displayName}. بيانات قليلة ويصير محلك جاهزاً.`),
        unknown
          ? unknownOutcomeNotice(unknown, { onSuccess: done, onError: (err) => { unknown = null; error = err; paint(); } })
          : errorBox(error && !FIELDS.includes(topField()) ? error.message : null),
        h('form', { novalidate: true, on: { submit } },
          fieldRow('اسم الشركة أو المحل', f.name, 'name'),
          fieldRow('نوع النشاط', f.sector, 'activity'),
          fieldRow('العملة', f.currency, 'currency'),
          fieldRow('المنطقة الزمنية', f.timezone, 'timezone'),
          fieldRow('اسم أول فرع', f.branch, 'branch'),
          fieldRow('اسم أول مخزن', f.warehouse, 'warehouse'),
          h('button.qd-btn-primary', { type: 'submit', disabled: busy || Boolean(unknown) }, busy ? 'جارٍ الإنشاء...' : 'إنشاء الشركة'),
        ),
        h('div.qd-auth-links', {},
          h('button.qd-link-btn', { type: 'button', on: { click: async () => { await post('/api/v2/auth/logout', {}).catch(() => {}); location.replace('/'); } } }, 'تسجيل الخروج'),
        ),
      ),
    ));
  }
  paint();
}
