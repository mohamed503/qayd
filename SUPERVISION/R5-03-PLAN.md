# R5-03 — المخزون إلى الأستاذ (خطة للتنفيذ)

**الحالة:** خطة كتبها Claude، ينفّذها Gemini بعد قبول R5-2 وإذن المالك.
**الأساس:** `R5-PLAN.md` (R5-3، G2، §6 A-3، §10) · `R2-04` §5 (صفوف المخزون)، §6 (`DEC-09`) · `R4-02..R4-07-PLAN.md` (مستندات المخزون) · `R5-02-PLAN.md` (`ledger_post`، `ledger_reverse`، `warehouse_id`).
**الترحيل:** `0043_stock_posting.sql` (واحد يكفي؛ إن احتجت ثانياً فاكتب السبب). **الاختبار:** `tests/pg-v2/stockpost.test.mjs` (لا تسمِّه بما يبدأ بـ`stock` إن وُجد ملف بهذه البداية؛ افحص `ls tests/pg-v2` أولاً، و`stockpost` اسم مقترح).

## 1. بكلام بسيط
اليوم في v2: تلف قطعة ينقص المخزون ولا يمس الحسابات. بعد R5-3: كل حركة مخزون لها قيمة تكتب قيدها **في المعاملة نفسها**. إن فشل القيد (مثلاً لا حساب للمخزون) فلا تحدث الحركة أصلاً.
والنتيجة الأهم (`DEC-09`): **قيمة المخزون في كل مخزن = رصيد حسابه في الدفتر، دائماً.**

## 2. التصميم: نقطة ربط واحدة
أوامر R4 كثيرة، وبعضها أُعيد تعريفه في 0033 و0037 و0038. نسخ كل معالج وتعديله خطر. لذلك **لا نعدّل المعالجات**:
- كل مستند مخزون يُدرج رأسه في `stock_documents` **آخر** معالجه، بعد كل `stock_apply` وبعد رقمه.
- نضع **قادحاً واحداً AFTER INSERT** (غير مؤجل) على `stock_documents` ينادي `app_private.post_stock_document(NEW)`.
- عند إدراج الرأس تكون كل حركات المستند موجودة، والرقم محجوز. فيأتي عدّاد القيد بعد عدّاد المستند، كما تشترط `R5-02` §3.5 الخطوة 11.
- خطأ في القادح يُفشل الأمر كله: ذرية بلا كود إضافي.

**تحقق أولاً (واكتب النتيجة):** أن كل معالج يستدعي `stock_apply` يدرج رأس `stock_documents` بعد آخر `stock_apply` له في المعاملة. اقرأ **آخر** تعريف لكل معالج (`grep` على آخر `CREATE OR REPLACE`). معالج يخالف ذلك ⇒ توقف واكتب.

## 3. الجداول والبذور (0043)
### 3.1 `stock_posting_rules` (منصة: من نوع مستند المخزون إلى الحدث)
| العمود | المعنى |
|---|---|
| `stock_type` | FK إلى `stock_movement_types` |
| `direction` | `gain` (قيمة تدخل)، `loss` (قيمة تخرج)، `move` (من مخزن إلى آخر) |
| `event_key` | FK إلى `accounting_event_types` |
| `from_role, to_role` | FK إلى `posting_roles`؛ لـ`move` فقط (`from_role` للمخزن الذي نقص، و`to_role` للذي زاد) |
| PK | `(stock_type, direction)` |

البذور:

| `stock_type` | `direction` | الحدث | الأدوار |
|---|---|---|---|
| `opening` | gain | `stock_opening` | — |
| `adjustment` | gain / loss | `stock_gain` / `stock_loss` | — |
| `count_adjust` | gain / loss | `stock_gain` / `stock_loss` | — |
| `damage` | loss | `stock_loss` | — |
| `loss` | loss | `stock_loss` | — |
| `transfer_dispatch` | move | `stock_transfer_out` | from `inventory`، to `inventory_transit` |
| `transfer_receive` | move | `stock_transfer_in` | from `inventory_transit`، to `inventory` |

