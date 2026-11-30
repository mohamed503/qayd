# عقد التوكنز الدلالي الرسمي (`Token Contract`) — Mashroui Min Beiti V5 (قيد — QAYD) — DS-05

**المرحلة:** DS-05 (اعتماد الأسماء الدلالية الموحّدة وطبقة الـ Aliases الانتقالية دون تعديل CSS بعد)  
**خط الأساس وقرارات الاعتماد:** `STEP 115D` (`BASELINE.md` · `TOKEN_INVENTORY.md` · `DESIGN_DECISIONS.md` — القرارات `D-01`–`D-09` معتمدة من المالك بتاريخ `2026-11-30`).  
**حالة تعديل CSS:** لا يوجد أي تعديل في CSS أو HTML أو JS في هذه الخطوة (`0` ملفات تطبيقية معدّلة؛ يبدأ التطبيق الفعلي في `DS-06`).

---

## 1. فلسفة التسمية والقواعد الحاكمة للعقد

1. **بادئة دلالية واضحة (`--ds-*`):** جميع التوكنز الرسمية الجديدة تستخدم البادئة `--ds-` لمنع أي تصادم مع متغيرات قديمة أو أدوات Tailwind المجمّعة (`#tw-offline-compiled`).
2. **صفر تغيير بصري صامت (Zero Visual Drift):** في `DS-06` تُحقن قيم `--ds-*` مطابقةً تماماً لقيم `STEP 115D` المعتمدة في `DESIGN_DECISIONS.md` (`D-02`–`D-07`)، وتُربط المتغيرات القائمة بـ Aliases دون حذف أي متغير قديم قبل إثبات خلوّه من المستهلكين.
3. **إغلاق الثغرات الست غير المعرّفة:** يغلق العقد فوراً مراجع `var()` غير المعرّفة المرصودة في `DS-01` داخل `frontend/index.html` (`--surface-2`, `--bad`, `--accent-soft`, `--text`, `--soft`, `--shadow`) عبر طبقة الـ Aliases.
4. **التوافق مع البناء المستقل (`DS-06`):** يُنشأ المصدر المركزي في `frontend/design-system/tokens.css` ويُحقن تلقائياً عبر `node frontend/build-standalone.js` داخل `<style id="qayd-design-tokens">` حتى يظل `dist/mashroui-min-beiti-v2.html` مطابقاً بايت-ببايت ويعمل دون اتصال.

---

## 2. قاموس التوكنز الرسمية (`Canonical Tokens`)

### أ. الخلفيات والأسطح (`Background / Surface / Elevated Surface`)
| التوكن الرسمي | الدور الدلالي | `t-emerald` (Light / Dark) | `t-violet` (Light / Dark) | `t-cloud` (Light / Dark) |
|---|---|---|---|---|
| `--ds-bg` | خلفية الصفحة الرئيسية | `#EFF8F5` / `#08120F` | `#EEF1F9` / `#0E1018` | تدرج السحابي الفاتح / الداكن |
| `--ds-bg-solid` | لون خلفية صلب احتياطي | `#EFF8F5` / `#08120F` | `#EEF1F9` / `#0E1018` | `#EDF2F7` / `#0C0F16` |
| `--ds-surface` | سطح البطاقات الأساسي | `#FFFFFF` / `#0F1F1A` | `#FFFFFF` / `#171A26` | `#FFFFFF` / `#151924` |
| `--ds-surface-subtle` | سطح ثانوي/ناعم وحقول | `#E4F3ED` / `#162B24` | `#F4F6FC` / `#1F2333` | `#F1F5F9` / `#1D2230` |
| `--ds-surface-elevated` | سطح مرتفع (نوافذ/قوائم) | `#FFFFFF` / `#142822` | `#FFFFFF` / `#1D2130` | `#FFFFFF` / `#1B202E` |

