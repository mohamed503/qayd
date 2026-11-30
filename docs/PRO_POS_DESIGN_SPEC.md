# وثيقة التصميم المعماري لنظام نقاط البيع الاحترافي (`PRO POS`) ومخطط `Migration 023`

- **المشروع:** مشروعي من بيتي (`Mashroui Min Beiti V5`)
- **المرحلة:** `STEP 101` (تصميم فقط — **صفر كود برمجي وصفر ملفات SQL منفّذة**)
- **المرجع الحاكم:** `docs/mashroui_v5_ux_gap_analysis_and_atomic_plan_ar_v2_9_1_1_final.md` (`v2.9.1.1`) — الأقسام `5`، `6.5`، `7`، `14.5`، `15`
- **الاعتماديات المسبقة المُنجَزة:** `STEP 84B` (المخازن والفروع و`WAC`)، `STEP 98–100` (الباركود و`QR` ومركز معاينة وطباعة المستندات الموحّد `#docPreviewModal`)
- **القرارات المعتمدة الحاكمة:**
  - **`DEC-06` (معتمد):** **منع `Offline POS` الكامل حالياً** والاكتفاء بآلية **`Idempotency-Key`** مع حفظ المفتاح في `sessionStorage` أثناء محاولة البيع/الدفع لضمان إعادة المحاولة الآمنة عند انقطاع الشبكة دون تكرار الفواتير أو الحركات النقدية أو المخزنية.
  - **`DEC-04` (معتمد):** احتساب تكلفة البضاعة المباعة (`COGS`) بالمتوسط المرجّح (`WAC`).
  - **`DEC-09` (معتمد):** شمول مخزون المتغيرات (`product_variants`) في تقييم الأصول المخزنية (`1200`) عبر `WAC` دون ازدواجية.

---

## 1. نطاق المرحلة الثامنة وخارطة التنفيذ اللاحقة

تؤسّس هذه الوثيقة العقد المعماري والأمني والمحاسبي الكامل لأربع خطوات تنفيذية لاحقة:

| الخطوة | النطاق | المخرجات المستهدفة |
|---|---|---|
| **`STEP 102`** | `Migration 023` + طبقة التخزين | إنشاء `supabase/migrations/023_pos_shifts_and_held_carts.sql` (3 جداول + 12 سياسة `RLS` + قيود مركّبة) وتحديث `server/storage.js` و`EXPECTED_MIGRATIONS` (`001–023`). |
| **`STEP 103`** | نواة الورديات والسلال (`src/core/pos.js`) | تنفيذ `openPosShift`، `recordShiftCashIO`، `closePosShift`، `reopenPosShift`، `holdPosCart`، `resumePosCart` + اختبارات وحدة في `tests/pos_shifts.test.js`. |
| **`STEP 104`** | البيع والاستبدال الذري + مسارات API | تنفيذ `posCheckout` و`posExchange` بقاعدة `All-or-Nothing` وربط مسارات `/api/pos/*` في `server/index.js` مع اختبارات HTTP وفشل جزئي وتزامن. |
| **`STEP 105`** | واجهة شاشة الكاشير (`frontend/index.html`) | بناء شاشة POS الكاملة، اختصارات `F2/F3/F4/F8/F9/F10`، نافذة الخصم والورديات، حفظ `Idempotency-Key` في `sessionStorage`، وربط الطباعة الحرارية بـ `#docPreviewModal`. |

---

## 2. مصفوفة الصلاحيات (`RBAC`) ضمن السجل المرجعي المُقفل (43 صلاحية)

**قاعدة صارمة:** لا تُضاف أي صلاحية جديدة خارج السجل المرجعي المعتمد (43 صلاحية بوليانية + القيد الرقمي `pos.discount_max_pct` في `src/core/rbac.js` و`019_granular_rbac_permissions.sql`).

### 2.1 صلاحيات نقاط البيع المفعّلة

