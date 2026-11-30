# وثيقة التصميم الهندسي لنظام الصلاحيات الدقيق (RBAC) ومخطط `Migration 019`

> **الخطوة المرجعية:** `STEP 77` — Design Only (صفر تعديل كود أو SQL)  
> **المرجع الهندسي المعتمد:** `docs/mashroui_v5_ux_gap_analysis_and_atomic_plan_ar_v2_9_1_1_final.md` (`v2.9.1.1`)  
> **خط الأساس:** `STEP 76 FINAL` (`001–018` دون تعديل؛ اختبارات `npm test` المحلية: `109/109 PASS`)  
> **حالة التنفيذ:** وثيقة تصميم معتمدة قبل `STEP 78` (`Migration 019`) — لم يُنفَّذ أي ترحيل SQL بعد (`NOT EXECUTED`)

---

## 1. الهدف ونطاق `STEP 77`

توثّق هذه المواصفة التصميم النهائي المعتمد لنظام الصلاحيات التفصيلي (RBAC) ومخطط `Migration 019` قبل أي تعديل برمجي أو تعديل على قاعدة البيانات:

1. تثبيت **السجل المرجعي الموحّد للصلاحيات** المكوّن من **43 صلاحية بوليانية** + **قيد رقمي واحد** (`pos.discount_max_pct`).
2. فصل الأدوار الفعلية الأربعة للمشروع (`owner`، `manager`، `accountant`، `staff`) عن `platform_admin` المعزول تماماً عن بيانات المشاريع (`Deny`).
3. معالجة فجوة خط الأساس الحالية في `server/index.js:175-179` (حيث يسمح `requireOwner` بدور `admin` إلى جانب `owner` — تُغلق برمجياً في `STEP 80B`).
4. حصر **السياسات الـ 32 الواسعة القديمة (`FOR ALL`)** عبر الترحيلات `002`، `005`، `011`، `016`، `017`، `018` وإسقاطها صراحةً لصالح **128 سياسة RLS تفصيلية** (4 سياسات لكل جدول: `SELECT`, `INSERT`, `UPDATE`, `DELETE`).
5. تحديد عقود حماية الدوال (`REVOKE FROM PUBLIC`)، والمفاتيح المركّبة متعددة المستأجرين، وحماية أعمدة الكميات عبر ACL العمودي، وعقد الانتقال الإلزامي **`LEGACY-QTY-MIGRATION-01`** قبل تفعيل ACL.

---

## 2. نموذج الأدوار وفصل `platform_admin`

المرجع في خط الأساس: `supabase/migrations/001_initial_schema.sql:29-43`.

| الدور | الجدول المرجعي | النطاق | السلوك الافتراضي |
| :--- | :--- | :--- | :--- |
| `owner` | `projects.owner_id` / `project_members.role='owner'` | مالك المشروع | يملك جميع الصلاحيات الـ 43 (`TRUE`) و`pos.discount_max_pct = 100`؛ محمي من تعديل أو سحب صلاحياته عبر `update_member_permissions_atomic` |
| `manager` | `project_members.role='manager'` | مدير تشغيل المشروع | 31 صلاحية افتراضية (التشغيل، المخزون دون الإتلاف، المبيعات، POS، التسويق) + `pos.discount_max_pct = 15`؛ محظور عن صلاحيات `Owner-Only` والتقارير/القيود المالية والرواتب |
| `accountant` | `project_members.role='accountant'` | محاسب المشروع | 17 صلاحية افتراضية (العرض، الفوترة، التحصيل، المرتجعات، اعتماد كميات الجرد، تسويات التوصيل، التقارير المالية، القيود وعكسها، عرض الرواتب) + `pos.discount_max_pct = 0` |
| `staff` | `project_members.role='staff'` | موظف تشغيل / كاشير | 9 صلاحيات افتراضية (عرض الكتالوج/المخزون/الطلبيات، إدارة العملاء، إنشاء الطلبيات، البيع وفتح/إغلاق ورديته في POS) + `pos.discount_max_pct = 0` |
| `platform_admin` | `platform_admins` (`super_admin`, `admin`, `support`) | إدارة المنصة فقط | **معزول تماماً (`Deny`) عن بيانات المشاريع التشغيلية**؛ لا يُدمج مع `owner` ولا يمرّ عبر `requireOwner` |

