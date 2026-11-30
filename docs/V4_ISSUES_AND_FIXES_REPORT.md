# تقرير المشاكل المكتشفة والإصلاحات المنفذة — منصة «مشروعي من بيتي» (النسخة الرابعة)

## 1. قائمة الملفات المعدّلة والجديدة

| الملف | نوع التعديل | ملخص الإصلاح |
|---|---|---|
| `src/core/money.js` | معدّل | توحيد `generateId()` ليولّد UUID v4 قياسياً متوافقاً مع PostgreSQL، وإضافة `isValidUUID`, `generateUUID`, `deterministicUUID`, `assertValidUUID`. |
| `src/core/finance.js` | معدّل | تحويل `invoice.id`, `ledger[].id`, `payments[].id`, `expenses[].id`, `returns[].id`, `balanceItems[].id`, `auditLog[].id` إلى UUID مع الإبقاء على `invoiceNo` البشري (`INV-1001`). |
| `src/core/migration.js` | معدّل | ترحيل حتمي آمن لجميع المعرّفات والمفاتيح الأجنبية القديمة (`prj_xxx`, `m1`, `b1`, `INV-1001`) إلى UUID قياسية عند استيراد النسخ الاحتياطية القديمة. |
| `src/core/auth.js` | معدّل | تحويل معرّفات المستخدمين والمشاريع إلى UUID، وإضافة صلاحية الموظف (`staff`) و`addProjectMember` و`assertOwnerAccess`، وتقوية رموز الاستعادة (`SHA-256` + `timingSafeEqual` + استخدام واحد + صلاحية محدودة + `SESSION_TTL_HOURS`). |
| `src/core/supabase-auth.js` | **جديد** | تكامل فعلي مع Supabase Auth (GoTrue REST API: `/auth/v1/admin/users`, `/auth/v1/token`, `/auth/v1/user`, `/auth/v1/logout`) + جداول الصلاحيات `user_profiles`, `project_members`, `platform_admins`, `password_reset_tokens`. |
| `src/core/subscriptions.js` | معدّل | توحيد معرّفات الاشتراكات ومدفوعاتها إلى UUID ودعم التكامل مع المصادقة غير المتزامنة. |
| `supabase/migrations/005_complete_schema_and_atomic_sync.sql` | **جديد** | إضافة الجداول الناقصة (`user_profiles`, `password_reset_tokens`, `project_settings`, `purchases`, `expenses`, `sales_returns`, `balance_items`)، استكمال الأعمدة الناقصة، RLS، فهارس المفاتيح الأجنبية والترتيب المستقر (Speed Engineer Tier S)، ودالة `save_tenant_snapshot_atomic` الشاملة لجميع الجداول الـ 19 مع Rollback وحماية عزل المستأجرين. |
| `server/storage.js` | معدّل | استكمال `loadTenantState` لقراءة جميع الجداول الـ 19 بلا أي قسم فارغ، التحقق الصارم من UUID قبل الإرسال، استبدال `select=*` بأعمدة محددة وترتيب مستقر وتصفح `Range` لمنع البتر عند 1,000 صف، وإزالة التعليق المضلل حول المصادقة. |
| `server/mailer.js` | **جديد** | عميل بريد SMTP/SMTPS فعلي بدون حزم خارجية (`node:net` + `node:tls`) يدعم TLS/STARTTLS و`AUTH LOGIN` والترميز العربي UTF-8/Base64. |
| `server/index.js` | معدّل | ربط `SupabaseAuthAdapter` تلقائياً في وضع Supabase، و`SmtpMailer` في `/api/auth/forgot-password` بدون كشف البريد أو تسريب الرمز، إضافة `/api/project/members` لصلاحيات `staff`/`owner`، إضافة `Cache-Control: private, no-store` للـ API، وسقف `MAX_CACHED_TENANTS = 200`. |
| `frontend/index.html` | معدّل | إضافة `width="320" height="176"` على صور المنتجات لمنع CLS، ودالة `withBtnPending` لحماية أزرار الإرسال من النقر المزدوج دون تغيير التصميم أو حذف أي ميزة. |
| `dist/mashroui-min-beiti-v2.html` | مُعاد بناؤه | ناتج بناء النسخة المستقلة عبر `npm run build:standalone`. |
| `.env.example` | معدّل | توثيق جميع متغيرات SMTP وSupabase Auth و`SESSION_TTL_HOURS` و`RESET_TOKEN_TTL_MINUTES`. |
| `docs/RUN_AND_DEPLOY_GUIDE.md` | معدّل | دليل تشغيل ونشر محدّث وشامل لـ Supabase وAuth وSMTP. |
| `tests/v4_complete_behavioral.test.js` | **جديد** | اختبارات سلوكية شاملة تغطي السيناريوهات الـ 12 + اختبار SMTP TCP محلي حقيقي + اختبار عقد Supabase Auth & Storage الكامل. |
| `tests/integration_e2e.test.js`, `tests/platform.test.js`, `tests/v3_behavioral_integration.test.js` | معدّلة | تحديثها لتتحقق من عدم تسريب `resetToken` عبر HTTP، ورفض معرّفات غير UUID (`prj_sb_001`)، والترحيل الحتمي إلى UUID. |

