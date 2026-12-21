// المخازن (R6-0 T7): قراءة فقط من /warehouses، تظهر في الإدارة وفي المخزون (الصفحة نفسها).
import { h, mount } from '../dom.js';
import { list } from '../api.js';
import { getState } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { statusLabel, warehouseKindLabel } from '../labels.js';

registerPage('warehouses', (container) => {
  const { companyId, branches } = getState();
  const path = `/api/v2/companies/${companyId}/warehouses`;
  const branchName = (id) => branches.find((b) => b.id === id)?.name ?? '';
  const tableBox = h('div');
  mount(container, h('div.qd-page', {},
    h('h1', {}, 'المخازن'),
    h('p.qd-muted', {}, 'عرض المخازن المسجّلة في الشركة.'),
    tableBox,
  ));
  renderTable(tableBox, {
    columns: [
      { key: 'code', label: 'الرمز' },
      { key: 'name', label: 'الاسم' },
      { key: 'kind', label: 'النوع', render: (w) => warehouseKindLabel(w.kind) },
      { key: 'home_branch_id', label: 'الفرع', render: (w) => branchName(w.home_branch_id) },
      { key: 'status', label: 'الحالة', render: (w) => statusLabel(w.status) },
    ],
    fetchPage: (after) => list(path, { after }),
    emptyTitle: 'لا مخازن ظاهرة لك',
  });
});
