# تقرير تسليم المرحلة R6-8B — مسار تشغيل 3PL (شركات التخزين والتوصيل الخارجي)

- **الفرع**: `r6-8b-3pl` (متفرّع من `main` عند `2cdd78f`)
- **الترحيلات**: `0111_3pl_core.sql`، `0112_3pl_commands.sql`
- **النطاق**: إكمال مسار شركات التخزين والتجهيز الخارجي (`3pl`) الممهَّد في `R6-8` وفق الخطة `SUPERVISION/R6-08B-PLAN.md`.

---

## 1. ما أُنجز

### قاعدة البيانات (الترحيلات `0111`–`0112`)
- **`0111_3pl_core.sql`**:
  - إضافة `storage_warehouse_id` (مفتاح أجنبي مركّب `courier_profiles_storage_fkey` وفهرس فريد جزئي `courier_profiles_storage_key`) و`serials_allowed` (افتراضياً `false`) على `app.courier_profiles`، مع قيود الشكل (`courier_profiles_3pl_shape_check`) وتمايز المخازن الثلاثة (`courier_profiles_warehouses_distinct_check`) وتوسيع الحارس `guard_courier_profile()` للتحقق من مخزني التخزين البيعي والفحص داخل الفرع.
  - **ضابط C1-B**: تحديث `app_private.branch_quarantine(c, b)` لاستبعاد `courier_profiles.quarantine_3pl_id` عدّاً واختياراً حتى لا تتعطل مرتجعات المحل أو المناديب العاديين (`self`) عند وجود شركة 3PL أو أكثر في الفرع نفسه.
  - **ضابط B1**: إضافة `dispatched_by` و`handover_document_id` (بمفتاحيهما الأجنبيين وفهرسيهما) على `app.shipments`، وتوسيع قيد الخروج `shipments_dispatch_doc_check` لقبول شحنة `3pl` عند وجود `handover_document_id` دون إلزام `manifest_id`.
- **`0112_3pl_commands.sql`**:
  - تحديث `courier.set_profile`: دعم `mode = '3pl'` (للشركات فقط `THREE_PL_COMPANY_ONLY`) و`serials_allowed`، وإنشاء مخزنَي «تخزين 3PL» (`sales` مرتبط بالفرع) و«فحص 3PL» (`quarantine`) تلقائياً عند الإنشاء أو الترقية من `self` إلى `3pl`، ومنع الرجوع من `3pl` إلى `self` (`MODE_LOCKED`).
  - **ضابط B2**: تحديث `orders.create` لاختيار `storage_warehouse_id` افتراضياً عند غياب `warehouse` لمندوب `3pl`، وتحديث `shipments.create` لرفض اختلاف المخزن (`THREE_PL_WAREHOUSE_MISMATCH`) ورفض الأصناف المسلسلة في `3pl` ما لم يُفعَّل `serials_allowed` (`SERIAL_NOT_ALLOWED_3PL`).
  - **أمر `shipments.dispatch_tpl` (`do_shipments_dispatch_tpl`)**: صرف شحنة 3PL من `storage_warehouse_id` إلى `transit_warehouse_id` بمستند `handover` مباشر وتسجيل `handover_document_id` و`dispatched_by` واختيارياً `waybill`/`external_ref`/`carrier_data`، مع منع `shipments.pack` و`shipments.handover` لشحنات 3PL (`USE_3PL_DISPATCH`) ومنع `shipments.dispatch_tpl` لشحنات `self` (`NOT_3PL_SHIPMENT`).
  - **راجع 3PL وفصل المهام**: تحديث `shipments.receive_return` لتوجيه راجع 3PL إلى `quarantine_3pl_id` (ويعود «سليم» في `shipments.inspect` إلى `sh.warehouse_id` أي `storage_warehouse_id`)، وتحديث `shipments.report_loss` لحفظ فصل المهام (`shipments.dispatch × shipments.report_loss`) عبر `coalesce(manifest.created_by, s.dispatched_by)`.
  - تحديث القراءات `app.list_couriers()` و`app.read_courier(uuid)` و`app.read_order(uuid)` لعرض وضع `3pl` ومخزني التخزين والفحص وقيمتهما وكمياتهما وبيانات الشحنة.

### الخادم (`server/v2/`)
- `server/v2/commands/registry.js`: تسجيل أمر `shipments.dispatch_tpl`، وإضافة `warehouse: optional(uuid)` إلى `orders.create` و`serials_allowed: optional(flag)` إلى `courier.set_profile`.
- `server/v2/errors.js`: إضافة أسباب 3PL الجديدة (`THREE_PL_WAREHOUSE_MISMATCH`, `SERIAL_NOT_ALLOWED_3PL`, `USE_3PL_DISPATCH`, `NOT_3PL_SHIPMENT`, `THREE_PL_COMPANY_ONLY`, `MODE_LOCKED`) إلى `ORDER_REASONS`.