| المفتاح (`permission_key`) | النوع | الوظيفة | `owner` | `manager` | `accountant` | `staff` | `platform_admin` |
|---|---|---|---|---|---|---|---|
| `pos.sell` | بولياني | الوصول لشاشة POS، استعراض الوردية، إتمام البيع، تعليق/استئناف السلة الخاصة | `true` | `true` | `false` | `true` | `Deny` |
| `pos.shift.open` | بولياني | فتح وردية كاشير جديدة وتسجيل حركات السحب/الإيداع على الوردية المفتوحة الخاصة به | `true` | `true` | `false` | `true` | `Deny` |
| `pos.shift.close_own` | بولياني | إغلاق الوردية التي فتحها المستخدم نفسه فقط (`opened_by === actorId`) | `true` | `true` | `false` | `true` | `Deny` |
| `pos.shift.close_any` | بولياني | إغلاق وردية أي مستخدم آخر، إعادة فتح وردية مغلقة (`reopen`)، وإدارة السلال المعلّقة بالفرع | `true` | `true` | `false` | `false` | `Deny` |
| `pos.discount` | بولياني | تطبيق خصم يدوي على الفاتورة أو السطر (يخضع للحد الأقصى `pos.discount_max_pct`) | `true` | `true` | `false` | `false` | `Deny` |
| `pos.exchange` | بولياني | تنفيذ الاستبدال الذري (`posExchange`) لمقاس/لون/صنف مع تسوية فرق السعر | `true` | `true` | `false` | `false` | `Deny` |
| `pos.discount_max_pct` | رقمي (`0..100`) | الحد الأقصى لنسبة الخصم المسموح بها للعضو عند تفعيل `pos.discount` (يُفحص خادمياً دائماً) | `100` | حسب التخصيص (افتراضي `100` أو مقيّد) | `0` | `0` | `Deny` |

### 2.2 قواعد فرض الصلاحيات الخادمي (`Server-Side Enforcement`)
1. أي طلب خصم من مستخدم لا يملك `pos.discount` يُرفض فوراً بـ `403 FORBIDDEN`.
2. إذا تجاوزت نسبة الخصم الفعلية (`discountAmount / subtotal * 100`) قيمة `pos.discount_max_pct` للعضو، يُرفض الطلب خادمياً بـ `403 POS_DISCOUNT_EXCEEDS_LIMIT` مع عدم السماح بأي تجاوز من الواجهة.
3. يُمنع إغلاق وردية مستخدم آخر دون `pos.shift.close_any` (`403 ERR_FORBIDDEN_CLOSE_OTHER_SHIFT`).
4. يُمنع فتح سلة معلّقة تخص مستخدماً آخر أو حذفها دون `pos.shift.close_any` أو ملكية المشروع (`403 ERR_HELD_CART_OWNERSHIP`).
5. إعادة فتح وردية مغلقة (`reopenPosShift`) تتطلب `pos.shift.close_any` (أو `owner`) مع سبب إلزامي (`reason`) غير فارغ.

---

## 3. دورة حياة الوردية (`POS Shift Lifecycle`) وحركات الخزينة

### 3.1 الحالات والقيود
- **الحالات المسموحة:** `open` و`closed` (وقابلية `reopen` مقيدة بصلاحية إشرافية مع الاحتفاظ الكامل بسجل الإغلاق السابق في `auditLog` و`reopenHistory` دون مسح أو طمس بيانات الإغلاق الأول).
- **قيد وردية واحدة مفتوحة لكل مستخدم في الفرع:** يُفرض بقاعدة البيانات (`uq_pos_shifts_one_open_per_user`) وفي النواة (`409 ERR_SHIFT_ALREADY_OPEN`).
- **قيد تطابق المخزن والفرع:** يجب أن ينتمي `warehouse_id` إلى `branch_id` داخل نفس `project_id` (`fk_pos_shifts_wh_same_branch` في SQL و`400/409 ERR_WAREHOUSE_BRANCH_MISMATCH` في النواة).
- **تفاعل تجميد الجرد (`DEC-05`):** إذا كان مخزن الوردية مجمّداً بسبب جلسة جرد نشطة بسياسة `freeze_scope`، تُرفض عمليات البيع والاستبدال بـ `409 WAREHOUSE_FROZEN_BY_AUDIT`.

