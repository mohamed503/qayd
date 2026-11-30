# MIGRATION_LIVE_STATE_REPORT.md — تقرير تدقيق الترحيلات والحالة الحية (المرحلة 2 — الخطوة 2.2 و2.3b)

**تاريخ التدقيق:** 2026-11-30  
**بيئة الفحص المتصلة عبر `.env`:** مشروع Supabase اختباري فارغ (`Staging / Test Project` — `uoldktcudjqfocqnobvd`، `Postgres 17`، منطقة `eu-central-1`)  
**آخر تحديث:** بعد إنشاء حاوية التخزين `product-images` وتطبيق `001`–`003` وتحديد عوائق إكمال `004`–`023` واكتشاف قيود صلاحيات `Postgres 17` على `Staging`

---

## 1. مقارنة السجل المحلي بقاعدة Staging الحية (Live Drift Summary)

| البند | الحالة المصنفة | الدليل المباشر |
|---|---|---|
| السجل المحلي (`supabase/migrations/`) | **Verified in code** | `23 / 23` ملفاً (`001`–`023`)، بصمات `SHA-256` وأحجامها محققة في [SYSTEM_CONTEXT_MAP.md](file:///d:/مشاريع/qayd0.0.0.1/qayd0.0.0.1/SYSTEM_CONTEXT_MAP.md) و[LIVE_DIAGNOSTICS_REPORT.json](file:///d:/مشاريع/qayd0.0.0.1/qayd0.0.0.1/LIVE_DIAGNOSTICS_REPORT.json). |
| اتصال Supabase REST (`service_role`) | **Verified in staging (read-only)** | `HTTP 200` (`1456 ms` في آخر فحص) — بيانات الاعتماد صالحة والاتصال فعّال. |
| حاوية التخزين `product-images` | **Verified in staging — PASS (`200`)** | أُنشئت كحاوية عامة (`public: true`، حد `5 MB`، صيغ `png/jpeg/webp/gif`) واجتازت فحص `diagnose:live` (`PASS`). |
| الترحيلات المطبقة على Staging حتى الآن | **Verified in staging (`3 / 23`)** | `supabase_migrations.schema_migrations`: طُبّقت `001_initial_schema` (`20261130183419`)، `002_rls_and_functions` (`20261130183803`)، `003_indexes_and_atomic_rpc` (`20261130183837`)؛ وُجدت `18` جدولاً أساسياً (`rowsecurity = true`) و`4` دوال (`002`–`003`). |
| الترحيلات المتبقية (`004`–`023`) | **Blocked (توقف صريح عند `004`)** | 1) أداة `supabase_mcp` `apply_migration` أُلغيت تلقائياً من عميل IDE خلال `0.2 s` عند أول عبارة مصنفة كحذف/تعديل مدمّر في `004` (`DELETE FROM`).<br>2) `psql.exe` فشل على المضيف المباشر `db.uoldktcudjqfocqnobvd.supabase.co` لأنه يملك سجل `AAAA` (IPv6) فقط دون IPv4 (`Name or service not known`)، وعبر Session Pooler (`aws-1-eu-central-1.pooler.supabase.com:5432`) فشل بمصادقة كلمة المرور `FATAL: password authentication failed for user "postgres"` لكلمة المرور الموجودة في `.env`. |
| **اكتشاف حرج في Postgres 17 (`role_table_grants` / `pg_default_acl`)** | **Verified in staging — FAIL (`403 Permission Denied`)** | أعاد `diagnose:live` الخطأ `Permission Denied (403)` عند فحص `projects`, `products`, `orders`, `invoices` بمفتاح `service_role`. أظهر استعلام `information_schema.role_table_grants` و`pg_default_acl` أن الجداول المنشأة عبر دور `postgres` لا تمنح `SELECT/INSERT/UPDATE/DELETE` لـ `service_role` أو `authenticated` أو `anon` افتراضياً (تقتصر على `Dxtm`: `TRUNCATE/REFERENCES/TRIGGER/MAINTAIN`). |
| وجود جداول SaaS (`16`) والمراحل (`016`–`023`) وRPCs (`3` + `12`) | **Verified in staging — FAIL** | مفقودة لأن `004`–`023` لم تُطبّق بعد (بالإضافة إلى `403` على جداول `001` الأساسية عبر REST). |
| اختبارات RLS السلوكية (`Tenant A vs Tenant B`) والتكامل الحي | **Blocked** | تنتظر إكمال تطبيق `004`–`023` ومنح صلاحيات الجداول (`GRANT`) المناسبة لـ `service_role`/`authenticated`. |