**صلاحيات `Owner-Only` (غير قابلة للتفويض حتى عبر `permissions_json`):**
`rbac.manage`، `branches.manage`، `coa.manage`، `payroll.manage`.

---

## 3. السجل المرجعي الموحّد للصلاحيات (`Canonical Permission Registry` — 43 صلاحية بوليانية)

تُخزَّن التخصيصات في `public.project_members.permissions_json JSONB NOT NULL DEFAULT '{}'::jsonb` (مقيّدة بـ `jsonb_typeof(permissions_json) = 'object'`).

| # | المفتاح (`permission_key`) | الوصف | الموارد المتحكَّم فيها | `owner` | `manager` | `accountant` | `staff` | `platform_admin` | النطاق | الاختبار |
| :-: | :--- | :--- | :--- | :-: | :-: | :-: | :-: | :-: | :--- | :--- |
| 1 | `rbac.manage` *(Owner-Only)* | إدارة صلاحيات وأدوار أعضاء المشروع | `project_members`, `update_member_permissions_atomic` | نعم | لا | لا | لا | لا | `project` | `T-RBAC-01` |
| 2 | `settings.manage` | تعديل إعدادات المشروع والمواعيد | `project_settings`, `appointment_settings` | نعم | لا | لا | لا | لا | `project` | `T-RBAC-02` |
| 3 | `branches.manage` *(Owner-Only)* | إنشاء وتعديل الفروع والمخازن | `branches`, `warehouses` | نعم | لا | لا | لا | لا | `project` | `T-RBAC-03` |
| 4 | `catalog.view` | عرض المنتجات والتصنيفات والمتغيرات والوصفات | `products`, `product_categories`, `product_attributes`, `product_variants`, `product_recipes` | نعم | نعم | نعم | نعم | لا | `project` | `T-RBAC-04` |
| 5 | `catalog.manage` | إنشاء وتعديل المنتجات والتصنيفات والمتغيرات والباركود | `products`, `product_categories`, `product_attributes`, `product_variants`, `product_recipes` | نعم | نعم | لا | لا | لا | `project` | `T-RBAC-04` |
| 6 | `customers.view` | عرض بيانات وكشوف العملاء | `customers`, `/api/customers/*/statement` | نعم | نعم | نعم | نعم | لا | `project` | `T-RBAC-05` |
| 7 | `customers.manage` | إنشاء وتعديل بيانات العملاء | `customers` | نعم | نعم | لا | نعم | لا | `project` | `T-RBAC-05` |
| 8 | `orders.view` | عرض الطلبيات والفواتير والدفعات والمرتجعات والمواعيد والصيانة | `orders`, `order_items`, `invoices`, `payments`, `sales_returns`, `appointments`, `repair_tickets` | نعم | نعم | نعم | نعم | لا | `branch` | `T-RBAC-06` |
| 9 | `orders.create` | إنشاء طلبية بيع جديدة | `orders`, `order_items` | نعم | نعم | لا | نعم | لا | `branch` | `T-RBAC-06` |
| 10 | `orders.manage` | تعديل حالة الطلبيات والمواعيد وتذاكر الصيانة | `orders`, `order_items`, `appointments`, `repair_tickets`, `repair_ticket_parts` | نعم | نعم | لا | لا | لا | `branch` | `T-RBAC-06` |
| 11 | `orders.refund` | تنفيذ مرتجع مبيعات | `sales_returns` (`RPC-only`) | نعم | نعم | نعم | لا | لا | `branch` | `T-RBAC-07` |
| 12 | `invoices.create` *(مفصولة عن التحصيل)* | إصدار فاتورة مبيعات | `invoices` (`INSERT`) | نعم | نعم | نعم | لا | لا | `branch` | `T-RBAC-08` |
| 13 | `payments.collect` *(مفصولة عن الفوترة)* | تسجيل تحصيل دفعة من عميل | `payments` (`INSERT`) | نعم | نعم | نعم | لا | لا | `branch` | `T-RBAC-08` |
| 14 | `inventory.view` | عرض أرصدة وحركات المخزون والتحويلات والجرد | `inventory_items`, `inventory_movements`, `variant_stock_movements`, `warehouse_stock_balances`, `stock_transfers`, `inventory_audit_sessions` | نعم | نعم | نعم | نعم | لا | `warehouse` | `T-RBAC-09` |
| 15 | `inventory.edit_catalog` | تعديل البيانات الوصفية لصنف المخزون دون الكمية | `inventory_items` (الكمية محمية بـ ACL) | نعم | نعم | لا | لا | لا | `project` | `T-RBAC-09` |
| 16 | `inventory.receive` *(مفصولة عن الإتلاف)* | استلام مشتريات وإدخال كمية للمخزون | `purchase_invoices` / حركة `purchase_in` (`RPC-only`) | نعم | نعم | لا | لا | لا | `warehouse` | `T-RBAC-10` |
| 17 | `inventory.adjust` | إجراء تسوية مخزنية يدوية موثقة | `POST /api/inventory/:id/adjust` (`RPC-only`) | نعم | نعم | لا | لا | لا | `warehouse` | `T-RBAC-10` |
| 18 | `inventory.dispose` *(مفصولة عن الاستلام)* | إتلاف مخزون تالف/منتهي الصلاحية | `POST /api/inventory/:id/dispose` (`RPC-only`) | نعم | لا | لا | لا | لا | `warehouse` | `T-RBAC-10` |
| 19 | `transfers.create` | إنشاء مسودة تحويل بين مخزنين | `stock_transfers`, `stock_transfer_items` | نعم | نعم | لا | لا | لا | `warehouse` | `T-RBAC-11` |
| 20 | `transfers.approve` | اعتماد تحويل مخزني (Maker-Checker) | `POST /api/transfers/:id/approve` (`RPC-only`) | نعم | نعم | لا | لا | لا | `warehouse` | `T-RBAC-11` |
| 21 | `audit.count` *(مفصولة عن الاعتماد)* | فتح جلسة جرد وإدخال كميات العدّ | `inventory_audit_sessions`, `inventory_audit_lines` | نعم | نعم | لا | لا | لا | `warehouse` | `T-RBAC-12` |
| 22 | `audit.approve` *(مفصولة عن العدّ)* | اعتماد فروقات الكميات فقط (Maker-Checker؛ دون تقييم/ترحيل مالي) | `approve_stock_audit_quantities_atomic` (`RPC-only`) | نعم | لا | نعم | لا | لا | `warehouse` | `T-RBAC-12` |
| 23 | `procurement.view` | عرض الموردين وفواتير ومرتجعات وسلف المشتريات | `suppliers`, `purchases`, `purchase_invoices`, `supplier_returns`, `supplier_advances` | نعم | نعم | نعم | لا | لا | `project` | `T-RBAC-13` |
| 24 | `procurement.manage_suppliers` | إنشاء وتعديل بيانات الموردين | `suppliers` | نعم | نعم | لا | لا | لا | `project` | `T-RBAC-13` |
| 25 | `procurement.return` | تسجيل مرتجع لمورد | `supplier_returns` (`RPC-only`) | نعم | نعم | نعم | لا | لا | `warehouse` | `T-RBAC-13` |
| 26 | `logistics.view` | عرض شركات التوصيل وكشوفها وتسوياتها | `logistics_partners`, `courier_settlements` | نعم | نعم | نعم | لا | لا | `project` | `T-RBAC-14` |
| 27 | `logistics.manage_partners` *(مفصولة)* | إنشاء وتعديل شركات التوصيل | `logistics_partners` | نعم | نعم | لا | لا | لا | `project` | `T-RBAC-14` |
| 28 | `logistics.settle` *(مفصولة عن الإنشاء)* | تنفيذ تسوية مالية مع شركة توصيل | `courier_settlements` (`RPC-only`) | نعم | لا | نعم | لا | لا | `project` | `T-RBAC-14` |
| 29 | `reports.finance` | عرض التقارير المالية ودفتر الأستاذ وميزان المراجعة | `financial_ledger`, `journal_batches`, `chart_of_accounts`, `expenses`, `balance_items` | نعم | لا | نعم | لا | لا | `project` | `T-RBAC-15` |
| 30 | `expenses.create` | تسجيل مصروف تشغيلي | `expenses` (`INSERT`) | نعم | نعم | نعم | لا | لا | `branch` | `T-RBAC-15` |
| 31 | `journal.post` | ترحيل دفعة قيود محاسبية أو تحويل خزينة | `post_journal_batch_atomic`, `balance_items`, `/api/treasury/transfer` | نعم | لا | نعم | لا | لا | `project` | `T-RBAC-16` |
| 32 | `journal.reverse` | إنشاء قيد عكسي لدفعة مرحّلة | `reverse_journal_batch_atomic` (`RPC-only`) | نعم | لا | نعم | لا | لا | `project` | `T-RBAC-16` |
| 33 | `coa.manage` *(Owner-Only)* | إنشاء وتعديل حسابات دليل الحسابات | `chart_of_accounts` (`INSERT`/`UPDATE`) | نعم | لا | لا | لا | لا | `project` | `T-RBAC-16` |
| 34 | `payroll.view` | عرض الموظفين والسلف والرواتب | `employees`, `employee_advances`, `salary_payments` | نعم | لا | نعم | لا | لا | `project` | `T-RBAC-17` |
| 35 | `payroll.manage` *(Owner-Only)* | إدارة الموظفين وصرف السلف والرواتب | `employees`, `employee_advances`, `salary_payments` (`RPC-only`) | نعم | لا | لا | لا | لا | `project` | `T-RBAC-17` |
| 36 | `marketing.view` *(مفصولة عن الإدارة)* | عرض الحملات التسويقية والكوبونات | `marketing_campaigns`, `coupons` | نعم | نعم | لا | لا | لا | `project` | `T-RBAC-18` |
| 37 | `marketing.manage` *(مفصولة عن العرض)* | إنشاء وتعديل الحملات التسويقية والكوبونات | `marketing_campaigns`, `coupons` | نعم | نعم | لا | لا | لا | `project` | `T-RBAC-18` |
| 38 | `pos.sell` *(مفصولة)* | تنفيذ عمليات البيع في POS وإدارة سلال البائع المعلقة | `pos_shifts` (SELECT), `pos_held_carts`, `/api/pos/checkout` | نعم | نعم | لا | نعم | لا | `branch` | `T-RBAC-19` |
| 39 | `pos.shift.open` *(مفصولة)* | فتح وردية كاشير جديدة للمستخدم نفسه | `pos_shifts` (`INSERT` مع `opened_by = auth.uid()`) | نعم | نعم | لا | نعم | لا | `branch` | `T-RBAC-19` |
| 40 | `pos.shift.close_own` *(مفصولة)* | إغلاق وردية المستخدم نفسه فقط | `POST /api/pos/shifts/:id/close` (`RPC-only`) | نعم | نعم | لا | نعم | لا | `branch` | `T-RBAC-19` |
| 41 | `pos.shift.close_any` *(مفصولة)* | إغلاق وردية أي كاشير وإدارة سلال الغير المعلقة | `POST /api/pos/shifts/:id/close`, `pos_held_carts` | نعم | نعم | لا | لا | لا | `branch` | `T-RBAC-19` |
| 42 | `pos.discount` *(مفصولة)* | تطبيق خصم على سلة POS ضمن سقف `pos.discount_max_pct` | `POST /api/pos/checkout` | نعم | نعم | لا | لا | لا | `branch` | `T-RBAC-20` |
| 43 | `pos.exchange` *(مفصولة)* | تنفيذ عملية استبدال عبر POS | `POST /api/pos/exchange` (`RPC-only`) | نعم | نعم | لا | لا | لا | `branch` | `T-RBAC-20` |

