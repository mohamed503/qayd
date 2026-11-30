# FINANCIAL_REGRESSION_REPORT.md — مراجعة اتساق المالية بعد الإصلاحين (STEP 12 & STEP 12B / MBV5-P1-02 & MBV5-P1-03)

- **تاريخ المراجعة والتحديث:** 2026-11-26
- **الإصدار:** Mashroui Min Beiti — v5 Platform (`5.0.0`)
- **نطاق المراجعة:** التحقق من اتساق النظام المالي والمحاسبي بعد تنفيذ إصلاح التحصيل الزائد (`STEP 08`) وإصلاح نموذج حالات المرتجعات (`STEP 11`)، ثم معالجة التفاعل الحدّي المكتشف في الخطوة التكميلية (`STEP 12B`)، مع الالتزام بمعايير `speed-engineer` (**Tier S**: أقل من 1,000 مستخدم، خطة مجانية).

---

## 1. ملخص التحقق من الإصلاحين (STEP 08 & STEP 11 & STEP 12B)

| المسار المالي | الملف والأسطر | السلوك المُتحقَّق منه | الحالة |
|---|---|---|---|
| **منع التحصيل الزائد (`recordPayment`)** | `src/core/finance.js:169-299` | يرفض المبالغ `<= 0`، ويتحقق من وجود الفاتورة/الطلبية، ويرفض الدفع على `void`/`refunded`/`paid` و`cancelled`/`returned`، ويحسب سقف المتبقي على الصافي بعد طرح `returnedAmount` (`STEP 12B`)، ويقيّد `refund` بسقف `paid`. | ✅ متسق بالكامل |
| **معالجا الدفع والمرتجع المحليان في الواجهة** | `frontend/index.html:2698-2735, 2765-2795` | يطابقان منطق الخادم في التحقق من الحالة ومنع التحصيل الزائد وتحديث `returnedAmount`/`remaining`/`paid` في الوضع المحلي (`!isServerSession()`). | ✅ متسق بالكامل |
| **مسار الخادم للمدفوعات** | `server/index.js:640-645` | يستدعي `recordPayment(state, body)` ثم `saveTenant(...)` ويعيد `HTTP 400` عند الرفض. | ✅ متسق |
| **نموذج المرتجعات (`recordReturn`)** | `src/core/finance.js:358-468` | يفرض سقف المرتجعات التراكمية (`returnableCap`)، يمنع المرتجع على `void`/`refunded`/`cancelled`، يحسب `netBillable` والرد النقدي الفعلي `cashToRefund`، ويضبط `status` إلى `refunded` فقط عند `netBillable <= 0`. | ✅ متسق |
| **إرجاع الطلبية (`returnOrder`)** | `src/core/orders.js:233-252` | يمنع إرجاع طلبية `cancelled`، يستعيد المخزون عبر `restoreInventoryForOrder`، ويمرر المرتجع إلى `recordReturn`. | ✅ متسق (مع ملاحظة `deliveryFee` أدناه) |
| **ملخص التقارير المالية (`computeFinancialSummary`)** | `src/core/finance.js:501-593` | يحسب `netRevenue` و`cogs` و`grossProfit` و`netProfit` و`availableCash` و`unpaidInvoices` و`receivables` و`equity` بدقة المليم (3 خانات عشرية). | ✅ متسق |

---

## 2. تتبع الأثر والسبب الجذري للمشكلة المكتشفة في `STEP 12` وحلّها في `STEP 12B`

### أ) كيف اكتُشفت المشكلة؟
أثناء الفحص السلوكي في `STEP 12` على سيناريو مركّب:
- فاتورة غير مدفوعة بقيمة `100` ← مرتجع جزئي بقيمة `20` ← تحصيل المتبقي الصافي `80`.
- **النتيجة قبل الإصلاح:** بعد `recordReturn(20)` كانت الفاتورة سليمة (`returnedAmount: 20`, `remaining: 80`, `status: 'unpaid'`)، لكن عند استدعاء `recordPayment(80)` أرجعت الدالة `inv.remaining = 20` و`inv.status = 'partial'` وأظهر `computeFinancialSummary()` قيمة `unpaidInvoices: 20` رغم سداد كامل الصافي المستحق (`80`).

