# R5-02 — الأستاذ: القيود والفترات والترحيل والعكس (خطة للتنفيذ)

**الحالة:** منفَّذة بواسطة Gemini، تنتظر فحص Claude وقبول المالك (نقطة توقف إلزامية — النتائج §11).
**الأساس:** `R5-PLAN.md` (R5-2، §4 الأقفال، §7، §10) · `R2-04` (A1–A3، §3، §4، §8، §13 البنود 1، 2، 6، 7، 8، 18) · `R2-05` (توازن لكل قيد، السطور بدالة القيد) · `R5-01-PLAN.md` (المحرك).
**الترحيلان:** `0041_ledger.sql` (الجداول والقوادح ودوال الأستاذ الداخلية) و`0042_ledger_commands.sql` (الأوامر والقراءات).
**الاختبار:** `tests/pg-v2/ledger.test.mjs`، وأداة `perf:ledger`.

## 1. بكلام بسيط
R5-1 بنى «القاعدة»: أي حساب يُدين وأيه يُدائن لكل حدث. R5-2 يبني **الدفتر نفسه**: مكان يُكتب فيه القيد مرة واحدة ولا يُمحى أبداً، ومتوازناً دائماً.
مثال: بيع نقدي بـ1000 دينار وخصم 50 وتكلفة 600. الدالة `ledger_post` تقرأ قاعدة البيع، وتعرف حساب الصندوق لهذا الفرع، وتكتب قيداً من خمسة أسطر مجموعه صفر. ولو أخطأ أحد لاحقاً فلا يعدّل القيد: يكتب **قيد عكس** بتاريخ مفتوح.

## 2. الجداول (0041)
كلها جداول شركة: `company_id` أول المفتاح، RLS `tenant`، فهرس كامل على كل مفتاح أجنبي، و`qayd_app` بلا منح.

### 2.1 `fiscal_years`
| العمود | النوع | قيود |
|---|---|---|
| `company_id, id` | uuid | PK |
| `start_date, end_date` | date | `start_date` أول يوم من `fiscal_start_month` في الملف المحاسبي؛ `end_date = start_date + 1 year - 1 day` |
| `status` | text | `open` أو `closed` (الإقفال في R5-7) |
| `version` | integer | `touch_row` |
| `created_at, updated_at` | timestamptz | |

- `UNIQUE (company_id, start_date)`.
- **بلا تداخل ولا فجوة:** قادح BEFORE INSERT: إن وُجدت سنة للشركة فالجديدة تبدأ في `max(end_date) + 1` بالضبط، وإلا `invalid('start_date')`. السنوات تُفتح للأمام فقط.

### 2.2 `periods`
| العمود | النوع | قيود |
|---|---|---|
| `company_id, id` | uuid | PK |
| `fiscal_year_id` | uuid | FK إلى `fiscal_years` |
| `no` | smallint | 1..12، و`UNIQUE (company_id, fiscal_year_id, no)` |
| `start_date, end_date` | date | شهر كامل، `UNIQUE (company_id, start_date)` |
| `status` | text | `open`، `soft_closed`، `closed`؛ الافتراض `open` |
| `version` | integer | `touch_row` |

- الفترات تُنشأ **فقط** مع سنتها بدالة `open_fiscal_year` (12 فترة شهرية متتالية).
- تغيير `status` يأتي بأوامر R5-7. في R5-2 لا أمر يغيّره، والاختبارات تغيّره بـ`su` مباشرة.

### 2.3 `branch_locks`
`company_id, branch_id` (PK، وFK إلى `branches`)، `locked_through date NOT NULL`، `version`، `updated_at`، و`touch_row`.
**القفل الفعلي لسطر = الأبعد من:** حالة فترة تاريخه، و`locked_through` لفرعه (`R2-04` §3). الفرع يقفل قبل الشركة، ولا يفتح ما أقفلته.

### 2.4 `dimension_sets` و`dimension_set_items` (منقولة من R5-1)
- `dimension_sets (company_id, id, signature text NOT NULL)` و`UNIQUE (company_id, signature)`.
- `dimension_set_items (company_id, set_id, definition_id, value_id)`؛ PK `(company_id, set_id, definition_id)`؛ FK إلى المجموعة، وإلى `dimension_values (company_id, id)`، وإلى `dimension_definitions`.
- **قيمة البُعد يجب أن تتبع تعريفها:** أضف `UNIQUE (company_id, definition_id, id)` على `dimension_values` بترحيل `ALTER`، واجعل FK البند `(company_id, definition_id, value_id)` إليه.
- `signature` = `string_agg(definition_id || ':' || value_id, ',' ORDER BY definition_id)`.
- الدالة `app_private.dimension_set(p_company uuid, p_dims jsonb) RETURNS uuid`:
  - `p_dims` كائن `{ "<key>": "<value code>" }`. فارغ أو NULL ⇒ ترجع NULL.
  - مفتاح غير معرّف أو قيمة غير موجودة أو غير نشطة ⇒ `invalid('dimensions')`.
  - تدرج المجموعة إن لم توجد (`ON CONFLICT (company_id, signature) DO NOTHING`) ثم ترجع معرّفها. مجموعتان بنفس القيم = صف واحد.

### 2.5 `account_dimension_rules` (البعد الإلزامي، B17)
`(company_id, account_id, definition_id)` PK، وFK إلى `accounts` و`dimension_definitions`، و`created_at`.
كل سطر على هذا الحساب يجب أن يحمل قيمة لهذا البُعد، وإلا `invalid('dimensions')`. إدراج فقط في R5-2.

### 2.6 `journal_entries` (الرأس)
| العمود | النوع | قيود |
|---|---|---|
| `company_id, id` | uuid | PK؛ المعرّف من `app_private.new_id()` |
| `book` | text | `main` أو `tax`، الافتراض `main` |
| `kind` | text | `event` (من حدث)، `manual` (قيد يدوي)، `reversal` (عكس) |
| `branch_id` | uuid | فرع الترقيم، FK إلى `branches` |
| `year, no` | smallint, bigint | الرقم من `next_document_no(branch, 'journal', year)`؛ ودفتر `tax` بنوع `journal_tax`. `UNIQUE (company_id, branch_id, book, year, no)` |
| `entry_date` | date | تاريخ القيد المحاسبي |
| `period_id` | uuid | FK إلى `periods`؛ الفترة التي تحوي `entry_date` |
| `posted_at` | timestamptz | `DEFAULT now()` |
| `posted_txid` | xid8 | `DEFAULT pg_current_xact_id()` (يمنع إضافة سطور بعد المعاملة) |
| `actor_id, operation_id` | uuid | من الأمر |
| `entry_seq` | smallint | 1..50؛ `UNIQUE (company_id, operation_id, entry_seq)` (أمر واحد قد يكتب أكثر من قيد) |
| `event_key` | text | FK إلى `accounting_event_types`؛ إلزامي إذا `kind='event'` وفارغ غير ذلك |
| `source_type, source_id` | text, uuid | المستند المصدر؛ الاثنان معاً أو لا شيء؛ إلزاميان إذا `kind='event'`. `source_type ~ '^[a-z_]{2,40}$'`. **بلا FK** (مستندات من جداول مختلفة)، ويفحصه ثابت R5-7 |
| `rule_source` | text | `company` أو `template`؛ إلزامي إذا `kind='event'` |
| `rule_set_id` | uuid | FK `(company_id, rule_set_id)` إلى `posting_rule_sets`؛ عند `rule_source='company'` |
| `template_key, template_version` | text, smallint | FK إلى `accounting_templates`؛ عند `rule_source='template'` |
| `reverses_id` | uuid | FK إلى القيد نفسه؛ و`UNIQUE (company_id, reverses_id)` (قيد يُعكس مرة واحدة) |
| `description` | text | اختياري، 1..300 |
| `reason` | text | 3..300؛ إلزامي إذا `kind IN ('manual','reversal')` |

