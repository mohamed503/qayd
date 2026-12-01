# R2-02 — الكتالوج والمخزون والحجوزات (تصميم فقط)

**الحالة:** **معتمدة من المالك 2026-12-01** (Q5–Q9 محسومة، لا يُعاد فتحها) · بلا كود ولا Migration.
**الأساس:** `RESERVATIONS-SPEC` (معتمدة) · `R2-01` (معتمدة) · `v2.9.1.1 §10 و§13` · `DEC-04/05/08/09` (محسومة) · `MASTER §2.4، §2.8، المرحلة 9`.
**خارج الدفعة:** غلاف العمليات وidempotency (R2-03)، القيود والتوريد المالي (R2-04)، تقسيم الجداول الضخمة وشكل مفاتيحها النهائي (R2-05).

## 1. الواقع (قراءة، لم يُشغَّل)
| # | النتيجة | الدليل |
|---|---|---|
| خمس صور للكمية | `inventory_items.qty`، `product_variants.stock_qty`، `warehouse_stock_balances.qty_on_hand`، وفي الحالة `stock` و`qty` (F15) | `001, 016, 021` |
| عالمان متوازيان | مواد ومتغيرات: جدولا حركات، و`exclusive-arc` في الأرصدة والتحويل والجرد | `021, 022` |
| الحجز ثلاث صور | `qty_reserved`، `variantReservations`، ومشتق من `orders` (F24، F32) | `inventory.js:1284` |
| F40 (P1) | المنطق يكتب `waste_out, purchase_out, sale_out, repair_part_deduct, repair_part_restore`، وقيد القاعدة يقبل خمسة أنواع أخرى فقط؛ أثره على مسار الحفظ لم يُشغَّل | `001:196, 016:84` · `inventory.js:583`، `procurement.js:690`، `vouchers.js:241`، `repairs.js:178,206` |
| F41 (P2) | تفرد الباركود بقاعدتين: `lower(barcode)` و`barcode` | `016`، `021` |
| كل بيع يقفل صف المخزن | ‏`§10` L2 ‏`FOR UPDATE` ومشغّل `stock_revision`: مبيعات المخزن تتسلسل كلها ولو لأصناف مختلفة | `v2.9.1.1 §10.2`، `021` |

## 2. القرارات
| # | القرار | السبب، والمرفوض |
|---|---|---|
| S1 | **كل ما يُخزَّن متغيّر.** ‏`product_variants` يبقى ويُوسَّع؛ المنتج البسيط له متغير واحد، والمادة الخام منتج `kind='material'` | يلغي العالمين والـarc، ويطبق «وسّع المحرك ولا تستبدله» |
| S2 | رصيد واحد لكل (شركة، مخزن، متغير). الإجمالي وتقارير المنتج **مشتقة** | يغلق F3 وF15 |
| S3 | **كل محجوز مطالبة (claim):** زبون، سلة، تحويل معتمد، حصة جهاز. `reserved` = مجموع المفتوح، والمنافسة لكل القنوات على صف واحد | يغلق F24 وF32 ويحقق `MASTER 2.4` (الحصص ضمن المتاح) |
| S4 | «في الطريق» **مخزن** `transit` لكل (فرع، شركة توصيل)، لا عمود `in_transit` | صورة واحدة؛ «كم عند هذه الشركة؟» رصيد مباشر |
| S5 | الرصيد يحفظ **القيمة** لا المتوسط؛ WAC = قيمة ÷ كمية، لكل مخزن (`§13-13`) | لا انجراف تقريب؛ القيمة = مجموع حركاتها = حساب المخزون |
| S6 | الحركة لا تُعدّل ولا تُحذف؛ التصحيح عكس. ولكل رصيد `seq` متسلسل | ترتيب حتمي؛ يُغني عن `stock_revision` |
| S7 | لا رصيد سالب أبداً، ولا «تجاوز للمدير» | النقص يُحل بجرد مسجل |
| S8 | الدفعات والصلاحية والسيريال **في الأساس الآن**، كتفصيل تحت صف الرصيد لا داخل مفتاحه (§5.1) | إدخالها في المفتاح يكسر WAC لكل (مخزن، متغير) |
| S9 | سمات المتغير جداول لا JSON | قرار المعمارية المعيارية؛ بحث بالمقاس بفهرس |
| S10 | القوالب بيانات لا كود (§5.2) | شرط باسم القطاع في المنطق يمنع التوسع |

