# R6-8B — خطة مسار تشغيل 3PL (الترحيلات `0111`–`0112`)

**الفرع:** `r6-8b-3pl` (من `main` عند `2cdd78f`) · **التاريخ:** 2026-12-21 · **الاعتماد:** موافقة المالك على الخطة وتوصيتَي `B1` و`B2`.

**المراجع:** `R6-HANDOFF.md` · ملحق `R6-07-PLAN.md` (قرارات 2026-12-18 لـ3PL) · `R6-08-PLAN.md` (`D9`، `D13`) · `0102_returns_core.sql` · `0106`–`0110`.

## 1. مثال من محل حقيقي (محل النور)
يرسل محل النور 50 فستاناً بمناقلة عادية (من R6-2) إلى **مخزن فانكس للتخزين (3PL)**؛ تبقى البضاعة ملك المحل داخل مخزنها عند فانكس بلا إيراد.
تطلب سارة فستان 38 عبر واتساب من مخزن فانكس 3PL؛ يُحجز من مخزن فانكس لا من رف المحل. يضغط الموظف **«صرف من 3PL»** برقم البوليصة (بلا مسح باركود على طاولة المحل ولا كشف تسليم ورقي)، فتنتقل القطعة إلى «مخزن فانكس في الطريق».
عند التسليم تصدر الفاتورة بالقيد نفسه (عهدة فانكس + عربون ↔ إيراد). وإن رفضت سارة الفستان، يعود إلى **مخزن فحص فانكس 3PL** لا إلى رف الفحص في المحل؛ وبعد تأكيد فحصه يعود «سليماً» إلى مخزن فانكس للتخزين (أو مخفَّضاً/تالفاً هناك).

## 2. القرارات والضوابط المقفلة
| الرمز | القاعدة |
|---|---|
| **C1-B** | دالة `app_private.branch_quarantine(c, b)` تستبعد `courier_profiles.quarantine_3pl_id` عدّاً واختياراً، حتى لا تتعطّل مرتجعات المبيعات (`R6-7`) ومرتجعات المناديب العاديين (`R6-8`) عند وجود شركة 3PL أو أكثر في الفرع نفسه. |
| **B1** | شحنة 3PL تُصرف بأمر واحد `shipments.dispatch_tpl` من `created` إلى `out` مباشرة عبر مستند مخزون `handover` (`handover_document_id` و`dispatched_by` على الشحنة) بلا كشف تسليم ورقي (`manifest_id = NULL`)، مع حفظ فصل المهام `shipments.dispatch × shipments.report_loss` عبر `dispatched_by`. |
| **B2** | يُشترط تطابق مخزن الطلب مع `storage_warehouse_id` لشركة 3PL عند إنشاء شحنة 3PL (`THREE_PL_WAREHOUSE_MISMATCH`)، ويُختار تلقائياً في شاشة الطلب عند تحديد مندوب 3PL. |
| **السيريال** | الأصناف المسلسلة (`track_serial = true`) ممنوعة في شحنات 3PL افتراضياً (`SERIAL_NOT_ALLOWED_3PL`) إلا إذا فُعّل `serials_allowed = true` على ملف شركة 3PL. |
| **ملف 3PL** | وضع `fulfillment_mode = '3pl'` لشركات التوصيل فقط (`kind = 'company'`)، ويُنشئ تلقائياً مخزن تخزين بيعي (`storage_warehouse_id`, `sales` مرتبط بالفرع) ومخزن فحص خاص (`quarantine_3pl_id`, `quarantine`) إلى جانب مخزن الطريق، ولا يُشاركان مع أي شركة أخرى. |

## 3. الترحيلات والخادم والواجهة
1. **`0111_3pl_core.sql`**:
   - إضافة `storage_warehouse_id` و`serials_allowed` لـ`app.courier_profiles` مع المفاتيح الأجنبية والفهارس الفريدة والقيود، وتحديث `guard_courier_profile`.
   - تحديث `app_private.branch_quarantine` (ضابط `C1-B`).
   - إضافة `dispatched_by` و`handover_document_id` لـ`app.shipments` وتوسيع قيد خروج الشحنة ليسمح بـ`fulfillment_mode = '3pl' AND handover_document_id IS NOT NULL`.
2. **`0112_3pl_commands.sql`**:
   - تحديث `do_courier_set_profile` لدعم `mode = '3pl'` و`serials_allowed` وإنشاء مخزنَي التخزين والفحص تلقائياً.
   - تحديث `do_orders_create` لاختيار `storage_warehouse_id` افتراضياً عند غياب `warehouse` لمندوب 3PL.
   - تحديث `do_shipments_create` لتعبئة `fulfillment_mode = '3pl'` و`operator_party_id` وتطبيق `B2` ومنع السيريال.
   - منع `do_shipments_pack` و`do_shipments_handover` على شحنات 3PL (`USE_3PL_DISPATCH`).
   - إضافة `do_shipments_dispatch_tpl` وتسجيل الأمر `shipments.dispatch_tpl`.
   - تحديث `do_shipments_receive_return` لتوجيه راجع 3PL إلى `quarantine_3pl_id`، وتحديث `do_shipments_report_loss` لحفظ فصل المهام عبر `dispatched_by`.
   - تحديث قراءات `list_couriers` و`read_courier` و`read_order` لعرض وضع `3pl` ومخزون التخزين والفحص.
3. **الخادم**:
   - تحديث `server/v2/commands/registry.js` (`courier.set_profile` و`shipments.dispatch_tpl`) و`server/v2/errors.js` (أسباب `3PL`).
4. **الواجهة**:
   - `frontend/app/js/pages/couriers.js`: اختيار وضع التشغيل (`self` / `3pl`) وخيار السماح بالسيريال، وعرض مخزون التخزين والفحص في تفاصيل شركة 3PL، وزر تزويد المخزن عبر المناقلة.
   - `frontend/app/js/pages/orders.js`: اختيار مخزن 3PL تلقائياً في «طلب جديد»، شارة `3PL` في بطاقة الطلب، وزر «صرف من 3PL» ونافذة تأكيد راجع 3PL بالكميات.

## 4. الاختبارات والطفرات
- `tests/pg-v2/3pl.test.mjs`: ~12 حالة (إعداد 3PL، `C1-B` عزل `branch_quarantine`، `B2` تطابق المخزن، منع السيريال والسماح به، منع `pack`/`handover`، دورة كاملة من مناقلة تزويد ← طلب ← `dispatch_3pl` ← تسليم جزئي ← راجع إلى `quarantine_3pl` ← فحص إلى `storage_warehouse`، فصل مهام الفقد في 3PL، وبنود الإقفال).
- `scripts/mutations/3pl.py`: 12 طفرة (تشمل `C1-B` و`B2` ومنع السيريال ووجهة الراجع وفصل مهام الفقد).
- `tests/e2e-v2/3pl.spec.mjs`: 4 حالات على الحاسوب والجوال (إنشاء شركة 3PL، دورة طلب وصرف 3PL، راجع وفحص 3PL، وتفاصيل مخزون 3PL).
- **خارج `R6-8B`:** مطابقة كشف مخزون 3PL الآلي، ربط رموز المدن وأكواد الأصناف لكل شركة، والتوريد وملفات CSV (`R6-9`).
