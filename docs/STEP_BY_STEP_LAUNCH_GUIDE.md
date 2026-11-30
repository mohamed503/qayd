# دليل مالك المشروع للتشغيل والاختبار الحي — مشروعي من بيتي V5 (STEP 60.7)

هذا الدليل مخصص لك بصفتك **مالك المشروع** لتنفيذ التشخيص والاختبارات الحية بنفسك على جهازك دون الحاجة لفهم تفاصيل الكود.

> **قواعد أمان ثابتة:**
> - **لا تُرسل ملف `.env`** أو أي مفتاح API أو كلمة مرور أو JWT في أي رسالة أو تقرير.
> - **لا تشغّل اختبارات الكتابة أو الحذف على قاعدة الإنتاج (Production)**؛ استخدم مشروع Supabase تجريبياً مخصصاً لاختبارات الكتابة وRLS السلوكية.
> - لا يُطبَّق أي ملف Migration تلقائياً؛ أنت من يراجعه ويطبّقه يدوياً في Supabase SQL Editor.

---

## الخطوة 1: تنزيل النسخة وفك الضغط
1. نزّل أرشيف النسخة وفك ضغطه في مجلد واضح (مثلاً `C:\mashroui-v5` على Windows أو `~/mashroui-v5` على Linux).
2. افتح موجه الأوامر (CMD / PowerShell على Windows أو Terminal على Linux) داخل مجلد المشروع.

## الخطوة 2: تثبيت المتطلبات
1. تأكد من توفر **Node.js 18+** (`node -v`).
2. لاختبار المتصفح (Selenium 4+)، تأكد من توفر **Python 3.9+** ومتصفح **Google Chrome** (أو Chromium على Linux)، ثم ثبّت المتطلبات المثبتة من `requirements.txt`:
   - **Windows (CMD / PowerShell):**
     ```bat
     python -m pip install -r requirements.txt
     ```
   - **Linux:**
     ```bash
     python3 -m pip install -r requirements.txt
     ```
   *(ملاحظة: Selenium 4.27.1 يتضمن Selenium Manager الذي يدير ChromeDriver تلقائياً. على Linux يمكن اختيارياً تمرير `CHROME_BIN` و`CHROMEDRIVER_PATH` إذا كانا في مسار مخصص.)*

## الخطوة 3: ضبط `.env` محلياً
1. انسخ `.env.example` إلى ملف جديد باسم `.env` في جذر المشروع:
   - **Windows:** `copy .env.example .env`
   - **Linux:** `cp .env.example .env`
2. افتح `.env` محلياً وضع مفاتيحك الحقيقية (`SUPABASE_URL`، `SUPABASE_ANON_KEY`، `SUPABASE_SERVICE_ROLE_KEY`، واختيارياً `GEMINI_API_KEY` و`SMTP_*`).
3. احفظ الملف ولا تشاركه مع أي جهة.

## الخطوة 4: تشغيل التشخيص الحي القرائي الآمن (Read-Only)
شغّل الأمر التالي (آمن للقراءة فقط — لا يعدّل ولا يحذف أي بيانات):
```bash
npm run diagnose:live
```

## الخطوة 5: معرفة مكان التقارير
بعد انتهاء الأمر ستجد التقريرين المنقّحين تلقائياً من أي أسرار في جذر المشروع:
- `LIVE_DIAGNOSTICS_REPORT.md` (تقرير مقروء شامل بحالة Supabase، الجداول، الأعمدة، RPC، قائمة الترحيلات `001`–`015`، فحوص RLS الستة، Gemini، التخزين، اختبارات المتصفح، والأولويات P0–P3).
- `LIVE_DIAGNOSTICS_REPORT.json` (نسخة مهيكلة للتحليل الآلي).

## الخطوة 6: مراجعة Migration المطلوبة (`015`)
1. افتح الملف:
   `supabase/migrations/015_step60_7_atomic_complete_system_state.sql`
2. راجع الدالة الموحدة `public.save_complete_system_state_atomic(...)` التي توحّد حفظ بيانات النظام الأساسي وبيانات SaaS في معاملة PostgreSQL ذرية واحدة محصورة بدور `service_role` مع قفل معاملاتي `pg_advisory_xact_lock`.
3. تأكد أن جميع الترحيلات السابقة `001` إلى `014` مطبّقة بالترتيب في مشروعك عبر استعلام SQL القرائي المرفق في نهاية `LIVE_DIAGNOSTICS_REPORT.md`.

## الخطوة 7: تطبيق Migration 015 يدوياً بعد المراجعة
1. افتح لوحة **Supabase -> SQL Editor**.
2. انسخ محتوى `supabase/migrations/015_step60_7_atomic_complete_system_state.sql` ونفّذه يدوياً.
3. أعد تشغيل `npm run diagnose:live` للتأكد من ظهور `save_complete_system_state_atomic` بنجاح وعدم انكشافها لدور `anon`.

