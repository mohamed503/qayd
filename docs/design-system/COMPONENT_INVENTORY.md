# جرد المكونات والأنماط — Mashroui Min Beiti V5 (قيد — QAYD) — DS-02

**المرحلة:** DS-02 (جرد المكونات والأنماط ومستهلكيها قبل إنشاء أي بدائل)  
**خط الأساس المعتمد:** `STEP 115D` (`docs/design-system/BASELINE.md` و`docs/design-system/TOKEN_INVENTORY.md`)  
**حالة تعديل HTML/CSS/JS:** لا يوجد أي تعديل (`0` ملفات تطبيقية معدّلة).  
**قاعدة التحقق:** لم يُصنَّف أي مكون كـ «مشترك» إلا بعد تتبع مستهلكيه الفعليين في الملفات الأربع (`frontend/index.html`، `frontend/admin.html`، `frontend/landing.html`، `frontend/storefront.html`).

---

## 1. خريطة مقاطع CSS المرجعية في التطبيق الرئيسي (`frontend/index.html` — `L15–L750`)

| النطاق | الوصف الفعلي في الكود |
|---|---|
| `L14` | `<style id="tw-offline-compiled">` — أدوات Tailwind المجمّعة دون اتصال (`343` أداة عبر `tailwind-offline-compiler.js`). |
| `L16–L216` | **PHASE 6 (STEP 22):** تعريف التوكنز للثيمات الثلاثة (`t-emerald`, `t-violet`, `t-cloud`) مع الوضع الداكن المستقل والقواعد الأساسية للبطاقات والأزرار والحقول والجداول. |
| `L217–L311` | **STEP 24:** الهوية البصرية المميزة لكل ثيم عبر التبويبات الخمسة (`Hero`, `KPI`, `Surface` per theme). |
| `L312–L403` | **PHASE 9 (STEP 39):** شريط التبويبات الفرعية القابل للتمرير (`.seg-btn`) ومكوّنات الأوامر للثيمات الثلاثة. |
| `L404–L448` | **STEP 113:** توكنز هوية «قيد — QAYD» (`--logo-sb-p/a`, `--mob-hdr-bg`) + صلابة الجداول (`td.num`) + القائمة الشجرية ذات الـ 9 أقسام + هيدر الجوال. |
| `L449–L456` | **STEP 115D:** تكييف زر نقطة البيع (`#posCheckoutBtn`) وترويسة مركز الفواتير (`.pv-hdr`) مع الثيمات الثلاثة. |
| `L457–L475` | **STEP 114A:** أنماط شجرة دليل الحسابات القابلة للفتح والتسكير (`.qayd-coa-*`). |
| `L476–L610` | **STEP 40B:** الشريط الجانبي القابل للطي مع التجاوب لسطح المكتب والتابلت والجوال + التنقل السفلي. |
| `L611–L655` | **STEP 105C:** معمارية نقطة البيع الاحترافية `PRO POS V12` بعمودين RTL (`.pos-v12-*`). |
| `L656–L708` | **STEP 106C:** مركز الفواتير والسندات المحاسبية (`.pv-*`). |
| `L709–L732` | **STEP 107:** لوحة الأوامر السريعة `Ctrl+K` ومركز التنبيهات FIFO (`.sp-*`). |
| `L733–L750` | **STEP 109:** بطاقة المستشار الذكي الحتمي (`#verifiedAdvisorCard`) وأنماط المتغيرات (`.va-*`). |

---

## 2. جرد المكونات الأساسية والمرشحة للمشاركة (Layer 2 — Shared Components)

> **تفسير عمود «مشترك فعلياً؟»:** يُعد المكون مشتركاً فقط إذا ظهرت له تعريفات ومستهلكون في **سطحين أو أكثر**؛ وإلا يُصنّف «خاص بسطح واحد» حتى وإن تشابه الاسم.

