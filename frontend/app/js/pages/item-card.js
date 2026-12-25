// بطاقة الصنف بخمسة تبويبات (الكتالوج الاحترافي K1–K13، حسب النموذج المعتمد a9cb01b، قسم «المخزون»).
// البيانات الأساسية (والوحدة الأساسية بقفلها الموحّد K2)، المتغيرات (وفروق أسعار القيم K6)، الوحدات والتعبئة
// (السلسلة K7، الافتراضيات والإتاحة، والباركود لكل مستوى)، الحقول المخصصة (K10–K12)، والمخزون والتسعير.
// كل كتابة أمر واحد، وبعده تُقرأ البطاقة من جديد. لا innerHTML: كل العناصر من h().
import { h, mount } from '../dom.js';
import { list, post, command, clearEtagCache } from '../api.js';
import { navigate } from '../router.js';
import { toast } from '../components/toast.js';
import { errorBox, unknownOutcomeNotice } from '../components/form.js';
import { icon } from '../icons.js';
import { money } from '../format.js';
import { base, trackingChip, qty, num, loadAll } from './inventory-common.js';
import { handoff } from './movements.js';

const TABS = [['basic', 'البيانات الأساسية'], ['var', 'المتغيرات'], ['uom', 'الوحدات والتعبئة'], ['cf', 'الحقول المخصصة'], ['stock', 'المخزون والتسعير']];
const KIND = { goods: 'بضاعة', material: 'خامة', service: 'خدمة' };
const FIELD_TYPE = { text: 'نص', number: 'رقم', list: 'قائمة', date: 'تاريخ', bool: 'نعم/لا' };
const LOCK = {
  movement: 'للصنف حركة مخزون، فلا تتغير حمايةً لمتوسط التكلفة.',
  document: 'الصنف في سطر مستند (مسودة أو مرحّل)، فلا تتغير.',
  packaging: 'للصنف وحدات تعبئة مبنية عليها، فلا تتغير.',
};
const REASONS = {
  BASE_UNIT_LOCKED: 'الوحدة الأساسية مقفلة: للصنف حركة أو سطر مستند أو وحدة تعبئة.',
  DUPLICATE_NAME: 'الاسم موجود.',
  OPTION_IN_USE: 'لا يُحذف خيار عليه قيم في الأصناف.',
  FIELD_TYPE: 'القيمة لا تناسب نوع الحقل.',
};
const FIELD_WORDS = {
  unit: 'اسم الوحدة غير موجود في القاموس أو مكرر أو هو الوحدة الأساسية.',
  contains: 'العدد يجب أن يكون أكبر من 1.',
  parent: 'المستوى الأب يجب أن يكون قبله.',
  defaults: 'افتراضي واحد للشراء وواحد للبيع، ومن وحدة متاحة لذلك.',
  extras: 'فرق السعر غير صحيح.',
  sku: 'رمز الصنف مكرر أو غير صحيح.',
  barcodes: 'الباركود مكرر أو غير صحيح.',
  variants: 'التوليفة موجودة أو ناقصة.',
  price: 'السعر غير صحيح.',
  name: 'الاسم مطلوب.',
};

export const isInternal = (code) => /^200\d{10}$/.test(code || '');
export const barcodeCell = (code) => (code
  ? h('span', {}, h('span.qd-code', { dir: 'ltr' }, code), isInternal(code) ? h('span.qd-chip.qd-inv-auto', {}, 'داخلي') : null)
  : h('span.qd-muted', {}, '—'));

/** نص خطأ أمر: حقل معروف، أو سبب حالة، أو رسالة الخادم. */
export function errorText(err) {
  const reason = err?.details?.reason || (err?.code === 'STATE_CONFLICT' ? err?.details?.state : null);
  if (reason && REASONS[reason]) return REASONS[reason];
  if (err?.field && FIELD_WORDS[err.field]) return FIELD_WORDS[err.field];
  return err?.message || 'تعذّر الحفظ.';
}

/** ينفّذ أمراً ويعرض نتيجته في box؛ يعيد النتيجة أو null. */
async function run(box, type, payload, opts = {}) {
  mount(box, h('p.qd-muted', {}, 'جارٍ الحفظ...'));
  const r = await command(`${base()}/commands/${type}`, payload, { intent: `${type}:${payload.product || payload.field || ''}`, ...opts });
  if (r.ok) { mount(box, null); return r.result?.result || r.result || {}; }
  if (r.unknown) {
    return new Promise((resolve) => {
      mount(box, unknownOutcomeNotice(r.retry, { onSuccess: (res) => { mount(box, null); resolve(res?.result || res || {}); }, onError: (e) => { mount(box, errorBox(errorText(e))); resolve(null); } }));
    });
  }
  mount(box, errorBox(errorText(r.error)));
  return null;
}