## الخطوة 8: تشغيل اختبارات Supabase وRLS الحية على **بيئة اختبار مخصصة فقط**
> **تحذير:** نفّذ هذين الأمرين على **مشروع Supabase تجريبي/اختباري فقط** وليس على الإنتاج.

1. **اختبار التكامل والكتابة وإعادة التشغيل الحي:**
   - **Windows (CMD):**
     ```bat
     set RUN_LIVE_SUPABASE_TESTS=1
     set CONFIRM_TEST_DATABASE=YES_ISOLATED_TEST_DB
     npm run test:supabase-live
     ```
   - **Linux:**
     ```bash
     RUN_LIVE_SUPABASE_TESTS=1 CONFIRM_TEST_DATABASE=YES_ISOLATED_TEST_DB npm run test:supabase-live
     ```
2. **اختبار عزل المستأجرين السلوكي (Tenant A vs Tenant B — SELECT / INSERT / UPDATE / DELETE / RPC):**
   - **Windows (CMD):**
     ```bat
     set RUN_LIVE_RLS_ISOLATION_TESTS=1
     set ALLOW_STAGING_WRITE_TESTS=YES_NON_PRODUCTION
     npm run test:rls-live
     ```
   - **Linux:**
     ```bash
     RUN_LIVE_RLS_ISOLATION_TESTS=1 ALLOW_STAGING_WRITE_TESTS=YES_NON_PRODUCTION npm run test:rls-live
     ```

## الخطوة 9: تشغيل اختبار Gemini الحي
بعد ضبط `GEMINI_API_KEY` في `.env`:
- **Windows (CMD):**
  ```bat
  set RUN_LIVE_AI_TESTS=1
  npm run test:ai-live
  ```
- **Linux:**
  ```bash
  RUN_LIVE_AI_TESTS=1 npm run test:ai-live
  ```

## الخطوة 10: تشغيل اختبار المتصفح الموحّد (Selenium E2E)
يختبر 11 سيناريو كاملاً عبر متصفح Chrome/Chromium حقيقي (مع خادم محلي معزول لا يلمس Supabase):
```bash
npm run test:e2e
```

## الخطوة 11: تشغيل بوابة الإطلاق وإرسال التقارير للتحليل
1. شغّل بوابة الإطلاق لتوليد `RELEASE_GATE_REPORT.md`:
   ```bash
   npm run release:gate
   ```
2. أرسل لي التقارير التالية فقط للتحليل وإصدار التقييم النهائي (تأكد مجدداً من **عدم** إرسال `.env`):
   - `LIVE_DIAGNOSTICS_REPORT.md`
   - `LIVE_DIAGNOSTICS_REPORT.json`
   - `RELEASE_GATE_REPORT.md`
   - مخرجات استعلامات SQL القرائية من Supabase SQL Editor (إن كانت `schema_migrations` أو `pg_tables`/`pg_policies` غير مكشوفة عبر PostgREST).
---

## STEP 76 — ملحق الإطلاق الشامل (Migrations `016`–`018` + صفحة الهبوط + القطاعات الـ 7 Pro)

قبل التشغيل الحي النهائي على جهازك أو خادم الإنتاج، تأكّد من تطبيق ملفات الترحيل الثلاثة الإضافية بالترتيب داخل **Supabase SQL Editor** بعد `001`–`015`:
1. `supabase/migrations/016_pro_variants_and_categories_engine.sql` *(التصنيفات الهرمية 3 طبقات + محرك المتغيرات Pro)*
2. `supabase/migrations/017_pro_appointments_engine.sql` *(محرك المواعيد والخدمات Pro + منع التضارب)*
3. `supabase/migrations/018_pro_repairs_warranty_engine.sql` *(محرك الصيانة والضمان Pro + قطع الغيار)*

### المسارات النهائية المعتمدة في الإنتاج
- **`/`**: صفحة الهبوط بالثيم البنفسجي (فاتح/داكن) + التسجيل والدخول المباشر + الباقات الديناميكية (`/api/public/plans`).
- **`/app`**: تطبيق التاجر الكامل (القطاعات الـ 7 + التكيّف الذكي + الوضع المتقدم + معالج الـ 90 ثانية).
- **`/store/:slug`**: المتجر العام المستقل (المنتجات والمتغيرات + حجز المواعيد العام).
- **`/admin`**: بوابة إدارة المنصة المعزولة (الموافقة على الدفع اليدوي، نشر أسعار الباقات، ومؤشرات SaaS).

### أوامر التحقق الحي النهائي على جهازك (Windows CMD — إغلاق `STEP 61` و`STEP 76`)
```cmd
npm run build:standalone
npm test
npm run diagnose:live
npm run test:supabase-live
npm run test:rls-live
npm run test:e2e
npm run release:gate
```
عند اجتياز جميع الأوامر أعلاه سيصدر ملف `RELEASE_GATE_REPORT.md` بقرار **`GO`** رسمي وصادق.
