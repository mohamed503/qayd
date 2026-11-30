# خط الأساس المعتمد لنظام التصميم — Mashroui Min Beiti V5 (قيد — QAYD) — DS-00

**المرحلة:** DS-00 (إنشاء خط الأساس وتجميد الحالة قبل أي تعديل تصميمي)  
**تاريخ التجميد:** 2026-11-30  
**النسخة المرجعية المعتمدة:** `mashroui-min-beiti-v5-step115d-with-plan.zip` (إتمام STEP 115D بالكامل)  
**حالة تعديل كود التطبيق:** لا يوجد أي تعديل في كود التطبيق أو الواجهة أو الخادم أو قاعدة البيانات (`0` ملفات تطبيقية معدّلة).

---

## 1. تحديث خط الأساس والقرارات الحاكمة المعتمدة

> **ملاحظة محورية:** كانت مسوّدة خطة `Mashroui_V5_Design_System_Audit_and_Atomic_Plan.md` مبنية تاريخياً على لقطة `STEP 114C`. وبناءً على اعتماد المالك، فإن **خط الأساس الرسمي والملزم لجميع مراحل نظام التصميم (`DS-00` ← `DS-24`) هو نسخة `STEP 115D`** بكل ما أُضيف بعدها (`STEP 114D` و`STEP 115A–115D`).

1. **إدراج هوية «قيد — QAYD» الجديدة في النطاق (`DS-01` / `DS-03` / `DS-15`):**
   - شعار «قيد — QAYD» المتكيّف مع الثيمات (`--logo-sb-p` / `--logo-sb-a`).
   - القائمة الجانبية الشجرية ذات الـ 9 أقسام.
   - هيدر الجوال الجديد (`--mob-hdr-bg`).
   - شاشات المحاسبة والأطراف والجرد والدليل والأكاديمية وشارتات الثيمات التنفيذية (`STEP 114A–115D`).
2. **الحفاظ على الفلسفة البصرية:**
   - الثيمات الثلاثة (`t-emerald`، `t-violet`، `t-cloud`) مع وضعي Light وDark.
   - تخصص شاشة نقطة البيع (POS) كمساحة عمل تشغيلية مستقلة.
   - اتجاه `RTL` والخطوط (`IBM Plex Sans Arabic`, `Readex Pro`, `JetBrains Mono`) وعزل الأرقام (`.num` مع `tabular-nums` و`display: table-cell` للجداول).
3. **الحدود الممنوعة (Zero Business-Logic Changes):**
   - ممنوع تعديل `src/core/**` أو `server/**` أو `supabase/migrations/**` أو `src/core/rbac.js` أو `.remediation_backups/**`.
   - لا Docker، لا React migration، لا مكتبات UI خارجية.
4. **التوافق مع البناء المستقل (`DS-06` وما بعدها):**
   - أي ملف توكنز أو CSS مركزي يُدمج عبر `node frontend/build-standalone.js` بحيث يظل `dist/mashroui-min-beiti-v2.html` مطابقاً بايت-ببايت لـ `frontend/index.html` ويعمل دون اتصال.

---

## 2. بصمات SHA-256 وأحجام ملفات الواجهة والتوزيع (قبل أي تعديل)

| الملف | الأسطر | الحجم (بايت) | بصمة SHA-256 الكاملة |
|---|---:|---:|---|
| `frontend/index.html` | 17,160 | 1,229,898 | `0a98f1b17eb0e8b1b0e75bdf390dc36bb1b2508af4c048dfc79a06838927f5b9` |
| `dist/mashroui-min-beiti-v2.html` | 17,160 | 1,229,898 | `0a98f1b17eb0e8b1b0e75bdf390dc36bb1b2508af4c048dfc79a06838927f5b9` |
| `frontend/admin.html` | 570 | 36,459 | `f99af092d15cdceec5e317110a3814a2dccd858b1eacb8742f3974695295863a` |
| `frontend/landing.html` | 1,131 | 62,404 | `3d731109700549fa529c511b694cf183b66216c8132df70da0b8f0f8fd6c64ad` |
| `frontend/storefront.html` | 503 | 26,112 | `e01c5be95595fa0507fba6fe113409d273861e5823e930feb20c736ee4063d23` |

