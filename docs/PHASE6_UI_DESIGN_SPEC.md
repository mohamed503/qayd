# PHASE6_UI_DESIGN_SPEC.md — المرجع التصميمي الكامل للثيمات الثلاثة والشاشات الثلاث

هذا الملف هو **مصدر الحقيقة الوحيد (Single Source of Truth)** لأي وكيل ينفّذ خطوات `PHASE 6` (`STEP 22` – `STEP 24`) في محادثة جديدة، إلى جانب النماذج التفاعلية المرجعية المرفقة في:
- `docs/ui-prototypes/3-themes-3-screens-reference.html` (مرجع الشاشات الثلاث: جوال `390px` + تابلت `820px` + كمبيوتر `1280px` لكل ثيم)
- `docs/ui-prototypes/full-app-tabs-cart-reference.html` (مرجع التبويبات الخمسة والمتجر والسلة وحاسبة التسعير)

---

## 1. توكنز الألوان الدقيقة (Light + Independent Dark Mode — WCAG AA >= 4.5:1)

### الثيم 1 (الافتراضي): الزمرد الملكي (`t-emerald`)
- **الوضع الفاتح:**
  - `--bg: #EFF8F5`, `--bg-solid: #EFF8F5`, `--surface: #FFFFFF`, `--surface-2: #E4F3ED`, `--bd: #D0E7DE`
  - `--ink: #07291F`, `--ink-2: #244F42`, `--ink-3: #497165`
  - `--accent: #065F46`, `--accent-ink: #FFFFFF`, `--accent-soft: #DCF5EC`
  - `--hero-bg: linear-gradient(155deg, #064E3B 0%, #022C22 100%)`, `--hero-ink: #FFFFFF`
  - `--sb-bg: #04392B`, `--sb-ink: #ECFDF5`, `--sb-muted: #99D5C0`
  - `--nav-bg: #04392B`, `--nav-ink: #99D5C0`, `--nav-active-bg: rgba(110, 231, 183, 0.22)`, `--nav-active-ink: #FFFFFF`
  - زر CTA الأساسي على الهيرو: خلفية `#A7F3D0` بنص `#022C22`
- **الوضع الداكن (`html.dark .t-emerald`):**
  - `--bg: #08120F`, `--surface: #0F1F1A`, `--surface-2: #162B24`, `--bd: #213D34`
  - `--ink: #ECFDF5`, `--ink-2: #C2E5D8`, `--ink-3: #84B3A2`
  - `--accent: #34D399`, `--accent-ink: #022C22`, `--accent-soft: rgba(52, 211, 153, 0.16)`
  - `--sb-bg: #071914`, `--nav-bg: #09261E`, `--inner-top: inset 0 1px 0 rgba(255,255,255,0.06)`

### الثيم 2: نبض البنفسجي (`t-violet`)
- **الوضع الفاتح:**
  - `--bg: #EEF1F9`, `--bg-solid: #EEF1F9`, `--surface: #FFFFFF`, `--surface-2: #F4F6FC`, `--bd: #E2E7F4`
  - `--ink: #141726`, `--ink-2: #3F4660`, `--ink-3: #646D8A`
  - `--accent: #5B3DF5`, `--accent-ink: #FFFFFF`, `--accent-soft: #EFEBFD`
  - `--hero-bg: linear-gradient(145deg, #5B3DF5 0%, #6845FA 100%)`, `--hero-ink: #FFFFFF`
  - `--sb-bg: #FFFFFF`, `--sb-ink: #141726`, `--sb-muted: #646D8A`
  - `--nav-bg: #FFFFFF`, `--nav-ink: #646D8A`, `--nav-active-bg: #EFEBFD`, `--nav-active-ink: #5B3DF5`
- **الوضع الداكن (`html.dark .t-violet`):**
  - `--bg: #0E1018`, `--surface: #171A26`, `--surface-2: #1F2333`, `--bd: #2A3044`
  - `--ink: #F4F6FC`, `--ink-2: #CFD5E8`, `--ink-3: #949EB8`
  - `--accent: #A594FF`, `--accent-ink: #0E1018`, `--accent-soft: rgba(139, 115, 255, 0.16)`
  - `--hero-bg: linear-gradient(145deg, #4328D6 0%, #6042F5 100%)`, `--sb-bg: #131621`, `--nav-bg: #171A26`

