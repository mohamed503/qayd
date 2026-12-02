# R4-05: الدفعات والصلاحية والسيريال وIMEI (خطة للتنفيذ)

**الحالة:** خطة جاهزة للتنفيذ. المنفّذ Gemini بقواعد `R4-GEMINI-RULES.md`. تبدأ بعد قبول R4-4.
**الأساس:** `R2-02` §5.1 و§5.2 و§7 (L3: الرصيد ثم `lot_balances` بترتيب `lot` ثم `serial_units` بالمعرّف) و§8 و§12 (21–29، 31، 32)، وQ5 وQ9، و`R4-PLAN` G6.
**على جزأين، ولكل جزء commit:**
- **5A الدفعات والصلاحية:** `0032_lots.sql`، و`0033_lot_commands.sql`، والاختبار `tests/pg-v2/lots.test.mjs`.
- **5B السيريال وIMEI:** `0034_serials.sql`، و`0035_serial_commands.sql`، والاختبار `tests/pg-v2/serials.test.mjs`.

`test:pg2` كاملاً بعد كل جزء.

## 1. بكلام بسيط
- **صيدلية:** دواء له دفعات، ولكل دفعة رقم وتاريخ انتهاء. البيع يأخذ تلقائياً **الأقرب انتهاءً** (FEFO). الدفعة المنتهية أو المحظورة **لا تُباع أبداً**، ومخرجها تلف أو مرتجع للمورد. الانتهاء يسري عند منتصف الليل بتوقيت الشركة، **دون مهمة ليلية**: المقارنة تتم وقت الأمر.
- **هواتف:** لكل هاتف رقم IMEI أو اثنان. الهاتف المستعمل له **تكلفته هو**:
  - اشتريت هاتفين بـ800 و1200، وبعت الأول بـ1000، فالربح 200، وقيمة الباقي 1200.
  - البيع ثم الرجوع ثم إعادة البيع يمر على **سجل القطعة نفسه**.
- **متجر ملابس بلا تتبع:** لا يدفع صفاً واحداً إضافياً، ولا تتغير سرعته.

## 2. القاعدة الحاكمة
**صف `stock_balances` يبقى المجموع الحاكم ونقطة القفل الأولى:**
- مجموع `lot_balances.on_hand` = `on_hand`.
- مجموع `lot_balances.reserved` = `reserved`.
- عدد `serial_units` في المخزن = `on_hand`.

يفرض ذلك `CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED` على `stock_balances`، و`lot_balances`، و`serial_units`، بدالة `SECURITY DEFINER` (درس R4-1). **يخرج فوراً إذا كان المنتج بلا تتبع**، والفحص بقراءة أعلام المنتج.

## 3. الجزء 5A: الدفعات والصلاحية (0032، 0033)
### الجداول والتعديلات
| الجدول | الأعمدة | القيود |
|---|---|---|
| `products` (`ALTER`) | `track_lot, track_expiry, track_serial boolean DEFAULT false`، `valuation text DEFAULT 'wac' (wac, specific)`، `condition text DEFAULT 'new' (new, used, refurbished)`، `min_shelf_days smallint DEFAULT 0 (0..3650)` | `track_expiry ⇒ track_lot`. `specific ⇒ track_serial`. الخدمة بلا تتبع. **trigger:** `valuation` و`condition` لا يتغيران إذا وُجدت أي حركة لأي متغير للمنتج (§12-32). أعلام التتبع لا تتغير إلا بأمر `catalog.enable_tracking` (§5)، وتعطيلها غير مبني (فرق معلن) |
| `lots` | `company_id, id, variant_id, lot_no, expiry_date date?, manufactured_on date?, status (ok, blocked, recalled), status_reason, version, created_at, updated_at` | `lot_no` مطبّع: قص، وأرقام لاتينية، وحروف كبيرة. `UNIQUE (company, variant, lot_no)`. الصلاحية إلزامية إذا كان `track_expiry`. الرقم نفسه بصلاحية مختلفة ⇒ `invalid('expiry')`. `expiry_date` لا يتغير إلا بـ`lots.correct_expiry` (`guard_identity` + فحص داخل الأمر) |
| `lot_balances` | `PK (company, warehouse, variant, lot)`، `on_hand, reserved` | `0 ≤ reserved ≤ on_hand`. FK إلى `stock_balances` وإلى `lots`. نفس حارس `guard_stock_balance` في الروح: لا يتغير `on_hand` إلا مع حركة |
| `movement_lots` | `company_id, warehouse_id, variant_id, seq, lot_id, qty_delta` | `PK (company, warehouse, variant, seq, lot)`. FK إلى `stock_movements` وإلى `lots`. إدراج فقط (`forbid_delete`، وبلا UPDATE). فهرس `(company, lot_id, warehouse_id, variant_id, seq)` لـ«أين ذهبت الدفعة» |
| `claim_lots` | `company_id, claim_id, lot_id, qty, released, consumed` | المجموع = `qty` الـclaim. FK إلى `stock_claims` وإلى `lots` |