### ب. النصوص (`Text Primary / Secondary / Muted`)
| التوكن الرسمي | الدور الدلالي | `t-emerald` (Light / Dark) | `t-violet` (Light / Dark) | `t-cloud` (Light / Dark) |
|---|---|---|---|---|
| `--ds-text-primary` | النص الأساسي والعناوين | `#07291F` / `#ECFDF5` | `#141726` / `#F4F6FC` | `#0F1115` / `#F8FAFC` |
| `--ds-text-secondary` | النص الثانوي والوصف | `#244F42` / `#C2E5D8` | `#3F4660` / `#CFD5E8` | `#333A48` / `#CBD5E1` |
| `--ds-text-muted` | التسميات الخافتة والتواريخ | `#497165` / `#84B3A2` | `#646D8A` / `#949EB8` | `#5B6475` / `#94A3B8` |

### ج. الحدود والفواصل (`Border / Divider`)
| التوكن الرسمي | الدور الدلالي | `t-emerald` (Light / Dark) | `t-violet` (Light / Dark) | `t-cloud` (Light / Dark) |
|---|---|---|---|---|
| `--ds-border` | حدود البطاقات والحقول | `#D0E7DE` / `#213D34` | `#E2E7F4` / `#2A3044` | `#DCE4EE` / `#282F42` |
| `--ds-divider` | فواصل صفوف الجداول والقوائم | `rgba(7,41,31,0.08)` / `rgba(236,253,245,0.08)` | `rgba(20,23,38,0.08)` / `rgba(244,246,252,0.08)` | `rgba(15,17,21,0.08)` / `rgba(248,250,252,0.08)` |

### د. الهوية اللونية والـ Hero وهوية «قيد — QAYD» (`Brand Accent / Hero / QAYD Shell`)
| التوكن الرسمي | الدور الدلالي | `t-emerald` (Light / Dark) | `t-violet` (Light / Dark) | `t-cloud` (Light / Dark) |
|---|---|---|---|---|
| `--ds-accent` | اللون المميّز الأساسي (`D-02`) | `#065F46` / `#34D399` | `#5B3DF5` / `#A594FF` | `#0F1115` / `#F8FAFC` |
| `--ds-accent-fg` | لون النص فوق `--ds-accent` | `#FFFFFF` / `#022C22` | `#FFFFFF` / `#0E1018` | `#FFFFFF` / `#0C0F16` |
| `--ds-accent-subtle` | خلفية ناعمة للـ Accent (`D-07`) | `#DCF5EC` / `rgba(52,211,153,0.16)` | `#EFEBFD` / `rgba(139,115,255,0.16)` | `#E8EEF5` / `rgba(248,250,252,0.14)` |
| `--ds-accent-strong` | درجة أغمق لحالات Hover/Active | `#044E3A` / `#10B981` | `#4628D8` / `#7357FA` | `#000000` / `#E2E8F0` |
| `--ds-hero-bg` | خلفية بطاقة Hero (`D-03`–`D-05`) | `155deg #064E3B→#022C22` | `145deg #5B3DF5→#6845FA` / `#4328D6→#6042F5` | اللؤلؤي الفاتح / `#1D2333→#191E2D→#2B2028` |
| `--ds-hero-fg` | لون النص فوق Hero (`D-03`) | `#FFFFFF` / `#FFFFFF` | `#FFFFFF` / `#FFFFFF` | `#0F1115` / `#F8FAFC` |
| `--ds-logo-sb-primary` | اللون الأساسي لشعار «قيد» في السايدبار | `#FFFFFF` / `#FFFFFF` | `#5B3DF5` / `#A594FF` | `#0F1115` / `#F8FAFC` |
| `--ds-logo-sb-accent` | اللون المميّز لشعار «قيد» في السايدبار | `#34D399` / `#34D399` | `#7C5CFC` / `#C4B5FD` | `#059669` / `#34D399` |
| `--ds-mob-hdr-bg` | خلفية هيدر الجوال الجديد | `#04392B` / `#071914` | `#FFFFFF` / `#131621` | `rgba(255,255,255,0.92)` / `#121620` |

