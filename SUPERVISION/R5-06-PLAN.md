# R5-06 — الموافقات والمصروفات والرواتب والسلف (خطة للتنفيذ)

**الحالة:** خطة كتبها Claude، ينفّذها Gemini بعد R5-5.
**الأساس:** `R5-PLAN.md` (R5-6، G8، G9) · `R2-04` (§9 الموافقات، §5 المصروف والراتب والسلفة، Q15، §13 البنود 4، 19، 20، 21، 25) · `R2-01` Q2 (`companies.sod_mode`) · `R5-04-PLAN.md` (الخزائن والأطراف).
**الترحيلان:** `0048_approvals_payroll.sql` و`0049_approval_payroll_commands.sql`. **الاختبار:** `tests/pg-v2/approvals.test.mjs` و`tests/pg-v2/payroll.test.mjs`.

## 1. بكلام بسيط
- **الموافقات:** بعض العمليات (قيد يدوي، عكس، شطب دين، إعادة فتح شهر، رواتب) لا تُنفَّذ فوراً. تُحفظ طلباً، وتنتظر معتمداً، ثم تُنفَّذ بالضبط كما طُلبت. ولو تغيّر الطلب بعد موافقة، تُلغى الموافقات.
- **الرواتب** (يغلق F46 للراتب): اليوم صرف الراتب ينقص الخزينة بلا قيد. بعد R5-6: إعداد المسير، ثم اعتماده (قيد استحقاق)، ثم صرفه (قيد دفع يخصم السلف). والخزينة = الدفتر.

## 2. محرك الموافقات
### 2.1 الجداول
| الجدول | الأعمدة الجوهرية | قيود |
|---|---|---|
| `approval_policies` | `company_id, id, operation, version, branch_id?, min_amount numeric(18,3)?, status, valid_from, created_by, version_row` | `operation` من قائمة ثابتة (§2.2)؛ سياسة جديدة = صف جديد بإصدار أعلى، والقديمة `retired` (لا تعديل) |
| `approval_steps` | `company_id, policy_id, step_no, permission_key, approvers_required` | `step_no` 1..5؛ `approvers_required` 1..3؛ `permission_key` FK إلى `permissions` |
| `approval_requests` | `company_id, id, operation, payload jsonb, content_hash, amount?, branch_id?, policy_id, requested_by, status, current_step, deadline, result jsonb?, version, created_at` | `status IN ('pending','approved','rejected','invalidated','cancelled')`؛ `content_hash = md5(payload::text)`؛ فهرس «موافقاتي» `(company_id, status, deadline, id) WHERE status='pending'` |
| `approval_decisions` | `company_id, request_id, step_no, actor_id, decision, reason?, created_at` | PK `(company_id, request_id, step_no, actor_id)`؛ إدراج فقط |

### 2.2 العمليات التي تقبل سياسة
`journal.post`، `journal.reverse`، `receivables.write_off`، `periods.reopen` (يستعمله R5-7)، `payroll.approve`، `expenses.create`.
**السياسات الافتراضية** (Q15) لكل شركة جديدة وللموجودة باستكمال، من جدول منصة `default_approval_policies (operation, permission_key)`:

| العملية | خطوة واحدة بصلاحية |
|---|---|
| `journal.post` | `approvals.manage` |
| `journal.reverse` | `approvals.manage` |
| `receivables.write_off` | `writeoff.approve` |
| `periods.reopen` | `periods.reopen` |

`expenses.create` و`payroll.approve` **بلا سياسة افتراضية** (يفعّلها المالك بحد مبلغ). الراتب له اعتماده الخاص (`payroll.approve`).
`apply_accounting_template` (CREATE OR REPLACE) تنسخ السياسات الافتراضية.

### 2.3 البوابة `app_private.approval_gate(p_op uuid, p_operation text, p p jsonb, p_amount numeric, p_branch uuid) RETURNS jsonb`
يناديها **أول سطر** في معالج كل عملية من §2.2 (CREATE OR REPLACE للمعالجات الموجودة: `do_journal_post`، `do_journal_reverse`، `do_receivables_write_off`؛ والجديدة تناديها من البداية):
1. إن كان الاستدعاء من تنفيذ طلب معتمد (متغير جلسة محلي `app.approval_request` = معرّف الطلب، و`content_hash` يطابق) ⇒ ارجع NULL ليكمل المعالج.
2. السياسة الفعالة للعملية (الأحدث `valid_from ≤ now()`، والأخص بالفرع، و`amount ≥ min_amount`). لا سياسة ⇒ NULL (تنفيذ مباشر مع التدقيق العادي).
3. وإلا: أنشئ طلباً `pending` بالحمولة والبصمة وإصدار السياسة، وارجع `{"type": "approval_request", "id": ...}`. **المعالج يرجع هذا فوراً بلا أي أثر مالي.**