### 3.2 معادلة النقدية المتوقعة بدقة `0.001 د.ل`
تُحسب كافة المبالغ عبر `src/core/money.js` (دقة المليم `3` خانات عشرية لتفادي أخطاء الفاصلة العائمة):

```text
expectedCashLYD = openingCashLYD + cashSalesLYD + cashInLYD - cashOutLYD - cashDropsLYD - cashRefundsLYD
varianceLYD     = countedCashLYD - expectedCashLYD
```

- `varianceLYD = 0.000` -> مطابقة تامة.
- `varianceLYD > 0` -> فائض صندوق (يُسجّل في ملخص الإغلاق وسجل التدقيق).
- `varianceLYD < 0` -> عجز صندوق (يُسجّل في ملخص الإغلاق وسجل التدقيق).

### 3.3 حركات النقد داخل الوردية (`pos_shift_cash_events`)
- الأنواع المعتمدة:
  - `cash_in`: تغذية درج الكاشير بنقد إضافي (فكّة/رصيد مساعد).
  - `cash_out`: مصروف نثري مباشر أو سحب نقدي مبرّر من الدرج.
  - `drop`: توريد/ترحيل نقدي من درج الكاشير إلى الخزينة الرئيسية (`1110`) أثناء الوردية.
- كل حركة تتطلب `amount_lyd > 0` و`reason` واضح، وتدعم `Idempotency-Key` فريد لكل مشروع (`uq_shift_cash_events_proj_idem`) لمنع التكرار عند إعادة إرسال الطلب.

---

## 4. ملكية السلال المعلّقة (`Held Carts`)

- تُخزَّن السلة المعلّقة في `pos_held_carts` مرتبطة بـ `project_id` و`branch_id` و`shift_id` (اختياري لكنه مقيد بنفس الفرع عبر `fk_held_carts_shift_same_branch`) و`customer_id` (اختياري ومقيد بنفس المشروع عبر `fk_held_carts_customer`).
- **لا تحجز السلة المعلّقة المخزون فعلياً**؛ وعند استئنافها (`resumePosCart`) يُعاد التحقق من الأسعار الحالية والكميات المتاحة للبيع (`qty_on_hand - qty_reserved`) قبل إتمام البيع.
- **قواعد الملكية:**
  - `staff` يرى ويعدّل ويستأنف ويحذف سلاله فقط (`created_by = actorId`).
  - `manager` (مع `pos.shift.close_any`) و`owner` يمكنهما عرض واستئناف وإلغاء أي سلة معلّقة داخل نفس المشروع/الفرع.

---

## 5. العقد الذري للبيع السريع (`posCheckout`) والاستبدال (`posExchange`)

### 5.1 البيع السريع الذري (`posCheckout` — `All-or-Nothing`)
1. **التحققات المسبقة:**
   - التحقق من صلاحية `pos.sell` ووجود وردية مفتوحة صالحة تابعة للفرع والمخزن.
   - التحقق من `Idempotency-Key` الإلزامي (ترويسة `Idempotency-Key` أو حقل `idempotencyKey` غير فارغ): إذا نُفّذ المفتاح سابقاً يُعاد نفس الناتج المخزّن أو `409 DUPLICATE_IDEMPOTENCY_KEY` دون إنشاء فاتورة ثانية أو خصم مخزني ثانٍ.
   - التحقق من عدم تجميد المخزن بجلسة جرد `freeze_scope`.
   - التحقق من توفر الكمية المتاحة للبيع لكل صنف أو متغير (`availableToSell = qty_on_hand - qty_reserved >= requestedQty`) لمنع البيع بالسالب وسباق آخر قطعة (`409 OUT_OF_STOCK_LAST_UNIT`).
   - التحقق من الخصم (إن وُجد) بصيغه الثلاث (`percent`, `fixed`, `final_price`) ضد `pos.discount` و`pos.discount_max_pct` ووجود سبب خصم.