### هـ. الحالات الدلالية المستقلة (`Semantic Status` — مستقلة عن Brand Accent)
| التوكن الرسمي | Light (`t-emerald` وفق `D-06`) | Light (`t-violet` / `t-cloud`) | Dark (مشترك وفق `D-07`) |
|---|---|---|---|
| `--ds-ok` / `--ds-ok-bg` | `#047857` / `#D1FAE5` | `#047857` / `#ECFDF5` | `#34D399` / `rgba(52,211,153,0.16)` |
| `--ds-warn` / `--ds-warn-bg` | `#B45309` / `#FEF3C7` | `#B45309` / `#FFFBEB` | `#FBBF24` / `rgba(251,191,36,0.16)` |
| `--ds-danger` / `--ds-danger-bg` | `#B91C1C` / `#FEE2E2` | `#B91C1C` / `#FEF2F2` | `#F87171` / `rgba(248,113,113,0.16)` |
| `--ds-info` / `--ds-info-bg` | `#1D4ED8` / `#DBEAFE` | `#1D4ED8` / `#EFF6FF` | `#60A5FA` / `rgba(96,165,250,0.16)` |

### و. التركيز والظلال والـ Overlay (`Focus Ring / Overlay / Shadow`)
| التوكن الرسمي | القيمة المرجعية |
|---|---|
| `--ds-focus-ring` | `0 0 0 3px color-mix(in srgb, var(--ds-accent) 28%, transparent)` (مع fallback `0 0 0 3px rgba(6, 95, 70, 0.28)`) |
| `--ds-overlay` | `rgba(15, 23, 42, 0.55)` (فاتح) · `rgba(2, 6, 23, 0.72)` (داكن) |
| `--ds-shadow-card` | موروث من `--card-shadow` لكل ثيم (`none` في الوضع الداكن) |
| `--ds-shadow-elevated` | `0 18px 40px -16px rgba(15, 23, 42, 0.24)` |
| `--ds-inner-top` | `none` (فاتح، و`inset 0 1px 0 rgba(255,255,255,0.9)` لـ `t-cloud`) · `inset 0 1px 0 rgba(255,255,255,0.06)` (داكن) |

### ز. الطباعة والمسافات والانحناءات والحركة (`Typography / Spacing / Radius / Motion`)
- **Typography:**
  - `--ds-font-sans: 'IBM Plex Sans Arabic', system-ui, -apple-system, sans-serif;`
  - `--ds-font-display: 'Readex Pro', 'IBM Plex Sans Arabic', sans-serif;`
  - `--ds-font-mono: 'JetBrains Mono', ui-monospace, SFMono-Regular, monospace;`
  - **عقد الأرقام المالية (`.num`):** `font-variant-numeric: tabular-nums; direction: ltr; unicode-bidi: isolate;` + الحفاظ الإلزامي على `td.num, th.num { display: table-cell; }`.
- **Spacing Scale (مضاعفات `4px`):**
  - `--ds-space-1: 4px` · `--ds-space-2: 8px` · `--ds-space-3: 12px` · `--ds-space-4: 16px` · `--ds-space-5: 20px` · `--ds-space-6: 24px` · `--ds-space-8: 32px` · `--ds-space-10: 40px` · `--ds-space-12: 48px`.
- **Radius Scale (توحيد الـ `29` قيمة متفرقة تدريجياً دون كسر الهوية):**
  - `--ds-radius-xs: 6px` · `--ds-radius-sm: 10px` · `--ds-radius-md: 14px` · `--ds-radius-lg: 18px` · `--ds-radius-xl: 24px` · `--ds-radius-2xl: 28px` · `--ds-radius-pill: 9999px`.
- **Motion (صفر `transition: all` + احترام `prefers-reduced-motion`):**
  - `--ds-duration-fast: 140ms` · `--ds-duration-base: 220ms` · `--ds-duration-slow: 320ms`
  - `--ds-ease-standard: cubic-bezier(0.2, 0.8, 0.2, 1)`

---