## 3. ERD
```mermaid
erDiagram
  products ||--|{ product_variants : has
  products ||--o{ product_options : offers
  attribute_definitions ||--o{ attribute_values : has
  attribute_definitions ||--o{ product_options : used
  product_variants ||--o{ variant_values : is
  attribute_values ||--o{ variant_values : value
  product_variants ||--o{ variant_barcodes : has
  product_variants ||--o{ variant_units : sold_in
  product_variants ||--o{ recipes : output
  warehouses ||--o{ stock_balances : holds
  product_variants ||--o{ stock_balances : of
  product_variants ||--o{ lots : batches
  lots ||--o{ lot_balances : of
  stock_balances ||--o{ lot_balances : details
  product_variants ||--o{ serial_units : pieces
  serial_units ||--|{ serial_identifiers : "sn / imei"
  stock_movements ||--o{ movement_lots : detail
  stock_movements ||--o{ movement_serials : detail
  stock_claims ||--o{ claim_lots : detail
  stock_claims ||--o{ claim_serials : detail
  stock_documents ||--|{ stock_movements : posts
  stock_balances ||--o{ stock_movements : ledger
  stock_balances ||--o{ stock_claims : reserved_by
  reservations ||--|{ reservation_lines : has
  reservation_lines ||--o{ stock_claims : claims
  carts ||--o{ stock_claims : holds
  stock_transfer_lines ||--o{ stock_claims : allocates
  device_quotas ||--o{ stock_claims : allocates
  reservations ||--o{ reservation_events : logs
  reservations ||--o{ shipments : ships
  shipments ||--|{ shipment_lines : has
  reservation_lines ||--o{ shipment_lines : sends
  shipments ||--o{ delivery_attempts : tries
  courier_manifests ||--o{ shipments : groups
  courier_remittances ||--|{ remittance_lines : has
  shipments ||--o{ remittance_lines : settles
  remittance_lines ||--o{ remittance_exceptions : raises
```

## 4. الكتالوج
كل الجداول: `company_id` ومفاتيح مركبة و`RESTRICT` (R2-01 D3، D11).

| الجدول | أعمدة جوهرية | قيود |
|---|---|---|
| `products` | `kind (goods, material, service), name, category_id, activity_id, track_lot, track_expiry, track_serial, valuation (wac, specific), condition (new, used, refurbished), status` | الخدمة بلا رصيد |
| `product_variants` | `product_id, sku, label, price, combo_key, tracked, min_qty, status` | `UNIQUE (company, lower(sku))` لغير الفارغ؛ **`UNIQUE (company, product, combo_key)` للنشط**؛ متغير نشط واحد على الأقل للمنتج النشط. لا عمود تكلفة: التكلفة من الرصيد، والمرجعية عند غيابه في `variant_reference_costs` بتاريخ ومصدر |
| `attribute_definitions / attribute_values` | لون، مقاس، نظام مقاس، خامة… بترتيب عرض | `UNIQUE (company, key)`، `UNIQUE (company, definition, normalized_value)` |
| `product_options`, `variant_values` | سمات المنتج، وقيمة واحدة لكل سمة للمتغير | `PK (company, variant, definition)`؛ القيمة من السمة نفسها (FK مركّب). `combo_key` يحسبه أمر الحفظ وحده، ويفحصه فحص الثوابت |
| `variant_barcodes` | `barcode, variant_id, unit_id, source` | `UNIQUE (company, barcode)` بعد تطبيع واحد (قص، وأرقام لاتينية، وحالة الأحرف محفوظة)؛ عدة باركود للمتغير (يغلق F41) |
| `variant_units` | `unit, factor, price?` | الأرصدة بالوحدة الأساسية، `numeric(14,3)` |
| `recipes` | `output_variant, component_variant, qty, waste_pct` | لا دورات (فحص في الأمر بقفل المنتج) |
| `variant_images`, `categories` | رابط التخزين والأبعاد / شجرة ≤3 | صورة المنتج احتياط **معلن** (`§13-8`) |

قوالب القطاعات = بذور `attribute_definitions` تُنسخ للشركة اختيارياً: ملابس (مقاس، لون، خامة، موديل، موسم)، أحذية (نظام المقاس + المقاس، لون، خامة، موديل)، حقائب (نوع، موديل، لون، خامة، حجم، سعة).
سعر المتغير فارغ ⇒ سعر المنتج، والإجابة تحمل مصدره. قوائم الأسعار بالفرع في R6.