2. **أنماط الدفع المدعومة:**
   - **دفع نقدي كامل** (يُضاف إلى `cash_sales_lyd` في الوردية وحساب `1110` أو حساب قناة الدفع النقدية).
   - **دفع ببطاقة/محفظة/مصرف** (يرتبط بقنوات الدفع الموحّدة `CH-01..` وحساباتها في الدليل `1120..1124`، ويُضاف إلى `card_sales_lyd` في الوردية).
   - **دفع مقسّم (Mixed Payment):** تقسيم الفاتورة بين قناتين أو أكثر (مثل جزء نقدي + جزء بطاقة/موبي كاش) بشرط أن يساوي مجموع الدفعات صافي الفاتورة (أو أقل في حالة الدفع الجزئي لعميل معرّف).
   - **بيع آجل (Credit Sale):** يتطلب تحديد `customerId` صحيح داخل نفس المشروع، ويُرحَّل المتبقي على حساب ذمم العملاء (`1130`).
3. **القيود المحاسبية المزدوجة المتوازنة (`COA`):**
   - **قيد الإيراد والتحصيل:**
     - مدين: حسابات قنوات الدفع المستلمة (`1110` / `1120..1124`) و/أو ذمم العملاء (`1130`).
     - مدين: `4120` (مردودات وخصومات المبيعات — بقيمة الخصم إن وُجد).
     - دائن: `4100` (إيرادات المبيعات — بإجمالي البيع قبل الخصم).
   - **قيد تكلفة البضاعة المباعة (`WAC` وفق `DEC-04` و`DEC-09`):**
     - مدين: `5110` (تكلفة البضاعة المباعة).
     - دائن: `1200` (أصل المخزون).
   - تحديث `warehouse_stock_balances` ورفع `stock_revision` بشكل رتيب (`monotonic`).
4. **الذرية والتراجع (`All-or-Nothing Rollback`):**
   - محلياً: أخذ نسخة احتياطية كاملة `deepClone` للحالة قبل البدء، واستعادتها بالكامل عند أي استثناء (مثل فشل الدفع أو فشل ترحيل القيد بعد إنشاء الفاتورة) لضمان **`0` فاتورة يتيمة و`0` أثر مخزني أو نقدي متبقٍ**.
   - سحابياً (PostgreSQL): تنفيذ الخطوات داخل معاملة ذرية واحدة (`BEGIN ... COMMIT / ROLLBACK`).

### 5.2 الاستبدال الذري (`posExchange` — `All-or-Nothing`)
- يتطلب صلاحية `pos.exchange` ووردية مفتوحة و`Idempotency-Key` إلزامي.
- يقبل الفاتورة الأصلية + السطر/المتغير المُرتجع (مثل مقاس `M`) + الصنف/المتغير البديل (مثل مقاس `L`) + قناة تسوية الفرق.
- **حالات فرق السعر (`priceDelta = replacementTotal - returnedTotal`):**
  - `priceDelta > 0`: تحصيل الفرق فقط عبر قناة الدفع المختارة (نقد/بطاقة/آجل لعميل) وتحديث عدّاد الوردية.
  - `priceDelta < 0`: رد الفرق للعميل (نقداً من الوردية مع تحقق توفر النقد أو إضافته كرصيد دائن للعميل).
  - `priceDelta === 0`: إرجاع المتغير الأصلي وصرف البديل وتسوية فرق التكلفة (`WAC`) بين `5110` و`1200` دون حركة نقدية.
- عند أي فشل (مثل نفاد المتغير البديل `409 OUT_OF_STOCK_LAST_UNIT` أو فشل الدفع)، تتراجع العملية بالكامل دون إرجاع الصنف الأصلي أو إصدار البديل.

---

## 6. مخطط قاعدة البيانات وحماية الدوال (`Migration 023` — تصميم مرجعي للتنفيذ في `STEP 102`)

> **ملاحظة التزام:** هذا القسم توثيق تصميمي مرجعي فقط ضمن `STEP 101`، ولن يُنشأ أو يُعدَّل أي ملف SQL قبل موافقة المالك والانتقال إلى `STEP 102`.

