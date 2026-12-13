// أدوات مشتركة لصفحات المخزون (R6-2 الجزء أ): المسار، شارة التتبع، المخازن، وتاريخ اليوم بتوقيت طرابلس.
import { h } from '../dom.js';
import { list } from '../api.js';
import { getState } from '../state.js';

export const base = () => `/api/v2/companies/${getState().companyId}`;

const TRACKING = { serial: ['سيريال', 'qd-chip-info'], lot: ['دفعة', 'qd-chip-warn'], none: ['عادي', ''] };

/** شارة التتبع: kind من الخادم (serial | lot | none)، وexpiry لدفعة بصلاحية. */
export function trackingChip(kind, { expiry = false, service = false } = {}) {
  if (service) return h('span.qd-chip', {}, 'خدمة');
  const [label, cls] = TRACKING[kind] || TRACKING.none;
  return h(`span.qd-chip${cls ? `.${cls}` : ''}`, {}, kind === 'lot' && expiry ? 'دفعة وصلاحية' : label);
}

/** كل المخازن المرئية (صفحات حتى النهاية). */
export async function loadWarehouses() {
  let out = [];
  let after = null;
  do {
    // eslint-disable-next-line no-await-in-loop
    const page = await list(`${base()}/warehouses`, { after });
    out = out.concat(page.items || []);
    after = page.next || null;
  } while (after);
  return out;
}

/** المخازن التي يُفتح فيها رصيد أول المدة: البيع والرئيسي النشطة. */
export const sellable = (w) => w.status === 'active' && (w.kind === 'sales' || w.kind === 'central');

/** تاريخ اليوم YYYY-MM-DD بتوقيت الشركة (طرابلس). */
export function today(tz = 'Africa/Tripoli') {
  return new Date().toLocaleDateString('en-CA', { timeZone: tz });
}

/** كمية بلا أصفار زائدة (حتى 3 منازل). */
export function qty(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  return String(Math.round(n * 1000) / 1000);
}

/** رقم من نص مُدخل (يقبل الأرقام العربية والفاصلة للآلاف)؛ نص غير رقمي ⇒ NaN فيرفضه الخادم بحقله. */
export function num(value) {
  const s = String(value ?? '').trim().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/٫/g, '.').replace(/,/g, '');
  return s === '' ? NaN : Number(s);
}

/** كل صفحات قراءة مرقّمة حتى النهاية (الفئات، البراندات، المخازن...). */
export async function loadAll(path) {
  let out = [];
  let after = null;
  do {
    // eslint-disable-next-line no-await-in-loop
    const page = await list(`${base()}${path}`, { after });
    out = out.concat(page.items || []);
    after = page.next || null;
  } while (after);
  return out;
}

/** أسماء الحالات المشتركة بين المناقلة والطلبات والجرد. */
export const STATUS_WORDS = {
  draft: 'مسودة', pending: 'بانتظار الاعتماد', approved: 'معتمدة', sent: 'في الطريق', partial: 'مستلمة جزئياً', received: 'مستلمة',
  closed: 'مُقفلة', cancelled: 'ملغاة', open: 'مفتوح', accepted: 'مقبول', rejected: 'مرفوض', shipped: 'مشحون', released: 'محرَّر', expired: 'منتهٍ',
};
