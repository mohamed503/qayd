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
      { key: 'pos', label: 'الكاشير', path: '#/pos', page: 'pos' },
      { key: 'pos-shift', label: 'الوردية والدرج', path: '#/pos/shift', page: 'pos-shift', permissions: ['pos.approve', 'pos.shift.close_any'] },
    ],
  },
  {
    key: 'sales', label: 'المبيعات', icon: 'shopping-bag',
    permissions: ['orders.view', 'orders.create', 'customers.view', 'customers.manage', 'reservations.view', 'prices.view', 'prices.manage', 'sales.view', 'sales.create', 'sales.post', 'sales.return', 'returns.settings',
      'shipments.dispatch', 'shipments.deliver', 'logistics.view', 'courier.manage', 'courier.remittance.record', 'courier.remittance.settle', 'courier.remittance.resolve'],
    sections: [
      { key: 'sales-invoices', label: 'فواتير البيع', path: '#/sales/invoices', page: 'sales-invoices', permissions: ['sales.view', 'sales.create', 'sales.post'] },
      { key: 'sales-returns', label: 'مرتجع المبيعات', path: '#/sales/returns', page: 'sales-returns', permissions: ['sales.return', 'sales.view', 'sales.create', 'sales.post', 'returns.settings'] },
      { key: 'sales-customers', label: 'العملاء', path: '#/sales/customers', page: 'sales-customers', permissions: ['sales.view', 'sales.create', 'customers.view', 'customers.manage'] },
      { key: 'sales-orders', label: 'الطلبات والتوصيل', path: '#/sales/orders', page: 'orders',
        permissions: ['reservations.view', 'orders.view', 'shipments.dispatch', 'shipments.deliver'] },
      { key: 'sales-couriers', label: 'المناديب والعربون', path: '#/sales/couriers', page: 'couriers',
        permissions: ['logistics.view', 'courier.manage', 'shipments.dispatch', 'shipments.deliver'] },
      { key: 'sales-remittances', label: 'التوريد والتسوية', path: '#/sales/remittances', page: 'remittances',
        permissions: ['logistics.view', 'courier.manage', 'courier.remittance.record', 'courier.remittance.settle', 'courier.remittance.resolve', 'reports.finance'] },
      { key: 'sales-reports', label: 'تقارير المبيعات', path: '#/sales/reports', page: 'sales-reports', permissions: ['sales.view', 'reports.finance'] },
      { key: 'sales-price-lists', label: 'قوائم الأسعار', path: '#/sales/price-lists', page: 'price-lists', permissions: ['prices.view', 'prices.manage'] },
    ],
  },
  {
    // R6-4C (C10، C13): ثمانية أقسام بالمفاتيح الوظيفية. «⚙ إعدادات الفواتير» رابط سريع إلى الإدارة (quick).
    key: 'purchases', label: 'المشتريات', icon: 'truck',
    permissions: ['procurement.view', 'procurement.order', 'procurement.receive', 'procurement.invoice', 'procurement.landed_cost', 'procurement.return', 'procurement.return_draft', 'procurement.manage_suppliers'],
    quick: { label: '⚙ إعدادات الفواتير', path: '#/admin/invoice-settings', permissions: ['settings.manage'] },
    sections: [
      { key: 'purchases-suppliers', label: 'الموردون', path: '#/purchases/suppliers', page: 'suppliers', permissions: ['procurement.view', 'procurement.manage_suppliers', 'procurement.invoice'] },
      { key: 'purchases-orders', label: 'أوامر الشراء', path: '#/purchases/orders', page: 'purchase-orders', permissions: ['procurement.view', 'procurement.order', 'procurement.receive'] },
      { key: 'purchases-receipts', label: 'أذونات الاستلام', path: '#/purchases/receipts', page: 'purchase-receipts', permissions: ['procurement.view', 'procurement.receive', 'procurement.invoice'] },
      { key: 'purchases-invoices', label: 'فواتير الشراء', path: '#/purchases/invoices', page: 'purchase-invoices', permissions: ['procurement.view', 'procurement.invoice', 'procurement.landed_cost', 'procurement.return', 'procurement.return_draft'] },
      { key: 'purchases-landed-costs', label: 'التكاليف الإضافية', path: '#/purchases/landed-costs', page: 'landed-costs', permissions: ['procurement.view', 'procurement.landed_cost'] },
      { key: 'purchases-returns', label: 'مرتجع المشتريات', path: '#/purchases/returns', page: 'purchase-returns', permissions: ['procurement.view', 'procurement.return', 'procurement.return_draft'] },
      { key: 'purchases-margins', label: 'الهوامش وتكلفة الاستبدال', path: '#/purchases/margins', page: 'purchase-margins', permissions: ['procurement.view', 'procurement.invoice', 'reports.finance'] },
      { key: 'purchases-reports', label: 'تقارير المشتريات', path: '#/purchases/reports', page: 'purchase-reports', permissions: ['procurement.view', 'reports.finance'] },
    ],
  },
  {
    key: 'inventory', label: 'المخزون', icon: 'boxes', permissions: ['inventory.view', 'catalog.view', 'returns.inspect'],
    sections: [
      { key: 'inventory-products', label: 'الأصناف', path: '#/inventory/products', page: 'products', permissions: ['catalog.view'] },
      { key: 'inventory-import', label: 'استيراد الأصناف', path: '#/inventory/import', page: 'catalog-import', permissions: ['catalog.manage'] },
      { key: 'inventory-catalog-settings', label: 'القاموس والحقول', path: '#/inventory/catalog-settings', page: 'catalog-settings', permissions: ['catalog.view'] },
      { key: 'inventory-balances', label: 'الأرصدة', path: '#/inventory/balances', page: 'balances', permissions: ['inventory.view'] },
      { key: 'inventory-movements', label: 'حركة الأصناف', path: '#/inventory/movements', page: 'movements', permissions: ['inventory.view'] },
      { key: 'inventory-transfers', label: 'المناقلة بين المخازن', path: '#/inventory/transfers', page: 'transfers', permissions: ['inventory.view'] },
      { key: 'inventory-requests', label: 'الطلب من فرع', path: '#/inventory/requests', page: 'requests', permissions: ['stock_requests.create', 'stock_requests.respond'] },
      { key: 'inventory-counts', label: 'الجرد', path: '#/inventory/counts', page: 'counts', permissions: ['audit.count', 'audit.approve'] },
      { key: 'inventory-tracking', label: 'الدفعات والسيريال', path: '#/inventory/tracking', page: 'tracking', permissions: ['inventory.view'] },
      { key: 'inventory-inspection', label: 'فحص المرتجعات', path: '#/inventory/inspection', page: 'returns-inspection', permissions: ['returns.inspect'] },
      { key: 'inventory-writedown', label: 'تخفيض القيمة', path: '#/inventory/writedown', page: 'writedown', permissions: ['inventory.adjust'] },
      { key: 'inventory-opening', label: 'بضاعة أول المدة', path: '#/inventory/opening', page: 'opening', permissions: ['inventory.adjust'] },
      { key: 'inventory-categories', label: 'شجرة الفئات', path: '#/inventory/categories', page: 'categories', permissions: ['catalog.view'] },
      { key: 'inventory-warehouses', label: 'المخازن', path: '#/inventory/warehouses', page: 'warehouses', permissions: ['inventory.view'] },
    ],
  },
  {
    key: 'accounting', label: 'المحاسبة', icon: 'landmark', permissions: ['accounting.rules.manage', 'reports.finance', 'bank.reconcile'],
    sections: [
      { key: 'accounting-accounts', label: 'دليل الحسابات', path: '#/accounting/accounts', page: 'accounts' },
      { key: 'accounting-centers', label: 'مراكز التكلفة والأبعاد', path: '#/accounting/centers', page: 'centers' },
      { key: 'accounting-journal', label: 'القيود', path: '#/accounting/journal', page: 'journal' },
      { key: 'accounting-opening', label: 'الأرصدة الافتتاحية', path: '#/accounting/opening', page: 'opening-balances' },
      { key: 'accounting-periods', label: 'الفترات والإقفال', path: '#/accounting/periods', page: 'periods' },
      { key: 'accounting-payments', label: 'سندات القبض والصرف', path: '#/accounting/payments', page: 'vouchers', permissions: ['payments.collect', 'payments.disburse', 'reports.finance'] },
      { key: 'accounting-transfers', label: 'تحويل الخزائن وصرف العملة', path: '#/accounting/transfers', page: 'treasury-moves', permissions: ['treasury.transfer', 'treasury.count', 'reports.finance'] },
      { key: 'accounting-treasuries', label: 'الخزائن', path: '#/accounting/treasuries', page: 'treasuries', permissions: ['reports.finance', 'treasury.count'] },
      { key: 'accounting-fx', label: 'العملات وأسعارها', path: '#/accounting/fx', page: 'fx', permissions: ['fx.enter', 'fx.approve', 'reports.finance'] },
      { key: 'accounting-fx-feed', label: 'سعر الموازي (Dinarix)', path: '#/accounting/fx-feed', page: 'fx-feed', permissions: ['fx.feed_settings', 'fx.approve', 'fx.enter', 'reports.finance'] },
      { key: 'accounting-expenses', label: 'المصروفات', path: '#/accounting/expenses', page: 'expenses', permissions: ['expenses.create', 'reports.finance'] },
      { key: 'accounting-payroll', label: 'الرواتب والسلف', path: '#/accounting/payroll', page: 'payroll', permissions: ['payroll.view', 'payroll.approve', 'reports.finance'] },
      { key: 'accounting-approvals', label: 'الموافقات', path: '#/accounting/approvals', page: 'approvals', permissions: ['approvals.manage', 'writeoff.approve', 'payroll.approve', 'reports.finance'] },
      { key: 'accounting-reports', label: 'التقارير المالية', path: '#/accounting/reports', page: 'reports', permissions: ['reports.finance'] },
      { key: 'accounting-bank', label: 'تسوية المصرف', path: '#/accounting/bank', page: 'bank', permissions: ['bank.reconcile'] },
    ],
  },
  {
    // بلا branches.view هنا عمداً: هذه صلاحية «عرض» يملكها الكاشير لأسباب أخرى (قرار مسجَّل أدناه)،
    // فتبويب الإدارة بكامله يبقى مقصوراً على صلاحيات إدارة حقيقية. القسم «الفروع» وحده يتحقق من branches.view.
    key: 'admin', label: 'الإدارة', icon: 'wrench',
    permissions: ['company.manage', 'members.invite', 'members.suspend', 'roles.manage', 'devices.approve', 'pos.policies.manage', 'pos.settings.manage'],
    sections: [
      { key: 'admin-company', label: 'الشركة', path: '#/admin/company', page: 'admin-company' },
      { key: 'admin-branches', label: 'الفروع', path: '#/admin/branches', page: 'branches', permissions: ['branches.view'] },
      { key: 'admin-warehouses', label: 'المخازن', path: '#/admin/warehouses', page: 'warehouses', permissions: ['inventory.view'] },
      { key: 'admin-numbering', label: 'إعدادات الترقيم', path: '#/admin/numbering', page: 'numbering' },
      { key: 'admin-invoice-settings', label: 'إعدادات الفواتير', path: '#/admin/invoice-settings', page: 'invoice-settings', permissions: ['settings.manage'] },
      { key: 'admin-permissions', label: 'الصلاحيات', path: '#/admin/permissions', page: 'permissions', permissions: ['roles.manage', 'company.manage'] },
      { key: 'admin-users', label: 'المستخدمون والأدوار', path: '#/admin/users', page: 'admin-users' },
      { key: 'admin-devices', label: 'الأجهزة ونقاط البيع', path: '#/admin/devices', page: 'pos-devices', permissions: ['devices.approve'] },
      { key: 'admin-pins', label: 'الرمز السري', path: '#/admin/pins', page: 'pos-pins', permissions: ['members.suspend'] },
      { key: 'admin-pos-policies', label: 'سياسات الإجراءات', path: '#/admin/pos-policies', page: 'pos-policies', permissions: ['pos.policies.manage'] },
      { key: 'admin-pos-settings', label: 'إعدادات نقطة البيع', path: '#/admin/pos-settings', page: 'pos-settings', permissions: ['pos.settings.manage'] },
      { key: 'admin-policies', label: 'السياسات', path: '#/admin/policies', page: 'admin-policies' },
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
