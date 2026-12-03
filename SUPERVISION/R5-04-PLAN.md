# R5-04 — الأطراف والخزائن والبنود المفتوحة والقبض والصرف (خطة للتنفيذ)

**الحالة:** خطة كتبها Claude، ينفّذها Gemini بعد R5-3.
**الأساس:** `R5-PLAN.md` (R5-4، §4 الأقفال، §6 A-2) · `R2-04` (A5، A10، §3 الجداول، §5، §6، §13 البنود 4، 10، 11) · `R5-02-PLAN.md` (`ledger_post`).
**الترحيلان:** `0044_parties_treasuries.sql` (الجداول وامتداد `ledger_post`) و`0045_payment_commands.sql` (الأوامر والقراءات). **الاختبار:** `tests/pg-v2/payments.test.mjs`.

## 1. بكلام بسيط
هذه الدفعة تغلق **F46**: اليوم سند قبض 100 يظهر في الميزان ولا يظهر في الخزينة. بعد R5-4: الخزينة ورصيد الزبون **تفاصيل تحت الدفتر نفسه**، تُكتب في القيد نفسه، فلا يمكن أن يختلفا.
مثال: زبون اشترى بالآجل بـ500 (بند مفتوح 500). دفع 200 نقداً: يُكتب قيد (الصندوق +200، الذمم −200)، ويزيد درج الكاشير 200، ويصير على الزبون 300.

## 2. القرارات
1. **سطر حساب المراقبة يلزمه دفتره المساعد** (`R2-04` §3):

   | نوع المراقبة | العمود الإلزامي في السطر |
   |---|---|
   | `treasury` | `treasury_id` |
   | `receivable`، `payable`، `custody` | `party_id` |
   | `inventory` | `warehouse_id` (من R5-2) |

2. **حساب سطر الخزينة = حساب الخزينة نفسها** (`treasuries.account_id`)، لا الاشتقاق. لكل خزينة حساب، ويجوز أن تشترك خزائن في حساب واحد (كل الأدراج على 1101).
   - استثناء: سطر دوره `treasury_transit` يحمل `treasury_id` لخزينة الوجهة للتتبع، وحسابه من الاشتقاق (1103).
   - **رصيد الخزينة** = Σ السطور التي `treasury_id` = الخزينة **و**`account_id` = حسابها.
3. **البنود المفتوحة على طريقة الأطراف:** كل سطر طرف على حساب ذمم مدينة أو دائنة أو عهدة يفتح بنداً مفتوحاً بنفس الجهة. البيع الآجل يفتح بنداً مديناً، والقبض يفتح بنداً دائناً. **التخصيص** يطابق بنداً مديناً ببند دائن لنفس الطرف والحساب والعملة، وينقص الاثنين. التخصيص بالعملة نفسها لا يكتب قيداً (R5-5 يضيف فرق العملة).
4. **أرصدة متزامنة فقط حيث يلزم المنع** (A5): `treasury_balances` للدرج والخزنة (لا سالب)، و`party_balances` (حد الائتمان). تُحدَّث داخل `ledger_post` بالترتيب: L6 ثم `open_items` ثم `party_balances` ثم `treasury_balances`، كلٌّ بترتيب المعرّف.
5. **طرف واحد بأدوار** (A10): `parties` موجود من R4-3. الزبون الحالي (`customers`) يأخذ دور `customer` باستكمال في الترحيل.