فهارس: `(company_id, entry_date, id)` لدفتر القيود، و`(company_id, source_type, source_id)` من المستند إلى قيده، وفهارس المفاتيح الأجنبية.
كل الشروط «إلزامي إذا» قيود CHECK. **وتُكتب مسطحة** (درس T25).

### 2.7 `journal_lines` (السطور)
| العمود | النوع | قيود |
|---|---|---|
| `company_id, entry_id, line_no` | uuid, uuid, smallint | PK؛ `line_no` 1..500؛ FK `(company_id, entry_id)` إلى الرأس |
| `book, entry_date` | text, date | **نسخة من الرأس** لأجل الفهارس؛ القادح يتحقق من تطابقها |
| `account_id` | uuid | FK إلى `accounts` |
| `amount` | numeric(18,3) | **موقّع: + مدين، − دائن**؛ `amount <> 0` |
| `currency` | text | `^[A-Z]{3}$`؛ في R5-2 = `companies.base_currency` |
| `amount_tx` | numeric(18,6) | بعملة المعاملة؛ في R5-2 = `amount` |
| `rate` | numeric(20,10) | `> 0`؛ في R5-2 = 1 (R5-5 يوسّعه) |
| `branch_id` | uuid | **إلزامي**، FK إلى `branches` |
| `activity_id` | uuid | اختياري، FK إلى `activities` |
| `cost_center_id` | uuid | اختياري، FK إلى `cost_centers` |
| `dimension_set_id` | uuid | اختياري، FK إلى `dimension_sets` |
| `warehouse_id` | uuid | FK إلى `warehouses`؛ **إلزامي إذا كان حساب السطر `control_kind='inventory'`** (سطر المراقبة يلزمه دفتره المساعد، `R2-04` §3)، وفارغ لغيره |
| `rule_set_version` | integer | إصدار القاعدة التي ولّدت السطر (إصدار مجموعة الشركة، أو إصدار القالب) |
| `rule_line` | smallint | رقم سطر القاعدة |
| `memo` | text | اختياري، 1..200 |

- CHECK: `(rule_set_version IS NULL) = (rule_line IS NULL)`.
- الفهرس الرئيسي (دفتر الأستاذ لحساب): `(company_id, account_id, entry_date, entry_id, line_no)`. وهو يكفي فهرساً للمفتاح الأجنبي إلى `accounts`.
- فهارس المفاتيح الأجنبية الباقية: الفرع، والنشاط، ومركز التكلفة، ومجموعة الأبعاد.
- شرط المخزن يفحصه قادح السطر (2.8)، لأن نوع المراقبة في جدول الحسابات.
- **لا `party_id` ولا `treasury_id` ولا `open_item_id` الآن.** R5-4 يضيفها بـ`ALTER TABLE ... ADD COLUMN` مع جداولها، لأن المفتاح الأجنبي يحتاج جدوله.
- **`project_id` مؤجل** إلى أول قدرة تملك جدول مشاريع (`R5-PLAN` G6: لا عمود بلا جدوله).

### 2.8 القوادح (حراسة الدفتر)
1. **لا تعديل ولا حذف لأي دور** (بند القبول 2): BEFORE UPDATE وBEFORE DELETE على `journal_entries` و`journal_lines` ترفع خطأ (`forbid_delete` الموجودة للحذف، ودالة جديدة `forbid_update` بالرمز نفسه `23001`).
2. **السطر يُدرج فقط مع رأسه في المعاملة نفسها** (`R2-05`): BEFORE INSERT على `journal_lines` بـ`SECURITY DEFINER`:
   - الرأس موجود و`posted_txid = pg_current_xact_id()`، وإلا QDSTA `LEDGER_LINE_OUTSIDE_ENTRY`.
   - `book` و`entry_date` يطابقان الرأس.
   - الحساب `is_posting` و`status='active'`.
   - حساب `control_kind='inventory'` ⇔ `warehouse_id` غير فارغ.
3. **التوازن عند COMMIT** (بند القبول 1): `CONSTRAINT TRIGGER ... AFTER INSERT ON journal_entries DEFERRABLE INITIALLY DEFERRED`، ودالته `SECURITY DEFINER` لأنها تعمل بهوية `qayd_app`:
   - سطران على الأقل، و`sum(amount) = 0`.
   - وإلا خطأ `23514` ورسالة `journal entry unbalanced`.
   - هذا **شبكة أمان**: دوال الأستاذ تفحص التوازن قبل الإدراج وترفع 422 واضحاً. الاختبار يثبت الشبكة بإدراج مباشر بـ`su`.

## 3. الدوال الداخلية (0041)
لا باب لـ`qayd_app` لأي منها، وتُستدعى من المعالجات (هوية `qayd_owner`).

### 3.1 الفترات
- `app_private.open_fiscal_year(p_company uuid, p_start date) RETURNS uuid`: تدرج السنة و12 فترة `open`.
- `app_private.period_lock_key(p_company uuid) RETURNS bigint` = `hashtextextended('period:' || p_company, 0)`.
- `app_private.lock_period_shared(p_company)` بـ`pg_advisory_xact_lock_shared`؛ يأخذه كل ترحيل.
- `app_private.lock_period_exclusive(p_company)` بـ`pg_advisory_xact_lock`؛ يأخذه `periods.lock_branch` الآن، والإقفال في R5-7.
- `app_private.check_posting_date(p_company uuid, p_date date, p_kind text, p_branches uuid[]) RETURNS uuid` (ترجع معرّف الفترة):

  | الحالة | النتيجة |
  |---|---|
  | لا فترة تحوي التاريخ | QDSTA `NO_PERIOD` |
  | الفترة `closed` | QDSTA `PERIOD_CLOSED` |
  | الفترة `soft_closed` و`p_kind = 'event'` | QDSTA `PERIOD_CLOSED` (المسموح فيها القيد اليدوي والعكس فقط، وكلاهما بسبب) |
  | أي فرع في `p_branches` له `locked_through >= p_date` | QDSTA `PERIOD_CLOSED` |

- **الترتيب داخل كل ترحيل:** `lock_period_shared` أولاً، ثم `check_posting_date`. الفحص بعد القفل هو الحاسم.