- لـ`gain` و`loss` الدور الذي يحمل المخزن هو `inventory` دائماً، فيُقرأ من سطور القاعدة الذي `control_kind` حسابه `inventory`. **لا اسم دور حرفي في الدالة**: خذه من الجدول أو من القاعدة.
- **أنواع R6** (`sale`، `sale_return`، `purchase_receipt`، `purchase_return`، `handover`، `courier_return`) **بلا صف هنا**: R6 يرحّلها بنفسه، لأن قيد البيع يحتاج الإيراد لا التكلفة وحدها. القادح لا يفعل شيئاً لنوع بلا صف ولا لمستند قيمته صفر.
- تأكد أن `count_adjust` نوع موجود في `stock_movement_types` (يُستعمل في 0031 و0038)، وأضف أي نوع آخر تجده في `stock_apply` بلا صف هنا إلى قائمة «ما لم يثبت» مع سببه.

### 3.2 `template_kind_accounts` (منصة: حساب الدور بحسب نوع المخزن)
`(template_key, version, role, warehouse_kind, code)`؛ PK `(template_key, version, role, warehouse_kind)`؛ FK إلى `template_accounts` و`posting_roles`.
بذرة واحدة: `('general', 1, 'inventory', 'transit', '1121')`.
**السبب:** مخزن العبور (`kind='transit'`) قيمته في 1121. فقد من مخزن العبور يرحَّل بدور `inventory` (قاعدة `stock_loss`)، فيجب أن يُشتق له 1121 لا 1120. وإلا لا يتطابق المخزن مع حسابه.
- `apply_accounting_template` (CREATE OR REPLACE): بعد الاشتقاق الافتراضي، أدرج صف `account_determination` لكل صف هنا (`warehouse_kind` معبأ، `valid_from = '2000-01-01'`).
- **استكمال الشركات الموجودة** في الترحيل نفسه بكتلة `DO` تقرأ الجدول (بيانات لا كود).

### 3.3 أحداث التخفيض (A-3)
- حدثان منصة: `inventory_writedown` (تخفيض إلى صافي القيمة القابلة للتحقق) و`inventory_writedown_reversal` (عكسه)، كل منهما بمصدر مبلغ واحد `amount`.
- قواعد القالب العام v1:

  | الحدث | السطر 1 | السطر 2 |
  |---|---|---|
  | `inventory_writedown` | م `inventory_writedown` | د `inventory_nrv_allowance` |
  | `inventory_writedown_reversal` | م `inventory_nrv_allowance` | د `inventory_writedown` |

- أضفها **قبل** كتلة البرهان (أو كرّر البرهان في هذا الترحيل): كل قاعدة قالب متوازنة، ولكل دور حساب.

### 3.4 `inventory_writedowns` (شركة)
| العمود | قيود |
|---|---|
| `company_id, id` | PK |
| `warehouse_id, variant_id` | FK إلى المخزن والمتغير |
| `kind` | `writedown` أو `reversal` |
| `amount` | `numeric(18,3) > 0` |
| `entry_id` | FK إلى `journal_entries` |
| `reason` | 3..300 |
| `actor_id, operation_id, created_at` | |

إدراج فقط (`forbid_update`، `forbid_delete`). فهرس `(company_id, warehouse_id, variant_id)`.
**صافي التخفيض** لمتغير في مخزن = Σ `writedown` − Σ `reversal`.

## 4. الدالة `app_private.post_stock_document(d app.stock_documents)`
تُنادى من القادح. الخطوات:
1. **مستند عكس** (`d.reverses_id` غير فارغ): لكل قيد مصدره المستند الأصلي (`source_type='stock_document'`, `source_id = d.reverses_id`)، `ledger_reverse(d.operation_id, القيد, تاريخ d, d.reason, 'stock_document', d.id)`. ثم انتهِ.
2. النوع بلا صف في `stock_posting_rules` ⇒ انتهِ.
3. اجمع حركات المستند من `stock_movements` (`document_id = d.id`) **لكل مخزن**: Σ `value_delta` الموجبة، وΣ السالبة.
4. **`gain` و`loss`:** لكل مخزن له قيمة في الاتجاه: `ledger_post(d.operation_id, الحدث, 'stock_document', d.id, التاريخ, فرع المستند, {"amount": القيمة}, '{}', {"warehouses": {<دور المخزون>: <المخزن>}})`. مستند تسوية فيه زيادة ونقص في مخزن واحد ⇒ قيدان (زيادة ونقص)، لا صافي.
5. **`move`:** المخزن الذي نقص (Σ سالب) والمخزن الذي زاد (Σ موجب). القيمتان متساويتان بالضبط، وإلا QDSTA `STOCK_VALUE_MISMATCH`. قيد واحد بالمبلغ، و`warehouses = {from_role: الناقص, to_role: الزائد}`. أكثر من مخزن في أي جهة ⇒ قيد لكل زوج بترتيب معرّف المخزن، واكتب ذلك في النتائج.
6. **التاريخ:** `(d.occurred_at AT TIME ZONE <منطقة الشركة>)::date`. **الفرع:** `d.branch_id`.
7. **السياق:** النشاط والتصنيف لا يُمرران الآن (المستند متعدد الأصناف). اكتب ذلك في الفروق: اشتقاق حساب المخزون بالتصنيف يأتي مع R6 إن احتيج.