**القيد الرقمي الملحق (غير محسوب ضمن الصلاحيات البوليانية الـ 43):**
- `pos.discount_max_pct`: رقم صحيح/عشري ضمن `[0..100]` يُخزَّن في `permissions_json` ويُطبَّق فقط عند تفعيل `pos.discount`. الافتراضي: `100` لـ `owner`، `15` لـ `manager`، `0` لـ `accountant` و`staff` ما لم يخصّصه المالك.

---

## 4. مصفوفة إسقاط السياسات الـ 32 القديمة واستبدالها بـ 128 سياسة RLS في `Migration 019`

### 4.1 السياسات الـ 32 الواسعة القديمة (`FOR ALL`) الواجب إسقاطها صراحةً

| المصدر | العدد | الجداول والسياسات المسقطة (`DROP POLICY IF EXISTS`) |
| :--- | :-: | :--- |
| `002_rls_and_functions.sql` | 12 | `suppliers_tenant_isolation`, `inventory_items_tenant_isolation`, `products_tenant_isolation`, `product_recipes_tenant_isolation`, `customers_tenant_isolation`, `orders_tenant_isolation`, `order_items_tenant_isolation`, `inventory_movements_tenant_isolation`, `invoices_tenant_isolation`, `payments_tenant_isolation`, `financial_ledger_tenant_isolation`, `marketing_campaigns_tenant_isolation` |
| `005_complete_schema_and_atomic_sync.sql` | 5 | `project_settings_tenant_isolation`, `purchases_tenant_isolation`, `expenses_tenant_isolation`, `sales_returns_tenant_isolation`, `balance_items_tenant_isolation` |
| `011_phase10_12_persistence_and_rls.sql` | 7 | `logistics_partners_tenant_isolation`, `courier_settlements_tenant_isolation`, `purchase_invoices_tenant_isolation`, `employees_tenant_isolation`, `employee_advances_tenant_isolation`, `salary_payments_tenant_isolation`, `coupons_tenant_isolation` |
| `016_pro_variants_and_categories_engine.sql` | 4 | `product_categories_tenant_policy`, `product_attributes_tenant_policy`, `product_variants_tenant_policy`, `variant_stock_movements_tenant_policy` |
| `017_pro_appointments_engine.sql` | 2 | `appointment_settings_tenant_isolation`, `appointments_tenant_isolation` |
| `018_pro_repairs_warranty_engine.sql` | 2 | `repair_tickets_tenant_isolation`, `repair_ticket_parts_tenant_isolation` |
| **الإجمالي** | **32** | **صفر سياسات `FOR ALL` متبقية لأعضاء المشروع بعد `Migration 019`** |