---

## 2. المشاكل الجذرية التي اكتُشفت وأُصلحت

1. **عدم توافق المعرّفات مع أعمدة `UUID` في PostgreSQL:**
   - **المشكلة:** كانت `generateId()` تولّد نصوصاً مثل `prj_xxx` و`prod_xxx` و`INV-1001` بينما جميع الجداول في `001_initial_schema.sql` تستخدم `UUID`.
   - **الإصلاح:** توحيد جميع المعرّفات إلى UUID v4، وإضافة تحويل حتمي `deterministicUUID` في `migration.js` و`legacy_id_to_uuid()` في SQL للبيانات القديمة، ورفض أي معرّف غير UUID في `storage.js` و`save_tenant_snapshot_atomic`.

2. **نقص خطير في `save_tenant_snapshot_atomic` (`004`) وفشل الحذف بسبب `ON DELETE RESTRICT`:**
   - **المشكلة:** الترحيل `004` كان يحفظ 5 جداول فقط ويهمل 14 جدولاً (الموردون، المشتريات، العملاء، الطلبات وبنودها، حركات المخزون، الفواتير، الدفعات، المرتجعات، المصروفات، الذمم، السجل المالي، سجل التدقيق، الإعدادات والأكاديمية والمدرب)، كما كان يحذف `inventory_items` قبل `product_recipes` مما يسبب فشل FK.
   - **الإصلاح:** إنشاء الترحيل `005` الذي يضيف الجداول والأعمدة الناقصة ويستبدل الدالة بنسخة ذرية شاملة تحذف الأبناء قبل الآباء مع تقييد كل عملية حذف بـ `WHERE project_id = p_project_id` وتراجع كامل تلقائي (ROLLBACK) عند أي خطأ.

3. **إرجاع أقسام فارغة في `loadTenantState()`:**
   - **المشكلة:** كانت `server/storage.js` تُرجع مصفوفات/كائنات فارغة ثابتة لكل من `expenses`, `returns`, `balanceItems`, `suppliers`, `purchases`, `crm`, `academy`, `trainer`, `completedLevelTasks`.
   - **الإصلاح:** قراءة جميع الجداول الـ 19 بالتوازي بأعمدة محددة وترتيب مستقر وتصفح `Range`، وإعادة بناء كامل حالة المشروع دون أي قسم فارغ.

4. **المصادقة في الذاكرة ووجود تعليق غير دقيق حول Supabase Auth:**
   - **المشكلة:** كان `AuthService` في الذاكرة فقط في وضع Supabase، وكان هناك تعليق في `storage.js` يدّعي أن المصادقة تُدار عبر Supabase Auth دون تنفيذ فعلي.
   - **الإصلاح:** تنفيذ `SupabaseAuthAdapter` فعلياً عبر GoTrue REST API + جداول `user_profiles`, `project_members`, `platform_admins`, `password_reset_tokens`، مع دعم صلاحيات `owner`, `staff`, `admin` وعزل المستأجرين.

5. **ثغرات استعادة كلمة المرور وغياب البريد الإلكتروني الفعلي:**
   - **المشكلة:** كان `/api/auth/forgot-password` يُرجع `resetToken` في استجابة HTTP ولا يرسل بريداً عبر SMTP.
   - **الإصلاح:** إنشاء `server/mailer.js` (SMTP/SMTPS حقيقي)، وتخزين بصمة `SHA-256` فقط بصلاحية 15 دقيقة ومنع إعادة الاستخدام، وتوحيد رسالة الاستجابة لعدم كشف وجود البريد، وإبطال جميع الجلسات القديمة بعد التغيير.

6. **تطبيق معايير الأداء `speed-engineer` (Tier S — أقل من 1,000 مستخدم، خطة مجانية):**
   - إضافة 11 فهرساً للمفاتيح الأجنبية والترتيب المستقر في الترحيل `005`.
   - استبدال جميع استعلامات `select=*` في `server/storage.js` بأعمدة محددة مع `Range` لمنع بتر PostgREST عند 1,000 صف.
   - إضافة `Cache-Control: private, no-store` على جميع استجابات الـ API الخاصة والمالية، و`MAX_CACHED_TENANTS = 200` لمنع تسرب الذاكرة.
   - إضافة `width`/`height` على صور المنتجات لمنع CLS، ودالة `withBtnPending` لحماية أزرار الإرسال من النقر المزدوج.
