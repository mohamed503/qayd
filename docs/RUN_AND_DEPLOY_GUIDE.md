# دليل التشغيل والنشر — منصة «مشروعي من بيتي» (النسخة الخامسة — الأمنية)

## أولاً: المتطلبات
- **Node.js 18+** (المشروع يعمل بدون أي حزم خارجية `npm install` بفضل استخدام واجهات Node.js القياسية: `http`, `crypto`, `net`, `tls`, `fetch`).
- حساب **Supabase** مجاني (أو قاعدة PostgreSQL 15+) لبيئة الإنتاج.
- خدمة بريد **SMTP** (مثل Brevo / Resend / Gmail App Password / Mailgun) لإرسال رموز استعادة كلمة المرور.

---

## ثانياً: التشغيل المحلي على Windows (CMD)

1. فك ضغط المشروع إلى مجلد مثل `C:\mashroui-min-beiti`.
2. افتح موجه الأوامر **CMD** ونفّذ:

```cmd
cd C:\mashroui-min-beiti
copy .env.example .env
npm test
```

3. لتشغيل الخادم والواجهة المترابطة محلياً (وضع القرص الدائم `local-disk`):

```cmd
set "PORT=3001"
set "NODE_ENV=development"
node server\index.js
```

4. افتح المتصفح على:
   - التطبيق الكامل المتصل بالخادم: `http://localhost:3001/`
   - فحص الصحة ووضع التخزين والمصادقة والبريد: `http://localhost:3001/api/health`

5. لبناء النسخة المستقلة (`dist/mashroui-min-beiti-v2.html`):

```cmd
npm run build:standalone
```

---

## ثالثاً: إعداد Supabase (قاعدة البيانات + RLS + المعاملة الذرية)

1. أنشئ مشروعاً جديداً على `https://supabase.com`.
2. افتح **SQL Editor** ونفّذ ملفات الترحيل بالترتيب الدقيق التالي:
   1. `supabase/migrations/001_initial_schema.sql`
   2. `supabase/migrations/002_rls_and_functions.sql`
   3. `supabase/migrations/003_indexes_and_atomic_rpc.sql`
   4. `supabase/migrations/004_transactional_snapshot_rpc.sql`
   5. `supabase/migrations/005_complete_schema_and_atomic_sync.sql`
   6. `supabase/migrations/006_security_hardening_rpc_rls_atomic_reset.sql` *(إلزامي: يسحب صلاحيات RPC من anon/authenticated ويحصّن RLS وuser_profiles والاستعادة الذرية)*
   7. `supabase/migrations/007_tenant_isolation_upsert_hardening.sql` *(إلزامي: تحصين عزل المستأجرين وفحص TENANT_ISOLATION_VIOLATION داخل RPC)*
   8. `supabase/migrations/008_speed_tier_s_indexes.sql` *(فهارس RLS والمفاتيح الأجنبية — Tier S)*
   9. `supabase/migrations/009_phase7_query_indexes.sql` *(فهارس استعلامات المنتجات وسجل التدقيق)*
   10. `supabase/migrations/010_audit_hardening_and_perf.sql` *(إصلاح deliver_order_atomic + InitPlan RLS + VIEW المتجر العام الآمن + advisory lock + قيود CHECK)*
   11. `supabase/migrations/011_phase10_12_persistence_and_rls.sql` *(جداول المراحل 10–12 + RLS InitPlan + RPC ذري)*
   12. `supabase/migrations/012_saas_plans_metering_and_manual_payments.sql` *(كتالوج الباقات القابل للتهيئة + التحقق من الدفع اليدوي + قياس تكلفة المستأجر + RLS)*
   13. `supabase/migrations/013_step58a_saas_persistence_and_scoped_idempotency.sql` *(عزل idempotency_key لكل مشروع + دالة save_saas_system_state_atomic الذرية)*
   14. `supabase/migrations/014_step60_fix_saas_rpc_and_diagnostics.sql` *(إلزامي — STEP 60: تصحيح استدعاء assert_service_role_caller داخل save_saas_system_state_atomic)*