let unitNamesCache = null;
let fieldsCache = null;
export function forgetCatalogLookups() { unitNamesCache = null; fieldsCache = null; }
export async function loadUnitNames() {
  if (!unitNamesCache) unitNamesCache = await loadAll('/unit-names').catch(() => []);
  return unitNamesCache;
}
export async function loadFields() {
  if (!fieldsCache) fieldsCache = (await loadAll('/item-fields').catch(() => [])).sort((a, b) => a.position - b.position || String(a.name).localeCompare(String(b.name)));
  return fieldsCache;
}

const MAX_PROD_RAW_BYTES = 10 * 1024 * 1024;
const MAX_PROD_WEBP_BYTES = 512 * 1024;
const MAX_PROD_DIM = 600;

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('تعذّرت قراءة ملف الصورة.'));
    reader.readAsDataURL(file);
  });
}

async function compressProductToWebp(file) {
  if (!file) throw new Error('اختر صورة أولاً.');
  if (!['image/webp', 'image/jpeg', 'image/png'].includes(file.type)) {
    throw new Error('الصيغ المدعومة للرفع: WebP أو JPG أو PNG (وتُحفظ كـ WebP).');
  }
  if (file.size > MAX_PROD_RAW_BYTES) {
    throw new Error('حجم الصورة الأصلي كبير جداً (الحد الأقصى 10 ميغابايت).');
  }
  // نستخدم data: URL بدلاً من blob: للالتزام التام بسياسة CSP (img-src 'self' data:)
  const srcDataUrl = await readFileAsDataUrl(file);
  const rawB64 = srcDataUrl.includes(',') ? srcDataUrl.slice(srcDataUrl.indexOf(',') + 1) : srcDataUrl;
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('ملف الصورة غير صالح أو تالف.'));
    el.src = srcDataUrl;
  });
  const w = img.naturalWidth || img.width;
  const h0 = img.naturalHeight || img.height;
  if (file.type === 'image/webp' && file.size <= 180 * 1024 && Math.max(w, h0) <= MAX_PROD_DIM) {
    return { mimeType: 'image/webp', data: rawB64 };
  }
  const scale = Math.min(1, MAX_PROD_DIM / Math.max(w, h0, 1));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h0 * scale));
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  let dataUrl = canvas.toDataURL('image/webp', 0.78);
  if (!dataUrl.startsWith('data:image/webp;base64,')) {
    if (file.type === 'image/webp' && file.size <= MAX_PROD_WEBP_BYTES) {
      return { mimeType: 'image/webp', data: rawB64 };
    }
    throw new Error('المتصفح لا يدعم تحويل الصورة إلى WebP. ارفع صورة WebP مباشرة.');
  }
  let b64 = dataUrl.slice('data:image/webp;base64,'.length);
  if (Math.floor((b64.length * 3) / 4) > MAX_PROD_WEBP_BYTES) {
    dataUrl = canvas.toDataURL('image/webp', 0.6);
    b64 = dataUrl.slice('data:image/webp;base64,'.length);
  }
  if (Math.floor((b64.length * 3) / 4) > MAX_PROD_WEBP_BYTES) {
    throw new Error('حجم الصورة بعد الضغط أكبر من 512 كيلوبايت.');
  }
  return { mimeType: 'image/webp', data: b64 };
}

/**
 * يرسم بطاقة الصنف id داخل page. onBack يعيد للقائمة. tab يفتح تبويباً بعينه.
 */
