# LIVE_DIAGNOSTICS_REPORT.md — تقرير التشخيص الحي الآمن (Read-Only)

- **تاريخ التنفيذ:** 2026-11-30T18:49:30.866Z (Africa/Tripoli)
- **إصدار التطبيق:** 5.0.0
- **بيئة التشغيل:** Node v24.22.0 | npm 11.19.1 | win32/x64
- **وضع الأداة:** `read-only` (لا تعدّل ولا تحذف أي بيانات في قاعدة البيانات)
- **المدة الإجمالية:** 54141 ms

## ملخص الحالات

| PASS | FAIL | WARNING | NOT TESTED | NOT VERIFIABLE | SKIPPED |
| :---: | :---: | :---: | :---: | :---: | :---: |
| **5** | **4** | **2** | **4** | **4** | **0** |

## نتائج الفحوص التفصيلية

| المعرّف | القسم | الفحص | الحالة | التصنيف | الزمن (ms) | السبب / الدليل المختصر |
| :--- | :--- | :--- | :---: | :--- | :---: | :--- |
| `local_env_config` | 1. الإعدادات المحلية | اكتمال متغيرات البيئة المحلية (دون كشف القيم) | **WARNING** | SMTP Optional Missing | 6 | إعدادات SMTP غير مهيأة (تُستخدم لاستعادة كلمة المرور عبر البريد) — SUPABASE_URL: مهيأ (https://***redacted***.supabase.co) / SUPABASE_ANON_KEY: مهيأ [مخفي] / SUPABASE_SERVICE_ROLE_KEY: مهيأ [مخفي] / GEMINI_API_KEY: غير مهيأ / SMTP: غير مهيأ (اختياري للاستعادة) / NODE_ENV: development / STORAGE_MODE: auto |
| `local_migrations_files` | 1. الإعدادات المحلية | سلامة ملفات الترحيل المحلية (001–023) — لا تثبت التطبيق على السحابة | **PASS** | PASS | 1 | عدد الملفات المحلية: 23/23 / آخر ملف: 023_pos_shifts_and_held_carts.sql |
| `supabase_connection` | 2. اتصال Supabase | الوصول إلى Supabase REST API والتحقق من بيانات الاعتماد (service_role) | **PASS** | PASS | 1456 | Host: https://***redacted***.supabase.co / HTTP: 200 / OpenAPI: متاح |
| `supabase_migrations` | 3. الترحيلات (001–023) | التحقق الدقيق من سجل الترحيلات في Supabase بالاسم والإصدار (001–023) | **NOT VERIFIABLE** | NOT VERIFIABLE | 612 | PostgREST لا يعرض مخطط supabase_migrations افتراضياً — لا يمكن استنتاج التطبيق من وجود ملفات SQL المحلية — HTTP 406 عند محاولة قراءة supabase_migrations.schema_migrations |
| `supabase_saas_tables` | 4. الجداول والبنية | وجود جداول SaaS الثمانية وأعمدتها (شاملة الإلغاء وidempotency) + الجداول الأساسية (limit=0) | **FAIL** | Table Missing | 10186 | جداول مفقودة: saas_plans (Migration 012)، manual_payment_requests (Migration 012)، tenant_usage_metrics (Migration 012)، activation_vouchers (Migration 011)، platform_announcements (Migration 011)، project_settings (Core)، user_profiles (Core) — أعمدة مفقودة (Migration ناقصة): subscriptions (Migration 001+012)، subscription_payments (Migration 001+012)، audit_logs (Migration 001) — أخطاء أخرى: projects: Permission Denied (403) / products: Permission Denied (403) / orders: Permission Denied (403) / invoices: Permission Denied (403) — تم التحقق بنجاح (صفر صفوف مقروءة): 0/16 جدول |
| `supabase_extended_tables_016_023` | 4. الجداول والبنية | وجود جداول المراحل الاحترافية (016–023) بالاسم (limit=0) | **FAIL** | Table Missing | 33516 | جداول مفقودة (22): product_categories، product_attributes، product_variants، variant_stock_movements، appointment_settings، appointments، repair_tickets، repair_ticket_parts، chart_of_accounts، journal_batches، supplier_returns، supplier_advances، branches، warehouses، warehouse_stock_balances، stock_transfers، stock_transfer_items، inventory_audit_sessions، inventory_audit_lines، pos_shifts، pos_shift_cash_events، pos_held_carts — موجودة=0/22 |
| `supabase_rpc_check` | 5. دوال RPC | وجود save_complete_system_state_atomic ودوال RPC الذرية وعدم انكشافها لـ anon (Read-Only OpenAPI) | **FAIL** | Migration Missing | 1028 | دوال RPC غير موجودة في Schema Cache: save_complete_system_state_atomic، save_tenant_snapshot_atomic، save_tenant_phase11_12_atomic — فحص OpenAPI (بدون تنفيذ كتابي): موجودة=0/3 / مكشوفة لـ anon=0 |
| `supabase_extended_rpcs_016_023` | 5. دوال RPC | وجود دوال RPC للمراحل (016–022) وعدم انكشافها لـ anon (Read-Only OpenAPI) | **FAIL** | Migration Missing | 1 | دوال مفقودة (12): save_tenant_variants_atomic، save_tenant_appointments_atomic، save_tenant_repairs_atomic، update_member_permissions_atomic، apply_inventory_movement_atomic، apply_variant_movement_atomic، seed_default_coa_for_project، post_journal_batch_atomic، reverse_journal_batch_atomic، start_inventory_audit_counting_atomic، submit_inventory_audit_review_atomic، approve_stock_audit_quantities_atomic — موجودة=0/12 / مكشوفة لـ anon=0 |
| `supabase_storage_buckets` | 5b. حاويات التخزين (Storage) | التحقق القرائي من حاوية صور المنتجات (product-images) | **PASS** | PASS | 2022 | Bucket: product-images / HTTP: 200 |
| `supabase_rls_enabled` | 6. RLS وعزل المستأجرين | 6.1 التحقق من تفعيل RLS على الجداول الحساسة (pg_tables.rowsecurity) | **NOT VERIFIABLE** | NOT VERIFIABLE | 0 | PostgREST لا يكشف كتالوج pg_tables عبر REST API — لا يمكن إثبات تفعيل RLS دون استعلام SQL مباشر — يتطلب التحقق عبر Supabase SQL Editor (استعلام pg_tables المرفق في نهاية التقرير) |
| `supabase_rls_policies` | 6. RLS وعزل المستأجرين | 6.2 التحقق من وجود سياسات RLS المطلوبة على الجداول الحساسة (pg_policies) | **NOT VERIFIABLE** | NOT VERIFIABLE | 0 | PostgREST لا يكشف كتالوج pg_policies عبر REST API — لا يمكن استنتاج وجود السياسات من استجابة فارغة — يتطلب التحقق عبر Supabase SQL Editor (استعلام pg_policies المرفق في نهاية التقرير) |
| `supabase_rls_role_privileges` | 6. RLS وعزل المستأجرين | 6.3 التحقق من صلاحيات الأدوار (anon / authenticated / service_role) | **NOT VERIFIABLE** | NOT VERIFIABLE | 0 | تعذر قراءة مستند OpenAPI بدور anon للتحقق من انكشاف الدوال والجداول — HTTP 401 |
| `supabase_rls_anon` | 6. RLS وعزل المستأجرين | 6.4 اختبار سلوك الوصول غير المصادق عليه (anon) مع التحقق من وجود بيانات فعلية | **WARNING** | Insufficient Test Data | 4602 | بعض الجداول فارغة ولا يمكن إثبات حجب RLS عليها عبر anon وحده: manual_payment_requests، tenant_usage_metrics — مثبت=3 / فارغ/غير قابل للتحقق=2 |
| `supabase_rls_tenant_isolation` | 6. RLS وعزل المستأجرين | 6.5 اختبار عزل المستأجرين السلوكي (Tenant A vs Tenant B) | **NOT TESTED** | NOT TESTED | 0 | أداة التشخيص تعمل بوضع Read-Only افتراضياً ولا تنشئ حسابات اختبار على الإنتاج — يلزم تشغيل الاختبار السلوكي على بيئة اختبار مخصصة — الأمر المخصص (على بيئة الاختبار فقط): RUN_LIVE_RLS_ISOLATION_TESTS=1 ALLOW_STAGING_WRITE_TESTS=YES_NON_PRODUCTION npm run test:rls-live |
| `supabase_rls_cross_tenant_protection` | 6. RLS وعزل المستأجرين | 6.6 اختبار منع الوصول والتعديل غير المصرح به لبيانات المشاريع الأخرى (SELECT/INSERT/UPDATE/DELETE/RPC) | **NOT TESTED** | NOT TESTED | 0 | يتطلب مستخدمَين مصادق عليهما (Tenant A وTenant B) وعمليات قراءة وكتابة وحذف — لا يُنفّذ في وضع Read-Only — يُختبر عبر tests/live_rls_tenant_isolation.test.js على بيئة اختبار مخصصة فقط |
| `gemini_live_check` | 7. مزود الذكاء الاصطناعي (Gemini) | اختبار اتصال حي صغير بمزود Gemini API | **NOT TESTED** | NOT TESTED | 0 | GEMINI_API_KEY غير مهيأ أو قيمة افتراضية — المحرك التحليلي المحلي يعمل كبديل تلقائي — Provider: gemini / Model: gemini-2.5-flash / Local Fallback: متاح |
| `app_self_check_health` | 8. فحص التطبيق والخادم | بدء الخادم وفحص /api/health وعدم تسريب أسرار أو ادعاء اتصال غير متحقق | **PASS** | PASS | 75 | HTTP 200 / version=5.0.0 / aiState=unconfigured / aiCloudConnected=false / secretsLeaked=false |
| `storage_mode_status` | 9. حالة التخزين | حالة طبقة التخزين الفعّالة (Supabase / Local Disk) | **PASS** | PASS | 1 | Active Mode: supabase-postgres / Unified System RPC: save_complete_system_state_atomic / Local data/: يُنشأ عند التشغيل |
| `browser_e2e_status` | 10. اختبارات المتصفح (Selenium) | جاهزية وحالة اختبار المتصفح الموحّد (Selenium 4+ — 11 سيناريو) | **NOT TESTED** | NOT TESTED | 1 | أداة التشخيص تعمل بوضع Read-Only السريع ولا تُطلق متصفحاً — نفّذ npm run test:e2e على جهازك — browser_e2e.py: موجود / requirements.txt: موجود / الأداة الموحدة: Selenium 4+ |

## حالة الترحيلات التفصيلية (001–023)

- **001 NOT VERIFIABLE** — `001_initial_schema.sql` · `cdea310f4168...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **002 NOT VERIFIABLE** — `002_rls_and_functions.sql` · `4d5e2078191e...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **003 NOT VERIFIABLE** — `003_indexes_and_atomic_rpc.sql` · `7dd67ea818dc...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **004 NOT VERIFIABLE** — `004_transactional_snapshot_rpc.sql` · `71a9cd45c236...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **005 NOT VERIFIABLE** — `005_complete_schema_and_atomic_sync.sql` · `ec2b2665ec76...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **006 NOT VERIFIABLE** — `006_security_hardening_rpc_rls_atomic_reset.sql` · `5d1aa79e5911...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **007 NOT VERIFIABLE** — `007_tenant_isolation_upsert_hardening.sql` · `2edb413ad972...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **008 NOT VERIFIABLE** — `008_speed_tier_s_indexes.sql` · `f5fb88528405...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **009 NOT VERIFIABLE** — `009_phase7_query_indexes.sql` · `9475ec4536ed...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **010 NOT VERIFIABLE** — `010_audit_hardening_and_perf.sql` · `ee131f663601...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **011 NOT VERIFIABLE** — `011_phase10_12_persistence_and_rls.sql` · `38b1f6d5401e...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **012 NOT VERIFIABLE** — `012_saas_plans_metering_and_manual_payments.sql` · `26f8de392023...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **013 NOT VERIFIABLE** — `013_step58a_saas_persistence_and_scoped_idempotency.sql` · `2607826daf11...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **014 NOT VERIFIABLE** — `014_step60_fix_saas_rpc_and_diagnostics.sql` · `e625ea1c5760...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **015 NOT VERIFIABLE** — `015_step60_7_atomic_complete_system_state.sql` · `1b0e4de972ee...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **016 NOT VERIFIABLE** — `016_pro_variants_and_categories_engine.sql` · `25b8d7538c73...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **017 NOT VERIFIABLE** — `017_pro_appointments_engine.sql` · `b4f0a10b942e...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **018 NOT VERIFIABLE** — `018_pro_repairs_warranty_engine.sql` · `a5c85be2cf89...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **019 NOT VERIFIABLE** — `019_granular_rbac_permissions.sql` · `f0278059c435...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **020 NOT VERIFIABLE** — `020_coa_journal_batches_and_statements.sql` · `be73bf51c90f...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **021 NOT VERIFIABLE** — `021_multi_branch_warehouse_and_transfers.sql` · `19706775b30a...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **022 NOT VERIFIABLE** — `022_stock_audit_sessions.sql` · `3d326db4a821...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)
- **023 NOT VERIFIABLE** — `023_pos_shifts_and_held_carts.sql` · `a25addd75026...` (تعذر الوصول إلى supabase_migrations.schema_migrations عبر PostgREST)