## 3. الجداول (0044)
| الجدول | الأعمدة الجوهرية | قيود |
|---|---|---|
| `party_roles` | `company_id, party_id, role, status, credit_limit numeric(18,3)?, created_at, version` | PK `(company_id, party_id, role)`؛ `role IN ('customer','supplier','employee','courier')`؛ `credit_limit ≥ 0` وللزبون فقط |
| `treasuries` | `company_id, id, kind, name, branch_id, register_id?, account_id, currency, status, version` | `kind IN ('drawer','safe','bank','wallet','terminal')`؛ الدرج يلزمه `register_id`؛ الحساب للشركة، قابل للترحيل، `control_kind='treasury'`؛ `currency` = العملة الأساسية الآن (R5-5 يفتح غيرها) |
| `treasury_balances` | `company_id, treasury_id, balance numeric(18,3), version` | للدرج والخزنة فقط؛ `balance ≥ 0` (يُفحص في الدالة قبل التحديث، لأن CHECK يعطي 500) |
| `party_balances` | `company_id, party_id, account_id, currency, balance numeric(18,3), version` | PK `(company_id, party_id, account_id, currency)`؛ = Σ سطور الطرف على الحساب |
| `open_items` | `company_id, id, party_id, account_id, currency, side ('debit','credit'), original numeric(18,3), open numeric(18,3), due_date, installment_no, entry_id, line_no, source_type, source_id, version` | `original > 0`؛ `0 ≤ open ≤ original` (مسطح)؛ FK `(company_id, entry_id, line_no)` إلى السطر؛ فهرس الأعمار `(company_id, account_id, due_date, id) WHERE open > 0` إضافة لفهارس FK |
| `allocations` | `company_id, id, debit_item_id, credit_item_id, amount numeric(18,3), kind ('payment','reversal','write_off'), entry_id?, actor_id, operation_id, created_at` | `amount > 0`؛ إدراج فقط؛ **المدفوع مشتق** من التخصيص |
| `payments` | `company_id, id, direction ('receive','disburse'), party_id, branch_id, payment_date, amount, currency, year, no, reason?, actor_id, operation_id, created_at` | الرقم من عدّاد `receipt` أو `disbursement`؛ إدراج فقط |
| `payment_splits` | `company_id, payment_id, line_no, treasury_id, amount, channel ('cash','card','transfer','wallet'), reference?, entry_id` | مجموع الأجزاء = مبلغ السند (قادح مؤجل على الرأس) |
| `treasury_transfers` | `company_id, id, from_treasury_id, to_treasury_id, amount, received_amount?, status ('sent','received'), sent_by, received_by?, sent_entry_id, received_entry_id?, version` | **جدول زائد عن `R5-PLAN` §3**: التحويل يمر بمرحلتين ويحتاج حالة |

**سطور القيد:** `ALTER TABLE app.journal_lines ADD COLUMN treasury_id uuid, ADD COLUMN party_id uuid` مع FK وفهارس كاملة، وفهرس كشف الطرف `(company_id, party_id, entry_date, entry_id)`. وحدّث دالة قادح السطر (CREATE OR REPLACE) لشروط §2.1.

**أحداث جديدة** (منصة، وقواعد القالب العام v1 بالبرهان نفسه):

| الحدث | المبالغ والمتطابقة | السطور |
|---|---|---|
| `credit_loss_provision` | `amount` | م `credit_loss_expense` · د `credit_loss_allowance` |
| `credit_loss_release` | `amount` | م `credit_loss_allowance` · د `credit_loss_expense` |
| `receivable_write_off` | `total = from_allowance + to_expense` | م `credit_loss_allowance` (from_allowance) · م `credit_loss_expense` (to_expense) · د `receivables` (total) |
| `credit_loss_recovery` | `amount` | م `treasury` · د `credit_loss_expense` |
| `treasury_transfer_short` | `amount` | م `cash_over_short` · د `treasury_transit` |

**لا تعدّل قواعد القالب v1 الموجودة:** قيود سابقة تحمل `rule_set_version=1` ومعناها يجب أن يبقى (B5). كل جديد = حدث جديد.

## 4. امتداد `ledger_post` (CREATE OR REPLACE بالتوقيع نفسه)
مفاتيح سياق جديدة:
- `treasuries`: `{ "<role>": "<treasury id>" }`.
- `parties`: `{ "<role>": "<party id>" }`.
- `due_date`، أو `installments`: `[{ "due_date": "...", "amount": "..." }]` (مجموعها = مبلغ السطر).
- `credit_override`: `true` فقط إن كان لدى الفاعل `credit.override` (يفحصه المعالج لا الدالة).

