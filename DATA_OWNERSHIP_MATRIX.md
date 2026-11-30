# DATA_OWNERSHIP_MATRIX.md — مصفوفة ملكية البيانات وتدفق التخزين (المرحلة 1 — الخطوة 1.1)

**تاريخ الإنشاء:** 2026-11-30  
**النطاق:** تتبّع كل كيان ومصدر الحقيقة وجداول PostgreSQL ودوال RPC ومحولات التخزين (`DiskPersistenceAdapter` / `SupabasePersistenceAdapter`) وقواعد الحذف والثغرات الحالية.  
**تصنيف الأدلة:** جميع البنود أدناه مصنّفة `Verified in code` عبر الفحص المباشر لـ `server/storage.js` و`server/index.js` و`src/core/migration.js` و`supabase/migrations/001`–`023`.

---

## 1. ملخص فجوات الذرية والملكية المكتشفة في التتبع (P0 Findings)

1. **تعدد RPCs خارج معاملة واحدة في `SupabasePersistenceAdapter.saveTenantState()` (`server/storage.js:1149-1206`):**
   - تُستدعى 5 دوال RPC متتابعة: `save_tenant_snapshot_atomic` ← `save_tenant_phase11_12_atomic` ← (شرطياً) `save_tenant_variants_atomic` ← (شرطياً) `save_tenant_appointments_atomic` ← (شرطياً) `save_tenant_repairs_atomic`.
   - إذا فشل `save_tenant_phase11_12_atomic` أو أي RPC لاحقة، فإن `save_tenant_snapshot_atomic` تكون قد نفّذت `COMMIT` مسبقاً في PostgreSQL (حفظ جزئي غير ذري).
   - كما أن التحقق `if (!phaseRes || phaseRes.ok !== true)` في السطر `1200` يأتي *بعد* استدعاء RPCs المتغيرات والمواعيد والصيانة.
2. **ثغرة حذف آخر عنصر (Empty-Array Reconciliation Skip):**
   - `server/storage.js:1160-1199` يتخطى استدعاء `save_tenant_variants_atomic` و`save_tenant_appointments_atomic` و`save_tenant_repairs_atomic` عندما تصبح مصفوفاتها فارغة (`length === 0`)، مما يمنع وصول الحذف إلى طبقة التخزين عند حذف آخر موعد أو آخر تذكرة صيانة أو آخر متغير.
   - إضافةً إلى ذلك، فإن `save_tenant_variants_atomic` في SQL (`019_granular_rbac_permissions.sql:585-689`) لا تحتوي أصلاً على جمل `DELETE ... WHERE project_id = p_project_id AND NOT (id = ANY(...))` لـ `product_categories` و`product_attributes` و`product_variants` (عكس `save_tenant_appointments_atomic` و`save_tenant_repairs_atomic` و`save_tenant_snapshot_atomic`).
3. **غياب عقد الإصدار والحفظ المرحلي (`operation_id` / `commit_id` / `expected_version`):**
   - `stateVersion` موجود محلياً في `DiskPersistenceAdapter.saveTenantState()` (`server/storage.js:264-275`) فقط، ولا يوجد في `SupabasePersistenceAdapter.saveTenantState()`.
   - لا يوجد `commit_id` أو `operation_id` أو حالة `pending/committed/failed` تمنع القارئ من رؤية حفظ ناقص أو تعالج `timeout after commit + retry`.
4. **فجوة القراءة والحفظ لكيانات Migrations `016`–`023` في `SupabasePersistenceAdapter`:**
   - `SupabasePersistenceAdapter.loadTenantState()` (`server/storage.js:772-1029`) لا يقرأ جداول `016`–`018` (`product_categories`, `product_attributes`, `product_variants`, `variant_stock_movements`, `appointment_settings`, `appointments`, `repair_tickets`, `repair_ticket_parts`) ولا جداول `020`–`023` (`chart_of_accounts`, `journal_batches`, `supplier_returns`, `supplier_advances`, `branches`, `warehouses`, `warehouse_stock_balances`, `stock_transfers`, `stock_transfer_items`, `inventory_audit_sessions`, `inventory_audit_lines`, `pos_shifts`, `pos_shift_cash_events`, `pos_held_carts`).
   - بينما `DiskPersistenceAdapter` يحفظ ويقرأ كل هذه الحقول داخل ملف JSON للمستأجر (`data/tenants/<id>.json`).

---