### 3.2 `apply_accounting_template` (CREATE OR REPLACE)
انسخ جسمها من `0040` كما هو، وأضف في آخرها: إن لم تكن للشركة سنة مالية، فافتح السنة التي تحوي `current_date` حسب `fiscal_start_month`. بهذا كل شركة جديدة تولد بدليل **وفترات مفتوحة** (`R5-PLAN` G3).
وافحص أن بذور الاختبار (`seed.sql`) تنادي الدالة نفسها، فتحصل شركات الاختبار على سنة مفتوحة.

### 3.3 `do_accounting_set_profile` (CREATE OR REPLACE)
تغيير `fiscal_start_month` بعد وجود سنة مالية ⇒ QDSTA `FISCAL_YEAR_EXISTS`.

### 3.4 `app_private.account_candidates` و`resolve_account` (مصدر واحد للحقيقة)
- `account_candidates(p_company, p_role, p_date, p_branch, p_activity, p_category, p_warehouse_kind)` ترجع كل مرشح بعد «الأحدث لكل مفتاح»: المفتاح، و`valid_from`، والحساب، والوزن.
- `resolve_account` (CREATE OR REPLACE بالتوقيع نفسه) تصير: أعلى وزن من `account_candidates` بحساب غير فارغ.
- قراءة «لماذا هذا الحساب؟» تعرض `account_candidates` نفسها. **لا منطق اشتقاق ثانٍ.**
- يجب أن تبقى اختبارات R5-1 (G5) ناجحة كما هي.

### 3.5 `app_private.ledger_post` — الكاتب الوحيد للأستاذ
```sql
ledger_post(p_op uuid, p_event text, p_source_type text, p_source_id uuid, p_date date, p_branch uuid,
            p_amounts jsonb, p_attrs jsonb DEFAULT '{}', p_context jsonb DEFAULT '{}', p_book text DEFAULT 'main')
RETURNS uuid   -- معرّف القيد، أو NULL إن كانت كل المبالغ صفراً
```
`p_context` اختياري: `activity`، `category`، `cost_center`، `dimensions` (كائن)، `description`، و`warehouses` (كائن من الدور إلى المخزن، مثل `{"inventory": "<W1>", "inventory_transit": "<WT>"}`).

**الخطوات بهذا الترتيب** (plpgsql):
1. `c := app.company_id()`. الحدث غير موجود ⇒ `invalid('event')`.
2. **المبالغ:**
   - كل مفتاح في `p_amounts` مصدر مبلغ (`kind='amount'`) لهذا الحدث، وإلا `invalid('amounts')`.
   - كل قيمة رقم `≥ 0` وبثلاث منازل عشرية على الأكثر، وإلا `invalid('amounts')`.
   - المفتاح الغائب = 0.
3. **المتطابقات:** لكل `amount_key` في `accounting_event_identities` للحدث: قيمته = Σ (المعامل × الحد). وإلا `invalid('<amount_key>')`، مثل `invalid('total')`.
4. **الصفات:**
   - كل مفتاح في `p_attrs` صفة للحدث (`kind='attribute'`)، وقيمته من قائمتها، وإلا `invalid('<attribute>')`.
   - صفة تشترطها مجموعة في القاعدة الفعالة وغائبة ⇒ `invalid('<attribute>')`، مثل `invalid('settlement')`.
5. **القاعدة الفعالة:** `effective_rules(c, p_event, p_date)`. لا صف ⇒ QDSTA `NO_POSTING_RULE`.
6. **السطور:** سطور مجموعة الشركة (`posting_rule_lines`) أو سطور القالب (`template_rule_lines`)، وشروط كل منهما.
   - المجموعة تُطبَّق إذا تحققت كل شروطها (`eq` و`in`: القيمة ضمن القائمة؛ `ne`: ليست ضمنها). المجموعة بلا شروط تُطبَّق دائماً.
   - السطر الذي مبلغه 0 يُتجاوز.
   - الإشارة: `debit` موجب، `credit` سالب.
   - كل المبالغ صفر ⇒ ارجع NULL بلا قيد ولا قفل ولا رقم.
7. **الحساب لكل سطر:**
   - إذا كان للدور مخزن في `p_context->'warehouses'`، فالمخزن للشركة وإلا `invalid('warehouses')`، و`warehouse_kind` للاشتقاق = نوع هذا المخزن.
   - `resolve_account(c, role, p_date, p_branch, activity, category, warehouse_kind)`. NULL ⇒ QDSTA `NO_ACCOUNT_FOR_ROLE` (بند القبول 18: رفض بلا أثر).
   - الحساب الناتج `control_kind='inventory'` ولا مخزن لدوره ⇒ `invalid('warehouses')`.
8. **الأبعاد:** `dimension_set(c, p_context->'dimensions')`. ولكل سطر حسابه له بُعد إلزامي (`account_dimension_rules`) غير موجود ⇒ `invalid('dimensions')`.
9. **التوازن:** مجموع السطور = 0، وسطران على الأقل. وإلا `invalid('amounts')`. (لا يقع مع قاعدة مبرهنة، لكنه يُفحص.)
10. **القفل L6:** `lock_period_shared(c)`، ثم `period := check_posting_date(c, p_date, 'event', ARRAY[p_branch])`.
11. **L7 داخل الدالة:** الرقم من `next_document_no(p_branch, 'journal' أو 'journal_tax', سنة التاريخ)`. **عدّاد القيد هو آخر قفل في المعاملة كلها.** المستدعي يأخذ رقم مستنده أولاً، ثم يستدعي `ledger_post` (R5-3 يستدعيها من قادح إدراج رأس مستند المخزون، أي بعد عدّاد المستند). الترتيب الثابت: عدّاد المستند ثم عدّاد القيد.
12. **الإدراج:** الرأس أولاً بالرقم، ثم السطور بترتيب `rule_line` و`line_no` من 1. (الرأس قبل السطور كي يتحقق قادح السطر من `posted_txid`.)
    - `rule_set_version` = إصدار مجموعة الشركة، أو `template_version`. و`rule_line` = رقم سطر القاعدة.
    - `entry_seq` = عدد قيود هذه العملية في الشركة + 1.
    - `currency` = العملة الأساسية، و`amount_tx = amount`، و`rate = 1`.

**لا تدمج سطرين لنفس الحساب:** كل سطر قاعدة = سطر قيد، لتبقى «لماذا هذا الرقم؟» ممكنة.
**دفتر `tax`:** نفس الدالة بـ`p_book='tax'`. القراءات وميزان R5-7 تقرأ `main` فقط افتراضياً (B13).