## ملخص المشاكل حسب الأولوية (P0 / P1 / P2 / P3)

### P0
- **[FAIL] وجود جداول SaaS الثمانية وأعمدتها (شاملة الإلغاء وidempotency) + الجداول الأساسية (limit=0)** (`Table Missing`): جداول مفقودة: saas_plans (Migration 012)، manual_payment_requests (Migration 012)، tenant_usage_metrics (Migration 012)، activation_vouchers (Migration 011)، platform_announcements (Migration 011)، project_settings (Core)، user_profiles (Core) — أعمدة مفقودة (Migration ناقصة): subscriptions (Migration 001+012)، subscription_payments (Migration 001+012)، audit_logs (Migration 001) — أخطاء أخرى: projects: Permission Denied (403) | products: Permission Denied (403) | orders: Permission Denied (403) | invoices: Permission Denied (403)
- **[FAIL] وجود save_complete_system_state_atomic ودوال RPC الذرية وعدم انكشافها لـ anon (Read-Only OpenAPI)** (`Migration Missing`): دوال RPC غير موجودة في Schema Cache: save_complete_system_state_atomic، save_tenant_snapshot_atomic، save_tenant_phase11_12_atomic

### P1
- **[FAIL] وجود جداول المراحل الاحترافية (016–023) بالاسم (limit=0)** (`Table Missing`): جداول مفقودة (22): product_categories، product_attributes، product_variants، variant_stock_movements، appointment_settings، appointments، repair_tickets، repair_ticket_parts، chart_of_accounts، journal_batches، supplier_returns، supplier_advances، branches، warehouses، warehouse_stock_balances، stock_transfers، stock_transfer_items، inventory_audit_sessions، inventory_audit_lines، pos_shifts، pos_shift_cash_events، pos_held_carts
- **[FAIL] وجود دوال RPC للمراحل (016–022) وعدم انكشافها لـ anon (Read-Only OpenAPI)** (`Migration Missing`): دوال مفقودة (12): save_tenant_variants_atomic، save_tenant_appointments_atomic، save_tenant_repairs_atomic، update_member_permissions_atomic، apply_inventory_movement_atomic، apply_variant_movement_atomic، seed_default_coa_for_project، post_journal_batch_atomic، reverse_journal_batch_atomic، start_inventory_audit_counting_atomic، submit_inventory_audit_review_atomic، approve_stock_audit_quantities_atomic
- **[WARNING] 6.4 اختبار سلوك الوصول غير المصادق عليه (anon) مع التحقق من وجود بيانات فعلية** (`Insufficient Test Data`): بعض الجداول فارغة ولا يمكن إثبات حجب RLS عليها عبر anon وحده: manual_payment_requests، tenant_usage_metrics