## 5. المخزون
| الجدول | أعمدة جوهرية | قيود |
|---|---|---|
| `stock_balances` | PK `(company, warehouse, variant)`؛ `on_hand, reserved, value, seq` | `on_hand ≥ 0` · `0 ≤ reserved ≤ on_hand` · `value ≥ 0` · `on_hand = 0 ⇒ value = 0`. لا فهرس على أعمدة متغيرة، و`fillfactor` يُقاس (HOT) |
| `stock_documents` | `type, occurred_at, posted_at, actor, device?, reason?, reverses_id?` | العكس مرة واحدة: `UNIQUE (company, reverses_id)` |
| `stock_movements` | `document_id, line_no, warehouse, variant, seq, qty_delta, value_delta, on_hand_after, value_after` | `UNIQUE (company, warehouse, variant, seq)`؛ `INSERT` فقط؛ `after = قبل + delta` يُفحص. مستند داخلي: مجموع الكمية والقيمة لكل متغير = صفر |
| `stock_claims` | `warehouse, variant, kind, qty, consumed, released, open` (مولّد)، `expires_at`, ومصدر واحد: `reservation_line_id / cart_id / transfer_line_id / quota_id` | `num_nonnulls(المصادر)=1` · `consumed + released ≤ qty` |
| `stock_transfers / _lines` | `draft → approved → dispatched → received / cancelled` | الاعتماد ينشئ claim، والإرسال ينقل إلى transit، والاستلام الجزئي يسجل الفرق بسبب. المنشئ ≠ المعتمد بحسب Q2 |
| `count_sessions / count_lines` | كما `022` مع `seq_at_snapshot` لكل سطر | `DEC-05`: اختيار لكل جلسة لا يتغير بعد البدء |
| `device_quotas` | `device, epoch, warehouse, variant` | الكمية في claim فقط؛ نقل الجهاز يحررها |
| `warehouse_freezes` | `warehouse, scope, count_session_id` | يفحصه كل أمر حركة |

### 5.1 الدفعات والصلاحية والسيريال (قرار المالك Q5)
الخصائص على المنتج: `track_lot`, `track_expiry` (يتطلب `track_lot`), `track_serial` (كميات صحيحة فقط). تُجمع عند الحاجة. لا تتغير إلا والرصيد صفر وبلا claims في كل المخازن، أو بأمر تحويل واحد مبني على جرد كامل للمنتج يسجل تفصيله ذرياً.

| الجدول | أعمدة جوهرية | قيود |
|---|---|---|
| `lots` | `variant, lot_no, expiry_date, manufactured_at, supplier_id, status (ok, blocked, recalled)` | `UNIQUE (company, variant, lot_no)` بعد التطبيع؛ الرقم نفسه بصلاحية مختلفة ⇒ رفض وسؤال. الصلاحية لا تتغير بعد حركة إلا بأمر تصحيح بصلاحية وسبب |
| `lot_balances` | PK `(company, warehouse, variant, lot)`؛ `on_hand, reserved` | `0 ≤ reserved ≤ on_hand` |
| `serial_units` | `variant, lot?, warehouse?, disposition (stock, sold, lost, scrapped, supplier), unit_cost?` | القطعة سجل واحد طول عمرها: بيع ثم رجوع = السجل نفسه. `warehouse` موجود إذا وفقط إذا `disposition='stock'` |
| `serial_identifiers` | `unit, kind (sn, imei1, imei2), value` | `UNIQUE (company, value)` بعد التطبيع؛ الهاتف بشريحتين له رقمان. فحص IMEI ‏(Luhn) يرفض، والتجاوز بصلاحية وسبب |
| `movement_lots`, `movement_serials`, `claim_lots`, `claim_serials` | تفصيل الحركة والمطالبة | المجموع = كمية الأصل (`CONSTRAINT TRIGGER` مؤجل)؛ وclaim غير المربوط بقطعة بعد مستثنى حتى التجهيز. القطعة في claim مفتوح واحد فقط |

**صف `stock_balances` يبقى المجموع الحاكم ونقطة القفل الأولى** (كحساب المراقبة في الأستاذ): مجموع الدفعات = `on_hand` و`reserved`، وعدد القطع = `on_hand`؛ يفرضه trigger مؤجل في المعاملة نفسها. المتجر بلا تتبع لا يدفع صفاً واحداً إضافياً.

