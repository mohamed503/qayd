// صلاحية ونطاق كل مسار شركة (R3-03 §8). مسار شركة بلا صف هنا لا يُسجَّل، ومفتاح غير مزروع يوقف الإقلاع.
// الفحص نفسه في دالة القاعدة؛ وP26 يثبت أن المعلن يُفحص فعلاً.
export const MEMBERSHIP = 'membership';

// permissions: أي واحد يكفي. scope: ما يُدخله الاستعلام.
export const COMPANY_READS = {
  '/api/v2/companies/{id}': { permissions: [MEMBERSHIP], scope: 'company', fn: 'app.read_company', page: 1 },
  '/api/v2/companies/{id}/my-permissions': { permissions: [MEMBERSHIP], scope: 'company', fn: 'app.read_my_permissions', page: 1 },
  // إعدادات الترقيم (R6-1 T7): عروض المستويات وأنواع المستندات، عرض فقط لكل عضو.
  '/api/v2/companies/{id}/numbering': { permissions: [MEMBERSHIP], scope: 'company', fn: 'app.list_numbering', page: 100 },
  '/api/v2/companies/{id}/branches': { permissions: ['branches.view'], scope: 'branch', fn: 'app.list_branches', page: 100 },
  '/api/v2/companies/{id}/warehouses': { permissions: ['inventory.view'], scope: 'warehouse', fn: 'app.list_warehouses', page: 100 },
  // الكتالوج بيانات شركة: أي نطاق من catalog.view يفتحه (كالأنشطة K10). param/query: معامل واحد للدالة.
  '/api/v2/companies/{id}/products': { permissions: ['catalog.view'], scope: 'any', fn: 'app.list_products', page: 100 },
  '/api/v2/companies/{id}/products/{product}': { permissions: ['catalog.view'], scope: 'any', fn: 'app.read_product', page: 1, param: 'product' },
  '/api/v2/companies/{id}/barcodes': { permissions: ['catalog.view'], scope: 'any', fn: 'app.find_barcode', page: 1, query: 'code' },
  '/api/v2/companies/{id}/attributes': { permissions: ['catalog.view'], scope: 'any', fn: 'app.list_attributes', page: 100 },
  '/api/v2/companies/{id}/categories': { permissions: ['catalog.view'], scope: 'any', fn: 'app.list_categories', page: 100 },
  // دفتر المخزون: الكمية بالمخزن ونشاط المنتج، والقيمة لصاحب inventory.adjust (داخل الدالة).
  // تبويب المخزون (R6-2 أ): الأصناف وبطاقتها، والأرصدة، والحركات، وفواتير أول المدة.
  '/api/v2/companies/{id}/items': { permissions: ['catalog.view'], scope: 'any', fn: 'app.list_items', page: 100, query: 'q', filters: [{ name: 'tracking', type: 'text' },
    { name: 'category', type: 'text', match: /^[0-9]{1,20}$/ },
    { name: 'brand', type: 'text', match: /^(none|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i }, { name: 'warehouse', type: 'uuid' }, { name: 'stock', type: 'text', match: /^(in|out|le)$/ }, { name: 'le', type: 'integer' }] }, // R6-2B
  '/api/v2/companies/{id}/brands': { permissions: ['catalog.view'], scope: 'any', fn: 'app.list_brands', page: 100 },
  '/api/v2/companies/{id}/items/{product}': { permissions: ['catalog.view'], scope: 'any', fn: 'app.read_item', page: 1, param: 'product' },
  '/api/v2/companies/{id}/import-mapping': { permissions: ['catalog.manage'], scope: 'any', fn: 'app.read_import_mapping', page: 1 }, // K15
  '/api/v2/companies/{id}/unit-names': { permissions: ['catalog.view'], scope: 'any', fn: 'app.list_unit_names', page: 500 }, // K8
  '/api/v2/companies/{id}/item-fields': { permissions: ['catalog.view', 'procurement.view', 'procurement.invoice'], scope: 'any', fn: 'app.list_item_fields', page: 100 }, // K10–K11
  '/api/v2/companies/{id}/stock-balances': { permissions: ['inventory.view'], scope: 'warehouse', fn: 'app.list_balances', page: 100, query: 'q', filters: [{ name: 'warehouse', type: 'uuid' }] },
  '/api/v2/companies/{id}/stock-movements': { permissions: ['inventory.view'], scope: 'warehouse', fn: 'app.list_movements', page: 100,
    filters: [{ name: 'variant', type: 'uuid' }, { name: 'warehouse', type: 'uuid' }, { name: 'type', type: 'text' }, { name: 'from', type: 'date' }, { name: 'to', type: 'date' }] },
  '/api/v2/companies/{id}/opening-stock': { permissions: ['inventory.adjust'], scope: 'warehouse', fn: 'app.list_opening', page: 100, filters: [{ name: 'status', type: 'text' }] },
  '/api/v2/companies/{id}/opening-stock/{draft}': { permissions: ['inventory.adjust'], scope: 'warehouse', fn: 'app.read_opening', page: 1, param: 'draft' },
  '/api/v2/companies/{id}/warehouses/{warehouse}/stock': { permissions: ['inventory.view'], scope: 'warehouse', fn: 'app.list_stock', page: 100, param: 'warehouse' },
  '/api/v2/companies/{id}/stock-documents/{document}': { permissions: ['inventory.view'], scope: 'warehouse', fn: 'app.read_stock_document', page: 1, param: 'document' },
  // الزبائن والحجوزات بنطاق الفرع (داخل الدالة).
  '/api/v2/companies/{id}/customers': { permissions: ['customers.view'], scope: 'branch', fn: 'app.list_customers', page: 100 },
  '/api/v2/companies/{id}/customer-lookup': { permissions: ['customers.view'], scope: 'branch', fn: 'app.find_customer', page: 1, query: 'phone' },
  '/api/v2/companies/{id}/reservations': { permissions: ['reservations.view'], scope: 'branch', fn: 'app.list_reservations', page: 100 },
  '/api/v2/companies/{id}/reservations/{reservation}': { permissions: ['reservations.view'], scope: 'branch', fn: 'app.read_reservation', page: 1, param: 'reservation' },
  // التحويلات والجرد (R4-04): فلاتر اختيارية في القائمة، وجرد أعمى في سطور الجلسة.
  '/api/v2/companies/{id}/transfers': { permissions: ['inventory.view'], scope: 'warehouse', fn: 'app.list_transfers', page: 100, filters: [{ name: 'warehouse', type: 'uuid' }, { name: 'status', type: 'text' }] },
  '/api/v2/companies/{id}/transfers/{transfer}': { permissions: ['inventory.view'], scope: 'warehouse', fn: 'app.read_transfer', page: 1, param: 'transfer' },
  // فاتورة المناقلة (R6-2 ب): المسودات والتحويلات معاً، والفاتورة بأسماء الأصناف وقطعها.
  '/api/v2/companies/{id}/transfer-docs': { permissions: ['inventory.view'], scope: 'warehouse', fn: 'app.list_transfer_docs', page: 100, filters: [{ name: 'status', type: 'text' }] },
  '/api/v2/companies/{id}/transfer-docs/{transfer}': { permissions: ['inventory.view'], scope: 'warehouse', fn: 'app.read_transfer_doc', page: 1, param: 'transfer' },
  '/api/v2/companies/{id}/request-drafts': { permissions: ['stock_requests.create'], scope: 'branch', fn: 'app.list_request_drafts', page: 100 },
  '/api/v2/companies/{id}/request-drafts/{draft}': { permissions: ['stock_requests.create'], scope: 'branch', fn: 'app.read_request_draft', page: 1, param: 'draft' },
  '/api/v2/companies/{id}/counts': { permissions: ['audit.count', 'audit.approve'], scope: 'warehouse', fn: 'app.list_counts', page: 100, filters: [{ name: 'warehouse', type: 'uuid' }] },
  '/api/v2/companies/{id}/counts/{count}': { permissions: ['audit.count', 'audit.approve'], scope: 'warehouse', fn: 'app.read_count', page: 500, param: 'count' }, // 0068: الجلسة الفارغة قائمة فارغة، وغير الموجودة 404 من الدالة
  // الدفعات والصلاحية (R4-05A)
  '/api/v2/companies/{id}/lots': { permissions: ['inventory.view'], scope: 'warehouse', fn: 'app.list_lots', page: 100, filters: [{ name: 'variant', type: 'uuid' }] },
  '/api/v2/companies/{id}/lots/{lot}/trace': { permissions: ['inventory.view'], scope: 'warehouse', fn: 'app.read_lot_trace', page: 1, param: 'lot' },
  '/api/v2/companies/{id}/lots-expiring': { permissions: ['inventory.view'], scope: 'warehouse', fn: 'app.list_lots_expiring', page: 100, filters: [{ name: 'days', type: 'integer' }] },
  // السيريال وIMEI (R4-05B)
  '/api/v2/companies/{id}/serial-lookup': { permissions: ['inventory.view', 'pos.sell'], scope: 'warehouse', fn: 'app.find_serial', page: 1, query: 'value' },
  '/api/v2/companies/{id}/serials/{unit}/history': { permissions: ['inventory.view'], scope: 'warehouse', fn: 'app.read_serial_history', page: 1, param: 'unit' },
  '/api/v2/companies/{id}/serials': { permissions: ['inventory.view'], scope: 'warehouse', fn: 'app.list_serials', page: 100, filters: [{ name: 'warehouse', type: 'uuid' }, { name: 'variant', type: 'uuid' }] },
  // التوفر وطلبات الفروع الأخرى (R4-06)
  '/api/v2/companies/{id}/availability': { permissions: ['stock.availability_others'], scope: 'register', fn: 'app.list_availability', page: 100, filters: [{ name: 'variant', type: 'uuid' }, { name: 'register', type: 'uuid' }] },
  '/api/v2/companies/{id}/stock-requests': { permissions: ['stock_requests.create', 'stock_requests.respond'], scope: 'register', fn: 'app.list_stock_requests', page: 100, filters: [{ name: 'box', type: 'text' }] },
  '/api/v2/companies/{id}/stock-requests/{request}': { permissions: ['stock_requests.create', 'stock_requests.respond'], scope: 'register', fn: 'app.read_stock_request', page: 1, param: 'request' },
  // الدليل والأبعاد والقواعد (R5-01): بيانات شركة يفتحها صاحب القواعد أو التقارير المالية بأي نطاق (والمالك يملك coa.manage معهما).
  '/api/v2/companies/{id}/accounts': { permissions: ['accounting.rules.manage', 'reports.finance'], scope: 'any', fn: 'app.list_accounts', page: 100 },
  '/api/v2/companies/{id}/cost-centers': { permissions: ['accounting.rules.manage', 'reports.finance'], scope: 'any', fn: 'app.list_cost_centers', page: 100 },
  '/api/v2/companies/{id}/dimensions': { permissions: ['accounting.rules.manage', 'reports.finance'], scope: 'any', fn: 'app.list_dimensions', page: 100 },
  '/api/v2/companies/{id}/accounting/rule-sets': { permissions: ['accounting.rules.manage', 'reports.finance'], scope: 'any', fn: 'app.list_rule_sets', page: 100, filters: [{ name: 'event', type: 'text' }] },
  // الأستاذ والقيود والفترات (R5-02)
  '/api/v2/companies/{id}/ledger/{account}': { permissions: ['accounting.rules.manage', 'reports.finance'], scope: 'branch', fn: 'app.list_account_ledger', page: 100, param: 'account', filters: [{ name: 'from', type: 'date' }, { name: 'to', type: 'date' }] },
  '/api/v2/companies/{id}/journal': { permissions: ['accounting.rules.manage', 'reports.finance'], scope: 'branch', fn: 'app.list_journal', page: 100, filters: [{ name: 'from', type: 'date' }, { name: 'to', type: 'date' }] },
  '/api/v2/companies/{id}/journal/{entry}': { permissions: ['accounting.rules.manage', 'reports.finance'], scope: 'branch', fn: 'app.read_journal_entry', page: 1, param: 'entry' },
  '/api/v2/companies/{id}/journal-sources': { permissions: ['accounting.rules.manage', 'reports.finance'], scope: 'branch', fn: 'app.list_entries_by_source', page: 100, filters: [{ name: 'type', type: 'text' }, { name: 'source', type: 'uuid' }] },
  '/api/v2/companies/{id}/accounting/why': { permissions: ['accounting.rules.manage', 'reports.finance'], scope: 'any', fn: 'app.explain_account', page: 1, filters: [{ name: 'role', type: 'text' }, { name: 'date', type: 'date' }, { name: 'branch', type: 'uuid' }, { name: 'activity', type: 'uuid' }, { name: 'category', type: 'uuid' }, { name: 'warehouse_kind', type: 'text' }] },
  '/api/v2/companies/{id}/fiscal-years': { permissions: ['accounting.rules.manage', 'reports.finance'], scope: 'any', fn: 'app.list_fiscal_years', page: 100 },
  // R6-3 الجزء أ: الأبعاد الإلزامية لكل حساب، وأقفال الفروع
  '/api/v2/companies/{id}/dimension-rules': { permissions: ['accounting.rules.manage', 'reports.finance'], scope: 'any', fn: 'app.list_dimension_rules', page: 100 },
  '/api/v2/companies/{id}/journal-drafts': { permissions: ['journal.post'], scope: 'branch', fn: 'app.list_journal_drafts', page: 100, filters: [{ name: 'status', type: 'text' }] },
  '/api/v2/companies/{id}/journal-drafts/{draft}': { permissions: ['journal.post'], scope: 'branch', fn: 'app.read_journal_draft', page: 1, param: 'draft' },
  '/api/v2/companies/{id}/journal-book': { permissions: ['accounting.rules.manage', 'reports.finance'], scope: 'branch', fn: 'app.list_journal_book', page: 100, filters: [{ name: 'kind', type: 'text' }, { name: 'from', type: 'date' }, { name: 'to', type: 'date' }] },
  '/api/v2/companies/{id}/opening-drafts': { permissions: ['accounting.rules.manage', 'reports.finance'], scope: 'any', fn: 'app.list_opening_drafts', page: 100, filters: [{ name: 'status', type: 'text' }] },
  '/api/v2/companies/{id}/opening-drafts/{draft}': { permissions: ['accounting.rules.manage', 'reports.finance'], scope: 'any', fn: 'app.read_opening_draft', page: 1, param: 'draft' },
  // R6-4 الجزء أ: فواتير الشراء (كل فاتورة لمن يستلم في مخزنها)، وملخص المورد، وفحص رقمه، وآخر سعر، وتفضيلات الشاشة وإعداداتها
  '/api/v2/companies/{id}/purchase-invoices': { permissions: ['procurement.view', 'procurement.invoice', 'procurement.landed_cost', 'procurement.return', 'procurement.return_draft'], scope: 'any', fn: 'app.list_purchase_invoices', page: 100, query: 'q',
    filters: [{ name: 'status', type: 'text' }, { name: 'from', type: 'date' }, { name: 'to', type: 'date' }] },
  '/api/v2/companies/{id}/purchase-invoices/{invoice}': { permissions: ['procurement.view', 'procurement.invoice', 'procurement.landed_cost', 'procurement.return', 'procurement.return_draft'], scope: 'any', fn: 'app.read_purchase_invoice', page: 1, param: 'invoice' },
  '/api/v2/companies/{id}/suppliers/{supplier}/summary': { permissions: ['inventory.receive', 'procurement.view', 'payments.disburse'], scope: 'any', fn: 'app.read_supplier_summary', page: 1, param: 'supplier' },
  '/api/v2/companies/{id}/suppliers/{supplier}/invoice-no-check': { permissions: ['procurement.invoice'], scope: 'any', fn: 'app.check_supplier_invoice_no', page: 1, param: 'supplier',
    filters: [{ name: 'no', type: 'text' }, { name: 'date', type: 'date' }, { name: 'invoice', type: 'uuid' }] },
  '/api/v2/companies/{id}/suppliers/{supplier}/last-price': { permissions: ['procurement.invoice', 'procurement.order'], scope: 'any', fn: 'app.read_last_purchase_price', page: 1, param: 'supplier',
    filters: [{ name: 'variant', type: 'uuid' }] },
  '/api/v2/companies/{id}/ui-prefs': { permissions: [MEMBERSHIP], scope: 'company', fn: 'app.read_ui_prefs', page: 1, filters: [{ name: 'screen', type: 'text', match: /^[a-z][a-z0-9_.]{2,39}$/ }] },
  '/api/v2/companies/{id}/invoice-settings': { permissions: [MEMBERSHIP], scope: 'company', fn: 'app.read_invoice_settings', page: 1, filters: [{ name: 'kind', type: 'text', match: /^[a-z_]{3,40}$/ }] },
  // R6-4 الجزء ب: أوامر الشراء، أذونات الاستلام، السطور غير المفوترة، التكاليف الإضافية، ومرتجع المشتريات
  '/api/v2/companies/{id}/purchase-orders': { permissions: ['procurement.view', 'procurement.order', 'procurement.receive'], scope: 'any', fn: 'app.list_purchase_orders', page: 100, query: 'q',
    filters: [{ name: 'status', type: 'text' }] },
  '/api/v2/companies/{id}/purchase-orders/{order}': { permissions: ['procurement.view', 'procurement.order', 'procurement.receive'], scope: 'any', fn: 'app.read_purchase_order', page: 1, param: 'order' },
  '/api/v2/companies/{id}/purchase-receipts': { permissions: ['procurement.view', 'procurement.receive', 'procurement.invoice'], scope: 'any', fn: 'app.list_purchase_receipts', page: 100, query: 'q',
    filters: [{ name: 'status', type: 'text' }] },
  '/api/v2/companies/{id}/purchase-receipts/{receipt}': { permissions: ['procurement.view', 'procurement.receive', 'procurement.invoice'], scope: 'any', fn: 'app.read_purchase_receipt', page: 1, param: 'receipt' },
  '/api/v2/companies/{id}/open-receipt-lines': { permissions: ['procurement.view', 'procurement.receive', 'procurement.invoice'], scope: 'any', fn: 'app.list_open_receipt_lines', page: 100,
    filters: [{ name: 'supplier', type: 'uuid' }] },
  '/api/v2/companies/{id}/landed-cost-types': { permissions: ['procurement.view', 'procurement.landed_cost'], scope: 'any', fn: 'app.list_landed_cost_types', page: 100 },
  '/api/v2/companies/{id}/landed-costs': { permissions: ['procurement.view', 'procurement.landed_cost'], scope: 'any', fn: 'app.list_landed_costs', page: 100, query: 'q',
    filters: [{ name: 'status', type: 'text' }, { name: 'from', type: 'date' }, { name: 'to', type: 'date' }] },
  '/api/v2/companies/{id}/landed-costs/{landed_cost}': { permissions: ['procurement.view', 'procurement.landed_cost'], scope: 'any', fn: 'app.read_landed_cost', page: 1, param: 'landed_cost' },
  '/api/v2/companies/{id}/purchase-returns': { permissions: ['procurement.view', 'procurement.return', 'procurement.return_draft'], scope: 'any', fn: 'app.list_purchase_returns', page: 100, query: 'q',
    filters: [{ name: 'status', type: 'text' }, { name: 'from', type: 'date' }, { name: 'to', type: 'date' }] },
  '/api/v2/companies/{id}/purchase-returns/{return}': { permissions: ['procurement.view', 'procurement.return', 'procurement.return_draft'], scope: 'any', fn: 'app.read_purchase_return', page: 1, param: 'return' },
  '/api/v2/companies/{id}/accounting-profile': { permissions: ['accounting.rules.manage', 'reports.finance'], scope: 'any', fn: 'app.read_accounting_profile', page: 1 },
  '/api/v2/companies/{id}/branch-locks': { permissions: ['accounting.rules.manage', 'reports.finance'], scope: 'any', fn: 'app.list_branch_locks', page: 100 },
  // الأطراف والخزائن والبنود المفتوحة والسندات (R5-04)
  '/api/v2/companies/{id}/parties': { permissions: ['customers.view', 'procurement.view', 'reports.finance'], scope: 'any', fn: 'app.list_parties', page: 100, filters: [{ name: 'role', type: 'text' }] },
  '/api/v2/companies/{id}/parties/{party}/statement': { permissions: ['reports.finance', 'customers.view'], scope: 'branch', fn: 'app.read_party_statement', page: 1, param: 'party', filters: [{ name: 'from', type: 'date' }, { name: 'to', type: 'date' }] },
  '/api/v2/companies/{id}/open-items': { permissions: ['reports.finance', 'payments.collect'], scope: 'branch', fn: 'app.list_open_items', page: 100, filters: [{ name: 'party', type: 'uuid' }, { name: 'account', type: 'uuid' }] },
  '/api/v2/companies/{id}/aging': { permissions: ['reports.finance'], scope: 'any', fn: 'app.list_aging', page: 100, filters: [{ name: 'account', type: 'uuid' }, { name: 'as_of', type: 'date' }] },
  '/api/v2/companies/{id}/treasuries': { permissions: ['reports.finance', 'treasury.count', 'bank.reconcile', 'courier.remittance.record', 'courier.remittance.settle', 'courier.remittance.resolve', 'logistics.settle'], scope: 'branch', fn: 'app.list_treasuries', page: 100 },
  '/api/v2/companies/{id}/payments/{payment}': { permissions: ['payments.collect', 'payments.disburse', 'reports.finance'], scope: 'branch', fn: 'app.read_payment', page: 1, param: 'payment' },
  // الجزء ب من المحاسبة (R6-3B): قوائم بالبحث تشمل المسودات، والتخصيص اللاحق، والرواتب والسلف والسياسات
  '/api/v2/companies/{id}/vouchers': { permissions: ['payments.collect', 'payments.disburse', 'reports.finance'], scope: 'branch', fn: 'app.list_vouchers', page: 100, query: 'q', filters: [{ name: 'kind', type: 'text' }, { name: 'from', type: 'date' }, { name: 'to', type: 'date' }] },
  '/api/v2/companies/{id}/expenses': { permissions: ['expenses.create', 'reports.finance'], scope: 'branch', fn: 'app.list_expenses', page: 100, query: 'q', filters: [{ name: 'status', type: 'text' }, { name: 'from', type: 'date' }, { name: 'to', type: 'date' }] },
  '/api/v2/companies/{id}/treasury-moves': { permissions: ['treasury.transfer', 'treasury.count', 'reports.finance'], scope: 'branch', fn: 'app.list_treasury_moves', page: 100, query: 'q', filters: [{ name: 'kind', type: 'text' }, { name: 'status', type: 'text' }, { name: 'from', type: 'date' }, { name: 'to', type: 'date' }] },
  '/api/v2/companies/{id}/unallocated-parties': { permissions: ['reports.finance', 'payments.collect', 'payments.disburse'], scope: 'branch', fn: 'app.list_unallocated_parties', page: 100 },
  '/api/v2/companies/{id}/finance-drafts/{draft}': { permissions: ['payments.collect', 'payments.disburse', 'expenses.create'], scope: 'branch', fn: 'app.read_finance_draft', page: 1, param: 'draft' },
  '/api/v2/companies/{id}/payroll-runs': { permissions: ['payroll.view', 'payroll.approve', 'reports.finance'], scope: 'branch', fn: 'app.list_payroll_runs', page: 100, filters: [{ name: 'status', type: 'text' }] },
  '/api/v2/companies/{id}/payroll-runs/{run}': { permissions: ['payroll.view', 'payroll.approve', 'reports.finance'], scope: 'branch', fn: 'app.read_payroll_run', page: 1, param: 'run' },
  '/api/v2/companies/{id}/advances': { permissions: ['payroll.view', 'payroll.approve', 'reports.finance'], scope: 'branch', fn: 'app.list_advances', page: 100 },
  '/api/v2/companies/{id}/approval-policies': { permissions: ['approvals.manage', 'reports.finance'], scope: 'any', fn: 'app.list_approval_policies', page: 100 },
  // R6-5 نقطة البيع (الإدارة): الإعدادات والسياسات وطلبات الموافقة والورديات والدرج وقوائم الأسعار ومعاينتها.
  // page: 0 = القائمة كلها (محدودة في الدالة) بلا ترقيم.
  '/api/v2/companies/{id}/pos-settings': { permissions: ['pos.settings.manage', 'pos.view', 'pos.sell'], scope: 'any', fn: 'app.read_pos_settings', page: 1 },
  '/api/v2/companies/{id}/pos-policies': { permissions: ['pos.policies.manage'], scope: 'any', fn: 'app.list_pos_policies', page: 0 },
  '/api/v2/companies/{id}/pos-approval-requests': { permissions: ['pos.approve'], scope: 'register', fn: 'app.list_pos_approval_requests', page: 100 },
  '/api/v2/companies/{id}/pos-shifts': { permissions: ['pos.shift.close_any', 'pos.sell'], scope: 'register', fn: 'app.list_pos_shifts', page: 100,
    filters: [{ name: 'status', type: 'text', match: /^(open|pending|closed|review)$/ }, { name: 'register', type: 'uuid' }] },
  '/api/v2/companies/{id}/pos-shifts/{shift}': { permissions: ['pos.shift.close_any', 'pos.sell'], scope: 'register', fn: 'app.read_pos_shift', page: 1, param: 'shift' },
  '/api/v2/companies/{id}/pos-drawer': { permissions: ['pos.shift.close_any', 'pos.sell'], scope: 'register', fn: 'app.pos_drawer_status', page: 1, filters: [{ name: 'register', type: 'uuid' }] },
  '/api/v2/companies/{id}/price-lists': { permissions: ['prices.view'], scope: 'any', fn: 'app.list_price_lists', page: 0 },
  '/api/v2/companies/{id}/price-lists/{list}': { permissions: ['prices.view'], scope: 'any', fn: 'app.read_price_list', page: 1, param: 'list' },
  // R6-6 المبيعات: الفواتير (النطاق بالفرع داخل الدالة) وسعر سطر المكتب عند تغيير الزبون أو التاريخ، والزبائن من الأطراف (O1).
  '/api/v2/companies/{id}/sales-invoices': { permissions: ['sales.view', 'sales.create', 'sales.post'], scope: 'any', fn: 'app.list_sales_invoices', page: 100, query: 'q',
    filters: [{ name: 'status', type: 'text', match: /^(draft|posted)$/ }, { name: 'channel', type: 'text', match: /^(pos|office)$/ }, { name: 'from', type: 'date' }, { name: 'to', type: 'date' }] },
  '/api/v2/companies/{id}/sales-invoices/{invoice}': { permissions: ['sales.view', 'sales.create', 'sales.post'], scope: 'any', fn: 'app.read_sales_invoice', page: 1, param: 'invoice' },
  '/api/v2/companies/{id}/sales-price': { permissions: ['sales.create'], scope: 'branch', fn: 'app.read_sales_price', page: 1,
    filters: [{ name: 'variant', type: 'uuid' }, { name: 'unit', type: 'text' }, { name: 'customer', type: 'uuid' }, { name: 'branch', type: 'uuid' }, { name: 'date', type: 'date' }] },
  '/api/v2/companies/{id}/sales-customers': { permissions: ['sales.view', 'sales.create', 'customers.view', 'customers.manage'], scope: 'any', fn: 'app.list_sales_customers', page: 100, query: 'q' },
  '/api/v2/companies/{id}/sales-customers/{party}': { permissions: ['sales.view', 'sales.create', 'customers.view', 'customers.manage'], scope: 'any', fn: 'app.read_sales_customer', page: 1, param: 'party' },
  // R6-7 المرتجعات: الفاتورة للمرتجع بالمعرّف أو الرقم، والقائمة والتفصيل، وما في مخزن الفحص، والسياسة وقابلية الإرجاع.
  '/api/v2/companies/{id}/return-invoice': { permissions: ['sales.return', 'sales.view'], scope: 'any', fn: 'app.read_return_invoice', page: 1, filters: [{ name: 'q', type: 'text' }] },
  '/api/v2/companies/{id}/sales-returns': { permissions: ['sales.return', 'sales.view', 'sales.create', 'sales.post', 'returns.inspect'], scope: 'any', fn: 'app.list_sales_returns', page: 100, query: 'q',
    filters: [{ name: 'status', type: 'text', match: /^(draft|posted)$/ }, { name: 'channel', type: 'text', match: /^(pos|office)$/ }, { name: 'kind', type: 'text', match: /^(invoice|no_invoice|exchange)$/ },
      { name: 'from', type: 'date' }, { name: 'to', type: 'date' }] },
  '/api/v2/companies/{id}/sales-returns/{return}': { permissions: ['sales.return', 'sales.view', 'sales.create', 'sales.post', 'returns.inspect'], scope: 'any', fn: 'app.read_sales_return', page: 1, param: 'return' },
  '/api/v2/companies/{id}/quarantine': { permissions: ['returns.inspect'], scope: 'any', fn: 'app.list_quarantine', page: 0, filters: [{ name: 'branch', type: 'uuid' }] },
  '/api/v2/companies/{id}/return-settings': { permissions: ['returns.settings', 'sales.return', 'pos.sell'], scope: 'any', fn: 'app.read_return_settings', page: 1 },
  // R6-8 الطلبات والتوصيل: لوحة الطلبات بعداد كل مرحلة، والطلب بشحناته وعربونه، والكشف، والمناديب بأرصدتهم ومطابقتها، والعربون المفتوح، والمدن، والإعداد
  '/api/v2/companies/{id}/orders': { permissions: ['reservations.view', 'orders.view', 'shipments.deliver', 'shipments.dispatch'], scope: 'any', fn: 'app.list_orders', page: 100, query: 'q',
    filters: [{ name: 'stage', type: 'text', match: /^(pending|reserved|packing|out|returning|closed)$/ }, { name: 'courier', type: 'uuid' }, { name: 'branch', type: 'uuid' }] },
  '/api/v2/companies/{id}/order-counts': { permissions: ['reservations.view', 'orders.view', 'shipments.deliver', 'shipments.dispatch'], scope: 'any', fn: 'app.order_counts', page: 0, filters: [{ name: 'branch', type: 'uuid' }] },
  '/api/v2/companies/{id}/orders/{order}': { permissions: ['reservations.view', 'orders.view', 'shipments.deliver', 'shipments.dispatch'], scope: 'any', fn: 'app.read_order', page: 1, param: 'order' },
  '/api/v2/companies/{id}/manifests/{manifest}': { permissions: ['reservations.view', 'orders.view', 'shipments.deliver', 'shipments.dispatch'], scope: 'any', fn: 'app.read_manifest', page: 1, param: 'manifest' },
  '/api/v2/companies/{id}/couriers': { permissions: ['logistics.view', 'courier.manage', 'shipments.dispatch', 'shipments.deliver'], scope: 'any', fn: 'app.list_couriers', page: 0 },
  '/api/v2/companies/{id}/courier-totals': { permissions: ['logistics.view', 'courier.manage', 'shipments.dispatch', 'shipments.deliver'], scope: 'any', fn: 'app.courier_totals', page: 1 },
  '/api/v2/companies/{id}/couriers/{party}': { permissions: ['logistics.view', 'courier.manage', 'shipments.dispatch', 'shipments.deliver'], scope: 'any', fn: 'app.read_courier', page: 1, param: 'party' },
  // R6-9: التوريد والاستثناءات والأحداث والشحنات غير المورَّدة وكشف الحساب الكامل
  '/api/v2/companies/{id}/remittances': { permissions: ['logistics.view', 'courier.manage', 'courier.remittance.record', 'courier.remittance.settle', 'courier.remittance.resolve', 'reports.finance'], scope: 'any', fn: 'app.list_remittances', page: 100, query: 'q',
    filters: [{ name: 'courier', type: 'uuid' }, { name: 'status', type: 'text', match: /^(draft|settled|cancelled)$/ }] },
  '/api/v2/companies/{id}/remittances/{remittance}': { permissions: ['logistics.view', 'courier.manage', 'courier.remittance.record', 'courier.remittance.settle', 'courier.remittance.resolve', 'reports.finance'], scope: 'any', fn: 'app.read_remittance', page: 1, param: 'remittance' },
  '/api/v2/companies/{id}/remittance-exceptions': { permissions: ['logistics.view', 'courier.manage', 'courier.remittance.record', 'courier.remittance.settle', 'courier.remittance.resolve', 'courier.short.writeoff', 'reports.finance'], scope: 'any', fn: 'app.list_remittance_exceptions', page: 100,
    filters: [{ name: 'courier', type: 'uuid' }, { name: 'status', type: 'text', match: /^(open|resolved|written_off|refunded|income_recognized|cancelled)$/ }, { name: 'kind', type: 'text', match: /^(short|over|unknown_waybill|duplicate)$/ }] },
  '/api/v2/companies/{id}/courier-events': { permissions: ['logistics.view', 'courier.manage', 'courier.events.record', 'shipments.dispatch', 'shipments.deliver'], scope: 'any', fn: 'app.list_courier_events', page: 100,
    filters: [{ name: 'courier', type: 'uuid' }, { name: 'status', type: 'text', match: /^(applied|held)$/ }] },
  '/api/v2/companies/{id}/unsettled-shipments': { permissions: ['logistics.view', 'courier.manage', 'courier.remittance.record', 'courier.remittance.settle', 'courier.remittance.resolve'], scope: 'any', fn: 'app.list_unsettled_shipments', page: 100,
    filters: [{ name: 'courier', type: 'uuid' }] },
  '/api/v2/companies/{id}/couriers/{party}/statement': { permissions: ['logistics.view', 'courier.manage', 'courier.remittance.record', 'courier.remittance.settle', 'courier.remittance.resolve', 'reports.finance'], scope: 'any', fn: 'app.courier_statement', page: 1, param: 'party',
    filters: [{ name: 'from', type: 'date' }, { name: 'to', type: 'date' }] },
  '/api/v2/companies/{id}/open-deposits': { permissions: ['reservations.view', 'orders.view', 'reports.finance'], scope: 'any', fn: 'app.list_open_deposits', page: 100, filters: [{ name: 'branch', type: 'uuid' }] },
  '/api/v2/companies/{id}/deposit-totals': { permissions: ['reservations.view', 'orders.view', 'reports.finance'], scope: 'any', fn: 'app.deposit_totals', page: 1 },
  '/api/v2/companies/{id}/cities': { permissions: ['reservations.view', 'reservations.create', 'orders.view'], scope: 'any', fn: 'app.list_cities', page: 0 },
  '/api/v2/companies/{id}/order-settings': { permissions: ['reservations.view', 'reservations.create', 'company.manage'], scope: 'any', fn: 'app.read_order_settings', page: 1 },
  '/api/v2/companies/{id}/order-customers': { permissions: ['reservations.create', 'customers.view', 'customers.manage'], scope: 'any', fn: 'app.order_customer_matches', page: 0, filters: [{ name: 'phone', type: 'text' }] },
  '/api/v2/companies/{id}/price-preview': { permissions: ['prices.view'], scope: 'branch', fn: 'app.preview_price', page: 0,
    filters: [{ name: 'variant', type: 'uuid' }, { name: 'unit', type: 'text' }, { name: 'customer', type: 'uuid' }, { name: 'branch', type: 'uuid' }, { name: 'date', type: 'date' }] },
  // العملات (R5-05)
  '/api/v2/companies/{id}/fx-rates': { permissions: ['fx.enter', 'fx.approve', 'reports.finance'], scope: 'any', fn: 'app.list_fx_rates', page: 100, filters: [{ name: 'status', type: 'text' }] },
  // R6-4 ج: Dinarix (الإعداد وآخر لقطة وحال كل عملة)
  // المساعد الذكي (AI-1): قراءة الإعدادات بلا المفتاح + سجل التدقيق والمراقبة
  '/api/v2/companies/{id}/ai-settings': { permissions: ['ai.ask'], scope: 'any', fn: 'app.read_ai_settings', page: 1 },
  '/api/v2/companies/{id}/ai-audit-log': { permissions: ['ai.settings.manage'], scope: 'company', fn: 'app.list_ai_audit_log', page: 100 },
  '/api/v2/companies/{id}/ai-drafts': { permissions: ['ai.draft'], scope: 'any', fn: 'app.list_ai_draft_proposals', page: 50 },
  '/api/v2/companies/{id}/fx-feed': { permissions: ['fx.feed_settings', 'fx.approve', 'fx.enter', 'reports.finance'], scope: 'any', fn: 'app.read_fx_feed', page: 1 },
  '/api/v2/companies/{id}/replacement-costs': { permissions: ['procurement.view', 'procurement.invoice', 'reports.finance'], scope: 'any', fn: 'app.read_replacement_costs', page: 100, query: 'q', filters: [{ name: 'alerts', type: 'text', match: /^only$/ }, { name: 'variant', type: 'uuid' }] },
  '/api/v2/companies/{id}/purchase-reports/by-supplier': { permissions: ['procurement.view', 'reports.finance'], scope: 'any', page: 100, fn: 'app.report_purchases_by_supplier', filters: [{ name: 'from', type: 'date' }, { name: 'to', type: 'date' }, { name: 'branch', type: 'uuid' }] },
  '/api/v2/companies/{id}/purchase-reports/by-item': { permissions: ['procurement.view', 'reports.finance'], scope: 'any', page: 100, fn: 'app.report_purchases_by_item', filters: [{ name: 'from', type: 'date' }, { name: 'to', type: 'date' }, { name: 'branch', type: 'uuid' }, { name: 'supplier', type: 'uuid' }] },
  '/api/v2/companies/{id}/purchase-reports/grni': { permissions: ['procurement.view', 'reports.finance'], scope: 'any', page: 100, fn: 'app.report_grni_ageing', filters: [{ name: 'branch', type: 'uuid' }, { name: 'supplier', type: 'uuid' }] },
  '/api/v2/companies/{id}/purchase-reports/open-orders': { permissions: ['procurement.view', 'reports.finance'], scope: 'any', page: 100, fn: 'app.report_open_purchase_orders', filters: [{ name: 'branch', type: 'uuid' }, { name: 'supplier', type: 'uuid' }] },
  '/api/v2/companies/{id}/purchase-reports/variances': { permissions: ['procurement.view', 'reports.finance'], scope: 'any', page: 100, fn: 'app.report_purchase_variances', filters: [{ name: 'from', type: 'date' }, { name: 'to', type: 'date' }, { name: 'branch', type: 'uuid' }] },
  '/api/v2/companies/{id}/purchase-reports/landed-costs': { permissions: ['procurement.view', 'reports.finance'], scope: 'any', page: 100, fn: 'app.report_landed_costs', filters: [{ name: 'from', type: 'date' }, { name: 'to', type: 'date' }, { name: 'branch', type: 'uuid' }] },
  // الموافقات (R5-06): «موافقاتي»
  '/api/v2/companies/{id}/approvals': { permissions: ['approvals.manage', 'writeoff.approve', 'payroll.approve', 'reports.finance'], scope: 'any', fn: 'app.list_approval_requests', page: 100, filters: [{ name: 'status', type: 'text' }] },
  // التقارير المالية والإقفال (R5-07): الفرع بالنطاق داخل الدوال
  '/api/v2/companies/{id}/reports/trial-balance': { permissions: ['reports.finance'], scope: 'branch', fn: 'app.report_trial_balance', page: 500, filters: [{ name: 'from', type: 'date' }, { name: 'to', type: 'date' }, { name: 'branch', type: 'uuid' }] },
  '/api/v2/companies/{id}/reports/profit-loss': { permissions: ['reports.finance'], scope: 'branch', fn: 'app.report_profit_loss', page: 500, filters: [{ name: 'from', type: 'date' }, { name: 'to', type: 'date' }, { name: 'branch', type: 'uuid' }] },
  '/api/v2/companies/{id}/reports/balance-sheet': { permissions: ['reports.finance'], scope: 'branch', fn: 'app.report_balance_sheet', page: 500, filters: [{ name: 'as_of', type: 'date' }] },
  // R6-3 الجزء ج: الميزان الشجري بالمستوى، وكشف الحساب برصيد جارٍ، وأعمار الذمم كما في تاريخ (C-3 وC-4 وC-7)
  '/api/v2/companies/{id}/reports/trial-balance-tree': { permissions: ['reports.finance'], scope: 'branch', fn: 'app.report_trial_balance_tree', page: 5000, filters: [{ name: 'from', type: 'date' }, { name: 'to', type: 'date' }, { name: 'branch', type: 'uuid' }, { name: 'level', type: 'integer', match: /^([1-9]|10)$/ }] },
  '/api/v2/companies/{id}/reports/account-statement/{account}': { permissions: ['reports.finance'], scope: 'branch', fn: 'app.report_account_statement', page: 200, param: 'account', filters: [{ name: 'from', type: 'date' }, { name: 'to', type: 'date' }, { name: 'branch', type: 'uuid' }, { name: 'cost_center', type: 'uuid' }] },
  '/api/v2/companies/{id}/reports/aging': { permissions: ['reports.finance'], scope: 'branch', fn: 'app.report_aging', page: 1000, filters: [{ name: 'kind', type: 'text', match: /^(receivable|payable)$/ }, { name: 'as_of', type: 'date' }] },
  '/api/v2/companies/{id}/bank-reconciliations': { permissions: ['bank.reconcile'], scope: 'branch', fn: 'app.list_bank_reconciliations', page: 100, filters: [{ name: 'treasury', type: 'uuid' }] },
  '/api/v2/companies/{id}/bank-reconciliations/{reconciliation}': { permissions: ['bank.reconcile'], scope: 'branch', fn: 'app.read_bank_reconciliation', page: 1, param: 'reconciliation' },
  '/api/v2/companies/{id}/reports/cash': { permissions: ['reports.finance'], scope: 'branch', fn: 'app.report_treasury', page: 100, filters: [{ name: 'treasury', type: 'uuid' }, { name: 'from', type: 'date' }, { name: 'to', type: 'date' }] },
  '/api/v2/companies/{id}/approvals/mine': { permissions: ['approvals.manage', 'writeoff.approve', 'payroll.approve', 'reports.finance'], scope: 'any', fn: 'app.list_my_approvals', page: 100 },
  '/api/v2/companies/{id}/periods/{period}/checklist': { permissions: ['reports.finance'], scope: 'any', fn: 'app.read_close_checklist', page: 100, param: 'period' },
  '/api/v2/companies/{id}/devices': { permissions: ['devices.approve'], scope: 'register', fn: 'app.list_devices', page: 100 },
  '/api/v2/companies/{id}/registers': { permissions: ['pos.view', 'registers.manage'], scope: 'register', fn: 'app.list_registers', page: 100 },
  '/api/v2/companies/{id}/activities': { permissions: ['catalog.view'], scope: 'any', fn: 'app.list_activities', page: 100 },
  '/api/v2/companies/{id}/members': { permissions: ['members.invite', 'members.suspend'], scope: 'grant', fn: 'app.list_members', page: 100 },
  // R6-5 (P10): حالة الرمز السري لكل عضو لشاشة «الإدارة ← الرمز السري»
  '/api/v2/companies/{id}/member-pins': { permissions: ['members.suspend'], scope: 'grant', fn: 'app.list_member_pins', page: 100 },
  '/api/v2/companies/{id}/members/{member}/grants': { permissions: ['members.invite', 'members.suspend'], scope: 'grant', fn: 'app.list_member_grants', page: 50, param: 'member' },
  '/api/v2/companies/{id}/roles': { permissions: ['roles.manage'], scope: 'any', fn: 'app.list_roles', page: 100 },
  '/api/v2/companies/{id}/audit': { permissions: ['audit.view'], scope: 'company', fn: 'app.list_audit', page: 100 },
  '/api/v2/companies/{id}/roles/{role}/holders': { permissions: ['roles.manage'], scope: 'grant', fn: 'app.list_role_holders', page: 100, param: 'role' },
};

export const readArgs = (r) => [
  ...(r.param ? ['uuid'] : []),
  ...(r.query ? ['text'] : []),
  ...(r.filters ? r.filters.map((f) => f.type) : []),
  ...(r.page > 1 ? ['uuid'] : []),
];
export const readSql = (r) => {
  const n = readArgs(r).length;
  const ph = Array.from({ length: n }, (_, i) => `$${i + 1}`).join(', ');
  return r.page === 1 ? `SELECT * FROM ${r.fn}(${ph}) AS item` : `SELECT * FROM ${r.fn}(${ph})`;
};

// مسارات POST الخاصة بالشركة خارج جدول الأوامر المباشر (المساعد الذكي): تعلن صلاحيتها ونطاقها صراحةً لـ P26.
export const COMPANY_ACTIONS = {
  '/api/v2/companies/{id}/ai/ask': { permissions: ['ai.ask'], scope: 'any' },
  '/api/v2/companies/{id}/ai/drafts/{proposal}/confirm': { permissions: ['ai.draft'], scope: 'any' },
  '/api/v2/companies/{id}/ai/drafts/{proposal}/cancel': { permissions: ['ai.draft'], scope: 'any' },
  '/api/v2/companies/{id}/ai/settings': { permissions: ['ai.settings.manage'], scope: 'company' },
  '/api/v2/companies/{id}/ai/test-connection': { permissions: ['ai.settings.manage'], scope: 'company' },
  '/api/v2/companies/{id}/items/{product}/image': { permissions: ['catalog.manage'], scope: 'company' },
};

/** يُستدعى قبل الاستماع: أي مفتاح غير مزروع، أو دالة لا يملك الخادم تنفيذها، خطأ إقلاع. */
export async function assertRegistry(pool, registry = COMPANY_READS, actions = COMPANY_ACTIONS) {
  const { rows } = await pool.query('SELECT app.permission_keys() AS key');
  const seeded = new Set(rows.map((r) => r.key));
  for (const [path, r] of Object.entries(registry)) {
    if (!Array.isArray(r.permissions) || r.permissions.length === 0 || !r.scope) throw new Error(`REGISTRY_UNDECLARED: ${path}`);
    for (const k of r.permissions) if (k !== MEMBERSHIP && !seeded.has(k)) throw new Error(`REGISTRY_UNKNOWN_PERMISSION: ${path}: ${k}`);
    const args = readArgs(r).join(', ');
    const f = await pool.query("SELECT coalesce(has_function_privilege(to_regprocedure($1), 'EXECUTE'), false) AS ok", [`${r.fn}(${args})`]);
    if (!f.rows[0].ok) throw new Error(`REGISTRY_FUNCTION: ${path}: ${r.fn}`);
  }
  for (const [path, r] of Object.entries(actions)) {
    if (!Array.isArray(r.permissions) || r.permissions.length === 0 || !r.scope) throw new Error(`REGISTRY_UNDECLARED: ${path}`);
    for (const k of r.permissions) if (k !== MEMBERSHIP && !seeded.has(k)) throw new Error(`REGISTRY_UNKNOWN_PERMISSION: ${path}: ${k}`);
  }
}