### ملفات البناء المرجعية (للمراقبة في `DS-06`)

| الملف | الحجم (بايت) | بصمة SHA-256 الكاملة |
|---|---:|---|
| `frontend/build-standalone.js` | 1,878 | `623cce00ecd60c2b0d49a796185cb5fcdad87e52ec85010780f7d8a7d593b105` |
| `frontend/tailwind-offline-compiler.js` | 13,595 | `f3d28297b11147bbce06e2178fa9b7e3778755cd2f92dae14349d844790c71ba` |

**تحقق تطابق التوزيع المستقل:**  
`frontend/index.html === dist/mashroui-min-beiti-v2.html` **متطابق بايت-ببايت (PASS)** (`1,229,898` بايت، البصمة `0a98f1b17eb0e8b1...`).

---

## 3. بيئة التحقق وأوامر الاختبار والبناء المسجّلة

- **بيئة التشغيل:** Node.js `v18.20.4` · npm `9.2.0`
- **مجلد اللقطات المرجعية:** `docs/design-system/baseline/` (مهيّأ لاستقبال لقطات المتصفح الحقيقية من جهاز المالك).

### أ. نتائج الاختبارات المحلية (Executed Locally)

| الأمر | النتيجة | التفاصيل الفعلية |
|---|---|---|
| `npm test` | **PASS (294/294)** | `tests 294`, `pass 294`, `fail 0`, `skipped 0`, `cancelled 0` · المدة: `79.66s` |
| `npm run release:gate` (القسم المحلي) | **PASS** (مع تحذير `.env`) | تطابق النسخة المستقلة PASS · سلامة ملفات SQL المحلية (001–023) PASS · اكتمال ملفات المنصة PASS · توفر اختبارات الذرية/RLS PASS · اختبارات Node والأمان المحلية PASS (`80.4s`) · تحذير `[WARNING]`: ملف `.env` غير موجود في بيئة الـ sandbox. |

### ب. اختبارات السحابة والمتصفح الحقيقي (NOT RUN / BLOCKED في بيئة الـ Sandbox)

| الاختبار / الأمر | الحالة | السبب الحقيقي |
|---|---|---|
| `npm run test:e2e` (`python3 tests/browser_e2e.py`) | **BLOCKED (exit=2)** | `E2E_BROWSER_ENV_BLOCKED`: المتصفح Headless Chromium لا يستطيع الوصول إلى `127.0.0.1` داخل بيئة الـ sandbox المعزولة. يُشغّل محلياً على جهاز المالك. |
| `npm run test:supabase-live` | **NOT RUN** | متغيرات Supabase الحقيقية غير مهيأة في البيئة الحالية (تتطلب `RUN_LIVE_SUPABASE_TESTS=1` و`CONFIRM_TEST_DATABASE=YES_ISOLATED_TEST_DB`). |
| `npm run test:rls-live` | **NOT RUN** | يتطلب اتصالاً حياً بقاعدة Supabase اختبارية معزولة. |
| `npm run test:ai-live` | **NOT RUN** | `GEMINI_API_KEY` غير مهيأ في بيئة الـ sandbox. |
| لقطات الشاشة البصرية قبل التغيير (`docs/design-system/baseline/`) | **BLOCKED** | مرتبط بتعذّر تشغيل المتصفح الحي داخل بيئة الـ sandbox؛ يُنصح بالتقاطها من جهاز المالك قبل بدء تعديلات CSS في المراحل اللاحقة (`DS-06+`). |

---

## 4. سجل التنفيذ — DS-00

- **الحالة:** `PASS` (الخط الأساس المحلي موثّق ومجمّد، واختبارات السحابة/E2E موثقة بصدق كـ `NOT RUN / BLOCKED`).
- **الملفات المنشأة:** `docs/design-system/BASELINE.md` و`docs/design-system/baseline/README.md`.
- **الملفات التطبيقية المعدّلة:** لا شيء (`None`).
- **الخطوة التالية المعلّقة على موافقة المالك:** `DS-01` (جرد CSS وTokens في `docs/design-system/TOKEN_INVENTORY.md` دون أي تعديل CSS).