3. تحقق من ظهور الدالة `public.save_tenant_snapshot_atomic` وجميع الجداول الـ 20+ في لوحة **Table Editor**.
4. من قائمة **Storage** أنشئ Bucket باسم `product-images` لحفظ صور المنتجات WebP.

---

## رابعاً: إعداد المصادقة (Supabase Auth) والصلاحيات

عند ضبط متغيرات `SUPABASE_URL` و`SUPABASE_ANON_KEY` و`SUPABASE_SERVICE_ROLE_KEY` في بيئة الخادم، يفعّل الخادم تلقائياً:
- `SupabasePersistenceAdapter` (تخزين وقراءة جميع الجداول الـ 19 مباشرة من PostgreSQL بدون قرص محلي).
- `SupabaseAuthAdapter` (المصادقة الفعلية عبر GoTrue REST API: `/auth/v1/admin/users`, `/auth/v1/token`, `/auth/v1/user`, `/auth/v1/logout`).

### خطوات تفعيل Supabase Auth:
1. من لوحة Supabase اذهب إلى **Authentication → Providers → Email** وتأكد من تفعيل مزوّد البريد الإلكتروني.
2. انسخ القيم من **Project Settings → API** إلى ملف `.env` (أو متغيرات الاستضافة):
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY` (**سري للخادم فقط — لا يوضع أبداً في المتصفح**)
3. لتهيئة أول مدير منصة (Platform Admin):
   - اضبط `INITIAL_ADMIN_EMAIL` و`INITIAL_ADMIN_PASSWORD` عند أول تشغيل، أو أضف معرّف المستخدم يدوياً في `public.platform_admins`:
     ```sql
     INSERT INTO public.platform_admins (user_id, role) VALUES ('USER_UUID_HERE', 'super_admin');
     ```
4. **الصلاحيات المدعومة:**
   - `owner`: مالك المشروع (وصول كامل لمشروعه + إضافة موظفين عبر `POST /api/project/members` + استيراد النسخ الاحتياطية).
   - `staff`: موظف داخل المشروع (الوصول التشغيلي لنفس المشروع فقط؛ ممنوع من استيراد النسخ الاحتياطية وإدارة الموظفين ولوحة إدارة المنصة).
   - `admin`: مدير المنصة (لوحة الاشتراكات `/api/admin/*`).

---

## خامساً: إعداد البريد الإلكتروني (SMTP) لاستعادة كلمة المرور

يعتمد المسار `POST /api/auth/forgot-password` على عميل SMTP الفعلي في `server/mailer.js` مع الضمانات الأمنية التالية:
- الرمز عشوائي بطول 256-bit ويُخزّن مشفّراً بـ `SHA-256` فقط (`password_reset_tokens.token_hash`).
- صلاحية محدودة (`RESET_TOKEN_TTL_MINUTES=15` افتراضياً) ومنع تام لإعادة الاستخدام (`used_at`).
- استجابة موحّدة دائماً لا تكشف إن كان البريد مسجلاً أم لا، ولا تعيد الرمز أبداً في استجابة HTTP.

### متغيرات SMTP المطلوبة:
```env
SMTP_HOST=smtp-relay.brevo.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=your_smtp_login
SMTP_PASS=your_smtp_password
SMTP_FROM="مشروعي من بيتي <no-reply@yourdomain.com>"
APP_URL=https://app.yourdomain.com
```
- للمنفذ `465` اجعل `SMTP_SECURE=true` (TLS مباشر).
- للمنفذ `587` اجعل `SMTP_SECURE=false` (يتم الترقية تلقائياً عبر `STARTTLS`).

---

## سادساً: النشر على الإنترنت (Production Deployment)

1. انشر الخادم (`server/index.js`) على **Render** أو **Railway** أو **Fly.io** (يدعم تشغيل Node.js 18+ مجاناً أو بتكلفة منخفضة، ويقدّم الواجهة الأمامية `GET /` مع الـ API في نفس النطاق لتفادي مشاكل CORS).
2. اضبط متغيرات البيئة التالية في لوحة الاستضافة:
   - `NODE_ENV=production`
   - `HOST=0.0.0.0` (يُضبط تلقائياً عند `NODE_ENV=production`)
   - `TRUST_PROXY=true` (مطلوب خلف Render/Railway/Fly.io لعمل Rate Limiting بشكل صحيح)
   - `PORT=3001` (أو المنفذ الذي توفره الاستضافة)
   - `APP_URL=https://your-domain.com`
   - `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`
   - `SESSION_TTL_HOURS=168`, `RESET_TOKEN_TTL_MINUTES=15`
3. بعد النشر، تحقق من `/api/health` وتأكد أن الاستجابة تُظهر:
   - `"storageMode": "supabase-postgres"`
   - `"authMode": "supabase-auth"`
   - `"smtpConfigured": true`
4. فعّل **HTTPS** والنسخ الاحتياطي اليومي في Supabase.

---

## سابعاً: التشخيص الحي الآمن (`diagnose:live`) واختبار التكامل الحقيقي (`test:supabase-live`) واختبار المتصفح (`test:e2e`)

### أ) التشخيص الحي الآمن (Read-Only — آمن تماماً ولا يعدّل أي بيانات)
بعد ضبط `.env` على جهازك، شغّل:
```cmd
npm run diagnose:live
```
ينتج تلقائياً تقريرين خاليين تماماً من أي أسرار أو مفاتيح أو بيانات عملاء:
- `LIVE_DIAGNOSTICS_REPORT.md`
- `LIVE_DIAGNOSTICS_REPORT.json`

### ب) اختبار الكتابة الحي المعزول على مشروع Supabase **تجريبي فقط** (`test:supabase-live`)
بعد تنفيذ الترحيلات `001` حتى `014` على **مشروع اختبار مخصص (وليس الإنتاج)**، شغّل في Windows CMD مع تأكيد الموافقة الصريحة:

```cmd
set "RUN_LIVE_SUPABASE_TESTS=1"
set "CONFIRM_TEST_DATABASE=YES_ISOLATED_TEST_DB"
set "SUPABASE_URL=https://YOUR_TEST_PROJECT_REF.supabase.co"
set "SUPABASE_ANON_KEY=YOUR_TEST_ANON_KEY"
set "SUPABASE_SERVICE_ROLE_KEY=YOUR_TEST_SERVICE_ROLE_KEY"
npm run test:supabase-live
```
> تحذير: الاختبار ممنوع تلقائياً عند `NODE_ENV=production` أو `SUPABASE_ENVIRONMENT=production`.

### ج) اختبار المتصفح الحقيقي الموحّد (Selenium 4+ E2E)
ثبّت Selenium مرة واحدة فقط (`pip install selenium`) مع توفر متصفح Chrome، ثم شغّل:
```cmd
npm run test:e2e
```
يتحقق هذا الاختبار مباشرة على PostgreSQL الحيّ من: رفض `anon` و`authenticated` لاستدعاء `save_tenant_snapshot_atomic`، رفض ترقية الصلاحيات في `user_profiles`، حفظ وقراءة وحذف البيانات، عزل المستأجرين، إعادة تشغيل الخادم، وتنظيف بيانات الاختبار تلقائياً بعد الانتهاء.

---

## ثامناً: خطة التراجع الآمن (Rollback Plan)
1. **قبل أي نشر أو ترحيل قاعدة بيانات:** أنشئ نسخة احتياطية يدوية (Database Backup / Snapshot) من لوحة Supabase قبل تشغيل أي ملف Migration جديد.
2. **التراجع في الكود:** استعد آخر إصدار مستقر (Tag/Release) في Render/Railway/Fly.io — جميع الترحيلات `001`–`010` متوافقة خلفياً (Backward-Compatible) مع الخادم.
3. **التراجع المحلي:** نسخ الملفات قبل كل خطوة محفوظة محلياً داخل `.remediation_backups/` (مستبعدة تلقائياً من النشر عبر `.gitignore` و`.dockerignore`).
