// أدوات مشتركة لصفحات الجزء ب من المحاسبة (R6-3B): الخزائن والأطراف والحسابات تُجلب عند كل فتح (بلا نسخة قديمة)،
// وشريط بحث بتاريخين، وتنفيذ أمر برمز التحقق عند الحاجة مع سبب الرفض بالعربية.
import { h, mount } from '../dom.js';
import { list, command } from '../api.js';
import { searchInput } from '../components/search.js';
import { errorBox, unknownOutcomeNotice } from '../components/form.js';
import { withSecondFactor } from '../components/second-factor.js';
import { toast } from '../components/toast.js';
import { accountingError } from '../labels.js';
import { money } from '../format.js';
import { base, loadAll, day } from './accounting-common.js';

export const TREASURY_KIND = { drawer: 'درج كاشير', safe: 'خزنة', bank: 'حساب مصرفي', wallet: 'محفظة إلكترونية', terminal: 'جهاز بطاقات' };
export const CHANNEL = { cash: 'نقداً', card: 'بطاقة', transfer: 'حوالة مصرفية', wallet: 'محفظة' };
export const chip = (map, k) => h(`span.qd-chip.${map[k]?.[1] || ''}`, {}, map[k]?.[0] || k);

/** مبلغ بعملته: الدينار باسمه، وغيره برمزه. */
export const amountIn = (v, cur) => (v === null || v === undefined ? '—' : `${money(v)}${cur && cur !== 'LYD' ? ` ${cur}` : ''}`);

export async function loadTreasuries() {
  return (await loadAll(`${base()}/treasuries`).catch(() => [])).filter((t) => t.status !== 'inactive');
}
export async function loadParties(role) {
  return loadAll(`${base()}/parties${role ? `?role=${role}` : ''}`).catch(() => []);
}
export const treasuryLabel = (t) => (t ? `${t.name} (${t.currency})` : '—');
export function treasuryOptions(treasuries, selected, { branch, currency, exclude, placeholder = 'اختر الخزينة' } = {}) {
  return [h('option', { value: '', selected: !selected }, placeholder),
    ...treasuries.filter((t) => (!branch || t.branch_id === branch) && (!currency || t.currency === currency) && t.id !== exclude)
      .map((t) => h('option', { value: t.id, selected: t.id === selected }, `${t.name} (${t.currency}) — ${money(t.balance)}`))];
}
export function partyOptions(parties, selected, placeholder = 'اختر الطرف') {
  return [h('option', { value: '', selected: !selected }, placeholder), ...parties.map((p) => h('option', { value: p.id, selected: p.id === selected }, p.name))];
}

/**
 * شريط بحث وتصفية: نص (رقم المستند، الطرف، المرجع) وتاريخان. onChange(filters) عند أي تغيير.
 * يعيد العنصر، و filters الحالية في كائن مشترك.
 */
export function searchBar(filters, onChange, placeholder = 'بحث برقم المستند أو الطرف أو المرجع') {
  const date = (key, label) => h('label.qd-fin-date', {}, h('span.qd-muted', {}, label),
    h('input', { type: 'date', value: filters[key] || '', 'aria-label': label, on: { change: (e) => { filters[key] = e.target.value; onChange(); } } }));
  const search = searchInput({ placeholder, onQuery: (v) => { filters.q = v.trim(); onChange(); } });
  search.querySelector('input').setAttribute('aria-label', 'بحث');
  if (filters.q) search.querySelector('input').value = filters.q;
  return h('div.qd-fin-search', {}, search, date('from', 'من'), date('to', 'إلى'));
}
export function query(path, filters, extra = {}) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...extra, q: filters.q, from: filters.from, to: filters.to })) if (v) p.set(k, v);
  const s = p.toString();
  return `${base()}${path}${s ? `?${s}` : ''}`;
}

/**
 * ينفّذ أمراً ويعرض الخطأ في msg. mfa: يمر بنافذة رمز التحقق. يعيد نتيجة الأمر ({type,id,version}) أو null.
 * onRetried: ما يُفعل إن نجح التحقق بعد نتيجة مجهولة.
 */
export async function runCommand(type, payload, { msg, mfa = false, intent, onRetried } = {}) {
  if (msg) mount(msg, []);
  const go = () => command(`${base()}/commands/${type}`, payload, { intent: intent || `${type}:${JSON.stringify(payload).length}` });
  const r = mfa ? await withSecondFactor(go) : await go();
  if (r.ok) return r.result?.result || r.result || {};
  if (r.cancelled) return null;
  const show = (e) => { if (msg) mount(msg, errorBox(accountingError(e) || e.message)); else toast(accountingError(e) || e.message, { kind: 'error' }); };
  if (r.unknown) {
    if (msg) mount(msg, unknownOutcomeNotice(r.retry, { onSuccess: () => { toast('تمّت العملية.'); onRetried?.(); }, onError: show }));
  } else show(r.error);
  return null;
}

/** حقل بعنوان بنمط رأس المستند. */
export const field = (label, input) => h('label.qd-inv-field', {}, h('span', {}, label), input);
export const info = (label, value) => h('div.qd-inv-field', {}, h('span', {}, label), h('b', {}, value ?? '—'));
export const backTo = (label, fn) => h('button.qd-link-btn.qd-inv-back', { type: 'button', on: { click: fn } }, `‹ ${label}`);

/** يقرأ مستنداً مفرداً (قراءة page: 1 ترجع الصف نفسه). */
export const readOne = (path) => list(`${base()}${path}`);

export { base, day, loadAll };
