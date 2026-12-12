# R6-0 — هيكل الواجهة الجديدة (خطة تنفيذ)

**الحالة:** جاهزة للتنفيذ (2026-12-12). المنفّذ: Claude. **تنتهي بنقطة توقف:** يرى المالك الهيكل في المتصفح ويقبله قبل R6-1.
**الأساس:** `R6-PLAN.md` (معتمدة) §2، §6 (سطر R6-0)، §9، §12 (سطر R6-0)، E1–E3، E11–E13 · `R2-06-SECURITY.md` §8 · `R2-03-OPERATIONS.md` §4، §7 · `R6-HANDOFF.md` (القواعد).

## 1. الهدف
يدخل المالك من المتصفح إلى **خادم v2 نفسه**، فيرى الواجهة الجديدة بتبويباتها حسب صلاحياته، وتعمل فيها أوامر حقيقية وقراءات حقيقية. هذا الأساس الذي تُبنى عليه كل شاشات R6.

## 2. النطاق
**داخل:**
- تقديم الواجهة من خادم v2 بأمان.
- أمر واحد يشغّل نسخة تجريبية كاملة على جهاز المالك.
- عميل API واحد.
- الهيكل والتبويبات.
- شاشات الدخول والحساب.
- المكونات المشتركة.
- أربع شاشات قراءة تثبت أن السلسلة تعمل.
- شاشة إنشاء شركة، وهي أول أمر كتابة.
- اختبارات المتصفح.

**خارج:** أي جدول أو ترحيل جديد (لا ترحيل في R6-0)، وكل شاشات الكتابة (تأتي من R6-1 فصاعداً)، والترقيم (R6-1)، ورمز QR لتفعيل MFA (يُعرض المفتاح نصاً، Q-UI2)، والخطوط المستضافة (Q-UI1).

## 3. افتراضات وأسئلة مفتوحة
| # | الأمر | ما يُفعل الآن |
|---|---|---|
| A1 | الكوكيز `__Host-` و`Secure`. Chromium يقبلها على `http://localhost` و`http://127.0.0.1` | **يُثبت في T1 أولاً.** إن فشل: التطوير على `https` بشهادة ذاتية يولّدها `node:crypto`؛ **لا** يُخفَّف الكوكي |
| A2 | روابط البريد: `/verify#t`، `/reset#t`، `/mfa-reset#t`، `/mfa-cancel#t`، `/invitation#t` (`server/v2/worker/mail.js`) | هذه المسارات تقدّم `index.html` نفسه |
| A3 | `operationId` يقبل أي UUID (`server/v2/http/fields.js`) | `crypto.randomUUID()` في المتصفح |
| A4 | رسائل الأخطاء العربية تأتي من الخادم في `message` (`server/v2/errors.js`) | الواجهة تعرضها كما هي. جدول محلي فقط لأخطاء الشبكة |
| Q-UI1 | خطوط IBM Plex Sans Arabic وReadex Pro من Google Fonts. CSP يمنعها، والطلب الخارجي مرفوض أصلاً | خطوط النظام الآن. استضافة الملفات (رخصة OFL) تحتاج إذن المالك لإضافة ملفات |
| Q-UI2 | رمز QR لتفعيل MFA يحتاج مكتبة أو مولّداً | يُعرض المفتاح ورابط `otpauth://` نصاً مع زر نسخ |

## 4. التصميم المختار
- **لا خطوة بناء ولا تبعية جديدة.** HTML وCSS ووحدات ES في `frontend/app/`، والأيقونات SVG تُنشأ بـ`createElementNS` من خريطة مسارات Lucide (رخصة ISC)، تُنسخ من `SVG_ICONS` في `frontend/index.html` إلى `frontend/app/js/icons.js` بلا تعديل الملف القديم.
- **الألوان والمسافات من `frontend/design-system/tokens.css`** (`--ds-*`، والسمات `t-emerald` و`dark`). لا Tailwind في الواجهة الجديدة، لأن مولّده يفحص `index.html` القديم وحده. CSS يدوي صغير بالرموز.
- **التوجيه بالـhash:** `#/sales/invoices`. المسارات المعروفة على الخادم تقدّم `index.html`، والباقي 404.

**البديل المرفوض:** البناء فوق `frontend/index.html`. ملف من 17,192 سطراً، بحالة متجر كاملة في المتصفح وسكربت مضمّن يمنع CSP صارماً (E2، E13 في `R6-PLAN.md`).