## 2. مصفوفة ملكية كيانات النظام والمنصة (System / Platform Ownership)

| الكيان / الحقل في `systemData` | مصدر الحقيقة في التشغيل | الجدول في PostgreSQL | دالة القراءة / الكتابة (Supabase) | المحوّل المحلي (`DiskPersistenceAdapter`) | قاعدة الحذف والـ Idempotency |
|---|---|---|---|---|---|
| المستخدمون والمصادقة (`users`, `sessions`, `passwordResets`) | وضع محلي: `AuthService` (`system.json`) · وضع Supabase: `SupabaseAuthAdapter` (GoTrue + `user_profiles` + `project_members`) | `auth.users`, `user_profiles`, `project_members`, `platform_admins`, `password_reset_tokens` | GoTrue REST + `consume_password_reset_token_atomic` / `release_password_reset_token_atomic` / `update_member_permissions_atomic` | `data/system.json` (`loadSystemState`/`saveSystemState`) | لا يُحذفون عبر Snapshot؛ استعادة كلمة المرور ذرية لمرة واحدة |
| الاشتراكات (`subscriptions.subscriptions`) | `SubscriptionService` ← `storage.saveSystemState()` | `public.subscriptions` (`001`, `012`) | قراءة مباشرة عبر REST · حفظ عبر `save_complete_system_state_atomic` (`015`) | `data/system.json` | `DELETE ... WHERE NOT (id = ANY(...))` في `save_complete_system_state_atomic` |
| مدفوعات الاشتراكات (`subscriptions.payments`) | `SubscriptionService` | `public.subscription_payments` (`001`, `012`, `013`) | قراءة مباشرة عبر REST · حفظ عبر `save_complete_system_state_atomic` | `data/system.json` | محمي بـ `idempotency_key` (`013`) |
| خطط SaaS (`subscriptions.planCatalog`) | `SubscriptionService` | `public.saas_plans` (`012`) | قراءة REST · حفظ عبر `save_complete_system_state_atomic` | `data/system.json` | Upsert بالـ `id` |
| طلبات الدفع اليدوي (`subscriptions.manualPaymentRequests`) | `SubscriptionService` | `public.manual_payment_requests` (`012`, `013`) | قراءة REST · حفظ عبر `save_complete_system_state_atomic` | `data/system.json` | محمي بـ `idempotency_key` |
| قياس الاستهلاك (`subscriptions.tenantUsageMetrics`) | `SubscriptionService` | `public.tenant_usage_metrics` (`012`) | قراءة REST · حفظ عبر `save_complete_system_state_atomic` | `data/system.json` | Upsert بـ `(project_id, month_key)` |
| قسائم التفعيل (`subscriptions.vouchers`) | `SubscriptionService` | `public.activation_vouchers` (`011`) | قراءة REST · حفظ عبر `save_complete_system_state_atomic` | `data/system.json` | حذف اليتيم ضمن RPC الموحدة `015` |
| الإعلانات (`subscriptions.announcements`) | `SubscriptionService` | `public.platform_announcements` (`011`) | قراءة REST · حفظ عبر `save_complete_system_state_atomic` | `data/system.json` | حذف اليتيم ضمن RPC الموحدة `015` |
| تدقيق الإدارة (`subscriptions.adminAudit`) | `SubscriptionService` | `public.audit_logs` (`project_id IS NULL`) | قراءة REST · حفظ عبر `save_complete_system_state_atomic` | `data/system.json` | Append-only (`ON CONFLICT DO NOTHING`) |

---

## 3. مصفوفة ملكية كيانات المستأجر (Tenant Domain Ownership Matrix)

### 3.1 الكيانات المملوكة للقطة الأساسية (`save_tenant_snapshot_atomic` — Migration 019)