### 2.4 الأوامر
| الأمر | الصلاحية | الحمولة | ملاحظات |
|---|---|---|---|
| `approvals.set_policy` | `approvals.manage` (نطاق الشركة) | `operation, branch?, min_amount?, steps[{permission, approvers}]` | **حد بلا معتمد قادر ⇒ رفض عند الحفظ:** لكل خطوة، عدد الأعضاء النشطين الذين يملكون الصلاحية بنطاق يغطي الفرع ≥ `approvers_required` (وفي `enforced` بلا عدّ مقدم الطلب المحتمل؛ اكتب طريقتك)، وإلا QDSTA `NO_CAPABLE_APPROVER` |
| `approvals.decide` | صلاحية الخطوة الحالية بنطاق فرع الطلب | `request, decision, reason?` | قفل الطلب `FOR UPDATE` أولاً؛ ليس `pending` ⇒ QDSTA `REQUEST_CLOSED`. **SoD:** في `enforced` مقدم الطلب لا يعتمد (`SELF_APPROVAL`)؛ في `self_approval_logged` يجوز بسبب إلزامي. الرفض يغلق الطلب. آخر موافقة في آخر خطوة ⇒ ينفّذ المعالج الأصلي **في المعاملة نفسها** بالحمولة المحفوظة، مع ضبط `app.approval_request`، ويحفظ نتيجته في `result` |
| `approvals.cancel` | مقدم الطلب | `request` | `pending` فقط |

- **إعادة كل الفحوص عند التنفيذ:** المعالج الأصلي يعيد فحص الفترة والصلاحية والنقد... كأنه أول مرة. فشلٌ وقتها ⇒ الأمر يفشل ويبقى الطلب `pending`.
- **صلاحية التنفيذ:** المعالج الأصلي يفحص صلاحية **مقدم الطلب** لا المعتمد. شغّله بسياق المقدم أو مرّر الفاعل صراحة؛ واكتب طريقتك في النتائج.
- **انتهاء المهلة:** لا اعتماد تلقائي أبداً. القراءة تُظهر المتأخر، والتنبيه مع outbox لاحقاً.
- **الإبطال:** تعديل مستند له طلب `pending` (`expenses.update` هنا) ⇒ الطلب `invalidated` وقراراته لا تُحتسب، وطلب جديد بالبصمة الجديدة.
- **تغيير السياسة لا يمس الطلبات القائمة:** الطلب يقرأ خطواته بـ`policy_id` المحفوظ.
- **رمز موافقة POS اللحظي** ليس هنا (R6، G9).

## 3. المصروفات
`expenses (company_id, id, branch_id, expense_date, role, net, tax, total, settlement, party_id?, treasury_id?, description, status, entry_id?, year, no, version)`:
- `role` دور مصروف من أدوار نوعها `expense` (افتراض `expense_general`). **الحساب من الاشتقاق** لا كود.
- `settlement = cash` يلزمه `treasury_id`؛ `credit` يلزمه `party_id` بدور `supplier`.
- `status IN ('pending_approval','posted')`.

| الأمر | الصلاحية | الحمولة | القيد |
|---|---|---|---|
| `expenses.create` | `expenses.create` على الفرع | `branch, date, role?, net, tax?, settlement, treasury?, party?, description` | البوابة أولاً. ثم حدث `expense` بمجموعته، **ودور المصروف من الحمولة**: إن كان غير `expense_general` فأضف السياق `role_overrides` |
| `expenses.update` | منشئه | `expense` + الحقول | `pending_approval` فقط؛ يبطل الطلب (§2.4) |

