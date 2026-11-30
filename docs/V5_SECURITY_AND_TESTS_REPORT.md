# تقرير الأمان والاختبارات — الإصدار الخامس (v5 Security & Supabase Readiness)

## 1. الثغرات الأمنية التي أُغلقت

### P0 — أمان دوال PostgreSQL RPC (`006_security_hardening_rpc_rls_atomic_reset.sql`)
- سحب صلاحية `EXECUTE` من `PUBLIC` و`anon` و`authenticated` ومنحها لدور `service_role` فقط على الدوال:
  - `public.save_tenant_snapshot_atomic(UUID, JSONB)`
  - `public.consume_password_reset_token_atomic(TEXT, TEXT)`
  - `public.release_password_reset_token_atomic(UUID)`
  - `public.save_system_state_atomic(JSONB, JSONB, JSONB)`
  - `public.assert_service_role_caller(TEXT)`
- إضافة تحقق دفاعي داخلي (`assert_service_role_caller`) داخل كل دالة يفحص `request.jwt.claim.role` و`current_user` ويرفض أي مستدعٍ غير `service_role`.
- إضافة تحقق ملكية/عضوية داخل `save_tenant_snapshot_atomic` يمنع تعديل مشروع مستخدم آخر أو تغيير `owner_id` لمشروع قائم.

### P0 — منع ترقية الصلاحيات وعزل RLS (`006` + `src/core/supabase-auth.js` + `server/index.js`)
- **`user_profiles`:** استبدال سياسة `user_profiles_update_self` + سحب `UPDATE` على `role`, `default_project_id`, `email` + إضافة Trigger `trg_guard_user_profile_sensitive_columns` + منع `INSERT`/`DELETE` من العملاء.
- **`platform_admins`:** إضافة سياسات صريحة تمنع `INSERT`/`UPDATE`/`DELETE` من أي عميل.
- **`project_members`:** قصر `INSERT`/`UPDATE`/`DELETE` على مالك المشروع (`is_project_owner(project_id)`) ولأدوار الموظفين فقط (`manager`, `staff`, `accountant`).
- **`projects`:** إضافة Trigger `trg_guard_project_owner_immutable` يمنع العميل من تغيير `owner_id`.
- **منطق الخادم (`src/core/supabase-auth.js`):** دور `admin` يُمنح حصراً من وجود سجل في `public.platform_admins` (تم إبطال أي اعتماد على `user_profiles.role` وحده لمنح دور المدير)، ومسار `PATCH /api/auth/profile` يقبل تعديل `name` فقط ويرفض `role`/`default_project_id`/`email` برمز `403`.

### P1 — استعادة كلمة المرور الذرية وتناسق التسجيل
- استبدال خطوتَي `GET` ثم `PATCH` في `resetPassword()` بدالة SQL ذرية `consume_password_reset_token_atomic` (`UPDATE ... WHERE used_at IS NULL AND expires_at > NOW() RETURNING`) تمنع استخدام الرمز مرتين حتى عند وصول طلبين متزامنين (`Promise.all`).
- إضافة دالة التعويض `release_password_reset_token_atomic` لتحرير الرمز تلقائياً إذا فشل تحديث كلمة المرور في GoTrue بسبب خطأ عابر.
- إضافة Rate Limiting مخصص على `/api/auth/forgot-password` و`/api/auth/reset-password` (HTTP `429`) مع إبقاء الرسالة موحّدة دون كشف وجود البريد.
- إضافة تعويض تلقائي (`rollbackUserRegistration`) في `register()` و`addProjectMember()` و`bootstrapAdmin()` و`server/index.js` بحيث لا تبقى أي حسابات نصف منشأة أو مشاريع/عضويات يتيمة عند فشل أي خطوة.

### P2 — جودة البيانات والتزامن
- حفظ حالة النظام (`subscriptions`, `subscription_payments`, `audit_logs`) في معاملة PostgreSQL ذرية واحدة عبر `save_system_state_atomic`.
- إضافة قفل كتابة لكل مشروع (`withTenantLock`) في `server/index.js` لمنع تضارب الكتابة بين جلسات متعددة لنفس المشروع.

---

## 2. جرد الجداول المقروءة والمكتوبة فعلياً (25 جدولاً)
- **جداول بيانات المشروع المقروءة في `loadTenantState` والمكتوبة ذرياً في `save_tenant_snapshot_atomic` (19 جدولاً):**
  `projects`, `project_settings`, `suppliers`, `inventory_items`, `purchases`, `products`, `product_recipes`, `customers`, `orders`, `order_items`, `inventory_movements`, `invoices`, `payments`, `sales_returns`, `expenses`, `balance_items`, `financial_ledger`, `marketing_campaigns`, `audit_logs`.
