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

## 9. نتائج التنفيذ
(يملؤها Gemini)