**تبديل دور سطر (`role_overrides`)، قرار محسوم:** قاعدة `expense` تذكر `expense_general`. بدل قاعدة لكل نوع مصروف، يقبل `ledger_post` (CREATE OR REPLACE) سياقاً `role_overrides: {"expense_general": "<دور آخر>"}` بثلاثة شروط:
1. الدور الأصلي **غير محمي** (حسابه ليس مراقبة)، وإلا `invalid('role_overrides')`.
2. البديل أنواع حسابه ضمن أنواع الدور الأصلي (هنا `expense`)، وإلا `invalid('role_overrides')`.
3. حساب البديل يُشتق وقت الترحيل؛ لا حساب ⇒ `NO_ACCOUNT_FOR_ROLE`.

التوازن الرمزي لا يتأثر لأن المبلغ والجانب لا يتغيران. والسطر يحفظ `rule_line` الأصلي، فـ«لماذا هذا الحساب؟» تبقى ممكنة. اكتبه في الفروق.

## 4. الرواتب والسلف (نسخة بسيطة، G8)
| الجدول | الأعمدة الجوهرية | قيود |
|---|---|---|
| `payroll_runs` | `company_id, id, branch_id, month date, status, gross_total, prepared_by, approved_by?, paid_by?, accrual_entry_id?, payment_entry_id?, version` | `month` أول يوم في الشهر؛ `status IN ('draft','approved','paid')` |
| `payroll_lines` | `company_id, run_id, employee_id, month, base, allowances, deductions, advance_deduction, payable, net` | `UNIQUE (company_id, employee_id, month)` (بند القبول 25: راتب الشهر مرتين ⇒ رفض)؛ `payable = base + allowances − deductions`؛ `net = payable − advance_deduction`؛ الكل `≥ 0` ويُفحص قبل الإدراج |
| `employee_advances` | `company_id, id, employee_id, amount, granted_at, treasury_id, entry_id, recovered numeric(18,3) DEFAULT 0, version` | `0 ≤ recovered ≤ amount` |

- الموظف = طرف بدور `employee` (`parties.add_role`).
- **لا بيانات راتب ثابتة في R5:** المبالغ تُدخل في `payroll.prepare` لكل موظف. عناصر الراتب بالساعة والقطعة مع C13 (الموجة 2).

| الأمر | الصلاحية | الحمولة | القيد |
|---|---|---|---|
| `advances.grant` | `payroll.manage` | `employee, amount, treasury, date` | `advance_granted`: م `employee_advances` · د خزينة |
| `payroll.prepare` | `payroll.manage` | `branch, month, lines[{employee, base, allowances?, deductions?, advance_deduction?}]` | بلا قيد. `advance_deduction ≤` (Σ سلف الموظف − المسترد)، وإلا `invalid('advance_deduction')` |
| `payroll.approve` | `payroll.approve`؛ SoD `payroll.manage × payroll.approve` (المعتمد ≠ المُعد في `enforced`) | `run` | `payroll_accrued` بمبلغ Σ `payable`: م `payroll_expense` · د `payroll_payable` |
| `payroll.pay` | `payroll.approve` أو `payments.disburse` | `run, treasury, date` | `payroll_paid` بمبالغ `payable = Σ payable`، `net = Σ net`، `advances = Σ advance_deduction`؛ ويزيد `recovered` للسلف بالأقدم أولاً |

## 5. القيود الذهبية
الدرج D1 (1101) برصيد كافٍ. الموظف E1.

| # | العملية | المتوقع |
|---|---|---|
| W1 | `advances.grant` 200 لـE1 من D1 | 1150 +200 · 1101 −200 (D1) |
| W2 | `payroll.prepare` لـE1: `base 1000, allowances 100, deductions 50, advance_deduction 200`، ثم `payroll.approve` | `payable` 1050، `net` 850؛ 5120 +1050 · 2130 −1050 |
| W3 | `payroll.pay` من D1 | 2130 +1050 · 1101 −850 (D1) · 1150 −200؛ سلفة E1 `recovered` = 200؛ **رصيد D1 = سطوره** (F46) |
| W4 | `expenses.create` نقدي `net 40` من D1 | 5130 +40 · 1101 −40 (D1) |
| W5 | `expenses.create` آجل لمورد V1 `net 70` | 5130 +70 · 2101 −70 (V1)، وبند دائن مفتوح 70 |