| المكون | مكان التعريف | المستهلكون (عدد الظهور) | حالات التفاعل المرصودة | دعم RTL | دعم Dark | دعم Responsive | وجود تكرار | مشترك فعلياً؟ |
|---|---|---|---|---|---|---|---|---|
| **Buttons** (`.btn`, `.btn-primary`, `.btn-soft`, `.btn-danger`) | `index.html` (`L16–L216`) · `admin.html` · `landing.html` · `storefront.html` | `index`: `717` · `admin`: `42` · `landing`: `53` · `storefront`: `26` | `:hover` (جزئي في `index`/`landing` فقط)، `:active` (`index`/`landing`)، **`:disabled` = 0 في الكل**، **`:focus-visible` في `index` فقط** | نعم | `index` + `landing` + `admin` (داكن فقط) | جزئي (لمس في `index` عبر `pointer: coarse`) | **مرتفع:** 4 تعريفات مستقلة + بادئات منفصلة (`.pv-btn`, `.pos-v12-btn`) | **نعم (4 أسطح)** |
| **Cards & Surfaces** (`.card`, `.soft`, `.kpi`, `.pv-card`) | `index.html` · `admin.html` · `landing.html` · `storefront.html` | `index`: `500` · `admin`: `24` · `landing`: `50` · `storefront`: `16` | Static / Hover خفيف في بطاقات `landing` | نعم | `index` + `landing` + `admin` | نعم | **مرتفع:** تعريف `.card` مكرر بـ 4 قيم `border-radius` وحدود مختلفة | **نعم (4 أسطح)** |
| **Form Controls** (`.field`, `input`, `select`, `textarea`) | `index.html` · `admin.html` · `landing.html` · `storefront.html` | `index`: `310` · `admin`: `20` · `landing`: `4` · `storefront`: `6` | `:focus` في `index` (`5x`) و`admin` (`1x`)؛ **`:disabled` = 0**؛ لا توجد حالة `aria-invalid` موحّدة | نعم | `index` + `admin` | نعم في `index` (قواعد لمس `44px`) | **متوسط:** `.field` مكرر بين `index` و`admin` و`storefront` بأحجام وحدود مختلفة | **نعم (4 أسطح)** |
| **Tables & `.num` Isolation** (`<table>`, `td.num`, `.num`) | `index.html` (`L404–L448`) · `admin.html` · (`.num` فقط في `landing`/`storefront`) | الجداول: `index`: `37` · `admin`: `5` · (`.num`: `501` / `21` / `20` / `10`) | Hover صفوف جزئي في `index` | **نعم** (`tabular-nums` + `direction: ltr` + `td.num { display: table-cell }`) | `index` + `admin` | تمرير أفقي (`overflow-x: auto`) في `index` | **منخفض:** `.num` متكرر بـ 4 تعريفات متقاربة، بينما حماية `td.num` في `index` فقط | **نعم (الجداول: 2 · `.num`: 4)** |
| **Badges / Status Pills** (`.badge`, `.b-ok/warn/err/info`, `.pv-badge-*`, `.va-badge-*`, `.sp-pill-*`) | `index.html` · `admin.html` · `landing.html` | `index`: `43` · `admin`: `31` · `landing`: `6` · `storefront`: `0` | Static / Indicator | نعم | `index` + `admin` | نعم | **مرتفع جداً:** 5 عائلات شارات مختلفة بألوان Hex مباشرة (`#059669`, `#d97706`, `#dc2626`, `#6ee7b7`...) | **نعم (3 أسطح)** |
| **Dialogs / Modals** (`role="dialog"`, `aria-modal`, `.modal`) | `index.html` (`27` حواراً) · `landing.html` (`1`) · `storefront.html` (`1`) | `index`: `75` إشارة (`27` dialog) · `admin`: `0` · `landing`: `14` · `storefront`: `8` | Open/Close عبر JS (`hidden`/`.open`)؛ إدارة التركيز بلوحة المفاتيح غير موثّقة آلياً | نعم | `index` + `landing` | نعم في `index` و`landing`؛ `storefront` بدون `@media` | **متوسط:** 3 تطبيقات مستقلة للنوافذ الحوارية | **نعم (3 أسطح)** |
| **Toasts / Alerts / Banners** (`.toast`, `.msg.ok/err`, `.pv-recover-banner`) | `index.html` · `admin.html` · `storefront.html` (`.msg`) | `index`: `46` · `admin`: `26` · `landing`: `0` · `storefront`: `2` (`.msg`) | Show/Hide مؤقت عبر JS | نعم | `index` + `admin` | نعم | **متوسط:** `.toast` معرف بشكل مستقل في `index` (`#141414`) و`admin` (`#1e293b`) | **نعم (2–3 أسطح)** |
| **Tabs / Segmented Controls** (`.seg-btn`, `.pv-type-btn`, `.cat`) | `index.html` (`L312–L403`, `L656+`) · `storefront.html` (`.cat`) | `index`: `32` · `storefront`: `.cat` للفئات | `.active` / `:hover` | نعم | `index` فقط | تمرير أفقي في `index` | **منخفض:** `.seg-btn` خاص بالتطبيق الرئيسي، و`.cat` خاص بالمتجر | **خاص بـ `index` (و`.cat` بـ `storefront`)** |
| **Navigation / Sidebar / Bottom Nav** (`.sidebar`, `.qayd-sb-*`, `.nav-btn`, `.bottom-nav`) | `index.html` (`L404–L610`) · `admin.html` | `index`: `79` · `admin`: `14` · `landing`: `.nav-*` · `storefront`: `0` | `.active`, `.open`, Collapse/Expand | نعم | `index` + `admin` | `index`: 3 نقاط (`<768`, `768–1023`, `>=1024`) · `admin`: `<=900px` | **طبيعي (Shell-specific):** كل سطح له بنية تنقل مختلفة وظيفياً | **خاص بكل Shell** |
| **Empty / Loading States** | مضمّن كنصوص/أيقونات داخل `index.html` (`11` إشارة) و`storefront.html` (`1`) | `index`: `11` · `storefront`: `1` · `admin`/`landing`: `0` | غير موحّد (لا يوجد مكون Skeleton قياسي) | نعم | جزئي | نعم | لا يوجد عقد موحّد بعد (مرشح في `DS-08+`) | **غير موحّد بعد** |