### 3.6 `app_private.ledger_reverse(p_op uuid, p_entry uuid, p_date date, p_reason text, p_source_type text DEFAULT NULL, p_source_id uuid DEFAULT NULL) RETURNS uuid`
- `p_source_*` إن جاءا يصيران مصدر قيد العكس (مستند العكس في R5-3)، وإلا يُنسخ مصدر الأصل.
- القيد غير موجود ⇒ P0002. القيد نفسه عكس (`kind='reversal'`) ⇒ QDSTA `REVERSAL_OF_REVERSAL`. معكوس سابقاً ⇒ QDSTA `ALREADY_REVERSED` (والفهرس الفريد يحمي السباق).
- قيد جديد `kind='reversal'`، و`reverses_id = p_entry`، وكل سطر بعكس الإشارة وبالحساب والفرع والمخزن والأبعاد ونسخة حقول القاعدة نفسها، ونفس `book` و`event_key`، والمصدر كما في البند الأول.
- القفل والفحص كما في 3.5 بنوع `reversal`، ولكل فروع السطور. **تاريخ العكس هو الذي يُفحص لا تاريخ الأصل** (يغلق F48).
- يستدعيها R5-3 لعكس مستندات المخزون.

### 3.7 القيد اليدوي `app_private.ledger_manual(p_op, p_branch, p_date, p_lines jsonb, p_description, p_reason) RETURNS uuid`
كل سطر: `{ "account": uuid, "debit": "100.000" | "credit": "100.000", "branch": uuid, "cost_center"?: uuid, "dimensions"?: {}, "memo"?: text }`.
- 2..200 سطر، وفي كل سطر واحد فقط من `debit` و`credit` وقيمته `> 0` بثلاث منازل على الأكثر، وإلا `invalid('lines')`.
- الحساب للشركة، و`is_posting`، و`active`، و**`control_kind IS NULL`** (حساب المراقبة لا يقبل قيداً يدوياً)، وإلا `invalid('lines')`.
- المجموع = 0 بالضبط، وإلا `invalid('lines')` (422، `R5-PLAN` §4).
- البعد الإلزامي كما في 3.5.
- القفل والفحص بنوع `manual` ولكل فروع السطور. السطور بلا حقول قاعدة.

## 4. الأوامر (0042)
| الأمر | الصلاحية والنطاق | الحمولة | ملاحظات |
|---|---|---|---|
| `journal.post` | `journal.post` بنطاق **كل** فرع في السطور وفرع الرأس | `branch, date, lines, description?, reason` | `requires_reason`، خطر `high` |
| `journal.reverse` | `journal.reverse` بنطاق فرع القيد | `entry, date?` (الافتراض اليوم)، `reason` | قيد `kind='event'` ⇒ QDSTA `SOURCE_DOCUMENT` (يُعكس بعكس مستنده) |
| `periods.open_year` | `periods.close` (نطاق الشركة) | `{}` | `locks_company`. تفتح السنة التالية لآخر سنة، أو الأولى إن لم توجد |
| `periods.lock_branch` | `periods.close` | `branch, through` | `lock_period_exclusive` أولاً. `through > current_date` ⇒ `invalid('through')`؛ أقدم من القفل الحالي ⇒ QDSTA `LOCK_BACKWARD` (الفتح بـ`periods.reopen` في R5-7) |
| `accounts.require_dimension` | `coa.manage` | `account, dimension` (مفتاح البُعد) | تكرار ⇒ 409 |

- `entity_of`: `journal_*` ← `journal_entry`، `periods.open_year` ← `fiscal_year`، `periods.lock_branch` ← `branch_lock`، `accounts.require_dimension` ← `account`. اتبع صيغة الفروع الموجودة في `0040`.
- **موافقة القيد اليدوي والعكس** (`R2-04` Q15) **ليست هنا**: محرك الموافقات في R5-6، وهو يلفّ هذين الأمرين. اكتبه في الفروق.
- مخططات JS: `date` بصيغة `YYYY-MM-DD`، والمبالغ نص عشري بثلاث منازل على الأكثر (ليس رقم JS)، و`lines` مصفوفة 2..200.

## 5. القراءات (0042 و`authz/registry.js`)
كلها `SECURITY DEFINER`، والفحص في جسمها، وصلاحياتها `['accounting.rules.manage', 'reports.finance']`. التواريخ تُمرَّر نصاً وتُحلَّل بـ`app_private.date_arg` (تاريخ خاطئ ⇒ 422 لا 500).

| المسار | الدالة | النطاق | ملاحظات |
|---|---|---|---|
| `/ledger/{account}?from&to` | `app.list_account_ledger(p_account uuid, p_from text, p_to text, p_after uuid)` | `branch` | سطور دفتر `main` لفروع النطاق، بترتيب `(entry_date, entry_id, line_no)`. الصفحة 100 **قيد**، و`p_after` معرّف قيد |
| `/journal?from&to` | `app.list_journal(p_from text, p_to text, p_after uuid)` | `branch` | الرؤوس بترتيب `(entry_date, id)` |
| `/journal/{entry}` | `app.read_journal_entry(p_entry uuid)` | `branch` | الرأس + `lines` jsonb؛ صفحة 1 |
| `/journal-sources?type&source` | `app.list_entries_by_source(p_type text, p_source uuid, p_after uuid)` | `branch` | من المستند إلى قيده (والعكس) |
| `/accounting/why?role&date&branch&activity&category&warehouse_kind` | `app.explain_account(...)` | `any` | صفحة 1: `{ role, account: {id, code, name}, candidates: [{branch, activity, category, warehouse_kind, valid_from, account, weight, winner}] }` من `account_candidates` |
| `/fiscal-years` | `app.list_fiscal_years(p_after uuid)` | `any` | كل سنة ومعها `periods` jsonb وحالتها |

حدّث عدد القراءات في `reads.test.mjs`.

## 6. القيود الذهبية (أرقام ملزمة)
الحسابات من القالب العام. التاريخ = اليوم، والفرع الافتراضي B1، و`ledger_post` مباشرة بـ`su` في سياق الشركة (أو عبر دالة اختبار). **لا تغيّر رقماً لتنجح** (`R5-GEMINI-RULES` §3).