## 6. الاختبارات
| # | الاختبار | المرجع |
|---|---|---|
| A1 | `journal.post` في شركة سياستها الافتراضية ⇒ يرجع طلباً بلا قيد؛ `approvals.decide` من معتمد ⇒ القيد يُرحَّل بالحمولة المحفوظة بالضبط | Q15 |
| A2 | **تعديل بعد موافقة أولى ⇒ إبطال:** سياسة مصروف بخطوتين؛ موافقة أولى؛ `expenses.update` ⇒ الطلب `invalidated`، وطلب جديد يبدأ من الخطوة 1 | (19) |
| A3 | **موافقتان أخيرتان متزامنتان ⇒ ترحيل واحد:** خطوة تحتاج معتمداً واحداً، ومعتمدان يقرران معاً ⇒ قيد واحد، والآخر 409 | (20) |
| A4 | **المنشئ يعتمد في `enforced` ⇒ رفض**؛ وفي `self_approval_logged` ينجح بسبب، وبلا سبب ⇒ 422 | (21)، Q2 |
| A5 | **حد بلا معتمد قادر ⇒ رفض عند الحفظ:** خطوة تحتاج معتمدين اثنين بصلاحية لا يملكها إلا واحد ⇒ 409 | R5-PLAN §7 |
| A6 | إعادة الفحص عند التنفيذ: طلب قيد يدوي، ثم تُقفل فترته، ثم الموافقة الأخيرة ⇒ 409 `PERIOD_CLOSED`، والطلب يبقى `pending`، ولا قيد | R2-04 §9 |
| A7 | تغيير السياسة بعد الطلب لا يغيّر خطواته | R2-04 §9 |
| A8 | لا اعتماد تلقائي: طلب انتهت مهلته يبقى `pending`، ويظهر في «موافقاتي» متأخراً | R2-04 §9 |
| A9 | الرفض يغلق الطلب، وقرار على طلب مغلق ⇒ 409 | |
| R1 | W1–W5 بأرقامها | (3) |
| R2 | **راتب الشهر نفسه مرتين** لنفس الموظف (في مسيرين) ⇒ رفض 409 | (25) |
| R3 | SoD الرواتب: المُعد يعتمد في `enforced` ⇒ رفض | R2-04 §9 |
| R4 | خصم سلفة أكبر من المتبقي ⇒ 422؛ سلفتان تُستردان بالأقدم أولاً | |
| R5 | **F46 للراتب:** بعد W3 كل خزينة = سطورها، والراتب له قيدان مرتبطان بالمسير | (4) |
| R6 | صرف مسير غير معتمد ⇒ 409؛ صرف مرتين ⇒ 409 | |
| R7 | `role_overrides`: دور مصروف آخر ينجح؛ دور محمي (`treasury` مثلاً) ⇒ 422؛ دور من نوع آخر ⇒ 422 | §3 |

## 7. الطفرات المقترحة (12–16)
1. البوابة لا تقارن `content_hash` عند التنفيذ ⇒ A2.
2. الإبطال لا يحدث عند `expenses.update` ⇒ A2.
3. `approvals.decide` بلا قفل الطلب ⇒ A3.
4. SoD الموافقات لا يُفحص ⇒ A4.
5. `self_approval_logged` بلا سبب يُقبل ⇒ A4.
6. حفظ السياسة بلا فحص المعتمد القادر ⇒ A5.
7. التنفيذ بلا إعادة فحص الفترة (تجاوز الفحص عند `app.approval_request`) ⇒ A6.
8. الطلب يقرأ أحدث سياسة لا المحفوظة ⇒ A7.
9. `UNIQUE (employee, month)` محذوف ⇒ R2.
10. SoD الرواتب لا يُفحص ⇒ R3.
11. خصم السلفة بلا حد ⇒ R4.
12. الاسترداد بالأحدث أولاً ⇒ R4.
13. `payroll.pay` يرحّل `net` بدل `payable` على 2130 ⇒ W3.
14. `role_overrides` يقبل دوراً محمياً ⇒ R7.

## 8. القبول
`test:pg2` برمز 0، و12–16 طفرة مكشوفة، وفرق الملفات الممنوعة و0001–0047 فارغ.