## 5. هيكل الملفات المتوقع
```
server/v2/http/static.js         تقديم الواجهة (جديد)
server/v2/http/router.js         تعديل صغير: GET/HEAD خارج /api ⇒ static
scripts/v2-stack.mjs             عنقود مؤقت + ترحيلات + خادم + بذور تجريبية (يشترك فيه dev والاختبار)
scripts/dev-v2.mjs               npm run dev:v2
scripts/check-ui-safety.mjs      فحص آلي يمنع innerHTML وأخواته
frontend/app/index.html          بلا سكربت أو نمط مضمّن
frontend/app/css/app.css
frontend/app/js/{main,api,router,nav,state,dom,icons,format,print}.js
frontend/app/js/components/{table,form,tree,search,dialog,toast,empty}.js
frontend/app/js/pages/{auth,account,onboarding,placeholder,branches,warehouses,products,accounts}.js
playwright.v2.config.mjs
tests/e2e-v2/{global-setup.mjs,fixtures.mjs,*.spec.mjs}
SUPERVISION/screens/R6-0/*.png    لقطات للمالك
SUPERVISION/R6-00-REPORT.md
```

## 6. المهام (بالترتيب، الأخطر أولاً، وcommit بعد كل مهمة)
### T0. الفرع
- **العمل:** `git switch -c r6-0-ui-shell` من `phase1-2-fixes`.
- **القبول:** `git status` نظيف عدا `.claude/` و`research_notes/` (غير متتبعين، لا يُضافان).

### T1. تقديم الواجهة من خادم v2 (الأخطر)
- **العمل:**
  - `static.js`: يخدم `GET`/`HEAD` فقط لمسار لا يبدأ بـ`/api/`.
  - **الجذور:** `frontend/app/`، و`/design-system/tokens.css` ← `frontend/design-system/tokens.css` (قراءة فقط).
  - **المسارات التي تقدّم `index.html`:** `/` و`/verify` و`/reset` و`/mfa-reset` و`/mfa-cancel` و`/invitation`.
  - **الامتدادات المسموحة فقط:** html، js (`text/javascript`)، css، svg، png، json، woff2.
  - **يرفض بـ404:**
    - `..` أو `%2e` أو `%2f` أو `\` أو بايت صفري؛
    - الملفات المخفية (اسم يبدأ بنقطة)؛
    - ما يقع خارج الجذر بعد `realpath`؛
    - الامتداد غير المسموح.
  - **الرؤوس:**
    - `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; manifest-src 'self'`
    - `X-Content-Type-Options: nosniff` و`Referrer-Policy: no-referrer` و`Permissions-Policy: camera=(), microphone=(), geolocation=()`
    - `Cross-Origin-Opener-Policy: same-origin`، و`ETag` مع `Cache-Control: no-cache`.
  - **`router.js`:** قبل البحث في `ROUTES`، طلب `GET`/`HEAD` خارج `/api/` يذهب إلى static. رؤوس `/api` ومساراته لا تتغير بايتاً.
- **الاختبار:** `tests/pg-v2/ui-static.test.mjs` (عبر `startApp`): يقدّم `/` و`/verify` و`/design-system/tokens.css`؛ وكل الصور التالية تعطي 404:
  - `/..%2f..%2fpackage.json` و`/%2e%2e/server/v2/config.js` و`/.env` و`/js/../../../package.json` و`/app.exe`؛
  - مسار رمزي يخرج من الجذر.

  ويتحقق أيضاً من:
  - CSP موجود على HTML؛
  - `/api/v2/auth/me` بلا كوكي يعطي 401 برؤوسه القديمة نفسها؛
  - `HEAD` بلا جسم؛
  - `POST /` يعطي 404.
- **إثبات A1:** في Playwright (T9 مبكراً كاختبار واحد): `POST /api/v2/auth/login` من الصفحة على `http://localhost:<port>` يضع الكوكي، و`/auth/me` يعيد 200.
- **القبول:** `npm run test:pg2 -- ui-static` ناجح، و`npm run test:pg2 -- http` ناجح بلا تعديل اختبار.
- **طفرات (4):** حذف فحص `..`، حذف فحص `realpath`، حذف CSP، قبول امتداد غير مسموح. كل طفرة يجب أن تُسقط اختباراً.

