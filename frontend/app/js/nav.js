// جدول التبويبات السبعة (R6-PLAN §2) وأقسامها. permissions: [] = عضوية فقط (بلا قيد).
// صلاحية واحدة من القائمة تكفي لإظهار التبويب أو القسم. المفاتيح حقيقية من app_private.catalog_keys().
export const TABS = [
  {
    key: 'home', label: 'الرئيسية', icon: 'home', permissions: [],
    sections: [{ key: 'home', label: 'الرئيسية', path: '#/home', page: 'home' }],
  },
  {
    key: 'pos', label: 'نقطة البيع', icon: 'store', permissions: ['pos.sell', 'pos.view'],
    sections: [
      { key: 'pos', label: 'الكاشير', path: '#/pos', page: 'pos', batch: 'R6-5' },
      { key: 'pos-shift', label: 'الوردية والدرج', path: '#/pos/shift', page: 'pos-shift', batch: 'R6-5', permissions: ['pos.approve', 'pos.shift.close_any'] },
    ],
  },
  {
    key: 'sales', label: 'المبيعات', icon: 'shopping-bag',
    permissions: ['orders.view', 'orders.create', 'customers.view', 'customers.manage', 'reservations.view', 'prices.view', 'prices.manage', 'sales.view', 'sales.create', 'sales.post', 'sales.return', 'returns.settings',
      'shipments.dispatch', 'shipments.deliver', 'logistics.view', 'courier.manage', 'courier.remittance.record', 'courier.remittance.settle', 'courier.remittance.resolve'],
    sections: [
      { key: 'sales-invoices', label: 'فواتير البيع', path: '#/sales/invoices', page: 'sales-invoices', batch: 'R6-6', permissions: ['sales.view', 'sales.create', 'sales.post'] },
      { key: 'sales-returns', label: 'مرتجع المبيعات', path: '#/sales/returns', page: 'sales-returns', batch: 'R6-7', permissions: ['sales.return', 'sales.view', 'sales.create', 'sales.post', 'returns.settings'] },
      { key: 'sales-customers', label: 'العملاء', path: '#/sales/customers', page: 'sales-customers', batch: 'R6-6', permissions: ['sales.view', 'sales.create', 'customers.view', 'customers.manage'] },
      { key: 'sales-orders', label: 'الطلبات والتوصيل', path: '#/sales/orders', page: 'orders', batch: 'R6-8',
        permissions: ['reservations.view', 'orders.view', 'shipments.dispatch', 'shipments.deliver'] },
      { key: 'sales-couriers', label: 'المناديب والعربون', path: '#/sales/couriers', page: 'couriers', batch: 'R6-8',
        permissions: ['logistics.view', 'courier.manage', 'shipments.dispatch', 'shipments.deliver'] },
      { key: 'sales-remittances', label: 'التوريد والتسوية', path: '#/sales/remittances', page: 'remittances', batch: 'R6-9',
        permissions: ['logistics.view', 'courier.manage', 'courier.remittance.record', 'courier.remittance.settle', 'courier.remittance.resolve', 'reports.finance'] },
      { key: 'sales-reports', label: 'تقارير المبيعات', path: '#/sales/reports', page: 'placeholder', batch: 'R6-10' },
      { key: 'sales-price-lists', label: 'قوائم الأسعار', path: '#/sales/price-lists', page: 'price-lists', batch: 'R6-5', permissions: ['prices.view', 'prices.manage'] },
    ],
  },
  {
    // R6-4C (C10، C13): ثمانية أقسام بالمفاتيح الوظيفية. «⚙ إعدادات الفواتير» رابط سريع إلى الإدارة (quick).
    key: 'purchases', label: 'المشتريات', icon: 'truck',
    permissions: ['procurement.view', 'procurement.order', 'procurement.receive', 'procurement.invoice', 'procurement.landed_cost', 'procurement.return', 'procurement.return_draft', 'procurement.manage_suppliers'],
    quick: { label: '⚙ إعدادات الفواتير', path: '#/admin/invoice-settings', permissions: ['settings.manage'] },
    sections: [
      { key: 'purchases-suppliers', label: 'الموردون', path: '#/purchases/suppliers', page: 'suppliers', batch: 'R6-4 الجزء أ', permissions: ['procurement.view', 'procurement.manage_suppliers', 'procurement.invoice'] },
      { key: 'purchases-orders', label: 'أوامر الشراء', path: '#/purchases/orders', page: 'purchase-orders', batch: 'R6-4 الجزء ب', permissions: ['procurement.view', 'procurement.order', 'procurement.receive'] },
      { key: 'purchases-receipts', label: 'أذونات الاستلام', path: '#/purchases/receipts', page: 'purchase-receipts', batch: 'R6-4 الجزء ب', permissions: ['procurement.view', 'procurement.receive', 'procurement.invoice'] },
      { key: 'purchases-invoices', label: 'فواتير الشراء', path: '#/purchases/invoices', page: 'purchase-invoices', batch: 'R6-4 الجزء أ', permissions: ['procurement.view', 'procurement.invoice', 'procurement.landed_cost', 'procurement.return', 'procurement.return_draft'] },
      { key: 'purchases-landed-costs', label: 'التكاليف الإضافية', path: '#/purchases/landed-costs', page: 'landed-costs', batch: 'R6-4 الجزء ب', permissions: ['procurement.view', 'procurement.landed_cost'] },
      { key: 'purchases-returns', label: 'مرتجع المشتريات', path: '#/purchases/returns', page: 'purchase-returns', batch: 'R6-4 الجزء ب', permissions: ['procurement.view', 'procurement.return', 'procurement.return_draft'] },
      { key: 'purchases-margins', label: 'الهوامش وتكلفة الاستبدال', path: '#/purchases/margins', page: 'purchase-margins', batch: 'R6-4 الجزء ج', permissions: ['procurement.view', 'procurement.invoice', 'reports.finance'] },
      { key: 'purchases-reports', label: 'تقارير المشتريات', path: '#/purchases/reports', page: 'purchase-reports', batch: 'R6-4 الجزء ج', permissions: ['procurement.view', 'reports.finance'] },
    ],
  },
  {
    key: 'inventory', label: 'المخزون', icon: 'boxes', permissions: ['inventory.view', 'catalog.view', 'returns.inspect'],
    sections: [
      { key: 'inventory-products', label: 'الأصناف', path: '#/inventory/products', page: 'products', batch: 'R6-2', permissions: ['catalog.view'] },
      { key: 'inventory-import', label: 'استيراد الأصناف', path: '#/inventory/import', page: 'catalog-import', batch: 'R6-4 الكتالوج', permissions: ['catalog.manage'] },
      { key: 'inventory-catalog-settings', label: 'القاموس والحقول', path: '#/inventory/catalog-settings', page: 'catalog-settings', batch: 'R6-4 الكتالوج', permissions: ['catalog.view'] },
      { key: 'inventory-balances', label: 'الأرصدة', path: '#/inventory/balances', page: 'balances', batch: 'R6-2', permissions: ['inventory.view'] },
      { key: 'inventory-movements', label: 'حركة الأصناف', path: '#/inventory/movements', page: 'movements', batch: 'R6-2', permissions: ['inventory.view'] },
      { key: 'inventory-transfers', label: 'المناقلة بين المخازن', path: '#/inventory/transfers', page: 'transfers', batch: 'R6-2 الجزء ب', permissions: ['inventory.view'] },
      { key: 'inventory-requests', label: 'الطلب من فرع', path: '#/inventory/requests', page: 'requests', batch: 'R6-2 الجزء ب', permissions: ['stock_requests.create', 'stock_requests.respond'] },
      { key: 'inventory-counts', label: 'الجرد', path: '#/inventory/counts', page: 'counts', batch: 'R6-2 الجزء ب', permissions: ['audit.count', 'audit.approve'] },
      { key: 'inventory-tracking', label: 'الدفعات والسيريال', path: '#/inventory/tracking', page: 'tracking', batch: 'R6-2 الجزء ب', permissions: ['inventory.view'] },
      { key: 'inventory-inspection', label: 'فحص المرتجعات', path: '#/inventory/inspection', page: 'returns-inspection', batch: 'R6-7', permissions: ['returns.inspect'] },
      { key: 'inventory-writedown', label: 'تخفيض القيمة', path: '#/inventory/writedown', page: 'writedown', batch: 'R6-2 الجزء ب', permissions: ['inventory.adjust'] },
      { key: 'inventory-opening', label: 'بضاعة أول المدة', path: '#/inventory/opening', page: 'opening', batch: 'R6-2', permissions: ['inventory.adjust'] },
      { key: 'inventory-categories', label: 'شجرة الفئات', path: '#/inventory/categories', page: 'categories', batch: 'R6-1 T7', permissions: ['catalog.view'] },
      { key: 'inventory-warehouses', label: 'المخازن', path: '#/inventory/warehouses', page: 'warehouses', batch: 'R6-0 T7' },
    ],
  },
  {
    key: 'accounting', label: 'المحاسبة', icon: 'landmark', permissions: ['accounting.rules.manage', 'reports.finance', 'bank.reconcile'],
    sections: [
      { key: 'accounting-accounts', label: 'دليل الحسابات', path: '#/accounting/accounts', page: 'accounts', batch: 'R6-0 T7' },
      { key: 'accounting-centers', label: 'مراكز التكلفة والأبعاد', path: '#/accounting/centers', page: 'centers', batch: 'R6-3 الجزء أ' },
      { key: 'accounting-journal', label: 'القيود', path: '#/accounting/journal', page: 'journal', batch: 'R6-3 الجزء أ' },
      { key: 'accounting-opening', label: 'الأرصدة الافتتاحية', path: '#/accounting/opening', page: 'opening-balances', batch: 'R6-3 الجزء أ' },
      { key: 'accounting-periods', label: 'الفترات والإقفال', path: '#/accounting/periods', page: 'periods', batch: 'R6-3 الجزء أ' },
      { key: 'accounting-payments', label: 'سندات القبض والصرف', path: '#/accounting/payments', page: 'vouchers', batch: 'R6-3 الجزء ب', permissions: ['payments.collect', 'payments.disburse', 'reports.finance'] },
      { key: 'accounting-transfers', label: 'تحويل الخزائن وصرف العملة', path: '#/accounting/transfers', page: 'treasury-moves', batch: 'R6-3 الجزء ب', permissions: ['treasury.transfer', 'treasury.count', 'reports.finance'] },
      { key: 'accounting-treasuries', label: 'الخزائن', path: '#/accounting/treasuries', page: 'treasuries', batch: 'R6-3 الجزء ب', permissions: ['reports.finance', 'treasury.count'] },
      { key: 'accounting-fx', label: 'العملات وأسعارها', path: '#/accounting/fx', page: 'fx', batch: 'R6-3 الجزء ب', permissions: ['fx.enter', 'fx.approve', 'reports.finance'] },
      { key: 'accounting-fx-feed', label: 'سعر الموازي (Dinarix)', path: '#/accounting/fx-feed', page: 'fx-feed', batch: 'R6-4 الجزء ج', permissions: ['fx.feed_settings', 'fx.approve', 'fx.enter', 'reports.finance'] },
      { key: 'accounting-expenses', label: 'المصروفات', path: '#/accounting/expenses', page: 'expenses', batch: 'R6-3 الجزء ب', permissions: ['expenses.create', 'reports.finance'] },
      { key: 'accounting-payroll', label: 'الرواتب والسلف', path: '#/accounting/payroll', page: 'payroll', batch: 'R6-3 الجزء ب', permissions: ['payroll.view', 'payroll.approve', 'reports.finance'] },
      { key: 'accounting-approvals', label: 'الموافقات', path: '#/accounting/approvals', page: 'approvals', batch: 'R6-3 الجزء ب', permissions: ['approvals.manage', 'writeoff.approve', 'payroll.approve', 'reports.finance'] },
      { key: 'accounting-reports', label: 'التقارير المالية', path: '#/accounting/reports', page: 'reports', batch: 'R6-3 الجزء ج', permissions: ['reports.finance'] },
      { key: 'accounting-bank', label: 'تسوية المصرف', path: '#/accounting/bank', page: 'bank', batch: 'R6-3 الجزء ج', permissions: ['bank.reconcile'] },
    ],
  },
  {
    // بلا branches.view هنا عمداً: هذه صلاحية «عرض» يملكها الكاشير لأسباب أخرى (قرار مسجَّل أدناه)،
    // فتبويب الإدارة بكامله يبقى مقصوراً على صلاحيات إدارة حقيقية. القسم «الفروع» وحده يتحقق من branches.view.
    key: 'admin', label: 'الإدارة', icon: 'wrench',
    permissions: ['company.manage', 'members.invite', 'members.suspend', 'roles.manage', 'devices.approve', 'pos.policies.manage', 'pos.settings.manage'],
    sections: [
      { key: 'admin-company', label: 'الشركة', path: '#/admin/company', page: 'placeholder', batch: 'R6-1' },
      { key: 'admin-branches', label: 'الفروع', path: '#/admin/branches', page: 'branches', batch: 'R6-1 T7', permissions: ['branches.view'] },
      { key: 'admin-warehouses', label: 'المخازن', path: '#/admin/warehouses', page: 'warehouses', batch: 'R6-0 T7', permissions: ['inventory.view'] },
      { key: 'admin-numbering', label: 'إعدادات الترقيم', path: '#/admin/numbering', page: 'numbering', batch: 'R6-1 T7' },
      { key: 'admin-invoice-settings', label: 'إعدادات الفواتير', path: '#/admin/invoice-settings', page: 'invoice-settings', batch: 'R6-4 الجزء ج', permissions: ['settings.manage'] },
      { key: 'admin-permissions', label: 'الصلاحيات', path: '#/admin/permissions', page: 'permissions', batch: 'R6-4 الجزء ج', permissions: ['roles.manage', 'company.manage'] },
      { key: 'admin-users', label: 'المستخدمون والأدوار', path: '#/admin/users', page: 'placeholder', batch: 'R6-1' },
      { key: 'admin-devices', label: 'الأجهزة ونقاط البيع', path: '#/admin/devices', page: 'pos-devices', batch: 'R6-5', permissions: ['devices.approve'] },
      { key: 'admin-pins', label: 'الرمز السري', path: '#/admin/pins', page: 'pos-pins', batch: 'R6-5', permissions: ['members.suspend'] },
      { key: 'admin-pos-policies', label: 'سياسات الإجراءات', path: '#/admin/pos-policies', page: 'pos-policies', batch: 'R6-5', permissions: ['pos.policies.manage'] },
      { key: 'admin-pos-settings', label: 'إعدادات نقطة البيع', path: '#/admin/pos-settings', page: 'pos-settings', batch: 'R6-5', permissions: ['pos.settings.manage'] },
      { key: 'admin-policies', label: 'السياسات', path: '#/admin/policies', page: 'placeholder', batch: 'R6-1' },
      { key: 'admin-ai-assistant', label: 'المساعد', path: '#/admin/ai', page: 'ai-assistant', permissions: ['ai.ask'] },
      { key: 'admin-ai-settings', label: 'إعدادات المساعد', path: '#/admin/ai-settings', page: 'ai-settings', permissions: ['ai.settings.manage'] },
      { key: 'admin-print-test', label: 'تجربة الطباعة', path: '#/admin/print-test', page: 'print-test' },
    ],
  },
];

export function flatSections() {
  return TABS.flatMap((tab) => tab.sections.map((s) => ({ ...s, tab })));
}

export function sectionForPath(path) {
  const basePath = String(path || '').split('?')[0];
  return flatSections().find((s) => s.path === basePath);
}

export function tabForPath(path) {
  return sectionForPath(path)?.tab || null;
}