**ترتيب الأقفال ثابت:** المعالج أخذ أقفال المخزون ثم رقم المستند، والقادح يأخذ قفل الفترة ثم رقم القيد. وقفل الفترة المشترك بعد أقفال المخزون (`R5-PLAN` §4).
**الفترة المقفلة:** مستند مخزون بتاريخ فترة مقفلة ⇒ 409 `PERIOD_CLOSED`، ولا حركة.

## 5. الأوامر الجديدة
| الأمر | الصلاحية والنطاق | الحمولة | القيد |
|---|---|---|---|
| `stock.writedown` | `inventory.adjust` على المخزن | `warehouse, variant, amount, reason` | `amount ≤` قيمة المتغير في المخزن − صافي تخفيضه، وإلا `invalid('amount')`. حدث `inventory_writedown` بـ`warehouses` فارغ (الحسابان ليسا مراقبة) |
| `stock.writedown_reverse` | `inventory.adjust` على المخزن | `warehouse, variant, amount, reason` | `amount ≤` صافي التخفيض، وإلا QDSTA `WRITEDOWN_EXCEEDED`. حدث `inventory_writedown_reversal` |

- الاثنان `requires_reason`، وخطر `high`.
- مصدر القيد `source_type='inventory_writedown'`، و`source_id` صف الجدول.
- قفل صف الرصيد (`stock_balances` للزوج) `FOR UPDATE` قبل الحساب، كي لا يتسابق تخفيضان.
- **تحرير المخصص عند بيع القطعة أو تلفها** (IAS 2) **ليس هنا**: R6 يحرره عند البيع، واكتب ذلك في «ما لم يثبت». حتى ذلك الحين يبقى المخصص قائماً حتى يُعكس يدوياً.

## 6. القيود الذهبية
متغير واحد، متوسط التكلفة 12.000. المخزن W1 من نوع `sales` في B1، وW2 `sales` في B2، وWT `transit`.

| # | العملية | القيود المتوقعة (الحساب: المبلغ، والمخزن) |
|---|---|---|
| S1 | `stock.open` 10 قطع بـ12 في W1 | 1120: +120 (W1) · 3120: −120 |
| S2 | `stock.adjust` في W1: +2 بتكلفة 12، و−1 | قيد 1: 1120 +24 (W1) · 4120 −24؛ قيد 2: 5110 +12 · 1120 −12 (W1) |
| S3 | `stock.dispose` قطعة من W1 | 5110 +12 · 1120 −12 (W1) |
| S4 | تحويل 5 من W1 إلى W2: إرسال، ثم استلام 4 وفقد 1 | الإرسال: 1121 +60 (WT) · 1120 −60 (W1)؛ الاستلام: 1120 +48 (W2) · 1121 −48 (WT)؛ الفقد: 5110 +12 · 1121 −12 (WT). **رصيد 1121 لـWT = 0** |
| S5 | جرد W1 يعتمد +1 و−2 (متغيران) | قيد زيادة 1120 +12 · 4120 −12، وقيد نقص 5110 +24 · 1120 −24 (بقيم الحركات الفعلية) |
| S6 | `stock.reverse` لـS3 | 1120 +12 (W1) · 5110 −12؛ `reverses_id` = قيد S3، والمصدر مستند العكس |
| S7 | `stock.writedown` 10 على المتغير في W1، ثم `writedown_reverse` 4، ثم 7 | 5103 +10 · 1122 −10؛ ثم 1122 +4 · 5103 −4؛ ثم 409 (الصافي 6) |