### T2. نسخة تجريبية بأمر واحد
- **العمل:** `scripts/v2-stack.mjs` يصدّر `startStack({ port })`:
  1. `createTempPgCluster` من `tests/pg/lib.mjs`.
  2. `bootstrap/01_roles.sql` و`02_database.sql`.
  3. `migrate` من `database/v2/migrate.mjs`.
  4. أسرار عشوائية في الذاكرة، و`QAYD_ORIGIN=http://localhost:<port>`.
  5. `createHandler`، و`Worker` ببريد تطويري يحفظ الرسائل في الذاكرة ويطبع الروابط على الطرفية (dev فقط، لا يلمس `main.js`).
  6. البذور **عبر API نفسه**، لا SQL مباشر:
     - مالك `owner@demo.qayd.test` بكلمة مرور معروفة تُطبع في الطرفية؛
     - شركة «محل تجريبي» عبر `org.create_company`، بفرع طرابلس ومخزن رئيسي. **لا فرع ثانٍ:** لا يوجد اليوم أمر لإنشاء فرع أو مخزن أو نقطة بيع بعد إنشاء الشركة (E19 في `R6-PLAN.md`)، ويأتي في R6-1؛
     - كاشير `cashier@demo.qayd.test` بدعوة ودور `cashier` على فرع طرابلس؛
     - محاسب `accountant@demo.qayd.test` بدور `accountant`.
  - `scripts/dev-v2.mjs` يشغّله على المنفذ 8090، ويطبع الرابط والحسابات، وCtrl+C يوقف كل شيء ويحذف العنقود.
  - `package.json`: `"dev:v2": "node scripts/dev-v2.mjs"`.
- **القبول:** `npm run dev:v2` (مع `TEMP=D:\qayd-pgtmp`) يطبع الرابط خلال دقيقتين؛ وفتح `http://localhost:8090` يعرض شاشة الدخول؛ وبعد Ctrl+C لا يبقى مجلد `qayd-pg-*` في TEMP ولا عملية `postgres`.

### T3. عميل API (`frontend/app/js/api.js`)
- **العمل:**
  - **الطلبات:** `get(path)` و`post(path, body)` بـ`credentials: 'same-origin'` و`X-Qayd-Request: 1` و`Content-Type: application/json`.
  - **`command(type, payload, { expectedVersion, intent })`:**
    - `operationId` واحد **لكل نية** (`intent`)، لا لكل ضغطة: يُنشأ عند أول إرسال ويُعاد في كل إعادة وفي «تحقق».
    - يُنسى عند النجاح، أو عند تغيير الحمولة (فلا يقع `OPERATION_ID_REUSED`).
  - **الإعادة:**
    - آلياً فقط حين يكون الرمز `BUSY` أو `LOCK_TIMEOUT` أو `TOO_MANY`، باحترام `Retry-After`، بحد 3 محاولات.
    - انقطاع الشبكة أو `OUTCOME_UNKNOWN` ⇒ حالة **«نتيجة غير معروفة»** وزر «تحقق» يعيد بالمعرّف نفسه، فيعيد الخادم `replayed: true` إن كان قد نفّذ.
  - **الأخطاء:**
    - `SIGN_IN_REQUIRED` ⇒ شاشة الدخول، ثم العودة إلى المسار نفسه.
    - غيره ⇒ `message` من الخادم و`field` لإبراز الحقل.
  - **القراءات المرقّمة:** `list(path, { after })` يعيد `{ items, next }`، ويحترم `ETag` و304.
- **القبول:** اختبارات T9 (عدم اليقين، والإعادة، والحقل الخاطئ).

### T4. الهيكل والتبويبات
- **العمل:**
  - **`index.html`:** `lang="ar" dir="rtl" class="t-emerald"`، و`<link>` إلى tokens وapp.css، و`<script type="module" src="/js/main.js">`. لا شيء مضمّن.
  - **`nav.js`:** جدول واحد للتبويبات والأقسام كما في `R6-PLAN.md` §2:
    - التبويبات: الرئيسية، نقطة البيع، المبيعات، المشتريات، المخزون، المحاسبة، الإدارة.
    - لكل قسم صلاحيات (أي واحدة تكفي) من مفاتيح `app.permission_keys()` الحقيقية، وإن لم يوجد مفتاح مناسب فالقسم للمالك.
  - **الظهور:** من `GET /companies/{id}/my-permissions`. ما لا يملكه المستخدم لا يُرسم. المسار المباشر لقسم ممنوع ⇒ صفحة «ليست لديك صلاحية».
  - **الشريط العلوي:** مبدّل الشركة (من `/auth/me`)، واختيار الفرع (من `/branches`، يُحفظ لكل شركة في `localStorage`)، وقائمة المستخدم.
  - **التخطيط:** شريط جانبي على الحاسوب، وشريط سفلي على الجوال (أقل من 768px)، ونمط داكن (`html.dark`) يُحفظ.
  - **الأقسام غير المبنية:** صفحة «يُبنى في R6-x» تذكر الدفعة، فيرى المالك التنظيم كاملاً من الآن.