الخطوات الجديدة بعد اشتقاق الحسابات:
1. سطر حسابه مراقبة `treasury`: الخزينة من `treasuries[role]` (للشركة، نشطة)، وإلا `invalid('treasuries')`. الحساب = `treasuries.account_id` (عدا `treasury_transit`، §2.2).
2. سطر مراقبة `receivable/payable/custody`: الطرف من `parties[role]`، وإلا `invalid('parties')`.
3. بعد L6: أقفل البنود المفتوحة التي سيمسها القيد (العكس فقط في R5-4)، ثم صفوف `party_balances` بترتيب المفتاح (أنشئها إن لم توجد)، ثم `treasury_balances`.
4. **حد الائتمان:** سطر مدين على `receivable` لطرف له `credit_limit`: إن صار الرصيد بعد السطر أكبر من الحد، ولا `credit_override` ⇒ QDSTA `CREDIT_LIMIT`.
5. **النقد:** سطر دائن على خزينة درج أو خزنة يجعل رصيدها سالباً ⇒ QDSTA `INSUFFICIENT_CASH`.
6. أدرج القيد، ثم حدّث الأرصدة، ثم أنشئ البنود المفتوحة (بند لكل سطر طرف، أو بند لكل قسط).

`ledger_reverse` (CREATE OR REPLACE): يعكس الأرصدة أيضاً، وينشئ بنوداً معاكسة ويخصصها فوراً للأصلية (`kind='reversal'`). بند أصلي خُصص منه شيء ⇒ QDSTA `OPEN_ITEM_ALLOCATED` (فك التخصيص غير موجود في R5؛ اكتبه في «ما لم يثبت»).

**تحديث اختبارات R5-2 وR5-3:** GE1 وغيرها تحتاج الآن `treasuries` و`parties`. عدّلها بإضافة السياق فقط، **بلا تغيير أي مبلغ أو حساب**، واكتب كل تعديل في النتائج. حساب الخزينة في القيود الذهبية يبقى 1101 لأن الدرج الافتراضي عليه.

## 5. الأوامر (0045)
| الأمر | الصلاحية والنطاق | الحمولة | ملاحظات |
|---|---|---|---|
| `parties.create` | بحسب الدور: `customers.manage` للزبون، `procurement.manage_suppliers` للمورد، `payroll.manage` للموظف، `logistics.manage_partners` للمندوب | `kind, name, roles[]` | **أمر زائد عن `R5-PLAN` §4**: المورد والموظف لا طريق لإنشائهما غيره |
| `parties.add_role` | كالسابق للدور المضاف | `party, role` | تكرار ⇒ 409 |
| `treasuries.create` | `settings.manage` على الفرع | `kind, name, branch, register?, account` | يُنشئ `treasury_balances` بصفر للدرج والخزنة |
| `payments.receive` | `payments.collect` على الفرع | `party, branch, date, splits[], allocations?[], recovery?` | قيد `customer_receipt` **لكل جزء** (`entry_seq` متتالي)؛ `recovery=true` ⇒ `credit_loss_recovery` بدلاً منه (بلا ذمم) ويلزمه أن للطرف بنداً مشطوباً |
| `payments.disburse` | `payments.disburse` على الفرع | `party, branch, date, splits[], allocations?[]` | `supplier_payment` لكل جزء؛ SoD `procurement.manage_suppliers × payments.disburse` لنفس المورد (`R2-04` §9) بالدالة الموجودة من R4 |
| `payments.allocate` | `payments.collect` أو `payments.disburse` | `debit_item, credit_item, amount` | نفس الطرف والحساب والعملة، و`amount ≤` المفتوح في الاثنين، وإلا `invalid('amount')`؛ قفل البندين بترتيب المعرّف |
| `treasury.transfer` | `treasury.transfer` على فرع المصدر | `from, to, amount` | قيد `treasury_transfer_out` (م transit · د المصدر)؛ صف `treasury_transfers` بحالة `sent` |
| `treasury.receive_transfer` | `treasury.count` على فرع الوجهة | `transfer, counted` | `counted ≤ amount` وإلا `invalid('counted')`؛ قيد `treasury_transfer_in` بالمعدود، وقيد `treasury_transfer_short` بالفرق إن وُجد؛ SoD: المستلم ≠ المرسل |
| `treasury.count` | `treasury.count` على الفرع | `treasury, counted, reason?` | الفرق عن الرصيد ⇒ `cash_count_difference` (`short` أو `over`)؛ الفرق صفر ⇒ بلا قيد |
| `credit.set_limit` | `credit.override` | `party, limit` (`null` يلغي) | للزبون فقط |
| `receivables.set_allowance` | `writeoff.approve` (نطاق الشركة) | `target, reason` | `target` = رصيد المخصص المطلوب؛ الفرق عن رصيده الحالي ⇒ `credit_loss_provision` أو `credit_loss_release`. **لا نسب مبذورة**: المحاسب يحسب الرقم (A-2) |
| `receivables.write_off` | `writeoff.approve` | `open_item, amount, reason` | `amount ≤` المفتوح؛ `from_allowance = least(amount, رصيد المخصص)`، والباقي `to_expense`؛ قيد `receivable_write_off` ببنده الدائن يُخصص للبند فوراً (`kind='write_off'`) |