- **قابل للبيع من المتتبَّع** = دفعات `ok` صلاحيتها بعد `اليوم + min_shelf_days` بتوقيت الشركة، ناقص محجوزها. انتهاء الصلاحية يسري **بالمقارنة وقت الأمر** بلا مهمة ليلية.
- **منتهٍ أو محظور لا يُباع إطلاقاً** ولا بصلاحية؛ مخرجه تلف أو مرتجع مورد.
- **FEFO** تلقائي عند الحجز والبيع؛ اختيار دفعة أخرى سليمة بصلاحية `stock.lot_override` (تُضاف إلى مفاتيح R2-01). دفعة محجوزة تنتهي ⇒ تنبيه واستبدال ذري (`swap_lot`).
- **السيريال** يُربط عند التجهيز أو المسح في POS، لا عند الحجز، إلا إذا اختار الزبون قطعة بعينها (مستعمل). البيع بلا مسح مرفوض.
- **الاستلام** يفرض الرقم والصلاحية. مسح GS1 ‏(`01,10,17,21`) يملؤها معاً.
- **المرتجع** بدفعة/سيريال سطر البيع الأصلي نفسه؛ سيريال لم نبعه ⇒ رفض. إعادة الشراء من زبون مستند شراء مستعمل على القطعة نفسها.
- **السحب (Recall):** حظر الدفعة فوراً + تقرير: أين بقي منها ومن اشتراها.
- **الجرد** بالدفعة أو بمسح القطع. **التحويل والشحن والوصفات** تحمل التفصيل نفسه. **حصة الجهاز Offline:** دفعات بعينها وقطع بعينها.
- **التكلفة:** ‏WAC (`DEC-04`) للدفعات والسيريال. و`valuation='specific'` (Q9) للمنتج المتتبَّع بالسيريال الذي يُختار لها: التكلفة من `serial_units.unit_cost`، وقيمة الرصيد = مجموع قطعه، والصادر بتكلفة القطعة الممسوحة. Landed Cost يوزَّع على القطع بالقيمة. الطريقة لكل منتج ولا تتغير بعد أول حركة. الجديد والمستعمل **منتجان منفصلان** (`condition` على المنتج لا على القطعة).

### 5.2 القوالب الجاهزة (صيدلية، هواتف، وغيرها)
**القالب بيانات لا كود:** لا شرط في المنطق باسم قطاع؛ السلوك كله من خصائص المنتج والسياسات. إضافة قطاع = صفوف بذور.

| الجدول | المحتوى |
|---|---|
| `sector_templates` (منصة، بإصدار) | المفتاح والاسم |
| `template_attributes / _units / _categories / _policies / _roles` | السمات، الوحدات وتحويلها، تصنيفات بافتراضات التتبع، سياسات، قوالب أدوار |
| `template_applications` | شركة + نشاط + قالب + إصدار |

التطبيق **نسخ** قابل للتعديل إلى النشاط (R2-01)؛ شركة واحدة قد تجمع صيدلية وهواتف. ترقية القالب تعرض الفروق ولا تمس ما عدّله التاجر.

| القالب | التتبع الافتراضي | خصوصيته |
|---|---|---|
| ملابس / أحذية / حقائب | بلا | سمات §4 (نطاق R4) |
| صيدلية | دفعة + صلاحية | علبة ← شريط ← حبة بسعر لكل وحدة؛ `min_shelf_days`؛ تنبيه 90/60/30 يوماً؛ GS1 |
| هواتف | سيريال (IMEI 1/2) | المستعمل والمجدد `specific` والجديد WAC (يغيّره التاجر قبل أول حركة)، ضمان من البيع، ربط الصيانة (`018`) بالقطعة |
| إلكترونيات | سيريال | ضمان |
| مستحضرات / أغذية | دفعة + صلاحية | وزن أو عدد |
| عام | بلا | — |

**ليس ضمن هذه الدفعة:** الوصفات الطبية، الأدوية المراقبة، التأمين، التنظيم الدوائي؛ لكل منها مواصفة منفصلة قبل الوعد بقالب صيدلية كامل.

### أنواع الحركة (قائمة واحدة في القاعدة؛ تغلق F40)
`opening, purchase_receipt, purchase_return, sale, sale_return, transfer_out, transfer_in, handover, courier_return, courier_delivery, count_adjust, damage, loss, production_out, production_in, repair_consume, repair_return`

**أُضيفت (R2-04B §9، R2-04C):** حركات `production_consume, production_output, coproduct, byproduct, custody`؛ أنواع مخازن `consignment_in, consignment_out, wip, customer_site, rental`؛ `catch_weight` ووحدة ثانية؛ وسياسة حجز «قبل الموعد بأيام».

### القيمة
- **وارد:** يضاف بسعر المستند + حصة Landed Cost بالقيمة (`DEC-04`).
- **صادر (WAC):** `round(value × qty ÷ on_hand)` بدقة عملة الشركة، وآخر قطعة تأخذ كل الباقي.
- **transit والفحص:** بلقطة السطر لا بالمتوسط؛ فمجموع القيمة = مجموع اللقطات المفتوحة دائماً.
- **مرتجع زبون:** بتكلفة سطر البيع الأصلي. **فائض جرد:** متوسط حالي، ثم تكلفة مرجعية مسجلة؛ وبلا أيهما **يُرفض** ويُطلب سعر.
- `DEC-09`: أصل المخزون = مجموع `value` لكل المخازن، ومنها transit والفحص والمتغيرات المعطلة.

