# سجل قرارات التصميم وحسم الانحرافات البصرية — Mashroui Min Beiti V5 (قيد — QAYD) — DS-04

**المرحلة:** DS-04 (حسم الفروقات بين `PHASE6_UI_DESIGN_SPEC.md` والتنفيذ الفعلي قبل اعتماد Token Contract في `DS-05`)  
**خط الأساس المعتمد:** `STEP 115D` (`docs/design-system/BASELINE.md` · `TOKEN_INVENTORY.md` · `COMPONENT_INVENTORY.md` · `SURFACE_THEME_MATRIX.md`)  
**حالة تعديل CSS والمواصفة:** لا يوجد أي تعديل في CSS ولا في `PHASE6_UI_DESIGN_SPEC.md` حتى اعتماد المالك رسمياً (`0` ملفات تطبيقية معدّلة).

---

## 1. جدول قرارات الفروقات بين المواصفة والكود (`D-01` – `D-09`)

> **آلية الاعتماد:** بالردّ بـ **«موافق»** تُعتمد المقترحات الموصى بها أدناه كما هي؛ أو يمكن للمالك تعديل أي بند برقم قراره (مثلاً: `D-02: اعتمد قيمة المواصفة #8B73FF`).

| رقم القرار | النطاق / المتغير | قيمة المواصفة (`PHASE6_UI_DESIGN_SPEC.md`) | القيمة الفعلية في الكود (`STEP 115D`) | الأثر البصري / الهندسي | المقترح الموصى به | قرار المالك |
|---|---|---|---|---|---|---|
| **D-01** | أسماء التوكنز الدلالية | `--surface-2`, `--ink-3`, `--bd`, `--accent-soft`, `--hero-bg` | `--surface-soft`, `--muted`, `--border`, `--flame-soft`, `--sunset` (مع `21` استدعاء غير معرّف لـ `--surface-2` و`20` لـ `--bad` و`5` لـ `--accent-soft`) | وجود استدعاءات `var()` غير معرّفة يسبّب سقوطها لقيم fallback غير متسقة | **اعتماد أسماء Canonical دلالية واضحة في `DS-05` مع طبقة Aliases انتقالية** تغطي جميع الأسماء القديمة وغير المعرّفة (`--surface-2`, `--bad`, `--accent-soft`, `--text`, `--soft`, `--shadow`, `--bd`, `--ink-3`, `--hero-bg`) دون كسر أي مكون | معتمد من المالك 2026-11-30 ( طبقة Canonical + Aliases) |
| **D-02** | `html.dark.t-violet` ← `--accent` | `#8B73FF` | `#A594FF` | `#A594FF` أفتح وأعلى تبايناً (WCAG AA) فوق سطح `#171A26` في الوضع الداكن البنفسجي | **الإبقاء على قيمة الكود `#A594FF`** وتحديث `PHASE6_UI_DESIGN_SPEC.md` لمطابقتها بعد الاعتماد | معتمد من المالك 2026-11-30 ( `#A594FF`) |
| **D-03** | `html.t-cloud` (Light) ← `--hero-bg` / `--sunset` و`--hero-ink` | تدرج لؤلؤي فاتح (`rgba(255,255,255,0.96)` → `rgba(255,232,222,0.72)`) بنص `#0F1115` | `--sunset` معرّف كفحمي داكن (`#1E293B → #0F172A`) بينما قاعدة `.hero-flame` في `L229` تفرض التدرج اللؤلؤي ونص `var(--ink-2)` | ازدواجية بين المتغير `--sunset` وبين `.hero-flame` تجعل أي عنصر آخر يستخدم `--sunset` يظهر داكناً عكس هوية Cloud الفاتحة | **تثبيت التدرج اللؤلؤي الفاتح للـ Hero في `t-cloud` (كما يظهر فعلياً في `.hero-flame` والمواصفة)** وفصل متغير `--hero-bg` اللؤلؤي عن التدرج الفحمي المستخدم لشارات/أيقونات Cloud | معتمد من المالك 2026-11-30 ( فصل `--hero-bg` اللؤلؤي مع الحفاظ على المظهر الحالي تماماً) |
| **D-04** | `html.dark.t-cloud` ← `--hero-bg` / `--sunset` | `linear-gradient(135deg, #1D2333 0%, #191E2D 65%, #2B2028 100%)` | `.hero-flame` (`L236`) تستخدم التدرج نفسه حرفياً، بينما `--sunset` معرّف بـ `#1E2538 → #151924` | ازدواجية بلا فائدة بصرية لأن الهيرو الفعلي يطابق المواصفة | **توحيد `--hero-bg` في `html.dark.t-cloud` على قيمة `.hero-flame` والمواصفة** (`#1D2333 → #191E2D → #2B2028`) بدون أي تغيّر بصري | معتمد من المالك 2026-11-30 ( توحيد على قيمة المواصفة/الهيرو الحالية) |
| **D-05** | `html.t-violet` (Light) ← نهاية تدرج Hero | `linear-gradient(145deg, #5B3DF5 0%, #7B5CFF 100%)` | `linear-gradient(145deg, #5B3DF5 0%, #6845FA 100%)` | فرق بصري طفيف جداً؛ `#6845FA` يعطي تبايناً أعلى قليلاً للنص الأبيض | **الإبقاء على قيمة الكود `#6845FA`** وتحديث المواصفة لمطابقتها (Zero silent redesign) | معتمد من المالك 2026-11-30 ( `#6845FA`) |
| **D-06** | `t-emerald` (Light) ← خلفيات الحالات الدلالية (`--ok-bg`, `--warn-bg`, `--err-bg`) | `#ECFDF5` · `#FFFBEB` · `#FEF2F2` | `#D1FAE5` · `#FEF3C7` · `#FEE2E2` (بينما `t-violet` و`t-cloud` يطابقان المواصفة) | في الزمردي الفاتح الخلفية الأساسية `--bg: #EFF8F5` قريبة جداً من `#ECFDF5`، لذا `#D1FAE5` تعطي تمييزاً أوضح للشارات | **الإبقاء على قيم الكود الحالية في `t-emerald`** (`#D1FAE5`, `#FEF3C7`, `#FEE2E2`) لتمايزها فوق الخلفية النعناعية وتوثيقها رسمياً | معتمد من المالك 2026-11-30 ( الإبقاء على قيم الكود) |
| **D-07** | `html.dark` ← شفافيات `--ok-bg` و`--flame-soft` | `--ok-bg: rgba(16,185,129,0.16)` · `emerald soft: 0.15` · `cloud soft: 0.12` | `--ok-bg: rgba(52,211,153,0.16)` · `emerald soft: 0.16` · `cloud soft: 0.14` | فرق طفيف جداً لا يغيّر التباين | **الإبقاء على قيم الكود الحالية** وتحديث المواصفة لتطابق الواقع | معتمد من المالك 2026-11-30 ( الإبقاء على قيم الكود) |
| **D-08** | حضور هوية «قيد — QAYD» في الأسطح الثانوية (`admin.html`, `storefront.html`, `landing.html`) | غير مذكورة في `PHASE6_UI_DESIGN_SPEC.md` | مدمجة بالكامل في `index.html` فقط؛ غائبة عن عناوين `admin.html` و`storefront.html` | توحيد الهوية دون المساس بعزل لوحة الإدارة أو استقلالية المتجر | **إدراج هوية «قيد — QAYD» رسمياً في العقود (`DS-05`+) وتحديث عناوين/شارات `admin.html` و`storefront.html` لاحقاً في `DS-15`–`DS-17`** مع إبقاء الهوية اللونية المستقلة لكل سطح | معتمد من المالك 2026-11-30 ( توحيد اسم/شارة «قيد — QAYD» دون دمج الثيمات) |
| **D-09** | سلوك ثيم المتجر العام (`frontend/storefront.html`) | لم تحدد هل المتجر العام يتبع ثيم المستأجر أم يبقى Emerald | `storefront.html` يعمل بزمردي فاتح ثابت (`#065F46`) ولا يرسل `server/index.js` أي حقل ثيم في `/api/public/store/:slug` | ربطه بثيم التاجر يتطلب تعديل `server/` (ممنوع ضمن خطة التصميم) | **الإبقاء على المتجر العام بزمردي فاتح ثابت (الخيار أ)** وتوحيد عقود الخطوط والأزرار والتجاوب (`@media`) وإتاحة الوصول فقط، وتأجيل الثيم الديناميكي لتذكرة خادم منفصلة إن رغب المالك مستقبلاً | معتمد من المالك 2026-11-30 ( الخيار أ — Emerald ثابت) |

