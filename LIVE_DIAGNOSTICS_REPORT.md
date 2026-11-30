# LIVE_DIAGNOSTICS_REPORT.md — تقرير التشخيص الحي الآمن (Read-Only)

- **تاريخ التنفيذ:** 2026-11-30T16:31:24.912Z (Africa/Tripoli)
- **إصدار التطبيق:** 5.0.0
- **بيئة التشغيل:** Node v24.22.0 | npm 11.19.1 | win32/x64
- **وضع الأداة:** `read-only` (لا تعدّل ولا تحذف أي بيانات في قاعدة البيانات)
- **المدة الإجمالية:** 400 ms

## ملخص الحالات

| PASS | FAIL | WARNING | NOT TESTED | NOT VERIFIABLE | SKIPPED |
| :---: | :---: | :---: | :---: | :---: | :---: |
| **2** | **0** | **2** | **12** | **0** | **0** |

## نتائج الفحوص التفصيلية

| المعرّف | القسم | الفحص | الحالة | التصنيف | الزمن (ms) | السبب / الدليل المختصر |
| :--- | :--- | :--- | :---: | :--- | :---: | :--- |
| `local_env_config` | 1. الإعدادات المحلية | اكتمال متغيرات البيئة المحلية (دون كشف القيم) | **WARNING** | Supabase Unconfigured | 1 | متغيرات Supabase غير مهيأة محلياً — لن تُنفّذ الفحوص الحية على Supabase — SUPABASE_URL: غير مهيأ/غير صالح / SUPABASE_ANON_KEY: غير مهيأ / SUPABASE_SERVICE_ROLE_KEY: غير مهيأ / GEMINI_API_KEY: غير مهيأ / SMTP: غير مهيأ (اختياري للاستعادة) / NODE_ENV: development / STORAGE_MODE: auto |
| `local_migrations_files` | 1. الإعدادات المحلية | سلامة ملفات الترحيل المحلية (001–015) — لا تثبت التطبيق على السحابة | **PASS** | PASS | 1 | عدد الملفات المحلية: 23 / آخر ملف: 023_pos_shifts_and_held_carts.sql |
| `supabase_connection` | 2. اتصال Supabase | الوصول إلى Supabase REST API والتحقق من بيانات الاعتماد | **NOT TESTED** | NOT TESTED | 0 | متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية — لم يُرسل أي طلب خارجي |
| `supabase_migrations` | 3. الترحيلات (001–015) | التحقق الدقيق من تطبيق كل ترحيل بالاسم والإصدار (001–015) في Supabase | **NOT TESTED** | NOT TESTED | 0 | متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية — لم يُرسل أي طلب خارجي |
| `supabase_saas_tables` | 4. الجداول والبنية | التحقق من جداول وأعمدة SaaS الثمانية والجداول الأساسية (Read-Only) | **NOT TESTED** | NOT TESTED | 0 | متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية — لم يُرسل أي طلب خارجي |
| `supabase_rpc_check` | 5. دوال RPC | التحقق الآمن من وجود وصلاحيات save_complete_system_state_atomic | **NOT TESTED** | NOT TESTED | 0 | متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية — لم يُرسل أي طلب خارجي |
| `supabase_rls_enabled` | 6. RLS وعزل المستأجرين | 6.1 التحقق من تفعيل RLS على الجداول الحساسة | **NOT TESTED** | NOT TESTED | 0 | متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية — لم يُرسل أي طلب خارجي |
| `supabase_rls_policies` | 6. RLS وعزل المستأجرين | 6.2 التحقق من وجود سياسات RLS المطلوبة | **NOT TESTED** | NOT TESTED | 0 | متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية — لم يُرسل أي طلب خارجي |
| `supabase_rls_role_privileges` | 6. RLS وعزل المستأجرين | 6.3 التحقق من صلاحيات الأدوار (anon / authenticated / service_role) | **NOT TESTED** | NOT TESTED | 0 | متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية — لم يُرسل أي طلب خارجي |
| `supabase_rls_anon` | 6. RLS وعزل المستأجرين | 6.4 اختبار سلوك الوصول غير المصادق عليه (anon) مع التحقق من وجود بيانات فعلية | **NOT TESTED** | NOT TESTED | 0 | متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية — لم يُرسل أي طلب خارجي |
| `supabase_rls_tenant_isolation` | 6. RLS وعزل المستأجرين | 6.5 اختبار عزل المستأجرين السلوكي (Tenant A vs Tenant B) | **NOT TESTED** | NOT TESTED | 0 | متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية — لم يُرسل أي طلب خارجي |
| `supabase_rls_cross_tenant_protection` | 6. RLS وعزل المستأجرين | 6.6 اختبار منع الوصول/التعديل غير المصرح به لبيانات المشاريع الأخرى (SELECT/INSERT/UPDATE/DELETE/RPC) | **NOT TESTED** | NOT TESTED | 0 | متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية — لم يُرسل أي طلب خارجي |
| `gemini_live_check` | 7. مزود الذكاء الاصطناعي (Gemini) | اختبار اتصال حي صغير بمزود Gemini API | **NOT TESTED** | NOT TESTED | 0 | GEMINI_API_KEY غير مهيأ أو قيمة افتراضية — المحرك التحليلي المحلي يعمل كبديل تلقائي — Provider: gemini / Model: gemini-2.5-flash / Local Fallback: متاح |
| `app_self_check_health` | 8. فحص التطبيق والخادم | بدء الخادم وفحص /api/health وعدم تسريب أسرار أو ادعاء اتصال غير متحقق | **PASS** | PASS | 41 | HTTP 200 / version=5.0.0 / aiState=unconfigured / aiCloudConnected=false / secretsLeaked=false |
| `storage_mode_status` | 9. حالة التخزين | حالة طبقة التخزين الفعّالة (Supabase / Local Disk) | **WARNING** | Local Fallback Mode | 1 | يعمل الخادم محلياً على القرص (local-disk) لعدم ضبط متغيرات Supabase — Active Mode: local-disk / Unified System RPC: save_complete_system_state_atomic / Local data/: يُنشأ عند التشغيل |
| `browser_e2e_status` | 10. اختبارات المتصفح (Selenium) | جاهزية وحالة اختبار المتصفح الموحّد (Selenium 4+ — 11 سيناريو) | **NOT TESTED** | NOT TESTED | 1 | أداة التشخيص تعمل بوضع Read-Only السريع ولا تُطلق متصفحاً — نفّذ npm run test:e2e على جهازك — browser_e2e.py: موجود / requirements.txt: موجود / الأداة الموحدة: Selenium 4+ |