### `stock_apply` (`CREATE OR REPLACE` مرة أخرى، انسخ نسخة R4-4 كاملة وأضف)
- **لمتغير منتج `track_lot`:** يُقبل في السطر `lots: [{lot | lot_no, expiry?, qty}]` ومجموعه = `qty` السطر.
  - **الوارد:** `lot_no` الجديد يُنشئ صف `lots`. والموجود يُطابَق، وصلاحية مختلفة ⇒ 422.
  - **الصادر بلا `lots`:** **FEFO تلقائي** على الدفعات القابلة للبيع: `status='ok'`، و`expiry_date IS NULL OR expiry_date >= (now() AT TIME ZONE شركة.timezone)::date + min_shelf_days`، والمتاح = `on_hand − reserved` للدفعة. الترتيب `expiry_date NULLS LAST, lot_id`. النقص ⇒ 409 `NOT_AVAILABLE`.
  - **الصادر بدفعة صريحة:** منتهية أو محظورة، تُقبل فقط لأنواع `damage, loss, adjustment, count_adjust, purchase_return`. صالحة لكنها ليست أول FEFO لنوع `sale` تحتاج `stock.lot_override`.
  - تُقفل `lot_balances` بعد أرصدتها بترتيب `lot`، وتُكتب `movement_lots`.
- **تفصيل `stock_apply` يُعاد في نتيجته** (`lots` لكل سطر)، ليستعمله الإرسال ثم الاستلام: الاستلام من العبور يأخذ دفعات الإرسال نفسها.
- **المتغير بلا تتبع:** لا تغيير في المسار ولا استعلام إضافي سوى قراءة أعلام المنتج المقروءة أصلاً في الحلقة.

### claims والحجز (`claims_add`، `claims_close`: `CREATE OR REPLACE` بالتوقيع نفسه)
- claim لمتغير `track_lot` يوزَّع FEFO على `claim_lots` ويزيد `lot_balances.reserved`. التحرير والاستهلاك ينقصانها بالتناسب المسجل.
- استهلاك claim التحويل في `transfers.dispatch` يمرر دفعات claim نفسها إلى `stock_apply` صراحة.

### الأوامر (0033)
| الأمر | الصلاحية | المحتوى |
|---|---|---|
| `lots.block` | `inventory.adjust` على مستوى الشركة (`require` بلا مخزن) | `{lot, reason}`: من `ok` إلى `blocked`. البيع والحجز الجديد يرفضانها فوراً |
| `lots.recall` | كذلك | `{lot, reason}`: من `ok` أو `blocked` إلى `recalled`. القراءة `lot_trace` تعرض أين بقي منها |
| `lots.correct_expiry` | كذلك، مع سبب | صلاحية جديدة وحدث بالقديمة والجديدة |
| `reservations.swap_lot` | `reservations.handover` على فرع الحجز | `{reservation, line, lot}`: يبدّل دفعة claim بأخرى سليمة ذرياً. الأقفال: الرصيد ثم الدفعتان بترتيب `lot` |
| `catalog.enable_tracking` | `catalog.manage` + `inventory.adjust` على **كل** مخزن فيه رصيد للمنتج | **§5 أدناه** |
| `substitutions.create_group`، `.add`، `.remove` | `catalog.manage` | C19: مجموعة بدائل (`substitution_groups`، `substitution_members(company, group, product)`). منتج في مجموعة واحدة. لا منطق بيع الآن |

القراءات:
- `GET /lots?variant=&after=`: الدفعات مع موجودها في المخازن التي يراها المستخدم.
- `GET /lots/{lot}/trace`: الأرصدة الباقية لكل مخزن، وحركاتها بالمستند والنوع والكمية. «من اشترى» يأتي مع البيع في R6.
- `GET /lots-expiring?days=30&after=`: بفهرس `lots (company, expiry_date, id) WHERE expiry_date IS NOT NULL`.

