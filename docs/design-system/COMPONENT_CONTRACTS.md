# عقود المكونات الأساسية (`Component Contracts`) — Mashroui Min Beiti V5 (قيد — QAYD) — DS-10

**المرحلة:** DS-10 (المرحلة 4 — توثيق عقود المكونات الأساسية قبل تنفيذ `DS-11`–`DS-14`)  
**خط الأساس:** `STEP 115D` + `DS-00..DS-09` (`303/303 PASS`)  
**حالة تعديل الكود:** لا يوجد أي تعديل في HTML أو CSS أو JS في هذه الخطوة (`0` ملفات تطبيقية معدّلة).  
**القاعدة الحاكمة:** لا تجريد (Abstraction) لمجرد تقليل عدد الأسطر، ولا فرض لتكوين بصري واحد يلغي شخصية الثيمات الثلاثة (`t-emerald`، `t-violet`، `t-cloud`) أو تخصص `POS`.

---

## 1. عقد الأزرار وأزرار الأيقونات (`Buttons & Icon Buttons` — يُنفَّذ في `DS-11`)

- **الأصناف المستهدفة:** `.btn`, `.btn-primary`, `.btn-ghost`, `.btn-soft`, `.btn-danger`, `.btn-circle`, `.pv-btn`, مع الحفاظ على تخصيص `#posCheckoutBtn` و`.pos-v12-btn`.
- **المتغيرات (Variants) والفصل الدلالي:**
  - `Primary`: يستهلك `--ds-accent` ونص `--ds-accent-fg` (يُمنع استخدام `--ds-ok` كبديل عن Brand Accent).
  - `Secondary / Soft`: يستهلك `--ds-surface-subtle` مع حدود `--ds-border` ونص `--ds-text-primary`.
  - `Ghost`: خلفية شفافة مع نص `--ds-text-secondary` وHover بـ `--ds-surface-subtle`.
  - `Danger`: يستهلك `--ds-danger` / `--ds-danger-bg` (لا يُستبدل بـ Accent).
  - `Icon Button`: يتطلب `aria-label` صريحاً (إلزامي عند غياب النص المرئي).
- **الحالات الإلزامية:**
  - `Default` · `Hover` (محصور داخل `@media (hover: hover) and (pointer: fine)` لتجنّب sticky hover على اللمس) · `Focus-visible` (`box-shadow: var(--ds-focus-ring); outline: 2px solid var(--ds-accent); outline-offset: 2px;`) · `Active` (`transform: scale(0.98)` مع احترام `prefers-reduced-motion`).
  - `Disabled` (`:disabled`, `[aria-disabled="true"]`): `opacity: 0.48; cursor: not-allowed; pointer-events: none;` — **يُمنع** أن يبدو الزر المعطّل قابلاً للنقر أو يتغيّر عند Hover.
  - `Loading` (`[aria-busy="true"]`, `.is-loading`): تعطيل النقر مؤقتاً (`pointer-events: none; opacity: 0.72;`) مع مؤشر تحميل نصي/أيقوني.
- **RTL واللمس:** محاذاة `inline-flex; align-items: center; justify-content: center; gap: var(--ds-space-2);`، والحد الأدنى للهدف اللمسي `min-height: 44px` على `@media (pointer: coarse)`.

---

## 2. عقد الشارات ومؤشرات الحالة (`Badges & Status Pills` — يُنفَّذ في `DS-11`)

- **الأصناف المستهدفة:** `.badge`, `.b-ok`, `.b-warn`, `.b-err`, `.b-info`, `.pv-badge-*`, `.va-badge-*`, `.sp-pill-*`.
- **عقد الألوان الدلالية المستقلة:**
  - Success → `--ds-ok` على `--ds-ok-bg`
  - Warning → `--ds-warn` على `--ds-warn-bg`
  - Danger/Error → `--ds-danger` على `--ds-danger-bg`
  - Info → `--ds-info` على `--ds-info-bg`
  - Neutral → `--ds-text-secondary` على `--ds-surface-subtle`
- **إتاحة الوصول (Accessibility):** لا يجوز الاعتماد على اللون وحده للدلالة على الحالة؛ تُقرن الشارة دائماً بنص وصفي واضح (أو نقطة + نص)، ولا تُستخدم للضغط ما لم تكن داخل `<button>`.

---

## 3. عقد عناصر النماذج (`Form Controls` — يُنفَّذ في `DS-12`)

- **النطاق:** `.field`, `input`, `select`, `textarea`, `input[type="checkbox"]`, `input[type="radio"]`, وحقول البحث (`.qayd-sb-search`, `.search`).
- **عقد الترميز والوصول (`Markup & ARIA`):**
  - كل حقل يرتبط بـ `<label for="...">` أو `aria-label` صريح.
  - رسائل المساعدة والخطأ ترتبط عبر `aria-describedby` وحالة الخطأ عبر `aria-invalid="true"` أو صنف `.is-invalid` (حدود `--ds-danger` دون تغيير قواعد التحقق في منطق الأعمال).