- **القبول:** المالك يرى التبويبات السبعة؛ والكاشير لا يرى المحاسبة ولا المشتريات ولا الإدارة؛ و`#/accounting/journal` للكاشير ⇒ «ليست لديك صلاحية»؛ والاتجاه RTL صحيح على 1280px و375px.

### T5. شاشات الدخول والحساب
- **العمل:**
  - **الدخول وما حوله:** الدخول؛ رمز MFA (6 أرقام أو رمز احتياطي)؛ التسجيل؛ التأكيد من رابط البريد (`/verify#t`، والرمز يُقرأ من hash ثم يُمسح من العنوان بـ`history.replaceState`)؛ نسيت كلمة المرور؛ الاستعادة؛ الدعوة (قبولها، أو تسجيل مدعو)؛ إزالة MFA وإلغاؤها.
  - **صفحة «حسابي»:**
    - تفعيل MFA بعرض المفتاح ورابط `otpauth://` نصاً مع زر نسخ (Q-UI2)، ثم التأكيد، ثم عرض الرموز الاحتياطية **مرة واحدة**.
    - الجلسات وإنهاء جلسة، والخروج من كل الأجهزة، وتغيير كلمة المرور (مع `REAUTH_REQUIRED`).
  - **كل الحقول:** `autocomplete` صحيح (`username` و`current-password` و`new-password` و`one-time-code`).
- **القبول:** E2E الدخول بلا MFA ومعه؛ كلمة خاطئة ⇒ «البيانات غير صحيحة.»؛ رابط تأكيد من البريد التطويري يكمل التسجيل؛ الرموز الاحتياطية لا تظهر مرة ثانية.

### T6. المكونات المشتركة
- **العمل:**
  - **`dom.js`:** `h(tag, attrs, ...children)` تبني بالـDOM فقط. النص دائماً `textContent`، والسمات من قائمة مسموحة، ولا `on*` نصية.
  - **المكونات:**
    - `table`: أعمدة، و«تحميل المزيد» بـ`next`، وحالة فارغة، وهيكل تحميل؛
    - `form`: تحقق محلي، وخطأ الحقل من الخادم، وزر إرسال يمنع الضغط المزدوج مع إبقاء `operationId` نفسه؛
    - `tree`: للدليل والفئات، يدعم لوحة المفاتيح؛
    - `search`: تأخير 250ms، و`AbortController`؛
    - `dialog`: `<dialog>` أصلي للتأكيد؛
    - `toast`: `role="status"`، و`role="alert"` للأخطاء؛
    - `empty`.
  - **`format.js`:** مبالغ بثلاث منازل بأرقام لاتينية (`ar-LY-u-nu-latn`) والعملة من الشركة، وتاريخ `YYYY-MM-DD`.
  - **`print.js`:** ورقة طباعة A4 وإيصال 80mm بـ`@media print` و`@page`. صفحة تجربة طباعة واحدة في الإدارة.
- **القبول:** الجدول يحمّل صفحتين من قراءة حقيقية (100 + الباقي) في E2E؛ والشجرة تُفتح وتُغلق بالأسهم وEnter؛ ومعاينة الطباعة (`page.emulateMedia({ media: 'print' })`) تُخفي الشريط والقوائم.

### T7. شاشات قراءة حقيقية وأول أمر كتابة
- **العمل:**
  - **قراءة:** الإدارة ← الفروع (`/branches`)؛ الإدارة ← المخازن (`/warehouses`)؛ المخزون ← الأصناف (`/products` مع البحث)؛ المحاسبة ← دليل الحسابات شجرة (`/accounts`، قراءة فقط، والإضافة في R6-1).
  - **كتابة:** مستخدم بلا شركة ⇒ شاشة «أنشئ شركتك» بالاسم والعملة (LYD افتراضياً) والمنطقة الزمنية (`Africa/Tripoli`) واسم الفرع والمخزن والنشاط ⇒ `POST /api/v2/account/commands/org.create_company` عبر `command()`، ثم الانتقال إليها.