### الثيم 3: الصفاء السحابي (`t-cloud`)
- **الوضع الفاتح:**
  - `--bg: linear-gradient(180deg, #DAE6F2 0%, #EDF2F7 42%, #F4F6F9 100%)`, `--bg-solid: #EDF2F7`
  - `--surface: #FFFFFF`, `--surface-2: #F1F5F9`, `--bd: #DCE4EE`
  - `--ink: #0F1115`, `--ink-2: #333A48`, `--ink-3: #5B6475`
  - `--accent: #0F1115`, `--accent-ink: #FFFFFF`, `--accent-soft: #E8EEF5`
  - `--hero-bg: linear-gradient(135deg, rgba(255,255,255,0.96) 0%, rgba(245,249,255,0.9) 58%, rgba(255,232,222,0.72) 100%)`, `--hero-ink: #0F1115`
  - `--sb-bg: rgba(255,255,255,0.94)`, `--nav-bg: #FFFFFF`, `--nav-active-bg: #F1F5F9`, `--nav-active-ink: #0F1115`
- **الوضع الداكن (`html.dark .t-cloud`):**
  - `--bg: linear-gradient(180deg, #111622 0%, #0C0F16 45%, #0A0C12 100%)`, `--bg-solid: #0C0F16`
  - `--surface: #151924`, `--surface-2: #1D2230`, `--bd: #282F42`
  - `--ink: #F8FAFC`, `--ink-2: #CBD5E1`, `--ink-3: #94A3B8`
  - `--accent: #F8FAFC`, `--accent-ink: #0C0F16`, `--accent-soft: rgba(248, 250, 252, 0.14)`
  - `--hero-bg: linear-gradient(135deg, #1D2333 0%, #191E2D 65%, #2B2028 100%)`

### ألوان الحالات الدلالية المشتركة (مقترنة دائماً بنقطة + نص)
- Success: `--ok: #047857` / `--ok-bg: #D1FAE5` في `t-emerald` و`#ECFDF5` في `t-violet`/`t-cloud` (داكن: `#34D399` / `rgba(52,211,153,0.16)`)
- Warning: `--warn: #B45309` / `--warn-bg: #FEF3C7` في `t-emerald` و`#FFFBEB` في `t-violet`/`t-cloud` (داكن: `#FBBF24` / `rgba(245,158,11,0.16)`)
- Error: `--err: #B91C1C` / `--err-bg: #FEE2E2` في `t-emerald` و`#FEF2F2` في `t-violet`/`t-cloud` (داكن: `#F87171` / `rgba(239,68,68,0.16)`)

---

## 2. مصفوفة التكيّف عبر الشاشات الثلاث (Mobile-First)
1. **الجوال (`< 768px` — الأولوية الأولى):**
   - تنقل سفلي عائم ثابت (`min-height: 46px` لكل زر + `env(safe-area-inset-bottom, 0px)`).
   - بطاقات عمود واحد للطلبيات والمنتجات، بدون جداول أفقية ضيقة.
   - `font-size: 16px` لحقول الإدخال على `@media (pointer: coarse)` لمنع تكبير iOS.
2. **التابلت (`768px – 1023px`):**
   - شريط أيقونات جانبي نحيف (`74px`) بدلاً من الشريط السفلي، مع تلميحات `title`/`aria-label`.
   - شبكات عمودين (`grid-cols-2`) للمؤشرات والبطاقات والمنتجات.
3. **الكمبيوتر (`>= 1024px`):**
   - سايدبار كامل (`244px`) بتفاصيل المشروع والتنقل الكامل.
   - شريط مؤشرات من 4 أعمدة (`grid-cols-4`) + جداول بيانات منضبطة للأعمدة الرقمية (`tabular-nums`) للطلبيات والفواتير.

---