| الحقل في `state` | مصدر الحقيقة المقصود | الجدول في PostgreSQL | مسار القراءة (Supabase) | مسار الحفظ (Supabase) | قاعدة الحذف الحالية | الحالة / الملاحظة |
|---|---|---|---|---|---|---|
| بيانات المشروع (`storeName`, `storeSlug`, `ownerId`, ...) | الخادم + `projects` | `public.projects` (`001`) | `loadTenantState` (`_getRows('projects')`) | `save_tenant_snapshot_atomic` (`019`) | لا يُحذف (`ON CONFLICT DO UPDATE`)؛ `owner_id` محمي بـ Trigger (`006`) | غير ذري مع `011/016/017/018` |
| إعدادات المشروع (`darkMode`, `calc`, `crm`, `academy`, ...) | الخادم + `project_settings` | `public.project_settings` (`005`, `011`) | `loadTenantState` (`_getRows('project_settings')`) | `save_tenant_snapshot_atomic` + `UPDATE` في `save_tenant_phase11_12_atomic` | Upsert بـ `project_id` | منقسم بين RPCs 1 و2 |
| الموردون (`suppliers`) | Domain + Snapshot | `public.suppliers` (`001`) | `loadTenantState` | `save_tenant_snapshot_atomic` | `DELETE ... WHERE project_id = p_project_id AND NOT (id = ANY(v_sup_ids))` | سليم عند تساوي المصفوفة الفارغة |
| المخزون (`inventory` — الوصف مقابل الكمية) | **هجين:** الوصف باللقطة، **الكمية لجدول الحركات/RPC** | `public.inventory_items` (`001`, `019`) | `loadTenantState` | الوصف في `save_tenant_snapshot_atomic` (بدون `qty`) · الكمية في `apply_inventory_movement_atomic` (`019`) | `DELETE ... AND NOT (id = ANY(v_inv_ids))` | `LEGACY-QTY-MIGRATION-01` نشط |
| حركات المخزون (`inventoryMovements`) | **حركات مستقلة (Append-Only)** | `public.inventory_movements` (`001`, `019`) | `loadTenantState` | `apply_inventory_movement_atomic` (`storage.applyInventoryMovement`) | **لا يُحذف ولا يُكتب عبر اللقطة** | محمي بـ `idempotency_key` |
| المنتجات والوصفات (`menuItems`, `recipe`) | Domain + Snapshot | `public.products`, `public.product_recipes` (`001`, `011`) | `loadTenantState` | `save_tenant_snapshot_atomic` + `variants_json` في `save_tenant_phase11_12_atomic` | `product_recipes`: حذف كامل وإعادة إدراج · `products`: `NOT (id = ANY(v_prod_ids))` | `variants_json` يتحدث في RPC 2 |
| العملاء (`crm` / مشتق `buildCustomerDirectory`) | مشتق من الطلبات + `crm` | `public.customers` (`001`) | `loadTenantState` | `save_tenant_snapshot_atomic` | `NOT (id = ANY(v_cust_ids))` | مشتق داخل `saveTenantState` |
| الطلبات وبنودها (`bookings`, `lineItems`) | Domain (`orders.js`) | `public.orders`, `public.order_items` (`001`, `011`) | `loadTenantState` | `save_tenant_snapshot_atomic` + حقول في `save_tenant_phase11_12_atomic` (+ `deliver_order_atomic` `010`) | `order_items`: حذف وإعادة إدراج · `orders`: `NOT (id = ANY(v_ord_ids))` | الحقول الإضافية في RPC 2 |
| الفواتير (`invoices`) | Domain (`finance.js`) | `public.invoices` (`001`) | `loadTenantState` | `save_tenant_snapshot_atomic` | `NOT (id = ANY(v_inv_doc_ids))` | — |
| المدفوعات (`payments`) | Domain (`finance.js`) | `public.payments` (`001`) | `loadTenantState` | `save_tenant_snapshot_atomic` | `NOT (id = ANY(v_pay_ids))` | — |
| المرتجعات (`returns`) | Domain (`finance.js`/`orders.js`) | `public.sales_returns` (`005`) | `loadTenantState` | `save_tenant_snapshot_atomic` | `NOT (id = ANY(v_ret_ids))` | — |
| المصاريف (`expenses`) | Domain (`finance.js`) | `public.expenses` (`005`) | `loadTenantState` | `save_tenant_snapshot_atomic` | `NOT (id = ANY(v_exp_ids))` | — |
| الذمم والأرصدة (`balanceItems`) | Domain (`finance.js`) | `public.balance_items` (`005`) | `loadTenantState` | `save_tenant_snapshot_atomic` | `NOT (id = ANY(v_bal_ids))` | — |
| دفتر القيود البسيط (`ledger`) | Domain (`finance.js`/`treasury.js`) | `public.financial_ledger` (`001`, `011`) | `loadTenantState` | `save_tenant_snapshot_atomic` + أعمدة `direction/method/account_id` في RPC 2 | `NOT (id = ANY(v_ldg_ids))` | منقسم بين RPC 1 و2 |
| الحملات التسويقية (`campaigns`) | Domain (`marketing.js`) | `public.marketing_campaigns` (`001`, `011`) | `loadTenantState` | `save_tenant_snapshot_atomic` + `meta_json` في RPC 2 | `NOT (id = ANY(v_cmp_ids))` | منقسم بين RPC 1 و2 |
| سجل التدقيق (`auditLog`) | Append-Only | `public.audit_logs` (`001`) | `loadTenantState` | `save_tenant_snapshot_atomic` (`ON CONFLICT DO NOTHING`) | `NOT (id = ANY(v_aud_ids))` | — |