### 4.2 الجداول الحساسة التسعة (`RPC-only` للكتابة — 36 سياسة بديلة)

تُنشأ 4 سياسات لكل جدول (`_sel_rbac`, `_ins_deny`, `_upd_deny`, `_del_deny`) لـ `authenticated` بحيث تكون `INSERT`/`UPDATE`/`DELETE` مقفلة بـ `FALSE`:

| الجدول | `SELECT` | `INSERT` / `UPDATE` / `DELETE` |
| :--- | :--- | :--- |
| `financial_ledger` | `reports.finance` | `FALSE` (`RPC-only`) |
| `inventory_movements` | `inventory.view` | `FALSE` (`RPC-only`) |
| `variant_stock_movements` | `inventory.view` | `FALSE` (`RPC-only`) |
| `courier_settlements` | `logistics.view` | `FALSE` (`RPC-only`) |
| `purchases` | `procurement.view` | `FALSE` (`RPC-only`) |
| `purchase_invoices` | `procurement.view` | `FALSE` (`RPC-only`) |
| `sales_returns` | `orders.view` | `FALSE` (`RPC-only`) |
| `employee_advances` | `payroll.view` | `FALSE` (`RPC-only`) |
| `salary_payments` | `payroll.view` | `FALSE` (`RPC-only`) |