export async function renderItemCard(page, id, { onBack, canManage = false, tab = 'basic', backButton } = {}) {
  let current = tab;
  let p;
  let units = [];
  let fields = [];
  async function reload() {
    try {
      [p, units, fields] = await Promise.all([list(`${base()}/items/${id}`), loadUnitNames(), loadFields()]);
    } catch (err) {
      mount(page, [backButton(), errorBox(err.message)]);
      return false;
    }
    return true;
  }
  mount(page, h('div.qd-loading', {}, 'تحميل...'));
  if (!(await reload())) return;

  const body = h('div.qd-kc-body');
  const activeUnits = () => units.filter((u) => u.status === 'active');

  function header() {
    const service = p.kind === 'service';
    const vs = (p.variants || []).filter((v) => v.status === 'active').length;
    return h('div.qd-inv-ph', {},
      h('div.qd-inv-ico', {}, p.image_url ? h('img.qd-inv-ico-img', { src: p.image_url, alt: p.name, loading: 'lazy', decoding: 'async' }) : icon('package', { size: 26 })),
      h('div.qd-inv-grow', {}, h('h1', {}, p.name),
        h('div.qd-inv-meta', {}, h('span.qd-code', { dir: 'ltr' }, p.code || ''), h('span', {}, KIND[p.kind] || ''),
          p.category ? h('span', {}, p.category) : null, p.brand ? h('span', {}, p.brand) : null,
          h('span', {}, (p.options || []).length ? `${vs} متغيرات` : 'بلا متغيرات'), h('span', {}, `الأساسية ${p.base_unit}`),
          trackingChip(p.tracking?.kind, { expiry: p.tracking?.expiry, service }))),
      service ? null : h('button.qd-btn-secondary', { type: 'button', on: { click: () => { handoff.product = p; navigate('#/inventory/movements'); } } }, 'حركة الصنف'));
  }

  function tabsBar() {
    return h('div.qd-section-tabs.qd-inv-wtabs', { role: 'tablist', 'aria-label': 'أقسام بطاقة الصنف' },
      ...TABS.map(([k, l]) => h(`button.qd-section-tab${current === k ? '.active' : ''}`, {
        type: 'button', role: 'tab', 'aria-selected': current === k ? 'true' : 'false', on: { click: () => { current = k; paint(); } },
      }, l)));
  }

  function paint() {
    const views = { basic: basicView, var: variantsView, uom: uomView, cf: fieldsView, stock: stockView };
    mount(body, views[current]());
    mount(page, [backButton(), header(), tabsBar(), body]);
  }

  async function after(msg) {
    toast(msg, { kind: 'success' });
    if (await reload()) paint();
  }

  const field = (label, input, hint) => h('label.qd-inv-field', {}, h('span', {}, label), input, hint ? h('small.qd-muted', {}, hint) : null);

  // ——— البيانات الأساسية ———
  function basicView() {
    const dis = !canManage;
    const err = h('div');
    const name = h('input', { value: p.name, maxlength: 160, disabled: dis, 'aria-label': 'اسم الصنف' });
    const price = h('input', { value: p.price ?? '', inputmode: 'decimal', dir: 'ltr', disabled: dis, 'aria-label': 'السعر المرجعي' });
    const lock = p.base_unit_lock;
    const names = activeUnits().map((u) => u.name);
    if (!names.includes(p.base_unit)) names.unshift(p.base_unit);
    const bu = h('select', { 'aria-label': 'الوحدة الأساسية', disabled: dis || Boolean(lock) }, ...names.map((n) => h('option', { value: n, selected: n === p.base_unit }, n)));
    const buErr = h('div');
    const saveBu = h('button.qd-btn-secondary', { type: 'button', disabled: dis || Boolean(lock), on: { click: async () => {
      if (bu.value === p.base_unit) return;
      const res = await run(buErr, 'catalog.change_base_unit', { product: p.id, unit: bu.value }, { expectedVersion: p.version });
      if (res) after('تغيّرت الوحدة الأساسية.');
    } } }, 'تغيير الوحدة');
    const save = h('button.qd-btn-primary', { type: 'button', disabled: dis, on: { click: async () => {
      const payload = { product: p.id, name: name.value.trim(), status: p.status || 'active',
        ...(p.category_id ? { category: p.category_id } : {}), ...(price.value.trim() ? { price: num(price.value) } : {}) };
      const res = await run(err, 'catalog.update_product', payload, { expectedVersion: p.version });
      if (res) after('حُفظت البيانات الأساسية.');
    } } }, 'حفظ');
    const imgErr = h('div');
    const fileIn = h('input.qd-sr-file', { type: 'file', accept: 'image/webp,image/jpeg,image/png', disabled: dis, 'aria-label': 'اختيار صورة الصنف' });
    const pickBtn = h('button.qd-btn-secondary', { type: 'button', disabled: dis, on: { click: () => fileIn.click() } }, p.image_url ? 'تغيير الصورة' : 'رفع صورة WebP');
    const delBtn = p.image_url && canManage ? h('button.qd-btn-secondary', { type: 'button', on: { click: async () => {
      mount(imgErr, null);
      delBtn.disabled = true;
      pickBtn.disabled = true;
      try {
        await post(`${base()}/items/${p.id}/image`, { image: null });
        clearEtagCache();
        after('أُزيلت صورة الصنف.');
      } catch (e) {
        mount(imgErr, errorBox(e.message));
        delBtn.disabled = false;
        pickBtn.disabled = false;
      }
    } } }, 'إزالة الصورة') : null;
    fileIn.addEventListener('change', async () => {
      const f = fileIn.files?.[0];
      fileIn.value = '';
      if (!f) return;
      mount(imgErr, null);
      pickBtn.disabled = true;
      if (delBtn) delBtn.disabled = true;
      try {
        const image = await compressProductToWebp(f);
        await post(`${base()}/items/${p.id}/image`, { image });
        clearEtagCache();
        after('حُفظت صورة الصنف بصيغة WebP.');
      } catch (e) {
        mount(imgErr, errorBox(e.message));
        pickBtn.disabled = false;
        if (delBtn) delBtn.disabled = false;
      }
    });
    const imgSection = h('div.qd-prod-img-box', {},
      h('div.qd-prod-img-preview', {}, p.image_url
        ? h('img', { src: p.image_url, alt: p.name, loading: 'lazy', decoding: 'async' })
        : icon('package', { size: 28 })),
      h('div.qd-prod-img-meta', {},
        h('b', {}, 'صورة الصنف (تُعرض في القائمة ونقطة البيع)'),
        h('small.qd-muted', {}, 'تُحوَّل تلقائياً إلى WebP مصغّر (حتى 600×600) لسرعة نقطة البيع.'),
        canManage ? h('div.qd-prod-img-actions', {}, fileIn, pickBtn, delBtn) : null,
        imgErr));
    return h('section.qd-card.qd-kc-basic', {},
      h('h2', {}, 'البيانات الأساسية'),
      imgSection,
      h('div.qd-inv-grid', {},
        field('اسم الصنف', name),
        field('النوع', h('input', { value: KIND[p.kind] || p.kind, disabled: true, 'aria-label': 'النوع' }), 'النوع ثابت بعد الإنشاء.'),
        field('السعر المرجعي', price),
        h('div.qd-inv-field', {}, h('span', {}, 'الوحدة الأساسية ', lock ? h('span.qd-chip.qd-kc-lock', {}, 'مقفلة') : null),
          h('div.qd-kc-row', {}, bu, saveBu),
          h('small.qd-muted', {}, lock ? LOCK[lock] : 'تتغير ما دام الصنف بلا حركة مخزون ولا سطر مستند ولا وحدة تعبئة.'), buErr)),
      err,
      canManage ? h('div.qd-modal-actions', {}, save) : null);
  }

  // ——— المتغيرات ———
  function variantsView() {
    const opts = p.options || [];
    const valueName = new Map(opts.flatMap((o) => o.values.map((v) => [v.id, v.value])));
    const rows = (p.variants || []).map((v) => h('tr', {},
      h('td', {}, h('b', {}, v.label || (v.values || []).map((x) => valueName.get(x)).filter(Boolean).join(' · ') || p.name)),
      h('td', {}, v.sku ? h('span.qd-code', { dir: 'ltr' }, v.sku) : h('span.qd-muted', {}, '—')),
      h('td', {}, (v.barcodes || []).filter((b) => !b.unit).map((b) => h('div', {}, barcodeCell(b.barcode)))),
      h('td', {}, v.price == null ? '' : money(v.price)),
      h('td', {}, v.status === 'active' ? h('span.qd-chip', {}, 'فعّال') : h('span.qd-chip.qd-muted', {}, 'موقوف'))));
    const list1 = h('section.qd-card', {}, h('h2', {}, `المتغيرات (${(p.variants || []).length})`),
      h('div.qd-table-wrap', {}, h('table.qd-table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'المتغير'), h('th', {}, 'رمز الصنف'), h('th', {}, 'الباركود'), h('th', {}, 'السعر'), h('th', {}, 'الحالة'))),
        h('tbody', {}, ...rows))));
    if (!opts.length) {
      return h('div', {}, list1, h('p.qd-muted', {}, 'صنف بلا سمات: متغير واحد. السمات تُختار عند إنشاء الصنف.'));
    }
    // فروق أسعار القيم (K6)
    const extras = new Map((p.extras || []).map((e) => [e.value, e.extra]));
    const exInputs = [];
    const exErr = h('div');
    const exBox = h('section.qd-card', {}, h('h2', {}, 'فروق أسعار القيم'),
      h('p.qd-muted', {}, 'مثلاً XL = +5: يُضاف لسعر المتغير الذي يحمل القيمة عند إنشائه.'),
      ...opts.map((o) => h('div.qd-kc-attr', {}, h('b', {}, o.name),
        h('div.qd-kc-vals', {}, ...o.values.map((v) => {
          const inp = h('input.qd-inv-mini', { value: extras.get(v.id) ?? '', inputmode: 'decimal', dir: 'ltr', placeholder: '+0', disabled: !canManage, 'aria-label': `فرق سعر ${v.value}` });
          exInputs.push([v.id, inp]);
          return h('label.qd-kc-vchip', {}, h('span', {}, v.value), inp);
        })))),
      exErr,
      canManage ? h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: async () => {
        const list2 = exInputs.filter(([, i]) => i.value.trim() !== '').map(([value, i]) => ({ value, extra: num(i.value) }));
        const res = await run(exErr, 'catalog.set_value_extras', { product: p.id, extras: list2 });
        if (res) after('حُفظت فروق الأسعار.');
      } } }, 'حفظ الفروق')) : null);
    // متغير جديد من قيم موجودة (يرث التعبئة الفعالة K9)
    const sels = opts.map((o) => h('select', { 'aria-label': o.name }, h('option', { value: '' }, `— ${o.name} —`), ...o.values.map((v) => h('option', { value: v.id }, v.value))));
    const sku = h('input', { maxlength: 40, dir: 'ltr', 'aria-label': 'رمز الصنف للمتغير الجديد' });
    const vprice = h('input', { inputmode: 'decimal', dir: 'ltr', 'aria-label': 'سعر المتغير الجديد' });
    const addErr = h('div');
    const add = canManage ? h('section.qd-card', {}, h('h2', {}, 'متغير جديد'),
      h('div.qd-inv-grid', {}, ...sels.map((s, i) => field(opts[i].name, s)), field('رمز الصنف', sku), field('السعر', vprice, 'فارغ = السعر المرجعي مع فروق القيم.')),
      h('small.qd-muted', {}, 'يرث المتغير الجديد مستويات التعبئة الفعالة بباركود داخلي جديد لكل مستوى.'),
      addErr,
      h('div.qd-modal-actions', {}, h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
        if (sels.some((s) => !s.value)) { mount(addErr, errorBox('اختر قيمة لكل سمة.')); return; }
        let pr = vprice.value.trim() ? num(vprice.value) : (p.price == null ? null : Number(p.price));
        if (!vprice.value.trim() && pr != null) for (const s of sels) pr += Number(extras.get(s.value) || 0);
        const v = { values: sels.map((s) => s.value), ...(sku.value.trim() ? { sku: sku.value.trim() } : {}), ...(pr != null ? { price: Math.round(pr * 1000) / 1000 } : {}) };
        const res = await run(addErr, 'catalog.add_variants', { product: p.id, variants: [v] });
        if (res) after('أُضيف المتغير.');
      } } }, 'إضافة المتغير'))) : null;
    return h('div.qd-kc-stack', {}, list1, exBox, add);
  }

  // ——— الوحدات والتعبئة ———
  function uomView() {
    const v0 = (p.variants || []).find((v) => v.status === 'active') || (p.variants || [])[0];
    const cur = (v0?.units || []).slice();
    const idx = new Map(cur.map((u, i) => [u.id, i]));
    const levels = cur.map((u) => ({ unit: u.unit, contains: String(u.contains ?? u.factor), parent: u.parent ? idx.get(u.parent) : null, price: u.price ?? '',
      canBuy: u.canBuy !== false, canSell: u.canSell !== false }));
    let buy = cur.findIndex((u) => u.buyDefault);
    let sell = cur.findIndex((u) => u.sellDefault);
    const box = h('div');
    const err = h('div');
    const chainBox = h('div.qd-kc-chain');
    const factorOf = (i, seen = 0) => {
      const l = levels[i];
      const c = num(l.contains);
      if (!(c > 0) || seen > 10) return NaN;
      return l.parent == null ? c : c * factorOf(l.parent, seen + 1);
    };
    const below = (l) => (l.parent == null ? p.base_unit : levels[l.parent]?.unit || '?');
    function paintChain() {
      mount(chainBox, [h('span.qd-kc-ul.qd-kc-base', {}, p.base_unit, ' ', h('small', {}, '1')),
        ...levels.flatMap((l, i) => [h('span.qd-kc-arr', { 'aria-hidden': 'true' }, '←'),
          h('span.qd-kc-ul', {}, l.unit || '؟', ' ', h('small', {}, `= ${l.contains || '?'} ${below(l)}${l.parent != null ? ` = ${qty(factorOf(i))} ${p.base_unit}` : ''}`))])]);
    }
    function paintRows() {
      const names = activeUnits().map((u) => u.name).filter((n) => n !== p.base_unit);
      const dis = !canManage;
      const rows = levels.map((l, i) => {
        if (l.unit && !names.includes(l.unit)) names.push(l.unit);
        const f = factorOf(i);
        const pr = num(l.price);
        const per = Number.isFinite(pr) && f > 0 ? pr / f : null;
        const upd = (k, val) => { levels[i][k] = val; paintChain(); };
        return h('tr', {},
          h('td', {}, h('select', { 'aria-label': `اسم المستوى ${i + 1}`, disabled: dis, on: { change: (e) => { upd('unit', e.target.value); paintRows(); } } },
            h('option', { value: '' }, '—'), ...names.map((n) => h('option', { value: n, selected: n === l.unit }, n)))),
          h('td', {}, h('div.qd-kc-row', {}, h('input.qd-inv-mini', { value: l.contains, inputmode: 'decimal', dir: 'ltr', disabled: dis, 'aria-label': `عدد المستوى ${i + 1}`,
            on: { change: (e) => { upd('contains', e.target.value); paintRows(); } } }),
          h('select', { 'aria-label': `يحتوي من (المستوى ${i + 1})`, disabled: dis, on: { change: (e) => { upd('parent', e.target.value === '' ? null : Number(e.target.value)); paintRows(); } } },
            h('option', { value: '', selected: l.parent == null }, p.base_unit),
            ...levels.slice(0, i).map((x, j) => h('option', { value: String(j), selected: l.parent === j }, x.unit || `المستوى ${j + 1}`))))),
          h('td', {}, h('b', {}, Number.isFinite(f) ? qty(f) : '؟'), ' ', h('span.qd-muted', {}, p.base_unit)),
          h('td', {}, h('input.qd-inv-mini', { value: l.price, inputmode: 'decimal', dir: 'ltr', disabled: dis, 'aria-label': `سعر المستوى ${i + 1}`,
            on: { change: (e) => { upd('price', e.target.value); paintRows(); } } }),
          per != null ? h('div.qd-muted.qd-inv-sub', {}, `${p.base_unit} ${money(per)}`) : null),
          h('td', {}, h('label.qd-kc-tgl', {}, h('input', { type: 'radio', name: 'kc-buy', checked: buy === i, disabled: dis || !l.canBuy, on: { change: () => { buy = i; } } }), ' شراء'),
            h('label.qd-kc-tgl', {}, h('input', { type: 'radio', name: 'kc-sell', checked: sell === i, disabled: dis || !l.canSell, on: { change: () => { sell = i; } } }), ' بيع')),
          h('td', {}, h('label.qd-kc-tgl', {}, h('input', { type: 'checkbox', checked: l.canBuy, disabled: dis, on: { change: (e) => { l.canBuy = e.target.checked; if (!l.canBuy && buy === i) buy = -1; paintRows(); } } }), ' للشراء'),
            h('label.qd-kc-tgl', {}, h('input', { type: 'checkbox', checked: l.canSell, disabled: dis, on: { change: (e) => { l.canSell = e.target.checked; if (!l.canSell && sell === i) sell = -1; paintRows(); } } }), ' للبيع')),
          h('td', {}, dis ? null : h('button.qd-link-btn', { type: 'button', 'aria-label': `حذف المستوى ${i + 1}`, on: { click: () => {
            levels.splice(i, 1);
            for (const x of levels) { if (x.parent === i) x.parent = null; else if (x.parent > i) x.parent -= 1; }
            if (buy === i) buy = -1; else if (buy > i) buy -= 1;
            if (sell === i) sell = -1; else if (sell > i) sell -= 1;
            paintChain(); paintRows();
          } } }, '✕')));
      });
      mount(box, h('div.qd-table-wrap', {}, h('table.qd-table.qd-kc-uom', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'المستوى'), h('th', {}, 'يحتوي'), h('th', {}, 'العامل الكلي'), h('th', {}, 'سعر البيع'), h('th', {}, 'افتراضي'), h('th', {}, 'متاح'), h('th', {}, ''))),
        h('tbody', {},
          h('tr.qd-kc-baseu', {}, h('td', {}, h('b', {}, p.base_unit), ' ', h('span.qd-chip.qd-kc-lock', {}, 'أساسية')), h('td', {}, '—'), h('td', {}, h('b', {}, '1')),
            h('td', {}, p.price == null ? '' : money(p.price)),
            h('td', {}, h('label.qd-kc-tgl', {}, h('input', { type: 'radio', name: 'kc-buy', checked: buy < 0, disabled: dis, on: { change: () => { buy = -1; } } }), ' شراء'),
              h('label.qd-kc-tgl', {}, h('input', { type: 'radio', name: 'kc-sell', checked: sell < 0, disabled: dis, on: { change: () => { sell = -1; } } }), ' بيع')),
            h('td', {}, 'دائماً'), h('td', {})),
          ...rows))));
    }
    paintChain();
    paintRows();
    const save = async () => {
      const payload = { product: p.id, levels: levels.map((l, i) => ({
        unit: l.unit, contains: num(l.contains), ...(l.parent != null ? { parent: l.parent } : {}),
        ...(String(l.price).trim() !== '' ? { price: num(l.price) } : {}),
        can_buy: l.canBuy, can_sell: l.canSell, ...(buy === i ? { buy_default: true } : {}), ...(sell === i ? { sell_default: true } : {}),
      })) };
      const res = await run(err, 'catalog.set_packaging', payload);
      if (res) after('حُفظت التعبئة.');
    };
    // الوحدات والباركود (قراءة: كل متغير × مستوى، والباركود الداخلي 200…)
    const multi = (p.variants || []).length > 1;
    const unitRows = (p.variants || []).filter((v) => v.status === 'active').flatMap((v) => {
      const us = [{ id: null, unit: p.base_unit, factor: 1, price: v.price }, ...(v.units || [])];
      return us.map((u) => {
        const codes = (v.barcodes || []).filter((b) => (b.unit || null) === u.id).map((b) => b.barcode);
        return h('tr', {},
          h('td', {}, h('b', {}, u.unit), multi && v.label ? h('div.qd-muted.qd-inv-sub', {}, v.label) : null),
          h('td', {}, `${qty(u.factor)} ${p.base_unit}`),
          h('td', {}, codes.length ? codes.map((c) => h('div', {}, barcodeCell(c))) : h('span.qd-muted', {}, '—')),
          h('td', {}, u.price == null ? '' : money(u.price)));
      });
    });
    return h('div.qd-kc-stack', {},
      h('section.qd-card', {}, h('h2', {}, 'السلسلة'), chainBox,
        h('p.qd-muted', {}, `الوحدة الأساسية عاملها 1، وعليها التكلفة والمخزون. شراء صندوق فيه 48 ${p.base_unit} يُدخل 48 ${p.base_unit} بتكلفة الصندوق مقسومة عليها.`)),
      h('section.qd-card', {}, h('h2', {}, 'مستويات التعبئة'), box,
        canManage ? h('div.qd-kc-row', {}, h('button.qd-link-btn', { type: 'button', on: { click: () => {
          if (levels.length >= 10) return;
          levels.push({ unit: '', contains: '', parent: levels.length ? levels.length - 1 : null, price: '', canBuy: true, canSell: true });
          paintChain(); paintRows();
        } } }, '+ مستوى أعلى'), h('small.qd-muted', {}, 'التغيير يُطبَّق على كل المتغيرات الفعالة. المستوى الذي يتغير عدده يُستبدل بمستوى جديد بباركود داخلي جديد.')) : null,
        err,
        canManage ? h('div.qd-modal-actions', {}, h('button.qd-btn-primary', { type: 'button', on: { click: save } }, 'حفظ التعبئة')) : null),
      h('section.qd-card', {}, h('h2', {}, 'الوحدات والباركود'),
        h('div.qd-table-wrap', {}, h('table.qd-table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'الوحدة'), h('th', {}, 'فيها'), h('th', {}, 'الباركود'), h('th', {}, 'السعر'))),
          h('tbody', {}, ...unitRows)))));
  }

  // ——— الحقول المخصصة ———
  function fieldsView() {
    const active = fields.filter((f) => f.status === 'active');
    const values = new Map((p.fields || []).map((f) => [f.field, f.value]));
    const err = h('div');
    const inputs = active.map((f) => {
      const v = values.get(f.id);
      const label = `${f.name}`;
      let input;
      if (f.type === 'list') {
        input = h('select', { 'aria-label': label, disabled: !canManage }, h('option', { value: '' }, '—'), ...(f.options || []).map((o) => h('option', { value: o, selected: v === o }, o)));
      } else if (f.type === 'bool') {
        input = h('input', { type: 'checkbox', checked: v === true, disabled: !canManage, 'aria-label': label });
      } else {
        input = h('input', { value: v ?? '', disabled: !canManage, 'aria-label': label, ...(f.type === 'date' ? { type: 'date' } : {}), ...(f.type === 'number' ? { inputmode: 'decimal', dir: 'ltr' } : {}) });
      }
      return { f, input };
    });
    const read = ({ f, input }) => {
      if (f.type === 'bool') return input.checked ? true : (values.get(f.id) === true ? false : null);
      const s = input.value.trim();
      return s === '' ? null : s;
    };
    const printed = active.filter((f) => f.print && values.get(f.id) != null && values.get(f.id) !== '');
    const shown = (v) => (v === true ? 'نعم' : v === false || v == null || v === '' ? '—' : String(v));
    return h('div.qd-inv-two.qd-kc-cf', {},
      h('section.qd-card', {}, h('h2', {}, 'قيم هذا الصنف'),
        active.length ? h('div.qd-inv-grid', {}, ...inputs.map(({ f, input }) => h('label.qd-inv-field', {},
          h('span', {}, f.name, ' ', h('small.qd-muted', {}, FIELD_TYPE[f.type] || f.type)), input,
          h('span.qd-kc-flags', {}, f.invoice_column ? h('span.qd-chip', {}, '⚙ عمود في الفاتورة') : null, f.print ? h('span.qd-chip', {}, 'يظهر في الطباعة') : null))))
          : h('p.qd-muted', {}, 'لا حقول بعد. عرّفها من «القاموس والحقول».'),
        err,
        h('div.qd-modal-actions', {},
          h('button.qd-link-btn', { type: 'button', on: { click: () => navigate('#/inventory/catalog-settings') } }, 'تعريف الحقول'),
          canManage && active.length ? h('button.qd-btn-primary', { type: 'button', on: { click: async () => {
            const vals = inputs.map((x) => ({ field: x.f.id, value: read(x) })).filter((x) => !(x.value === null && !values.has(x.field)));
            if (!vals.length) return;
            const res = await run(err, 'catalog.set_field_values', { product: p.id, values: vals });
            if (res) after('حُفظت قيم الحقول.');
          } } }, 'حفظ القيم') : null)),
      h('section.qd-card', {}, h('h2', {}, 'أين تظهر'),
        h('p.qd-muted', {}, 'في ⚙ فاتورة الشراء أعمدة اختيارية تُسحب قيمها من هنا:'),
        h('div.qd-kc-flags', {}, ...(active.filter((f) => f.invoice_column).map((f) => h('span.qd-chip', {}, `${f.name}: ${shown(values.get(f.id))}`))), active.some((f) => f.invoice_column) ? null : '—'),
        h('p.qd-muted', {}, 'في الطباعة تحت اسم الصنف:'),
        h('div.qd-kc-pv', {}, h('b', {}, p.name), h('div.qd-muted', {}, printed.map((f) => `${f.name}: ${shown(values.get(f.id))}`).join(' · ') || '—'))));
  }

  // ——— المخزون والتسعير ———
  function stockView() {
    if (p.kind === 'service') return h('section.qd-card', {}, h('p.qd-muted', {}, 'الخدمة بلا مخزون ولا تكلفة استبدال.'));
    const total = (p.balances || []).reduce((a, b) => a + Number(b.onHand), 0);
    const hasValue = (p.balances || []).some((b) => b.value !== undefined);
    const value = (p.balances || []).reduce((a, b) => a + Number(b.value || 0), 0);
    const byWarehouse = new Map();
    for (const b of p.balances || []) {
      const w = byWarehouse.get(b.warehouse) || { name: b.name, onHand: 0 };
      w.onHand += Number(b.onHand);
      byWarehouse.set(b.warehouse, w);
    }
    const repl = h('div.fact', {}, h('span', {}, 'الاستبدال اليوم'), h('b', {}, '—'));
    const v0 = (p.variants || [])[0];
    if (v0) {
      list(`${base()}/replacement-costs?variant=${encodeURIComponent(v0.id)}`).then((r) => {
        const row = (r.items || [])[0];
        if (row && row.replacement != null) mount(repl, [h('span', {}, 'الاستبدال اليوم'), h('b', {}, money(row.replacement))]);
      }).catch(() => { repl.remove(); });
    }
    return h('div.qd-kc-stack', {},
      h('div.facts', {},
        h('div.fact', {}, h('span', {}, 'الرصيد في كل المخازن'), h('b', {}, `${qty(total)} ${p.base_unit}`)),
        hasValue ? h('div.fact', {}, h('span', {}, 'قيمة الرصيد'), h('b', {}, money(value))) : null,
        hasValue && total > 0 ? h('div.fact', {}, h('span', {}, 'متوسط التكلفة'), h('b', {}, money(value / total))) : null,
        h('div.fact', {}, h('span', {}, 'سعر البيع'), h('b', {}, p.price == null ? '—' : money(p.price))),
        repl),
      h('section.qd-card', {}, h('h2', {}, 'الرصيد حسب المخزن'),
        byWarehouse.size ? h('table.qd-table', {}, h('tbody', {}, ...[...byWarehouse.values()].map((w) => h('tr', {},
          h('td', {}, w.name), h('td', {}, h(`b${w.onHand === 0 ? '.qd-inv-zero' : ''}`, {}, qty(w.onHand))))))) : h('p.qd-muted', {}, 'لا رصيد بعد.'),
        h('p.qd-muted', {}, 'الكميات بالوحدة الأساسية، والتعبئة تظهر في المستندات.')));
  }

  paint();
  return { reload, onBack };
}

