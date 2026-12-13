// المخزون ← الأرصدة (R6-2 الجزء أ): قسم مستقل؛ صف لكل صنف (أو شكل)، وعمود لكل مخزن يراه المستخدم، والإجمالي.
// الضغط على صف يفتح حركة هذا الصنف.
import { h, mount } from '../dom.js';
import { list } from '../api.js';
import { registerPage, navigate } from '../router.js';
import { renderTable } from '../components/table.js';
import { searchInput } from '../components/search.js';
import { base, loadWarehouses, qty } from './inventory-common.js';
import { handoff } from './movements.js';

registerPage('balances', async (container) => {
  let q = '';
  let warehouse = '';
  let warehouses = [];
  let table = null;
  const tableBox = h('div');
  const whBox = h('div.qd-inv-filters');

  mount(container, h('div.qd-page', {},
    h('div.qd-inv-head', {}, h('h1', {}, 'الأرصدة'), h('span.qd-muted', {}, 'بالوحدة الأساسية')),
    h('div.qd-toolbar', {}, searchInput({ placeholder: 'ابحث عن صنف بالاسم أو الرقم...', onQuery: (v) => { q = v.trim(); load(); } })),
    whBox, tableBox));

  tableBox.addEventListener('click', async (e) => {
    const tr = e.target.closest('tbody tr');
    if (!tr || !table) return;
    const row = table.getRows()[Array.from(tr.parentNode.children).indexOf(tr)];
    if (!row) return;
    try {
      const p = await list(`${base()}/items/${row.product_id}`);
      handoff.product = { ...p, variants: (p.variants || []).filter((v) => v.id === row.id) };
      navigate('#/inventory/movements');
    } catch { /* يبقى في الأرصدة */ }
  });

  function paintFilter() {
    mount(whBox, [['', 'كل المخازن'], ...warehouses.map((w) => [w.id, w.name])].map(([id, name]) => h(`button.qd-inv-fchip${warehouse === id ? '.qd-on' : ''}`, {
      type: 'button', 'aria-pressed': warehouse === id ? 'true' : 'false', on: { click: () => { warehouse = id; paintFilter(); load(); } },
    }, name)));
  }

  function load() {
    const shown = warehouse ? warehouses.filter((w) => w.id === warehouse) : warehouses.filter((w) => w.kind === 'sales' || w.kind === 'central').slice(0, 4);
    const p = new URLSearchParams();
    if (q) p.set('q', q);
    if (warehouse) p.set('warehouse', warehouse);
    const url = `${base()}/stock-balances${p.toString() ? `?${p}` : ''}`;
    const cell = (n) => (n === undefined ? h('span.qd-muted', {}, '—') : h(`span${Number(n) === 0 ? '.qd-inv-zero' : ''}`, {}, qty(n)));
    table = renderTable(tableBox, {
      columns: [
        { key: 'name', label: 'الصنف', render: (r) => h('div', {}, h('div.qd-inv-name', {}, r.label ? `${r.name} — ${r.label}` : r.name), h('div.qd-muted.qd-inv-sub', {}, h('span.qd-code', { dir: 'ltr' }, r.code || ''))) },
        ...shown.map((w) => ({ key: w.id, label: w.name, render: (r) => cell((r.warehouses || []).find((x) => x.warehouse === w.id)?.onHand) })),
        { key: 'total', label: warehouse ? 'الرصيد' : 'الإجمالي', render: (r) => h('span', {}, h(`b${Number(r.total) === 0 ? '.qd-inv-zero' : ''}`, {}, qty(r.total)), ' ', h('span.qd-muted', {}, r.base_unit)) },
      ],
      fetchPage: (after) => list(url, { after }),
      emptyTitle: q ? 'لا نتائج' : 'لا أرصدة بعد',
      emptyMessage: q ? undefined : 'تظهر الأرصدة بعد ترحيل فاتورة أول المدة أو أي استلام.',
    });
  }

  try { warehouses = (await loadWarehouses()).filter((w) => w.status === 'active'); } catch { warehouses = []; }
  paintFilter();
  load();
});