### ب) التتبع الجذري عبر سجل الإصلاحات السابقة (`STEP 08` و`STEP 11`)
1. **مقارنة `.remediation_backups/step08/finance.js.bak` ← `.remediation_backups/step11/finance.js.bak` (`STEP 08`):**
   - في `STEP 08`، أُضيفت حماية منع التحصيل الزائد في `recordPayment()` (`src/core/finance.js:189, 199, 268-270`) باستخدام `invTotal = matchedInv.total ?? matchedInv.amount ?? 0`.
   - كان هذا الحساب صحيحاً في وقت `STEP 08` لأن حقل `returnedAmount` لم يكن قد أُنشئ بعد، وكانت أي عملية مرتجع تغلق الفاتورة فوراً كـ `refunded`.
2. **مقارنة `.remediation_backups/step11/finance.js.bak` ← `src/core/finance.js` (`STEP 11`):**
   - في `STEP 11`، استُحدث نموذج المرتجع الجزئي وحقل `inv.returnedAmount`، فأصبحت الفاتورة تبقى مفتوحة بالرصيد الصافي `netBillable = invTotal - returnedAmount`.
   - لكن `STEP 11` ركّز على `recordReturn()` و`computeFinancialSummary()` ولم يحدّث معادلة `recordPayment()` (`src/core/finance.js:189, 268-270`) لتطرح `matchedInv.returnedAmount` عند التحصيل اللاحق.
3. **مراجعة `frontend/index.html:2705-2713` (`STEP 11`):**
   - في `STEP 11`، عُدّل منطق المرتجعات في الخادم (`src/core/finance.js` و`src/core/orders.js`) فقط، وبقي المعالج المحلي في الواجهة (`!isServerSession()`) يضبط `inv.status = 'refunded'` مباشرة دون تحديث `returnedAmount` أو `remaining` أو `paid` أو تسجيل قيد `refund`.

### ج) ما تم تغييره في `STEP 12B`
- **`src/core/finance.js:188-209, 263-279`:** طرح `matchedInv.returnedAmount ?? 0` من `matchedInv.total ?? matchedInv.amount ?? 0` في `recordPayment()` سواء عند التحقق من سقف المتبقي (`invRemaining`) أو عند تحديث `paid` و`remaining` و`status`.
- **`frontend/index.html:2705-2735, 2780-2795`:** مواءمة معالج المرتجع المحلي (`!isServerSession()`) مع نموذج `recordReturn()` (منع إرجاع الملغاة/المرتجعة، حساب `netBillable` و`cashRefund`، وتحديث `inv.paid`/`inv.returnedAmount`/`inv.remaining`/`inv.status`)، وطرح `inv.returnedAmount` في معالج الدفع المحلي.
- **`dist/mashroui-min-beiti-v2.html`:** إعادة بناء النسخة المستقلة (`230,645 bytes`).
- **`tests/platform.test.js:544-586`:** إضافة الاختبار `24. [STEP 12B]` للتحقق من التحصيل بعد المرتجع الجزئي وإغلاق الذمم عند الصفر.

---

## 3. نتائج الاختبارات الفعلية بعد `STEP 12B`

### أ) حزمة الاختبارات والبناء
- **`npm run build:standalone`:** **ناجح** (`230,645 bytes`).
- **`npm test`:** **18 / 18 ناجح (0 فشل)** خلال `22885.27 ms` (تشمل جميع الاختبارات الـ 17 السابقة + الاختبار الجديد `24. [STEP 12B]`).

### ب) ما لم يُختبر والسبب
- **التنفيذ الحي على PostgreSQL/Supabase (`tests/live_supabase_integration.test.js`):** `NOT TESTED — REASON: أدوات psql/postgres غير مثبتة ولا يوجد اتصال إنترنت/Supabase في بيئة العزل.`
- **اختبار المتصفح (`tests/browser_e2e.py`):** `NOT TESTED — REASON: Chromium يحجب http://127.0.0.1 بسياسة تنظيمية في بيئة العزل.`

---

## 4. ملاحظة متبقية خارج النطاق (مؤجلة للمراجعة لاحقاً)
- **معاملة رسوم التوصيل عند إرجاع الطلبية (`src/core/orders.js:243`):** `returnOrder()` ما زالت تمرر `amount: order.total` دون `order.deliveryFee` (سلوك قديم من قبل `STEP 11` يُترك كما هو حتى تقرر سياسة استرداد رسوم التوصيل).

## 5. التحقق من معايير `speed-engineer` (Tier S)
- قوائم الفواتير والمصاريف وسجل التدقيق في `server/index.js:631-670` تستخدم `paginate(...)` بحد أقصى محكوم من الخادم.
- ملخص المالية (`GET /api/finance/summary`) لا يُخزّن في ذاكرة مؤقتة مشتركة (بيانات مالية حية وخاصة بالمستأجر)، وهو متوافق مع Tier S بدون Redis.