**النتيجة:** تم إنشاء حاوية `product-images` وتطبيق **`001`–`003`** على Staging بنجاح، وتوقفت **`004`–`023`** لأسباب صلاحيات/بروتوكول موثّقة أعلاه. **يُمنع إنشاء أي Migration جديدة (`024`) قبل إكمال تطبيق `004`–`023` ومعالجة صلاحيات `service_role` في Staging وإتمام `test:rls-live` و`test:supabase-live`.**

---

## 2. جرد الترحيلات الـ 23 وبصماتها (`001`–`023`)

| الإصدار | الملف | الحجم (B) | SHA-256 (أول 16 خانة) | الحالة في Staging |
|---|---|---:|---|---|
| `001` | `001_initial_schema.sql` | 13494 | `cdea310f416857da...` | **مطبق (`20261130183419`)** — لكن ينقصه `GRANT` لـ `service_role`/`authenticated` عبر REST (أعاد 403) |
| `002` | `002_rls_and_functions.sql` | 5416 | `4d5e2078191ef1c2...` | **مطبق (`20261130183803`)** |
| `003` | `003_indexes_and_atomic_rpc.sql` | 9320 | `7dd67ea818dc7201...` | **مطبق (`20261130183837`)** |
| `004` | `004_transactional_snapshot_rpc.sql` | 5805 | `71a9cd45c2363bd9...` | **Blocked** (تأكيد MCP أُلغي تلقائياً خلال 0.2s + تعذر اتصال `psql`) |
| `005` | `005_complete_schema_and_atomic_sync.sql` | 42400 | `ec2b2665ec768d59...` | **غير مطبق** (ينتظر 004) |
| `006` | `006_security_hardening_rpc_rls_atomic_reset.sql` | 43825 | `5d1aa79e59113f54...` | **غير مطبق** |
| `007` | `007_tenant_isolation_upsert_hardening.sql` | 34763 | `2edb413ad972334e...` | **غير مطبق** |
| `008` | `008_speed_tier_s_indexes.sql` | 2176 | `f5fb885284059c22...` | **غير مطبق** |
| `009` | `009_phase7_query_indexes.sql` | 1580 | `9475ec4536edacf0...` | **غير مطبق** |
| `010` | `010_audit_hardening_and_perf.sql` | 48985 | `ee131f66360131b1...` | **غير مطبق** |
| `011` | `011_phase10_12_persistence_and_rls.sql` | 26810 | `4abbb8e643176f0a...` | **غير مطبق** |
| `012` | `012_saas_plans_metering_and_manual_payments.sql` | 6000 | `26f8de392023d71d...` | **غير مطبق** |
| `013` | `013_step58a_saas_persistence_and_scoped_idempotency.sql` | 8266 | `2607826daf1158d0...` | **غير مطبق** |
| `014` | `014_step60_fix_saas_rpc_and_diagnostics.sql` | 7299 | `e625ea1c57607a61...` | **غير مطبق** |
| `015` | `015_step60_7_atomic_complete_system_state.sql` | 14481 | `1b0e4de972ee6fda...` | **غير مطبق** |
| `016` | `016_pro_variants_and_categories_engine.sql` | 14304 | `25b8d7538c73bcce...` | **غير مطبق** |
| `017` | `017_pro_appointments_engine.sql` | 11969 | `b4f0a10b942ebc77...` | **غير مطبق** |
| `018` | `018_pro_repairs_warranty_engine.sql` | 11528 | `a5c85be2cf89132e...` | **غير مطبق** |
| `019` | `019_granular_rbac_permissions.sql` | 61730 | `f0278059c435cee6...` | **غير مطبق** |
| `020` | `020_coa_journal_batches_and_statements.sql` | 28658 | `be73bf51c90f3240...` | **غير مطبق** |
| `021` | `021_multi_branch_warehouse_and_transfers.sql` | 18741 | `19706775b30af860...` | **غير مطبق** |
| `022` | `022_stock_audit_sessions.sql` | 22531 | `3d326db4a82179bf...` | **غير مطبق** |
| `023` | `023_pos_shifts_and_held_carts.sql` | 7690 | `a25addd750265c1d...` | **غير مطبق** |

