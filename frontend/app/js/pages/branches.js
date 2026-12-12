// الإدارة ← الفروع (R6-0 T7): قراءة فقط من /branches، بنطاق صلاحية branches.view (الخادم يقصّ الصفوف).
import { h, mount } from '../dom.js';
import { list } from '../api.js';
import { getState } from '../state.js';
import { registerPage } from '../router.js';
import { renderTable } from '../components/table.js';
import { statusLabel } from '../labels.js';

registerPage('branches', (container) => {
  const path = `/api/v2/companies/${getState().companyId}/branches`;
  const tableBox = h('div');
  mount(container, h('div.qd-page', {},
    h('h1', {}, 'الفروع'),
    h('p.qd-muted', {}, 'إضافة الفروع وتعديلها في R6-1.'),
    tableBox,
  ));
  renderTable(tableBox, {
    columns: [
      { key: 'code', label: 'الرمز' },
      { key: 'name', label: 'الاسم', render: (b) => [b.name, b.is_default ? h('span.qd-badge', {}, 'الافتراضي') : null] },
      { key: 'status', label: 'الحالة', render: (b) => statusLabel(b.status) },
    ],
    fetchPage: (after) => list(path, { after }),
    emptyTitle: 'لا فروع ظاهرة لك',
  });
});