## 9. نتائج التنفيذ (2026-12-09)
الملفات: `0048_approvals_payroll.sql` و`0049_approval_payroll_commands.sql` و`tests/pg-v2/approvals.test.mjs` (9 اختبارات) و`tests/pg-v2/payroll.test.mjs` (8 اختبارات)، وسجلّا الخادم (9 أوامر وقراءة `approvals`)، وتحديث الاختبارات القائمة.

### 9.1 قرارات التنفيذ (فروق عن النص أو تفاصيل لم يحددها)
1. **البوابة بعد فحص صلاحية المقدم لا أول سطر:** من لا يملك العملية يُرفض 403 ولا يُنشئ طلباً. باقي التحقق (التوازن، الفترة، النقد) يجري عند التنفيذ فقط، فطلب قيد لفترة مقفلة يُقبل طلباً ويفشل عند الموافقة الأخيرة (A6). للمصروف والشطب: التحقق من المدخلات قبل البوابة.
2. **التنفيذ بلا تبديل السياق:** توقيع السياق محجوز لـ`qayd_auth` (G7)، فالمعالج يعمل بسياق المعتمد، و`require_actor` يفحص صلاحية **المقدم** الآن عبر `app_private.decide` (بلا MFA: اجتازه وقت الطلب). المقدم المسحوبة صلاحيته ⇒ 403 والطلب `pending` (A6).
3. **حماية مسار التنفيذ:** قبل استدعاء المعالج يُعلَّم الطلب `executing_op = عملية القرار`، والبوابة و`approval_requester` لا يقبلان `app.approval_request` إلا مع هذا العلم والعملية الجارية؛ ضبط المتغير من خارج القرار ⇒ `APPROVAL_MISMATCH` (A9).
4. **البصمة:** `md5(payload::text)`. حمولة المصروف تُبنى من الصف بشكل ثابت (`expense_payload`)، فتغيير الصف خارج الأمر يكسر البصمة ⇒ `CONTENT_CHANGED` (A2).
5. **`approvals.set_policy` بخطوات فارغة = تقاعد بلا بديل** (تعطيل الموافقة للعملية والفرع). لا عمود `version_row`: السياسة لا تُعدَّل أصلاً (قادح يسمح بـ`active → retired` فقط) والإصدار `version`.
6. **المعتمد القادر:** يُعدّ الأعضاء الذين يعيد لهم `decide` القيمة `ok` للصلاحية والفرع؛ في `enforced` يلزم `approvers + 1` (المقدم المحتمل لا يُحتسب). الصلاحية من نوع `write` غير جماعية.
7. **معتمد واحد مرة واحدة في الطلب** (لا يقرر خطوتين) ⇒ `ALREADY_DECIDED`، وإلا صارت الخطوتان شخصاً واحداً.
8. **المهلة 72 ساعة** ثابتة (`deadline`)، والمتأخر يظهر `overdue` بلا اعتماد تلقائي. التنبيه مع outbox لاحقاً.
9. **قراءة «موافقاتي» `app.list_approval_requests`** (مسار `/approvals`، مرشح `status`): لمن يملك `approvals.manage` أو `writeoff.approve` أو `payroll.approve` أو `reports.finance`، تعرض كل طلبات الشركة مع `can_decide` و`overdue`. حالة مجهولة ⇒ قائمة فارغة (مسار القراءة يحوّل QDVAL إلى 500، و`errors.js` خارج المهمة).
10. **السياسات الافتراضية** من `default_approval_policies` عبر `seed_approval_policies` داخل `apply_accounting_template` (CREATE OR REPLACE) وباستكمال للشركات القائمة؛ لا تُكرَّر عند إعادة تطبيق القالب.
11. **`role_overrides`:** المصدر والبديل نشطان، كلاهما بلا `control_kind` ولا `account_from_treasury` ولا تقريب، و`account_types` للبديل ضمن المصدر، وإلا `invalid('role_overrides')`. `rule_line` يبقى الأصلي. دور المصروف الافتراضي يُشتق من سطر `net` في القاعدة الفعالة لحدث `expense` (`event_role`) لا اسم ثابت (G11).
12. **المصروف النقدي:** الخزينة بالعملة الأساسية وفي فرع المصروف؛ الآجل لمورد نشط. رقم المصروف `(branch, year, no)`. `expenses.update` للمنشئ وحده وللمعلّق فقط.
13. **الرواتب:** تاريخ الاستحقاق = الأقل من آخر يوم في الشهر وتاريخ العملية؛ خزينة الصرف بالعملة الأساسية وفي فرع المسير. المتاح من السلف = غير المسترد − خصومات المسيرات غير المصروفة (حجز). تكرار راتب الشهر يرفضه `UNIQUE (company_id, employee_id, month)` نفسه ⇒ QDSTA `PAYROLL_DUPLICATE`. فصل المهام من `sod_rules` و`companies.sod_mode`: في `self_approval_logged` يجوز للمُعد بسبب (`payroll_self_approved`). الصرف لمن يملك `payroll.approve` أو `payments.disburse`.
14. **فاعل القيود** المنفَّذة بموافقة = المعتمد (المستخدم الحالي)، والمقدم محفوظ في الطلب.
15. **تعديلات الاختبارات القائمة:** `ledger` و`payments` و`commands` (C1) تُتقاعد فيها السياسات الافتراضية قبل القيد اليدوي/العكس/الشطب لتختبر الأمر المباشر (الموافقة في `approvals.test.mjs`).