### الواجهة (`frontend/app/js/pages/`)
- `couriers.js`: دعم اختيار وضع `3pl` وتفعيل `serials_allowed` في نافذة ملف المندوب (مع قفل الوضع بعد التفعيل)، وإظهار شارة `3PL` ومخزون 3PL في الجدول وبطاقات الجوال، وعرض «مخزن التخزين لديه (3PL)» و«مخزن الفحص لديه (3PL)» مع زر اختصار «تزويد بمناقلة مخزنية» داخل تفاصيل المندوب.
- `orders.js`: إضافة رسائل الأخطاء العربية لأسباب 3PL، والاختيار التلقائي لـ`storage_warehouse_id` عند اختيار شركة 3PL في «طلب جديد»، وعرض شارة `3PL`، وصندوق «صرف من مخزن 3PL» (`shipments.dispatch_tpl`) بدلاً من ماسح الباركود، واستلام راجع 3PL بالكمية إلى «فحص 3PL»، واستبعاد شركات 3PL من نافذة كشف التسليم الورقي.

---

## 2. نتائج الاختبارات والتحقق

| الحزمة | النتيجة | ملاحظات |
|---|---|---|
| `tests/pg-v2/3pl.test.mjs` (TPL1–TPL12) | **12 / 12 PASS** | تغطي C1-B، B1، B2، السيريال، الدورة الكاملة، الراجع والفحص، SoD، التزامن، القراءات وقائمة الإقفال |
| كامل `test:pg2` (68 ملفاً) | **533 / 533 PASS** | 521 اختباراً سابقاً + 12 اختبار 3PL جديد (بما فيها `orders` 14/14، `shipments` 20/20، `returns` 17/17، `commands` 6/6، `structure` 4/4، `audit` 7/7، `finreports` 7/7، `stockpost` 12/12) |
| `scripts/mutations/3pl.py` (M1–M12) | **12 / 12 KILLED** | كل طفرة متعمدة في `0111`–`0112` أسقطت `3pl.test.mjs` |
| `tests/e2e-v2/3pl.spec.mjs` (desktop + mobile) | **8 / 8 PASS** | 4 سيناريوهات على الحاسوب و4 على الجوال، صفر انكسار أفقي |
| `tests/e2e-v2/orders.spec.mjs` (desktop + mobile) | **16 / 16 PASS** | لا تراجع على مسار الطلبات والمناديب العادي |
| `node scripts/check-ui-safety.mjs` | **0 مخالفات** | و`node --check` ناجح على جميع ملفات JS المعدَّلة |

---

## 3. توثيق التحديثات على الاختبارات القديمة (وفق قاعدة `R6-HANDOFF.md`)

لم يُحذف أو يُضعَّف أي اختبار قديم؛ التحديثان الوحيدان هما توسيع قوائم التحقق الشاملة لتغطي الأمر والمفاتيح الأجنبية الجديدة في `R6-8B`:
1. **`tests/pg-v2/commands.test.mjs` (اختبار `C1`)**: أُضيف تنفيذ أمر `shipments.dispatch_tpl` عبر HTTP بعد `shipments.report_loss` مع التحقق من حدث التدقيق `shipment_dispatched_tpl` والكيان `shipment`، لأن `C1` يتحقق من تطابق قائمة الأوامر المنفَّذة مع `Object.keys(COMMANDS)`.
2. **`tests/pg-v2/structure.test.mjs` (اختبار `T7`)**:
   - تحديث صف البذور لملف المندوب في `T7` ليصبح شركة `3pl` مكتملة بمخزنَي تخزين وفحص صالحين (مع مخزنَين احتياطيين للاستنساخ) وملء `handover_document_id` و`dispatched_by` على `shipments`.
   - تحديث عدد المفاتيح الأجنبية الكلي من `676` إلى `679` (`+3`: `courier_profiles_storage_fkey`، `shipments_handover_doc_fkey`، `shipments_dispatched_by_fkey`)، وعدد المفاتيح المركّبة المختبَرة عبر شركتين من `392` إلى `394` (`+2`: `courier_profiles_storage_fkey`، `shipments_handover_doc_fkey`).
   - إضافة `courier_profiles_storage_fkey` و`courier_profiles_company_id_quarantine_3pl_id_fkey` إلى قائمة `SHADOWED` لأن قادح `guard_courier_profile()` يفحصهما قبل المفتاح الأجنبي تماماً مثل `transit_warehouse_id`.

---

## 4. خارج نطاق R6-8B (مؤجل إلى R6-9 وما بعدها)
- تسويات المناديب وكشف الحساب التفصيلي والاستثناءات واستيراد CSV من شركات التوصيل (`R6-9`).
- المطابقة الآلية لكشف مخزون شركة 3PL وربط رموز المدن والأصناف لكل شركة خارجية.