### 6.1 الجداول والقيود المركّبة (`023_pos_shifts_and_held_carts.sql`)
1. **`public.pos_shifts`:**
   - الأعمدة الأساسية: `id`, `project_id`, `branch_id`, `warehouse_id`, `opened_by`, `opened_at`, `opening_cash_lyd`, `cash_sales_lyd`, `card_sales_lyd`, `cash_in_lyd`, `cash_out_lyd`, `expected_cash_lyd`, `counted_cash_lyd`, `variance_lyd`, `status IN ('open','closed')`, `closed_by`, `closed_at`, `close_note`.
   - القيود المركّبة:
     - `uq_pos_shifts_project_id_id UNIQUE (project_id, id)`
     - `uq_pos_shifts_proj_branch_id UNIQUE (project_id, branch_id, id)`
     - `fk_pos_shifts_branch FOREIGN KEY (project_id, branch_id) REFERENCES public.branches(project_id, id) ON DELETE RESTRICT`
     - `fk_pos_shifts_wh_same_branch FOREIGN KEY (project_id, branch_id, warehouse_id) REFERENCES public.warehouses(project_id, branch_id, id) ON DELETE RESTRICT`
   - الفهارس:
     - `uq_pos_shifts_one_open_per_user UNIQUE (project_id, branch_id, opened_by) WHERE status = 'open'`
     - `idx_pos_shifts_proj_status (project_id, status, opened_at DESC)`
2. **`public.pos_shift_cash_events`:**
   - الأعمدة: `id`, `project_id`, `shift_id`, `event_type IN ('cash_in','cash_out','drop')`, `amount_lyd > 0`, `reason`, `idempotency_key`, `created_by`, `created_at`.
   - القيود والفهارس:
     - `fk_shift_cash_events_shift FOREIGN KEY (project_id, shift_id) REFERENCES public.pos_shifts(project_id, id) ON DELETE RESTRICT`
     - `uq_shift_cash_events_proj_idem UNIQUE (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> ''`
3. **`public.pos_held_carts`:**
   - الأعمدة: `id`, `project_id`, `branch_id`, `shift_id`, `label`, `cart_json`, `customer_id`, `created_by`, `created_at`.
   - القيود المركّبة:
     - `fk_held_carts_branch FOREIGN KEY (project_id, branch_id) REFERENCES public.branches(project_id, id) ON DELETE RESTRICT`
     - `fk_held_carts_shift_same_branch FOREIGN KEY (project_id, branch_id, shift_id) REFERENCES public.pos_shifts(project_id, branch_id, id) ON DELETE RESTRICT`
     - `fk_held_carts_customer FOREIGN KEY (project_id, customer_id) REFERENCES public.customers(project_id, id) ON DELETE RESTRICT`

### 6.2 سياسات العزل وحماية الصفوف (`12` سياسة `RLS` + `REVOKE FROM PUBLIC`)
- تفعيل `ROW LEVEL SECURITY` على الجداول الثلاثة وتنفيذ:
  `REVOKE ALL ON public.pos_shifts, public.pos_shift_cash_events, public.pos_held_carts FROM PUBLIC, anon;`
- **`pos_shifts` (4 سياسات):**
  - `SELECT`: للمصادق عليه الذي يملك `public.has_project_permission(project_id, 'pos.sell')`.
  - `INSERT`: للمصادق عليه الذي يملك `pos.shift.open` وبشرط `status = 'open' AND opened_by = (SELECT auth.uid())`.
  - `UPDATE` و`DELETE`: **ممنوعان مباشرة (`DENY`)** على `authenticated` (تتم تحديثات المبيعات والإغلاق وإعادة الفتح عبر `service_role` / `RPC` فقط لمنع التلاعب بالأرقام).
- **`pos_shift_cash_events` (4 سياسات):**
  - `SELECT`: لمن يملك `pos.sell`.
  - `INSERT`, `UPDATE`, `DELETE`: **ممنوعة مباشرة (`DENY`)** على `authenticated` (تُسجّل الأحداث النقدية فقط عبر الـ API/RPC الذري مع `Idempotency-Key`).
- **`pos_held_carts` (4 سياسات):**
  - `SELECT`, `UPDATE`, `DELETE`: لمن يملك `pos.sell` وبشرط `(created_by = (SELECT auth.uid()) OR has_project_permission(project_id, 'pos.shift.close_any') OR is_project_owner(project_id))`.
  - `INSERT`: لمن يملك `pos.sell` وبشرط `created_by = (SELECT auth.uid())`.