### حالات لا تُترك
| الحالة | القاعدة |
|---|---|
| جرد أو تلف ينزل بالموجود تحت المحجوز | يُرفض `BELOW_RESERVED` بقائمة الحجوزات؛ يُحل بنقلها أو تحريرها **في الأمر نفسه** |
| جرد مجمّد | الحجز مسموح، والحركة المادية مرفوضة |
| جرد يسمح بالحركة | المتوقع = موجود اللقطة + مجموع الحركات بعد `seq_at_snapshot` حتى لحظة العدّ |
| مخزن به رصيد أو claim | لا تعطيل، ولا تغيير `home_branch` (R2-01) |
| متغير بحركة | يُعطّل ولا يُحذف؛ سماته ووحدته الأساسية لا تتغير |
| مرتجع زبون | إلى مخزن فحص؛ قبول فوري في POS بصلاحية منفصلة ونتيجة فحص مسجلة |

## 6. الحجوزات
### الكميات بلا تكرار
- `stock_claims`: ما يُحجز على الرف. `shipment_lines`: ما خرج `sent, delivered, returned, lost` (`delivered + returned + lost ≤ sent`). `reservation_lines`: المطلوب `qty_requested` ولقطة السعر فقط.
- محجوز ومسلَّم ومحرر وراجع (`SPEC §5`) **مشتقة**؛ وقيدها `delivered + released + returned ≤ reserved` مضمون بقيدي الجدولين. الانتظار = مطلوب بلا claim.
- الاستلام من المتجر: تسليم مباشر يستهلك claim بلا transit.

| الجدول | أعمدة جوهرية | قيود |
|---|---|---|
| `reservations` | `no, branch, customer, source, policy_id, hold/delivery/money/contact_status, confirm_by` | الحالات الأربع تكتبها دالة واحدة من الوقائع في المعاملة نفسها (للفهرس)، ويفحصها فحص الثوابت |
| `reservation_lines` | `variant, qty_requested, unit_price, discount, tax` | لا تعديل بعد التسليم للمندوب: إلغاء وإنشاء |
| `reservation_events` | `type, actor, reason, at` | إضافة فقط |
| `carts / cart_lines` | `token_hash, storefront, expires_at` | سلة المتجر |
| `shipments / shipment_lines` | `courier_partner, waybill, cod_due, transit_warehouse, cost_snapshot` | `UNIQUE (company, courier_partner, waybill)` |
| `delivery_attempts` | `result, reason, at` | السبب إلزامي للفشل؛ 3 محاولات افتراضياً |
| `courier_manifests` | `branch, courier_partner, signed_by` | كشف التسليم |
| `courier_events` | `partner, event_id, occurred_at, status` | `UNIQUE (company, partner, event_id)`؛ `applied, pending, rejected`؛ غير المرتب يبقى `pending` ولا يُرمى |
| `courier_remittances / remittance_lines` | `external_ref, shipment, collected, fee` | `UNIQUE (company, partner, external_ref, line_ref)`؛ ما يُسوّى لشحنة ≤ المستحق، تحت قفل الشحنة |
| `remittance_exceptions` | `short, over, duplicate, unknown_waybill` | لا تُغلق إلا بقرار وصلاحية |
| `customer_contacts` | `channel, result, at` | طابور الاتصال |
| `reservation_policies` | إصدارات: مهلة، عربون، محاولات، فتح الطرد، من يدفع | الحجز يشير إلى إصدار لا يتغير |

### الأوامر
| الأمر | المخزون | من ← إلى | الصلاحية |
|---|---|---|---|
| `reserve` | claim بالمتاح وإلا 409 ببدائل | — ← `held` / `waitlisted` باختيار صريح | `reservations.create` |
| `confirm` | — | `held → confirmed` | `.create` |
| `extend` | `expires_at` | — | `.extend` |
| `release / expire` | تحرير الباقي | ← `released / expired` | `.release` / مهمة |
| `reallocate` | تحرير وإنشاء في مخزن آخر معاً | ← `allocated` | `.release` + نطاق المخزنين |
| `swap_lot` | يبدّل دفعة claim بأخرى سليمة | — | `.handover` |
| `pack` | فحص باركود كل قطعة، وربط السيريال والدفعة | `unassigned → packed` | `.handover` |
| `handover` | يستهلك claim، ومن الرف إلى transit | `→ handed_over` | `.handover` |
| `deliver / deliver_partial` | transit ← بيع | `→ delivered / partial` | `.record_collection` |
| `record_attempt` | — | `→ failed_attempt / returning` | `.record_collection` |
| `receive_return` | transit ← فحص ← متاح / تالف / مطالبة | `→ returned_received` | `inventory.receive` |
| `record_remittance`, `resolve_exception` | — | مسار المال (R2-04) | `.settle` / `.write_off` |