- كل أوامر المال خطر `high`. الشطب والمخصص `requires_reason`.
- **موافقات** الشطب والمبالغ الكبيرة تأتي في R5-6 فوق هذه الأوامر.

## 6. القراءات
| المسار | الدالة | الصلاحية والنطاق |
|---|---|---|
| `/parties?role` | `app.list_parties(p_role text, p_after uuid)` | `customers.view` أو `procurement.view` أو `reports.finance`، بأي نطاق |
| `/parties/{party}/statement?from&to` | `app.read_party_statement(...)` | `reports.finance` أو `customers.view`؛ سطور الطرف والرصيد الافتتاحي والختامي |
| `/open-items?party&account` | `app.list_open_items(...)` | `reports.finance` أو `payments.collect` |
| `/aging?account` | `app.list_aging(p_account uuid, p_as_of text, p_after uuid)` | `reports.finance`؛ شرائح 0–30، 31–60، 61–90، أكثر من 90 بحسب `due_date` |
| `/treasuries` | `app.list_treasuries(p_after uuid)` | `reports.finance` أو `treasury.count`، بنطاق الفرع؛ مع الرصيد |
| `/payments/{payment}` | `app.read_payment(p_payment uuid)` | `payments.collect` أو `payments.disburse` أو `reports.finance` |

## 7. القيود الذهبية
الدرج D1 (حسابه 1101) في B1، والخزنة S1 (حسابها 1101)، والبنك K1 (حسابه 1102؛ إن لم يكن 1102 مراقبة `treasury` فأنشئ حساب بنك بـ`accounts.create`). الزبون C1 بحد ائتمان 1000، والمورد V1.

| # | العملية | القيد والأرصدة المتوقعة |
|---|---|---|
| T1 | `ledger_post sale` آجل لـC1: `revenue 500, total 500` (بلا تكلفة) | 1110: +500 (C1) · 4101: −500؛ بند مدين 500 مفتوح 500؛ `party_balances(C1, 1110)` = 500 |
| T2 | **F46:** `payments.receive` من C1: 200 نقداً إلى D1، وتخصيصه لبند T1 | 1101: +200 (D1) · 1110: −200 (C1)؛ `treasury_balances(D1)` = 200 = Σ سطور D1 على 1101؛ بند T1 مفتوح 300؛ بند القبض مفتوح 0؛ رصيد C1 = 300 |
| T3 | `payments.receive` من C1: 100 نقداً إلى D1 و50 إلى K1 (جزءان) | قيدان: 1101 +100 (D1) · 1110 −100؛ و1102 +50 (K1) · 1110 −50 |
| T4 | `payments.disburse` إلى V1: 80 من D1 | 2101: +80 (V1) · 1101: −80 (D1)؛ بند مدين على 2101 (دفعة مقدمة) مفتوح 80 |
| T5 | `treasury.transfer` 100 من D1 إلى S1، ثم استلام 95 | 1103 +100 · 1101 −100 (D1)؛ ثم 1101 +95 (S1) · 1103 −95؛ و5170 +5 · 1103 −5. رصيد 1103 = 0 |
| T6 | `treasury.count` لـD1 بمعدود أقل من الرصيد بـ3 | 5170 +3 · 1101 −3 (D1) |
| T7 | `receivables.set_allowance` إلى 60، ثم `write_off` 100 من بند C1 | 5160 +60 · 1111 −60؛ ثم 1111 +60 · 5160 +40 · 1110 −100 (C1)، وبند C1 ينقص 100 |
| T8 | `payments.receive` 30 من C1 بـ`recovery=true` | 1101 +30 (D1) · 5160 −30 |