---

## 3. التدقيق المصدري لدوال RPC والـ Views والـ RLS والـ Storage Buckets (`Verified in code`)

### 3.1 فحص دوال RPC والأمان (`SECURITY DEFINER` / `search_path` / `GRANT`)
| الدالة (آخر تعريف) | الملف | العائد (`RETURNS`) | `SECURITY DEFINER` | `search_path` | الصلاحيات (`REVOKE`/`GRANT`) | الملاحظة |
|---|---|---|---|---|---|---|
| `save_tenant_snapshot_atomic` | `019` | `JSONB` | `TRUE` | `public` | `service_role` فقط | تحرس بـ `assert_service_role_caller` وقفل `pg_advisory_xact_lock` |
| `save_tenant_phase11_12_atomic` | `011` | `JSONB` | `TRUE` | `public` | `service_role` فقط | منفصلة عن معاملة `save_tenant_snapshot_atomic` (هدف توحيد مستقبلي بعد Staging) |
| `save_tenant_variants_atomic` | `019` | `JSONB` | `TRUE` | `public` | `service_role` فقط | **ثغرة SQL:** لا تحتوي `DELETE ... NOT (id = ANY(...))` لـ `product_categories`/`product_attributes`/`product_variants` |
| `save_tenant_appointments_atomic` | `017` | `JSONB` | `TRUE` | `public` | `service_role` فقط | تحتوي `DELETE ... NOT (id = ANY(v_ids))` لـ `appointments` |
| `save_tenant_repairs_atomic` | `018` | `JSONB` | `TRUE` | `public` | `service_role` فقط | تحتوي `DELETE ... NOT (id = ANY(v_ticket_ids))` لـ `repair_tickets` |
| `save_complete_system_state_atomic` | `015` | `JSONB` | `TRUE` | `public` | `service_role` فقط | موحدة لجميع جداول SaaS الثمانية |
| `save_saas_system_state_atomic` | `014` | `JSONB` | `TRUE` | `public` | `service_role` فقط | محفوظة للتوافق الخلفي |
| `save_system_state_atomic` | `011` | `JSONB` | `TRUE` | `public` | `service_role` فقط | محفوظة للتوافق الخلفي |
| `deliver_order_atomic` | `010` | `JSONB` | `TRUE` | `public` | `authenticated`, `service_role` | تتحقق من `is_project_member(p_project_id)` داخلياً |
| `apply_inventory_movement_atomic`, `apply_variant_movement_atomic`, `update_member_permissions_atomic` | `019` | `JSONB` | `TRUE` | `public` | `service_role` فقط | تتحقق من الصلاحيات و`assert_service_role_caller` |
| `seed_default_coa_for_project`, `post_journal_batch_atomic`, `reverse_journal_batch_atomic` | `020` | `JSONB` | `TRUE` | `public` | `service_role` فقط | تتحقق من `_has_project_permission_for_user` |
| `start_inventory_audit_counting_atomic`, `submit_inventory_audit_review_atomic`, `approve_stock_audit_quantities_atomic` | `022` | `JSONB` | `TRUE` | `public` | `service_role` فقط | تتحقق من صلاحيات الجرد والـ SoD |
| `consume_password_reset_token_atomic`, `release_password_reset_token_atomic` | `006` | `TABLE` / `BOOLEAN` | `TRUE` | `public` | `service_role` فقط | محصورة بـ `service_role` |
| `is_project_member`, `is_project_owner`, `is_platform_admin`, `has_active_subscription` | `010` | `BOOLEAN` | `TRUE` | `public` | دوال مساعدة للـ RLS | تعمل بـ `SET search_path = public` |
| `has_project_permission` | `019` | `BOOLEAN` | `TRUE` | `public` | `authenticated`, `service_role` | تتحقق من الصلاحية الحبيبية في `019` |
| `is_valid_uuid`, `legacy_id_to_uuid` | `005` | `BOOLEAN` / `UUID` | `FALSE` | **غير مضبوط (`null`)** | دوال مساعدة نقية | يُستحسن إضافة `SET search_path = public` في ترقية لاحقة |