### 6.3 التوافق مع القسم 7 (حماية الدوال و`SECURITY DEFINER`)
- جميع الدوال المرجعية الجديدة أو المستخدمة تتبع قاعدة الإلغاء الصريح من `PUBLIC` أولاً (`REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated;`).
- سياسات `RLS` تستدعي `public.has_project_permission(UUID, TEXT)` حصراً (التي تقرأ `auth.uid()` داخلياً ولا تقبل `p_user_id`).
- العمليات الذرية الخادمية (`service_role`) تستدعي `_has_project_permission_for_user(project_id, perm, actor_id)` الممنوعة تماماً عن `anon` و`authenticated`.

---

## 7. عقد واجهات API (`/api/pos/*`) ورموز الأخطاء (`STEP 104`)

| المسار | الصلاحية المطلوبة | المدخلات الأساسية | المخرجات | أخطاء قياسية متوقعة |
|---|---|---|---|---|
| `GET /api/pos/shifts` | `pos.sell` | `status?`, `branchId?` | `{ shifts, activeShift }` | `403` |
| `POST /api/pos/shifts/open` | `pos.shift.open` | `branchId`, `warehouseId`, `openingCashLYD` | `{ shift }` | `400`, `409 ERR_SHIFT_ALREADY_OPEN`, `400/409 ERR_WAREHOUSE_BRANCH_MISMATCH` |
| `POST /api/pos/shifts/:id/cash-event` | `pos.shift.open` (أو `close_any`) | `eventType`, `amountLYD`, `reason`, `Idempotency-Key` | `{ event, shift, expectedCashLYD }` | `400`, `404`, `409 DUPLICATE_IDEMPOTENCY_KEY` |
| `POST /api/pos/shifts/:id/close` | `pos.shift.close_own` أو `close_any` | `countedCashLYD`, `closeNote?` | `{ shift, expectedCashLYD, varianceLYD }` | `403 ERR_FORBIDDEN_CLOSE_OTHER_SHIFT`, `409` |
| `POST /api/pos/shifts/:id/reopen` | `pos.shift.close_any` | `reason` (إلزامي) | `{ shift }` | `400`, `403`, `409 ERR_SHIFT_ALREADY_OPEN` |
| `GET /api/pos/held-carts` | `pos.sell` | `branchId?` | `{ heldCarts }` (مفلترة بالملكية) | `403` |
| `POST /api/pos/held-carts` | `pos.sell` | `branchId`, `shiftId?`, `label`, `cart`, `customerId?` | `{ heldCart }` | `400`, `403` |
| `POST /api/pos/held-carts/:id/resume` | `pos.sell` (+ ملكية أو `close_any`) | — | `{ heldCart, itemsAvailability }` | `403 ERR_HELD_CART_OWNERSHIP`, `404` |
| `DELETE /api/pos/held-carts/:id` | `pos.sell` (+ ملكية أو `close_any`) | — | `{ deleted: true }` | `403 ERR_HELD_CART_OWNERSHIP`, `404` |
| `POST /api/pos/checkout` | `pos.sell` (+ `pos.discount` عند الخصم) | `shiftId`, `items[]`, `payments[]`, `discount?`, `customerId?`, `Idempotency-Key` (إلزامي) | `{ invoice, order, shift, journalBatch, codes }` | `400 MISSING_IDEMPOTENCY_KEY`, `403 POS_DISCOUNT_EXCEEDS_LIMIT`, `409 OUT_OF_STOCK_LAST_UNIT`, `409 WAREHOUSE_FROZEN_BY_AUDIT`, `409 DUPLICATE_IDEMPOTENCY_KEY` |
| `POST /api/pos/exchange` | `pos.exchange` | `shiftId`, `originalInvoiceId`, `returnItem`, `replacementItem`, `paymentChannelId?`, `Idempotency-Key` (إلزامي) | `{ exchange, deltaLYD, shift, journalBatch }` | `400`, `403`, `404`, `409 OUT_OF_STOCK_LAST_UNIT`, `409 WAREHOUSE_FROZEN_BY_AUDIT` |