- **القبول:**
  - E2E: إنشاء شركة جديدة ثم ظهورها في المبدّل.
  - **انقطاع بعد الإرسال** (`page.route` يجهض الرد بعد وصول الطلب): تظهر «نتيجة غير معروفة»، ثم «تحقق» يكمل بشركة واحدة لا اثنتين (يُفحص بالعدد في القاعدة).

### T8. فحص أمان الواجهة
- **العمل:** `scripts/check-ui-safety.mjs` يفشل إن وجد في `frontend/app/**` أياً من:
  - `innerHTML` أو `outerHTML` أو `insertAdjacentHTML` أو `document.write`؛
  - `eval(` أو `new Function` أو `setTimeout('` بنص؛
  - سمة `on…=` في HTML؛
  - `<script>` أو `<style>` مضمّناً؛
  - رابطاً خارجياً `http(s)://` في HTML أو CSS أو JS (عدا `otpauth://` المولّد).
- **القبول:** الأمر ينجح على الكود. وطفرة (إضافة `el.innerHTML = x`) تُفشله.

### T9. اختبارات المتصفح وصور المالك
- **العمل:**
  - **الإعداد:** `playwright.v2.config.mjs`، و`testDir: tests/e2e-v2`، والمشروعان desktop وmobile كما في الإعداد القديم، و`locale: ar-LY` و`timezoneId: Africa/Tripoli`، و`globalSetup` يشغّل `startStack`.
  - **`fixtures.mjs`:** يجمع `pageerror`، ويمنع ويسجّل أي طلب لأصل غير أصل الخادم، ويفشل الاختبار إن وُجد أي منهما.
  - **السكربت:** `package.json`: `"test:ui2": "node scripts/check-ui-safety.mjs && playwright test -c playwright.v2.config.mjs"`.
  - **المواصفات:**
    1. **auth:** دخول وخروج، وMFA، وكلمة خاطئة، وتأكيد بريد.
    2. **nav:** ظهور التبويبات للمالك والكاشير والمحاسب، والمسار المباشر الممنوع، و403 من API للكاشير على `/accounts`.
    3. **onboarding:** إنشاء شركة، وعدم اليقين ثم «تحقق».
    4. **reads:** الفروع والمخازن والأصناف (بحث) والدليل (شجرة بلوحة المفاتيح).
    5. **security:**
       - CSP يمنع سكربتاً مضمّناً: `page.evaluate` يضيف `<script>` نصياً، فيقع حدث `securitypolicyviolation` ولا ينفذ؛
       - اسم صنف أو فرع فيه `<img src=x onerror=alert(1)>` يظهر نصاً ولا ينفذ.
    6. **layout:** لقطات للرئيسية وكل تبويب، والدخول، والجوال، والنمط الداكن، تُحفظ في `SUPERVISION/screens/R6-0/` (`deviceScaleFactor: 2`).
- **القبول:** `npm run test:ui2` ناجح على desktop وmobile، بلا خطأ JavaScript ولا طلب خارجي.

### T10. التحقق النهائي والتقرير ونقطة التوقف
- **العمل:**
  - `npm run test:pg2` كاملاً بالخلفية (نحو 45 دقيقة، `TEMP='D:\qayd-pgtmp' TMP='D:\qayd-pgtmp'`): العدد السابق 359 + اختبارات T1، كلها ناجحة.
  - تشغيل `npm run dev:v2` وفتحه بمتصفح Claude المدمج، والتجول في كل تبويب كمالك ثم ككاشير.
  - كتابة `SUPERVISION/R6-00-REPORT.md`: ما بُني، والملفات، والأعداد، والطفرات، والانحرافات، وما لم يُثبت.
  - إرسال اللقطات للمالك (`SendUserFile`).
  - **التوقف وانتظار قبول المالك.**
- **القبول:** المالك يكتب قبوله للهيكل والتنظيم، أو ملاحظاته تُنفَّذ أولاً.

## 7. المخاطر
| الخطر | الكشف المبكر | العلاج |
|---|---|---|
| الكوكي `Secure` لا يُقبل على http محلياً (A1) | اختبار T1 الأول | https تطويري بشهادة ذاتية؛ لا تخفيف للكوكي |
| تعديل `router.js` يكسر مساراً قائماً | `npm run test:pg2 -- http` بعد T1 مباشرة | الفرع قبل أي بحث في `ROUTES`، ولـ`GET` خارج `/api/` فقط |
| مسار عربي في Windows يكسر `realpath` أو المقارنة | اختبار T1 يعمل من مجلد المشروع الحقيقي | مقارنة `path.relative` بعد `fs.realpathSync.native` |
| تسرب عملية postgres بعد Ctrl+C | قبول T2 | `SIGINT` و`exit` يوقفان العنقود في `finally` |
| بطء تشغيل الترحيلات في كل تشغيل E2E | قياس T2 | عنقود واحد لـ`globalSetup` كله، وقاعدة واحدة |
| حجم R6-0 | — | يُقسم عند الحاجة إلى R6-0a (T1–T4) وR6-0b (T5–T10)، ويُسجَّل في سجل القرارات |