### القوالب (بيانات لا كود، §5.2)
- جدول منصة `template_tracking (template_key, version, track_lot, track_expiry, track_serial, valuation, min_shelf_days)`، ببذور:
  - صيدلية: دفعة + صلاحية، و`min_shelf_days=30`.
  - مستحضرات: دفعة + صلاحية.
  - أغذية: دفعة + صلاحية.
  - هواتف وإلكترونيات: سيريال، WAC.
- بذور `sector_templates` و`template_attributes` للقوالب الخمسة، مثل: صيدلية (التركيز، الشكل، العبوة)، وهواتف (السعة، اللون، الذاكرة).
- `catalog.create_product` (`CREATE OR REPLACE` لدالة `do_`): يقبل `tracking` اختيارياً. الغائب يُؤخذ من آخر قالب طُبّق على نشاط المنتج، وإلا لا تتبع.
- **فحص آلي (§12-28):** لا يظهر أي اسم قطاع (`pharmacy`، `phones`، …) في أي `do_*` أو `stock_*`. اختبار يقرأ `pg_proc.prosrc`.
- وحدات «علبة، شريط، حبة» تُضاف لكل منتج بـ`catalog.add_unit` الموجود. **لا** `template_units` (فرق معلن، لأن المعامل يختلف لكل دواء).

## 4. الجزء 5B: السيريال وIMEI (0034، 0035)
| الجدول | الأعمدة | القيود |
|---|---|---|
| `serial_units` | `company_id, id, variant_id, lot_id?, warehouse_id?, disposition (stock, sold, lost, scrapped, supplier), unit_cost numeric(14,3)?, version, created_at, updated_at` | `(warehouse_id IS NOT NULL) = (disposition = 'stock')`. `unit_cost` إلزامي إذا كان المنتج `specific`. فهرس `(company, warehouse, variant, id) WHERE disposition='stock'` |
| `serial_identifiers` | `company_id, unit_id, kind (sn, imei1, imei2), value` | `UNIQUE (company, value)` بعد التطبيع: قص، وأرقام لاتينية، وبلا مسافات أو شرطات. قيمة واحدة لكل نوع لكل قطعة |
| `movement_serials` | `company_id, warehouse_id, variant_id, seq, unit_id` | إدراج فقط. فهرس `(company, unit_id, …)` لتاريخ القطعة |
| `claim_serials` | `company_id, claim_id, unit_id` | **القطعة في claim مفتوح واحد فقط**: `UNIQUE (company, unit_id)` لصفوف الـclaims المفتوحة. يُحذف الصف عند التحرير أو الاستهلاك (استثناء معلن من «لا حذف»)، أو يُستعمل عمود `open boolean` مع فهرس جزئي فريد، وهو **المفضّل** |

- **`app_private.imei_ok(text)`:** 15 رقماً وLuhn. الفشل ⇒ `invalid('imei')`، إلا مع `imei_override: true` وسبب وصلاحية `stock.lot_override` (فرق معلن: لا مفتاح صلاحية جديد).
- **`stock_apply` (`CREATE OR REPLACE` ثالث):** لمتغير `track_serial`، الكمية عدد صحيح، ويُقبل `serials: [...]` وعدده = |qty|. **بلا `serials` يُرفض `invalid('serials')`** لكل اتجاه، لأن البيع بلا مسح مرفوض.
  - **الوارد:** `{sn?, imei1?, imei2?, unit_cost?}`. قيمة جديدة تُنشئ قطعة. قيمة لقطعة موجودة `disposition<>'stock'` تعيدها إلى المخزن (رجوع أو إعادة شراء). قطعة موجودة في المخزن ⇒ 409 `SERIAL_IN_STOCK`، أي استلام مرتين.
  - **الصادر:** معرّف قطعة أو قيمة. يجب أن تكون في المخزن نفسه و`stock`، وإلا 409 `SERIAL_NOT_IN_STOCK`. تُقفل `serial_units` بترتيب المعرّف بعد الأرصدة والدفعات. `disposition` بحسب النوع: `sale` إلى `sold`، و`loss` إلى `lost`، و`damage` إلى `scrapped`، و`purchase_return` إلى `supplier`، والتحويل يغيّر `warehouse_id` فقط.
  - **`specific`:** قيمة الصادر = Σ `unit_cost` للقطع بالضبط، لا المتوسط. وقيمة الوارد = Σ `unit_cost` إلزامية. **WAC:** كالعادة، و`unit_cost` فارغ.
  - **GS1:** `app_private.gs1_parse(text)` تقرأ AI ‏`01, 10, 17, 21` بفاصل GS (`\x1d`) أو بأقواس `(01)…`. سطر `stock.open` يقبل `gs1` بدل الحقول، و`01` يجب أن يطابق باركوداً للمتغير.