### P2
- **[WARNING] اكتمال متغيرات البيئة المحلية (دون كشف القيم)** (`SMTP Optional Missing`): إعدادات SMTP غير مهيأة (تُستخدم لاستعادة كلمة المرور عبر البريد)

## ما لم يتم اختباره أو التحقق منه

- **[NOT VERIFIABLE] التحقق الدقيق من سجل الترحيلات في Supabase بالاسم والإصدار (001–023):** PostgREST لا يعرض مخطط supabase_migrations افتراضياً — لا يمكن استنتاج التطبيق من وجود ملفات SQL المحلية
- **[NOT VERIFIABLE] 6.1 التحقق من تفعيل RLS على الجداول الحساسة (pg_tables.rowsecurity):** PostgREST لا يكشف كتالوج pg_tables عبر REST API — لا يمكن إثبات تفعيل RLS دون استعلام SQL مباشر
- **[NOT VERIFIABLE] 6.2 التحقق من وجود سياسات RLS المطلوبة على الجداول الحساسة (pg_policies):** PostgREST لا يكشف كتالوج pg_policies عبر REST API — لا يمكن استنتاج وجود السياسات من استجابة فارغة
- **[NOT VERIFIABLE] 6.3 التحقق من صلاحيات الأدوار (anon / authenticated / service_role):** تعذر قراءة مستند OpenAPI بدور anon للتحقق من انكشاف الدوال والجداول
- **[NOT TESTED] 6.5 اختبار عزل المستأجرين السلوكي (Tenant A vs Tenant B):** أداة التشخيص تعمل بوضع Read-Only افتراضياً ولا تنشئ حسابات اختبار على الإنتاج — يلزم تشغيل الاختبار السلوكي على بيئة اختبار مخصصة
- **[NOT TESTED] 6.6 اختبار منع الوصول والتعديل غير المصرح به لبيانات المشاريع الأخرى (SELECT/INSERT/UPDATE/DELETE/RPC):** يتطلب مستخدمَين مصادق عليهما (Tenant A وTenant B) وعمليات قراءة وكتابة وحذف — لا يُنفّذ في وضع Read-Only
- **[NOT TESTED] اختبار اتصال حي صغير بمزود Gemini API:** GEMINI_API_KEY غير مهيأ أو قيمة افتراضية — المحرك التحليلي المحلي يعمل كبديل تلقائي
- **[NOT TESTED] جاهزية وحالة اختبار المتصفح الموحّد (Selenium 4+ — 11 سيناريو):** أداة التشخيص تعمل بوضع Read-Only السريع ولا تُطلق متصفحاً — نفّذ npm run test:e2e على جهازك