### 4.3 الجداول التشغيلية الـ 23 الأخرى (92 سياسة بديلة)

تُنشأ 4 سياسات لكل جدول (`_sel_rbac`, `_ins_rbac`, `_upd_rbac`, `_del_rbac`) مع تطابق `USING` و`WITH CHECK` في `UPDATE`:

| الجدول | `SELECT` | `INSERT` | `UPDATE` | `DELETE` |
| :--- | :--- | :--- | :--- | :--- |
| `suppliers` | `procurement.view` | `procurement.manage_suppliers` | `procurement.manage_suppliers` | `DENY` |
| `inventory_items` | `inventory.view` | `inventory.edit_catalog` | `inventory.edit_catalog` (+ ACL عمودي يستثني `qty`) | `DENY` |
| `products` | `catalog.view` | `catalog.manage` | `catalog.manage` | `OWNER` |
| `product_recipes` | `catalog.view` | `catalog.manage` | `catalog.manage` | `catalog.manage` |
| `product_categories` | `catalog.view` | `catalog.manage` | `catalog.manage` | `OWNER` |
| `product_attributes` | `catalog.view` | `catalog.manage` | `catalog.manage` | `OWNER` |
| `product_variants` | `catalog.view` | `catalog.manage` | `catalog.manage` (+ ACL عمودي يستثني `stock_qty`) | `DENY` |
| `customers` | `customers.view` | `customers.manage` | `customers.manage` | `OWNER` |
| `orders` | `orders.view` | `orders.create` | `orders.manage` | `DENY` |
| `order_items` | `orders.view` | `orders.create` | `orders.manage` | `DENY` |
| `invoices` | `orders.view` | `invoices.create` | `OWNER` | `DENY` |
| `payments` | `orders.view` | `payments.collect` | `DENY` | `DENY` |
| `marketing_campaigns` | `marketing.view` | `marketing.manage` | `marketing.manage` | `OWNER` |
| `coupons` | `marketing.view` | `marketing.manage` | `marketing.manage` | `OWNER` |
| `project_settings` | `MEMBER` (`is_project_member`) | `settings.manage` | `settings.manage` | `DENY` |
| `expenses` | `reports.finance` | `expenses.create` | `OWNER` | `DENY` |
| `balance_items` | `reports.finance` | `journal.post` | `journal.post` | `DENY` |
| `logistics_partners` | `logistics.view` | `logistics.manage_partners` | `logistics.manage_partners` | `DENY` |
| `employees` | `payroll.view` | `payroll.manage` | `payroll.manage` | `DENY` |
| `appointment_settings` | `MEMBER` (`is_project_member`) | `settings.manage` | `settings.manage` | `DENY` |
| `appointments` | `orders.view` | `orders.manage` | `orders.manage` | `OWNER` |
| `repair_tickets` | `orders.view` | `orders.manage` | `orders.manage` | `DENY` |
| `repair_ticket_parts` | `orders.view` | `orders.manage` | `orders.manage` | `DENY` |