### 3.2 كيانات المراحل 11–12 (`save_tenant_phase11_12_atomic` — Migration 011)

| الحقل في `state` | الجدول في PostgreSQL | مسار القراءة (Supabase) | مسار الحفظ (Supabase) | قاعدة الحذف الحالية |
|---|---|---|---|---|
| `logisticsPartners` | `public.logistics_partners` | `loadTenantState` | `save_tenant_phase11_12_atomic` | حذف كامل للمشروع وإعادة إدراج |
| `courierSettlements` | `public.courier_settlements` | `loadTenantState` | `save_tenant_phase11_12_atomic` | حذف كامل للمشروع وإعادة إدراج |
| `purchaseInvoices` | `public.purchase_invoices` | `loadTenantState` | `save_tenant_phase11_12_atomic` | حذف كامل للمشروع وإعادة إدراج |
| `employees`, `employeeAdvances`, `salaryPayments` | `public.employees`, `employee_advances`, `salary_payments` | `loadTenantState` | `save_tenant_phase11_12_atomic` | حذف كامل للمشروع (الأبناء قبل الآباء) وإعادة إدراج |
| `coupons` | `public.coupons` | `loadTenantState` | `save_tenant_phase11_12_atomic` | حذف كامل للمشروع وإعادة إدراج |

### 3.3 كيانات المتغيرات والمواعيد والصيانة (`016`–`019`) — **بها ثغرات الحذف والقراءة**

| الحقل في `state` | الجدول في PostgreSQL | مسار القراءة الحالي (Supabase) | مسار الحفظ الحالي (Supabase) | قاعدة الحذف الحالية وثغراتها |
|---|---|---|---|---|
| `categories` | `public.product_categories` (`016`) | **غير مقروء في `loadTenantState`** | `save_tenant_variants_atomic` (`019`) — فقط عند `hasProVariantsData` | **ثغرة مزدوجة:** (1) `storage.js` يتخطى RPC عند الفراغ، (2) SQL لا ينفذ `DELETE` أصلاً |
| `menuItems[].attributes` | `public.product_attributes` (`016`) | **غير مقروء في `loadTenantState`** | `save_tenant_variants_atomic` (`019`) — فقط عند `hasProVariantsData` | **ثغرة مزدوجة:** لا `DELETE` في SQL + تخطي عند الفراغ |
| `menuItems[].variants` | `public.product_variants` (`016`) | يقرأ `variants_json` من `products` فقط؛ **لا يقرأ `product_variants`** | `save_tenant_variants_atomic` (`019`) وصفياً فقط + `variants_json` في RPC 2 | **ثغرة مزدوجة:** لا `DELETE` في SQL + تخطي عند الفراغ |
| `variantMovements` | `public.variant_stock_movements` (`016`) | **غير مقروء في `loadTenantState`** | `apply_variant_movement_atomic` (`019`) | Append-only عبر RPC الحركة |
| `appointmentSettings`, `appointments` | `public.appointment_settings`, `public.appointments` (`017`) | **غير مقروءة في `loadTenantState`** | `save_tenant_appointments_atomic` (`017`) — فقط عند `hasAppointmentsData` | SQL يحتوي `DELETE ... NOT (id = ANY(v_ids))`، **لكن `storage.js:1186` يتخطى RPC عند حذف آخر موعد** |
| `repairTickets` | `public.repair_tickets`, `public.repair_ticket_parts` (`018`) | **غير مقروءة في `loadTenantState`** | `save_tenant_repairs_atomic` (`018`) — فقط عند `repairTickets.length > 0` | SQL يحتوي `DELETE ... NOT (id = ANY(v_ticket_ids))`، **لكن `storage.js:1194` يتخطى RPC عند حذف آخر تذكرة** |

### 3.4 كيانات Migrations `020`–`023` وحالة `DiskPersistenceAdapter` مقابل `SupabasePersistenceAdapter`

