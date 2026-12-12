// المحاسبة ← دليل الحسابات (R6-0 T7): شجرة قراءة فقط. الشجرة تحتاج كل الحسابات لربط الآباء بالأبناء،
// فتُقرأ كل صفحات /accounts (100 لكل صفحة) قبل الرسم. الإضافة والتعديل في R6-1.
import { h, mount } from '../dom.js';
import { list } from '../api.js';
import { getState } from '../state.js';
import { registerPage } from '../router.js';
import { renderTree } from '../components/tree.js';
import { emptyState } from '../components/empty.js';
import { accountTypeLabel, statusLabel } from '../labels.js';

const MAX_PAGES = 50; // 5000 حساب: سقف أمان ضد حلقة لا تنتهي، أكبر بكثير من أي دليل حقيقي

async function loadAll(path) {
  const items = [];
  let after = null;
  for (let i = 0; i < MAX_PAGES; i += 1) {
    const page = await list(path, { after });
    items.push(...page.items);
    if (!page.next) return items;
    after = page.next;
  }
  return items;
}

/** يبني جذوراً بأبنائها من parent_id، مرتبة بالرمز. حساب أبوه غير موجود يُعامل كجذر بدل أن يضيع. */
export function buildTree(accounts) {
  const byId = new Map(accounts.map((a) => [a.id, { ...a, children: [] }]));
  const roots = [];
  for (const node of byId.values()) {
    const parent = node.parent_id ? byId.get(node.parent_id) : null;
    (parent ? parent.children : roots).push(node);
  }
  const sort = (list2) => { list2.sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true })); list2.forEach((n) => sort(n.children)); };
  sort(roots);
  return roots;
}

registerPage('accounts', (container) => {
  const path = `/api/v2/companies/${getState().companyId}/accounts`;
  const treeBox = h('div.qd-card', {}, h('div.qd-loading', {}, 'تحميل...'));
  mount(container, h('div.qd-page', {},
    h('h1', {}, 'دليل الحسابات'),
    h('p.qd-muted', {}, 'الأسهم للتنقل وفتح الفروع وإغلاقها. إضافة الحسابات وتعديلها في R6-1.'),
    treeBox,
  ));
  loadAll(path).then((accounts) => {
    if (!accounts.length) { mount(treeBox, emptyState({ icon: 'landmark', title: 'لا حسابات بعد' })); return; }
    renderTree(treeBox, buildTree(accounts), {
      getChildren: (a) => a.children,
      getKey: (a) => a.id,
      getLabel: (a) => {
        const notes = [accountTypeLabel(a.type)];
        if (!a.is_posting) notes.push('تجميعي');
        if (a.status !== 'active') notes.push(statusLabel(a.status));
        return `${a.code} ${a.name} · ${notes.join(' · ')}`;
      },
    });
  }).catch((err) => {
    mount(treeBox, emptyState({ icon: 'alert-triangle', title: 'تعذّر التحميل', message: err.message }));
  });
});
