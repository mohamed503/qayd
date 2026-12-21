// المخزون ← استيراد الأصناف (الكتالوج الاحترافي K14–K17، حسب النموذج المعتمد a9cb01b).
// ثلاث خطوات: الملف (xlsx أو csv، يُقرأ في المتصفح) ← مطابقة الأعمدة (اكتشاف بالمرادفات، والمطابقة السابقة محفوظة
// للشركة) ← المعاينة (أمر catalog.import_preview بلا كتابة: العدّ والأخطاء برقم الصف و«موجود، سيُتجاهل») ثم الحفظ
// بأمر catalog.import ببصمة المعاينة نفسها. صف خاطئ واحد يمنع الحفظ كله، ويمكن استبعاد الصفوف الخاطئة وإعادة المعاينة.
import { h, mount } from '../dom.js';
import { list, command } from '../api.js';
import { hasAny } from '../state.js';
import { registerPage, navigate } from '../router.js';
import { toast } from '../components/toast.js';
import { errorBox, unknownOutcomeNotice } from '../components/form.js';
import { base, loadAll } from './inventory-common.js';
import { errorText, forgetCatalogLookups, loadUnitNames } from './item-card.js';
import { readSheetFile, readCsv, SheetError } from '../xlsx.js';
import { forgetLookups } from '../components/item-picker.js';