**الإغلاق:** لا claim مفتوح، ولا قطعة في transit، والمال مسوّى، ولا استثناء مفتوح.
**المهلة:** عند انتهاء 24 ساعة **تنبيه** لا تحرير (`SPEC §10`)؛ والتحرير التلقائي باختيار المتجر. claim الزبون لا يسقط وحده؛ أما السلة فتسقط بـ `expires_at`.
**سلة منتهية لا تحجب آخر قطعة:** عند النقص يحرر `reserve` السلال المنتهية للمتغير تحت القفل ويعيد الفحص. المهمة الدورية للتنظيف فقط.
**المتجر العام:** المتاح = مجموع مخازنه. يفضَّل مخزن يكفي الطلب كله بالأولوية، والتقسيم مغلق افتراضياً.

## 7. الأقفال (تعديل على `§10` اعتمده المالك: Q6)
| المستوى | القفل | الفرق عن `§10` |
|---|---|---|
| L1 | رأس المستند `FOR UPDATE`، بترتيب نوع ثابت ثم المعرّف | كما هو |
| L2 | قفل المخزن بترتيب ثابت: **مشترك** للحركة والحجز، **حصري** لبدء الجرد واعتماده والتجميد ونقل الفرع | كان حصرياً لكل بيع |
| L3 | `stock_balances` ‏`FOR UPDATE` بترتيب `(warehouse, variant)`، ثم `lot_balances` بترتيب `lot`، ثم `serial_units` بالمعرّف | أُضيف التفصيل؛ لا يُقفل تفصيل قبل أصله |
| L4 | `stock_claims` بترتيب المعرّف | كان الأصل التجميعي؛ أُلغي لأن الإجمالي مشتق |
| L5 | إدراج الحركات | كما هو |
| L6 | القيد | كما هو |

- L2 = **`pg_advisory_xact_lock_shared` / الحصري** (محسوم بالقياس R2-05 §1: ‏`FOR SHARE` يجوّع الجرد 11 ثانية). المفتاح من (شركة، مخزن) ويُرتَّب بقيمته؛ التصادم يزيد التسلسل فقط.
- `READ COMMITTED`، و`lock_timeout` ‏2 ثانية ⇒ 409. إعادة المحاولة كما `§10.4` بالمفتاح نفسه.
- صف رصيد غير موجود: `INSERT … ON CONFLICT DO NOTHING` ثم قفل.
- لا نداء شبكة داخل المعاملة؛ واتساب والمندوب عبر outbox.
- **الثوابت:** فحص دوري ويومي، قراءة فقط، على دفعات: `on_hand/value/seq` = آخر حركة · `reserved = Σ open` · transit = سطور الشحن والتحويل المفتوحة · مجموع الدفعات وعدد القطع = الرصيد · الحالات = الوقائع. أي فرق **تنبيه وإيقاف كتابة على ذلك الرصيد**، لا تصحيح صامت.

## 8. الاستعلامات والفهارس
كلها تبدأ بـ `company_id`، والترقيم keyset، والحد 100.
| الشاشة | الفهرس | الطزاجة |
|---|---|---|
| باركود POS | `UNIQUE variant_barcodes (company, barcode)` ثم PK الرصيد | فوري |
| مصفوفة المقاسات | `product_variants (company, product, status)` + أرصدة المخزن بالـPK | فوري |
| بحث منتج | `(company, status, name, id)`؛ نص جزئي بـ trigram **إن أثبت القياس الحاجة** | فوري |
| أرصدة مخزن / تحت الحد | PK الرصيد (مسح بادئة المخزن بالصفحة)؛ لا فهرس على الكمية | فوري |
| رصيد منتج في كل المخازن | `stock_balances (company, variant, warehouse)` | فوري |
| بطاقة صنف | `UNIQUE (company, warehouse, variant, seq)` تنازلياً | فوري |
| claims رصيد، وسلال منتهية | `(company, warehouse, variant) WHERE open > 0` | فوري |
| تنظيف السلال | `(expires_at) WHERE open > 0 AND kind='cart'`، دفعات `SKIP LOCKED` (تنظيف لا حجز) | دقائق |
| دفعات متغير (FEFO) | `lots (company, variant, expiry_date, id)` + PK `lot_balances` | فوري |
| قرب انتهاء الصلاحية | `lots (company, expiry_date, id)` جزئي لذي الصلاحية | فوري |
| بحث IMEI/سيريال | `UNIQUE serial_identifiers (company, value)` | فوري |
| قطع مخزن | `serial_units (company, warehouse, variant, id) WHERE disposition='stock'` | فوري |
| من اشترى الدفعة | `movement_lots (company, lot_id, movement_id)` | فوري |
| لوحة الحجوزات (تبويب) | `(company, hold_status, confirm_by, id)` و`(company, delivery_status, id)`، جزئيان لغير المغلق | فوري |
| نطاق الفرع | `(company, branch, created_at, id)` | فوري |
| بحث هاتف / رقم / بوليصة | `customers (company, phone_normalized)` ← `reservations (company, customer, id)` · `UNIQUE (company, no)` · `UNIQUE` البوليصة | فوري |
| طابور الاتصال | `(company, confirm_by, id) WHERE hold_status='held'` | فوري |
| عند المندوب وعمره | `shipments (company, courier_partner, handed_at, id)` جزئي للمفتوح | فوري |
| استثناءات التوريد | `(company, status, id)` جزئي للمفتوح | فوري |
| مؤشرات | تجميع يومي مشتق، بوقت آخر تحديث ظاهر | حتى ساعة |

