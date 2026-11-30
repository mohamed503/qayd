# REMEDIATION_STATE.md — سجل الحالة الحيّة لخطة الإصلاح الذري

- **المشروع:** Mashroui Min Beiti — v5 Platform (`5.0.0`)
- **ملف البروتوكول الإلزامي:** `REMEDIATION_PROTOCOL.md` (يجب قراءته واتباعه حرفياً)
- **ملف خط الأساس:** `REMEDIATION_BASELINE.md`
- **ملف الأداء المعتمد (`speed-engineer`):** Tier S (أقل من 1,000 مستخدم، خطة مجانية فقط)
- **معايير UI/UX المعتمدة:** `impeccable` + `saas-ui-ux-craft` + `ui-ux-pro-max` + `accessibility-review` + `design-critique` + `break-ui` + `animation-performance` + `mobile-native`
- **آخر خطوة مكتملة:** `STEP 75` — صفحة الهبوط الاحترافية بالثيم البنفسجي (فاتح/داكن بزر أيقونة واحد + لغة تخاطب العميل الليبي + صفر تقييمات وهمية) في `frontend/landing.html` + فصل `/` و`/app` + مسار الباقات العام `/api/public/plans` + ربط الدخول والتسجيل الحقيقي (`109 / 109 PASS` محلياً؛ `STEP 61` التحقق الحي ما زال مفتوحاً).
- **ملف الخطة التنفيذية الشاملة (Pro All-Sectors):** `docs/PRO_MASTER_EXECUTION_PLAN.md` (`PHASE 13` – `PHASE 17` · `STEP 61` – `STEP 75` — ملتزمة حرفياً بـ `REMEDIATION_PROTOCOL.md`)
- **الحالة الختامية (`STEP 76` — مكتمل محلياً / بانتظار التحقق الحي على جهازك):** جميع المراحل (`PHASE 1`–`PHASE 17` / `STEP 01`–`STEP 76`) مكتملة ومُتحقق منها محلياً (`109 / 109 PASS` · `18` ترحيل SQL محلي `001`–`018` · `RELEASE_GATE_REPORT.md` = `PENDING LIVE VERIFICATION`)، ويتبقّى تنفيذ أوامر التحقق الحي النهائي (`STEP 61` + `STEP 76`) على جهازك لإصدار قرار **`GO`** الرسمي.

---

## سجل التقدم (Checklist)

### بوابة البداية
- [x] **STEP 00 — Engineering Baseline & Environment Verification** (`13 / 13` ناجح)

### PHASE 1 — حماية عزل المشاريع والنسخ الاحتياطية (`MBV5-P0-01`)
- [x] **STEP 01 — تحليل مسار Backup Import بالكامل**
- [x] **STEP 02 — تصميم سياسة UUID الآمنة للاستيراد** *(تصميم فقط بدون كود)*
- [x] **STEP 03 — إصلاح UUID Mapping في طبقة Migration** (`14 / 14` ناجح)
- [x] **STEP 04 — حماية UPSERT داخل PostgreSQL RPC (Migration 007)** (`14 / 14` ناجح)
- [x] **STEP 05 — اختبار Tenant Isolation بعد الإصلاح (`TENANT_ISOLATION_VERIFICATION.md`)** (`15 / 15` ناجح)

### PHASE 2 — إصلاح سلامة العمليات المالية (`MBV5-P1-02`, `MBV5-P1-03`)
- [x] **STEP 06 — تحليل دورة الدفع كاملة (`MBV5-P1-02`)**
- [x] **STEP 07 — اعتماد سياسة التحصيل الزائد** *(تصميم فقط بدون كود)*
- [x] **STEP 08 — تنفيذ إصلاح التحصيلات** (`16 / 16` ناجح)
- [x] **STEP 09 — تحليل دورة المرتجعات (`MBV5-P1-03`)**
- [x] **STEP 10 — اعتماد نموذج حالات المرتجعات** *(تصميم فقط بدون كود)*
- [x] **STEP 11 — تنفيذ إصلاح المرتجعات** (`17 / 17` ناجح)
- [x] **STEP 12 — مراجعة اتساق المالية بعد الإصلاحين (`FINANCIAL_REGRESSION_REPORT.md`)** (`17 / 17` ناجح)
- [x] **STEP 12B — معالجة تفاعل التحصيل مع المرتجع الجزئي وتوحيد معالج المرتجع المحلي** (`18 / 18` ناجح)

### PHASE 3 — حماية التخزين المحلي من فقدان البيانات (`MBV5-P1-04`)
- [x] **STEP 13 — تحليل تلف ملفات JSON (`MBV5-P1-04`)**
- [x] **STEP 14 — تصميم سياسة استعادة التخزين التالف** *(تصميم فقط بدون كود)*
- [x] **STEP 15 — تنفيذ إصلاح التخزين** (`19 / 19` ناجح)

### PHASE 4 — حماية التزامن ومنع Lost Updates (`MBV5-P1-05`)
- [x] **STEP 16 — تحليل أقفال التزامن الحالية (`MBV5-P1-05`)**
- [x] **STEP 17 — تصميم استراتيجية منع Lost Updates** *(تصميم فقط بدون كود)*
- [x] **STEP 18 — تنفيذ الحماية واختبارها** (`20 / 20` ناجح)
- [x] **STEP 18B — سياسة استرجاع رسوم التوصيل عند المرتجع حسب إعداد المتجر** (`21 / 21` ناجح)

### PHASE 5 — تحسينات الأداء وفق معايير `speed-engineer` (Tier S)
- [x] **STEP 19 — فهارس قاعدة البيانات المفقودة (`Migration 008`)** (`22 / 22` ناجح)
- [x] **STEP 20 — تحسين أداء الخادم: كاش وضغط HTML/JSON بـ `gzip` + `ETag` + سقف الذاكرة المؤقتة + ترقيم `/api/inventory`** (`23 / 23` ناجح)
- [x] **STEP 21 — تحسين أداء الواجهة وتجربة التحميل والصور (`frontend/index.html`)** (`24 / 24` ناجح | `npm run build:standalone`: `234,164 bytes`)

### PHASE 6 — ترقية الواجهة وتجربة المستخدم (3 ثيمات متفردة · جوال أولاً + تابلت + كمبيوتر · WCAG AA)
> **المرجع التصميمي الإلزامي لأي وكيل قبل تنفيذ `STEP 22`–`24`:**
> - المواصفات وتوكنز الألوان الدقيقة (Light/Dark) ومصفوفة تفرد كل ثيم عبر التبويبات الخمسة: `docs/PHASE6_UI_DESIGN_SPEC.md`
> - النموذج المرجعي للثيمات الثلاثة على الشاشات الثلاث (جوال + تابلت + كمبيوتر): `docs/ui-prototypes/3-themes-3-screens-reference.html`
> - النموذج المرجعي لكل التبويبات والمتجر والسلة وحاسبة التسعير: `docs/ui-prototypes/full-app-tabs-cart-reference.html`
- [x] **STEP 22 — نظام الثيمات الثلاثة المتكامل والألوان والخطوط (`Design Tokens & Multi-Theme Switcher`)** (`25 / 25` ناجح | `dist/`: `242,218 bytes`)
- [x] **STEP 23 — إمكانية الوصول (`WCAG 2.1 AA`) + تجربة الجوال الأصلية (`mobile-native`) + أداء الحركة (`animation-performance`)** (`26 / 26` ناجح | `dist/`: `244,505 bytes`)
- [x] **STEP 24 — تفرد التبويبات الخمسة عبر الثيمات الثلاثة + المتجر والسلة + صمود `Break-UI` (جوال + تابلت + كمبيوتر)** (`27 / 27` ناجح | `dist/`: `248,953 bytes`)

### PHASE 7 — التدقيق النهائي للأداء (Tier S) وتوحيد التوكنز والوصول وصمود الواجهة وإلغاء Tailwind Play CDN
> **القاعدة الإلزامية:** تُنفَّذ خطوة واحدة فقط في كل رد وفق الدورة التساعية الكاملة في `REMEDIATION_PROTOCOL.md` (`READ_STATE → INSPECT → BASELINE → PLAN → IMPLEMENT → VERIFY → REGRESSION → UPDATE_STATE → REPORT & STOP`)، مع حفظ نسخة احتياطية لكل ملف معدّل داخل `.remediation_backups/stepXX/` قبل أي تعديل، وتشغيل `npm test` (و`npm run build:standalone` عند المساس بالواجهة) وإصدار حزمة ZIP محدثة بعد كل خطوة.
> **سياسة الإيموجي المعتمدة:** الإبقاء على الإيموجي داخل قوالب رسائل التسويق وواتساب المرسلة للزبائن (`frontend/index.html:1959-2033`)، واستبدال الرموز النصية فقط في عناصر الواجهة (`✕`، `✓`، `⚠️`، `ⓘ`) بأيقونات `Lucide`.

- [x] **STEP 25 — أداء قاعدة البيانات والخادم (`speed-engineer` Tier S: `Migration 009` + سقف حجم صور Base64)** (`28 / 28` ناجح)
  - **النسخ الاحتياطية:** `.remediation_backups/step25/index.js.bak`, `.remediation_backups/step25/platform.test.js.bak`, `.remediation_backups/step25/REMEDIATION_STATE.md.bak`.
  - **ملحوظة التحقق (`INSPECT`):** تبيّن أن `project_members(project_id)` مغطّى مسبقاً بـ `UNIQUE (project_id, user_id)` (`001_initial_schema.sql:35`) وأن `invoices(order_id)` مغطّى مسبقاً بـ `UNIQUE` (`001_initial_schema.sql:211`)، فتجنّبنا إنشاء فهارس مكررة (التزاماً بـ `speed-engineer`) وأضفنا الفهرسين الفعليين الناقصين لاستعلامات `server/storage.js`.
  - **الملفات المعدّلة/المنشأة:**
    - `supabase/migrations/009_phase7_query_indexes.sql` (جديد، دون المساس بـ `001`–`008`): إنشاء `idx_products_project_created_id` على `public.products (project_id, created_at DESC, id DESC)` (لخدمة `server/storage.js:381`) و`idx_audit_logs_admin_null_project` الجزئي على `public.audit_logs (created_at DESC, id DESC) WHERE project_id IS NULL` (لخدمة `server/storage.js:280`).
    - `server/index.js:41-64, 644, 652`: إضافة `MAX_PRODUCT_IMG_BYTES` (افتراضي `200 KB` قابل للضبط عبر `MAX_PRODUCT_IMAGE_KB`) ودالة `validateProductImagePayload(img)` في `POST /api/products` و`PUT /api/products/:id` لرفض الصور المتجاوزة للسقف أو المخططات غير الآمنة (`400`).
    - `tests/platform.test.js:942-1002`: إضافة الاختبار `34. [STEP 25]` للتحقق البنيوي من `Migration 009` والسلوكي من رفض/قبول الصور على الخادم.
  - **نتائج الاختبارات الفعلية:** `npm test` **28 / 28 ناجح (0 فشل)** خلال `27537.45 ms` (`0 Regression`).

- [x] **STEP 26 — إنهاء السحب الكامل المتكرر للحالة وترقيم المصاريف وإزالة شلال الإقلاع (`speed-engineer` Tier S)** (`29 / 29` ناجح | `dist/`: `251,212 bytes`)
  - **النسخ الاحتياطية:** `.remediation_backups/step26/index.html.bak`, `.remediation_backups/step26/mashroui-min-beiti-v2.html.bak`, `.remediation_backups/step26/platform.test.js.bak`, `.remediation_backups/step26/REMEDIATION_STATE.md.bak`.
  - **الملفات المعدّلة:**
    - `frontend/index.html`: إضافة `applyServerState(nextState)` وتوازي طلبات `/api/health` + `/api/auth/me` + `/api/project/state` داخل `detectServer()` (`L2618-2685`)؛ إضافة ترقيم قائمة المصاريف (`#expLoadMoreWrap`, `#expLoadMoreBtn`, `limits.expenses`, `visE` في `L921, L1318, L1813-1817, L2968`)؛ تحديث الحالة موضعياً من ردود API لعمليات (حفظ ملاحظة عميل، إضافة/حذف مصروف، إضافة/تعديل/حذف منتج) بدلاً من إعادة سحب `/api/project/state` كاملاً؛ تعميم `withBtnPending` على `addInvoiceBtn` و`addExpenseBtn` و`addBalanceBtn` و`addMenuProductBtn` وزر حفظ ملاحظة العميل.
    - `dist/mashroui-min-beiti-v2.html` (`251,212 bytes`).
    - `tests/platform.test.js` (الاختبار `35. [STEP 26]`).
  - **نتائج الاختبارات الفعلية:** `npm run build:standalone` **ناجح** | `npm test` **29 / 29 ناجح (0 فشل)** خلال `27632.46 ms` (`0 Regression`).

- [x] **STEP 27 — توحيد توكنز الثيمات الثلاثة وإصلاح التباين والرسوم البيانية (`impeccable` + `saas-ui-ux-craft` + `ui-ux-pro-max`)** (`30 / 30` ناجح | `dist/`: `253,013 bytes`)
  - **النسخ الاحتياطية:** `.remediation_backups/step27/index.html.bak`, `.remediation_backups/step27/mashroui-min-beiti-v2.html.bak`, `.remediation_backups/step27/platform.test.js.bak`, `.remediation_backups/step27/REMEDIATION_STATE.md.bak`.
  - **الملفات المعدّلة:**
    - `frontend/index.html`: إزالة جميع المواضع الـ `51` لـ `#FF5E1F` و`rgba(255, 94, 31, ...)` واستبدالها بتوكنز الثيم (`var(--accent)`، `var(--flame-soft)`، `var(--ink)`)؛ رفع تباين `Violet Light` (`L89-90`: `--ok: #047857` بتباين `5.48:1` و`--warn: #B45309` بتباين `5.02:1`)؛ ربط `Chart.js` بألوان الثيم الحية عبر `getComputedStyle` ورفع `cutout` إلى `'76%'` مع إعادة الرسم التلقائي داخل `applyUiTheme()` و`darkModeBtn`؛ تعميم `.num` على القيم المالية في التقارير والفواتير والمصاريف والسلة؛ رفع 33 موضعاً لـ `text-[10px]` إلى `text-[11px]`؛ استبدال رموز الواجهة (`✕`, `⚠️`, `ⓘ`, `📅`) بأيقونات `Lucide` مع الإبقاء على إيموجي قوالب واتساب.
    - `dist/mashroui-min-beiti-v2.html` (`253,013 bytes`).
    - `tests/platform.test.js` (الاختبار `36. [STEP 27]`).
  - **نتائج الاختبارات الفعلية:** `npm run build:standalone` **ناجح** | `npm test` **30 / 30 ناجح (0 فشل)** خلال `27635.28 ms` (`0 Regression`).

