# REMEDIATION_BASELINE.md — STEP 00 Engineering Baseline & Environment Verification

تاريخ التسجيل: 2026-11-26  
نطاق الخطوة: فحص الحالة الحقيقية للنسخة الحالية وتسجيل خط الأساس فقط — **لم يتم تعديل أي ملف من ملفات التطبيق.**

---

## 1. إصدار المشروع وبيئة التشغيل
- **اسم الحزمة:** `mashroui-min-beiti-platform`
- **الإصدار في `package.json`:** `5.0.0` (`"type": "module"`, بدون حزم `dependencies` خارجية)
- **محرك Node المطلوب:** `>=18.0.0`
- **بيئة التنفيذ الفعلية:**
  - Node.js: `v18.20.4`
  - npm: `9.2.0`
  - OS: `Linux 6.12.105+ x86_64`
  - الأدوات المثبتة: `git`, `python3`, `chromium`, `chromedriver`
  - أدوات قواعد البيانات: `psql` و`postgres` **غير مثبتة** (`NOT FOUND`) ولا يوجد اتصال إنترنت خارجي في بيئة العزل.

## 2. حالة Git وإدارة النسخ الاحتياطية
- **حالة Git:** `NOT A GIT REPOSITORY` (`fatal: not a git repository`).
- **سياسة النسخ الاحتياطي البديلة للخطوات القادمة:** قبل تعديل أي ملف تطبيقي في الخطوات اللاحقة، سيتم حفظ نسخة احتياطية مستقلة للملفات المتأثرة (مع عدم استبدال النسخة الأصلية).

## 3. ملفات البيئة (أسماء المفاتيح فقط — بدون أي أسرار)
- `.env`: **غير موجود** (`NOT PRESENT`)
- `.env.example`: موجود ويحتوي 28 مفتاحاً:
  `NODE_ENV`, `PORT`, `APP_URL`, `API_URL`, `SESSION_SECRET`, `SESSION_TTL_HOURS`, `RESET_TOKEN_TTL_MINUTES`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `AI_PROVIDER`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `AI_MODEL`, `STORAGE_BUCKET_PRODUCTS`, `MAX_IMAGE_SIZE_MB`, `PAYMENT_GATEWAY_PROVIDER`, `PAYMENT_GATEWAY_API_KEY`, `PAYMENT_GATEWAY_WEBHOOK_SECRET`, `INITIAL_ADMIN_EMAIL`, `INITIAL_ADMIN_PASSWORD`.

## 4. الملفات الأساسية في البنية الحالية
- **الخادم:** `server/index.js`, `server/storage.js`, `server/mailer.js`
- **المنطق الأساسي (`src/core/`):** `auth.js`, `supabase-auth.js`, `crm.js`, `finance.js`, `intelligence.js`, `inventory.js`, `marketing.js`, `migration.js`, `money.js`, `orders.js`, `subscriptions.js`
- **الواجهة والبناء:** `frontend/index.html`, `frontend/build-standalone.js`, `dist/mashroui-min-beiti-v2.html`
- **ترحيلات قاعدة البيانات (`supabase/migrations/`):**
  - `001_initial_schema.sql`
  - `002_rls_and_functions.sql`
  - `003_indexes_and_atomic_rpc.sql`
  - `004_transactional_snapshot_rpc.sql`
  - `005_complete_schema_and_atomic_sync.sql`
  - `006_security_hardening_rpc_rls_atomic_reset.sql`
- **ملفات الاختبارات (`tests/`):**
  - `tests/platform.test.js` (وحدة + HTTP محلي)
  - `tests/integration_e2e.test.js` (E2E محلي + Local TCP SMTP + إعادة تشغيل)
  - `tests/v3_behavioral_integration.test.js` (عقد Mock Supabase + تعدد الجلسات المحلي)
  - `tests/v4_complete_behavioral.test.js` (عقد Mock Supabase الكامل + Local TCP SMTP)
  - `tests/v5_security_and_hardening.test.js` (11 اختباراً أمنياً سلوكياً ضد خادم عقد محلي)
  - `tests/live_supabase_integration.test.js` (**يحتاج مشروع Supabase حيّ** عبر `RUN_LIVE_SUPABASE_TESTS=1`)
  - `tests/browser_e2e.py` (**يحتاج متصفح Chromium غير محجوب** عن `http://127.0.0.1`)

## 5. أوامر ونتائج خط الأساس (BASELINE)

| الأمر | النتيجة الفعلية | التفاصيل |
|---|---|---|
| `npm test` | ✅ **13 / 13 ناجح (0 فشل)** | المدة `14640.86 ms` — كل الاختبارات المحلية واختبارات عقد Mock ناجحة. |
| `node --test tests/live_supabase_integration.test.js` | ⚠️ **SKIP (1 متخطى، 0 ناجح)** | `NOT TESTED — REASON: RUN_LIVE_SUPABASE_TESTS=1 ومتغيرات SUPABASE_* غير مضبوطة وبيئة العزل بدون إنترنت/PostgreSQL.` |
| `python3 tests/browser_e2e.py` | ⚠️ **NOT TESTED** | `NOT TESTED — REASON: Chromium في بيئة العزل يحجب http://127.0.0.1 بسياسة تنظيمية (This page is blocked).` |
| `npm run build:standalone` | ✅ **ناجح** | أنتج `dist/mashroui-min-beiti-v2.html` بحجم `227,969 bytes`. |

## 6. المشكلات المسجّلة مسبقاً قيد الفحص في الخطوات القادمة (لم تُمس بعد)
1. **`MBV5-P0-01` (Phase 1 / STEP 01–05):** مسار `/api/backup/import` + التعامل مع UUID + حماية `ON CONFLICT (id) DO UPDATE` داخل RPC من تعديل سجل تابع لمشروع آخر.
2. **`MBV5-P1-02` (Phase 2 / STEP 06–08):** دورة الدفع `recordPayment()` والتحصيل الزائد (مثلاً فاتورة 10، دفعة 20) واتساق الفاتورة والتدفق النقدي.
3. **`MBV5-P1-03` (Phase 2 / STEP 09–12):** دورة المرتجعات `recordReturn()` والمرتجع الجزئي (مثلاً فاتورة 100، مرتجع 20) وحالات الفاتورة والأرصدة.
4. **`MBV5-P1-04` (Phase 3 / STEP 13–15):** سلوك `_safeRead()` و`getOrCreateTenantState()` عند تلف ملفات JSON المحلية لمنع الاستبدال الصامت بحالة فارغة.
5. **`MBV5-P1-05` (Phase 4 / STEP 16–18):** نطاق أقفال التزامن (`withTenantLock`, `withOrderLock`) ومنع `Lost Updates` بين الجلسات/العمليات/الخوادم.