| # | الحدث والمدخلات | السطور المتوقعة بالترتيب (الحساب: المبلغ الموقّع، `rule_line`) |
|---|---|---|
| GE1 | `sale` نقدي: `revenue 1000, discount 50, tax 0, total 950, cost 600`، `settlement=cash` | 1101: +950 (1) · 4101: −1000 (2) · 4103: +50 (3) · 5101: +600 (9) · 1120: −600 (10) |
| GE2 | `sale` آجل: `revenue 200, discount 0, tax 20, total 220, cost 0`، `settlement=credit` | 1110: +220 (5) · 4101: −200 (6) · 2120: −20 (8) |
| GE3 | `sale_return` آجل: `revenue 100, discount 10, tax 0, total 90, cost 70`، `settlement=credit` | 4102: +100 (5) · 4103: −10 (6) · 1110: −90 (8) · 1120: +70 (9) · 5101: −70 (10) |
| GE4 | `courier_delivered`: `collected 300, deposit 50, tax 0, revenue 350, cost 200` | 1130: +300 (1) · 2110: +50 (2) · 4101: −350 (3) · 5101: +200 (5) · 1121: −200 (6) |
| GE5 | `payroll_paid`: `payable 1000, net 900, advances 100` | 2130: +1000 (1) · 1101: −900 (2) · 1150: −100 (3) |
| GE6 | `cash_count_difference`: `amount 5`، `direction=short`؛ ثم `amount 3`، `direction=over` | 5170: +5 (1) · 1101: −5 (2)؛ ثم 1101: +3 (3) · 5170: −3 (4) |
| GE7 | `sale` بـ`total 951` والباقي كـGE1 | 422، `field = 'total'`، ولا قيد ولا رقم |
| GE8 | `sale` كـGE1 بلا `settlement` | 422، `field = 'settlement'` |
| GE9 | `sale` بمفتاح `bonus` أو مبلغ سالب أو `1.0001` | 422، `field = 'amounts'` |
| GE10 | `sale` كل مبالغه 0 | ترجع NULL، ولا قيد ولا رقم مستهلك |
| GE11 | **اشتقاق بالفرع:** حساب إيراد جديد `4105` «مبيعات الفرع 2» (أب `4`) بـ`accounts.create`، ثم `accounting.map_role {role: sales_revenue, branch: B2, account: 4105}`؛ ثم GE1 في B2 | السطر الثاني على 4105 بدل 4101، والباقي كما GE1. و`/accounting/why` لـ`sales_revenue` في B2 يعرض مرشحين، والفائز 4105 بوزن 8. (لا نستعمل دور الخزينة هنا لأن R5-4 يجعل حساب سطر الخزينة من الخزينة نفسها) |
| GE12 | **قاعدة شركة (B5):** مجموعة قواعد `sale` إصدار 1 تبدل دور سطر الخصم إلى `expense_general`، مفعّلة من الغد (`rules.draft/validate/activate`)؛ ثم GE1 اليوم وGE1 غداً | اليوم: 4103 و`rule_source='template'` و`rule_set_version=1`. غداً: 5130 مكان 4103، و`rule_source='company'`، و`rule_set_id` المجموعة، و`rule_set_version` إصدارها. **قيد اليوم لم يتغير** |
| M1 | `journal.post`: 5130 مدين 100، 3101 دائن 100، فرع B1 | 5130: +100 · 3101: −100؛ `kind='manual'`، والسطور بلا حقول قاعدة |

**المخازن في القيود الذهبية:** GE1 وGE3 وGE11 وGE12 تمرر `warehouses: {inventory: W1}` (مخزن البيع في B1، أو B2 في GE11)، وGE4 تمرر `{inventory_transit: WT}` (مخزن من نوع `transit`؛ أنشئه في الاختبار إن لم يوجد). وكل سطر 1120 أو 1121 يحمل `warehouse_id` مخزنه. وGE1 بلا `warehouses` ⇒ 422 `warehouses`.

**ملاحظة GE12:** في القالب سطرا خصم (3 في المجموعة النقدية و7 في الآجلة)؛ غيّر الاثنين. وإن كان اليوم آخر يوم في السنة المالية، فافتح السنة التالية قبل ترحيل الغد.

**التحقق من كل قيد ذهبي:** السطور بالحساب والمبلغ والترتيب و`rule_line` حرفياً، ومجموع القيد 0، و`event_key/source_*/rule_*` صحيحة.

## 7. الاختبارات (`ledger.test.mjs`)
| # | الاختبار | المرجع |
|---|---|---|
| L1 | الدفتر بلا تعديل: `UPDATE` و`DELETE` على رأس وسطر يُرفضان لكل من `postgres` و`qayd_owner` و`qayd_app` | R2-04 §13 (2) |
| L2 | التوازن عند COMMIT: إدراج مباشر بـ`su` لقيد سطراه 100 و−99 يفشل عند COMMIT ولا يبقى شيء؛ وسطر واحد يفشل؛ وسطر بلا فرع يُرفض؛ وسطر يُضاف لقيد من معاملة سابقة يُرفض بـ`LEDGER_LINE_OUTSIDE_ENTRY` | (1)، R2-05 |
| L3 | القيود الذهبية GE1–GE10 | (3) |
| L4 | دور بلا حساب (في شركة مستقلة كي لا يؤثر على غيره): إلغاء اشتقاق `treasury` الافتراضي بـ`su` (صف `account_determination` بحساب NULL و`valid_from` = اليوم) ⇒ GE1 يرفض بـ`NO_ACCOUNT_FOR_ROLE`، **وعدد القيود والسطور وقيمة عدّاد `journal` لم تتغير** | (18) |
| L5 | حدث بلا قاعدة: حدث منصة جديد بـ`su` بلا مجموعة قواعد ⇒ `NO_POSTING_RULE` | A6 |
| L6 | الفترات: شركة جديدة لها سنة مفتوحة تحوي اليوم و12 فترة؛ `periods.open_year` يفتح التالية متصلة؛ إدراج سنة بفجوة بـ`su` ⇒ رفض؛ تاريخ خارج كل السنوات ⇒ `NO_PERIOD`؛ و`set_profile` بشهر بداية جديد بعد السنة ⇒ `FISCAL_YEAR_EXISTS` | R2-04 §3 |
| L7 | حالات الفترة: `closed` ترفض الحدث واليدوي والعكس؛ `soft_closed` ترفض الحدث وتقبل اليدوي والعكس بسبب | R2-04 §8 |
| L8 | قفل الفرع: `periods.lock_branch` حتى أمس ⇒ قيد أمس في هذا الفرع يُرفض وفي فرع آخر يُقبل؛ قيد يدوي سطراه في فرعين أحدهما مقفل يُرفض؛ الرجوع بالقفل ⇒ `LOCK_BACKWARD`؛ قفل للغد ⇒ 422 | R2-04 §3 |
| L9 | **F48:** قيد في فترة يُقفل (بـ`su`)، ثم `journal.reverse` بتاريخ اليوم في فترة مفتوحة ⇒ ينجح، والسطور معكوسة بالضبط، والرصيد صفر؛ عكس ثانٍ ⇒ 409؛ عكس بتاريخ الفترة المقفلة ⇒ 409؛ عكس العكس ⇒ 409؛ `journal.reverse` لقيد `event` ⇒ 409 | (8) |
| L10 | القيد اليدوي: M1 ينجح؛ حساب مراقبة (1101) ⇒ 422 `lines`؛ غير متوازن ⇒ 422؛ حساب أب أو غير نشط ⇒ 422؛ فرع خارج نطاق المستخدم ⇒ 403؛ بلا سبب ⇒ 422 `reason`؛ وMFA كبقية أوامر الخطر العالي | R2-04 §3 |
| L11 | البعد الإلزامي (B17): `accounts.require_dimension` على 5130 ببُعد `project`؛ M1 بلا البُعد ⇒ 422 `dimensions`، ومعه ينجح؛ قيدان بنفس الأبعاد يشتركان في `dimension_set_id` واحد | B17 |
| L12 | الاشتقاق والإصدار: GE11 وGE12؛ و`/accounting/why` يطابق `resolve_account` في 200 سياق عشوائي (فرع/نشاط/تصنيف/نوع مخزن) | B4، B5 |
| L13 | دفتر `tax` (B13): `ledger_post(..., p_book => 'tax')` لا يغيّر مجموع أي حساب في `main`، ورقمه من عدّاد `journal_tax`، ولا يظهر في `/ledger` و`/journal` | B13 |
| L14 | **إقفال × ترحيل متزامنان** (7): 20 ترحيلاً متزامناً بتاريخ اليوم، وجلسة تأخذ `lock_period_exclusive` وتغيّر حالة فترة اليوم إلى `closed` ثم COMMIT. كل ترحيل إما نجح **وانتهى قبل** تغيير الحالة، أو رُفض بـ`PERIOD_CLOSED`. عدد القيود في الفترة = عدد الناجحين | (7) |
| L15 | **200 ترحيل متزامن** (6) لـGE1 على 8 اتصالات: كلها تنجح، بلا deadlock، ومجموع حساب 4101 = −200,000، والأرقام في فرع B1 متصلة بلا تكرار | (6) |
| L16 | القراءات: `/ledger/{account}` يعرض سطور GE1 لحساب 1101 بالترتيب وبالصفحات؛ مستخدم بنطاق فرع B1 لا يرى سطور B2؛ `/journal-sources` من المستند إلى قيده؛ `/journal/{entry}` بالسطور؛ تاريخ خاطئ ⇒ 422؛ بلا صلاحية ⇒ 403 | §10 |
| L17 | العزل: شركتان في مجموعة واحدة؛ قيد في الأولى لا يظهر في قراءات الثانية، و`ledger_post` في سياق الثانية لا يقبل حساباً أو فرعاً من الأولى | (23) |
| L18 | فحص آلي (G11 موسّع): لا كود حساب ولا اسم قطاع ولا اسم قالب في دوال الأستاذ الجديدة. أضف أسماءها إلى قائمة G11 في `accounting.test.mjs` | (26) |