- القراءات:
  - `GET /serial-lookup?value=`: القطعة ومعرّفاتها وحالتها ومخزنها، لمن يملك `inventory.view` على مخزنها أو `pos.sell`.
  - `GET /serials/{unit}/history`: حركاتها بالترتيب.
  - `GET /serials?warehouse=&variant=&after=`.

## 5. `catalog.enable_tracking` (§5.1، §12-27)
`{product, track_lot?, track_expiry?, track_serial?, valuation?, warehouses: [{warehouse, lines: [{variant, lots?: [{lot_no, expiry?, qty}], serials?: [...]}]}]}`

1. قفل صف المنتج (L1)، ثم **L2 حصري** على كل مخزن فيه رصيد لأي متغير للمنتج، بترتيب المفتاح، ثم الأرصدة.
2. **claims مفتوحة على المنتج** ⇒ 409 `OPEN_CLAIMS`، ويُحرَّر الحجز أولاً.
3. التفصيل المرسل يجب أن يساوي `on_hand` لكل (مخزن، متغير) فيه رصيد بالضبط، **ولكل** مخزن، وإلا 409 `COUNT_MISMATCH`.
4. تُكتب الأعلام والتفصيل (`lot_balances` و`serial_units`) ذرياً، **بلا حركة كمية**، ولا تُكتب `movement_lots` ولا `movement_serials`. التفصيل الافتتاحي يُحفظ في حدث تدقيق كامل.
5. منتج `specific` يحتاج `unit_cost` لكل قطعة، ومجموعها = `value` الرصيد بالضبط، وإلا `invalid('unit_cost')`.

## 6. الفحص (`worker_check_stock`)
`CREATE OR REPLACE`، ويُضاف ثابتان: مجموع الدفعات = الرصيد (`on_hand` و`reserved`)، وعدد القطع = الرصيد. يحتاج `ops_read` على `lot_balances` و`serial_units`: **فرق يُذكر**.

## 7. الاختبارات
**5A (`lots.test.mjs`):**

| # | الاختبار | المرجع |
|---|---|---|
| L1 | وارد بدفعتين، ثم صادر بلا تحديد ⇒ FEFO (الأقرب أولاً)، و`movement_lots` صحيحة | |
| L2 | **20 صادراً متزامناً على 3 دفعات:** لا دفعة سالبة، والمجموع = الرصيد | §12-21 |
| L3 | **منتصف الليل:** شركة بتوقيت `Africa/Tripoli`، ودفعة صلاحيتها اليوم المحلي. صادر `sale` قبل منتصف الليل ينجح، وبعد منتصف الليل يُرفض **بلا مهمة** (تحكم بـ`now()` عبر جلسة الاختبار، أو بتاريخ صلاحية = أمس واليوم) | §12-22 |
| L4 | `min_shelf_days=30`: دفعة تنتهي بعد 20 يوماً لا تُباع ولا تُحجز، لكن تُتلف بتحديد صريح | §5.1 |
| L5 | **سحب دفعة أثناء بيعها:** `lots.recall` متزامن مع 10 صادرات: كل صادر بعد الحظر يأخذ دفعة أخرى أو يُرفض، ولا صادر من المسحوبة بعد التزام الحظر | §12-25 |
| L6 | حجز لمنتج بدفعات ⇒ `claim_lots` بـFEFO. `swap_lot` ذري. التحرير ينقص `lot_balances.reserved` | |
| L7 | تحويل منتج بدفعات: الإرسال والاستلام بالدفعات نفسها، والعبور صفر في الدفعات أيضاً | |
| L8 | `catalog.enable_tracking` مع **بيع متزامن**: ذري، إما ينجح التفعيل بتفصيل يطابق، أو 409 `COUNT_MISMATCH` بلا أثر | §12-27 |
| L9 | **10,000 عملية عشوائية** (وارد، صادر، حجز، تحرير، تحويل) ثم: مجموع الدفعات = الرصيد لكل صف، والقيمة لا تنجرف | §12-26 |
| L10 | **شركة بلا تتبع:** بعد سيناريو R4-2 كاملاً يكون صفر صف في `lots` و`lot_balances` و`movement_lots` و`claim_lots` و`serial_*` | §12-29 |
| L11 | القالب: إضافة قالب جديد ببذور فقط تعمل، وفحص `prosrc` لا يجد أسماء القطاعات | §12-28 |
| L12 | `valuation` أو `condition` بعد حركة ⇒ رفض. وصلاحية مختلفة للرقم نفسه ⇒ 422 | §12-32 |