## 8. التحقق النهائي
1. `npm run test:pg2` كله ناجح، وعدد الاختبارات لم ينقص.
2. `npm run test:ui2` ناجح على المشروعين.
3. `node scripts/check-ui-safety.mjs` ناجح.
4. `git diff --stat phase1-2-fixes -- supabase/migrations server/index.js src dist database/v2/migrations frontend/index.html frontend/admin.html frontend/landing.html frontend/storefront.html frontend/design-system frontend/build-standalone.js frontend/tailwind-offline-compiler.js` فارغ.
5. لا تبعية جديدة في `package.json` (عدا سطري `dev:v2` و`test:ui2`).
6. لقطات R6-0 عند المالك، وقبوله مكتوب.

## 9. سجل القرارات
| التاريخ | القرار |
|---|---|
| 2026-12-12 | CSS يدوي بالرموز بدل Tailwind، لأن المولّد الحالي يفحص `index.html` القديم وحده |
| 2026-12-12 | توجيه بالـhash، والمسارات الخادمة قائمة مغلقة (روابط البريد فقط) |
| 2026-12-12 | **قرار المالك:** التصميم **نفسه القديم** (ألوان وتخطيط وخطوط وأيقونات `frontend/index.html` و`tokens.css`)، مع **حركة (motion) راقية** بالمكتبات: **GSAP** (`gsap`) و**Lenis** (`lenis`)، و**React Bits** مرجعاً للتأثيرات. هذا **إذن صريح بإضافة `gsap` و`lenis`** إلى `package.json`. الشروط: (1) نسخة مثبتة، تُنسخ ملفات ES منها إلى `frontend/app/vendor/` وتُقدَّم من الخادم نفسه، فلا CDN ويبقى CSP كما هو؛ (2) React Bits مكتوبة لـReact والواجهة بلا React، فتُعاد كتابة التأثيرات المختارة بـGSAP بلا نسخ كودها، وتُفحص رخصتها قبل أي اقتباس؛ (3) Lenis على الصفحات الطويلة فقط، لا داخل الجداول والقوائم ذات التمرير الخاص ولا في شاشة الكاشير؛ (4) كل حركة تُطفأ مع `prefers-reduced-motion`، ولا تؤخر إدخالاً (زر، مسح باركود)، ومدتها 140–320ms من رموز `--ds-duration-*`؛ (5) مهمة جديدة **T4b**: حركات الدخول، والانتقال بين التبويبات، وفتح وإغلاق الحوارات والقوائم، وظهور الجداول تدريجياً، وعدّادات أرقام لوحة الرئيسية، مع لقطة فيديو قصيرة للمالك |
| 2026-12-12 | **T9 (وُجد بالاختبار):** (1) الشريط السفلي على الجوال كان يقصّ بعد 5 تبويبات فلا يصل المالك إلى المحاسبة ولا الإدارة ⇒ أول 4 تبويبات + «المزيد» يفتح الباقي في نافذة. (2) لم يكن في الهيكل طريق لغير القسم الأول من كل تبويب ⇒ شريط «الأقسام» فوق الصفحة (يظهر حين يكون للتبويب قسمان مرئيان فأكثر، ومفلتر بالصلاحية بنفس قاعدة الموجّه)، والتبويب يفتح أول قسم **مسموح** لا أول قسم مطلقاً. (3) البحث بالاسم في الأصناف يصفّي الصفوف المحمّلة فقط لأن `/products` بلا بحث نصي في الخادم؛ يبقى كذلك في R6-0 ويُذكر في التقرير، والبحث في الخادم يُضاف مع شاشة الأصناف الكاملة (R6-2) |
| 2026-12-12 | **T9:** اختبارات المتصفح بعامل واحد (حالة مشتركة)، وجلسات الأدوار تُحفظ مرة في globalSetup لأن حد الدخول 100 محاولة/10 دقائق لكل IP؛ ورمز TOTP يُحسب في الاختبار وينتظر خطوة لم تُستعمل |
