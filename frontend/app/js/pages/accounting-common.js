// أدوات مشتركة لصفحات المحاسبة (R6-3 الجزء أ): المسار، والحسابات مع سبب منعها من القيد اليدوي، والمبالغ النصية.
// كل قائمة تُجلب عند فتح الشاشة (loadAll)، فلا تبقى نسخة قديمة من فتح سابق.
import { h } from '../dom.js';
import { getState } from '../state.js';
import { loadAll } from './accounts.js';

export { loadAll };
export const base = () => `/api/v2/companies/${getState().companyId}`;

/** تاريخ اليوم YYYY-MM-DD بتوقيت الشركة (طرابلس). */
export const today = (tz = 'Africa/Tripoli') => new Date().toLocaleDateString('en-CA', { timeZone: tz });
export const day = (v) => String(v || '').slice(0, 10);

/** مبلغ نصي كما يقبله الخادم: حتى 15 رقماً و3 منازل، أكبر من صفر. الفاصلة العربية «٫» والأرقام الهندية تُطبَّع. */
/** المبلغ رقماً لأوامر الخادم (حقول المال فيها أرقام لا نصوص)؛ null إن لم يكن مبلغاً موجباً صالحاً. */
export function amountNumber(raw) {
  const s = amountText(raw);
  return s === null ? null : Number(s);
}
/** المعدود في الجرد والاستلام رقماً: يقبل الصفر (خزينة فارغة)؛ null إن كان فارغاً أو غير صالح. */
export function countNumber(raw) {
  const s = String(raw ?? '').trim().replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[٫,]/g, '.');
  return /^\d{1,15}(\.\d{1,3})?$/.test(s) ? Number(s) : null;
}

export function amountText(raw) {
  const s = String(raw ?? '').trim().replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[٫,]/g, '.');
  if (!/^\d{1,15}(\.\d{1,3})?$/.test(s) || /^0+(\.0+)?$/.test(s)) return null;
  return s;
}
/** مجموع بالمليم (عدد صحيح) لتفادي كسور الفاصلة العائمة. */
export const milli = (s) => (s ? Math.round(Number(s) * 1000) : 0);
export const fromMilli = (m) => (m / 1000).toFixed(3);

/** لماذا لا يُقيَّد على الحساب يدوياً (كقاعدة المحرك 0041): null إن كان مسموحاً. */
export function manualBlock(a) {
  if (!a.is_posting) return 'تجميعي';
  if (a.status !== 'active') return 'موقوف';
  if (a.control_kind) return 'رقابي';
  return null;
}

/** خيارات قائمة الحسابات: مرتبة بالرقم، ومقسومة بجذور الدليل، والممنوع منها معطّل وسببه في نصه. */
export function accountOptions(accounts, selected) {
  const sorted = [...accounts].sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
  const byId = new Map(sorted.map((a) => [a.id, a]));
  const depth = (a) => { let n = 0; let x = a; while (x?.parent_id && byId.has(x.parent_id)) { n += 1; x = byId.get(x.parent_id); } return n; };
  const roots = sorted.filter((a) => !a.parent_id || !byId.has(a.parent_id));
  const rootOf = (a) => { let x = a; while (x.parent_id && byId.has(x.parent_id)) x = byId.get(x.parent_id); return x.id; };
  return [
    h('option', { value: '', selected: !selected }, 'اختر الحساب'),
    ...roots.map((r) => h('optgroup', { label: `${r.code} ${r.name}` }, ...sorted.filter((a) => a.id !== r.id && rootOf(a) === r.id).map((a) => {
      const why = manualBlock(a);
      return h('option', { value: a.id, disabled: Boolean(why) && a.id !== selected, selected: a.id === selected },
        `${'  '.repeat(Math.max(0, depth(a) - 1))}${a.code} ${a.name}${why ? ` — ${why}` : ''}`);
    }))),
  ];
}

export function branchName(id) {
  return (getState().branches || []).find((b) => b.id === id)?.name || '';
}

/** قائمة الفروع النشطة (من حالة الجلسة) كخيارات. */
export function branchOptions(selected) {
  return (getState().branches || []).filter((b) => b.status !== 'inactive').map((b) => h('option', { value: b.id, selected: b.id === selected }, b.name));
}

/** شرائح التصفية بنمط القوائم في R6-2. */
export function filterChips(items, current, onPick) {
  return h('div.qd-inv-filters', {}, ...items.map(([k, label]) => h(`button.qd-inv-fchip${current === k ? '.qd-on' : ''}`, {
    type: 'button', 'aria-pressed': current === k ? 'true' : 'false', on: { click: () => onPick(k) },
  }, label)));
}