- [x] **STEP 28 — إمكانية الوصول (`WCAG 2.1 AA`) + صمود `Break-UI` + ضبط الحركة (`accessibility-review` + `break-ui` + `animation-performance` + `design-critique`)** (`31 / 31` ناجح | `dist/`: `259,398 bytes`)
  - **النسخ الاحتياطية:** `.remediation_backups/step28/index.html.bak`, `.remediation_backups/step28/mashroui-min-beiti-v2.html.bak`, `.remediation_backups/step28/platform.test.js.bak`, `.remediation_backups/step28/REMEDIATION_STATE.md.bak`.
  - **الملفات المعدّلة:**
    - `frontend/index.html`: تغطية `100%` من عناصر الإدخال الساكنة (`87 / 87`) بـ `aria-label` و`maxlength` واقعي، إضافة `.skip-link` و`id="mainContent"`، إضافة `aria-current="page"` داخل `switchTab()`، إضافة `Focus Trap` + إعادة التركيز لـ `lastModalTrigger` للنوافذ الست عبر `MutationObserver` + معالج `Tab`، توسيع مساحة اللمس (`44×44px`) لـ `.theme-dot-btn::after` وأزرار حذف المصاريف، إضافة `onerror` لصور المنتجات و`min-w-0 flex-1 wrap-any` لصفوف الفواتير/المصاريف/سجل التدقيق، إزالة الشرطتين اليتيمتين `—` في CAC/ROAS، حل تعارض `button:not(.theme-dot-btn):active`، إزالة انتقال `body` الثقيل، وتنعيم `.toast` بـ `cubic-bezier(0.23, 1, 0.32, 1)`.
    - `dist/mashroui-min-beiti-v2.html` (`259,398 bytes`).
    - `tests/platform.test.js` (الاختبار `37. [STEP 28]`).
  - **نتائج الاختبارات الفعلية:** `npm run build:standalone` **ناجح** | `npm test` **31 / 31 ناجح (0 فشل)** خلال `27416.11 ms` (`0 Regression`).

- [x] **STEP 29 — إلغاء `Tailwind Play CDN` وتوليد CSS مضمّن محلياً بلا تبعيات خارجية (`Zero-Dependency Offline CSS`)** (`32 / 32` ناجح | `dist/`: `270,326 bytes`)
  - **النسخ الاحتياطية:** `.remediation_backups/step29/index.html.bak`, `.remediation_backups/step29/build-standalone.js.bak`, `.remediation_backups/step29/mashroui-min-beiti-v2.html.bak`, `.remediation_backups/step29/platform.test.js.bak`, `.remediation_backups/step29/REMEDIATION_STATE.md.bak`.
  - **الملفات المعدّلة/المنشأة:**
    - `frontend/tailwind-offline-compiler.js` (جديد، صفر تبعيات خارجية): يستخرج جميع كلاسات Tailwind المستخدمة في `frontend/index.html` (الثابتة والديناميكية) ويولّد ورقة CSS مضغوطة (`269` كلاساً في `10,952 bytes` فقط بدلاً من `+300 KB` JS، مع Preflight و`sm/md/lg` و`hover`).
    - `frontend/build-standalone.js`: يولّد ويتحقق من تغطية `100%` (صفر كلاسات مفقودة) ويحقن `<style id="tw-offline-compiled">` تلقائياً في `frontend/index.html` و`dist/mashroui-min-beiti-v2.html` عند كل `npm run build:standalone`.
    - `frontend/index.html` و`dist/mashroui-min-beiti-v2.html` (`270,326 bytes`): إزالة `<script src="https://cdn.tailwindcss.com/3.4.17" defer></script>` بالكامل وتضمين `<style id="tw-offline-compiled">`.
    - `tests/platform.test.js` (الاختبار `38. [STEP 29]`).
  - **نتائج الاختبارات الفعلية:** `npm run build:standalone` **ناجح** (`269` كلاساً · `10,952 bytes` CSS) | `npm test` **32 / 32 ناجح (0 فشل)** خلال `27645.07 ms` (`0 Regression`).


### PHASE 8 — معالجة نتائج التدقيق الهندسي الشامل (5 طبقات · `STEP 30`–`STEP 38`)
> **القرارات التصميمية والتشغيلية المعتمدة من المستخدم (2026-11-27):**
> 1. **صور المنتجات (`STEP 34`):** خيار ب — الرفع إلى **Supabase Storage** (المجاني حتى `1 GB`) مع ضغط WebP ذكي (`<= 100 MB` لـ `10,000+` صورة عند الحاجة) مع إبقاء بديل محلي آمن في وضع العمل المحلي.
> 2. **قراءة المتجر العام (`STEP 32`):** خيار ب — إنشاء `VIEW` عام آمن في PostgreSQL يعرض الأعمدة العامة فقط ويخفي أعمدة التكلفة الداخلية.
> 3. **جلسة المتصفح (`STEP 33`):** خيار أ — الإبقاء على Bearer Token الحالي مع تفعيل ترويسات `CSP` و`HSTS` و`X-Frame-Options` و`Referrer-Policy` و`X-Content-Type-Options`.
> 4. **عرض الطلبيات والفواتير على الكمبيوتر (`STEP 35`):** خيار أ — إضافة جدول منضبط (`hidden lg:table`) على الشاشات الكبيرة مع بقاء البطاقات للجوال والتابلت.
> 5. **مكتبتا `Chart.js` و`Lucide` (`STEP 34`/`STEP 35`):** خيار أ لـ `Chart.js` (تأجيل التحميل عند تبويب المالية + SRI) وخيار ب للأيقونات (تضمين أيقونات SVG المستخدمة محلياً للعمل دون إنترنت).
> 6. **مجلد `.remediation_backups/` (`STEP 33`):** يبقى احتياطياً محلياً فقط ويُستبعد من النشر السحابي عبر `.gitignore` و`.dockerignore`.

- [x] **STEP 30 — تحصين الأمان والذاكرة المؤقتة بالخادم (`Prototype Pollution` + `Dirty Cache` + صلاحيات `staff` + `SmtpMailer` + `Rate Limit` + `CSV` + `savedProducts` + `cleanId`)** (`33 / 33` ناجح)
  - **النسخ الاحتياطية:** `.remediation_backups/step30/index.js.bak`, `.remediation_backups/step30/mailer.js.bak`, `.remediation_backups/step30/finance.js.bak`, `.remediation_backups/step30/migration.js.bak`, `.remediation_backups/step30/storage.js.bak`, `.remediation_backups/step30/platform.test.js.bak`, `.remediation_backups/step30/REMEDIATION_STATE.md.bak`.
  - **الملفات المعدّلة:**
    - `server/index.js`: إضافة `FORBIDDEN_KEYS` وحماية `PUT /api/customers/:key/notes` من `Prototype Pollution`، نقل `mutateFn(state)` داخل `try/catch` في `withTenantMutation` لإبطال الكاش عند أي خطأ، إضافة `requireOwner(session)` لمنع `staff` من التصدير والإعدادات والحذف وسجل التدقيق (`403`)، إضافة `checkAuthRateLimit` لـ `login`/`register` وحد مستقل لكل IP على `forgot-password`، تغليف `register` مع التراجع بـ `withSystemLock` وحفظ الحالة النظيفة عند الفشل، وتضييق مطابقة مسارات `/api/orders/:id/deliver|cancel|return`.
    - `server/mailer.js`: هروب HTML لـ `name` في `sendPasswordResetEmail`، ورفض `/[\r\n<>]/` في `cleanTo` و`envelopeFrom` داخل `sendMail`.
    - `src/core/finance.js`: تحييد حقن صيغ Excel (`^[=+\-@\t\r]`) داخل `exportFinancialCSV`.
    - `src/core/migration.js`: تعقيم `savedProducts[].img` عبر `sanitizeImageUrl`.
    - `server/storage.js`: رفض `tenantId` الفارغ/غير الصالح (`!cleanId`) في `DiskPersistenceAdapter`.
    - `tests/platform.test.js`: إضافة الاختبار السلوكي `39. [STEP 30]`.
- [x] **STEP 31 — إصلاح سلامة العمليات المالية والمخزنية والـ Edge Cases** (`34 / 34` ناجح)
  - **النسخ الاحتياطية:** `.remediation_backups/step31/*.bak` (11 ملفاً).
  - **الملفات المعدّلة:**
    - `src/core/orders.js`: التحقق المسبق من الحالة والعربون وتوليد `orderNo` بـ `Math.max` في `createOrder`؛ قفل تعديل المبالغ والبنود للطلبيات المفوترة والمنتهية في `updateOrder`؛ منع إلغاء `returned` وتمرير `skipInvoiceUpdate: true` في `cancelOrder`؛ اشتراط `delivered` وتنفيذ `recordReturn` قبل تعديل الحالة والمخزون في `returnOrder`.
    - `src/core/inventory.js`: تسجيل `actualDelta = newQty - prevQty` في `recordStockMovement` لمنع المخزون الوهمي؛ وترشيح `consumed30d` في `getInventoryAnalytics` لآخر 30 يوماً فقط عبر `daysBetweenISO`.
    - `src/core/finance.js`: حصر `codTotal` في `payMethod === 'cod'`.
    - `src/core/migration.js` و`server/storage.js`: اشتقاق `returnedAmount` لكل فاتورة من المرتجعات وطرحه من `remaining` عند التحميل والاستيراد.
    - `src/core/supabase-auth.js`: توحيد مخرجات `listProjectMembers` بربطها مع `user_profiles`.
    - `server/index.js`: منع حذف الطلبية المفوترة/المدفوعة/المخصومة، وحذف قيود `ledger` المرتبطة بالمصروف عند حذفه مع تسجيل `auditLog`.
    - `src/core/subscriptions.js` و`src/core/auth.js`: اشتراط `days > 0` في `renewSubscription` ومنع `RangeError` في `verifyPassword`.
    - `tests/platform.test.js`: إضافة الاختبار السلوكي `40. [STEP 31]`.