| الحقول في `createEmptyProjectState` | الجداول الموجودة في SQL (`020`–`023`) | حالة `DiskPersistenceAdapter` | حالة `SupabasePersistenceAdapter` |
|---|---|---|---|
| `chartOfAccounts`, `journalBatches` | `public.chart_of_accounts`, `public.journal_batches` (`020`) | محفوظ ومقروء في JSON | RPCs مستقلة موجودة (`seed_default_coa_for_project`, `post_journal_batch_atomic`, `reverse_journal_batch_atomic`)؛ **غير مقروء في `loadTenantState` وغير محفوظ في `saveTenantState`** |
| `supplierReturns`, `supplierAdvances` | `public.supplier_returns`, `public.supplier_advances` (`020`) | محفوظ ومقروء في JSON | **غير مقروء في `loadTenantState` وغير محفوظ في `saveTenantState`** |
| `branches`, `warehouses`, `warehouseStockBalances`, `stockTransfers` | `public.branches`, `warehouses`, `warehouse_stock_balances`, `stock_transfers`, `stock_transfer_items` (`021`) | محفوظ ومقروء في JSON | **غير مقروء في `loadTenantState` وغير محفوظ في `saveTenantState`** |
| `stockAuditSessions`, `stockAuditLines` | `public.inventory_audit_sessions`, `public.inventory_audit_lines` (`022`) | محفوظ ومقروء في JSON | RPCs موجودة (`start_inventory_audit_counting_atomic`, `submit_inventory_audit_review_atomic`, `approve_stock_audit_quantities_atomic`)؛ **غير مقروءة في `loadTenantState` وغير محفوظة في `saveTenantState`** |
| `posShifts`, `posShiftCashEvents`, `posHeldCarts` | `public.pos_shifts`, `public.pos_shift_cash_events`, `public.pos_held_carts` (`023`) | محفوظ ومقروء في JSON | **غير مقروءة في `loadTenantState` وغير محفوظة في `saveTenantState`** |
| `accountingSettings`, `accountingVouchers`, `stockAdjustments`, `extendedPartners`, `decisionCenter` + حقول UI (`activeTab`, `mktSub`, ...) | لا توجد لها جداول مستقلة حتى الآن (`001`–`023`) | محفوظ ومقروء في JSON | **غير محفوظة في Supabase حالياً** (تحتاج قرار ملكية أو إلحاق بـ `project_settings`/جداول مستقلة) |

---

## 4. آلية القفل والتزامن الحالية

- **طبقة الخادم (`server/index.js:315-377`):**
  - `withTenantLock(tenantId, taskFn)`: سلسلة وعود (Promise chain) داخل ذاكرة العملية الواحدة فقط (لا تحمي بين عمليتين/خادمين).
  - `withOrderLock(orderId, taskFn)`: قفل داخل الذاكرة على مستوى الطلبية.
  - عند فشل `storage.saveTenantState(tenantId, state)` داخل `withTenantMutation` أو `saveTenant`: يتم مسح `tenantStates.delete(tenantId)` من الذاكرة (`server/index.js:340, 358`) حتى لا تبقى الحالة الفاشلة في ذاكرة الخادم؛ **لكن إذا كانت RPC الأولى في Supabase قد نفذت `COMMIT` ثم فشلت RPC الثانية، فسيعيد الخادم تحميل الحالة الجزئية الفاسدة عند الطلب التالي.**
- **طبقة `DiskPersistenceAdapter` (`server/storage.js:150-277`):**
  - `_atomicWrite`: تحفظ `.bak` ثم تكتب ملف `.tmp` وتنفذ `fs.renameSync`.
  - `_safeRead`: تعزل الملف التالف `.corrupt.*` وتستعيد من `.bak` إن كانت صالحة.
  - `saveTenantState`: تتحقق تفاؤلياً من `stateVersion` (إذا كان `disk.stateVersion > state.stateVersion` ترمي `409 CONCURRENCY_CONFLICT`) وتزيد `state.stateVersion + 1`.
- **طبقة `SupabasePersistenceAdapter`:**
  - تعتمد `pg_advisory_xact_lock` داخل كل RPC على حدة (`tenant:`, `tenant_snapshot_`, `variants:`, `appointments:`, `repairs:`), **ولا تملك `stateVersion` ولا `commit_id` ولا معاملة شاملة موحدة بين الـ 5 RPCs.**