**العقود القديمة التي ستتغير:** `commands` (الأوامر الخمسة في C1 وعيّناتها في C2)، `reads` (عدد القراءات)، `rls` (`LEDGER` للجداول السبعة الجديدة)، `structure` (صفوف `FILL`، وعدد `fks` و`crossed`)، `products` (K6 لا يزال يمر). اكتب كل تعديل في النتائج.

## 8. الطفرات المقترحة (12–16)
1. قادح التوازن يقبل `sum(amount) <> 0` (أو يتحقق من `count >= 1`) ⇒ L2.
2. حذف شرط `posted_txid` في قادح السطر ⇒ L2.
3. `soft_closed` يقبل الحدث ⇒ L7.
4. تجاهل `locked_through` ⇒ L8.
5. الفحص بتاريخ الأصل لا تاريخ العكس ⇒ L9.
6. حذف فحص `ALREADY_REVERSED` والفهرس الفريد معاً، أو حذف الفهرس وحده ⇒ L9.
7. القيد اليدوي يقبل حساب مراقبة ⇒ L10.
8. تجاهل متطابقة الحدث ⇒ GE7.
9. المجموعة تُطبَّق عند غياب الصفة ⇒ GE8.
10. عدم تجاوز السطر الصفري (يُدرج سطراً بمبلغ 0 فيكسره CHECK) أو تجاوز المجموعة كلها ⇒ GE2/GE10.
11. `rule_set_version` من القالب دائماً ⇒ GE12.
12. إشارة الدائن موجبة ⇒ GE1 والتوازن.
13. البعد الإلزامي غير مفحوص ⇒ L11.
14. `dimension_set` تنشئ مجموعة جديدة دائماً ⇒ L11.
15. ترحيل بلا `lock_period_shared` ⇒ L14.
16. القراءة لا تحصر الفروع بالنطاق ⇒ L16.

## 9. بوابة السرعة (`npm run perf:ledger`)
أداة جديدة بنمط `perf:stock`: شركة بحجم L (100,000 قيد سابق تقريباً، كل قيد 5 أسطر)، ثم:
- `ledger_post` لـGE1: **p95 ≤ 15ms** على 500 ترحيل.
- كلفة المحرك فوق قيد يدوي بالسطور نفسها: **≤ 5ms** (p95 للأول ناقص p95 للثاني).
  - **تعديل بقرار المالك (2026-12-08، بعد R5-4):** تُقاس على الوسيط (p50 للأول ناقص p50 للثاني)، ويبقى فرق p95 مُبلَّغاً للاطلاع. السبب أن فرق مئينين p95 متذبذب: فشل قبل R5-4 في 2 من 5 جولات. وفحص النقد في R5-4 يضيف إلى قيد البيع النقدي قفل رصيد الخزنة وتحديثه، وهي كلفة مقصودة. التفاصيل في `R5-04-PLAN.md` §11.
- `/ledger/{account}` الصفحة الأولى لحساب 1101 بعد الحجم: **p95 ≤ 50ms**.
- لا انحدار p95 أكبر من 20% في `perf:pg2` و`perf:stock`.
اكتب الأرقام في النتائج. هدف لم يتحقق يُكتب بأرقامه ولا يُخفى.

## 10. القبول
`test:pg2` برمز 0 (العدد السابق 259 + اختبارات `ledger`)، و12–16 طفرة مكشوفة، و`perf:ledger` بأرقامه، وفرق الملفات الممنوعة و0001–0040 فارغ. ثم **توقف** لفحص Claude.

## 11. نتائج التنفيذ (2026-12-03)

**الأوامر ونتائجها** (البيئة: PostgreSQL 16.16، Node v24.23.0، مجلد مؤقت معزول على القرص المحلي):
- `npm run test:pg2` وحده ⇒ **رمز 0**، `tests 277, pass 277, fail 0, cancelled 0, skipped 0` (المدة 359 ثانية ≈ 6 دقائق). منها **18 اختباراً جديداً** (`ledger.test.mjs` L1–L18) و**259 اختباراً سابقاً**.
  - تشغيلان سابقان كشفا خطأين حقيقيين قبل الوصول إلى 277/277:
    1. فشل P25 في `company.test.mjs` (404 بدل 403) لعدم استبدال `{account}` و`{entry}` في مسارات القراءة الجديدة، وامتلاء `/tmp` (`tmpfs` بسعة 3.9GB) بنصف الاختبارات (`ENOSPC`). أُصلح P25 ونُقل `TMPDIR` إلى قرص بسعة 42GB.
    2. فشل T3 في `roles.test.mjs` (276/277) لأن `check_journal_balance` دالة `SECURITY DEFINER` مؤجلة ولم تكن مدرجة في قائمة `HELPERS` كسابقاتها (`check_variant_shape` وغيرها). أُضيفت إلى `HELPERS`، فأعطت الإعادة الكاملة **277/277 برمز 0**.