### 9.2 الاختبارات
| # | الاختبار | النتيجة |
|---|---|---|
| A1 | السياسات الأربع الافتراضية؛ قيد يدوي ⇒ طلب بلا قيد، والقرار ⇒ القيد بالحمولة نفسها (5130 +12.5 · 3101 −12.5)؛ والعكس كذلك | ✔ |
| A2 | سياسة مصروف بخطوتين؛ التعديل بعد موافقة ⇒ `invalidated` وطلب جديد من الخطوة 1؛ غير المنشئ 403؛ تغيير الصف خارج الأمر ⇒ `CONTENT_CHANGED` | ✔ |
| A3 | موافقتان متزامنتان (3 مرات) ⇒ قيد واحد و409 | ✔ |
| A4 | `enforced` ⇒ `SELF_APPROVAL`؛ `self_approval_logged` بلا سبب 422 وبسبب ينجح ويُسجَّل | ✔ |
| A5 | 3 مطلوبون ومالكان قادران ⇒ 409؛ `enforced` يطلب +1؛ إصدارات `retired/active`؛ صلاحية قراءة 422؛ تعديل السياسة بـ`su` ⇒ رفض | ✔ |
| A6 | قفل الفرع بعد الطلب ⇒ `PERIOD_CLOSED` والطلب `pending` بلا قرار؛ مقدم سُحبت صلاحيته ⇒ 403 | ✔ |
| A7 | سياسة جديدة بمعتمدَين لا تمس الطلب القديم؛ طلب جديد بخطوتين ومعتمد الأولى لا يقرر الثانية | ✔ |
| A8 | متأخر يبقى `pending` ويظهر `overdue` ويُعتمد يدوياً؛ الكاشير 403 | ✔ |
| A9 | الرفض يغلق؛ قرار على مغلق 409؛ الإلغاء للمقدم وحده (404 لغيره)؛ المحاسب 403؛ ضبط المتغير من الخارج ⇒ `APPROVAL_MISMATCH` | ✔ |
| R1 | W1: 1150 +200 · 1101 −200 (D1)؛ W2: `payable` 1050 `net` 850، 5120 +1050 · 2130 −1050؛ W3: 2130 +1050 · 1101 −850 · 1150 −200، `recovered` 200؛ W4: 5130 +40 · 1101 −40؛ W5: 5130 +70 · 2101 −70 وبند دائن 70 | ✔ |
| R2 | الشهر مرتين ⇒ 409 `PAYROLL_DUPLICATE`؛ تكرار الموظف في المسير أو يوم غير الأول ⇒ 422 | ✔ |
| R3 | المُعد يعتمد في `enforced` ⇒ 409 `SOD_CONFLICT`؛ في `self_approval_logged` بسبب فقط | ✔ |
| R4 | خصم > المتبقي أو > المستحق ⇒ 422؛ المحجوز في مسير غير مصروف لا يُخصم مرتين؛ الاسترداد بالأقدم (100/100، 150/30) | ✔ |
| R5 | F46: كل خزينة = سطورها وكل طرف = سطوره؛ للمسير قيدان مصدرهما المسير؛ 2130 صفر بعد الصرف | ✔ |
| R6 | صرف غير معتمد ⇒ `RUN_NOT_APPROVED`؛ صرف مرتين ⇒ `RUN_PAID` | ✔ |
| R7 | `maintenance_cost` ⇒ 5131 بـ`rule_line` الأصلي؛ `treasury` و`sales_revenue` و`payroll_payable` ⇒ 422 `role_overrides`؛ مباشرة `payables → payroll_payable` ⇒ رفض | ✔ |
| R8 | تحقق مدخلات المصروف، والكاشير 403، وتعديل المرحَّل 409 | ✔ |