---

## 2. فك تصنيف الألوان المباشرة الـ `13` المصنّفة `Unknown pending review` في `DS-01`

تبيّن من الفحص أن سبب تصنيف هذه الألوان كـ `Unknown pending review` في `DS-01` هو ظهورها في **سياقين أو أكثر** داخل نفس الملف. فيما يلي فصلها السياقي الدقيق لاستخدامه في `DS-05`/`DS-06` دون حذف أي لون:

| الملف | اللون | السياقات الفعلية المرصودة | التصنيف المفصول المقترح (لمرحلة `DS-05`/`DS-06`) |
|---|---|---|---|
| `frontend/admin.html` | `#6ee7b7` | `.b-ok` + `.nav-btn.active` | يُربط في `.b-ok` بتوكن `Semantic status` (`--ok`)، وفي `.nav-btn.active` بتوكن `Brand/Accent` (`--accent`). |
| `frontend/index.html` | `#022c22` | `.hero-cta` + `html.dark.t-emerald .seg-btn.active` | `Brand` (`--accent-ink` للثيم الزمردي على الأزرار الفاتحة). |
| `frontend/index.html` | `#059669` | `.pv-badge-ok`, `.pv-btn-ok`, `.va-badge-ok` | `Semantic status` (حالة نجاح في الفواتير والمتغيرات → يرتبط بتوكن `--ok`). |
| `frontend/index.html` | `#0f1115` | `html.t-cloud #posCheckoutBtn` + `html.t-cloud .pv-shell .pv-hdr` | `Brand` (اللون الفحمي الأساسي لثيم Cloud في POS والفواتير → `--accent`). |
| `frontend/index.html` | `#0f172a` | `.pos-v12-totals`, `.pos-v12-calc-screen` + قوالب الطباعة `body` | يُفصل: في `.pos-v12-*` يبقى **`POS-specific`**، وفي قوالب JS يبقى **`Print-only`** (لا يُلمس). |
| `frontend/index.html` | `#10b981` | `.pos-v12-usb-dot.is-on` + `.seg-btn.active` + `.seg-m2` | يُفصل: في `.pos-v12-usb-dot.is-on` يصنف **`Semantic status / POS`**، وفي `.seg-*` يصنف **`Brand`** للزمردي. |
| `frontend/index.html` | `#5b3df5` | `html.t-violet` في `#posCheckoutBtn`, `.pv-hdr`, `.seg-btn.active` | `Brand` (`--accent` لثيم Violet عبر المكونات). |
| `frontend/index.html` | `#a7f3d0` | `html.t-emerald` في `#posCheckoutBtn` و`.hero-cta` | `Brand / Decorative-CTA` (لون زر CTA النعناعي المعتمد في المواصفة للزمردي). |
| `frontend/index.html` | `#cbd5e1` | `html.dark.t-cloud .hero-flame p/span` + حدود جداول الطباعة `td,th` | يُفصل: في `.hero-flame` يرتبط بتوكن **`Text` (`--ink-2`)**، وفي قوالب الطباعة يبقى **`Print-only`**. |
| `frontend/index.html` | `#f8fafc` | `.pos-v12-totals` + `html.dark.t-cloud #posCheckoutBtn` + `.hero-flame` | يُفصل: في `.pos-v12-totals` يبقى **`POS-specific`**، وفي `dark.t-cloud` يرتبط بـ **`Brand/Text` (`--ink`/`--accent`)**. |
| `frontend/index.html` | `#fff` | `.pv-btn-*`, `.pv-type-btn.active` + `@media print` | يُفصل: في الواجهة يرتبط بـ **`Text` (`--accent-ink` / `--on-accent`)**، وفي `@media print` يبقى **`Print-only`**. |
| `frontend/index.html` | `#ffffff` | `.btn-primary`, `.hero-cta`, `.pos-v12-pill.is-active` | **`Text / Surface`** (`--accent-ink` للنصوص على الخلفيات اللونية، و`--surface` للأسطح البيضاء). |
| `frontend/storefront.html` | `#a7f3d0` | `.hero-meta` + `.msg.ok` | يُفصل: في `.hero-meta` يصنف **`Decorative/hero`**، وفي `.msg.ok` يصنف **`Semantic status`**. |

---

## 3. سجل التحقق — DS-04

- **تعديلات CSS أو الكود:** `0` (بصمات SHA-256 للملفات الخمسة مطابقة تماماً لخط الأساس `DS-00`).
- **تحديث `PHASE6_UI_DESIGN_SPEC.md`:** مؤجّل لما بعد موافقة المالك على القرارات أعلاه (التزاماً بقاعدة `DS-04`: «تحديث الوثيقة المرجعية بعد القرار، لا قبل القرار»).
- **حالة القبول:** `PASS` — تم اعتماد قرارات `D-01`–`D-09` من المالك بتاريخ `2026-11-30` للانتقال إلى **DS-05 (`docs/design-system/TOKEN_CONTRACT.md`)**.
