// مصفوفة صلاحيات المشتريات للأدوار الجاهزة (R6-4C، C10). بيانات فقط: تعرضها صفحة «الإدارة ← الصلاحيات»،
// ويطابقها اختبار الخادم purchases-c.test.mjs بقوالب الأدوار في القاعدة (0088)، فلا تنحرف الواجهة عن الكتالوج.
export const PROCUREMENT_KEYS = [
  ['procurement.view', 'عرض المشتريات'],
  ['procurement.order', 'أوامر الشراء'],
  ['procurement.receive', 'أذونات الاستلام'],
  ['procurement.invoice', 'فواتير الشراء'],
  ['procurement.landed_cost', 'التكاليف الإضافية'],
  ['procurement.return_draft', 'مسودة المرتجع'],
  ['procurement.return', 'ترحيل المرتجع وعكسه'],
  ['procurement.manage_suppliers', 'إدارة الموردين'],
  ['fx.feed_settings', 'إعداد سعر الموازي'],
];
export const ROLES = [
  ['owner', 'مالك'], ['company_manager', 'مدير شركة'], ['branch_manager', 'مدير فرع'], ['accountant', 'محاسب'],
  ['purchasing_officer', 'مسؤول مشتريات'], ['warehouse_keeper', 'أمين مخزن'], ['cashier', 'كاشير'],
];
const ALL = PROCUREMENT_KEYS.map(([k]) => k);
export const MATRIX = {
  owner: ALL,
  company_manager: ALL,
  branch_manager: ALL.filter((k) => !['procurement.manage_suppliers', 'fx.feed_settings'].includes(k)),
  accountant: ['procurement.view', 'procurement.invoice', 'procurement.landed_cost', 'procurement.return_draft', 'procurement.return', 'fx.feed_settings'],
  purchasing_officer: ALL.filter((k) => k !== 'fx.feed_settings'),
  warehouse_keeper: ['procurement.receive', 'procurement.return_draft'],
  cashier: [],
};
