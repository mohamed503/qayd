# تقرير مواءمة المسافات والانحناءات والارتفاعات (`Spacing / Radius / Elevation`) — DS-09

**المرحلة:** DS-09 (اعتماد سلّم Spacing / Radius / Elevation وتصنيف قيم `border-radius` في التطبيق الرئيسي بين معيارية واستثناءات معتمدة)  
**خط الأساس:** `STEP 115D` + `DS-06..DS-08`  
**ملاحظة اللقطات البصرية:** لقطات المقارنة الحية في المتصفح تبقى `BLOCKED` في بيئة الـ sandbox (`E2E_BROWSER_ENV_BLOCKED`) كما وُثّق في `DS-00`؛ التعديلات البصرية في هذه الخطوة محصورة في مواءمتين دقيقتين بفارق `+1px` فقط (`9px → 10px` و`13px → 14px`) دون مساس بأي شكل كبسولي أو دائري أو POS أو ثيم.

---

## 1. السلالم المعتمدة في `frontend/design-system/tokens.css`

- **Spacing Scale (مضاعفات `4px`):** `--ds-space-1` (`4px`) ← `--ds-space-2` (`8px`) ← `--ds-space-3` (`12px`) ← `--ds-space-4` (`16px`) ← `--ds-space-5` (`20px`) ← `--ds-space-6` (`24px`) ← `--ds-space-8` (`32px`) ← `--ds-space-10` (`40px`) ← `--ds-space-12` (`48px`).
- **Radius Scale:** `--ds-radius-xs` (`6px`) · `--ds-radius-sm` (`10px`) · `--ds-radius-md` (`14px`) · `--ds-radius-lg` (`18px`) · `--ds-radius-card` (`22px`) · `--ds-radius-xl` (`24px`) · `--ds-radius-2xl` (`28px`) · `--ds-radius-pill` (`9999px`).
- **Elevation Scale:** `--ds-elev-0` (`none`) · `--ds-elev-1` (`var(--ds-shadow-card)`) · `--ds-elev-2` (قوائم/بطاقات مرتفعة) · `--ds-elev-3` (نوافذ حوارية/درج).

---

## 2. تصنيف جميع قيم `border-radius` الـ `26` المرصودة في `frontend/index.html` (`L15–L750`)

### أ. القيم التي تمت مواءمتها (`Aligned` — تقليل التشتت بفارق `1px`)
| القيمة القديمة | المواضع (`frontend/index.html`) | القيمة المعيارية الجديدة | المبرر |
|---|---|---|---|
| `9px` (`1x`) | `L660` (`.pv-type-btn`) | `var(--ds-radius-sm, 10px)` | قيمة شاذة بفارق `1px` عن بقية بطاقات وقوائم `.pv-*` (`10px`). |
| `13px` (`2x`) | `L398` (تبويب فرعي)، `L442` (`.qayd-sb-grp-btn`) | `var(--ds-radius-md, 14px)` | قيمة شاذة بفارق `1px` عن `--ds-radius-md` (`14px`) المستخدم في القائمة والبنرات. |

### ب. القيم المعيارية المطابقة للسلّم (مُبقاة كمرجع معياري)
- `6px` (`--ds-radius-xs` — `.pv-cell-input`, `.sp-kbd`)
- `8px` (مدخلات وأزرار مدمجة `.pv-btn`, `.pv-input`, `:focus-visible`)
- `10px` (`--ds-radius-sm` — `7x`: `.qayd-sb-sub .nav-item`, `.pv-ac-menu`, `.pv-sum-card`...)
- `12px` (`2x`: `.qayd-sb-search`, حقول الإدخال)
- `14px` (`--ds-radius-md` — `5x`: `.qayd-doc-lock-banner`, `.pv-shell`...)
- `16px` (`6x`: `.qayd-coa-wrap`, بطاقات داخلية)
- `18px` (`--ds-radius-lg` — `4x`: `t-emerald .pv-hdr`, شاشات فرعية)

### ج. الاستثناءات المعتمدة المحمية (`Approved Exceptions` — لا تُسطّح)
1. **الأشكال الكبسولية والدائرية والهيكلية (`4` قيم):**
   - `999px` (`20x`: كبسولات التنقل والشارات وأزرار الاعتماد) · `9999px` (`2x`: `.pos-v12-pill`, `.pos-v12-usb-dot`) · `0` (`1x`: reset) · `8px 8px 0 0` (`1x`: `.pv-tab` تبويب علوي).
2. **هندسة الثيمات المقصودة (`STEP 24` و`STEP 115D` — `4` قيم):**
   - `20px` (`t-violet` و`t-cloud .pv-hdr`) · `22px` (`--ds-radius-card`: بطاقات `t-violet` و`t-cloud` والبطاقة الأساسية) · `26px` (التنقل السفلي العائم) · `28px` (`--ds-radius-2xl`: `t-violet .hero-flame`).
3. **مساحة عمل نقطة البيع `PRO POS V12` (`9` قيم بالـ `rem` محمية بالكامل):**
   - `0.375rem`, `0.5rem`, `0.55rem`, `0.6rem`, `0.65rem`, `0.75rem`, `0.85rem`, `0.9rem`, `1rem` (`.pos-v12-*`).