**القيم الفعلية من الحركات:** الاختبار يقارن مبلغ القيد بـΣ `value_delta` للمستند، **و**بالرقم الذهبي أعلاه.

## 7. الاختبارات
| # | الاختبار |
|---|---|
| P1 | S1–S7 بأرقامها |
| P2 | **الذرية:** إلغاء اشتقاق `inventory` الافتراضي (بـ`su`، في شركة مستقلة) ⇒ `stock.open` يرفض بـ`NO_ACCOUNT_FOR_ROLE`، ولا حركة ولا رصيد ولا مستند ولا قيد |
| P3 | **الفترة:** فترة اليوم `closed` (بـ`su`) ⇒ `stock.adjust` يرفض 409 ولا حركة |
| P4 | **ثابت `DEC-09` بعد 10,000 حركة عشوائية** (افتتاح، تسوية، تلف، تحويل كامل وجزئي مع فقد، جرد، عكس) على 4 مخازن من أنواع مختلفة: لكل مخزن Σ `stock_balances.value` = Σ `journal_lines.amount` بهذا `warehouse_id` على حسابات `control_kind='inventory'`. ولكل حساب: Σ قيمة مخازنه = رصيده |
| P5 | كل مستند مخزون قيمته غير صفر له قيد واحد على الأقل مصدره هو، وكل قيد مصدره `stock_document` له مستند موجود |
| P6 | مستند قيمته صفر (إن أمكن، مثلاً كمية بقيمة 0) ⇒ بلا قيد |
| P7 | **تحويل حساب المخزون لنوع مخزن:** `accounting.map_role {role: inventory, warehouse_kind: quarantine, account: حساب جديد 1125}`، ثم حركة في مخزن `quarantine` ⇒ القيد على 1125، والثابت P4 يبقى صحيحاً |
| P8 | العكس: عكس مستند تسوية له قيدان ⇒ قيدا عكس، والأرصدة كما قبل المستند |
| P9 | `stock.writedown` بنطاق مخزن آخر ⇒ 403؛ بلا سبب ⇒ 422؛ تخفيضان متزامنان مجموعهما فوق القيمة ⇒ واحد ينجح |
| P10 | اختبارات R4 كلها لا تزال تنجح (الحركات والأرصدة لم تتغير)، ومدة `perf:stock` بلا انحدار أكبر من 20% |
| P11 | G11 موسّع: `post_stock_document` وأوامر التخفيض بلا كود حساب ولا اسم دور حرفي |

## 8. الطفرات المقترحة (12–16)
1. القادح لا ينادي الدالة لمستند العكس ⇒ S6/P8.
2. صافي التسوية بدل قيدي الزيادة والنقص ⇒ S2.
3. `move` بلا فحص تساوي القيمتين ⇒ اختبار يكسر التساوي (بـ`su`).
4. مخزن العبور يشتق 1120 (حذف صف `template_kind_accounts` أو استكماله) ⇒ S4/P4.
5. `warehouses` يحمل مخزن الوجهة بدل المصدر ⇒ S4/P4.
6. التاريخ بتوقيت UTC لا منطقة الشركة ⇒ اختبار حركة قرب منتصف الليل.
7. تخفيض بلا حد القيمة ⇒ S7.
8. عكس التخفيض بلا حد الصافي ⇒ S7.
9. القادح يتجاهل النوع `count_adjust` ⇒ S5.
10. القادح AFTER INSERT مؤجل (`DEFERRABLE INITIALLY DEFERRED`) ⇒ P2/P3 (الخطأ عند COMMIT لا في الأمر).
11. التخفيض بلا قفل صف الرصيد ⇒ P9.
12. عكس قيد العكس بدل قيد الأصل ⇒ S6.

## 9. القبول
`test:pg2` برمز 0، و12–16 طفرة مكشوفة، و`perf:stock` بلا انحدار أكبر من 20%، وفرق الملفات الممنوعة و0001–0042 فارغ. **التراجع:** هذه الدفعة تغيّر سلوك أوامر R4 (تضيف قيداً). عكسها = حذف القادح.

## 10. نتائج التنفيذ
(يملؤها Gemini)