- **الحالات الإلزامية:**
  - `Default` (خلفية `--ds-surface` أو `--ds-surface-subtle` وحدود `--ds-border`) · `Focus-visible` (`border-color: var(--ds-accent); box-shadow: var(--ds-focus-ring);`) · `Disabled` (`opacity: 0.55; cursor: not-allowed;`) · `Readonly` (خلفية خافتة بدون مؤشر خطأ) · `Invalid` (`border-color: var(--ds-danger)`).
- **RTL والهاتف:**
  - `font-size: 16px` على `@media (pointer: coarse)` لمنع تكبير iOS التلقائي.
  - `min-height: 44px` على الشاشات اللمسية.
  - النصوص العربية بمحاذاة `right`، بينما حقول الأرقام والباركود والبريد والهاتف تحمل `.num` أو `dir="ltr"` مع الحفاظ على محاذاة مناسبة دون انقلاب علامة السالب.

---

## 4. عقد الجداول والفلاتر والترقيم (`Tables / Filters / Pagination` — يُنفَّذ في `DS-13`)

- **النطاق:** جميع الجداول في `frontend/index.html` (`37` جدولاً تشمل المحاسبة وFIFO والمخزون والجرد والأطراف) و`frontend/admin.html` (`5` جداول).
- **عقد الأرقام والأعمدة:**
  - `td.num, th.num { display: table-cell !important; font-variant-numeric: tabular-nums; direction: ltr; unicode-bidi: isolate; text-align: right; white-space: nowrap; }`.
  - رؤوس الأعمدة واضحة بخلفية `--ds-surface-subtle` وفواصل `--ds-divider` أو `--ds-border`.
  - عدم قص البيانات الحرجة (اسم الصنف، رقم الفاتورة، الرصيد) مع استخدام `overflow-wrap: anywhere` للنصوص الطويلة فقط.
- **التجاوب المدروس (ليست قاعدة واحدة للجميع):**
  - الجداول المالية والمحاسبية الكثيفة (دفتر اليومية، FIFO، كشف الحساب، الجرد): تُغلف بحاوية تمرير أفقي `overflow-x: auto; -webkit-overflow-scrolling: touch;` للحفاظ على تراصف الأعمدة الرقمية.
  - قوائم البطاقات والطلبات على الهاتف (`<768px`): تعرض كبطاقات عمود واحد حيثما اعتُمد ذلك في `PHASE6`.
- **الحالة الفارغة والترقيم:** عند صفر نتائج يعرض صف أو حاوية `.ds-empty` واضحة بدلاً من جدول فارغ صامت؛ ولا يُمس منطق الفرز أو البحث أو الترقيم الموجود في JS.

---

## 5. عقد النوافذ الحوارية والأدراج والتنبيهات والحالات الفارغة والتحميل (`Dialogs / Drawers / Toasts / Empty & Loading` — يُنفَّذ في `DS-14`)

- **النوافذ الحوارية (`role="dialog"`):**
  - تتطلب `role="dialog"` و`aria-modal="true"` و`aria-labelledby` أو `aria-label`.
  - إغلاق عبر زر واضح ومفتاح `Escape`، مع عدم فقدان بيانات النموذج عند نقر خارجي غير مقصود في النماذج الحساسة، وإعادة التركيز للعنصر الذي فتح النافذة عند الإغلاق حيثما أمكن دون تغيير منطق الأزرار.
  - خلفية `--ds-overlay` وظل `--ds-elev-3`.
- **الأدراج (`Drawers` / القائمة الجانبية للجوال):**
  - خلفية حاجبة `.qayd-sb-backdrop` مع إغلاق بـ `Escape` والنقر خارج الدرج، واحترام `prefers-reduced-motion: reduce`.
- **التنبيهات (`Toasts` / `.toast`):**
  - تحمل `role="status"` و`aria-live="polite"` (أو `role="alert"` للأخطاء الحرجة) مع تباين لا يقل عن WCAG AA.
- **الحالات الفارغة والتحميل (`.ds-empty`, `.skeleton`):**
  - `.ds-empty`: أيقونة خافتة + عنوان مختصر + وصف توجيهي بـ `--ds-text-muted`.
  - `.skeleton`: حركة خفيفة تتوقف تلقائياً داخل `@media (prefers-reduced-motion: reduce)`.

---

## 6. حدود عدم التجريد (ما يبقى خارج الاستخراج في المرحلة 4)

- **تركيبات الثيمات المقصودة (`STEP 24` و`STEP 115D`):** لا تُدمج في قالب بطاقة موحّد.
- **مساحة عمل `PRO POS V12`:** تحتفظ بتخطيطها السريع بعمودين واختصاراتها دون فرض قالب لوحة قيادة عام.
- **كتل الطباعة الـ `9` داخل JS (`L5072–L11767`) و`#tw-offline-compiled`:** محمية من التعديل اليدوي أو الاستخراج.
- **منطق الأعمال والـ DOM IDs (`#qayd*` وغيرها):** ممنوع تغيير أي `id` أو `onclick` أو مسار API أو حسابات ضمن خطوات التصميم.