---

## 3. جرد أنماط المجال وهوية «قيد — QAYD» (Layer 3 — Domain Patterns)

جميع هذه الأنماط تعيش داخل `frontend/index.html` وترتبط مباشرة بواجهات API ومنطق الأعمال (ممنوع تغيير منطقها في خطة التصميم):

| النمط / الوحدة | المعرّفات / الأصناف الأساسية | موقع CSS | دعم الثيمات الـ 3 وDark | الملاحظات المعمارية |
|---|---|---|---|---|
| **هوية «قيد — QAYD» والتنقل الشجري (STEP 113)** | `#qaydSidebarLogo`, `#qaydMobileLogo`, `#qaydSidebarNav`, `#qaydSidebarSearch`, `#qaydMobMenuBtn`, `.qayd-sb-*` | `L404–L448` | **نعم بالكامل** (`--logo-sb-p/a`, `--mob-hdr-bg`) | 9 أقسام شجرية مع بحث فوري واختصارات؛ مرتبطة بدوال تنقل `switchTab` واختبارات `qayd_shell_step113.test.js`. |
| **وحدة المحاسبة المتكاملة (STEP 114A–114D)** | `#qaydCoaTreeCard`, `#qaydVouchersCard`, `#qaydJournalEntryCard`, `#qaydJournalBookCard`, `#qaydBalancesCard`, `#qaydAccountingSettingsCard` | `L457–L475` + أدوات Tailwind المحلية | **نعم** (تستهلك متغيرات الثيم + `td.num`) | مرتبطة بـ 4 ملفات اختبارات عقد واجهة (`step114a–d`) وبمسارات `/api/accounting/**`. |
| **مركز الأطراف الموسّع (STEP 115A)** | `#qaydPartnersHubCard` (المناديب · شركات الشحن · 3PL) | أدوات Tailwind المحلية + `.card`/`.field` | **نعم** | مرتبط بـ `/api/partners/**` و`/api/reps/commissions` واختبار `step115a`. |
| **سند تعديل الجرد المخزني (STEP 115B)** | `#qaydStockAdjustmentCard` | أدوات Tailwind المحلية + `td.num` | **نعم** | مرتبط بـ `/api/inventory/stock-adjustment` واختبار `step115b`. |
| **دليل «كيف يخدم قيد؟» وأكاديمية التسويق (STEP 115C)** | `#qaydHowItWorksCard`, `#qaydMarketingAcademyCard` | أدوات Tailwind المحلية + `.card` | **نعم** | حفظ تقدم محلي (`localStorage`) + اختبارات `step115c`. |
| **الشارتات التنفيذية لكل ثيم (STEP 115D)** | `#qaydThemeReportsShowcase` (أعمدة الزمردي + قوس/دائرة البنفسجي + منحنى/نبض السحابي) | `L449–L456` + SVG مولّد بـ JS | **نعم (تكوين بصري خاص بكل ثيم)** | يتبدّل تلقائياً حسب الثيم؛ ألوان SVG مصنفة `Chart/data visualization` ويجب عدم تسطيحها. |
| **نقطة البيع الاحترافية `PRO POS V12` (STEP 105C)** | `.pos-v12-*` (`29` صنفاً، `178` استخداماً)، `#posCheckoutBtn` | `L611–L655` + `L449–L456` | **متخصص تشغيلياً** (خلفية إجماليات داكنة `#0f172a` + تكيّف زر الاعتماد بالثيم) | مساحة عمل RTL بعمودين مع باركود ووزن وورديات وسلال معلقة؛ محمية من التعميم. |
| **مركز الفواتير والسندات الاحترافي (STEP 106C)** | `.pv-*` (`40` صنفاً، `279` استخداماً) | `L656–L708` + `L449–L456` | جزئي (يحتوي ألوان Hex مباشرة للحالات في `.pv-badge-*` و`.pv-btn-*`) | مرتبط بـ `pro_invoices_vouchers.test.js`؛ ترويسة `.pv-hdr` تتكيّف مع الثيمات الثلاثة. |
| **لوحة الأوامر والتنبيهات `Ctrl+K` (STEP 107)** | `.sp-*` (`15` صنفاً، `61` استخداماً) | `L709–L732` | جزئي (`.sp-pill-warn/crit` بألوان Hex مباشرة) | مرتبط بمحرك البحث `HashMap+Trie+Trigram` واختبار `search_engine_step107.test.js`. |
| **المستشار الحتمي والمتغيرات (STEP 109 / Variants)** | `#verifiedAdvisorCard`, `.va-*` (`13` صنفاً، `34` استخداماً) | `L733–L750` | جزئي | مرتبط بـ `advisor_queries.test.js` و`pro_variants*.test.js`. |