## 8. الاختبارات
| # | الاختبار | المرجع |
|---|---|---|
| Y1 | T1–T8 بأرقامها | (3) |
| Y2 | **F46 مكرر:** بعد كل خطوة: لكل خزينة `treasury_balances` = سطورها على حسابها؛ ولكل طرف `party_balances` = سطوره = Σ (المفتوح المدين − المفتوح الدائن) لبنوده | (4)، §6 |
| Y3 | **درج لا يصير سالباً:** درج رصيده 100، و20 صرفاً متزامناً بـ10 ⇒ 10 تنجح بالضبط، و10 ترفض بـ409، والرصيد 0 | (10) |
| Y4 | **حد الائتمان:** حد 1000، و20 بيعاً آجلاً متزامناً بـ100 (عبر `ledger_post`) ⇒ 10 تنجح بالضبط؛ ومع `credit_override` من مستخدم يملك `credit.override` ينجح الحادي عشر | (11) |
| Y5 | التخصيص: جزئي ينجح؛ زائد عن أي بند ⇒ 422؛ طرف آخر أو حساب آخر ⇒ 422؛ تخصيصان متزامنان على بند واحد مجموعهما أكبر منه ⇒ واحد ينجح | |
| Y6 | الأقساط: بيع آجل بـ3 أقساط ⇒ 3 بنود بتواريخها، والأعمار تقسمها على الشرائح | |
| Y7 | سطر خزينة بلا `treasuries` ⇒ 422؛ سطر ذمم بلا `parties` ⇒ 422؛ إدراج سطر مراقبة بلا دفتره المساعد بـ`su` ⇒ رفض القادح | §2.1 |
| Y8 | عكس قيد بيع آجل لم يُخصص منه شيء ⇒ البند صفر والرصيد كما قبل؛ عكس قيد خُصص منه ⇒ 409 | |
| Y9 | SoD: مستلم التحويل هو مرسله ⇒ رفض؛ صرف لمورد يديره المستخدم نفسه ⇒ رفض (حسب سياسة SoD الموجودة) | R2-04 §9 |
| Y10 | النطاق: قبض في فرع خارج نطاق المستخدم ⇒ 403؛ قراءة الخزائن تحصر الفروع | R2-01 |
| Y11 | **ثوابت بعد 2,000 عملية عشوائية متزامنة** (بيع آجل، قبض، صرف، تخصيص، تحويل، عدّ): Y2 كلها صفر فرق، ولا رصيد درج سالب، ولا بند `open < 0` | (5) جزئياً |

## 9. الطفرات المقترحة (12–16)
1. حساب سطر الخزينة من الاشتقاق لا من الخزينة ⇒ T3 (البنك).
2. حد الائتمان بـ`>=` بدل `>`، أو بلا قفل `party_balances` ⇒ Y4.
3. فحص النقد بلا قفل `treasury_balances` ⇒ Y3.
4. البند المفتوح بجهة معكوسة ⇒ T2/Y2.
5. التخصيص بلا فحص المفتوح في البند الدائن ⇒ Y5.
6. التخصيص بلا قفل البندين ⇒ Y5.
7. الشطب كله على المخصص بلا حد رصيده ⇒ T7.
8. فرق التحويل بلا قيد ⇒ T5 (رصيد 1103 لا يصفّى).
9. العكس لا يعكس `party_balances` ⇒ Y8.
10. قادح السطر لا يشترط `party_id` ⇒ Y7.
11. مجموع أجزاء السند بلا فحص ⇒ اختبار بـ`su`.
12. `treasury.receive_transfer` بلا SoD ⇒ Y9.
13. الاسترداد بلا شرط البند المشطوب ⇒ T8.
14. القراءة لا تحصر الفروع ⇒ Y10.

## 10. القبول
`test:pg2` برمز 0، و12–16 طفرة مكشوفة، وفرق الملفات الممنوعة و0001–0043 فارغ. و`perf:ledger` بلا انحدار أكبر من 20% في `ledger_post`.

## 11. نتائج التنفيذ
(يملؤها Gemini)