### 9.3 الطفرات (14/14 مكشوفة)
| # | الطفرة | كشفها |
|---|---|---|
| 1 | البوابة لا تقارن `content_hash` | A2 |
| 2 | لا إبطال عند `expenses.update` | A2 |
| 3 | `approvals.decide` بلا قفل الطلب | A3 |
| 4 | SoD الموافقات لا يُفحص | A4 |
| 5 | `self_approval_logged` بلا سبب يُقبل | A4 |
| 6 | حفظ السياسة بلا فحص المعتمد القادر | A5 |
| 7 | قفل الفرع يُتجاوز عند `app.approval_request` (في نسخة 0041) | A6 |
| 8 | الطلب يقرأ أحدث سياسة لا المحفوظة | A7 (نجت أولاً لأن السياسة الجديدة كانت بنفس الخطوة الأولى؛ قُوّي A7 بسياسة معتمدَين ثم كُشفت) |
| 9 | `UNIQUE (employee, month)` محذوف | R2 |
| 10 | SoD الرواتب لا يُفحص | R3 |
| 11 | خصم السلفة بلا حد | R4 |
| 12 | الاسترداد بالأحدث أولاً | R4 |
| 13 | `payroll.pay` يرحّل `net` بدل `payable` | R1، R4، R5 |
| 14 | `role_overrides` يقبل دوراً مسيطراً | R7 |

### 9.4 الأداء (`--perf-ledger`، حجم L؛ `ledger_post` تغيّر بكتلة `role_overrides`)
| | قبل 1 (بلا 0048/0049) | قبل 2 | بعد 1 | بعد 2 | بعد 3 | الحد |
|---|---|---|---|---|---|---|
| GE1 p50 / p95 | 4.55 / 9.14 | 6.43 / **19.52** | — / **16.75** | 5.55 / 13.22 | 6.74 / 14.35 | p95 ≤ 15 |
| كلفة المحرك (الوسيط) | 1.91 | 3.46 | — | 2.90 | 1.63 | ≤ 5 |
| صفحة الأستاذ p95 | 1.55 | 1.80 | — | 1.78 | 2.00 | ≤ 50 |

الجهاز مشغول ومتذبذب: الأساس نفسه تجاوز حد p95 في تشغيله الثاني (19.52)، وتجاوز «بعد 1» (16.75) من الضجيج نفسه؛ تشغيلا «بعد» التاليان تحت الحد. لا تراجع ظاهر: الكتلة الجديدة فحص `jsonb_each` على كائن فارغ في الحالة العادية. «بعد 1» سجّل الفشل وحده بلا أرقام الكلفة.

### 9.5 التشغيل الكامل والقبول
- `npm run test:pg2`: **336/336** برمز 0، بلا تخطٍّ ولا إلغاء (كان 319: + 9 لـ`approvals.test.mjs` و+ 8 لـ`payroll.test.mjs`). حُدّثت: commands (C1 + 9 أوامر وتقاعد السياسات قبل الشطب، وعينات C2)، ledger وpayments (تقاعد السياسات الافتراضية في `setup`)، reads (55 ⇒ 56)، rls (8 جداول + `default_approval_policies` منصة)، structure (المفاتيح الأجنبية 314 ⇒ 343، والمركّبة 166 ⇒ 184، وصفوف R5-6 في T7 بشهر مختلف لكل شركة).
- `npm test`: 358 نجاح، 0 فشل، 1 todo (FI-05 المعروف، لا علاقة له).
- فرق `supabase/` و`server/index.js` و`src` و`frontend` و`dist` و0001–0047: **فارغ**.
- **القبول:** متحقق (pg2 برمز 0، و14/14 طفرة، وفرق الممنوع فارغ). الأداء: انظر 9.4 (تذبذب الجهاز).