**5B (`serials.test.mjs`):**

| # | الاختبار | المرجع |
|---|---|---|
| N1 | IMEI بـLuhn خاطئ ⇒ 422، والتجاوز بصلاحية وسبب. هاتف بـIMEI مزدوج: القيمتان فريدتان | |
| N2 | **IMEI واحد من كاشيرين متزامنين** ⇒ واحد ينجح، والآخر 409. واستلامه مرتين ⇒ 409 | §12-23 |
| N3 | بيع ← رجوع ← إعادة بيع لنفس القطعة: سجل واحد، و`history` يُظهر الحركات الثلاث | §12-24 |
| N4 | **هاتفان مستعملان `specific` بـ800 و1200:** صادر الأول قيمته −800 بالضبط، والرصيد الباقي 1200 | §12-31 |
| N5 | WAC بسيريال: القيمة بالمتوسط، والسيريال تفصيل فقط | |
| N6 | صادر بلا `serials` ⇒ 422. قطعة من مخزن آخر ⇒ 409. قطعة في claim مفتوح لا تدخل claim ثانياً | |
| N7 | GS1 بفاصل GS وبأقواس: يملأ الرقم والصلاحية والسيريال | |
| N8 | فحص الثوابت يكشف عدد قطع لا يساوي الرصيد، ومجموع دفعات فاسداً | §7 |

## 8. الطفرات (12–16 لكل جزء)
- FEFO معكوس.
- المنتهي قابل للبيع.
- مقارنة الصلاحية بـUTC لا بتوقيت الشركة.
- `min_shelf_days` مُهمل.
- المحظور قابل للبيع.
- `claim_lots` لا ينقص عند التحرير.
- الاستلام من العبور بغير دفعات الإرسال.
- الـtrigger المؤجل معطّل.
- `enable_tracking` بلا قفل حصري.
- `specific` بالمتوسط.
- القطعة تُستلم مرتين.
- الصادر بلا قفل `serial_units`.
- Luhn لا يُفحص.
- `valuation` قابل للتغيير بعد حركة.
- الفحص بلا ثابت الدفعات.

## 9. القبول
`test:pg2` برمز 0 بعد كل جزء. الطفرات مكشوفة. `perf:stock`: **جزء المخزون في بيع 10 بنود بلا تتبع لا ينحدر أكثر من 20%** عن R4-4، وبدفعات p95 ≤ 40ms. الملفات الممنوعة و0001–0031 بلا تغيير. commit لكل جزء.

## 10. نتائج التنفيذ — الجزء 5A (الدفعات والصلاحية)
| الأمر | النتيجة |
|---|---|
| `test:pg2` | رمز 0 · **211/211** · بلا skip · حذف 10 أدوار وبقي 0 (199 سابقة + L1–L12) · نحو 5 دقائق |
| `perf:stock` | جزء المخزون 10 بنود بلا تتبع **p95 ‏5.30ms** (انحدار +0.4% عن R4-4، ≤20%) · الحجز **p95 ‏14.34ms** (≤100) · إرسال تحويل 10 سطور **p95 ‏36.40ms** (≤60) |
| فرق الملفات الممنوعة و0001–0031 | فارغ |

**الطفرات (5A):** 12 على نسخ مؤقتة (`PGV2_MIGRATIONS`)، **12/12 مكشوفة**: FEFO معكوس، المنتهي قابل للبيع، مقارنة الصلاحية بـUTC لا بتوقيت الشركة، `min_shelf_days` مهمل، المحظور قابل للبيع، `claim_lots` لا ينقص عند التحرير، الاستلام من العبور بغير دفعات الإرسال، تعطيل الـtrigger المؤجل، `enable_tracking` بقفل مشترك، تعديل `valuation/condition` بعد حركة، فحص الثوابت بلا ثابت الدفعات، قبول صلاحية مختلفة لرقم الدفعة نفسه.