## حالة الترحيلات التفصيلية (001–015)

- **001 NOT TESTED** — `001_initial_schema.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **002 NOT TESTED** — `002_rls_and_functions.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **003 NOT TESTED** — `003_indexes_and_atomic_rpc.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **004 NOT TESTED** — `004_transactional_snapshot_rpc.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **005 NOT TESTED** — `005_complete_schema_and_atomic_sync.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **006 NOT TESTED** — `006_security_hardening_rpc_rls_atomic_reset.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **007 NOT TESTED** — `007_tenant_isolation_upsert_hardening.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **008 NOT TESTED** — `008_speed_tier_s_indexes.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **009 NOT TESTED** — `009_phase7_query_indexes.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **010 NOT TESTED** — `010_audit_hardening_and_perf.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **011 NOT TESTED** — `011_phase10_12_persistence_and_rls.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **012 NOT TESTED** — `012_saas_plans_metering_and_manual_payments.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **013 NOT TESTED** — `013_step58a_saas_persistence_and_scoped_idempotency.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **014 NOT TESTED** — `014_step60_fix_saas_rpc_and_diagnostics.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **015 NOT TESTED** — `015_step60_7_atomic_complete_system_state.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **016 NOT TESTED** — `016_pro_variants_and_categories_engine.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **017 NOT TESTED** — `017_pro_appointments_engine.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **018 NOT TESTED** — `018_pro_repairs_warranty_engine.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **019 NOT TESTED** — `019_granular_rbac_permissions.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **020 NOT TESTED** — `020_coa_journal_batches_and_statements.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **021 NOT TESTED** — `021_multi_branch_warehouse_and_transfers.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **022 NOT TESTED** — `022_stock_audit_sessions.sql` (لم يُنفّذ فحص سجل Supabase بعد)
- **023 NOT TESTED** — `023_pos_shifts_and_held_carts.sql` (لم يُنفّذ فحص سجل Supabase بعد)

## ملخص المشاكل حسب الأولوية (P0 / P1 / P2 / P3)

### P1
- **[WARNING] اكتمال متغيرات البيئة المحلية (دون كشف القيم)** (`Supabase Unconfigured`): متغيرات Supabase غير مهيأة محلياً — لن تُنفّذ الفحوص الحية على Supabase

### P2
- **[WARNING] حالة طبقة التخزين الفعّالة (Supabase / Local Disk)** (`Local Fallback Mode`): يعمل الخادم محلياً على القرص (local-disk) لعدم ضبط متغيرات Supabase

## ما لم يتم اختباره أو التحقق منه

- **[NOT TESTED] الوصول إلى Supabase REST API والتحقق من بيانات الاعتماد:** متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية
- **[NOT TESTED] التحقق الدقيق من تطبيق كل ترحيل بالاسم والإصدار (001–015) في Supabase:** متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية
- **[NOT TESTED] التحقق من جداول وأعمدة SaaS الثمانية والجداول الأساسية (Read-Only):** متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية
- **[NOT TESTED] التحقق الآمن من وجود وصلاحيات save_complete_system_state_atomic:** متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية
- **[NOT TESTED] 6.1 التحقق من تفعيل RLS على الجداول الحساسة:** متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية
- **[NOT TESTED] 6.2 التحقق من وجود سياسات RLS المطلوبة:** متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية
- **[NOT TESTED] 6.3 التحقق من صلاحيات الأدوار (anon / authenticated / service_role):** متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية
- **[NOT TESTED] 6.4 اختبار سلوك الوصول غير المصادق عليه (anon) مع التحقق من وجود بيانات فعلية:** متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية
- **[NOT TESTED] 6.5 اختبار عزل المستأجرين السلوكي (Tenant A vs Tenant B):** متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية
- **[NOT TESTED] 6.6 اختبار منع الوصول/التعديل غير المصرح به لبيانات المشاريع الأخرى (SELECT/INSERT/UPDATE/DELETE/RPC):** متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية
- **[NOT TESTED] اختبار اتصال حي صغير بمزود Gemini API:** GEMINI_API_KEY غير مهيأ أو قيمة افتراضية — المحرك التحليلي المحلي يعمل كبديل تلقائي
- **[NOT TESTED] جاهزية وحالة اختبار المتصفح الموحّد (Selenium 4+ — 11 سيناريو):** أداة التشخيص تعمل بوضع Read-Only السريع ولا تُطلق متصفحاً — نفّذ npm run test:e2e على جهازك

## ما يحتاج إلى إجراء يدوي

- **اكتمال متغيرات البيئة المحلية (دون كشف القيم):** أنشئ ملف .env من .env.example وضع مفاتيح مشروع Supabase ثم أعد تشغيل npm run diagnose:live.
- **جاهزية وحالة اختبار المتصفح الموحّد (Selenium 4+ — 11 سيناريو):** ثبّت المتطلبات عبر pip install -r requirements.txt ثم شغّل npm run test:e2e على جهازك.

## استعلامات التحقق القرائية الآمنة في Supabase SQL Editor (Read-Only)

```sql
-- 0) فحص سجل الترحيلات الحقيقي بالاسم والإصدار (001–015)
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