## ما يحتاج إلى إجراء يدوي

- **التحقق الدقيق من سجل الترحيلات في Supabase بالاسم والإصدار (001–023):** افتح Supabase SQL Editor ونفّذ استعلام التحقق من supabase_migrations.schema_migrations المرفق في نهاية التقرير.
- **وجود جداول SaaS الثمانية وأعمدتها (شاملة الإلغاء وidempotency) + الجداول الأساسية (limit=0):** طبّق الترحيلات الناقصة بالترتيب (001–023) في Supabase SQL Editor ثم أعد تشغيل npm run diagnose:live.
- **وجود جداول المراحل الاحترافية (016–023) بالاسم (limit=0):** طبّق الترحيلات 016 إلى 023 بالترتيب في Supabase SQL Editor ثم أعد الفحص.
- **وجود save_complete_system_state_atomic ودوال RPC الذرية وعدم انكشافها لـ anon (Read-Only OpenAPI):** تأكد من مراجعة وتطبيق Migration 015 (save_complete_system_state_atomic) في Supabase SQL Editor ومن سحب EXECUTE عن anon/authenticated.
- **وجود دوال RPC للمراحل (016–022) وعدم انكشافها لـ anon (Read-Only OpenAPI):** تأكد من تطبيق الترحيلات 016–022 على Staging.
- **6.1 التحقق من تفعيل RLS على الجداول الحساسة (pg_tables.rowsecurity):** نفّذ استعلام التحقق من rowsecurity في Supabase SQL Editor وتأكد أن جميع الجداول الحساسة تعيد rowsecurity = true.
- **6.2 التحقق من وجود سياسات RLS المطلوبة على الجداول الحساسة (pg_policies):** نفّذ استعلام pg_policies في Supabase SQL Editor للتحقق من وجود سياسات SELECT/INSERT/UPDATE/DELETE المعزولة بالمستأجر.
- **6.4 اختبار سلوك الوصول غير المصادق عليه (anon) مع التحقق من وجود بيانات فعلية:** شغّل اختبار العزل السلوكي npm run test:rls-live على بيئة اختبار تحتوي بيانات فعلية للتحقق من الجداول الفارغة.
- **6.5 اختبار عزل المستأجرين السلوكي (Tenant A vs Tenant B):** شغّل اختبار عزل المستأجرين السلوكي على مشروع Supabase تجريبي مخصص بعد الموافقة الصريحة، ولا تشغله على الإنتاج.
- **6.6 اختبار منع الوصول والتعديل غير المصرح به لبيانات المشاريع الأخرى (SELECT/INSERT/UPDATE/DELETE/RPC):** نفّذ npm run test:rls-live على بيئة الاختبار لإثبات حجب SELECT/INSERT/UPDATE/DELETE/RPC بين المشاريع.
- **جاهزية وحالة اختبار المتصفح الموحّد (Selenium 4+ — 11 سيناريو):** ثبّت المتطلبات عبر pip install -r requirements.txt ثم شغّل npm run test:e2e على جهازك.