**الميزانية (أهداف غير مقاسة):** `reserve` ‏p95 ≤ 100ms بحجم L (`SPEC §8`)؛ بيع 10 بنود جزء المخزون ≤ 40ms؛ باركود ≤ 5ms.

## 9. ملاءمة الجداول (15؛ المجموع مع R2-01: ‏23 من 59)
| الجدول | الحكم |
|---|---|
| `product_variants` | توسعة: يخرج `stock_qty, cost_lyd, barcode, attributes_json` |
| `products`, `product_categories`, `product_recipes` | توسعة؛ `category` النصي يُلغى بعد الترحيل |
| `product_attributes` | استبدال بالسمات المعيارية |
| `inventory_items` | دمج: منتج `material` ومتغير بالمعرّف نفسه |
| `inventory_movements`, `variant_stock_movements` | دمج في `stock_movements`؛ القديم يُحفظ أرشيفاً للقراءة |
| `warehouse_stock_balances` | استبدال (بلا arc، قيمة لا متوسط) |
| `stock_transfers`, `stock_transfer_items` | توسعة (إرسال واستلام جزئي) |
| `inventory_audit_sessions`, `inventory_audit_lines` | توسعة؛ `stock_revision` يُلغى |
| `logistics_partners` | توسعة (شركة توصيل ومخزن transit) |
| `courier_settlements` | استبدال بالتوريد والاستثناءات |

## 10. الترحيل (dry-run في R4)
1. كل مادة ومتغير ومنتج بسيط ← متغير. تصادم معرّف أو SKU أو باركود بعد التطبيع ⇒ **تقرير يوقف الشركة**.
2. الرصيد الافتتاحي مستند `opening`. اختلاف `stock` و`qty` و`stock_qty` و`qty_on_hand` ⇒ لا يُختار أحدها: **جرد افتتاحي** يعتمده المالك.
3. التكلفة: متوسط المخزن، وإلا المرجعية؛ وبلا أيهما تُطلب. صفر لا يُفترض.
   الكل يُرحَّل بلا تتبع، ثم يُفعَّل لكل منتج بجرد (§5.1).
4. الطلبات المفتوحة من `bookings` (ومرآتها `orders` بلا ازدواج) ← حجوزات وclaims. ما يتجاوز الموجود (أثر F24) ← `waitlisted` في تقرير للتاجر.
5. بضاعة عند المندوب ← transit بشحنة مفتوحة.
6. المطابقة: كمية وقيمة لكل (مخزن، متغير)، وعدد الحجوزات وكمياتها = فرق صفر أو موثق.

## 11. ما يغلقه
F2 (مشغّل `019` لا يُحمل إلى المخطط الجديد) · F3 · F15 · F24 · F31 و F33 (تكلفة واحدة من الرصيد، والبيع يحفظ لقطتها) · F32 · F40 · F41.
معايير `§13`: ‏1–3 السمات · 4–5 SKU وباركود · 6 و13 الرصيد · 7 السعر والقيمة · 8 الصور · 9–10 POS والمرتجع (R6 فوق هذه الأوامر) · 11 المشتق · 12 `combo_key` · 14 ‏S1.