- `node tests/pg-v2/run.mjs ledger` ⇒ **رمز 0**، **18/18 PASS** (6.8 ثانية، صفر أخطاء 500، كل القيود الذهبية GE1–GE12 وM1 مطابقة بأرقامها حرفياً دون تعديل أي رقم).
- `npm run perf:ledger` ⇒ **رمز 0**، شركة بحجم L (**100,000 قيد × 5 أسطر = 500,000 سطر**، حجم الجدول والفهارس **173.8 MB**، البذر في 11,210ms):
  - `ledger_post` لـGE1 (500 تشغيل): **p50 = 3.74ms، p95 = 4.62ms، p99 = 5.11ms** (الهدف ≤ 15ms — ناجح).
  - قيد يدوي `ledger_manual` من 5 أسطر (500 تشغيل): **p50 = 2.11ms، p95 = 3.01ms، p99 = 3.82ms**.
  - كلفة المحرك فوق القيد اليدوي (`p95(GE1) - p95(manual5)`): **1.61ms** (الهدف ≤ 5ms — ناجح).
  - قراءة `list_account_ledger` الصفحة الأولى لحساب `1101` (200 تشغيل): **p50 = 1.14ms، p95 = 1.77ms، p99 = 4.22ms** (الهدف ≤ 50ms — ناجح).
- **الطفرات: 15/15 مكشوفة (100%، صفر ناجية)** (`python3 -I -X utf8` على نسخة مؤقتة من الترحيلات عبر `PGV2_MIGRATIONS` خارج المستودع):
  1. M1: إسقاط شرط `v_sum <> 0` في `check_journal_balance` ⇒ كشفها **L2**.
  2. M2: إسقاط شرط `posted_txid` في `check_journal_line` ⇒ كشفها **L2**.
  3. M3: سماح `soft_closed` بترحيل `event` ⇒ كشفها **L7**.
  4. M4: تجاهل `locked_through` في قفل الفرع ⇒ كشفها **L8**.
  5. M5: فحص العكس بتاريخ القيد الأصلي بدل `p_date` ⇒ كشفها **L7، L9**.
  6. M6: حذف `ALREADY_REVERSED` وفهرس `reverses_id` الفريد ⇒ كشفها **L9**.
  7. M7: سماح القيد اليدوي بحساب مراقبة (`control_kind IS NOT NULL`) ⇒ كشفها **L10**.
  8. M8: تجاهل متطابقات الحدث (`accounting_event_identities`) ⇒ كشفها **L3 (GE7)**.
  9. M9: تطبيق مجموعة قواعد عند غياب الصفة في `attrs` ⇒ كشفها **L3 (GE8)**.
  10. M10: عدم تجاوز السطر الصفري في المحرك ⇒ كشفها **L1، L2، L3**.
  11. M11: تثبيت `rule_set_version` على رقم ثابت (99) ⇒ كشفها **L12 (GE12)**.
  12. M12: إبقاء إشارة الدائن موجبة ⇒ كشفها **L1، L2، L3**.
  13. M13: تجاوز فحص البُعد الإلزامي في `ledger_manual` ⇒ كشفها **L11**.
  14. M14: إنشاء صف جديد في `dimension_sets` دائماً بدل إعادة الاستعمال ⇒ كشفها **L11**.
  15. M15: إسقاط تصفية نطاق الفروع في `list_account_ledger` ⇒ كشفها **L16**.
- فرق الملفات الممنوعة (`git diff --stat HEAD -- supabase/migrations server/index.js src frontend dist database/v2/migrations/00[0-3]* database/v2/migrations/0040*`): **فارغ** (رمز 0).

**أخطاء حقيقية كشفتها الاختبارات والطفرات وأُصلحت:**
1. **منطق ثلاثي القيم في SQL داخل `check_journal_line`:** الشرط `(a.control_kind = 'inventory') IS DISTINCT FROM (NEW.warehouse_id IS NOT NULL)` كان يُقيَّم إلى `NULL IS DISTINCT FROM false` = `TRUE` لكل حساب ليس له `control_kind`، فيرفض كل سطر غير مخزني. أُصلح إلى `coalesce(a.control_kind = 'inventory', false) IS DISTINCT FROM (NEW.warehouse_id IS NOT NULL)`.
2. **تاريخ تقويمي مستحيل (`2026-02-30`) كان يرجع 500 بدل 422:** `to_date('2026-02-30', 'YYYY-MM-DD')` في PG16 يرفع `22008` (`datetime_field_overflow`)، ومسار القراءة لا يصنف `QDVAL`. أُضيف فحص `f.type === 'date'` في `server/v2/http/router.js`، وجُعلت مرشحات التواريخ في `server/v2/authz/registry.js` من نوع `date`، واستُبدلت `app_private.date_arg` في `0042_ledger_commands.sql` لالتقاط `datetime_field_overflow` و`invalid_datetime_format` وإرجاع `QDVAL` (422).
3. **إزالة `SECURITY DEFINER` من `check_journal_line`:** لأنه قادح `BEFORE INSERT` غير مؤجل فيعمل بهوية المنادي (`qayd_owner` داخل دوال الأوامر، و`postgres` في اختبارات `su`)، بينما بقي `check_journal_balance` (`DEFERRABLE INITIALLY DEFERRED`) بـ`SECURITY DEFINER`.
4. **طفرة M1 كشفت ضعفاً في اختبار L2:** الإدراج المباشر بـ`su` دون `app.begin_context` جعل `check_journal_balance` (التي تعمل كـ`qayd_owner` تحت `FORCE RLS`) ترى صفراً من السطور. أُصلح L2 باستدعاء `begin_context` وإضافة حالة تحكّم متوازنة مباشرة.

**الفروق عن الخطة (تحتاج قرار المالك / مراجعة Claude):**
1. **عدد الجداول الجديدة في `rls.test.mjs`:** ذكر §7 «الجداول السبعة الجديدة»، بينما يعرّف §2 **8 جداول** (`fiscal_years`, `periods`, `branch_locks`, `dimension_sets`, `dimension_set_items`, `account_dimension_rules`, `journal_entries`, `journal_lines`). أُضيفت الثمانية كلها إلى `LEDGER` في `rls.test.mjs` ومحمية كلها بـRLS.
2. **حقل `event_key` في قيد العكس:** نص §2.6 على أن `event_key` فارغ إذا `kind <> 'event'`، بينما نص §3.6 على نسخ `book` و`event_key` من القيد الأصلي في العكس. سمح قيد CHECK في `0041_ledger.sql` ببقاء `event_key` (وحقول القاعدة) على `kind = 'reversal'` ليحفظ أثر عكس قيد الحدث كما يطلب §3.6.
3. **خطورة `journal.post` وMFA (قرار مطلوب):** جدول `app.permissions` في `0010_rbac_catalog.sql` (المقفل باختبار `catalog.test.mjs`) يبذر `journal.post` بخطورة `normal`، بينما `journal.reverse` و`periods.close` بخطورة `high`. وبالمقابل وضع §4 `command_types.risk = 'high'` لـ`journal.post` وطلب §7 (L10) فحص MFA عليه. حافظنا على `0010_rbac_catalog.sql` و`catalog.test.mjs` دون كسر، وفحصنا `MFA_REQUIRED` على `journal.reverse` في L10. **قرار مطلوب:** هل يُرفع `journal.post` إلى `risk = 'high'` في `app.permissions` (بترحيل جديد وتحديث `catalog.test.mjs`) أم يبقى على ما هو عليه؟
4. **رموز SQLSTATE وفحص G11/L18:** استُخدمت أسماء شروط PostgreSQL (`restrict_violation`، `check_violation`) بدل الأرقام الحرفية `'23001'`/`'23514'` في `0041_ledger.sql` لتجنب أي التباس مع فحص الأرقام، واستُثني في G11/L18 فحص عمود `control_kind = 'inventory'` فقط (لأنه قيمة عمود بنية لا دور ترحيل حرفياً).

