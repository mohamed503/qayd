// المخزون ← الأصناف (R6-0 T7): قائمة /products مرقّمة، وبحث.
// الخادم لا يبحث بالاسم بعد (list_products بلا معامل نص)، فالبحث هنا: باركود مطابق من الخادم (/barcodes?code=)
// + مطابقة الاسم ضمن الأصناف المحمّلة. البحث الكامل بالاسم في الخادم يأتي مع دفعة الأصناف R6-2 (قرار T7).
import { h, mount } from '../dom.js';
import { get, list } from '../api.js';
import { getState } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { searchInput } from '../components/search.js';
import { money, int } from '../format.js';
import { statusLabel, productKindLabel } from '../labels.js';

const COLUMNS = [
  { key: 'name', label: 'الاسم' },
  { key: 'kind', label: 'النوع', render: (p) => productKindLabel(p.kind) },
  { key: 'price', label: 'السعر', render: (p) => (p.price == null ? '' : money(p.price)) },
  { key: 'variants', label: 'الأشكال', render: (p) => int(p.variants) },
  { key: 'status', label: 'الحالة', render: (p) => statusLabel(p.status) },
];

registerPage('products', (container) => {
  const base = `/api/v2/companies/${getState().companyId}`;
  const allBox = h('div');
  const resultsBox = h('div');
  resultsBox.hidden = true;

  const all = renderTable(allBox, {
    columns: COLUMNS,
    fetchPage: (after) => list(`${base}/products`, { after }),
    emptyTitle: 'لا أصناف بعد',
    emptyMessage: 'إضافة الأصناف في دفعة R6-2.',
  });

  async function search(raw, signal) {
    const q = raw.trim();
    if (!q) { resultsBox.hidden = true; allBox.hidden = false; return; }
    allBox.hidden = true; resultsBox.hidden = false;
    const needle = q.toLowerCase();
    const byName = all.getRows().filter((p) => p.name.toLowerCase().includes(needle));
    let byBarcode = [];
    try {
      const { body } = await get(`${base}/barcodes?code=${encodeURIComponent(q)}`, { signal });
      if (body?.product_id) byBarcode = [{ id: body.product_id, name: `${body.product_name}${body.label ? ` — ${body.label}` : ''}`, kind: body.kind, price: body.price, variants: 1, status: body.status }];
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      if (err.code !== 'NOT_FOUND' && err.code !== 'VALIDATION') throw err; // «لا باركود بهذا الرمز» ليس خطأ للمستخدم
    }
    const seen = new Set(byBarcode.map((p) => p.id));
    const items = [...byBarcode, ...byName.filter((p) => !seen.has(p.id))];
    renderTable(resultsBox, {
      columns: COLUMNS,
      fetchPage: async () => ({ items, next: null }),
      emptyTitle: 'لا نتائج',
      emptyMessage: 'البحث بالباركود الكامل، أو بالاسم ضمن الأصناف المعروضة.',
    });
  }

  mount(container, h('div.qd-page', {},
    h('h1', {}, 'الأصناف'),
    h('div.qd-toolbar', {}, searchInput({ placeholder: 'ابحث بالاسم أو امسح الباركود...', onQuery: search })),
    allBox,
    resultsBox,
  ));
});