### 3.2 فحص RLS عبر الجداول الـ 59 والـ Views وStorage Buckets
1. **الجداول (`59 / 59`):** جميع الجداول الـ 59 عبر `001`–`023` مفعّل عليها `ENABLE ROW LEVEL SECURITY` ومغطاة بسياسات عزل (`project_id` / `owner_id` / `platform_admins` / `has_project_permission` أو حظر الكتابة المباشرة مثل `password_reset_tokens`, `journal_batches`, `pos_shifts`).
2. **الـ Views (`1`):** `public.products_public_storefront` (`010_audit_hardening_and_perf.sql:281-303`) ممنوحة لـ `anon` و`authenticated` دون `security_invoker = true` (لتمكين قراءة المتجر العام لـ `products` النشطة بدون `unit_cost_lyd`). ينبغي التحقق حياً في Staging بعد تطبيق `010` أن `anon` لا يستطيع قراءة `products` مباشرة بل فقط الأعمدة العامة عبر `products_public_storefront` عند التصفية بـ `project_id`.
3. **Storage Buckets (`product-images`):** تم إنشاء حاوية `product-images` حياً على Staging (`public: true`، حد `5 MB`) واجتازت فحص `diagnose:live` (`PASS`). لا يوجد تعريف لها داخل `001`–`023`.
4. **تغطية `scripts/live-diagnostics.js`:** تم توسيعه في الخطوة 2.3a ليغطي جداول `016`–`023` (`22` جدولاً) ودوالها (`12` RPC) وفحص حاوية `product-images`.

---

## 4. خطة إكمال التثبيت والاختبار الحي على Staging (الخطوة التالية المطلوبة)

بسبب إلغاء تأكيدات `supabase_mcp` تلقائياً خلال `0.2 s` عند أول ترحيل يحوي `DELETE`/`DROP` (`004`)، وبسبب اقتصار `db.uoldktcudjqfocqnobvd.supabase.co` على IPv6 ورفض كلمة مرور `.env` عبر Session Pooler (`aws-1-eu-central-1.pooler.supabase.com:5432`)، يُنصح بأحد المسارين الآتيين:

1. **الخيار الأسرع (عبر `psql.exe` المحلي — متوفر على `PostgreSQL 16`):**
   - تحديث `DATABASE_URL` في `.env` برابط **Session Pooler (IPv4)** الصحيح من لوحة Supabase (`Connect -> Session Pooler`) وكلمة المرور الصحيحة لقاعدة البيانات، ليقوم الوكيل فوراً بتطبيق `004`–`023` بالترتيب عبر `psql.exe` والتحقق من `supabase_migrations.schema_migrations`.
2. **أو الخيار اليدوي (عبر Supabase SQL Editor):**
   - تنفيذ الترحيلات **`004` إلى `023`** بالترتيب داخل **Supabase SQL Editor** على مشروع Staging، بالإضافة إلى التحقق من منح صلاحيات `Data API` / `GRANT` لجداول `public` لدور `service_role` (و`authenticated` وفق RLS) لمعالجة `403 Permission Denied` المرصودة في `Postgres 17`.
3. بعد إتمام `004`–`023` ومنح صلاحيات `service_role`، يعيد الوكيل تشغيل:
   - `npm.cmd run diagnose:live` (`PASS` على `16/16` + `22/22` + `3/3` + `12/12` + `product-images`)
   - `test:rls-live` و`test:supabase-live` على Staging (`uoldktcudjqfocqnobvd`)
4. بعد إثبات تطبيق `001`–`023` حياً، التخطيط لترقية SQL `024` (توحيد معاملة `saveTenantState` + `DELETE` في `save_tenant_variants_atomic` + `state_version`/`tenant_commit_log` + ضمان `GRANT` الصريحة لـ Postgres 17).
