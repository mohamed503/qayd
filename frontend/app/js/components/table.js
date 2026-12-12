// جدول بقراءة مرقّمة حقيقية (R6-0 T6): «تحميل المزيد» عبر next من list()، حالة فارغة، وهيكل تحميل أول مرة.
import { h, mount } from '../dom.js';
import { emptyState } from './empty.js';
import { revealRows } from '../motion.js';

/**
 * renderTable(container, { columns, fetchPage, emptyTitle, emptyMessage })
 * columns: [{key, label, render?(row) → عقدة أو نص}]
 * fetchPage(after): async(cursor|null) => {items, next} — عادة list(path, {after}).
 * يعيد {reload()} لإعادة التحميل من الصفر (بعد إنشاء/حذف صف مثلاً)، و{getRows()} للصفوف المحمّلة حتى الآن.
 */
export function renderTable(container, { columns, fetchPage, emptyTitle = 'لا توجد بيانات', emptyMessage }) {
  let rows = [];
  let next = null;
  let loading = true;
  let error = null;
  let revealed = 0; // عدد الصفوف التي كُشفت بالحركة؛ الصفحة الجديدة وحدها تتحرك، لا الجدول كله من جديد

  function paint() {
    if (loading && rows.length === 0 && !error) {
      mount(container, h('div.qd-table-skeleton', {}, ...Array.from({ length: 5 }, () => h('div.qd-skeleton-row'))));
      return;
    }
    if (error) {
      mount(container, emptyState({ icon: 'alert-triangle', title: 'تعذّر التحميل', message: error }));
      return;
    }
    if (rows.length === 0) {
      mount(container, emptyState({ title: emptyTitle, message: emptyMessage }));
      return;
    }
    const table = h('table.qd-table', {},
      h('thead', {}, h('tr', {}, ...columns.map((c) => h('th', {}, c.label)))),
      h('tbody', {}, ...rows.map((row) => h('tr', {}, ...columns.map((c) => h('td', {}, c.render ? c.render(row) : String(row[c.key] ?? '')))))),
    );
    const wrap = h('div.qd-table-wrap', {}, table);
    if (next) {
      wrap.appendChild(h('button.qd-btn-secondary.qd-load-more', {
        type: 'button', disabled: loading, on: { click: load },
      }, loading ? 'جارٍ التحميل...' : 'تحميل المزيد'));
    }
    mount(container, wrap);
    if (!loading && rows.length > revealed) {
      revealRows(Array.from(table.querySelectorAll('tbody tr')).slice(revealed));
      revealed = rows.length;
    }
  }

  async function load() {
    loading = true; paint();
    try {
      const page = await fetchPage(next);
      rows = rows.concat(page.items || []);
      next = page.next || null;
      error = null;
    } catch (err) {
      error = err.message || String(err);
    } finally {
      loading = false; paint();
    }
  }

  load();
  return {
    reload: () => { rows = []; next = null; error = null; revealed = 0; load(); },
    getRows: () => rows.slice(),
  };
}