- **جداول حالة النظام المقروءة في `loadSystemState` والمكتوبة ذرياً في `save_system_state_atomic` (3 جداول):**
  `subscriptions`, `subscription_payments`, `audit_logs (project_id IS NULL)`.
- **جداول المصادقة والصلاحيات واستعادة كلمة المرور (4 جداول):**
  `user_profiles`, `project_members`, `platform_admins`, `password_reset_tokens` (مع `auth.users` في Supabase GoTrue).

---

## 3. نتائج اختبارات صلاحيات المستخدم العادي والمدير (من `tests/v5_security_and_hardening.test.js`)

| الاختبار السلوكي | النتيجة الفعلية |
|---|---|
| استدعاء `save_tenant_snapshot_atomic` بدون صلاحيات (`PUBLIC`) | مرفوض `403` ✅ |
| استدعاء `save_tenant_snapshot_atomic` بمفتاح `anon` | مرفوض `403` ✅ |
| استدعاء `save_tenant_snapshot_atomic` بمستخدم مسجل عادي (`authenticated`) | مرفوض `403` ✅ |
| محاولة تعديل مشروع مستخدم آخر بـ `ownerId` مختلف | مرفوض `403` ✅ |
| الحفظ بمفتاح `service_role` لصاحب المشروع الفعلي | ناجح `200` ✅ |
| محاولة المستخدم العادي تعديل `role` إلى `admin` (مباشرة عبر REST أو عبر `/api/auth/profile`) | مرفوض `403` ✅ |
| تلاعب مباشر بـ `user_profiles.role = 'admin'` دون سجل في `platform_admins` ثم طلب `/api/admin/dashboard` | مرفوض `403` ✅ |
| محاولة تغيير `default_project_id` أو `email` عبر `/api/auth/profile` | مرفوض `403` ✅ |
| تعديل `name` فقط عبر `/api/auth/profile` | ناجح `200` ✅ |
| محاولة إضافة عضوية لمشروع آخر في `project_members` أو إدراج في `platform_admins` أو تغيير `projects.owner_id` | مرفوض `403` ✅ |
| دخول مدير المنصة الحقيقي (المسجل في `platform_admins`) إلى `/api/admin/dashboard` | ناجح `200` ✅ |
| طلبان متزامنان (`Promise.all`) بنفس رمز الاستعادة + فشل GoTrue المؤقت + Rate Limit | نجاح طلب واحد `200` وفشل الثاني `400` + تحرير الرمز عند خطأ GoTrue + حظر `429` ✅ |
| فشل `register()` في منتصف العملية (عند إدراج `project_members`) | تنظيف كامل: `0` مستخدم/مشروع/ملف يتيم ✅ |
| التحقق من عدم تسرب `SUPABASE_SERVICE_ROLE_KEY` في `frontend/index.html` و`dist/` وجميع استجابات API | صفر تسريب ✅ |

---

## 4. توضيح صريح: ما اختُبر محلياً مقابل Supabase الحقيقي

- **تم تشغيله ونجح محلياً (13 / 13 اختباراً، 0 فشل):**
  - `npm test` (يشمل `platform.test.js`, `integration_e2e.test.js`, `v3_behavioral_integration.test.js`, `v4_complete_behavioral.test.js`, `v5_security_and_hardening.test.js`).
  - `npm run build:standalone` (بناء `dist/mashroui-min-beiti-v2.html` بنجاح).
  - اختبار SMTP حقيقي عبر TCP محلي (`node:net`).
  - اختبارات الأمان الـ 11 عبر خادم عقد محلي يطبّق سياسات `Migration 006`.
- **لم يُشغّل على Supabase/PostgreSQL سحابي حيّ (بسبب عدم وجود إنترنت أو محرك PostgreSQL في بيئة التنفيذ المعزولة):**
  - تم تجهيز اختبار التكامل الحقيقي الكامل في `tests/live_supabase_integration.test.js` مع الأمر `npm run test:supabase-live` (يتخطى نفسه صراحةً بـ `SKIP` عند غياب متغيرات البيئة الحية).
  - **لا تُعلن الجاهزية التجارية** إلا بعد تنفيذ الترحيلات `001` حتى `006` على مشروع Supabase حقيقي وتشغيل `npm run test:supabase-live` بنجاح.