## استعلامات التحقق القرائية الآمنة في Supabase SQL Editor (Read-Only)

```sql
-- 0) فحص سجل الترحيلات الحقيقي بالاسم والإصدار (001–023)
SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version;

-- 1) فحص وجود الجداول الإلزامية (قراءة فقط — آمن تماماً)
SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('saas_plans','manual_payment_requests','tenant_usage_metrics','subscriptions','subscription_payments','audit_logs','activation_vouchers','platform_announcements') ORDER BY table_name;

-- 2) فحص أعمدة الإلغاء وidempotency في subscriptions و subscription_payments
SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND ((table_name = 'subscriptions' AND column_name IN ('cancel_at_period_end','auto_renew','cancelled_at')) OR (table_name = 'subscription_payments' AND column_name = 'idempotency_key')) ORDER BY table_name, column_name;

-- 3) فحص وجود الدالة الذرية الموحدة save_complete_system_state_atomic (Migration 015) وحماية service_role
SELECT proname, pg_get_functiondef(oid) LIKE '%assert_service_role_caller(''save_complete_system_state_atomic'')%' AS migration_015_guarded, pg_get_functiondef(oid) LIKE '%pg_advisory_xact_lock%' AS has_advisory_lock FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'save_complete_system_state_atomic';

-- 4) فحص تفعيل RLS على جداول SaaS وعدد السياسات
SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled, (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies_count FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('saas_plans','manual_payment_requests','tenant_usage_metrics','subscriptions','subscription_payments','projects') ORDER BY c.relname;
```

> تنبيه أمان: هذا التقرير خالٍ تلقائياً من كلمات المرور ومفاتيح API وJWT وبيانات العملاء. لا تُرسل ملف `.env` أبداً.