---

## 5. تصميم الدوال الأمنية وصلاحيات `EXECUTE` (`REVOKE FROM PUBLIC`)

تُطبَّق قاعدة `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated;` قبل أي `GRANT` في `Migration 019`:

| الدالة | الأمان | `PUBLIC` | `anon` | `authenticated` | `service_role` | ملاحظات العقد |
| :--- | :--- | :-: | :-: | :-: | :-: | :--- |
| `public.default_permissions_for_role(TEXT)` | `INVOKER`, `IMMUTABLE` | `REVOKE` | `REVOKE` | `REVOKE` | `GRANT` | ترجع القالب الافتراضي لـ `manager` / `accountant` / `staff` |
| `public._has_project_permission_for_user(UUID, TEXT, UUID)` | `DEFINER`, `STABLE` | `REVOKE` | `REVOKE` | `REVOKE` | `GRANT` | داخلية للـ RPCs فقط؛ تمنع فحص صلاحيات الغير من `authenticated` |
| `public.has_project_permission(UUID, TEXT)` | `DEFINER`, `STABLE` | `REVOKE` | `REVOKE` | `GRANT` | `GRANT` | معاملان فقط؛ تقرأ `(SELECT auth.uid())` حصراً لسياسات RLS |
| `public.update_member_permissions_atomic(UUID, UUID, UUID, JSONB)` | `DEFINER` | `REVOKE` | `REVOKE` | `REVOKE` | `GRANT` | تتحقق أن `p_actor_user_id` هو `owner_id` وتمنع تعديل عضو دوره `owner` |
| `public.guard_legacy_same_project_refs()` | `DEFINER` | `REVOKE` | `REVOKE` | `REVOKE` | `REVOKE` | دالة Trigger فقط لحماية `customers.referred_by` و`product_variants.product_id` ضمن نفس `project_id` |