- [x] **STEP 32 — ترحيل قاعدة البيانات `Migration 010`** (`35 / 35` ناجح)
  - **النسخ الاحتياطية:** `.remediation_backups/step32/platform.test.js.bak`, `.remediation_backups/step32/REMEDIATION_STATE.md.bak`.
  - **الملفات المنشأة/المعدّلة (دون أي مساس بـ `001`–`009`):**
    - `supabase/migrations/010_audit_hardening_and_perf.sql` (جديد): إصلاح `deliver_order_atomic` (`ON CONFLICT (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`، منع تصادم `invoice_no`، ترتيب `ORDER BY` قبل `FOR UPDATE`، `SET search_path = public`، سحب صلاحية `anon`)؛ تغليف `(SELECT auth.uid())` وتحصين `search_path` في الدوال والسياسات؛ فصل `subscriptions_admin_write` عن `SELECT`؛ إسقاط `products_public_storefront_read` وإنشاء `VIEW public.products_public_storefront` بدون أعمدة التكلفة (قرار المستخدم #2)؛ إضافة `pg_advisory_xact_lock` في `save_tenant_snapshot_atomic`؛ حذف الفهارس الـ 3 الزائدة؛ وإضافة قيود `CHECK` (`NOT VALID` + `VALIDATE`).
    - `tests/platform.test.js`: إضافة الاختبار `41. [STEP 32]`.
- [x] **STEP 33 — جاهزية الإطلاق والنشر الإنتاجي (`deploy-checklist`)** (`36 / 36` ناجح)
  - **النسخ الاحتياطية:** `.remediation_backups/step33/*.bak` (6 ملفات).
  - **الملفات المعدّلة/المنشأة:**
    - `server/index.js`: قارئ `.env` خفيف بلا تبعيات؛ `buildSecurityHeaders` (`CSP`, `HSTS`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`) على HTML وJSON وCSV والنسخ الاحتياطي (قرار المستخدم #3)؛ `getClientIp` بدعم `TRUST_PROXY`/`X-Forwarded-For`؛ مسارات `/robots.txt` (`200`) و`/favicon.ico` (`204`)؛ إصلاح `isDirectEntry` لـ Windows CMD؛ ربط `HOST` (`0.0.0.0` في الإنتاج)؛ والإغلاق الآمن (`SIGTERM`/`SIGINT`) مع انتظار الأقفال ومعالجة `unhandledRejection`/`uncaughtException`.
    - `server/mailer.js`: رفض `smtp.example.com` و`*.example.com` في `isConfigured()`.
    - `.gitignore` و`.dockerignore` (جديدان): استبعاد `.remediation_backups/` و`.env` و`data/` و`review/` من النشر السحابي (قرار المستخدم #6).
    - `.env.example` و`docs/RUN_AND_DEPLOY_GUIDE.md`: توثيق `HOST`, `TRUST_PROXY`, `DATA_DIR`, `MAX_PRODUCT_IMAGE_KB`, `RUN_LIVE_SUPABASE_TESTS` وإضافة الترحيلات `007`–`010` وقسم `Rollback Plan`.
    - `tests/platform.test.js`: إضافة الاختبار السلوكي `42. [STEP 33]`.
- [x] **STEP 34 — إصلاح العطل الحي بالواجهة وأداء `speed-engineer` (`Tier S`)** (`37 / 37` ناجح)
  - **النسخ الاحتياطية:** `.remediation_backups/step34/*.bak` (6 ملفات).
  - **الملفات المعدّلة:**
    - `frontend/index.html` و`dist/mashroui-min-beiti-v2.html`: إصلاح خطأ وقت التشغيل `refreshIcons()` → `icons()` (`L1862`)؛ إزالة `Chart.js` من `<head>` وتحميله كسولاً عند تبويب المالية فقط (قرار #5أ)؛ ضغط صور المنتجات إلى `360×360` WebP (`<= 12 KB`/صورة لتناسب `10,000+` صورة تحت `100 MB` مع بديل JPEG) وتصحيح `width="320" height="320"` واستبدال رابط `mashroui.ly` بـ `window.location.origin`؛ تغليف الأزرار الـ 10 الحساسة بـ `withBtnPending`؛ تحديث الحالة موضعياً من ردود API؛ وتحويل حلقات `deductOrderStock`/`restoreOrderStock`/`renderCommandCenter` إلى `Map`.
    - `server/storage.js` و`server/index.js`: إضافة `uploadProductImage()` إلى `SupabasePersistenceAdapter` لرفع صور المنتجات إلى Supabase Storage وتخزين الرابط العام فقط (قرار #1ب) مع بديل محلي آمن؛ تحويل `recipes`/`orderItems` إلى `Map` في `loadTenantState`؛ إزالة تكرار `verifySession` عبر `requireAdmin`/`requireOwner`؛ وترقيم `/api/admin/dashboard`.
    - `tests/platform.test.js`: إضافة الاختبار `43. [STEP 34]`.
- [x] **STEP 35 — تباين WCAG AA والوضع الداكن والتوكنز والأيقونات وجدول الكمبيوتر** (`38 / 38` ناجح)
  - **النسخ الاحتياطية:** `.remediation_backups/step35/*.bak` (5 ملفات).
  - **الملفات المعدّلة:**
    - `frontend/index.html` و`dist/mashroui-min-beiti-v2.html`: إضافة توكنز `html.dark` الدلالية (`--ok`, `--warn`, `--err` وخلفياتها)؛ رفع تباين `t-violet` وأزرار الهيرو (`.hero-cta`, `.hero-sec-btn`) وأزرار واتساب (`#15803D`) وماسنجر (`#1565C0`)؛ إزالة `btn-flame` و`text-sky-600` و`text-orange-50`؛ إزالة `unpkg.com/lucide` بالكامل وتضمين قاموس `SVG_ICONS` محلياً (`27` أيقونة SVG بلا تبعية خارجية — قرار #5ب)؛ ربط `seg-meter` بنسبة التحصيل الفعلية؛ إضافة `tooltip` متوافق مع الثيم في `Chart.js`؛ تعميم `.num` على KPIs وحاسبة التسعير؛ وإضافة جدول الكمبيوتر (`hidden lg:block` + `<table>`) للطلبيات والفواتير مع إبقاء البطاقات للجوال والتابلت (قرار #4أ).
    - `frontend/tailwind-offline-compiler.js`: إزالة `btn-flame` من `IGNORE_TOKENS` ودعم كلاسات الجدول والتقاط كلاسات الألوان في متغيرات JS.
    - `tests/platform.test.js`: إضافة الاختبار `44. [STEP 35]`.
- [x] **STEP 36 — تأكيد الإجراءات الهدّامة والنماذج والـ Empty States ومزامنة الرابط** (`39 / 39` ناجح)
  - **النسخ الاحتياطية:** `.remediation_backups/step36/*.bak` (4 ملفات).
  - **الملفات المعدّلة:**
    - `frontend/index.html` و`dist/mashroui-min-beiti-v2.html`: إضافة نافذة تأكيد داخلية `#confirmModal` (`role="alertdialog"`) ودالة `confirmAction()` وربط جميع الإجراءات الـ 6 الهدّامة بها (حذف طلبية/مصروف/منتج، إلغاء/مرتجع طلبية، واستيراد نسخة احتياطية)؛ إضافة `setFieldError()`/`clearFieldErrors()` مع `aria-invalid="true"`؛ مزامنة التبويب والفرع مع `location.hash` ومستمع `hashchange`؛ وإضافة `emptyStateHtml()` للقوائم الخمس الخالية.
    - `tests/platform.test.js`: إضافة الاختبار `45. [STEP 36]`.
- [x] **STEP 37 — صمود `Break-UI` وإمكانية الوصول وتجربة الجوال والحركة** (`40 / 40` ناجح)
  - **النسخ الاحتياطية:** `.remediation_backups/step37/*.bak` (4 ملفات).
  - **الملفات المعدّلة:**
    - `frontend/index.html` و`dist/mashroui-min-beiti-v2.html`: إضافة `<meta name="color-scheme">` و`#dynamicThemeColor` وتحديثه ديناميكياً مع `aria-pressed`؛ توسيع أهداف اللمس (`min-height: 44px` على `pointer: coarse`) وإضافة `env(safe-area-inset-top/bottom)` و`overscroll-behavior: contain`؛ تكييف `<header>` على `320px` عبر `flex-wrap` و`.header-search-wrap`؛ تهريب `'` في `esc()`؛ إضافة `aria-label` و`maxlength` لحقول CRM والأكاديمية وأزرار `+`/`-` وحذف المكونات؛ إظهار أيقونة بديلة عند `onerror` للصور؛ تحصين `Focus Trap` ليشمل `confirmModal` ويرد التركيز الهارب؛ وتوحيد منحنى `.btn-primary` على `cubic-bezier(0.23, 1, 0.32, 1)`.
    - `tests/platform.test.js`: إضافة الاختبار `46. [STEP 37]`.
- [x] **STEP 38 — توسيع التغطية السلوكية للاختبارات (`verification-before-completion`)** (`41 / 41` ناجح)
  - **النسخ الاحتياطية:** `.remediation_backups/step38/*.bak` (3 ملفات).
  - **الملفات المعدّلة:**
    - `package.json`: إضافة سكربت `"test:e2e": "python3 tests/browser_e2e.py"`.
    - `tests/platform.test.js`: إضافة فرض تطابق `frontend/index.html === dist/mashroui-min-beiti-v2.html` في الاختبار `38`، وإضافة الاختبار السلوكي HTTP `47. [STEP 38]` لتغطية المسارات الـ 7 غير المختبرة مسبقاً (`/api/subscription/status`, `/api/inventory/audit`, `/api/inventory/movements`, `/api/orders/:id/cancel`, `/api/finance/audit-log`, `/api/finance/export.csv`, `/api/marketing/generate-ad`) مع التحقق من عزل المستأجرين.

---

## مشكلات إضافية مكتشفة خارج النطاق الحالي (للمراجعة لاحقاً)
- ~~1. تفاعل `recordPayment` مع `returnedAmount` (`src/core/finance.js:189, 199, 268-270`)~~ — **تمت معالجته في `STEP 12B`**.
- ~~2. مسار المرتجع المحلي في الواجهة (`frontend/index.html:2705-2713`)~~ — **تمت معالجته في `STEP 12B`**.
- ~~3. رسوم التوصيل في `returnOrder` (`src/core/orders.js:243`)~~ — **تمت معالجته في `STEP 18B`**.

## المرحلة التاسعة (Phase 9 — الثيمات الثلاثة المخصصة وتحديث التبويبات الخمسة)
- [x] **STEP 39 (مكتمل):** ترقية شريط التبويبات الفرعية (`.seg-bar` / `.seg-btn`) إلى شرائح عصرية قابلة للتمرير، وإضافة القوالب الثلاثة المخصصة لمركز القيادة (`#cmdThemeShowcase`: نبض البنفسجي، الزمرد الملكي، الصفاء السحابي) مع زر إخفاء الأرقام المالية واختصارات التنقل السريع (`42 / 42` اختبار ناجح).
- [x] **STEP 40 (مكتمل):** تحديث تبويب التشغيل (`viewOps`): أيقونات شرائح التبويب الفرعية، تكيّف بطاقات الطلبيات مع الثيمات الثلاثة (مؤشرات 3 أعمدة + شريط `seg-meter` ثلاثي في الزمردي، أيقونات `.tx-ico` في البنفسجي والسحابي)، طيّ نماذج إضافة المخزون والمشتريات في أدراج قابلة للفتح (`invAddDrawer`/`invPoDrawer`)، أشرطة مستوى المخزون، وصور رمزية في CRM (`43 / 43` اختبار ناجح).
- [x] **STEP 40B (مكتمل):** إزالة الهيدر الملوّن المكرر من أعلى مركز القيادة (`#cmdTitleBar` خفيف لإبراز هوية كل ثيم)، توسيع القائمة الجانبية إلى 8 تبويبات رئيسية موزّعة بوضوح مع مزامنة `syncSidebarActive()`، وجعل السايدبار متحركة (تُفتح وتُغلق بسلاسة على الكمبيوتر والتابلت عبر `#sidebarToggleBtn` مع حفظ الحالة)، ونقل مبدّل الثيمات `#themeSwitcherBar` من الشريط العلوي إلى نافذة «الحساب والإعدادات»، وإكمال تغطية 100% من أيقونات `SVG_ICONS` محلياً (`44 / 44` اختبار ناجح).
- [x] **STEP 41 (مكتمل):** تحديث تبويب المالية (`viewFinance`): إضافة أيقونات الشرائح الفرعية، بطاقة ذروة المبيعات الأسبوعية + عدّاد صحة هامش الربح نصف الدائري (`#finHealthShowcase`)، إصلاح شرط `finSub === 'reports'` لتحميل `Chart.js`، تحويل بطاقات الفواتير لنمط الإيصال المالي (`.rcp-row`)، وطيّ نماذج الفواتير والمصاريف والديون في أدراج سريعة (`45 / 45` اختبار ناجح).
- [x] **STEP 42 (مكتمل):** تحديث تبويب المتجر والتسعير (`viewStore`): أيقونات الشرائح الفرعية، بطاقة عرض المتجر المستقل (`#storeShowcaseCard`) مع 3 أزرار دائرية سريعة (`#copyStoreLinkBtn`، واتساب، إدارة المنتجات)، طيّ إعدادات المتجر وإضافة المنتج في أدراج سريعة (`storeSettingsDrawer`/`storeAddProdDrawer`)، وتحويل حاسبة التسعير إلى بطاقة إيصال تفصيل التكاليف (`#calcReceiptCard`) (`46 / 46` اختبار ناجح).
- [x] **STEP 43 (مكتمل — إغلاق المرحلة التاسعة):** تحويل شريط تبويب النمو والتسويق (`viewGrowth`) إلى 6 شرائح قابلة للتمرير بالأيقونات، إضافة شريط تقدّم الأكاديمية (`#academyProgressWrap`)، إضافة شريط مؤشرات الحملات (`#cmpSummaryGrid`) وطيّ نموذج الحملة في درج `#cmpCreateDrawer` (`47 / 47` اختبار ناجح).
- [ ] **المراحل القادمة المعتمدة:** المرحلة 10 (`STEP 44`–`STEP 45`: لوحة الإدارة المعزولة `/admin`)، المرحلة 11 (`STEP 46`–`STEP 48`: القطاعات الـ 6 + تسوية التوصيل والدفع الليبي + التقارير الـ 8)، المرحلة 12 (`STEP 49`–`STEP 50`: دراسة الجدوى الاحترافية + مدرب التسويق الذكي).

### STEP 47 — قنوات الدفع الليبية + شركات التوصيل والتخزين (Fulfillment) + الشحن على الزبون + القطاع المخصص وأسعار الصرف اليومية — **COMPLETED**
- **Files Created/Modified:** `src/core/treasury.js` (جديد), `src/core/sectors.js`, `src/core/orders.js`, `src/core/finance.js`, `src/core/migration.js`, `server/index.js`, `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/platform.test.js`.
- **Key Features:**
  - 6 خزائن قنوات دفع ليبية (`cash`, `bank_lypay`, `wallet_sadad`, `wallet_mobicash`, `pos_tadawul`, `courier_cod`) + تحويل داخلي بين القنوات بدون تشويه الأرباح (`POST /api/treasury/transfer`, `GET /api/treasury/summary`).
  - دليل شركات التوصيل وشركات التخزين والشحن (`courier` vs `fulfillment` مثل درب السبيل وڤانكس) مع `shippingPayer` (`customer` vs `merchant`) وتسوية عهدة الـ COD واقتطاع رسوم التخزين والرواجع كمصروف تشغيلي دقيق (`POST /api/logistics/partners`, `POST /api/logistics/settle`).
  - مؤشر موثوقية العميل ومخاطر الراجع (`GET /api/crm/return-risk`).
  - إضافة القطاع السابع `custom` («نشاط عام / مخصص») وإعدادات أسعار الصرف اليومية الافتراضية (`USD`/`EUR`/`TRY`) داخل نافذة الإعدادات مع تعبئة تلقائية للطلبات المسبقة الجديدة فقط.
- **Verification:** `npm run build:standalone` (281 Tailwind utilities, `355,160` bytes) + `npm test` (**51 / 51 PASS**, 0 fail, 0 skipped).

### STEP 47B — الدفع المختلط (Split Payment) + الموردون وفواتير الشراء + الموظفون والرواتب والسُلف (Lite Payroll) — **COMPLETED**
- **Files Created/Modified:** `src/core/procurement.js` (جديد), `src/core/payroll.js` (جديد), `src/core/treasury.js`, `src/core/migration.js`, `server/index.js`, `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/platform.test.js`.
- **Key Features:**
  - الدفع المختلط / المقسّم على أكثر من قناة (`recordSplitPayment` + `POST /api/finance/split-payment` + قناة ثانية اختيارية في `#paymentModal`).
  - دليل الموردين وفواتير الشراء (نقدي / آجل / جزئي / مختلط + زيادة المخزون تلقائياً + سداد ذمم الموردين) عبر `/api/procurement/*`.
  - الموظفون والسُلف والرواتب (`Lite Payroll`): السُلفة عهدة لا تُضخّم المصاريف حتى التسوية، والراتب يُسجَّل إجماليه تحت «رواتب وأجور» مع خصم السُلف المفتوحة تلقائياً وصرف الصافي عبر قناة واحدة أو عدة قنوات، ومنع تكرار صرف الشهر، عبر `/api/payroll/*`.
- **Verification:** `npm run build:standalone` + `npm test` (**52 / 52 PASS**, 0 fail, 0 skipped).

### STEP 48 — ختام المرحلة 11: التقارير القرارية الثمانية + كتالوج واتساب PDF + كوبونات الخصم + إزالة cmdTitleBar وإصلاح البحث — **COMPLETED**
- **Files Created/Modified:** `src/core/reports.js` (جديد), `src/core/migration.js`, `server/index.js`, `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/platform.test.js`.
- **Key Features:**
  - التقارير القرارية الـ 8 القابلة للطباعة (`buildDecisionReportsBundle` + `GET /api/reports/bundle` + `#finReportsHub`).
  - نظام كوبونات الخصم (`upsertCoupon`, `applyCouponCode` + `/api/coupons*` + `#storeCouponsPanel`) + زر طباعة كتالوج واتساب PDF (`#storePrintCatalogBtn`).
  - إزالة هيدر `#cmdTitleBar` بالكامل من جميع الثيمات ونقل زري `+ طلبية` و`PDF` إلى الشريط العلوي، وإصلاح تداخل أيقونة البحث مع النص في `#globalSearchInput` (`padding-right: 2.65rem`).
- **Verification:** `npm run build:standalone` + `npm test` (**53 / 53 PASS**, 0 fail, 0 skipped).

### STEP 49 — تبويب دراسة الجدوى الاحترافية («دراسة الجدوى الاحترافية» — المرحلة 12) — **COMPLETED**
- **Backups:** `.remediation_backups/step49/` (`migration.js.bak`, `index.js.bak`, `index.html.bak`, `mashroui-min-beiti-v2.html.bak`, `platform.test.js.bak`, `REMEDIATION_STATE.md.bak`).
- **Files Created/Modified:** `src/core/feasibility.js` (جديد), `src/core/migration.js`, `server/index.js`, `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/platform.test.js`, `REMEDIATION_STATE.md`.
- **Key Features:**
  - محرك حسابات جدوى بدقة الدرهم الليبي (3 خانات عشرية عبر `money.js`): نقطة التعادل بالوحدات والدينار الليبي واليومية، فترة الاسترداد بالأشهر، العائد السنوي `ROI %`، وهامش المساهمة الصافي بعد احتساب نسبة المرتجعات/الهدر المتوقعة.
  - 3 سيناريوهات تلقائية (متحفظ `65%` / واقعي `100%` / متفائل `135%`) مع مقارنة شاملة للإيراد والربح والهامش وفترة الاسترداد و`ROI`.
  - توقعات التدفق النقدي الشهرية لـ 6 و12 شهراً للسيناريو الواقعي مع تمييز شهر عبور نقطة استرداد رأس المال التأسيسي.
  - درجة جدوى المشروع (`0–100`) مع توصية تنفيذية واضحة وأهم تحذيرين عمليين للسوق الليبي مع حلول مقترحة.
  - تبويب مستقل (`#viewFeasibility` في القائمة الجانبية وشريط الجوال) مع زر سحب تلقائي من حاسبة التسعير (`#feasPullCalcBtn`)، وحفظ عبر `GET /api/feasibility` و`POST /api/feasibility/calculate`، وزر تصدير وطباعة PDF احترافي (`#feasPrintPdfBtn`).
- **Verification:** `npm run build:standalone` (`282` كلاس Tailwind محلي · `11,538 bytes` CSS · `424,003 bytes` متطابق بايت-لبايت مع `frontend/index.html`) + `npm test` (**54 / 54 PASS**, 0 fail, 0 skipped, 0 regressions).

### STEP 50 — مدرب التسويق الذكي («Intelligent Marketing Coach» — ختام المرحلة 12) — **COMPLETED**
- **Backups:** `.remediation_backups/step50/` (`marketing.js.bak`, `migration.js.bak`, `index.js.bak`, `index.html.bak`, `mashroui-min-beiti-v2.html.bak`, `platform.test.js.bak`, `REMEDIATION_STATE.md.bak`).
- **Files Modified:** `src/core/marketing.js`, `src/core/migration.js`, `server/index.js`, `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/platform.test.js`, `REMEDIATION_STATE.md`.
- **Key Features:**
  - تحليل الحملات (`analyzeCampaigns`): الإنفاق، الإيرادات، الطلبات، العملاء المحتملون، `ROAS`/`CAC` بدون قيم مضللة عند نقص البيانات، التمييز الصارم بين الإيراد والربح الصافي، عدم افتراض نسبة كل طلبات المتجر للإعلانات، ومنع تصنيف أي حملة ذات هامش مساهمة سلبي كحملة ناجحة.
  - تحليل المنتجات للتسويق (`analyzeProductsForMarketing`): ترتيب المنتجات المؤهلة حسب هامش المساهمة والطلب الفعلي، استبعاد المنتجات الخاسرة تلقائياً حتى لو ارتفعت مبيعاتها، وتحليل تغيّر تكلفة المواد الخام.
  - خطة التسويق الأسبوعية (`buildWeeklyMarketingPlan`): جدول أسبوعي، جمهور مستهدف، قناة مقترحة، أفكار إعلانية ليبية، ميزانية قابلة للتعديل مع توضيح الافتراضات، ومؤشرات نجاح KPIs.
  - التعلم من النتائج وإدارة التوصيات (`buildMarketingRecommendations`, `updateRecommendationDecision`, `buildLearningReport`): توصيات غير مكررة (`dedupeKey`) مدعومة بالأدلة الرقمية مع قبول/تأجيل/رفض دون حذف أي حملة، مقارنة النتائج بالتوقعات، وإقرار صريح بعدم وجود تعلم آلي تلقائي (`isAutomatedML: false`) وعدم نشر أي إعلان دون موافقة المستخدم.
  - مسارات الخادم المعزولة بالمستأجر: `GET /api/marketing/coach` و`POST /api/marketing/coach/recommendations/decision` + واجهة `#growthSubCoach` مع بديل محلي Offline وتطابق بايت-لبايت للنسخة المستقلة.
- **Verification:** `npm run build:standalone` (`285` كلاس Tailwind محلي · `11,709 bytes` CSS · `454,243 bytes` متطابق بايت-لبايت مع `frontend/index.html`) + `npm test` (**55 / 55 PASS**, 0 fail, 0 skipped, 0 regressions).

### STEP 51 — إصلاحات سلامة المحاسبة والتقارير والـ UUID والترحيل وحفظ الإعدادات — **COMPLETED**
- **Backups:** `.remediation_backups/step51/` (`reports.js.bak`, `finance.js.bak`, `treasury.js.bak`, `migration.js.bak`, `index.js.bak`, `platform.test.js.bak`, `REMEDIATION_STATE.md.bak`).
- **Files Modified:** `src/core/reports.js`, `src/core/finance.js`, `src/core/treasury.js`, `src/core/migration.js`, `server/index.js`, `tests/platform.test.js`, `REMEDIATION_STATE.md`.
- **Key Fixes:**
  - `src/core/reports.js`: إصلاح قراءة `fin.netRevenue` و`fin.totalCashIn`/`fin.totalCashOut` في `buildDecisionReportsBundle` (كانت تظهر `0` دائماً)، وتوحيد التقرير #5 («ولاء العملاء والراكدون >30 يوماً») مع `buildCustomerDirectory` من `crm.js` مع احترام تاريخ الطلبية التاريخي.
  - `src/core/finance.js`: تمرير `method` إلى `addLedgerEntry` في `recordPayment()` و`recordExpense()` لتوجيه كل دفعة ومصروف إلى قناة الدفع الليبية الصحيحة بدلاً من `cash` الافتراضي.
  - `src/core/treasury.js`: إضافة قيد تخفيض (`direction: 'out'`) على `courier_cod` داخل `settleCourierBalance()` لمنع تضخم رصيد عهدة شركات التوصيل بعد التسوية.
  - `src/core/migration.js`: الحفاظ على اتجاهات `in`/`out` وحقلي `method`/`accountId` في `ledger`، والحفاظ على `variants` في `menuItems` و`variantLabel`/`customNote`/`preOrder` في `bookings` عند الاستيراد والترحيل.
  - `server/index.js`: استبدال معرّفات `auditLog` غير المتوافقة مع UUID عند حذف الطلبية (`L1027`) والمصروف (`L1199`) بـ `generateUUID()`، وحفظ `businessSector` و`fxRates` و`storeDeliveryFee` و`storeReturnPolicy` و`storePaymentMethods` في `PUT /api/project/settings`.
- **Verification:** `npm test` (**56 / 56 PASS**, 0 fail, 0 skipped, 0 regressions) | `frontend/index.html === dist/mashroui-min-beiti-v2.html` (`454,243 bytes` دون مساس بالواجهة).

### STEP 52 — توحيد التخزين السحابي (`Migration 011` + `server/storage.js` لكيانات المراحل 10–12 مع RLS) — **COMPLETED**
- **Backups:** `.remediation_backups/step52/` (`storage.js.bak`, `platform.test.js.bak`, `REMEDIATION_STATE.md.bak`).
- **Files Created/Modified:** `supabase/migrations/011_phase10_12_persistence_and_rls.sql` (جديد دون المساس بـ `001`–`010`), `server/storage.js`, `tests/platform.test.js`, `REMEDIATION_STATE.md`.
- **Key Features:**
  - `supabase/migrations/011_phase10_12_persistence_and_rls.sql`: إنشاء 9 جداول جديدة (`activation_vouchers`, `platform_announcements`, `logistics_partners`, `courier_settlements`, `purchase_invoices`, `employees`, `employee_advances`, `salary_payments`, `coupons`) مع RLS كامل بـ `(SELECT auth.uid())` وفهارس Tier S؛ توسعة `project_settings` (`ui_theme`, `refund_delivery_on_return`, `business_sector`, `fx_rates`, `feasibility`, `marketing_coach`) و`products` (`variants_json`) و`orders` (`shipping_payer`, `variant_label`, `custom_note`, `pre_order_json`) و`financial_ledger` (`method`, `account_id`, دعم `in`/`out`) و`marketing_campaigns` (`meta_json`)؛ تحديث `save_system_state_atomic` لحفظ القسائم والإعلانات؛ وإضافة `save_tenant_phase11_12_atomic` محمية بـ `assert_service_role_caller` و`pg_advisory_xact_lock` ومقصورة على `service_role`.
  - `server/storage.js`: تحديث `SupabasePersistenceAdapter` (`loadSystemState`, `saveSystemState`, `loadTenantState`, `saveTenantState`, `_validateSnapshotUUIDs`) لقراءة وحفظ جميع جداول وأعمدة المراحل 10–12 مع توافق خلفي كامل مع اختبارات العقد السابقة عبر `_getRowsOptional` و`_callRpcOptional`.
- **Verification:** `npm test` (**57 / 57 PASS**, 0 fail, 0 skipped, 0 regressions) | `frontend/index.html === dist/mashroui-min-beiti-v2.html` (`454,243 bytes`).

### STEP 53 — محرك القرارات التجارية المستقل (`src/core/decision-engine.js` — Phase Intelligence) — **COMPLETED**
- **Backups:** `.remediation_backups/step53/` (`intelligence.js.bak`, `migration.js.bak`, `index.js.bak`, `index.html.bak`, `mashroui-min-beiti-v2.html.bak`, `platform.test.js.bak`, `REMEDIATION_STATE.md.bak`).
- **Files Created/Modified:** `src/core/decision-engine.js` (جديد), `src/core/intelligence.js`, `src/core/migration.js`, `server/index.js`, `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/platform.test.js`, `REMEDIATION_STATE.md`.
- **Key Features:**
  - `src/core/decision-engine.js`: محرك قرارات حتمي مستقل بتمريرة واحدة (`buildDecisionContext` + `evaluateBusinessDecisions` + `updateDecisionStatus`) يغطي أنواع القرارات العشر (`liquidity_risk`, `low_contribution_margin`, `loss_making_product`, `low_stock`, `delayed_orders`, `debt_accumulation`, `low_repeat_rate`, `campaign_underperformance`, `expense_spike`, `growth_opportunity`).
  - التزام كامل بجميع الضوابط الصارمة: فصل تام بين الربح والتدفق النقدي، عدم افتراض سببية الإعلان، معايرة الثقة كقوة دليل بسقف `<= 90` (`evidence_completeness_v1`)، منع التكرار عبر `dedupeKey` + `expiresAt` + auto-resolve، بيان الافتراضات على كل `expectedImpact`، وعدم تنفيذ أي إجراء دون موافقة المستخدم (`requiresUserApproval: true`, `executionMode: 'manual_only'`).
  - تكامل خلفي آمن مع `buildCommandCenterData()` في `src/core/intelligence.js` + مسارات `GET /api/decisions` و`POST /api/decisions/action` معزولة بالمستأجر + عزل UUID و`tenantId` في `src/core/migration.js` + بطاقات `#cmdDecisionsBox` في مركز القيادة مع بديل محلي Offline.
- **Verification:** `npm run build:standalone` (`285` كلاس Tailwind محلي · `11,709 bytes` CSS · `461,248 bytes` متطابق بايت-لبايت مع `frontend/index.html`) + `npm test` (**58 / 58 PASS**, 0 fail, 0 skipped, 0 regressions).

### STEP 54 — المدير المالي الذكي المستقل (`src/core/financial-intelligence.js` — Phase Finance) — **COMPLETED**
- **Backups:** `.remediation_backups/step54/` (`index.js.bak`, `index.html.bak`, `mashroui-min-beiti-v2.html.bak`, `platform.test.js.bak`, `REMEDIATION_STATE.md.bak`).
- **Files Created/Modified:** `src/core/financial-intelligence.js` (جديد دون استبدال `src/core/finance.js`), `server/index.js`, `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/platform.test.js`, `REMEDIATION_STATE.md`.
- **Key Features:**
  - `src/core/financial-intelligence.js`: محرك ذكاء مالي مستقل عبر `money.js` بدقة `0.001 د.ل` يغطي جميع الوظائف الـ 10: توقع السيولة (`7/30/60/90` يوماً)، جدول التحصيلات المتوقعة حسب الاستحقاق واحتمالية التقادم، جدول الالتزامات والموردين والرواتب، هامش المساهمة لكل منتج، مقارنة الربح المحاسبي بالنقد المتاح (`profitIsNotCash: true`)، اكتشاف المصروفات غير المعتادة مقارنة بالفترة السابقة، محاكاة تغير أسعار المواد الخام (`simulateRawMaterialPriceChange`) دون تعديل الحالة، تحليل تغطية المصاريف القادمة، مخاطر السحب الشخصي (`safeOwnerDrawLYD`)، و3 سيناريوهات (متحفظ/واقعي/متفائل) مع بيان الافتراضات ومنع التوقعات عند نقص البيانات.
  - مسارا الخادم المعزولان بالمستأجر: `GET /api/finance/intelligence` و`POST /api/finance/simulate-raw-materials`.
  - لوحة `#finSmartIntelligenceBox` في تبويب المالية بـ `frontend/index.html` مع بديل محلي Offline وتطابق بايت-لبايت مع `dist/mashroui-min-beiti-v2.html`.
- **Verification:** `npm run build:standalone` (`285` كلاس Tailwind محلي · `11,709 bytes` CSS · `469,470 bytes` متطابق بايت-لبايت) + `npm test` (**59 / 59 PASS**, 0 fail, 0 skipped, 0 regressions).

### الخريطة المعتمدة للخطوات القادمة (بانتظار الموافقة خطوة بخطوة)
- [x] **STEP 55 — `PHASE OPERATIONS`:** ذكاء الإنتاج والمخزون والمشتريات (`inventory.js`, `orders.js`, `procurement.js`) — **COMPLETED (`60 / 60 PASS`)**.
- [x] **STEP 56 — `PHASE CRM`:** الاحتفاظ بالعملاء والنمو التجاري للسوق الليبي (`crm.js`, `marketing.js`, `reports.js`) — **COMPLETED (`61 / 61 PASS`)**.
- [x] **STEP 57 — `PHASE AI`:** تكامل مزود الذكاء الاصطناعي الحقيقي (`server/ai-provider.js` — Gemini أولاً + OpenAI لاحقاً) — **COMPLETED (`62 / 62 PASS` محلياً؛ اختبار Gemini الحي محفوظ لـ `test:ai-live` في بيئة الإنترنت)**.
- [x] **STEP 58 — `PHASE SAAS`:** الجاهزية التجارية للباقات وحدود API وتصدير البيانات بعد الانتهاء والدفع اليدوي الموثّق + `Migration 012` — **COMPLETED (`63 / 63 PASS`)**.
- [x] **STEP 59 — بوابة الإطلاق الحي (`Production Release Gate`):** تجهيز `scripts/release-gate.js` و`npm run release:gate` ودليل الإطلاق التفصيلي من الصفر — **READY FOR LIVE EXECUTION (`64 / 64 PASS` محلياً)**.

### STEP 55 — ذكاء الإنتاج والمخزون والمشتريات (`PHASE OPERATIONS`) — **COMPLETED**
- **Backups:** `.remediation_backups/step55/` (`inventory.js.bak`, `orders.js.bak`, `procurement.js.bak`, `index.js.bak`, `index.html.bak`, `mashroui-min-beiti-v2.html.bak`, `platform.test.js.bak`, `REMEDIATION_STATE.md.bak`).
- **Files Modified:** `src/core/inventory.js`, `src/core/orders.js`, `src/core/procurement.js`, `server/index.js`, `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/platform.test.js`, `REMEDIATION_STATE.md`.
- **Key Features:**
  - `src/core/inventory.js`: توسيع تحويل الوحدات (`متر/سم/ملم` لدعم الحرف والخدمات والأنشطة غير الغذائية)، سياسة الصرف الصارمة (`strictStockPolicy`)، حجز احتياجات الطلبيات المؤكدة فقط دون الملغاة (`computeMaterialReservations`) مع عدم اختراع استهلاك عند غياب الوصفة، فصل الهدر الفعلي (`recordActualWaste` / `waste_out`) عن الهدر المتوقع (`computeWasteAnalysis`)، جدولة الإنتاج حسب موعد التسليم والطاقة اليومية (`buildProductionSchedule`)، وحساب نقطة إعادة الطلب بزمن التوريد (`leadTimeDays`) وتجهيز أوامر شراء مقترحة للمراجعة اليدوية فقط (`requiresUserApproval: true`, `autoExecuted: false`) عبر `buildOperationsIntelligence`.
  - `src/core/orders.js`: دعم تحديث `lineItems` في `updateOrder` لإعادة حساب حجز المواد فوراً دون خصم مزدوج.
  - `src/core/procurement.js`: دعم `leadTimeDays` للموردين وإضافة `analyzeSuppliersAndPriceTrends` لمقارنة أداء الموردين وتغيّر تكلفة المواد بين فترات الشراء.
  - `server/index.js`: إضافة مساري `GET /api/operations/intelligence` و`POST /api/inventory/waste` معزولَين بالمستأجر.
  - `frontend/index.html` و`dist/mashroui-min-beiti-v2.html`: إضافة `#opsProductionIntelBox` في تبويب المخزون ووحدتي `متر`/`سم` مع بديل محلي Offline وتطابق بايت-لبايت.
- **Verification:** `npm run build:standalone` (`285` كلاس Tailwind محلي · `11,709 bytes` CSS · `473,782 bytes` متطابق بايت-لبايت) + `npm test` (**60 / 60 PASS**, 0 fail, 0 skipped, 0 regressions).

### STEP 56 — مدير العملاء والاحتفاظ والنمو التجاري للسوق الليبي (`PHASE CRM`) — **COMPLETED**
- **Backups:** `.remediation_backups/step56/` (`crm.js.bak`, `index.js.bak`, `index.html.bak`, `mashroui-min-beiti-v2.html.bak`, `platform.test.js.bak`, `REMEDIATION_STATE.md.bak`).
- **Files Modified:** `src/core/crm.js`, `server/index.js`, `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/platform.test.js`, `REMEDIATION_STATE.md`.
- **Key Features:**
  - `src/core/crm.js`: تحقق صارم لأرقام الهواتف الليبية (`validateLibyanPhone`) لمنع خلط الأرقام المتشابهة أو غير الصالحة، وتطبيع المدن الليبية (`LIBYAN_CITIES`, `normalizeLibyanCity`).
  - طرح المرتجعات الكاملة والجزئية من قيمة العميل التاريخية (`netLTV`) واستبعاد الطلبات الملغاة، وفصل صارم بين الإيراد الصافي (`netRevenueLYD`) وهامش المساهمة (`contributionMarginLYD`, `revenueIsNotProfit: true`) لكل عميل وشريحة.
  - رصد العملاء المعرضين للتوقف (`at_risk`: 31–60 يوماً) والمتوقفين (`churned`: >60 يوماً)، وإدارة العملاء المحتملين ومراحل البيع (`upsertLead`), وموافقات التواصل التسويقي وإلغاء الاشتراك (`setMarketingConsent`), وتجهيز حملات استعادة العملاء للمراجعة والإرسال اليدوي فقط (`prepareRetentionCampaign`, `automatedWhatsAppApiConnected: false`, `requiresUserApproval: true`).
  - `server/index.js`: إضافة مسارات `GET /api/crm/analytics`، `POST /api/crm/leads`، `PUT /api/crm/consent`، `POST /api/crm/campaigns/prepare` معزولة بالمستأجر.
  - `frontend/index.html` و`dist/mashroui-min-beiti-v2.html`: إضافة لوحة `#crmRetentionIntelBox` في تبويب العملاء مع بديل محلي Offline وتطابق بايت-لبايت.
- **Verification:** `npm run build:standalone` (`285` كلاس Tailwind محلي · `11,709 bytes` CSS · `477,405 bytes` متطابق بايت-لبايت) + `npm test` (**61 / 61 PASS**, 0 fail, 0 skipped, 0 regressions).

### STEP 57 — التكامل الحقيقي والآمن لمزود الذكاء الاصطناعي (`server/ai-provider.js` — Phase AI) — **COMPLETED**
- **Backups:** `.remediation_backups/step57/` (`intelligence.js.bak`, `subscriptions.js.bak`, `index.js.bak`, `index.html.bak`, `mashroui-min-beiti-v2.html.bak`, `env.example.bak`, `package.json.bak`, `platform.test.js.bak`, `REMEDIATION_STATE.md.bak`).
- **Files Created/Modified:** `server/ai-provider.js` (جديد), `tests/live_ai_integration.test.js` (جديد — اختبار Gemini الحي الحقيقي عبر `npm run test:ai-live`), `src/core/subscriptions.js`, `server/index.js`, `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `.env.example`, `package.json`, `tests/platform.test.js`, `REMEDIATION_STATE.md`.
- **Key Features:**
  - `server/ai-provider.js`: محوّل مستقل على الخادم فقط يدعم Gemini REST API أولاً وواجهة OpenAI لاحقاً عبر `fetch` + `AbortController` (بلا حزم خارجية)، مع رفض المفاتيح الوهمية (`isUsableApiKey`) وحجب الأسرار من السجلات والاستجابات (`redactSecrets`).
  - تصحيح حالة الاتصال في `GET /api/health` و`GET /api/advisor/status`: التمييز الصريح بين `unconfigured` و`configured_unverified` و`connected` (بعد استجابة فعلية ناجحة فقط) و`degraded_fallback` (تحويل تلقائي للمحرك المحلي عند انقطاع المزود).
  - حذف PII بالكامل (`buildSanitizedProjectContext`)، وتحييد Prompt Injection داخل أسماء المنتجات وملاحظات العملاء والأسئلة، وفصل `verifiedFacts` عن `aiAnalysis`، وفاحص الأرقام غير الموثّقة (`auditModelNumbers`)، ومنع تنفيذ أي إجراء حساس دون موافقة المستخدم (`requiresUserApproval: true`).
  - فرض حدود استهلاك AI بحسب الباقة (`PLANS.limits.ai`: `429 AI_QUOTA_EXCEEDED` مع بديل محلي) وتسجيل استهلاك الرموز والتكلفة التقديرية لكل مستأجر (`state.aiUsage`).
- **Verification:** `npm run build:standalone` (`285` كلاس Tailwind محلي · `11,709 bytes` CSS · `480,107 bytes` متطابق بايت-لبايت) + `npm test` (**62 / 62 PASS**, 0 fail, 0 skipped, 0 regressions). **ملاحظة صدق:** اختبار الاتصال الحي بـ Gemini (`npm run test:ai-live`) غير منفّذ داخل بيئة العزل لعدم توفر إنترنت خارجي ومفتاح حي (`NOT TESTED IN SANDBOX`).

### STEP 58 — جاهزية المنتج التجاري (`PHASE SAAS` + `Migration 012`) — **COMPLETED**
- **Backups:** `.remediation_backups/step58/` (`subscriptions.js.bak`, `index.js.bak`, `admin.html.bak`, `index.html.bak`, `mashroui-min-beiti-v2.html.bak`, `RUN_AND_DEPLOY_GUIDE.md.bak`, `platform.test.js.bak`, `REMEDIATION_STATE.md.bak`).
- **Files Created/Modified:** `server/payment-gateway.js` (جديد), `supabase/migrations/012_saas_plans_metering_and_manual_payments.sql` (جديد دون المساس بـ `001`–`011`), `src/core/subscriptions.js`, `server/index.js`, `docs/RUN_AND_DEPLOY_GUIDE.md`, `tests/platform.test.js`, `REMEDIATION_STATE.md`.
- **Key Features:**
  - `src/core/subscriptions.js`: كتالوج باقات قابل للتهيئة من لوحة الإدارة (`upsertPlanConfig`) بحالة تسعير `pending_market_study` (دون فرض أسعار تجارية نهائية)، وحدود واضحة للمنتجات والموظفين والمستخدمين والفروع والتخزين والعمليات وAI، ومنع تكرار الدفع عند التجديد عبر `idempotencyKey`، وسياسة الإلغاء (`requestCancellation` مع `cancelAtPeriodEnd`) دون حذف البيانات، وسير عمل التحقق من الدفع اليدوي (`submitManualPaymentRequest` / `verifyManualPaymentRequest` بحيث لا يمنح الدفع الفاشل/المرفوض أي اشتراك مدفوع)، وقياس تكلفة تشغيل كل مستأجر (تخزين + AI + دعم) ومؤشرات الاحتفاظ (`computeSaaSMetrics`).
  - `server/payment-gateway.js`: واجهة محوّل بوابات الدفع المستقبلية (`manual` فعّال في المرحلة الأولى، وجميع البوابات المستقبلية تُرجع `automatedGatewayLive: false` و`status: 'not_enabled'` دون ادعاء تفعيلها).
  - `server/index.js`: فرض حدود الباقات على الـ API (`403 PLAN_LIMIT_EXCEEDED` في `POST /api/products` و`POST /api/project/members`)، إتاحة `GET /api/backup/export` (لمالك المشروع فقط مع استمرار منع `staff` بـ `403`) و`GET /api/subscription/payments` و`POST /api/subscription/payment-requests` و`POST /api/subscription/cancel` حتى بعد انتهاء/إيقاف الاشتراك، وإضافة مسارات الإدارة المحمية (`/api/admin/plans`, `/api/admin/payment-requests`, `/api/admin/saas-metrics`).
  - `supabase/migrations/012_saas_plans_metering_and_manual_payments.sql`: جداول `saas_plans`, `manual_payment_requests`, `tenant_usage_metrics` وأعمدة الإلغاء ومنع تكرار الدفع مع RLS عبر `(SELECT auth.uid())`.
- **Verification:** `npm test` (**63 / 63 PASS**, 0 fail, 0 skipped, 0 regressions) | `frontend/index.html === dist/mashroui-min-beiti-v2.html` (`480,107 bytes` متطابق بايت-لبايت).

### STEP 59 — سكربت بوابة الإطلاق الحي ودليل الرفع التفصيلي من الصفر (`Production Release Gate`) — **COMPLETED (READY FOR LIVE RUN)**
- **Backups:** `.remediation_backups/step59/` (`package.json.bak`, `platform.test.js.bak`, `REMEDIATION_STATE.md.bak`).
- **Files Created/Modified:** `scripts/release-gate.js` (جديد), `docs/STEP_BY_STEP_LAUNCH_GUIDE.md` (جديد), `package.json`, `tests/platform.test.js`, `REMEDIATION_STATE.md`.
- **Key Features:**
  - `scripts/release-gate.js` (`npm run release:gate`): يفحص تطابق النسخة المستقلة ووجود الترحيلات الـ 12 ومتغيرات البيئة الحقيقية (دون طباعة أي سر)، ويشغّل `npm test` + `test:supabase-live` + `test:ai-live` + `test:e2e`، ويُصدر `RELEASE_GATE_REPORT.md` بقرار صادق `GO` أو `NO-GO`.
  - `docs/STEP_BY_STEP_LAUNCH_GUIDE.md`: دليل عملي تفصيلي من الصفر (تثبيت Node.js، إعداد Supabase وتشغيل الترحيلات `001`–`012`، مفتاح Gemini، إعداد SMTP، تشغيل `npm run release:gate`، والرفع على استضافة Render).
- **Verification:** `npm test` (**64 / 64 PASS**, 0 fail, 0 skipped, 0 regressions) | `frontend/index.html === dist/mashroui-min-beiti-v2.html` (`480,107 bytes`).

### STEP 58A — استكمال استمرارية تخزين SaaS في Supabase وعزل مفاتيح التكرار (`Migration 013`) — **COMPLETED**
- **Backups:** `.remediation_backups/step58a/` (`storage.js.bak`, `platform.test.js.bak`, `REMEDIATION_STATE.md.bak`).
- **Files Created/Modified:** `supabase/migrations/013_step58a_saas_persistence_and_scoped_idempotency.sql` (جديد دون المساس بـ `001`–`012`), `server/storage.js`, `tests/platform.test.js`, `REMEDIATION_STATE.md`.
- **Key Features:**
  - `Migration 013`: إزالة القيد العالمي على `idempotency_key` في `manual_payment_requests` و`subscription_payments` واستبداله بفهرس فريد معزول لكل مشروع `(project_id, idempotency_key)` لمنع أي تصادم بين المستأجرين، مع إضافة الدالة الذرية `save_saas_system_state_atomic` محمية بـ `assert_service_role_caller` و`pg_advisory_xact_lock` ومقصورة على `service_role`.
  - `server/storage.js`: تحديث `SupabasePersistenceAdapter.loadSystemState()` و`saveSystemState()` لقراءة وحفظ `saas_plans` (`planCatalog`) و`manual_payment_requests` و`tenant_usage_metrics` وحقول الإلغاء (`cancel_at_period_end`, `auto_renew`, `cancelled_at`) ومفاتيح منع التكرار (`idempotency_key`).
  - `tests/platform.test.js` (الاختبار `71. [STEP 58A]`): إثبات بقاء إعداد الباقة وطلبات الدفع اليدوي وحالات الاعتماد والرفض وحالة الإلغاء وحماية منع التكرار بعد إعادة تشغيل الخادم بالكامل + عزل المستأجرين + عقد `SupabasePersistenceAdapter`.
- **Verification:** `npm test` (**65 / 65 PASS**, 0 fail, 0 skipped, 0 regressions) | `frontend/index.html === dist/mashroui-min-beiti-v2.html` (`480,107 bytes`).

### STEP 58B — استكمال فرض جميع حدود الباقات العشر على الخادم (`Complete Plan Limit Enforcement`) — **COMPLETED**
- **Backups:** `.remediation_backups/step58b/` (`subscriptions.js.bak`, `ai-provider.js.bak`, `index.js.bak`, `platform.test.js.bak`, `REMEDIATION_STATE.md.bak`).
- **Files Modified:** `src/core/subscriptions.js`, `server/ai-provider.js`, `server/index.js`, `tests/platform.test.js`, `REMEDIATION_STATE.md`.
- **Key Features:**
  - `src/core/subscriptions.js`: تعريف دلالات الحد الصفري الصريحة (`0` = محظور تماماً، `null` = غير محدود، `>0` = سقف صارم)، التحقق الصارم من قيم إعدادات الباقات في `upsertPlanConfig` (رفض القيم السالبة أو المنطقية غير الصالحة بـ `400`)، وإضافة `assertFeatureEnabled` لرفض الميزات المعطلة بـ `403 PLAN_FEATURE_DISABLED`.
  - `server/ai-provider.js`: قراءة حدود الذكاء الاصطناعي الديناميكية من `planConfig` مع تطبيق دلالة الحد الصفري (`0` يُرجع `429 AI_QUOTA_EXCEEDED`).
  - `server/index.js`: فرض جميع الحدود العشر على مستوى الـ API (`maxProducts`, `maxStaff`, `maxUsers`, `maxBranches`, `maxStorageMB`, `maxMonthlyOperations`, `storefront`, `advancedReports`, `feasibility`, `AI quota`) مع بقاء التصدير (`GET /api/backup/export`) والإلغاء (`POST /api/subscription/cancel`) متاحَين بعد انتهاء الاشتراك.
  - `tests/platform.test.js` (الاختبار `72. [STEP 58B]`): إثبات رفض كل العمليات المتجاوزة للحدود العشر ودلالات الحد الصفري ورفض الإعدادات غير الصالحة وبقاء التصدير والإلغاء بعد الانتهاء.
- **Verification:** `npm test` (**66 / 66 PASS**, 0 fail, 0 skipped, 0 regressions) | `frontend/index.html === dist/mashroui-min-beiti-v2.html` (`480,107 bytes`).

### STEP 59 (Post-Audit Final) — بوابة الإطلاق الحي المحدثة للترحيلات `001`–`013` (`RELEASE_GATE_REPORT.md`) — **EXECUTED (HONEST NO-GO IN OFFLINE SANDBOX)**
- **Backups:** `.remediation_backups/step59_final/` (`release-gate.js.bak`, `STEP_BY_STEP_LAUNCH_GUIDE.md.bak`, `RUN_AND_DEPLOY_GUIDE.md.bak`, `REMEDIATION_STATE.md.bak`).
- **Files Modified/Generated:** `scripts/release-gate.js`, `docs/STEP_BY_STEP_LAUNCH_GUIDE.md`, `docs/RUN_AND_DEPLOY_GUIDE.md`, `RELEASE_GATE_REPORT.md`, `REMEDIATION_STATE.md`.
- **Actual Gate Matrix (Executed via `node scripts/release-gate.js`):**
  - تطابق النسخة المستقلة (`480,107 bytes`): **PASS**
  - توفر الترحيلات SQL الكاملة (`001`–`013`): **PASS**
  - حزمة الاختبارات الأساسية (`66 / 66` — عزل المستأجرين + النسخ الاحتياطي + ترويسات الأمان + التزامن + حدود الباقات الـ 10 + إعادة التشغيل): **PASS** (`38.7s`)
  - اختبار قاعدة Supabase الحية (`test:supabase-live`): **NOT TESTED** *(بيئة العزل بدون إنترنت خارجي)*
  - اختبار Gemini API الحي (`test:ai-live`): **NOT TESTED** *(بيئة العزل بدون إنترنت خارجي ومفتاح حي)*
  - اختبار المتصفح الحقيقي الموحّد (`Playwright E2E`): **NOT TESTED** *(بيئة العزل تحظر loopback في المتصفح)*
  - **القرار النهائي داخل بيئة العزل:** **NO-GO** (لا يُعلن الإطلاق التجاري قبل تشغيل `npm run release:gate` على بيئة حية متصلة بالإنترنت واجتياز البنود الثلاثة المتبقية).


### STEP 60 (60.1–60.6) — تقوية الإنتاج ونظام التشخيص الحي الآمن وتوحيد E2E وبوابة الإطلاق — **LOCAL VERIFIED / PENDING LIVE VERIFICATION**
- **Backups:** `.remediation_backups/step60_2/`, `.remediation_backups/step60_3/`, `.remediation_backups/step60_4/`, `.remediation_backups/step60_5/`, `.remediation_backups/step60_6/`.
- **Migrations Policy:** لم يُعدَّل أو يُحذف أي ملف من `001` إلى `013`؛ تمت إضافة `supabase/migrations/014_step60_fix_saas_rpc_and_diagnostics.sql` الإضافية فقط لتصحيح استدعاء `assert_service_role_caller('save_saas_system_state_atomic')`.
- **Key Hardening Completed Locally:**
  - **STEP 60.2:** إصلاح خطأ SQL في `save_saas_system_state_atomic` عبر `Migration 014`، وإلغاء التجاوز الصامت في `SupabasePersistenceAdapter` (`server/storage.js`) مع تصنيف منظم للأخطاء وحجب الأسرار ومنع fallback الصامت لـ `DiskPersistenceAdapter`، وربط `tenant_usage_metrics` بالكامل في `src/core/subscriptions.js`، وإضافة `mutateSystem()` للتراجع الآمن في الذاكرة عند فشل الحفظ في `server/index.js`.
  - **STEP 60.3:** إغلاق ثغرات تجاوز حدود الباقات العشر عبر API مباشرة (`maxProducts` بـ ID وهمي في `POST/PUT`، فرض `maxMonthlyOperations` على `POST /api/finance/invoices` وبـ `createdAt` لمنع التلاعب بالتاريخ، فرض `maxStorageMB` مركزياً داخل `withTenantMutation`، قفل التزامن على `POST /api/project/members`، فرض `storefront` على `/api/coupons/apply` و`advancedReports` على `/api/finance/simulate-raw-materials`، وتصحيح `remaining: null` في `server/ai-provider.js`).
  - **STEP 60.4:** إنشاء أداة التشخيص الحي الآمنة القرائية (`scripts/live-diagnostics.js` — `npm run diagnose:live`) التي تنتج `LIVE_DIAGNOSTICS_REPORT.md` و`LIVE_DIAGNOSTICS_REPORT.json` خاليين من الأسرار، وإضافة 8 اختبارات محاكاة محلية في `tests/live_diagnostics.test.js` (`[LOCAL SIMULATION]`)، وتحصين `tests/live_supabase_integration.test.js` بحارس الإنتاج والموافقة الصريحة `CONFIRM_TEST_DATABASE=YES_ISOLATED_TEST_DB`.
  - **STEP 60.5:** توحيد اختبار المتصفح `tests/browser_e2e.py` على **Selenium 4+** بدعم متعدد الأنظمة وتصحيح محدّد `#sidebarProjectName` ورمز خروج `2` لحالات `NOT TESTED`، وإعادة بناء `scripts/release-gate.js` للفصل الصريح بين **Local Verification** و**User-Executed Live Verification** وإصدار `PENDING LIVE VERIFICATION` / `NO-GO`.
- **Verification Status (Honest — No Live Claims):**
  - `npm run build:standalone`: **PASS** (تطابق بايت-لبايت لـ `frontend/index.html` و`dist/mashroui-min-beiti-v2.html`).
  - `npm test`: **77 / 77 PASS** (0 فشل، 0 متجاوز — شاملة 8 اختبارات محاكاة محلية للتشخيص).
  - `npm run diagnose:live` (بدون مفاتيح حقيقية): **PASS (Safe Offline Run)** — لا ينهار ولا يدّعي نجاحاً حياً.
  - `npm run release:gate`: **PENDING LIVE VERIFICATION** (`exit=1`).
  - **Live Supabase / Migrations 001–014 on Cloud / RLS Behavior / Gemini Live / Selenium Browser E2E:** **NOT TESTED** (بانتظار تنفيذ مالك المشروع على جهازه المتصل بالإنترنت وإرسال `LIVE_DIAGNOSTICS_REPORT.md` و`LIVE_DIAGNOSTICS_REPORT.json`).

---

## الخطة التفصيلية المعتمدة للتحول إلى Pro لجميع القطاعات (`PHASE 13` – `PHASE 17` · `STEP 61` – `STEP 75`)
> **المرجع التفصيلي الكامل:** `docs/PRO_MASTER_EXECUTION_PLAN.md`
> **قواعد التنفيذ الصارمة:** خطوة واحدة فقط لكل جلسة وفق الدورة الإلزامية ذات الـ 9 مراحل في `REMEDIATION_PROTOCOL.md` + بوابات تصميم إلزامية (`STOP`) قبل كل محرك Pro + عدم المساس بـ `Migrations 001–015`.

### PHASE 13 — بوابة التحقق الحي وإغلاق الثغرتين التجاريتين الحرجتين
- [ ] **STEP 61 — إغلاق بوابة التحقق الحي على جهاز المالك (`Live Verification Gate — STEP 60.7`)** *(تطبيق Migration 015 + `diagnose:live` + `test:supabase-live` + `test:rls-live` + `test:ai-live` + `test:e2e` + `release:gate`)*
- [x] **STEP 62 — المسار العام الحقيقي للمتجر المستقل (`GET /store/:slug` + `POST /api/public/store/:slug/order`)** *(إصلاح 404 + سلة عامة بدون تسجيل دخول + عزل مستأجرين + Rate Limit)*
- [x] **STEP 63 — إغلاق دورة الدفع اليدوي ولوحة إدارة SaaS (`Manual Payment & Admin SaaS UI`)** *(ربط طلبات الدفع اليدوي في `frontend/index.html` + ربط مراجعة الدفع والباقات ومؤشرات SaaS في `frontend/admin.html`)*

### PHASE 14 — محرك المتغيرات الاحترافي Pro (`Pro Variants Engine` — ملابس، أحذية، حقائب، هدايا)
- [x] **STEP 64 — تصميم معمارية محرك المتغيرات Pro (`Design Only — STOP Gate`)** *(تصميم فقط بدون كود: `docs/PRO_VARIANTS_DESIGN_SPEC.md` + مخطط `Migration 016`)*
- [x] **STEP 65 — تنفيذ قاعدة البيانات والنواة والـ API للمتغيرات Pro (`Migration 016` + `Core` + `Server`)** *(جداول `product_attributes/values/variants` + `variant_id` في الطلبات والحركات + SKU/Barcode فريد لكل مشروع)*
- [x] **STEP 66 — واجهة المتغيرات Pro والمتجر العام والـ CSV (`Frontend + Storefront`)** *(منشئ خصائص وتركيبات مع استبعاد غير المتاح + اختيار المقاس/اللون في السلة والطلبية والمرتجع + بحث/فلترة وCSV)*
- [x] **STEP 67 — اختبارات القبول والانحدار لمحرك المتغيرات Pro (`Verification Gate`)** *(`tests/pro_variants.test.js` + Selenium E2E لمتجر أزياء كامل + `001`–`016`)*

### PHASE 15 — محرك المواعيد والخدمات الاحترافي Pro (`Pro Appointments Engine` — تجميل، تصوير، تصميم، دروس)
- [x] **STEP 68 — تصميم معمارية محرك المواعيد Pro (`Design Only — STOP Gate`)** *(تصميم فقط بدون كود: `docs/PRO_APPOINTMENTS_DESIGN_SPEC.md` + مخطط `Migration 017`)*
- [x] **STEP 69 — تنفيذ قاعدة البيانات والنواة والـ API للمواعيد Pro (`Migration 017` + `src/core/appointments.js` + `Server`)** *(منع تضارب الأوقات ذرياً + العربون والإلغاء + الربط المالي وCRM)*
- [x] **STEP 70 — واجهة التقويم والمواعيد Pro وحجز المتجر العام + الاختبارات (`Frontend + Storefront + Tests`)** *(عرض يومي/أسبوعي + تذكير واتساب + حجز موعد عبر `/store/:slug` + `tests/pro_appointments.test.js`)*

### PHASE 16 — محرك الصيانة والضمان الاحترافي Pro (`Pro Repairs & Warranty Engine` — صيانة وورش)
- [x] **STEP 71 — تصميم معمارية محرك الصيانة والضمان Pro (`Design Only — STOP Gate`)** *(تصميم فقط بدون كود: `docs/PRO_REPAIRS_DESIGN_SPEC.md` + مخطط `Migration 018`)*
- [x] **STEP 72 — تنفيذ قاعدة البيانات والنواة والـ API للصيانة والضمان Pro (`Migration 018` + `src/core/repairs.js` + `Server`)** *(آلة حالات التذكرة + السيريال/IMEI + سحب قطع الغيار ذرياً + حساب الضمان)*
- [x] **STEP 73 — واجهة تذاكر الصيانة وإيصال الضمان + الاختبارات (`Frontend + Tests`)** *(متابعة الحالات + إيصال استلام وضمان للطباعة/واتساب + فحص الضمان بالسيريال + `tests/pro_repairs.test.js`)*

### PHASE 17 — التكيّف الذكي حسب القطاع وبوابة الإطلاق الشاملة
- [x] **STEP 74 — التكيّف التلقائي حسب `businessSector` ومعالج الإعداد السريع (`Sector-Adaptive UX & 90s Onboarding`)** *(ربط أعلام القطاعات فعلياً + وضع متقدم لوحدات ERP الثقيلة + ترحيب 3 خطوات)*
- [x] **STEP 75 — صفحة الهبوط الاحترافية بالثيم البنفسجي وبوابة الدخول/التسجيل (`Landing Page & Auth Routing`)**
- [x] **STEP 76 — بوابة الإطلاق النهائية الشاملة (`Final Pro Release Gate — Migrations 001–018`)** *(مكتمل محلياً — `PENDING LIVE VERIFICATION` على جهاز المالك مع `STEP 61`)* *(تحديث `EXPECTED_MIGRATIONS` و`live-diagnostics` و`release-gate` وE2E لكل القطاعات الـ 7 وإصدار `GO`)*

### STEP 62 — المسار العام الحقيقي للمتجر المستقل (`GET /store/:slug` + `GET /api/public/store/:slug` + `POST /api/public/store/:slug/order`) — **COMPLETED (LOCAL VERIFIED)**
- **Backups:** `.remediation_backups/step62/` (`index.js.bak`, `storage.js.bak`, `platform.test.js.bak`, `REMEDIATION_STATE.md.bak`).
- **Files Created/Modified:** `frontend/storefront.html` (جديد — واجهة متجر عام متجاوبة للجوال RTL بدون تبعيات خارجية), `server/storage.js` (إضافة `findTenantIdBySlug` في `DiskPersistenceAdapter` و`SupabasePersistenceAdapter`), `server/index.js` (مسارات `GET /store/:slug`, `GET /api/public/store/:slug`, `POST /api/public/store/:slug/order` + `checkPublicOrderRateLimit` + `resolvePublicStoreBySlug` + `buildPublicStorePayload` + منع تضارب `storeSlug` بـ `409 Conflict`), `tests/platform.test.js` (إضافة الاختبار `76. [STEP 62]`), `REMEDIATION_STATE.md`.
- **Key Guarantees:**
  - فتح `/store/:slug` بدون جلسة دخول يعرض صفحة المتجر العام (`200 HTML`)، وأي رابط غير موجود يعيد `404`، وأي متجر اشتراكه منتهٍ أو ميزة `storefront` معطّلة فيه يعيد `403`.
  - منع تسريب `unitCost`, `recipe`, `tenantId`, `ownerId` وأي بيانات داخلية عبر `buildPublicStorePayload`.
  - حساب السعر في `POST /api/public/store/:slug/order` يتم من الخادم فقط (تجاهل أي تلاعب من العميل)، مع دعم `Idempotency-Key` و`Rate Limit` مستقل ورابط تأكيد واتساب `wa.me` وعزل تام للمستأجرين.
- **Verification:** `npm run build:standalone` (**PASS** — `480,107 bytes` متطابق بايت-لبايت) | `npm test` (**86 / 86 PASS**, 0 fail, 0 skip, 0 regressions).
- **Not Tested in Sandbox:** اختبار `SupabasePersistenceAdapter.findTenantIdBySlug` على Supabase الحي (`NOT TESTED — REASON: بيئة عزل بدون إنترنت؛ يُغطى ضمن STEP 61`).

### STEP 63 — إغلاق دورة الدفع اليدوي ولوحة إدارة SaaS في الواجهة (`Manual Payment & Admin SaaS UI`) — **COMPLETED (LOCAL VERIFIED)**
- **Backups:** `.remediation_backups/step63/` (`index.html.bak`, `admin.html.bak`, `mashroui-min-beiti-v2.html.bak`, `platform.test.js.bak`, `REMEDIATION_STATE.md.bak`).
- **Files Modified:** `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `frontend/admin.html`, `tests/platform.test.js`, `REMEDIATION_STATE.md`.
- **Key Features Implemented:**
  - `frontend/index.html`: إضافة قسم `#manualPaymentBox` داخل `#authModal` (اختيار الباقة + وسيلة الدفع الليبية + المبلغ + رقم المرجع + ملاحظة + منع تكرار الإرسال بـ `idempotencyKey`) وربطه بـ `POST /api/subscription/payment-requests` و`GET /api/subscription/payments` و`GET /api/subscription/status`.
  - `frontend/admin.html`: إضافة 3 تبويبات إدارية معزولة: (1) `sec-payments` لمراجعة واعتماد/رفض طلبات الدفع اليدوي عبر `/api/admin/payment-requests` و`.../verify`، (2) `sec-plans` لتحرير الأسعار (`configuredPriceLYD`) والحدود عبر `/api/admin/plans/:planId`، (3) `sec-metrics` لعرض مؤشرات الاحتفاظ والتحويل وتكلفة التشغيل لكل مستأجر عبر `/api/admin/saas-metrics`.
  - `tests/platform.test.js`: إضافة الاختبار `77. [STEP 63]` للتحقق البنيوي والسلوكي الكامل لدورة الدفع اليدوي وتحديث الباقات والمؤشرات.
- **Verification:** `npm run build:standalone` (**PASS** — `286` كلاس Tailwind محلي · `485,640 bytes` متطابق بايت-لبايت) | `npm test` (**87 / 87 PASS**, 0 fail, 0 skip, 0 regressions).
- **Not Tested in Sandbox:** اختبار المتصفح الحقيقي Selenium (`NOT TESTED — REASON: بيئة العزل تحظر loopback؛ يُغطى ضمن STEP 61`).

### STEP 64 — تصميم معمارية محرك المتغيرات الاحترافي Pro (`Design Only — STOP Gate`) — **COMPLETED (DESIGN APPROVED PENDING OWNER SIGN-OFF)**
- **Backups:** `.remediation_backups/step64/REMEDIATION_STATE.md.bak`.
- **Files Created/Modified:** `docs/PRO_VARIANTS_DESIGN_SPEC.md` (جديد — وثيقة التصميم المعماري الكاملة لـ `Migration 016` والمنطق والواجهة ومعايير القبول), `REMEDIATION_STATE.md`. **صفر تعديل على أي ملف كود أو ترحيل SQL.**
- **Key Architectural Decisions:**
  - 3 جداول جديدة في `Migration 016`: `product_attributes`, `product_variants` (بـ `sku` و`barcode` فريدين على مستوى المشروع عبر Partial Unique Indexes), و`variant_stock_movements` (منفصل عن `inventory_movements` لحماية `NOT NULL FK` وBOM القديم)، مع توسعة غير كاسرة لـ `order_items` (`variant_id`, `variant_sku`, `variant_label`, `variant_attributes_json`).
  - عزل كامل عبر `RLS` (`(SELECT auth.uid())`) + دالة ذرية `save_tenant_variants_atomic` محصورة بـ `service_role` دون لمس `Migrations 001–015`.
- **Verification:** لا يوجد تعديل كود — خط الأساس محفوظ عند `87 / 87 PASS` (`STEP 63`).

### STEP 65 — قاعدة البيانات والنواة والـ API لمحرك المتغيرات Pro + التصنيفات الهرمية (3 طبقات) (`Migration 016`) — **COMPLETED (LOCAL VERIFIED)**
- **Backups:** `.remediation_backups/step65/` (`inventory.js.bak`, `orders.js.bak`, `migration.js.bak`, `storage.js.bak`, `index.js.bak`, `live-diagnostics.js.bak`, `live_diagnostics.test.js.bak`, `platform.test.js.bak`, `REMEDIATION_STATE.md.bak`).
- **Files Created/Modified:** `supabase/migrations/016_pro_variants_and_categories_engine.sql` (جديد دون لمس `001`–`015`), `src/core/inventory.js`, `src/core/orders.js`, `src/core/migration.js`, `server/storage.js`, `server/index.js`, `scripts/live-diagnostics.js`, `tests/live_diagnostics.test.js`, `tests/platform.test.js`, `REMEDIATION_STATE.md`.
- **Key Capabilities Implemented:**
  - `Migration 016`: جداول `product_categories` (`depth BETWEEN 1 AND 3`)، `product_attributes`، `product_variants` (فهارس فريدة جزئية لـ `sku` و`barcode` معزولة لكل مشروع)، `variant_stock_movements` (منفصل عن `inventory_movements` لحماية BOM)، توسعة غير كاسرة على `products.category_id` و`order_items.variant_*`، سياسات `RLS` بـ `(SELECT auth.uid())`، ودالة ذرية `save_tenant_variants_atomic` محصورة بـ `service_role`.
  - `src/core/inventory.js` & `orders.js`: `upsertCategory` (مع رفض الطبقة الرابعة)، `deleteCategory` (منع حذف تصنيف أب له فروع)، `listCategoriesTree`، `generateVariantCombinations`، `normalizeProductVariantsPro` (تفرد `SKU/Barcode` معزول لكل مشروع)، تحديث `upsertProduct` و`deductInventoryForOrder` و`restoreInventoryForOrder` و`adjustVariantStock` و`restoreVariantLineItem`.
  - `server/index.js`: مسارات `/api/categories`، `/api/products/variants/generate`، `/api/products/:productId/variants/:variantId/adjust-stock`، `/api/variants/movements`، وترقية `/api/public/store/:slug` و`/order` لعرض شجرة التصنيفات والمتغيرات النشطة (بدون تسريب `cost`) وحساب سعر المتغير من الخادم فقط.
- **Verification:** `npm test` (**88 / 88 PASS**, 0 fail, 0 skip, 0 regressions — شامل `78. [STEP 65]` وتحديث سجل `EXPECTED_MIGRATIONS` إلى `001`–`016`).
- **Not Tested in Sandbox:** تطبيق `Migration 016` على Supabase الحي (`NOT TESTED — REASON: بيئة عزل بدون إنترنت؛ يُغطى ضمن STEP 61`).
### STEP 66 — واجهة التصنيفات الهرمية ومنشئ المتغيرات Pro والمتجر العام وتصدير CSV (`Frontend + Storefront`)
- **الحالة:** مكتمل ومُتحقق محلياً (`89 / 89 PASS`, `0 FAIL`, `0 SKIP`) — `STEP 61` التحقق الحي ما زال مفتوحاً.
- **الملفات المعدّلة:**
  - `frontend/index.html` + `dist/mashroui-min-beiti-v2.html` (متطابقان بايت-لبايت: `502,748 bytes`, `289` كلاس Tailwind مضمّنة محلياً بدون CDN).
  - `frontend/storefront.html` (اختيار المتغير/المقاس/اللون، إخفاء/تعطيل النافد، ربط السلة بمفتاح `productId::variantId` وإرسال `variantId` إلى `/api/public/store/:slug/order`).
  - `tests/platform.test.js` (إضافة الاختبار `79. [STEP 66]` وتحديث فحص `STEP 46` لقبول `#proVariantsBuilderBox` بدلاً من الحقل اليتيم المعطّل `#newProdVariantsInput`).
- **ما أُنجز:**
  1. إضافة درج التصنيفات الهرمية (`#storeCategoriesDrawer`) حتى 3 طبقات مع اختيار الأب والترتيب والحذف، وربطه بقائمة اختيار التصنيف في بطاقة المنتج (`#newProdCategorySelect`).
  2. استبدال الحقل اليتيم المعطّل `#newProdVariantsInput` بمنشئ المتغيرات الاحترافي `#proVariantsBuilderBox` (خصائص + قيم + توليد تركيبات عبر `/api/products/variants/generate` + جدول تعديل SKU/Barcode/سعر/تكلفة/مخزون/استبعاد غير المتاح).
  3. إضافة بحث وفلترة سريعة في قائمة المنتجات/المتغيرات (`#prodVarSearchInput`) وتصدير CSV محمي من Formula Injection (`#exportVariantsCsvBtn`).
  4. تطوير المتجر العام `frontend/storefront.html` لدعم اختيار المتغير في بطاقة المنتج، عرض السعر والمخزون لكل متغير، منع إضافة النافد، وإرسال `variantId` للخادم.
- **النسخة الاحتياطية:** `.remediation_backups/step66/`
- **ملاحظة تحقق صريحة:**
  - `npm run build:standalone`: **PASS** (`502,748 bytes`, تغطية Tailwind 100%).
  - `npm test`: **PASS** (`89 / 89`, `0 FAIL`, `0 SKIP`).
  - `Selenium / Live Supabase / Live Browser`: **NOT TESTED — REASON:** البيئة المحلية معزولة بدون متصفح حي أو اتصال سحابي؛ مُجدولة في `STEP 61` و`STEP 67`.
### STEP 67 — بوابة التحقق والقبول لمحرك المتغيرات Pro والتصنيفات الهرمية (`Verification Gate` — إغلاق `PHASE 14`)
- **الحالة:** مكتمل ومُتحقق محلياً (`95 / 95 PASS`, `0 FAIL`, `0 SKIP`) — `PHASE 14` مغلقة بالكامل؛ `STEP 61` التحقق الحي ما زال مفتوحاً.
- **الملفات الجديدة والمعدّلة:**
  - `tests/pro_variants.test.js` (حزمة قبول وانحدار مخصصة من 6 اختبارات سلوكية وHTTP وعقد SQL).
  - `package.json` (إدراج `tests/pro_variants.test.js` ضمن `npm test` بشكل دائم).
  - `tests/browser_e2e.py` (إضافة السيناريو `#11`: إنشاء 3 طبقات تصنيفات هرمية + منتج أزياء بـ 4 متغيرات Pro عبر الواجهة الحقيقية، مع تحقق `py_compile` بنجاح).
- **ما تم التحقق منه فعلياً:**
  1. التصنيفات الهرمية حتى 3 طبقات + رفض العمق > 3 ومنع الدورات وتحديث الشجرة عبر API.
  2. توليد 6 تركيبات مع استبعاد غير المتاح + رفض تكرار `SKU`/`Barcode` (`409 Conflict`) داخل نفس المشروع + السماح بها في مشروع آخر معزول.
  3. دورة متجر أزياء كاملة: بيع متغيرين، تسليم وخصم معزول للمخزون، جرد يدوي عبر `adjust-stock`، مرتجع وإعادة المخزون، والتحقق من دفتر حركات المتغيرات.
  4. المتجر العام `/store/:slug` مع شجرة التصنيفات والمتغيرات النشطة فقط + صفر تسريب للتكلفة + تسعير من الخادم + رفض المتغير النافد (`409`).
  5. التوافق العكسي الكامل للمنتجات التقليدية بدون متغيرات وترحيل الحالة (`migrateAndValidateState`).
  6. العقد البنيوي والأمني لـ `Migration 016` وتسلسل `EXPECTED_MIGRATIONS` المتصل (`001`–`016`).
- **النسخة الاحتياطية:** `.remediation_backups/step67/`
- **نتائج الفحص الصريحة:**
  - `npm run build:standalone`: **PASS** (`502,748 bytes`, تغطية Tailwind 100%).
  - `npm test`: **PASS** (`95 / 95`, `0 FAIL`, `0 SKIP`).
  - `python3 -m py_compile tests/browser_e2e.py`: **PASS**.
  - `npm run test:e2e` (Selenium / Chromium الحي): **NOT TESTED — REASON:** `E2E_BROWSER_ENV_BLOCKED` (البيئة المعزولة تمنع وصول Chromium إلى `127.0.0.1`؛ جاهز للتشغيل على جهازك ضمن `STEP 61`).
### STEP 68 — تصميم معمارية محرك المواعيد والخدمات الاحترافي Pro (`Design Only — STOP Gate`)
- **الحالة:** مكتمل — تصميم فقط (**صفر تعديل كود**).
- **المخرجات:** `docs/PRO_APPOINTMENTS_DESIGN_SPEC.md` (قاموس البيانات + مخطط `Migration 017` + فهارس `Tier S` + سياسات `RLS` + دالة `save_tenant_appointments_atomic` + خوارزمية `Overlap Guard` مع `Buffer` + دورة الحالة والربط المالي والخزينة وCRM وتذكير واتساب + مسارات API والحجز العام الآمن `/store/:slug`).
- **النسخة الاحتياطية:** `.remediation_backups/step68/`
- **ملاحظة:** لم يُمسّ أي ملف كود أو قاعدة بيانات؛ الاختبارات المرجعية ثابتة عند `95 / 95 PASS`.
### STEP 69 — تنفيذ قاعدة البيانات والنواة والـ API لمحرك المواعيد الاحترافي Pro (`Migration 017` + `Core` + `Server`)
- **الحالة:** مكتمل ومُتحقق محلياً (`96 / 96 PASS`, `0 FAIL`, `0 SKIP`) — `STEP 61` التحقق الحي ما زال مفتوحاً.
- **الملفات الجديدة والمعدّلة:**
  - `supabase/migrations/017_pro_appointments_engine.sql` (جدولا `appointment_settings` و`appointments` + فهارس `Tier S` + سياسات `RLS` بـ `(SELECT auth.uid())` + دالة `save_tenant_appointments_atomic` لـ `service_role` مع `pg_advisory_xact_lock`؛ بدون أي لمس لـ `001`–`016`).
  - `src/core/appointments.js` (خوارزمية `Overlap Guard` + `Buffer` + ساعات العمل بتوقيت ليبيا + حساب الفترات المتاحة + دورة الحالة والربط المالي والعربون ومنع تكرار الفاتورة ورد العربون + تذكير واتساب).
  - `src/core/migration.js` (تضمين وحفظ `appointmentSettings` و`appointments` في الترحيل والنسخ الاحتياطي).
  - `server/storage.js` (ربط `save_tenant_appointments_atomic` اختيارياً في `SupabasePersistenceAdapter`).
  - `server/index.js` (8 مسارات للتاجر `/api/appointments/*` + مساران عامان `/api/public/store/:slug/slots` و`/appointment` مع `Rate Limit` و`Idempotency-Key` و`withTenantMutation` وصفر تسريب لبيانات العملاء).
  - `scripts/live-diagnostics.js` (تحديث `EXPECTED_MIGRATIONS` إلى `001`–`017`).
  - `tests/platform.test.js` (إضافة الاختبار `80. [STEP 69]`) و`tests/pro_variants.test.js`.
- **النسخة الاحتياطية:** `.remediation_backups/step69/`
- **نتائج الفحص الصريحة:**
  - `npm run build:standalone`: **PASS** (`502,748 bytes`, تغطية Tailwind 100%).
  - `npm test`: **PASS** (`96 / 96`, `0 FAIL`, `0 SKIP`).
  - **تطبيق Migration 017 على Supabase الحي:** **NOT TESTED — REASON:** البيئة المحلية معزولة عن الإنترنت؛ يُنفّذ على قاعدة Supabase الحية مع `STEP 61`.
### STEP 70 — واجهة التقويم والمواعيد Pro وحجز المتجر العام وبوابة الاختبارات (`Frontend + Storefront + Tests` — إغلاق `PHASE 15`)
- **الحالة:** مكتمل ومُتحقق محلياً (`101 / 101 PASS`, `0 FAIL`, `0 SKIP`) — `PHASE 15` مغلقة بالكامل؛ `STEP 61` التحقق الحي ما زال مفتوحاً.
- **الملفات الجديدة والمعدّلة:**
  - `frontend/index.html` + `dist/mashroui-min-beiti-v2.html` (متطابقان بايت-لبايت: `522,019 bytes`, `289` كلاس Tailwind مضمّنة محلياً بدون CDN).
  - `frontend/storefront.html` (قسم حجز المواعيد العام `#storeBookingSection` + جلب الفترات المتاحة `/slots` + إرسال الحجز `/appointment` بـ `Idempotency-Key` وصفر تسريب).
  - `tests/pro_appointments.test.js` (حزمة قبول وانحدار مخصصة من 5 اختبارات شاملة مسجّلة في `package.json`).
  - `tests/browser_e2e.py` (إضافة السيناريو `#12` لحجز موعد Pro من الواجهة + تحقق `py_compile`).
- **ما أُنجز:**
  1. إضافة تبويب فرعي **المواعيد والحجوزات** (`data-ops-sub="appointments"`) داخل `viewOps` مع عرض يومي/أسبوعي، فلترة التاريخ والحالة، بطاقات KPI، درج حجز موعد جديد، درج إعدادات ساعات العمل والفاصل، أزرار التأكيد/الإتمام والفوترة/الإلغاء، وزر تذكير واتساب الفوري.
  2. إضافة قسم حجز المواعيد العام في المتجر المستقل `frontend/storefront.html`.
  3. تسجيل حزمة `tests/pro_appointments.test.js` ضمن `npm test` وتحديث `tests/browser_e2e.py`.
- **النسخة الاحتياطية:** `.remediation_backups/step70/`
- **نتائج الفحص الصريحة:**
  - `npm run build:standalone`: **PASS** (`522,019 bytes`, تغطية Tailwind 100%).
  - `npm test`: **PASS** (`101 / 101`, `0 FAIL`, `0 SKIP`).
  - `python3 -m py_compile tests/browser_e2e.py`: **PASS**.
  - `npm run test:e2e` (Selenium / Chromium الحي): **NOT TESTED — REASON:** `E2E_BROWSER_ENV_BLOCKED` في البيئة المعزولة؛ جاهز للتشغيل على جهازك ضمن `STEP 61`.
### STEP 71 — تصميم معمارية محرك الصيانة والضمان الاحترافي Pro (`Design Only — STOP Gate`)
- **الحالة:** مكتمل — تصميم فقط (**صفر تعديل كود**).
- **المخرجات:** `docs/PRO_REPAIRS_DESIGN_SPEC.md` (قاموس تذاكر الصيانة وقطع الغيار + مخطط `Migration 018` + فهارس `Tier S` + سياسات `RLS` + دالة `save_tenant_repairs_atomic` + آلة الحالات الصارمة + قواعد خصم واسترجاع قطع الغيار ذرياً + حساب صافي الربح والضمان والتحقق بالسيريال/IMEI + مسارات API).
- **النسخة الاحتياطية:** `.remediation_backups/step71/`
- **ملاحظة:** لم يُمسّ أي ملف كود أو قاعدة بيانات؛ الاختبارات المرجعية ثابتة عند `101 / 101 PASS`.
### STEP 72 — تنفيذ قاعدة البيانات والنواة والـ API لمحرك الصيانة والضمان Pro (`Migration 018` + `Core` + `Server`)
- **الحالة:** مكتمل ومُتحقق محلياً (`102 / 102 PASS`, `0 FAIL`, `0 SKIP`) — `STEP 61` التحقق الحي ما زال مفتوحاً.
- **الملفات الجديدة والمعدّلة:**
  - `supabase/migrations/018_pro_repairs_warranty_engine.sql` (جدولا `repair_tickets` و`repair_ticket_parts` + فهارس `Tier S` + سياسات `RLS` بـ `(SELECT auth.uid())` + دالة `save_tenant_repairs_atomic` لـ `service_role` مع `pg_advisory_xact_lock`؛ بدون أي لمس لـ `001`–`017`).
  - `src/core/repairs.js` (آلة الحالات الصارمة + خصم ذري All-or-Nothing لقطع الغيار من المخزون واسترجاعها عند الإلغاء + حساب الإجمالي وصافي الربح بدقة `0.001 د.ل` + فوترة التسليم دون تكرار + حساب صلاحية الضمان والتحقق بالسيريال/IMEI + رسائل واتساب).
  - `src/core/migration.js` (حفظ وترحيل `repairTickets` في الحالة والنسخ الاحتياطي).
  - `server/storage.js` (ربط `save_tenant_repairs_atomic` اختيارياً في `SupabasePersistenceAdapter`).
  - `server/index.js` (6 مسارات `/api/repairs/*` + `/api/repairs/warranty-check`).
  - `scripts/live-diagnostics.js` (تحديث `EXPECTED_MIGRATIONS` إلى `001`–`018`).
  - `tests/platform.test.js` (إضافة الاختبار `81. [STEP 72]`).
- **النسخة الاحتياطية:** `.remediation_backups/step72/`
- **نتائج الفحص الصريحة:**
  - `npm run build:standalone`: **PASS** (`522,019 bytes`, تغطية Tailwind 100%).
  - `npm test`: **PASS** (`102 / 102`, `0 FAIL`, `0 SKIP`).
  - **تطبيق Migration 018 على Supabase الحي:** **NOT TESTED — REASON:** البيئة المحلية معزولة عن الإنترنت؛ يُطبّق على قاعدة Supabase الحية مع `STEP 61`.
### STEP 73 — واجهة تذاكر الصيانة وإيصال الضمان وبوابة الاختبارات (`Frontend + Tests` — إغلاق `PHASE 16`)
- **الحالة:** مكتمل ومُتحقق محلياً (`107 / 107 PASS`, `0 FAIL`, `0 SKIP`) — `PHASE 16` مغلقة بالكامل؛ `STEP 61` التحقق الحي ما زال مفتوحاً.
- **الملفات الجديدة والمعدّلة:**
  - `frontend/index.html` + `dist/mashroui-min-beiti-v2.html` (متطابقان بايت-لبايت: `541,448 bytes`, `289` كلاس Tailwind مضمّنة محلياً بدون CDN).
  - `tests/pro_repairs.test.js` (حزمة قبول وانحدار مخصصة من 5 اختبارات شاملة مسجّلة في `package.json`).
  - `tests/browser_e2e.py` (إضافة السيناريو `#13` لفتح تذكرة صيانة مع `IMEI` من الواجهة + تحقق `py_compile`).
- **ما أُنجز:**
  1. إضافة تبويب فرعي **الصيانة والضمان** (`data-ops-sub="repairs"`) داخل `viewOps` مع شريط فحص الضمان الفوري برقم التذكرة أو `Serial/IMEI`، فلترة الحالات، بطاقات KPI لصافي ربح الصيانة، درج فتح تذكرة صيانة مربوط بقطع الغيار من المخزون، أزرار انتقال الحالات، زر **طباعة الإيصال/الضمان**، وزر **واتساب** المباشر.
  2. تسجيل حزمة `tests/pro_repairs.test.js` ضمن `npm test` وتحديث `tests/browser_e2e.py`.
- **النسخة الاحتياطية:** `.remediation_backups/step73/`
- **نتائج الفحص الصريحة:**
  - `npm run build:standalone`: **PASS** (`541,448 bytes`, تغطية Tailwind 100%).
  - `npm test`: **PASS** (`107 / 107`, `0 FAIL`, `0 SKIP`).
  - `python3 -m py_compile tests/browser_e2e.py`: **PASS**.
  - `npm run test:e2e` (Selenium / Chromium الحي): **NOT TESTED — REASON:** `E2E_BROWSER_ENV_BLOCKED` في البيئة المعزولة؛ جاهز للتشغيل على جهازك ضمن `STEP 61`.
### STEP 74 — التكيّف الذكي حسب القطاع ومعالج الإعداد السريع (`Sector-Adaptive UX & 90s Onboarding`)
- **الحالة:** مكتمل ومُتحقق محلياً (`108 / 108 PASS`, `0 FAIL`, `0 SKIP`) — `STEP 61` التحقق الحي ما زال مفتوحاً.
- **الملفات المعدّلة:**
  - `src/core/migration.js` + `server/index.js` (دعم وحفظ `advancedMode` و`onboardingCompleted` عبر `PUT /api/project/settings` مع القيمة الافتراضية `false`).
  - `frontend/index.html` + `dist/mashroui-min-beiti-v2.html` (متطابقان بايت-لبايت: `554,242 bytes`, `290` كلاس Tailwind مضمّنة محلياً بدون CDN).
  - `tests/platform.test.js` (إضافة الاختبار `82. [STEP 74]`).
- **ما أُنجز:**
  1. ربط خريطة `SECTOR_CAPABILITIES` (`usesBom`, `usesVariants`, `usesPreOrder`, `usesAppointments`, `usesWarranty`) فعلياً داخل `applyBusinessSectorUI()` لتكييف التبويبات والأدوات تلقائياً مع قطاع المشروع المختار.
  2. إضافة مفتاح **«الوضع المتقدم»** (`#advancedModeToggle`) لإخفاء الوحدات الثقيلة (دراسة الجدوى، الأكاديمية، مركز التقارير الـ 8) افتراضياً عن التاجر الجديد مع إتاحتها بضغطة واحدة دون حذف أي ميزة.
  3. بناء معالج الإعداد السريع من 3 خطوات (`#onboardingWizardModal`: اختيار القطاع -> هوية المتجر ورابط `/store/:slug` -> أول منتج/خدمة ومعاينة الرابط الجاهز للمشاركة).
- **النسخة الاحتياطية:** `.remediation_backups/step74/`
- **نتائج الفحص الصريحة:**
  - `npm run build:standalone`: **PASS** (`554,242 bytes`, تغطية Tailwind 100%).
  - `npm test`: **PASS** (`108 / 108`, `0 FAIL`, `0 SKIP`).
### STEP 75 — صفحة الهبوط الاحترافية بالثيم البنفسجي وبوابة الدخول/التسجيل (`Landing Page & Auth Routing`)
- **الحالة:** مكتمل ومُتحقق محلياً (`109 / 109 PASS`, `0 FAIL`, `0 SKIP`) — `STEP 61` التحقق الحي ما زال مفتوحاً.
- **الملفات الجديدة والمعدّلة:**
  - `frontend/landing.html` (صفحة الهبوط بالثيم البنفسجي فاتح/داكن بزر أيقونة واحد متبدّل `#themeToggleBtn`، أبعاد هواتف `9:19.5`، خلفية ترويسة معمارية، بطاقات باقات متوازنة كمبيوتر/جوال مرتبطة بـ `/api/public/plans`، لغة تخاطب العميل الليبي مباشرة بدون مصطلحات تقنية، صفر تقييمات وهمية، ونموذج تسجيل/دخول حقيقي يوجّه إلى `/app`).
  - `server/index.js` (فصل `GET /` لصفحة الهبوط مع `ETag`/`304`/`gzip`/`CSP`/`HSTS`، وتخصيص `GET /app` و`/index.html` لتطبيق التاجر، وإضافة `GET /api/public/plans`).
  - `frontend/index.html` + `dist/mashroui-min-beiti-v2.html` (دعم `?auth=login` و`?auth=register`؛ متطابقان بايت-لبايت: `554,785 bytes`).
  - `tests/platform.test.js` (إضافة الاختبار `83. [STEP 75]`) و`tests/browser_e2e.py` (توجيه الاختبار إلى `/app` + تحقق `py_compile`).
- **النسخة الاحتياطية:** `.remediation_backups/step75/`
- **نتائج الفحص الصريحة:**
  - `npm run build:standalone`: **PASS** (`554,785 bytes`, تغطية Tailwind 100%).
  - `npm test`: **PASS** (`109 / 109`, `0 FAIL`, `0 SKIP`).
  - `python3 -m py_compile tests/browser_e2e.py`: **PASS**.
### STEP 76 — بوابة الإطلاق النهائية الشاملة (`Final Pro Release Gate — Migrations 001–018` — إغلاق `PHASE 17`)
- **الحالة:** مكتمل محلياً (`109 / 109 PASS`, `0 FAIL`, `0 SKIP`) — قرار بوابة الإطلاق: **`PENDING LIVE VERIFICATION`** بانتظار تنفيذ التحقق الحي على جهاز مالك المشروع (`STEP 61` + `STEP 76`).
- **الملفات المعدّلة والمولّدة:**
  - `scripts/release-gate.js` (تحديث التحقق المحلي ليشمل الترحيلات الـ 18 `001`–`018` بالكامل + إضافة فحص `local_pro_platform_artifacts` لملفات `frontend/landing.html`, `frontend/storefront.html`, `frontend/admin.html`, `tests/pro_variants.test.js`, `tests/pro_appointments.test.js`, `tests/pro_repairs.test.js`).
  - `docs/STEP_BY_STEP_LAUNCH_GUIDE.md` (إضافة ملحق الإطلاق النهائي لـ `STEP 76` شاملاً تطبيق الترحيلات `016`–`018`، مسارات `/`, `/app`, `/store/:slug`, `/admin`، وأوامر التحقق الحي النهائي على Windows CMD).
  - `RELEASE_GATE_REPORT.md` (توليد تقرير بوابة الإطلاق الرسمي المحدّث).
- **النسخة الاحتياطية:** `.remediation_backups/step76/`
- **نتائج الفحص الصريحة:**
  - `npm run build:standalone`: **PASS** (`554,785 bytes`, تطابق بايت-لبايت بين `frontend/index.html` و`dist/mashroui-min-beiti-v2.html`, `SHA-256: b30ae3b5b280f1f9...`, `290` كلاس Tailwind محلي بدون CDN).
  - `npm test`: **PASS** (`109 / 109`, `0 FAIL`, `0 SKIP`).
  - `npm run release:gate`: **PENDING LIVE VERIFICATION** (جميع الفحوص المحلية **PASS** باستثناء تحذير متوقع لعدم وجود `.env` في البيئة المعزولة).
  - **الفحوص الحية (Supabase Live / Migrations 001–018 Cloud / RLS Live / Gemini Live / Selenium E2E):** **NOT TESTED — REASON:** البيئة السحابية معزولة عن الإنترنت ومتصفح Chromium المعزول محجوب بـ `E2E_BROWSER_ENV_BLOCKED`؛ تُنفّذ على جهازك لإصدار قرار **`GO`** النهائي.
