# تقرير التراجع البصري والتجاوب (`Responsive & Visual Regression Report`) — DS-22

**المرحلة:** DS-22 (المرحلة 6 — توثيق المقارنة قبل/بعد، والتعديلات المقصودة المعتمدة، ومصفوفة التجاوب واللقطات المرجعية)  
**المقارنة:** خط الأساس `DS-00` (`STEP 115D`) ⟶ الحالة الحالية بعد `DS-20` (`333/333 PASS` محلياً).  
**الشفافية المنهجية:** نظراً لحظر وصول Headless Chromium إلى `127.0.0.1` داخل بيئة الـ sandbox (`E2E_BROWSER_ENV_BLOCKED`)، فإن **لقطات الشاشة الحية (Pixel-by-Pixel Browser Screenshots)** مصنّفة بصدق كـ **`BLOCKED` في البيئة المعزولة** ومجدولة للتشغيل المحلي من جهاز المالك، بينما المقارنة الهيكلية والكمية والبصمات موثّقة بالكامل أدناه.

---

## 1. مقارنة قبل/بعد (خط الأساس `DS-00` مقابل ما بعد `DS-20`)

| المؤشر / السطح | قبل (`DS-00` — `STEP 115D`) | بعد (`DS-20`) | الأثر البصري المقصود |
|---|---|---|---|
| **`frontend/index.html` + `dist/mashroui-min-beiti-v2.html`** | `1,229,898` بايت (`0a98f1b1...`) · `6` مراجع `var()` غير معرّفة (`52` موضعاً) · `:disabled = 0` | `1,246,679` بايت (`a1d766c7...`) · `#qayd-design-tokens` (`16,675` بايت) · **`0` مراجع `var()` غير معرّفة** · تطابق بايت-ببايت `PASS` | **صفر إعادة تصميم صامت:** الثيمات الثلاثة (`t-emerald`, `t-violet`, `t-cloud`) Light/Dark و`POS V12` و`STEP 24/115D` محفوظة تماماً؛ إصلاح `52` مرجع لون/سطح غير معرّف + مواءمة `+1px` فقط على `9px→10px` و`13px→14px` + حالات `:disabled`/`:focus-visible`/`reduced-motion`. |
| **`frontend/storefront.html`** | `26,112` بايت (`e01c5be9...`) · خط نظام افتراضي · **`0` استعلامات `@media`** | `30,450` بايت (`0f8720b7...`) · الخطوط الثلاثة المعتمدة · **`3` نقاط `@media`** (`<=640`, `641–1023`, `>=1024`) · عنوان «قيد QAYD» | **تجاوب حقيقي على الهاتف والتابلت:** شبكة عمود واحد للهاتف وعمودان للتابلت، شريط سلة يحترم `safe-area`، أزرار كمية `40px`، مع ثبات ثيم Emerald الفاتح (`D-09`). |
| **`frontend/admin.html`** | `36,459` بايت (`f99af092...`) · خط نظام افتراضي · نقطة `@media` واحدة (`<=900px`) · `:hover/:focus-visible/:disabled = 0` | `41,372` بايت (`63be21d2...`) · الخطوط الثلاثة + `td.num` · **`3` نقاط `@media`** (`<=1024`, `<=900`, `<=600`) · عنوان «قيد QAYD» | **تحسين قابلية الاستخدام دون المساس بالعزل:** بقاء الطابع الداكن المعزول (`#0B0F17`), توسيع التجاوب للهاتف (`<=600px`) والتابلت (`901–1024px`)، وتحصين الجداول وحالات الأزرار والنماذج. |
| **`frontend/landing.html`** | `62,404` بايت (`3d731109...`) · `.num` بدون `unicode-bidi: isolate` · `:focus-visible/:disabled/reduced-motion = 0` | `64,897` بايت (`ba115a95...`) · `viewport-fit=cover` · `.num` مع `unicode-bidi: isolate` · `:focus-visible` و`reduced-motion` | **صفر تغيير في النصوص أو الهوية التسويقية:** الحفاظ التام على البنفسجي المستقل Light/Dark وروابط التسجيل مع تحصين الأرقام واللمس وإتاحة الوصول. |

---

## 2. سجل الاختلافات البصرية المقصودة والمعتمدة من المالك

1. **إغلاق المراجع الستة غير المعرّفة (`DS-07` / `D-01`):** تفعيل `--surface-2` (`21x`)، `--bad` (`20x`)، `--accent-soft` (`5x`)، `--text` (`3x`)، `--soft` (`2x`)، `--shadow` (`1x`) أصلح عناصر كانت تسقط لقيم افتراضية غير منضبطة.
2. **توحيد الخطوط الثلاثة (`DS-08`):** تحميل `IBM Plex Sans Arabic`, `Readex Pro`, `JetBrains Mono` في `admin.html` و`storefront.html` (غير معطّل للعمل دون اتصال).
3. **مواءمة الانحناء الشاذ (`DS-09`):** `9px → 10px` (`1x` في `.pv-type-btn`) و`13px → 14px` (`2x` منها `.qayd-sb-grp-btn`) مع حماية كل الكبسولات والدوائر وPOS والثيمات.
4. **إدراج هوية «قيد QAYD» في عناوين `storefront.html` و`admin.html` (`D-08`)** مع الإبقاء على `storefront.html` بزمردي فاتح ثابت (`D-09`).
5. **إضافة نقاط التجاوب للهاتف والتابلت في `storefront.html` (`DS-18`) و`admin.html` (`DS-19`).**

---

## 3. مصفوفة التحقق البصري الحية (للجهاز المحلي — `BLOCKED` في بيئة الـ Sandbox)

| السطح | الثيمات والأوضاع المطلوب تصويرها | مقاسات العرض (`Viewports`) | الحالة في الـ Sandbox |
|---|---|---|---|
| **Main App (`frontend/index.html`)** | `t-emerald` (Light/Dark) · `t-violet` (Light/Dark) · `t-cloud` (Light/Dark) | `390×844` (Mobile) · `820×1180` (Tablet) · `1280×800` (Desktop) | `BLOCKED (E2E_BROWSER_ENV_BLOCKED)` |
| **POS Workspace (`PRO POS V12`)** | الثيمات الثلاثة مع `#posCheckoutBtn` ولوحة الإجماليات | `1366×768` · `1280×800` · `1024×768` · Tablet Portrait · Mobile | `BLOCKED (E2E_BROWSER_ENV_BLOCKED)` |
| **Accounting & Finance (`114A–114D`)** | شجرة الحسابات، FIFO، القيود، دفتر اليومية، الأرصدة | `390×844` · `1280×800` | `BLOCKED (E2E_BROWSER_ENV_BLOCKED)` |
| **Storefront (`frontend/storefront.html`)** | Emerald Light (منتج بلا متغيرات + منتج بمتغيرات + السلة) | `390×844` · `820×1180` · `1280×800` | `BLOCKED (E2E_BROWSER_ENV_BLOCKED)` |
| **Platform Admin (`frontend/admin.html`)** | Dark Isolated | `390×844` · `900×768` · `1024×768` · `1280×800` | `BLOCKED (E2E_BROWSER_ENV_BLOCKED)` |
| **Landing Page (`frontend/landing.html`)** | Violet Light + Violet Dark | `390×844` · `820×1180` · `1280×800` | `BLOCKED (E2E_BROWSER_ENV_BLOCKED)` |

**أمر التشغيل المحلي على جهاز المالك لحفظ اللقطات في `docs/design-system/baseline/` والتحقق الحي:**
```bash
npm start
# في نافذة طرفية ثانية:
npm run test:e2e
```