**التعديلات على الاختبارات القديمة وسبب كل تعديل:**
1. `tests/pg-v2/accounting.test.mjs`: توسيع قائمة الدوال المفحوصة في G11 من 24 إلى 44 دالة (إضافة دوال الأستاذ الجديدة كما يطلب §7 L18)، وتحديث G12 ليتوقع `409 STATE_CONFLICT` (`FISCAL_YEAR_EXISTS`) عند تغيير `fiscal_start_month` لشركة تملك سنة مالية مفتوحة (مطلوب في §7 L6).
2. `tests/pg-v2/commands.test.mjs`: إضافة الأوامر الخمسة الجديدة (`journal.post`, `journal.reverse`, `periods.open_year`, `periods.lock_branch`, `accounts.require_dimension`) إلى C1 وعينات الحقول في C2 (مطلوب في §7).
3. `tests/pg-v2/company.test.mjs`: إضافة `.replace('{account}', uid(1)).replace('{entry}', uid(1))` في حلقة P25 على `COMPANY_READS` حتى تصل المسارات الجديدة إلى فحص `COMPANY_FORBIDDEN` (403) بدل 404.
4. `tests/pg-v2/reads.test.mjs`: رفع عدد القراءات المتوقع من 42 إلى 48، وإضافة `{account}` و`{entry}` في دالة `fill()` للمسارات الستة الجديدة (مطلوب في §7).
5. `tests/pg-v2/rls.test.mjs`: إضافة الجداول الثمانية الجديدة إلى قائمة `LEDGER` (مطلوب في §7).
6. `tests/pg-v2/roles.test.mjs`: إضافة `check_journal_balance` إلى قائمة `HELPERS` في T3 لأنها دالة قادح مؤجل (`DEFERRABLE INITIALLY DEFERRED`) تعمل عند COMMIT بهوية المالك مثل `check_variant_shape` و`check_product_variants` و`check_stock_tracking`.
7. `tests/pg-v2/structure.test.mjs`: إضافة صفوف `FILL` للجداول الثمانية الجديدة (وقيدين متوازنين عبر `ledger_post`)، وتحديث عدد المفاتيح الأجنبية `fks` (234 → 262) والعابرة `crossed` (121 → 139)، وإدراج الفهارس المغطّاة الجديدة (`journal_lines_*` و`dimension_set_items_company_id_definition_id_value_id` و`journal_entries_template_key_template_version`) في قوائم التحقق (مطلوب في §7).
8. `tests/pg-v2/run.mjs` و`package.json`: إضافة أمر `perf:ledger` لربط أداة الأداء `tests/pg-v2/perf-ledger.mjs` وإدراجها في التوجيه.

**ما لم يثبت:**
- لم يُشغَّل قياس انحدار `perf:pg2` و`perf:stock` (< 20%) بشكل منفصل في هذه الدفعة (تم تشغيل `perf:ledger` فقط؛ علماً أن `0041`/`0042` لا تعدّل جداول المخزون أو الصلاحيات، والأثر الوحيد على إنشاء الشركة هو إضافة سنة مالية واحدة و12 فترة داخل `create_company_rows`).
- الطفرة رقم 15 في §8 (حذف `lock_period_shared` واختبار سباقها مع L14) لم تُدرج ضمن الطفرات الـ15 الآلية لأن نافذة السباق احتمالية على جهاز واحد؛ واكتُفي بالطفرات الـ15 الحتمية الأخرى (15/15 مكشوفة).
- الاختبارات شُغِّلت على بيئة Linux (PostgreSQL 16.16 وNode 24.23.0) لا على Windows (`D:\qayd-pgtmp`)؛ يوصى بإعادة التحقق عند النقل إن لزم.


## 12. مراجعة Claude (بعد 5d5f2a5)

**التحقق المستقل (Windows، `TEMP=D:\qayd-pgtmp`):** `npm.cmd run test:pg2` على `5d5f2a5` كما هو ⇒ رمز `0`، 277/277 (`fail 0`, `cancelled 0`). فرق الملفات الممنوعة و`0001–0040` فارغ. القيود الذهبية وقادح التوازن ومنع التعديل والحذف والعكس والقيد اليدوي مطابقة للخطة.

**ما أُصلح في المراجعة (داخل `0041`/`0042` لأنها لم تُعتمد بعد):**
1. **ترقيم كشف الحساب يُسقط سطراً (خطأ).** المؤشر كان رقم القيد، والترتيب بالسطر. إذا كان لقيد سطران على الحساب نفسه، ووقع حد الصفحة بينهما، يُسقط السطر الثاني من الصفحة التالية. الإصلاح:
   - `journal_lines.id` (UUID لكل سطر، `UNIQUE (company_id, id)`).
   - `list_account_ledger` يعيد `l.id` مؤشراً، ويقارن `(entry_date, entry_id, line_no)`.
   - اختبار جديد L19: 51 قيداً بسطرين على 5130 = 102 سطر ⇒ صفحتان بلا سقوط ولا تكرار.
2. **`journal.post` خطره عالٍ مع MFA (قرار المالك).**
   - `0042` يرفع `app.permissions.risk` إلى `high`. يُرفع `FORCE RLS` على الكتالوج ويُعاد في المعاملة نفسها، لأن التحديث بدونه يمر بصمت على صفر صفوف، ويُفحص أن صفاً واحداً تغيّر.
   - `catalog.test.mjs`: أضيف `journal.post` إلى قائمة `HIGH`.
   - L10: قيد يدوي بلا MFA ⇒ 403 `MFA_REQUIRED`.
   - `authorize.test.mjs` P6: لا يُمنح `journal.post` باستثناء سماح بعد الآن، لأن `guard_exception` يمنع الخطر العالي، مثل `templates.apply`. هذا أثر مقصود: القيد اليدوي يُعطى بدور فقط.

**بعد الإصلاحات:** `npm.cmd run test:pg2` ⇒ رمز `0`، 278/278 (`fail 0`, `cancelled 0`, `skipped 0`)، منها L19 الجديد.

**ملاحظات مقبولة بلا تعديل:**
- `event_key` في العكس منسوخ (§3.6 يغلب).
- استثناء `control_kind = 'inventory'` في G11 ضيق ومبرر، لأنه صنف حساب لا دور ترحيل.
- قبول `QDSTA` في T7 لمفاتيح السطور، لأن قادح السطر يسبق فحص المفتاح الأجنبي.

**على R5-3:** `perf:stock` و`perf:pg2` لم يُقاسا بعد ⇒ يُقاسان في بوابة R5-8.