---

## 4. مصفوفة فجوات حالات التفاعل وإتاحة الوصول والتجاوب (مرصودة ساكنًا)

| المعيار | `frontend/index.html` | `frontend/admin.html` | `frontend/landing.html` | `frontend/storefront.html` |
|---|---:|---:|---:|---:|
| أصناف CSS الفريدة في `<head>` (مخصّصة) | `166` | `24` | `97` | `36` |
| قواعد `:hover` | `15` | `0` | `5` | `0` |
| قواعد `:focus-visible` | `1` | `0` | `0` | `0` |
| قواعد `:focus` | `5` | `1` | `0` | `0` |
| قواعد `:active` | `2` | `0` | `2` | `0` |
| قواعد `:disabled` | **`0`** | **`0`** | **`0`** | **`0`** |
| قواعد `prefers-reduced-motion` | `1` | **`0`** | **`0`** | **`0`** |
| استعلامات `@media` | `10` | `1` (`<=900px`) | `2` (`<=1024`, `<=600`) | **`0`** |
| `role="dialog"` / `aria-modal` | `27` / `27` | `0` / `0` | `1` / `1` | `1` / `1` |
| `aria-label` | `537` | `3` | `9` | `7` |

---

## 5. المكونات التي لا يمكن استخراجها بأمان من الملف الحالي (`Unsafe to Extract`)

بناءً على الفحص الفعلي، يُمنع استخراج المكونات التالية أو إعادة هيكلة DOM/JS الخاص بها ضمن مراحل التصميم الحالية (تُحسَّن عبر التوكنز وطبقة CSS غير الكاسرة فقط):

1. **كتل الطباعة والتصدير التسع داخل `<script>` في `frontend/index.html` (`L5072–L11767`):** تُحقن داخل نوافذ طباعة مستقلة (`window.open` / `document.write`) دون وصول لـ `:root` الصفحة الأم؛ استخراجها إلى CSS خارجي سيكسر طباعة الفواتير والباركود وكشوف الحساب.
2. **مساحة عمل نقطة البيع `PRO POS V12` (`.pos-v12-*`، `#posCheckoutBtn`):** مرتبطة بـ `178` مرجعاً واختصارات لوحة المفاتيح والباركود والوزن والورديات؛ يُكتفى بتوحيد التوكنز المسموح بها دون تغيير هيكلها أو تخطيطها.
3. **كتلة `#tw-offline-compiled` (`L14` في `frontend/index.html`):** مولّدة آلياً من `frontend/tailwind-offline-compiler.js` ومختبرة في اختبارات العقود (`343` أداة)؛ أي تعديل يدوي عليها سيُفقد عند إعادة البناء.
4. **شاشات المحاسبة والأطراف والجرد والدليل والشارتات (`#qayd*` — `78` معرّفاً):** مربوطة مباشرة بـ `11` ملف اختبار عقد واجهة (`step113` إلى `step115d`) وتعتمد على معرّفات DOM صريحة وقوالب `innerHTML` ديناميكية؛ يُمنع تغيير معرّفاتها أو بنيتها الدلالية.
5. **بطاقات وتركيبات `STEP 24` و`STEP 115D` الخاصة بكل ثيم:** تمثّل الهوية البصرية المعتمدة لكل من `t-emerald` و`t-violet` و`t-cloud`؛ دمجها في قالب موحد يُعد مخالفة صريحة لقرار المالك.
6. **النوافذ الحوارية الـ 27 في `frontend/index.html`:** مربوطة بمعالجات `onclick` و`id` مباشرة داخل JavaScript المضمّن؛ تُحسَّن عبر عقد CSS موحّد لحالات التركيز والتباين والتجاوب بدلاً من استبدالها بمحرك مودال جديد.