**المفاتيح المركّبة متعددة المستأجرين في `Migration 019`:**
- `uq_suppliers_project_id_id` على `suppliers(project_id, id)`
- `uq_purchase_invoices_project_id_id` على `purchase_invoices(project_id, id)`
- `uq_purchase_invoices_proj_sup_id` على `purchase_invoices(project_id, supplier_id, id)`
- `uq_inventory_items_project_id_id` على `inventory_items(project_id, id)`
- `uq_product_variants_project_id_id` على `product_variants(project_id, id)`
- `uq_customers_project_id_id` على `customers(project_id, id)`
- `uq_products_project_id_id` على `products(project_id, id)`

---

## 6. حماية أعمدة الكميات وبوابة الانتقال الإلزامية (`LEGACY-QTY-MIGRATION-01`)

### 6.1 آلية ACL العمودية (صفر اعتماد على GUC)
- سحب `UPDATE` الجدولي أولاً عن `PUBLIC, anon, authenticated, service_role` لكل من `inventory_items` و`product_variants`.
- منح `UPDATE` عمودياً للأعمدة الوصفية الآمنة فقط (مع استبعاد `inventory_items.qty` و`product_variants.stock_qty` ومفاتيح `project_id`/`id`).
- تعديل الكميات يتم حصراً من RPCs مخزنية مخصّصة (`SECURITY DEFINER`)، ولا يُستخدم `request.jwt.claim.role` أو أي Custom GUC كشرط تفويض.

### 6.2 بوابة الإغلاق الإلزامية قبل تفعيل ACL في `STEP 78` / `STEP 80A`
وفق القسم `14.1-A` (الحاجب #1) وعقد `LEGACY-QTY-MIGRATION-01`:
1. استخراج الجسمين الفعليين الكاملين لـ `public.save_tenant_snapshot_atomic(UUID, JSONB)` (من `010`) و`public.save_tenant_variants_atomic(UUID, JSONB)` (من `016`) دون تعديل `001–018`.
2. إعداد نسختَي `CREATE OR REPLACE FUNCTION` كاملتين داخل `Migration 019` تحفظان الحقول الوصفية فقط وتستبعدان كتابة `inventory_items.qty` و`product_variants.stock_qty` في `INSERT`/`ON CONFLICT` دون تصفير الكمية عند غياب الحقل، مع الحفاظ الكامل على التواقيع والأقفال وعزل المستأجرين وسلوك الحذف.
3. تعديل `server/storage.js` لإخراج حقول الكمية من payloads اللقطة الوصفية، وتنفيذ مصالحة تاريخية (`opening_balance + SUM(accepted_movement_deltas) = canonical_on_hand`).
4. اجتياز اختبارات القبول **`T-LEGACY-QTY-01..06`** على PostgreSQL قبل تفعيل ACL في أي بيئة مستخدمة.

---

## 7. معايير القبول ومصفوفة الاختبارات المرجعية

| المجموعة | النطاق | الحالة الحالية عند `STEP 77` |
| :--- | :--- | :--- |
| `npm test` (المحلي) | ثبات خط الأساس (`109/109 PASS`) وصفر ملفات كود/SQL معدّلة | يُتحقَّق منه فوراً بعد إنشاء هذه الوثيقة |
| `T-RBAC-01..20` | التحقق السلوكي للصلاحيات الـ 43 والقيد `pos.discount_max_pct` (تنفّذ في `STEP 79`–`80C`) | `NOT RUN` |
| `T-FN-01..05` | التحقق الحي على PostgreSQL من `REVOKE FROM PUBLIC` وعزل `has_project_permission` عن `_has_project_permission_for_user` | `NOT RUN` (يتطلب قاعدة اختبار PG معزولة) |
| `T-LEGACY-QTY-01..06` | التحقق من منع كتابة الكميات عبر RPCs اللقطة القديمة والمصالحة القبلية/البعدية | `NOT RUN` (شرط إلزامي قبل تفعيل ACL في `STEP 78`) |

---

## 8. خطة التراجع (`Rollback`) لـ `STEP 77`
- نظراً لكون `STEP 77` خطوة تصميم وتوثيق فقط (`Design Only`) بدون أي تعديل في الكود أو SQL، يقتصر التراجع الكامل على حذف الملف `docs/PRO_RBAC_DESIGN_SPEC.md`.