## 3. تفرد كل ثيم عبر التبويبات الخمسة (لا يجوز أن يكون مجرد تبديل لون)
| التبويب | الزمرد الملكي (`t-emerald`) | نبض البنفسجي (`t-violet`) | الصفاء السحابي (`t-cloud`) |
|---|---|---|---|
| **الرئيسية** | هيرو زمردي عميق + ورقة نعناعية منحنية + شبكة `4×2` سريعة | ترويسة بنفسجية منحنية + بطاقة مبيعات/مصاريف متداخلة + شبكة `2×2` | بطاقة رصيد زجاجية لؤلؤية + زر إخفاء الرصيد + أزرار كبسولية وزر `+` أسود دائري |
| **العمليات** | بطاقات طلبيات بشريط تقدم تحصيل مقطّع (`seg-meter`) وشارة متبقي داكنة | صفوف حركات بأيقونات ملونة ناعمة وتباين بنفسجي | ورقة حركات بيضاء نظيفة بفواصل رقيقة وأرقام ملونة دلالياً |
| **المالية** | شريط السيولة المقطّع `MeterChart` + بطاقة ملخص تحصيل | أشرطة تقدم أفقية (`يوم/أسبوع/شهر`) + حلقة أرباح دائرية | مخطط أعمدة أسبوعي بفقاعة ذروة سوداء `#0F1115` + خط مقارن متقطع |
| **المتجر والسلة** | بطاقات منتجات بإطار نعناعي وزر سلة زمردي عائم | بطاقات ناعمة بظلال بنفسجية وشارات هامش ربح بنفسجية | بطاقات فائقة النظافة بأزرار فحمية سوداء ودرج سلة لؤلؤي |
| **التنقل السفلي والسايدبار** | شريط سفلي زمردي داكن `rounded-full` + سايدبار زمردي داكن | شريط سفلي أبيض ناعم + سايدبار أبيض بمؤشر بنفسجي | شريط سفلي أبيض بسيط + سايدبار زجاجي فاتح بمؤشر فحمي |

---

## 4. قواعد غير قابلة للتفاوض عند التنفيذ (`STEP 22`–`24`)
- **Typography:** تطبيق `.num` (`font-variant-numeric: tabular-nums; direction: ltr; unicode-bidi: isolate;`) على كل مبالغ `د.ل` والأرقام.
- **Icons:** استخدام `Lucide` فقط بسماكة `1.75–1.8px` بدون إيموجي نصية (`🇱🇾 📅 📍 🚗`).
- **Animation Perf:** صفر `transition: all`؛ خصائص Composite-only (`transform`, `opacity`) + `prefers-reduced-motion: reduce`.
- **Mobile-Native:** `viewport-fit=cover`, `overscroll-behavior: none/contain`, `touch-action: manipulation`, وحصر `:hover` داخل `@media (hover: hover) and (pointer: fine)`.
- **Accessibility:** `:focus-visible`, `role="dialog"` + `aria-modal="true"` + إغلاق `Escape` للنوافذ، و`<label>`/`aria-label` لكل حقل.
- **Break-UI:** `min-w-0`, `overflow-wrap: anywhere`, `line-clamp-2` مع `title`, وإخفاء الحقول الاختيارية الفارغة بدلاً من `—`.

---

## 5. التحديث المرجعي المعتمد بعد نظام التصميم (`DS-04` / `DS-24`)
- **المصدر المركزي للتوكنز والعقود:** `frontend/design-system/tokens.css` (محقون آلياً في `#qayd-design-tokens` عبر `node frontend/build-standalone.js`) ومرجع التوكنز [`docs/design-system/TOKEN_CONTRACT.md`](./design-system/TOKEN_CONTRACT.md).
- **هوية «قيد — QAYD» المعتمدة (`D-08`):** الشعار المتكيّف (`--ds-logo-sb-primary` / `--ds-logo-sb-accent`)، القائمة الشجرية ذات الـ 9 أقسام، وهيدر الجوال (`--ds-mob-hdr-bg`)، مع ثبات المتجر العام `storefront.html` على الزمردي الفاتح (`D-09`).
- **توثيق الفروقات المغلقة (`D-02`–`D-07`):** حُدّثت قيم البنفسجي الداكن (`#A594FF`)، ونهاية تدرج البنفسجي الفاتح (`#6845FA`)، وخلفيات الحالات الدلالية، وشفافيات الوضع الداكن لتطابق التنفيذ الفعلي المعتمد في [`docs/design-system/DESIGN_DECISIONS.md`](./design-system/DESIGN_DECISIONS.md).