## 3. جدول الـ Aliases الانتقالية (`Legacy → Canonical`)

تُعرَّف جميع هذه الـ Aliases في طبقة التوافق بـ `DS-06` حتى لا ينكسر أي selector قائم في `index.html` أو `admin.html` أو `landing.html` أو `storefront.html`:

| الاسم القديم / المستهلك حالياً | التوكن الرسمي المقابل (`Canonical`) | الحالة / الملاحظة |
|---|---|---|
| `--bg` · `--page-bg` (`landing`) | `var(--ds-bg)` | نشط (4 أسطح) |
| `--bg-solid` | `var(--ds-bg-solid)` | احتياطي |
| `--surface` | `var(--ds-surface)` | نشط (4 أسطح) |
| `--surface-soft` · `--surface-2` (`21x` غير معرّف في `index`) · `--soft` (`2x` غير معرّف) | `var(--ds-surface-subtle)` | **يصلح 23 استدعاء غير معرّف في `index.html`** |
| `--ink` · `--text` (`3x` غير معرّف في `index`) | `var(--ds-text-primary)` | **يصلح 3 استدعاءات غير معرّفة في `index.html`** |
| `--ink-2` | `var(--ds-text-secondary)` | نشط (4 أسطح) |
| `--muted` · `--ink-3` (المواصفة) | `var(--ds-text-muted)` | توحيد اسم المواصفة والكود |
| `--border` · `--bd` (`storefront` + المواصفة) | `var(--ds-border)` | توحيد عبر الأسطح |
| `--accent` · `--flame` | `var(--ds-accent)` | نشط |
| `--accent-ink` | `var(--ds-accent-fg)` | نشط |
| `--flame-soft` · `--accent-soft` (`5x` غير معرّف في `index`) | `var(--ds-accent-subtle)` | **يصلح 5 استدعاءات غير معرّفة في `index.html`** |
| `--flame-deep` · `--accent-deep` (`landing`) | `var(--ds-accent-strong)` | نشط |
| `--hero-bg` · `--sunset` | `var(--ds-hero-bg)` | وفق قرارَي `D-03` و`D-04` |
| `--hero-ink` | `var(--ds-hero-fg)` | وفق قرار `D-03` |
| `--logo-sb-p` / `--logo-sb-a` / `--mob-hdr-bg` | `var(--ds-logo-sb-primary)` / `var(--ds-logo-sb-accent)` / `var(--ds-mob-hdr-bg)` | هوية «قيد — QAYD» |
| `--ok` / `--ok-bg` | `var(--ds-ok)` / `var(--ds-ok-bg)` | نشط |
| `--warn` / `--warn-bg` | `var(--ds-warn)` / `var(--ds-warn-bg)` | نشط |
| `--err` / `--err-bg` · `--bad` (`20x` غير معرّف في `index`) | `var(--ds-danger)` / `var(--ds-danger-bg)` | **يصلح 20 استدعاء غير معرّف لـ `--bad` في `index.html`** |
| `--card-shadow` · `--shadow` (`1x` غير معرّف في `index`) | `var(--ds-shadow-card)` | **يصلح استدعاء `--shadow` غير المعرّف** |
| `--inner-top` | `var(--ds-inner-top)` | نشط |

---

## 4. سجل التحقق — DS-05

- **تعديلات CSS أو كود التطبيق:** `0` (بصمات SHA-256 للملفات الخمسة مطابقة لخط الأساس `DS-00`).
- **اعتماد القرارات السابقة:** حُدّثت حالة قرارات `D-01`–`D-09` في `docs/design-system/DESIGN_DECISIONS.md` إلى `معتمد من المالك (2026-11-30)`.
- **حالة القبول:** `PASS` — جاهز للانتقال بعد موافقة المالك إلى **DS-06** (إنشاء `frontend/design-system/tokens.css` وربط حقنه في `frontend/build-standalone.js` و`frontend/index.html` كأول خطوة تنفيذية غير كاسرة، مع تشغيل `npm run build:standalone` و`npm test`).
