# نظام التصميم المعتمد — Mashroui Min Beiti V5 (قيد — QAYD)

**الحالة:** مكتمل محلياً (`DS-00` ← `DS-24` · `333/333 PASS` · تطابق التوزيع المستقل بايت-ببايت)  
**خط الأساس المرجعي:** `STEP 115D` (`mashroui-min-beiti-v5-step115d-with-plan.zip`)  
**المصدر المركزي للتوكنز والعقود:** `frontend/design-system/tokens.css` (يُحقن آلياً دون اتصال داخل `<style id="qayd-design-tokens">` عبر `node frontend/build-standalone.js`).

---

## 1. البنية المعمارية للنظام (Layers 1–4)

1. **Layer 1 — Foundations (`frontend/design-system/tokens.css`):**
   - Color Primitives + Semantic Tokens (`--ds-*`) لجميع الثيمات الثلاثة (`t-emerald`, `t-violet`, `t-cloud`) بوضعي Light وDark.
   - هوية «قيد — QAYD» المتكيّفة (`--ds-logo-sb-primary/accent`, `--ds-mob-hdr-bg`).
   - طبقة Aliases انتقالية (`TOKEN_ALIASES_LOG.md`) تُغلق المراجع القديمة وغير المعرّفة دون كسر أي شاشة.
   - سلالم Typography (`IBM Plex Sans Arabic`, `Readex Pro`, `JetBrains Mono`) وعزل الأرقام (`.num`, `td.num`, `.ds-sku`, `.ds-barcode`)، وSpacing وRadius وElevation (`--ds-elev-0..3`) وMotion (`prefers-reduced-motion`).
2. **Layer 2 — Shared Components (`COMPONENT_CONTRACTS.md`):**
   - الأزرار والشارات (`DS-11`: `:disabled`, `[aria-disabled="true"]`, `[aria-busy="true"]`, `:focus-visible`, `.ds-badge-*`).
   - عناصر النماذج (`DS-12`: `aria-invalid`, `readonly`, `16px`/`44px` على اللمس، RTL/LTR mixed inputs).
   - الجداول والفلاتر والترقيم (`DS-13`: `.ds-table-wrap`, `td.num`, `overflow-wrap: anywhere`).
   - النوافذ الحوارية والأدراج والتنبيهات والحالات الفارغة والتحميل (`DS-14`: `.ds-empty`, `.ds-skeleton`, `role="dialog"`, `Escape`).
3. **Layer 3 — Domain Patterns (محفوظة التخصص ومنطق الأعمال):**
   - المحاسبة والمالية `114A–114D` ومركز الفواتير `.pv-*` (`DS-16`).
   - نقطة البيع الاحترافية `PRO POS V12` (`DS-17`).
   - الشارتات التنفيذية لكل ثيم (`STEP 115D`)، ومركز الأطراف (`115A`)، وتعديل الجرد (`115B`)، والدليل والأكاديمية (`115C`).
4. **Layer 4 — Application Shells (`SURFACE_THEME_MATRIX.md`):**
   - التطبيق الرئيسي (`frontend/index.html` + `dist/mashroui-min-beiti-v2.html`) — `DS-15`..`DS-17`.
   - المتجر الإلكتروني العام (`frontend/storefront.html`) — Emerald Light ثابت مع تجاوب كامل (`DS-18`).
   - لوحة إدارة المنصة (`frontend/admin.html`) — طابع داكن معزول أمنياً مع تجاوب كامل (`DS-19`).
   - الصفحة التسويقية (`frontend/landing.html`) — بنفسجي مستقل Light/Dark مع تحصين الوصول (`DS-20`).

---

## 2. فهرس وثائق نظام التصميم (`docs/design-system/`)

| الوثيقة | الغرض | المرحلة |
|---|---|---|
| [`BASELINE.md`](./BASELINE.md) | تجميد خط الأساس على `STEP 115D` وبصمات SHA-256 الأولى | `DS-00` |
| [`TOKEN_INVENTORY.md`](./TOKEN_INVENTORY.md) | جرد `290` تعريف متغير و`64` لوناً مباشراً عبر الأسطح الأربع | `DS-01` |
| [`COMPONENT_INVENTORY.md`](./COMPONENT_INVENTORY.md) | جرد المكونات ومستهلكيها والمكونات المحمية من الاستخراج | `DS-02` |
| [`SURFACE_THEME_MATRIX.md`](./SURFACE_THEME_MATRIX.md) | مصفوفة الأسطح الخمسة وسلوك المتجر ورصد فروقات المواصفة | `DS-03` |
| [`DESIGN_DECISIONS.md`](./DESIGN_DECISIONS.md) | سجل قرارات التصميم المعتمدة من المالك (`D-01`–`D-09`) | `DS-04` |
| [`TOKEN_CONTRACT.md`](./TOKEN_CONTRACT.md) | قاموس التوكنز الدلالي الرسمي `--ds-*` والـ Aliases | `DS-05` |
| [`TOKEN_ALIASES_LOG.md`](./TOKEN_ALIASES_LOG.md) | سجل طبقة التوافق ومستهلكيها واستثناء `--sunset` | `DS-07` |
| [`SPACING_RADIUS_ELEVATION_REPORT.md`](./SPACING_RADIUS_ELEVATION_REPORT.md) | تقرير مواءمة الانحناءات والاستثناءات المعتمدة | `DS-09` |
| [`COMPONENT_CONTRACTS.md`](./COMPONENT_CONTRACTS.md) | عقود الحالات وARIA وRTL ولوحة المفاتيح للمكونات | `DS-10` |
| [`ACCESSIBILITY_AUDIT.md`](./ACCESSIBILITY_AUDIT.md) | تدقيق `WCAG 2.1 AA` (`43/43` زوج تباين PASS) | `DS-21` |
| [`VISUAL_REGRESSION_REPORT.md`](./VISUAL_REGRESSION_REPORT.md) | مقارنة قبل/بعد ومصفوفة اللقطات الحية | `DS-22` |
| [`IMPLEMENTATION_LOG.md`](./IMPLEMENTATION_LOG.md) | السجل الزمني الكامل للتنفيذ (`DS-00`–`DS-24`) | `DS-24` |

---

## 3. أوامر البناء والتحقق المعتمدة

```bash
# بناء النسخة المستقلة وحقن #qayd-design-tokens + Tailwind دون اتصال
npm run build:standalone

# تشغيل جميع الاختبارات المحلية (333 اختباراً تشمل عقود DS-07..DS-20)
npm test

# تشغيل بوابة الإصدار
npm run release:gate

# تشغيل المتصفح الحقيقي محلياً على جهازك (محجوب داخل الـ Sandbox)
npm start
npm run test:e2e
```