### عيوب كشفها الاختبار وأُصلحت
1. `MAX_DEPTH = 5` في `server/v2/http/security.js` رفض هيكل الدفعات المتداخل في `stock.open` (عمق 6) و`catalog.enable_tracking` (عمق 8)؛ رُفع إلى `8` مع تحديث اختبار `S33` في `http.test.mjs` ليختبر عمق 9.
2. `record_company_event` تعيد `void` وتضع معرّف الحدث في `app.op_event`؛ أُصلحت قراءته في `lots.correct_expiry` و`catalog.enable_tracking`.

### فروق عن الخطة (5A)
1. **`qayd_ops` اتسع (مذكور في §6 + امتداد التحرير التلقائي):** `SELECT`/`UPDATE(reserved)` على `lot_balances` و`SELECT`/`UPDATE(released)` على `claim_lots` (لتشغيل `claims_close` من `worker_expire_reservations`)، و`SELECT` بأعمدة محددة فقط على `products (company_id, id, track_lot, track_serial)` و`product_variants (company_id, id, product_id)` لفحص ثابت الدفعات في `worker_check_stock`.
2. **عمود `dispatched_lots jsonb` على `stock_transfer_lines`:** لحفظ دفعات الإرسال واستلامها بالدفعات نفسها من العبور.
3. **`MAX_DEPTH = 8`** في `server/v2/http/security.js`.
4. **عقود عُدّلت:** `commands.test.mjs` C1 (+8 أوامر)، `company.test.mjs` P25 (`{lot}`), `reads.test.mjs` P27/P28/P36 (32 قراءة و`{lot}`), `rls.test.mjs` T4/T5 (+7 جداول + `ops_read`), `roles.test.mjs` T3 (`check_stock_tracking` في `HELPERS`) وT20 (+4 جداول لـ`qayd_ops`), `structure.test.mjs` T7 (177 مفتاحاً و93 متقاطعاً)، `http.test.mjs` S33 (عمق 9).

## 11. نتائج التنفيذ — الجزء 5B (السيريال وIMEI)
| الأمر | النتيجة |
|---|---|
| `test:pg2` | رمز 0 · **219/219** · بلا skip · حذف 10 أدوار وبقي 0 (211 سابقة + N1–N8) · نحو 5 دقائق |
| `perf:stock` | جزء المخزون 10 بنود بلا تتبع **p95 ‏5.69ms** (+7.8% عن R4-4، ≤20%) · الحجز **p95 ‏14.54ms** (≤100) · إرسال تحويل 10 سطور **p95 ‏36.69ms** (≤60) |
| فرق الملفات الممنوعة و0001–0033 | فارغ |

**الطفرات (5B):** 12 على نسخ مؤقتة (`PGV2_MIGRATIONS`)، **12/12 مكشوفة**: `specific` بالمتوسط، استلام القطعة مرتين، إهمال فحص Luhn، تجاوز IMEI بلا صلاحية `stock.lot_override`، صادر لقطعة في مخزن آخر، صادر بلا `serials`، فحص الثوابت بلا ثابت عدد القطع، تعطيل الـtrigger المؤجل على `serial_units`، إهمال مطابقة GTIN في GS1، إزالة تفرد `claim_serials_one_open`، بقاء `disposition` خاطئاً عند البيع، إزالة تفرد `serial_identifiers(company_id, value)`.

### فروق عن الخطة (5B)
1. **`qayd_ops` اتسع (مذكور في §6 + امتداد التحرير):** `SELECT` على `serial_units` لفحص الثوابت، و`SELECT`/`UPDATE(open)` على `claim_serials` لإغلاقها من `claims_close`.
2. **`claim_serials`:** استُعمل الخيار المفضّل في الخطة (عمود `open boolean` مع فهرس جزئي فريد `claim_serials_one_open`، بلا حذف صفوف).
3. **عقود عُدّلت:** `company.test.mjs` P25 (`{unit}`), `reads.test.mjs` P27/P28/P36 (35 قراءة و`{unit}`), `rls.test.mjs` T4/T5 (+4 جداول), `roles.test.mjs` T20 (+جدولان لـ`qayd_ops`), `structure.test.mjs` T7 (186 مفتاحاً و101 متقاطعاً).

### لم يثبت (R4-5 كاملاً)
تفعيل `track_serial` على رصيد قائم داخل `catalog.enable_tracking` بـ`serials` · قياس `perf:stock` بمنتجات متتبعة بالدفعات بشكل منفصل · الشاشات · `test:browser` و`npm test`.