---

## 8. تصميم تجربة المستخدم لشاشة الكاشير (`STEP 105`)

1. **بوابة الوردية الإلزامية:** لا يمكن إتمام أي بيع دون وردية مفتوحة؛ عند عدم وجود وردية مفتوحة تظهر بطاقة سريعة لفتح وردية (اختيار الفرع -> المخزن المطابق للفرع -> العهدة الافتتاحية).
2. **تدفق البيع السريع ($\le 3$ خطوات):** مسح باركود/اختيار متغير -> اختيار طريقة الدفع (نقد/بطاقة/مقسّم/آجل) -> تأكيد وطباعة حرارية فورية عبر `#docPreviewModal` (`80mm` / `58mm` / `A4`) شاملة باركود و`QR` الفاتورة (`STEP 98–100`).
3. **اختصارات لوحة المفاتيح:**
   - `F2`: التركيز على خانة البحث / قارئ الباركود الفوري.
   - `F3`: تعليق السلة الحالية (`Hold Cart`).
   - `F4`: استعراض واستئناف السلال المعلّقة.
   - `F8`: فتح نافذة الخصم (تُخفى إن لم يملك المستخدم `pos.discount`).
   - `F9`: فتح نافذة الاستبدال السريع (تُخفى إن لم يملك المستخدم `pos.exchange`).
   - `F10`: فتح شاشة الدفع وإتمام البيع.
4. **معالجة انقطاع الشبكة وفق `DEC-06` (لا `Offline POS` كامل):**
   - قبل إرسال طلب `checkout` أو `exchange`، يُنشأ `Idempotency-Key` فريد ويُحفظ في `sessionStorage` مع ملخص السلة.
   - إذا انقطع الاتصال أو انتهت المهلة، تُعرض رسالة واضحة للمستخدم مع زر **«إعادة محاولة إتمام البيع بنفس المعرّف الآمن»** يرسل نفس `Idempotency-Key` لضمان عدم ازدواجية الفاتورة أو الخصم المخزني.
   - فور استلام رد ناجح (`200`) أو رفض منطقي نهائي (`400/403/409` غير تكراري)، يُمسح المفتاح من `sessionStorage`.
5. **الالتزام بالثيمات وإمكانية الوصول:** احترام الثيمات الثلاثة، تزويد كل `<input>` و`<select>` بـ `aria-label` صريح، واستخدام فئات Tailwind المترجمة محلياً فقط لضمان تطابق `dist/mashroui-min-beiti-v2.html` بايت-ببايت.

---

## 9. معايير القبول وخطة الاختبارات (`STEP 102–105`)

- **الاختبارات المحلية (`npm test`):**
  1. عقد `Migration 023` و`EXPECTED_MIGRATIONS` (`001–023`) وعدد سياسات `RLS` (`12/12`) مع صفر تعديل على `001–022`.
  2. اختبارات وحدة لدورة الوردية الـ 5 (`open`, `cash_io`, `close`, `reopen`, `hold/resume`) مع تطابق `expectedCashLYD` بدقة `0.000 د.ل`.
  3. اختبارات HTTP لـ `posCheckout` و`posExchange`: دفع مختلط، بيع آجل، حقن فشل دفع بعد الفاتورة (`0` أثر متبقٍ)، إعادة إرسال بـ `Idempotency-Key` (`0` تكرار)، سباق آخر قطعة (`1×200` + `1×409`)، استبدال مقاس `M→L` بفرق سعر، و`403` لتجاوز الخصم أو إغلاق وردية الغير.
  4. اختبارات واجهة شاشة POS وتطابق `build:standalone` (`SHA-256`).
- **الاختبارات الحية (`NOT RUN` محلياً — تُنفّذ على جهاز المالك ضمن `STEP 106` و`STEP 110`):**
  - التحقق من القيود `23503` (`fk_pos_shifts_wh_same_branch`) و`23505` (`uq_pos_shifts_one_open_per_user`) و`42501` (`RLS`) واختبارات التزامن متعددة الاتصالات على PostgreSQL الحي و`browser_e2e.py`.