const STD = [['name', 'اسم الصنف'], ['barcode', 'الباركود'], ['sku', 'رمز الصنف'], ['unit', 'الوحدة الأساسية'], ['price', 'سعر البيع'], ['cost', 'التكلفة']];
const SYN = {
  name: ['اسم الصنف', 'الصنف', 'الاسم', 'اسم المنتج', 'name', 'item', 'item name', 'product', 'product name', 'description'],
  barcode: ['باركود', 'الباركود', 'barcode', 'ean', 'upc', 'gtin'],
  sku: ['sku', 'رمز الصنف', 'الكود', 'code', 'رقم الموديل', 'model', 'model no'],
  unit: ['الوحدة', 'الوحدة الأساسية', 'unit', 'uom'],
  price: ['سعر البيع', 'السعر', 'price', 'sale price', 'selling price'],
  cost: ['التكلفة', 'سعر الشراء', 'cost', 'purchase price', 'unit cost'],
};
const TYPES = [['text', 'نص'], ['number', 'رقم'], ['list', 'قائمة'], ['date', 'تاريخ'], ['bool', 'نعم/لا']];
const REASON = {
  EMPTY_NAME: 'اسم الصنف فارغ',
  BAD_BARCODE: 'باركود غير صالح',
  BAD_SKU: 'رمز الصنف غير صالح',
  BAD_PRICE: 'سعر غير صالح أو سالب',
  BAD_COST: 'تكلفة غير صالحة أو سالبة',
  UNKNOWN_UNIT: 'الوحدة ليست في القاموس',
  BAD_PACK: 'وحدة التعبئة مكررة أو هي الوحدة الأساسية',
  BAD_FACTOR: 'عدد وحدة التعبئة يجب أن يكون أكبر من 1',
  DUPLICATE_BARCODE: 'باركود مكرر',
  DUPLICATE_SKU: 'رمز الصنف مكرر',
  ATTRIBUTE_TOO_LONG: 'قيمة سمة أطول من 60 حرفاً',
  DUPLICATE_ROW: 'التوليفة نفسها مكررة للصنف',
  MISSING_ATTRIBUTE: 'قيمة سمة ناقصة',
  TOO_MANY_VARIANTS: 'أكثر من 200 متغير للصنف',
  PACK_MISMATCH: 'التعبئة تختلف بين متغيرات الصنف',
  UNKNOWN_FIELD: 'حقل غير معرّف',
  FIELD_TYPE: 'القيمة لا تناسب نوع الحقل',
};
const norm = (s) => String(s || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/[ً-ْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/\s+/g, ' ').trim().slice(0, 60);
const grp = (label, ...children) => { const g = h('optgroup', {}, ...children); g.label = label; return g; };
const hash6 = (s) => { let x = 5381; for (const ch of s) x = ((x * 33) ^ ch.charCodeAt(0)) >>> 0; return x.toString(16).padStart(8, '0').slice(0, 8); };

registerPage('catalog-import', (container) => {
  const page = h('div.qd-page.qd-ki');
  mount(container, page);
  if (!hasAny(['catalog.manage'])) { mount(page, [h('h1', {}, 'استيراد الأصناف'), h('p.qd-muted', {}, 'الاستيراد لمن يملك إدارة الكتالوج.')]); return; }

  const st = { step: 1, file: '', sheet: null, map: [], units: [], attrs: [], fields: [], saved: {}, preview: null, skip: new Set(), busy: false, done: null };
  const err = h('div');

  async function lookups() {
    const [units, attrs, fields, saved] = await Promise.all([
      loadUnitNames(), loadAll('/attributes').catch(() => []), loadAll('/item-fields').catch(() => []),
      list(`${base()}/import-mapping`).catch(() => ({ mapping: {} })),
    ]);
    st.units = units.filter((u) => u.status === 'active').map((u) => u.name);
    st.attrs = attrs;
    st.fields = fields.filter((f) => f.status === 'active');
    st.saved = saved?.mapping || {};
  }

  // اكتشاف الهدف: المطابقة المحفوظة أولاً، ثم المرادفات، ثم سمة أو حقل بالاسم نفسه، ثم «عدد في الكرتونة».
  function detect(header) {
    const n = norm(header);
    const saved = st.saved[n];
    if (typeof saved === 'string' && valid(saved)) return saved;
    for (const [k, words] of Object.entries(SYN)) if (words.some((w) => norm(w) === n)) return k;
    const a = st.attrs.find((x) => norm(x.name) === n);
    if (a) return `attr:${a.name}`;
    const f = st.fields.find((x) => norm(x.name) === n);
    if (f) return `cf:${f.key}`;
    const u = st.units.find((x) => n.includes(norm(x)) && /عدد|pcs|qty|بال|في/.test(n));
    if (u) return `pack:${u}`;
    return '';
  }
  function valid(t) {
    if (!t || STD.some(([k]) => k === t)) return true;
    const [kind, rest] = [t.slice(0, t.indexOf(':')), t.slice(t.indexOf(':') + 1)];
    if (kind === 'attr') return rest.length > 0;
    if (kind === 'cf') return st.fields.some((f) => f.key === rest);
    if (['pack', 'packbc', 'packprice'].includes(kind)) return st.units.includes(rest);
    if (kind === 'newcf') return TYPES.some(([k]) => k === rest);
    return false;
  }

  function paint() {
    const steps = h('ol.qd-ki-steps', {}, ...['الملف', 'مطابقة الأعمدة', 'المعاينة والحفظ'].map((l, i) => h(`li${st.step === i + 1 ? '.qd-on' : st.step > i + 1 ? '.qd-done' : ''}`, {}, l)));
    const view = st.done ? doneView() : st.step === 1 ? fileView() : st.step === 2 ? mapView() : previewView();
    mount(page, [
      h('div.qd-inv-head', {}, h('button.qd-link-btn.qd-inv-back', { type: 'button', on: { click: () => navigate('#/inventory/products') } }, '‹ الأصناف'), h('h1', {}, 'استيراد الأصناف')),
      steps, view, err]);
  }

  // ——— 1. الملف ———
  function fileView() {
    const input = h('input', { type: 'file', 'aria-label': 'ملف الأصناف', on: { change: async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      await load(() => readSheetFile(f), f.name);
    } } });
    input.setAttribute('accept', '.xlsx,.csv');
    const paste = h('textarea.qd-ki-paste', { rows: 5, placeholder: 'أو الصق الجدول هنا من Excel (السطر الأول عناوين)', 'aria-label': 'لصق الجدول' });
    return h('section.qd-card', {},
      h('h2', {}, 'اختر الملف'),
      h('label.qd-ki-drop', {}, h('b', {}, 'ملف xlsx أو csv'), h('small.qd-muted', {}, 'الورقة الأولى، والسطر الأول عناوين. حتى 5000 صف.'), input),
      paste,
      h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => { if (paste.value.trim()) load(async () => readCsv(paste.value), 'لصق'); } } }, 'استعمل الملصوق')),
      h('p.qd-muted', {}, 'الأعمدة المعروفة تُطابق تلقائياً: الاسم، الباركود، رمز الصنف، الوحدة، السعر، التكلفة، والسمات (اللون، المقاس...)، وعدد الوحدة في التعبئة. والأعمدة الأخرى تصير حقولاً مخصصة إن أردت.'));
  }

  async function load(read, name) {
    mount(err, h('p.qd-muted', {}, 'جارٍ قراءة الملف...'));
    try {
      await lookups();
      st.sheet = await read();
    } catch (e) {
      mount(err, errorBox(e instanceof SheetError ? e.message : `تعذّرت قراءة الملف: ${e.message}`));
      return;
    }
    mount(err, null);
    st.file = name;
    st.map = st.sheet.headers.map((hd) => ({ to: detect(hd), header: hd }));
    st.step = 2;
    st.preview = null;
    st.skip = new Set();
    paint();
  }

  // ——— 2. مطابقة الأعمدة ———
  function targetSelect(m, i) {
    const opt = (v, l) => h('option', { value: v, selected: m.to === v }, l);
    const sel = h('select', { 'aria-label': `هدف العمود ${m.header}`, on: { change: (e) => { st.map[i].to = e.target.value; paint(); } } },
      opt('', 'تجاهل'),
      grp('بيانات الصنف', ...STD.map(([k, l]) => opt(k, l))),
      grp('سمة (متغيرات)', opt(`attr:${m.header}`, `سمة جديدة: ${m.header}`),
        ...st.attrs.filter((a) => a.name !== m.header).map((a) => opt(`attr:${a.name}`, `سمة: ${a.name}`))),
      grp('وحدة تعبئة', ...st.units.flatMap((u) => [opt(`pack:${u}`, `عدد في ${u}`), opt(`packbc:${u}`, `باركود ${u}`), opt(`packprice:${u}`, `سعر ${u}`)])),
      grp('حقل مخصص', ...st.fields.map((f) => opt(`cf:${f.key}`, `حقل: ${f.name}`)), ...TYPES.map(([k, l]) => opt(`newcf:${k}`, `حقل جديد (${l}): ${m.header}`))));
    return sel;
  }

  function mapView() {
    const dupStd = STD.map(([k]) => k).filter((k) => st.map.filter((m) => m.to === k).length > 1);
    const hasName = st.map.some((m) => m.to === 'name');
    const sample = st.sheet.rows.slice(0, 3);
    return h('section.qd-card', {},
      h('h2', {}, 'مطابقة الأعمدة ', h('small.qd-muted', {}, `${st.file} · ${st.sheet.rows.length} صف`)),
      h('div.qd-table-wrap', {}, h('table.stack.qd-ki-map', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'عمود الملف'), h('th', {}, 'أمثلة'), h('th', {}, 'يذهب إلى'))),
        h('tbody', {}, ...st.map.map((m, i) => h('tr', {},
          h('td.line', { 'data-l': 'العمود' }, h('b', {}, m.header)),
          h('td.line.qd-muted', { 'data-l': 'أمثلة' }, sample.map((r) => r.cells[i]).filter(Boolean).join(' · ').slice(0, 80) || '—'),
          h('td.line', { 'data-l': 'يذهب إلى' }, targetSelect(m, i))))))),
      !hasName ? errorBox('اختر عمود «اسم الصنف».') : null,
      dupStd.length ? errorBox('كل حقل أساسي يُطابق مع عمود واحد فقط.') : null,
      h('div.qd-modal-actions', {},
        h('button.qd-btn-secondary', { type: 'button', on: { click: () => { st.step = 1; paint(); } } }, 'ملف آخر'),
        h('button.qd-btn-primary', { type: 'button', disabled: !hasName || dupStd.length > 0, on: { click: () => doPreview() } }, 'معاينة')));
  }

  // الحمولة من الصفوف والمطابقة (نفسها للمعاينة والحفظ، فالبصمة تطابق).
  function newFields() {
    return st.map.filter((m) => m.to.startsWith('newcf:')).map((m) => ({ key: `f_${hash6(norm(m.header))}`, name: m.header.slice(0, 60), type: m.to.slice(6),
      ...(m.to === 'newcf:list' ? { options: [...new Set(st.sheet.rows.map((r) => r.cells[st.map.indexOf(m)]).filter(Boolean))].slice(0, 100).map((x) => x.slice(0, 60)) } : {}) }));
  }
  // الخلايا تصل نصوصاً (xlsx وCSV)، والخادم يطلب أرقام JSON للسعر والتكلفة والمحتوى: النص الرقمي الصالح يصير رقماً
  // (بالأرقام العربية والفاصلة العشرية «٫» أيضاً)، وغيره يُرسل كما هو ليرفضه الخادم خطأَ صفٍّ برقمه.
  const AR = '٠١٢٣٤٥٦٧٨٩';
  const FA = '۰۱۲۳۴۵۶۷۸۹';
  function asNumber(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : String(v);
    const t = String(v).trim().replace(/[٠-٩]/g, (d) => AR.indexOf(d)).replace(/[۰-۹]/g, (d) => FA.indexOf(d)).replace('٫', '.');
    if (!/^-?\d+(\.\d+)?$/.test(t)) return v;
    const n = Number(t);
    return Number.isFinite(n) ? n : v;
  }
  const NUMERIC = new Set(['price', 'cost']);

  function payload() {
    const nf = newFields();
    const keyOf = (m) => (m.to.startsWith('newcf:') ? nf.find((f) => f.name === m.header.slice(0, 60))?.key : m.to.slice(3));
    const rows = st.sheet.rows.filter((r) => !st.skip.has(r.row)).map((r) => {
      const o = { row: r.row };
      const attrs = {};
      const fields = {};
      const packs = new Map();
      st.map.forEach((m, i) => {
        const v = r.cells[i];
        if (!m.to || v === '' || v == null) return;
        if (STD.some(([k]) => k === m.to)) o[m.to] = NUMERIC.has(m.to) ? asNumber(v) : v;
        else if (m.to.startsWith('attr:')) attrs[m.to.slice(5)] = v;
        else if (m.to.startsWith('cf:') || m.to.startsWith('newcf:')) fields[keyOf(m)] = v;
        else {
          const [kind, unit] = [m.to.slice(0, m.to.indexOf(':')), m.to.slice(m.to.indexOf(':') + 1)];
          const pk = packs.get(unit) || { unit };
          if (kind === 'pack') pk.contains = asNumber(v);
          else if (kind === 'packbc') pk.barcode = v;
          else pk.price = asNumber(v);
          packs.set(unit, pk);
        }
      });
      if (Object.keys(attrs).length) o.attrs = attrs;
      if (Object.keys(fields).length) o.fields = fields;
      const ps = [...packs.values()].filter((x) => x.contains !== undefined && String(x.contains).trim() !== '' && String(x.contains).trim() !== '0');
      if (ps.length) o.packs = ps.slice(0, 5);
      return o;
    });
    const mapping = {};
    for (const m of st.map) {
      if (!m.to || Object.keys(mapping).length >= 40) continue;
      mapping[norm(m.header)] = m.to.startsWith('newcf:') ? `cf:${keyOf(m)}` : m.to;
    }
    return { rows, ...(nf.length ? { new_fields: nf } : {}), mapping };
  }

  async function send(type, body) {
    st.busy = true;
    mount(err, h('p.qd-muted', {}, type === 'catalog.import' ? 'جارٍ الحفظ... قد يأخذ الملف الكبير دقيقة.' : 'جارٍ الفحص...'));
    const r = await command(`${base()}/commands/${type}`, body, { intent: `${type}:${st.file}` });
    st.busy = false;
    if (r.ok) { mount(err, null); return r.result?.result || r.result; }
    if (r.unknown) {
      return new Promise((resolve) => mount(err, unknownOutcomeNotice(r.retry, {
        onSuccess: (res) => { mount(err, null); resolve(res?.result || res); }, onError: (e) => { mount(err, errorBox(importError(e))); resolve(null); } })));
    }
    mount(err, errorBox(importError(r.error)));
    return null;
  }
  const importError = (e) => (e?.details?.reason === 'IMPORT_CHANGED' ? 'تغيّرت البيانات بعد المعاينة. عاين من جديد.'
    : e?.details?.reason === 'IMPORT_HAS_ERRORS' ? 'في الملف أخطاء. صحّحها أو استبعد صفوفها ثم عاين.' : errorText(e));

  async function doPreview() {
    const res = await send('catalog.import_preview', payload());
    if (!res) return;
    // بعد انقطاع وإعادة بالمعرّف نفسه يرد الخادم مرجع الأمر وحده بلا نتيجة الفحص، فنطلب معاينة جديدة
    if (!res.preview) { mount(err, errorBox('انقطع الاتصال أثناء الفحص. اضغط «معاينة» من جديد.')); return; }
    st.preview = res.preview;
    st.step = 3;
    paint();
  }

  // ——— 3. المعاينة والحفظ ———
  function previewView() {
    const pv = st.preview;
    const c = pv.counts || {};
    const errs = pv.errors || [];
    const exists = new Set(pv.exists || []);
    const badRows = new Set(errs.map((e) => e.row));
    const fact = (l, v) => h('div.fact', {}, h('span', {}, l), h('b', {}, String(v ?? 0)));
    const byRow = new Map(st.sheet.rows.map((r) => [r.row, r]));
    const nameCol = st.map.findIndex((m) => m.to === 'name');
    return h('div.qd-kc-stack', {},
      h('div.facts', {}, fact('أصناف جديدة', c.products), fact('متغيرات', c.variants), fact('وحدات تعبئة', c.packs),
        fact('حقول جديدة', c.new_fields), fact('سمات وقيم جديدة', `${c.new_attributes || 0} / ${c.new_values || 0}`), fact('موجود، سيُتجاهل', c.exists)),
      errs.length ? h('section.qd-card', {}, h('h2', {}, `أخطاء (${errs.length})`),
        h('p.qd-muted', {}, 'لا يُحفظ شيء ما دام في الملف خطأ: صحّح الملف وأعد اختياره، أو استبعد الصفوف الخاطئة.'),
        h('div.qd-table-wrap', {}, h('table.stack.qd-ki-errs', {}, h('thead', {}, h('tr', {}, h('th', {}, 'الصف'), h('th', {}, 'الصنف'), h('th', {}, 'المشكلة'))),
          h('tbody', {}, ...errs.slice(0, 200).map((e) => h('tr', {},
            h('td.line', { 'data-l': 'الصف' }, String(e.row)),
            h('td.line', { 'data-l': 'الصنف' }, nameCol >= 0 ? byRow.get(e.row)?.cells[nameCol] || '—' : '—'),
            h('td.line', { 'data-l': 'المشكلة' }, `${REASON[e.reason] || e.reason}${e.detail ? ` (${e.detail})` : ''}`)))))),
        errs.length > 200 ? h('p.qd-muted', {}, `وأخطاء أخرى (${errs.length - 200}).`) : null,
        h('div.qd-modal-actions', {}, h('button.qd-btn-secondary', { type: 'button', on: { click: () => { for (const r of badRows) st.skip.add(r); doPreview(); } } },
          `استبعد ${badRows.size} صفوف خاطئة وعاين`))) : null,
      exists.size ? h('section.qd-card', {}, h('h2', {}, `موجود، سيُتجاهل (${exists.size})`),
        h('p.qd-muted', {}, 'هذه الصفوف تطابق أصنافاً موجودة بالاسم أو الباركود أو رمز الصنف، فلا تُضاف ولا تُعدَّل أسعارها.'),
        h('div.qd-kc-flags', {}, ...[...exists].slice(0, 60).map((n) => h('span.qd-chip', {}, `${n}${nameCol >= 0 ? ` · ${byRow.get(n)?.cells[nameCol] || ''}` : ''}`)))) : null,
      st.skip.size ? h('p.qd-muted', {}, `استُبعد ${st.skip.size} صفاً من الملف.`) : null,
      h('div.qd-modal-actions', {},
        h('button.qd-btn-secondary', { type: 'button', on: { click: () => { st.step = 2; paint(); } } }, 'رجوع للمطابقة'),
        h('button.qd-btn-primary', { type: 'button', disabled: errs.length > 0 || !c.products || st.busy, on: { click: async () => {
          const res = await send('catalog.import', { ...payload(), fingerprint: pv.fingerprint });
          if (!res) return;
          forgetCatalogLookups(); forgetLookups();
          st.done = res.imported || { replayed: true }; // الإعادة بعد انقطاع ترد المرجع وحده
          toast('حُفظ الاستيراد.', { kind: 'success' });
          paint();
        } } }, c.products ? `احفظ ${c.products} صنفاً` : 'لا جديد للحفظ')));
  }

  function doneView() {
    const d = st.done;
    return h('section.qd-card', {}, h('h2', {}, 'تم الاستيراد'),
      h('p', {}, d.replayed ? 'حُفظ الملف. الأعداد في قائمة الأصناف.' : `أُضيف ${d.products || 0} صنفاً و${d.variants || 0} متغيراً و${d.packs || 0} وحدة تعبئة.`),
      h('p.qd-muted', {}, 'حُفظت مطابقة الأعمدة، فالملف القادم من المورد نفسه يُطابَق تلقائياً.'),
      h('div.qd-modal-actions', {},
        h('button.qd-btn-secondary', { type: 'button', on: { click: () => { Object.assign(st, { step: 1, done: null, preview: null, sheet: null }); paint(); } } }, 'ملف آخر'),
        h('button.qd-btn-primary', { type: 'button', on: { click: () => navigate('#/inventory/products') } }, 'إلى الأصناف')));
  }

  paint();
});