## 12. القبول (PostgreSQL حقيقي، R4)
كل `SPEC §8`، و`§13` ‏1–14، ثم:
1. 50 طلباً لآخر قطعة موزعة على POS ومتجر ويدوي وتحويل وحصة جهاز ⇒ واحد. 2. 200 بيع متزامن لأصناف مختلفة في مخزن واحد **لا تتسلسل** (مقارنة بقفل §10). 3. سلال متعددة البنود بترتيب معكوس ⇒ صفر deadlock. 4. سلة منتهية لم تُنظّف لا تمنع البيع. 5. تأكيد × انتهاء × تحرير. 6. جرد × بيع × تسليم، في السياستين، وبلا تجويع. 7. جرد تحت المحجوز ⇒ رفض ثم حل ذري. 8. 10,000 حركة عشوائية: القيمة لا تنجرف، والصفر كمية = صفر قيمة. 9. transit يعود لصفر بعد تسليم جزئي ورجوع وفقد. 10. حدث مندوب مكرر وغير مرتب. 11. توريد مكرر وناقص ومتزامن. 12. عكس مستند مرتين ⇒ رفض. 13. فشل مُدرَج بعد كل مستوى قفل ⇒ لا أثر. 14. إفساد متعمد لرصيد ⇒ يكشفه فحص الثوابت. 15. باركود بأرقام عربية = نفسه لاتينياً. 16. توليفة مكررة متزامنة ⇒ واحدة. 17. لا منفذ كتابة للأرصدة والحركات خارج الأوامر (فحص صلاحيات القاعدة). 18. نطاق R2-01 على كل أمر وقائمة. 19. هاتف غير موثق يتجاوز سقفه ⇒ رفض. 20. `EXPLAIN (ANALYZE, BUFFERS)` لكل صف في §8 بحجم L. 21. FEFO مع 20 بيعاً متزامناً على ثلاث دفعات: لا دفعة سالبة. 22. دفعة تنتهي بمنتصف الليل بتوقيت الشركة: البيع مرفوض بعدها مباشرة بلا مهمة. 23. IMEI واحد: بيع متزامن من كاشيرين ⇒ واحد، واستلامه مرتين ⇒ رفض. 24. بيع ← رجوع ← إعادة بيع لنفس القطعة بتاريخ كامل. 25. سحب دفعة أثناء بيعها. 26. مجموع الدفعات والقطع = الرصيد بعد 10,000 عملية عشوائية. 27. تفعيل التتبع مع بيع متزامن ⇒ ذري. 28. قالب جديد يُضاف ببذور فقط، ولا اسم قطاع في المنطق (فحص آلي). 29. شركة بلا تتبع: صفر صفوف تفصيل. 30. تعديل سياسة المتجر العام يسري على الطلب التالي ولا يمس حجوزات قائمة. 31. هاتفان مستعملان 800 و1200، بيع الأول بـ1000 ⇒ ربح 200، وقيمة الباقي 1200. 32. تغيير `valuation` أو `condition` بعد حركة ⇒ رفض.

## 13. قرارات المالك
| # | السؤال | التوصية | البديل |
|---|---|---|---|
| Q5 | دفعات وصلاحية وسيريال | **محسوم: الآن** (§5.1)، ولقوالب صيدليات وهواتف وغيرها (§5.2) | — |
| Q6 | **محسوم بالتوصية:** تعديل أقفال `§10` (L2 مشترك، وإلغاء L4 القديم)؟ | **نعم**، وترتيب الأقفال باقٍ؛ والصيغة تُحسم بالقياس | الإبقاء: مبيعات المخزن تتسلسل |
| Q7 | طلبات وهمية في المتجر العام | **محسوم:** تلقائي افتراضياً ويعدّله صاحب المتجر في `storefront_policies` بإصدار (`company.manage`): التفعيل، مهلة السلة 15 دقيقة، وحجزان مفتوحان لكل هاتف غير مؤكد، وما بعدهما طلب بلا حجز ينتظر اتصالاً. حد المنصة للطلبات لكل عنوان ثابت ولا يُطفأ | — |
| Q8 | **محسوم بالتوصية:** توزيع الوارد على المنتظرين؟ | **تنبيه للتاجر بالأقدم أولاً**، وتلقائي باختيار المتجر | تلقائي دائماً: يحجز لمن ربما اشترى من غيره |
| Q9 | **محسوم بالتوصية وضوابطها الثلاثة (§5.1):** هاتف مستعمل: تكلفة كل قطعة على حدة؟ | **نعم، لمنتج السيريال الذي يختاره التاجر فقط**؛ والبقية WAC (توسعة لـ`DEC-04` لا نقض) | WAC للكل: ربح الهاتف المستعمل غير صحيح لكل قطعة |

## 14. على الدفعات التالية
- R2-03: مفتاح التكرار والمستند والحركات في معاملة واحدة؛ outbox للتنبيهات.
- R2-04: خريطة نوع الحركة ← القيد؛ العربون وعهدة المندوب والتوريد؛ مجموع `value` = حساب المخزون؛ وعدّاد أرقام المستندات لا يصير نقطة اختناق.
- R2-05: قياس PK/تقسيم `stock_movements, stock_claims, reservation_events`، وقفل L2، و`fillfactor`.
