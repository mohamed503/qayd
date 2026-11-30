# الخطة الهندسية والتحليلية المعتمدة كمرجع — Mashroui Min Beiti V5 (الإصدار v2.9.1.1 — النسخة المعتمدة النهائية)

## وثيقة تصميم ومراجعة معمارية وأمنية موحّدة (`STEP 76 FINAL` — مرجع تصميمي، غير منفّذ)

* **اسم الملف:** `mashroui_v5_ux_gap_analysis_and_atomic_plan_ar_v2_9_1_1_final.md`

* **تاريخ الإصدار:** 2026-11-28

* **مرجعية الإصدار:** `v2.9.1.1` (النسخة المعتمدة النهائية) يحل محل `v2.9.1` و`v2.9` و`v2.8` كمرجع هندسي وتصميمي وحيد عند التعارض؛ جميع الأقسام والقرارات المعتمدة والخطوات الـ45 والصلاحيات الـ43 تبقى محفوظة دون حذف أو إعادة تفسير.

* **نطاق المهمة:** مراجعة وتصحيح وثيقة الخطة الهندسية فقط (`READ-ONLY`). لم يُعدَّل أي ملف برمجي في المشروع، ولم تُنشأ أو تُطبَّق أي Migrations، ولم يُشغَّل أي SQL على PostgreSQL أو Supabase، ولم يُستخدم Docker، ولم تبدأ أي خطوة تنفيذية.

* **قرار الجاهزية التنفيذية الحالي:** **`NO-GO`** (مُفصَّل في القسم 22 — هذه وثيقة مرجعية مصححة وليست إذناً بتطبيق الترحيلات؛ القرارات المعلقة والاختبارات الحية ما زالت حاكمة).

* **حوكمة الموافقة المرحلية (ملزم):** تُطلب موافقة مالك المشروع الصريحة عند الوصول إلى بداية كل مرحلة من مراحل الخطة قبل تنفيذ أي خطوة داخلها، مع الالتزام ببوابات التنفيذ الأربعة في القسم `14.1-A` وحسم القرارات المعلقة (`DEC-01`, `DEC-04`, `DEC-05`, `DEC-06`, `DEC-08`, `DEC-09`) في مواضعها.

## 1. سجل تغييرات `v2.9` مقارنة بـ `v2.8` (تصحيحات مرجعية ملزمة)

| \# | الخلل المكتشف في `v2.8` | التصحيح الملزم في `v2.9` | أثره على التنفيذ / اختبار الإثبات | 
| ----- | ----- | ----- | ----- | 
| 1 | خطأ صياغة في `ALTER TABLE financial_ledger`: سطر `financial_posting_status` بلا `ADD COLUMN IF NOT EXISTS` | إزالة `financial_posting_status` من `financial_ledger`؛ هذا الحقل حالة جلسة جرد وليس حالة دفتر عام. تعريفه في `inventory_audit_sessions` مع `CHECK` و`DEFAULT 'not_applicable'` | يمنع فشل SQL ويمنع ازدواج مصدر الحقيقة؛ `T-SQL-01`, `T-AUDIT-01` | 
| 2 | `approve_stock_audit_quantities_atomic` يحدّث `inventory_audit_sessions.financial_posting_status` بينما العمود غير موجود | إضافة العمود إلى تعريف جدول جلسات الجرد، مع `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` احتياطي للترحيل القابل لإعادة التشغيل | يمنع فشل الاعتماد وقت التشغيل؛ `T-AUDIT-01..02` | 
| 3 | `DEC-05` معلّق بينما `movement_policy` يفرض `allow_with_delta` افتراضياً | جعل `movement_policy` قابلاً لـ `NULL` بلا قيمة افتراضية؛ لا تنتقل الجلسة إلى `counting/review` قبل اعتماد السياسة وتعيينها صراحةً | لا حسم نيابة عن المالك؛ `T-AUDIT-05` | 
| 4 | اختلاف اسم دالة اعتماد الجرد بين SQL وسجل RBAC والخطوات والاختبارات | توحيد العقد كله على `approve_stock_audit_quantities_atomic(project_id, session_id, expected_review_version, approver_user_id)`؛ التقييم المالي دالة مستقبلية محجوبة وليست جزءاً من هذه الدالة | يمنع Contract Mismatch؛ `T-DOC-02`, `T-AUDIT-03` | 
| 5 | `stock_revision_at_mov` يُسجل `v_curr_rev + 1` لكل سطر رغم أن مشغلات العداد تعمل بعد كل statement وقد تزيد العداد أكثر من مرة في الجلسة | إعادة قراءة `warehouses.stock_revision` بعد كل تعديل/إدراج رصيد وقبل إدراج الحركة، وتسجيل القيمة الفعلية الناتجة عن المشغّل | يمنع Snapshot revision غير صحيح؛ `T-REV-08` | 
| 6 | مشغّل تحديث `warehouse_stock_balances` يطابق `OLD/NEW` بواسطة `id` دون منع تغيير `id` | جعل `warehouse_stock_balances.id` غير قابل للتغيير بمشغّل مستقل، وترتيب معالجة المخازن حسب `(project_id, warehouse_id)` | يمنع تفويت زيادة العداد عند تغيير المفتاح؛ `T-REV-09` | 
| 7 | `guard_direct_qty_mutation` يتجاوز الحماية إذا زُوّر `request.jwt.claim.role` إلى `service_role` | حذف اعتماد المشغّل على GUC؛ سحب صلاحية `UPDATE` الجدولية أولاً، ثم منح الأعمدة الآمنة فقط، مع إبقاء `qty` و`stock_qty` للـ RPCs المملوكة لمالك قاعدة البيانات | إزالة حاجز أمني قابل للتزوير؛ `T-PRIV-05`, `T-FN-06` | 
| 8 | لا يجوز افتراض أن `assert_service_role_caller` غير موجودة في خط الأساس؛ فهي معرّفة في Migration 006، لكن v2.9 لا تنشئها ضمن `019–023` | في RPCs الجديدة `019–023` استخدم ACL الموثقة دون استدعاء غير مطلوب؛ لا تحذف الدالة القديمة ولا تعدّل `001–018`، وافحص النطاق الجديد فقط | يفصل عقد RPCs الجديدة عن الحماية القائمة؛ `T-FN-05` | 
| 9 | تعارض FK `inventory_audit_sessions.approved_by` مع `T-AUDIT-08` | توحيد FK إلى `ON DELETE RESTRICT` وحظر تحويل أثر المعتمد إلى NULL | يحفظ سلسلة التدقيق ويطابق اختبار القبول | 
| 10 | RPCs الحفظ القديمة `save_tenant_snapshot_atomic` و`save_tenant_variants_atomic` تكتب حقول الكميات مباشرة | إدراج عقد انتقال توافق إلزامي: فصل بيانات الوصف عن الكميات، إيقاف كتابة `qty/stock_qty` من RPCs اللقطة، وترحيل الكميات إلى دفتر الحركات/أرصدة المخازن قبل تفعيل ACL | يمنع تجاوز سجل الحركات ويمنع فقد/إعادة ضبط الأرصدة؛ `T-LEGACY-QTY-01..06` | 
| 11 | وصف `assert_service_role_caller` كان يوحي بأنها غير موجودة في المشروع | توضيح أنها موجودة في خط الأساس `006` وتستخدمها RPCs القديمة؛ ويقتصر فحص عدم الاستدعاء على دوال `019–023` الجديدة التي تعتمد ACL صراحة | يمنع الخلط بين خط الأساس والترحيلات الجديدة؛ `T-FN-05` | 
| 12 | `guard_audit_session_immutable_keys` يستخدم GUC لتحديد `service_role` | إزالة فحص GUC؛ منع تحديث أعمدة الحالة/الاعتماد مباشرة عبر ACL، وقصر التحديثات الحساسة على `SECURITY DEFINER` RPCs، مع بقاء RLS كطبقة عزل إضافية | يمنع تجاوز الحارس بتغيير GUC؛ `T-AUDIT-04` | 
| 13 | اختبارات COA كانت تتوقع منع اعتماد الكميات عند غياب حسابات COA رغم أن اعتماد الكميات لا ينشئ قيداً مالياً | نقل اختبارات COA إلى دوال البذر والتحقق والترحيل المالي المستقبلي؛ اعتماد الكميات لا يعتمد على COA ما دام لا ينشئ قيداً | إزالة تناقض الاختبارات مع فصل الكميات/المال؛ `T-COA-01..08` | 
| 14 | اختبارات التوثيق ما زالت تشير إلى فحص `v2.7` | تحديث جميع اختبارات الاتساق لتفحص `v2.9` وسجل الخطوات الحالي | توثيق ذاتي متسق؛ `T-DOC-01` | 

### سجل التغييرات السابق (`v2.8` مقارنة بـ `v2.7` — محفوظ)

| \# | العيب في `v2.7` | التصحيح الهندسي الفعلي في `v2.8` | 
| ----- | ----- | ----- | 
| 1 | استخدام `current_setting(v_dedup, true)` في `_bump_single_warehouse_rev` لتجاوز زيادة `stock_revision` (قابل للتزوير بـ `set_config`) + عدم إثبات صلاحيات `UPDATE` الجدولية/العمودية | إزالة `current_setting`/`v_dedup` كلياً؛ استبدال المشغّل بـ 3 مشغلات `FOR EACH STATEMENT` مع `REFERENCING OLD/NEW TABLE` ترفع العدّاد حتمياً دون أي GUC؛ وسحب `UPDATE` الجدولي من `PUBLIC, anon, authenticated, service_role` ومنح `UPDATE` العمودي فقط على الأعمدة غير الحساسة (دون `stock_revision`) | 
| 2 | تناقض تعليق `DEC-04`/`DEC-09` مع قيام `approve_stock_audit_atomic` بحساب القيم وإنشاء وترحيل `journal_batches` | فصل اعتماد الكميات (`approve_stock_audit_quantities_atomic` — يضبط `financial_posting_status = 'pending_valuation_decision'` و`journal_batch_id = NULL` دون لمس `avg_unit_cost_lyd` أو إنشاء قيد) عن التقييم والترحيل المالي (`post_stock_audit_valuation_atomic` المصنَّفة `BLOCKED — AWAITING DEC-04 & DEC-09`) | 
| 3 | ثغرة `NEW-04`: سماح `guard_journal_batch_header` بالانتقال المباشر من `draft` إلى `posted` | سحب `UPDATE`/`DELETE` بالكامل على `journal_batches` من `PUBLIC, anon, authenticated, service_role` وقصر `INSERT` على الأعمدة غير الحالتية (فتبدأ كل دفعة `draft` حتماً)، وحصر الانتقال `draft → posted` و`posted → void` داخل RPCs (`SECURITY DEFINER`) مع فحص حارس الرأس | 
| 4 | احتمال تجاوز `REVOKE UPDATE (stock_revision)` بصلاحية `UPDATE` جدولية | تطبيق نمط PostgreSQL الصحيح: `REVOKE ALL ON public.warehouses` أولاً ثم `GRANT UPDATE (branch_id, code, name, is_default, is_active)` فقط، مع اختبارات إثبات صريحة عبر `has_table_privilege` و`has_column_privilege` (`T-PRIV-01..05`) | 
| 5 | `ON CONFLICT DO NOTHING` في بذر `chart_of_accounts` قد يتجاهل تعارض كود أو `system_role` بصمت | إعادة كتابة `seed_default_coa_for_project` بمنطق تحقق-أو-فشل صريح (`COA_SEED_CONFLICT_CODE_TAKEN`, `COA_SEED_CONFLICT_EXISTING_ROLE`) وإثبات اكتمال الحسابات الـ 10 أو إحباط المعاملة برسالة دقيقة (`T-COA-07..08`) | 

### سجل التغييرات السابق (`v2.7` مقارنة بـ `v2.6` — محفوظ)

| \# | البند | العيب في `v2.6` (مع الموضع) | التصحيح الهندسي في `v2.7` | 
| ----- | ----- | ----- | ----- | 
| 1 | توحيد عدد صلاحيات RBAC | تعارض الأرقام داخل `v2.6` بين `32` (`v2.6:101,105`) و`42` (`v2.6:132,2024`) ودمج `marketing.view / marketing.manage` في صف واحد (`v2.6:170`) | إنشاء **السجل المرجعي الوحيد (`Canonical Permission Registry`)** في القسم 5 بعدد نهائي مُثبَت فعلياً وهو **43 صلاحية بوليانية** (+ قيد رقمي واحد `pos.discount_max_pct` مفصول عن الصلاحيات البوليانية) وتوحيد جميع الإشارات والـ SQL والخطوات والاختبارات عليه | 
| 2 | ثغرة `EXECUTE PUBLIC` وتمرير `p_user_id` | دوال `v2.6` (`v2.6:239,286,389,589,658,737,784,811,1111,1171,1198,1451`) لم تُلغِ `EXECUTE FROM PUBLIC`، وسمحت `has_project_permission(..., p_user_id)` لأي `authenticated` بالاستعلام عن صلاحيات مستخدم آخر | فصل `public.has_project_permission(p_project_id, p_perm)` (تستخدم `auth.uid()` حصراً لـ RLS) عن الدالة الداخلية `public._has_project_permission_for_user(p_project_id, p_perm, p_user_id)` (`service_role` فقط)، وتطبيق `REVOKE ALL FROM PUBLIC, anon` صراحةً على كل دالة ومشغّل | 
| 3 | إعادة تصميم `stock_revision` بدون GUC كحاجز أمني | اعتماد `v2.6:1122` على Custom GUC (`app.allow_stock_revision_bump`) القابل للتزوير بـ `set_config` والادعاء أنه يمنع `service_role` | إلغاء الاعتماد على Custom GUC كحاجز أمني؛ استبداله بـ `REVOKE UPDATE (stock_revision) FROM PUBLIC, anon, authenticated` + فحص `pg_trigger_depth() >= 2` (ميزة نواة PostgreSQL غير قابلة للتزوير عبر `set_config`) + `NEW = OLD + 1` + `REVOKE EXECUTE FROM PUBLIC` على `_bump_single_warehouse_rev` + توثيق حدود الضمان بصدق تجاه `superuser`/`service_role` | 
| 4 | حسابات COA النظامية قبل التقييم والترحيل المالي للجرد | `approve_stock_audit_quantities_atomic` في `v2.6:1645-1665` افترضت وجود الأكواد `'1200'`, `'4210'`, `'5120'` دون ضمان وجودها أو تفعيلها أو طبيعتها المحاسبية | إضافة عمود `system_role` وفهرس `uq_coa_project_system_role` ودالة البذر `seed_default_coa_for_project` ودالة التحقق `_resolve_system_coa_account` التي تتحقق من الوجود والتفعيل و`is_posting=TRUE` و`account_type` قبل أي ترحيل مالي | 
| 5 | حل تعارض ترتيب الأقفال (`Deadlock`) | حركات المخزون كانت تقفل `warehouse_stock_balances` ثم `warehouses`، بينما الجرد يقفل `warehouses` ثم `warehouse_stock_balances` (`AB-BA Deadlock`) | فرض **بروتوكول ترتيب أقفال موحد إلزامي (6 مستويات)** في القسم 10: قفل `warehouses` دائماً **قبل** `warehouse_stock_balances` في جميع العمليات الـ 7 بترتيب تصاعدي حتمي لـ `id`، مع آلية إعادة محاولة محدودة لـ `40P01` بـ `Idempotency-Key` | 
| 6 | العلاقات متعددة المستأجرين (`pos_held_carts.customer_id` وغيرها) | `pos_held_carts.customer_id REFERENCES public.customers(id)` في `v2.6:1856` لم يضمن تطابق `project_id`، و`shift_id` لم يضمن تطابق `branch_id` | إضافة `uq_customers_project_id_id` و`uq_products_project_id_id` في `019` و`uq_pos_shifts_proj_branch_id` في `023`، وتحويل `fk_held_carts_customer` و`fk_held_carts_shift` إلى مفاتيح مركبة عابرة للمستأجر والفرع، مع تدقيق شامل لجميع العلاقات في القسم 11 | 
| 7 | دلالات تقييم الجرد وعلاقتها بـ `WAC` | غياب فصل واضح لأثر الزيادة والنقص على `avg_unit_cost_lyd` وتكلفة البضاعة المباعة والبدائل المحاسبية المرتبطة بـ `DEC-04` | إضافة القسم 12 الكامل: فصل الكميات والتكاليف، 5 سيناريوهات تفصيلية، بدائل تسعير الفائض دون حسم `DEC-04` نيابة عن المالك، وتحديد ما يُنفذ الآن مقابل ما ينتظر `DEC-04` و`DEC-09` | 
| 8 | توحيد عدد خطوات التنفيذ وقالب الـ 13 عنصراً | تباين ذكر `44` مقابل `45` خطوة وظهور العنصر `(13)` مضافاً على قالب معلن بـ `12` عنصراً | إنشاء **Step Registry** موحد في القسم 15 يثبت العدد الدقيق (**45 خطوة**: `STEP 61` + `44` خطوة تطويرية `STEP 77`–`110`) وتوحيد القالب الإلزامي المكون من **13 عنصراً** في القسم 16 | 
| 9 | مواصفات الملابس والحقائب والأحذية والمتغيرات | اختصار معايير القبول في `STEP 106` لذكر أسماء القطاعات دون دورة حياة كاملة | إضافة القسم 13 الكامل بتغطية جميع المعايير الـ 14 (من الإنشاء وSKU/Barcode والصور حتى POS والمرتجع والاستبدال والجرد والتقارير وتعدد المخازن وعزل مخزون الأب) | 
| 10 | عيوب إضافية مكتشفة في المراجعة الشاملة (`NEW-01`..`NEW-05`) | فجوات في `pos_held_carts.shift_id` بدون `branch_id`، و`customers.referred_by` أحادي UUID في `001`، وغياب `uq_variant_attributes_per_product`، ومخاطر `journal_batches` عند الترحيل المباشر | توثيقها بالكامل في القسم 3 (سجل العيوب الجديدة) مع التصحيح والاختبار وتحديد ما إذا كانت تمنع التنفيذ | 

## 2. الملخص التنفيذي

يمثل الإصدار **`v2.9`** المرجع الهندسي الموحد لخطة تطوير **Mashroui Min Beiti V5** انطلاقاً من خط الأساس المُتحقَّق منه محلياً (`STEP 76 FINAL`، `109/109 PASS` محلياً، تطابق `frontend/index.html` مع `dist/mashroui-min-beiti-v2.html` ببصمة `SHA-256` مطابقة).
يحافظ هذا الإصدار على معالجة العيوب السابقة، ويضيف تصحيحات تنفيذية ملزمة لعيوب `v2.8` المكتشفة عند مراجعة SQL والدوال والاختبارات، ويثبت سجلين مرجعيين نهائيين لا تناقض فيهما:

* **سجل الصلاحيات المرجعي (`Canonical Permission Registry`):** **43 صلاحية بوليانية** (+ قيد رقمي واحد `pos.discount_max_pct`).

* **سجل الخطوات المرجعي (`Step Registry`):** **45 خطوة ذرية** (`STEP 61` للبوابة الحية لـ `001–018` + **44 خطوة تطويرية** `STEP 77`–`STEP 110`)، بقالب موحد من **13 عنصراً** لكل خطوة.

* **حالة الجاهزية:** **`NO-GO`** حتى اعتماد القرارات المعلقة الـ 6 (`DEC-01`, `DEC-04`, `DEC-05`, `DEC-06`, `DEC-08`, `DEC-09`) وتنفيذ الاختبارات الحية المصنّفة `NOT RUN`.

## 3. سجل العيوب القديمة والجديدة (مراجعة `v2.6` الشاملة)

| الرقم المرجعي | المصدر / الموقع في `v2.6` | الدليل | الأثر الهندسي / الأمني | التصحيح في `v2.7` | اختبار الإثبات | يمنع التنفيذ؟ | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `DEF-01` | `v2.6:101,132,170,2024` | تعارض عدّ الصلاحيات (`32` vs `42`) ودمج `marketing.view/manage` في صف واحد | تباين بين الكود والـ SQL والاختبارات | سجل مرجعي موحد من **43 صلاحية بوليانية** (+ `pos.discount_max_pct`) في القسم 5 وتحديث `019` | `T-RBAC-01` | نعم (أُغلق تصميمياً) | 
| `DEF-02` | `v2.6:239,286,389,1171` | غياب `REVOKE EXECUTE FROM PUBLIC` وتمرير `p_user_id` في `has_project_permission` | استدعاء دوال حساسة من `PUBLIC` وكشف صلاحيات مستخدمين آخرين | فصل دالة RLS (بـ `auth.uid()` فقط) عن دالة داخلية (`service_role` فقط) + `REVOKE FROM PUBLIC` لكل الدوال | `T-FN-01..05` | نعم (أُغلق تصميمياً) | 
| `DEF-03` | `v2.6:1122,1184` | استخدام `set_config('app.allow_stock_revision_bump')` كحاجز أمني | GUC قابل للتزوير في الجلسة ولا يثبت التفويض | `REVOKE UPDATE (stock_revision)` + `pg_trigger_depth() >= 2` + `NEW = OLD + 1` + توثيق حدود الضمان | `T-REV-01..09` | نعم (أُغلق تصميمياً) | 
| `DEF-04` | `v2.6:1645-1665` | استخدام `'1200'`, `'4210'`, `'5120'` مباشرة في `approve_stock_audit_quantities_atomic` | فشل اعتماد الجرد أو قيد معطوب في مشروع بلا بذور COA | `system_role` + `seed_default_coa_for_project` + `_resolve_system_coa_account` قبل أي تعديل | `T-COA-01..06` | نعم (أُغلق تصميمياً) | 
| `DEF-05` | `v2.6:1191` مقابل `v2.6:1536` | قفل `warehouse_stock_balances` ثم `warehouses` مقابل العكس في الجرد | خطر `AB-BA Deadlock` تحت التزامن | بروتوكول قفل موحد (6 مستويات): `warehouses` دائماً قبل `warehouse_stock_balances` بترتيب `id` | `T-CONC-01..04` | نعم (أُغلق تصميمياً) | 
| `DEF-06` | `v2.6:1856` | `pos_held_carts.customer_id REFERENCES public.customers(id)` أحادي UUID | إمكانية ربط سلة بعميل من مشروع آخر (`Cross-Tenant FK`) | `uq_customers_project_id_id` في `019` + FK مركب `(project_id, customer_id)` في `023` | `T-TENANT-01..03` | نعم (أُغلق تصميمياً) | 
| `DEF-07` | `v2.6:1550-1670` | عدم تفصيل أثر فروقات الجرد على `avg_unit_cost_lyd` وCOGS وبدائل الفائض | غموض محاسبي وتداخل مع القرار المعلق `DEC-04` | القسم 12 الكامل مع فصل البدائل وتعليق الحسم على `DEC-04` و`DEC-09` | `T-VAL-01..04` | نعم (معلّق على `DEC-04`) | 
| `DEF-08` | `v2.6:2019` | تباين ذكر 44 vs 45 خطوة وقالب 12 + عنصر 13 غير موحد | التباس نطاق التنفيذ والاعتماديات | Step Registry نهائي (45 خطوة: `61` + `77`–`110`) وقالب موحد من 13 عنصراً في القسم 15–16 | `T-DOC-01` | نعم (أُغلق تصميمياً) | 
| `DEF-09` | `v2.6:2070` (`STEP 106`) | عدم تغطية دورة حياة الملابس والحقائب والأحذية بالـ 14 معياراً | قصور في التحقق الوظيفي لجوهر المنتج | القسم 13 الكامل + تحديث `STEP 97A/97B/106` بمعايير القبول الـ 14 | `T-VAR-01..06` | نعم (أُغلق تصميمياً) | 
| `NEW-01` *(جديد)* | `v2.6:1863` | `fk_held_carts_shift` في `023` يتحقق من `(project_id, shift_id)` دون `branch_id` | إمكانية ربط سلة في فرع A بوردية في فرع B | إضافة `uq_pos_shifts_proj_branch_id` وتحويل FK إلى `(project_id, branch_id, shift_id)` | `T-TENANT-04` | نعم (أُغلق تصميمياً) | 
| `NEW-02` *(جديد)* | `001_initial_schema.sql:141` | `customers.referred_by REFERENCES customers(id)` أحادي UUID في ترحيل قديم (لا يُعدل `001`) | احتمال ربط إحالة عميل عبر مشروعين إن لم يُقيَّد | إضافة مشغّل `trg_guard_customer_referred_by_same_project` في `Migration 019` دون لمس `001` | `T-TENANT-05` | لا (تحصين إضافي) | 
| `NEW-03` *(جديد)* | `016_pro_variants_and_categories_engine.sql:50-66` | عدم وجود فهرس فريد يمنع تكرار نفس توليفة المتغير (`sku`/`barcode` غير فارغ) داخل نفس المشروع | تكرار باركود أو SKU بين متغيرين يربك POS والجرد | إضافة فهرسين جزئيين فريدين في `Migration 021` لـ `lower(sku)` و`barcode` غير الفارغين لكل `project_id` | `T-VAR-04` | نعم (أُغلق تصميمياً) | 
| `NEW-04` *(جديد)* | `v2.6:694` | `guard_journal_batch_header` سمح بانتقال `draft → posted` مباشرة دون التحقق من أن الدفعة تمر عبر `post_journal_batch_atomic` أو دالة ذرية | خطر ترحيل مباشر من `service_role` دون تحقق الصلاحية | توثيق حصر الترحيل عبر RPCs المعتمدة وفحص `check_single_journal_batch_balanced` المؤجل الإلزامي على مستوى DB | `T-ACC-01..04` | لا (محمي بتوازن DB) | 
| `NEW-05` *(جديد)* | `v2.6:1284` | `stock_transfer_items` لم يملك مشغّلاً يمنع تعديل/حذف الأسطر بعد انتقال `stock_transfers.status` عن `'draft'` عند التنفيذ عبر `service_role` | احتمال تعديل أسطر تحويل مكتمل | إضافة مشغّل `trg_guard_transfer_items_draft_only` في `Migration 021` | `T-TRF-02` | نعم (أُغلق تصميمياً) | 

## 4. القرارات المعتمدة (ملزمة) والقرارات المعلقة (بانتظار موافقة المالك)

### 4.1 القرارات المعتمدة سابقاً (قيود تصميمية ملزمة — لا يُعاد فتحها)

* **`DEC-00A` النشاط:** `general` (يدعم التجارة العامة والملابس والأحذية والحقائب ومتعدد المتغيرات).

* **`DEC-00B` المرجعية المحاسبية:** `both` (تشغيلي + قيد مالي مزدوج متوازن).

* **`DEC-00C` الفروع:** `multi` (تعدد الفروع والمخازن والتحويلات).

* **`DEC-00D` دليل الحسابات:** `extend` (توسعة منظمة على `financial_ledger` مع `chart_of_accounts` و`journal_batches`).

### 4.2 القرارات المعلقة (غير معتمدة — يُمنع حسمها نيابة عن المالك)

| القرار | الموضوع | ما يعتمد عليه ولا يمكن حسمه قبل موافقتك | الحالة | 
| ----- | ----- | ----- | ----- | 
| **`DEC-01`** | ترتيب `STEP 61` (البوابة الحية لـ `001–018`) مقابل بدء `STEP 77–110` | تحديد نقطة انطلاق التنفيذ الأولى (هل نغلق `STEP 61` حياً أولاً أم نبدأ `STEP 77` محلياً بالتوازي) | **معلّق — بانتظار موافقتك** | 
| **`DEC-04`** | طريقة تقييم المخزون (`WAC` vs `FIFO` vs `Latest Cost`) | حسم معادلة تكلفة الصرف (`COGS`)، وتسعير فائض الجرد في القسم 12، وتنفيذ `STEP 81C` و`STEP 84B` | **معلّق — بانتظار موافقتك** | 
| **`DEC-05`** | سياسة الحركات أثناء الجرد (`allow_with_delta` vs `freeze_scope`) | اختيار سياسة الجرد؛ لا توجد قيمة افتراضية ولا يسمح ببدء العد قبل اعتمادها في `STEP 92–96` | **معلّق — بانتظار موافقتك** | 
| **`DEC-06`** | منع `Offline POS` الكامل حالياً والاكتفاء بـ `Idempotency-Key` | معمارية شاشة POS وحالة انقطاع الشبكة في `STEP 101–105` | **معلّق — بانتظار موافقتك** | 
| **`DEC-08`** | الرصيد الموقّع لشركة التوصيل (`signedBalanceLYD` + `balanceDirection`) | إزالة `Math.max(0,...)` في `STEP 85–86` | **معلّق — بانتظار موافقتك** | 
| **`DEC-09`** | شمول قيمة مخزون المتغيرات (`variantsAssetValue`) في الميزانية | معادلة الأصول المخزنية في `STEP 84B` و`STEP 91A` (مرتبط أيضاً بـ `DEC-04`) | **معلّق — بانتظار موافقتك** | 

## 5. سجل صلاحيات RBAC النهائي (`Canonical Permission Registry` — 43 صلاحية بوليانية)

> **العدد المرجعي النهائي المُثبَت:** **43 صلاحية بوليانية** (تُخزَّن تخصيصاتها كقيم `true`/`false` في `project_members.permissions_json`)، بالإضافة إلى **قيد رقمي واحد** (`pos.discount_max_pct`: رقم بين `0` و`100` يُخزَّن في `permissions_json` كحد أقصى لنسبة الخصم عند تفعيل `pos.discount`، ولا يُعدّ ضمن الصلاحيات البوليانية الـ 43).
> **الأدوار الفعلية في المشروع (`001_initial_schema.sql:33`):** `owner`، `manager`، `accountant`، `staff`، بالإضافة إلى `platform_admin` (`001_initial_schema.sql:41`) المعزول تماماً عن بيانات المشاريع (`Deny`).

| \# | الاسم الثابت (`permission_key`) | الوصف | الموارد المتحكَّم فيها | `owner` | `manager` | `accountant` | `staff` | `platform_admin` | النطاق | الاختبار المُثبِت | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| 1 | `rbac.manage` *(Owner-Only)* | إدارة صلاحيات وأدوار أعضاء المشروع | `project_members`, `update_member_permissions_atomic` | نعم | لا | لا | لا | لا | `project` | `T-RBAC-01` | 
| 2 | `settings.manage` | تعديل إعدادات المشروع والمواعيد | `project_settings`, `appointment_settings` | نعم | لا | لا | لا | لا | `project` | `T-RBAC-02` | 
| 3 | `branches.manage` *(Owner-Only)* | إنشاء وتعديل الفروع والمخازن | `branches`, `warehouses` | نعم | لا | لا | لا | لا | `project` | `T-RBAC-03` | 
| 4 | `catalog.view` | عرض المنتجات والتصنيفات والمتغيرات والوصفات | `products`, `product_categories`, `product_attributes`, `product_variants`, `product_recipes` | نعم | نعم | نعم | نعم | لا | `project` | `T-RBAC-04` | 
| 5 | `catalog.manage` | إنشاء وتعديل المنتجات والتصنيفات والمتغيرات والباركود | `products`, `product_categories`, `product_attributes`, `product_variants`, `product_recipes` | نعم | نعم | لا | لا | لا | `project` | `T-RBAC-04` | 
| 6 | `customers.view` | عرض بيانات وكشوف العملاء | `customers`, `/api/customers/*/statement` | نعم | نعم | نعم | نعم | لا | `project` | `T-RBAC-05` | 
| 7 | `customers.manage` | إنشاء وتعديل بيانات العملاء | `customers` | نعم | نعم | لا | نعم | لا | `project` | `T-RBAC-05` | 
| 8 | `orders.view` | عرض الطلبيات والفواتير والدفعات والمرتجعات والمواعيد والصيانة | `orders`, `order_items`, `invoices`, `payments`, `sales_returns`, `appointments`, `repair_tickets` | نعم | نعم | نعم | نعم | لا | `branch` | `T-RBAC-06` | 
| 9 | `orders.create` | إنشاء طلبية بيع جديدة | `orders`, `order_items` | نعم | نعم | لا | نعم | لا | `branch` | `T-RBAC-06` | 
| 10 | `orders.manage` | تعديل حالة الطلبيات والمواعيد وتذاكر الصيانة | `orders`, `order_items`, `appointments`, `repair_tickets`, `repair_ticket_parts` | نعم | نعم | لا | لا | لا | `branch` | `T-RBAC-06` | 
| 11 | `orders.refund` | تنفيذ مرتجع مبيعات | `sales_returns` (`RPC-only`) | نعم | نعم | نعم | لا | لا | `branch` | `T-RBAC-07` | 
| 12 | `invoices.create` *(مفصولة عن التحصيل)* | إصدار فاتورة مبيعات | `invoices` (`INSERT`) | نعم | نعم | نعم | لا | لا | `branch` | `T-RBAC-08` | 
| 13 | `payments.collect` *(مفصولة عن الفوترة)* | تسجيل تحصيل دفعة من عميل | `payments` (`INSERT`) | نعم | نعم | نعم | لا | لا | `branch` | `T-RBAC-08` | 
| 14 | `inventory.view` | عرض أرصدة وحركات المخزون والتحويلات والجرد | `inventory_items`, `inventory_movements`, `variant_stock_movements`, `warehouse_stock_balances`, `stock_transfers`, `inventory_audit_sessions` | نعم | نعم | نعم | نعم | لا | `warehouse` | `T-RBAC-09` | 
| 15 | `inventory.edit_catalog` | تعديل البيانات الوصفية لصنف المخزون دون الكمية | `inventory_items` (الكمية محمية بمشغّل) | نعم | نعم | لا | لا | لا | `project` | `T-RBAC-09` | 
| 16 | `inventory.receive` *(مفصولة عن الإتلاف)* | استلام مشتريات وإدخال كمية للمخزون | `purchase_invoices` / حركة `purchase_in` (`RPC-only`) | نعم | نعم | لا | لا | لا | `warehouse` | `T-RBAC-10` | 
| 17 | `inventory.adjust` | إجراء تسوية مخزنية يدوية موثقة | `POST /api/inventory/:id/adjust` (`RPC-only`) | نعم | نعم | لا | لا | لا | `warehouse` | `T-RBAC-10` | 
| 18 | `inventory.dispose` *(مفصولة عن الاستلام)* | إتلاف مخزون تالف/منتهي الصلاحية | `POST /api/inventory/:id/dispose` (`RPC-only`) | نعم | لا | لا | لا | لا | `warehouse` | `T-RBAC-10` | 
| 19 | `transfers.create` | إنشاء مسودة تحويل بين مخزنين | `stock_transfers`, `stock_transfer_items` | نعم | نعم | لا | لا | لا | `warehouse` | `T-RBAC-11` | 
| 20 | `transfers.approve` | اعتماد تحويل مخزني (Maker-Checker) | `POST /api/transfers/:id/approve` (`RPC-only`) | نعم | نعم | لا | لا | لا | `warehouse` | `T-RBAC-11` | 
| 21 | `audit.count` *(مفصولة عن الاعتماد)* | فتح جلسة جرد وإدخال كميات العدّ | `inventory_audit_sessions`, `inventory_audit_lines` | نعم | نعم | لا | لا | لا | `warehouse` | `T-RBAC-12` | 
| 22 | `audit.approve` *(مفصولة عن العدّ)* | اعتماد فروقات الكميات فقط (Maker-Checker؛ دون تقييم أو ترحيل مالي) | `approve_stock_audit_quantities_atomic` (`RPC-only`) | نعم | لا | نعم | لا | لا | `warehouse` | `T-RBAC-12` | 
| 23 | `procurement.view` | عرض الموردين وفواتير ومرتجعات وسلف المشتريات | `suppliers`, `purchases`, `purchase_invoices`, `supplier_returns`, `supplier_advances` | نعم | نعم | نعم | لا | لا | `project` | `T-RBAC-13` | 
| 24 | `procurement.manage_suppliers` | إنشاء وتعديل بيانات الموردين | `suppliers` | نعم | نعم | لا | لا | لا | `project` | `T-RBAC-13` | 
| 25 | `procurement.return` | تسجيل مرتجع لمورد | `supplier_returns` (`RPC-only`) | نعم | نعم | نعم | لا | لا | `warehouse` | `T-RBAC-13` | 
| 26 | `logistics.view` | عرض شركات التوصيل وكشوفها وتسوياتها | `logistics_partners`, `courier_settlements` | نعم | نعم | نعم | لا | لا | `project` | `T-RBAC-14` | 
| 27 | `logistics.manage_partners` *(مفصولة)* | إنشاء وتعديل شركات التوصيل | `logistics_partners` | نعم | نعم | لا | لا | لا | `project` | `T-RBAC-14` | 
| 28 | `logistics.settle` *(مفصولة عن الإنشاء)* | تنفيذ تسوية مالية مع شركة توصيل | `courier_settlements` (`RPC-only`) | نعم | لا | نعم | لا | لا | `project` | `T-RBAC-14` | 
| 29 | `reports.finance` | عرض التقارير المالية ودفتر الأستاذ وميزان المراجعة | `financial_ledger`, `journal_batches`, `chart_of_accounts`, `expenses`, `balance_items` | نعم | لا | نعم | لا | لا | `project` | `T-RBAC-15` | 
| 30 | `expenses.create` | تسجيل مصروف تشغيلي | `expenses` (`INSERT`) | نعم | نعم | نعم | لا | لا | `branch` | `T-RBAC-15` | 
| 31 | `journal.post` | ترحيل دفعة قيود محاسبية أو تحويل خزينة | `post_journal_batch_atomic`, `balance_items`, `/api/treasury/transfer` | نعم | لا | نعم | لا | لا | `project` | `T-RBAC-16` | 
| 32 | `journal.reverse` | إنشاء قيد عكسي لدفعة مرحّلة | `reverse_journal_batch_atomic` (`RPC-only`) | نعم | لا | نعم | لا | لا | `project` | `T-RBAC-16` | 
| 33 | `coa.manage` *(Owner-Only)* | إنشاء وتعديل حسابات دليل الحسابات | `chart_of_accounts` (`INSERT`/`UPDATE`) | نعم | لا | لا | لا | لا | `project` | `T-RBAC-16` | 
| 34 | `payroll.view` | عرض الموظفين والسلف والرواتب | `employees`, `employee_advances`, `salary_payments` | نعم | لا | نعم | لا | لا | `project` | `T-RBAC-17` | 
| 35 | `payroll.manage` *(Owner-Only)* | إدارة الموظفين وصرف السلف والرواتب | `employees`, `employee_advances`, `salary_payments` (`RPC-only`) | نعم | لا | لا | لا | لا | `project` | `T-RBAC-17` | 
| 36 | `marketing.view` *(مفصولة عن الإدارة)* | عرض الحملات التسويقية والكوبونات | `marketing_campaigns`, `coupons` | نعم | نعم | لا | لا | لا | `project` | `T-RBAC-18` | 
| 37 | `marketing.manage` *(مفصولة عن العرض)* | إنشاء وتعديل الحملات التسويقية والكوبونات | `marketing_campaigns`, `coupons` | نعم | نعم | لا | لا | لا | `project` | `T-RBAC-18` | 
| 38 | `pos.sell` *(مفصولة)* | تنفيذ عمليات البيع في POS وإدارة سلال البائع المعلقة | `pos_shifts` (SELECT), `pos_held_carts`, `/api/pos/checkout` | نعم | نعم | لا | نعم | لا | `branch` | `T-RBAC-19` | 
| 39 | `pos.shift.open` *(مفصولة)* | فتح وردية كاشير جديدة للمستخدم نفسه | `pos_shifts` (`INSERT` مع `opened_by = auth.uid()`) | نعم | نعم | لا | نعم | لا | `branch` | `T-RBAC-19` | 
| 40 | `pos.shift.close_own` *(مفصولة)* | إغلاق وردية المستخدم نفسه فقط | `POST /api/pos/shifts/:id/close` (`RPC-only`) | نعم | نعم | لا | نعم | لا | `branch` | `T-RBAC-19` | 
| 41 | `pos.shift.close_any` *(مفصولة)* | إغلاق وردية أي كاشير وإدارة سلال الغير المعلقة | `POST /api/pos/shifts/:id/close`, `pos_held_carts` | نعم | نعم | لا | لا | لا | `branch` | `T-RBAC-19` | 
| 42 | `pos.discount` *(مفصولة)* | تطبيق خصم على سلة POS ضمن سقف `pos.discount_max_pct` | `POST /api/pos/checkout` | نعم | نعم | لا | لا | لا | `branch` | `T-RBAC-20` | 
| 43 | `pos.exchange` *(مفصولة)* | تنفيذ عملية استبدال عبر POS | `POST /api/pos/exchange` (`RPC-only`) | نعم | نعم | لا | لا | لا | `branch` | `T-RBAC-20` | 

> **القيد الرقمي الملحق (غير محسوب ضمن الصلاحيات الـ 43):** `pos.discount_max_pct` (`0..100`؛ الافتراضي: `100` لـ `owner`، `15` لـ `manager`، `0` لـ `accountant` و`staff` ما لم يخصّصه المالك في `permissions_json`).

## 6. مصفوفة RLS النهائية (إسقاط جميع السياسات الـ 32 القديمة + سياسات الجداول الـ 14 الجديدة)

### 6.1 إزالة السياسات الـ 32 الواسعة القديمة (`FOR ALL`) في `Migration 019`

تُسقَط جميع السياسات الـ 32 القديمة (`002`: 12، `005`: 5، `011`: 7، `016`: 4، `017`: 2، `018`: 2) صراحةً بـ `DROP POLICY IF EXISTS` وتُستبدَل بسياسات تفصيلية (4 سياسات لكل جدول: `SELECT`, `INSERT`, `UPDATE`, `DELETE` — بإجمالي 128 سياسة بديلة في `019`، دون أي سياسة `FOR ALL` لأعضاء المشروع):

* **الجداول المحصورة بـ `RPC-only` للكتابة (`INSERT/UPDATE/DELETE = FALSE` للمصادقين):** `financial_ledger` (`reports.finance`)، `inventory_movements` (`inventory.view`)، `variant_stock_movements` (`inventory.view`)، `courier_settlements` (`logistics.view`)، `purchases` (`procurement.view`)، `purchase_invoices` (`procurement.view`)، `sales_returns` (`orders.view`)، `employee_advances` (`payroll.view`)، `salary_payments` (`payroll.view`).

* **الجداول التشغيلية الـ 23 الأخرى:** تُطبَّق عليها صلاحيات السجل المرجعي في القسم 5 بدقة على `SELECT` / `INSERT` / `UPDATE` (مع `USING` و`WITH CHECK` متطابقين) / `DELETE` (`FALSE` أو `is_project_owner` فقط للكيانات غير المالية)، مع حظر تعديل `inventory_items.qty` و`product_variants.stock_qty` خارج `service_role` بمشغّل `guard_direct_qty_mutation`.

### 6.2 سياسات RLS للجداول الـ 14 الجديدة (`Migrations 020`–`023`)

| الترحيل | الجدول | `SELECT` | `INSERT` (`WITH CHECK`) | `UPDATE` (`USING` / `WITH CHECK`) | `DELETE` | 
| ----- | ----- | ----- | ----- | ----- | ----- | 
| `020` | `chart_of_accounts` | `reports.finance` | `coa.manage` | `coa.manage` / `coa.manage` | `FALSE` | 
| `020` | `journal_batches` | `reports.finance` | `FALSE` (`RPC-only`) | `FALSE` (`RPC-only`) | `FALSE` | 
| `020` | `supplier_returns` | `procurement.view` | `FALSE` (`RPC-only`) | `FALSE` (`RPC-only`) | `FALSE` | 
| `020` | `supplier_advances` | `procurement.view` | `FALSE` (`RPC-only`) | `FALSE` (`RPC-only`) | `FALSE` | 
| `021` | `branches` | `is_project_member` | `branches.manage` | `branches.manage` / `branches.manage` | `FALSE` | 
| `021` | `warehouses` | `is_project_member` | `branches.manage` | `branches.manage` / `branches.manage` (+ `REVOKE UPDATE(stock_revision)`) | `FALSE` | 
| `021` | `warehouse_stock_balances` | `inventory.view` | `FALSE` (`RPC-only`) | `FALSE` (`RPC-only`) | `FALSE` | 
| `021` | `stock_transfers` | `inventory.view` | `transfers.create` ∧ `status='draft'` | `FALSE` (`RPC-only`) | `FALSE` | 
| `021` | `stock_transfer_items` | `inventory.view` | `transfers.create` ∧ جلسة التحويل `draft` بنفس `project_id` | `FALSE` (`RPC-only`) | `FALSE` | 
| `022` | `inventory_audit_sessions` | `inventory.view` | `audit.count` ∧ `status IN ('draft','counting')` ∧ `created_by=auth.uid()` | `audit.count` ∧ `status IN ('draft','counting','review')` في كليهما (+ مشغّل منع نقل المشروع/الاعتماد المباشر) | `FALSE` | 
| `022` | `inventory_audit_lines` | `inventory.view` | `audit.count` ∧ الجلسة الأم في `('draft','counting')` بنفس `project_id` | نفس الشرط في `USING` و`WITH CHECK` | `FALSE` | 
| `023` | `pos_shifts` | `pos.sell` | `pos.shift.open` ∧ `status='open'` ∧ `opened_by=auth.uid()` | `FALSE` (`RPC-only`) | `FALSE` | 
| `023` | `pos_shift_cash_events` | `pos.sell` | `FALSE` (`RPC-only`) | `FALSE` (`RPC-only`) | `FALSE` | 
| `023` | `pos_held_carts` | `pos.sell` ∧ (`created_by=auth.uid()` ∨ `pos.shift.close_any` ∨ `owner`) | `pos.sell` ∧ `created_by=auth.uid()` | نفس شرط `SELECT` في `USING` و`WITH CHECK` (+ منع تغيير `project_id`/`created_by`) | نفس شرط `SELECT` | 

## 7. تصميم حماية الدوال وصلاحيات التنفيذ (`EXECUTE PUBLIC` و`SECURITY DEFINER`)

في PostgreSQL، تمنح كل دالة جديدة صلاحية `EXECUTE` إلى `PUBLIC` افتراضياً؛ ولا يكفي `REVOKE ... FROM anon` لإزالة الصلاحية من `PUBLIC`. لذلك يُفرَض في `v2.7` **إلغاء صريح من `PUBLIC` أولاً** (`REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated;`) على كل دالة قبل منح أقل صلاحية مطلوبة فقط، مع **فصل تام** بين الدوال المكشوفة لـ RLS والدوال الداخلية الحساسة:

| الدالة | النوع (`SECURITY`) | الغرض | `PUBLIC` | `anon` | `authenticated` | `service_role` | التحقق من الهوية والعضوية | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `public.default_permissions_for_role(TEXT)` | `INVOKER` (`IMMUTABLE`) | إرجاع القالب الافتراضي للدور | **REVOKE** | **REVOKE** | **REVOKE** *(تستدعى داخلياً فقط)* | `GRANT` | دالة نقية بلا بيانات عملاء | 
| `public.has_project_permission(UUID, TEXT)` *(معاملان فقط — لا تقبل `p_user_id`)* | `DEFINER` (`STABLE`) | تقييم صلاحية المستخدم المصادق عليه حالياً (`auth.uid()`) لسياسات RLS | **REVOKE** | **REVOKE** | **`GRANT`** *(لعمل RLS)* | `GRANT` | تستخدم `auth.uid()` حصراً؛ **يستحيل** تمرير `user_id` لمستخدم آخر | 
| `public._has_project_permission_for_user(UUID, TEXT, UUID)` *(داخلية)* | `DEFINER` (`STABLE`) | تقييم صلاحية فاعل مُمرَّر داخل RPCs المحمية | **REVOKE** | **REVOKE** | **REVOKE** | **`GRANT`** | لا يستطيع أي `authenticated` استدعاءها أو فحص صلاحيات غيره | 
| `public.update_member_permissions_atomic(...)` | `DEFINER` | تحديث `permissions_json` لعضو | **REVOKE** | **REVOKE** | **REVOKE** | **`GRANT`** | ACL: `EXECUTE` لـ `service_role` فقط + تحقق أن `p_actor_user_id` هو `owner_id` للمشروع | 
| `public.seed_default_coa_for_project(UUID)` | `DEFINER` | بذر حسابات النظام القياسية لمشروع | **REVOKE** | **REVOKE** | **REVOKE** | **`GRANT`** | ACL: `EXECUTE` لـ `service_role` فقط + تحقق وجود المشروع | 
| `public._resolve_system_coa_account(UUID, TEXT, TEXT)` *(داخلية)* | `DEFINER` (`STABLE`) | جلب والتحقق من حساب COA نظامي | **REVOKE** | **REVOKE** | **REVOKE** | **`GRANT`** | تُستدعى من RPCs فقط وتتحقق من `project_id`, `is_active`, `is_posting`, `account_type` | 
| `public.post_journal_batch_atomic(...)` | `DEFINER` | ترحيل دفعة قيود بقفل `FOR UPDATE` | **REVOKE** | **REVOKE** | **REVOKE** | **`GRANT`** | ACL: `EXECUTE` لـ `service_role` فقط + `_has_project_permission_for_user(..., 'journal.post', p_actor)` | 
| `public.reverse_journal_batch_atomic(...)` | `DEFINER` | إنشاء قيد عكسي وإلغاء الدفعة الأصلية | **REVOKE** | **REVOKE** | **REVOKE** | **`GRANT`** | ACL: `EXECUTE` لـ `service_role` فقط + `_has_project_permission_for_user(..., 'journal.reverse', p_actor)` | 
| `public.approve_stock_audit_quantities_atomic(...)` | `DEFINER` | اعتماد فروقات الكميات فقط دون قيد مالي | **REVOKE** | **REVOKE** | **REVOKE** | **`GRANT`** | ACL: `EXECUTE` لـ `service_role` فقط + `audit.approve` + `Maker-Checker` | 
| `public.bump_wh_rev_on_ins()`, `public.bump_wh_rev_on_del()`, `public.bump_wh_rev_on_upd()` *(دوال Trigger داخلية)* | `DEFINER` | رفع `stock_revision` لمخزن واحد من داخل المشغّل | **REVOKE** | **REVOKE** | **REVOKE** | **REVOKE** *(تستدعى من مشغّل `DEFINER` فقط)* | لا يملك أحد `EXECUTE` مباشر عليها سوى مالك الدالة (`postgres`) | 
| جميع دوال المشغلات (`guard_*`, `coa_prevent_*`, `assert_*`, `bump_*`, `check_single_*`) | `DEFINER` | حماية القيود والمخزون والـ COA | **REVOKE** | **REVOKE** | **REVOKE** | **REVOKE** *(تستدعى عبر محرك Triggers فقط)* | غير قابلة للاستدعاء المباشر عبر PostgREST/RPC | 

> **اختبارات الإثبات الإلزامية (`T-FN-01`..`T-FN-05` في القسم 17):** (1) فشل `anon` في استدعاء أي دالة (`42501`)، (2) فشل `authenticated` في استدعاء `_has_project_permission_for_user` أو دوال Trigger `bump_wh_rev_on_*` أو أي `*_atomic`، (3) استحالة استعلام `authenticated` عن صلاحيات مستخدم آخر (لا يوجد معامل `p_user_id` في `has_project_permission`)، (4) التحقق أن سياسات RLS تعمل بسلاسة مع `has_project_permission(project_id, perm)`، (5) عدم منح `service_role` صلاحية `EXECUTE` على دوال المشغلات الداخلية.

## 8. تصميم `stock_revision` المصحَّح في `v2.9` (صفر اعتماد على `current_setting` / GUC + سحب `UPDATE` الجدولي)

1. **إزالة `current_setting(v_dedup, true)` بالكامل:** في `v2.7` كان استخدام متغير الجلسة `v_dedup` لتجاوز زيادة `stock_revision` يتيح لأي جلسة SQL تزوير `set_config` وتعطيل اكتشاف تغيّر المخزون أثناء الجرد. أُزيل هذا المتغير تماماً من `v2.8` بحيث لا يُقرأ أي `current_setting` داخل منطق سلامة العداد.

2. **التصميم البديل غير القابل للتزوير (مشغلات `FOR EACH STATEMENT` + صلاحيات جدولية/عمودية حقيقية):**

   * **الطبقة 1 — سحب `UPDATE` على مستوى الجدول ثم منح الأعمدة الآمنة فقط:** في PostgreSQL، سحب عمود عبر `REVOKE UPDATE (col)` لا يبطل صلاحية `UPDATE` الممنوحة على مستوى الجدول. لذلك ننفّذ صراحةً:

     * `REVOKE ALL ON public.warehouses FROM PUBLIC, anon, authenticated, service_role;`

     * `GRANT SELECT ON public.warehouses TO authenticated, service_role;`

     * `GRANT INSERT (project_id, branch_id, code, name, is_default, is_active) ON public.warehouses TO authenticated, service_role;`

     * `GRANT UPDATE (branch_id, code, name, is_default, is_active) ON public.warehouses TO authenticated, service_role;`
       وبهذا يصبح `has_table_privilege(..., 'public.warehouses', 'UPDATE') = FALSE` و`has_column_privilege(..., 'public.warehouses', 'stock_revision', 'UPDATE') = FALSE` لكل من `anon` و`authenticated` و`service_role`.

   * **الطبقة 2 — مشغلات `AFTER ... FOR EACH STATEMENT` مع `Transition Tables` (`old_rows` / `new_rows`):** بدلاً من `v_dedup`، تُنشأ 3 مشغلات مستقلة (`trg_bump_wh_rev_ins`, `trg_bump_wh_rev_upd`, `trg_bump_wh_rev_del`) تستخرج المخازن المتأثرة فعلياً بـ `SELECT DISTINCT project_id, warehouse_id ... ORDER BY warehouse_id ASC` وترفع `stock_revision = stock_revision + 1` حتمياً لكل مخزن متأثر مرة واحدة لكل عبارة SQL، دون أي `set_config` ودون إمكانية تعطيلها أو تزويرها.

   * **الطبقة 3 — حارس نواة PostgreSQL (`pg_trigger_depth() >= 2` + زيادة أحادية `+1`):** يتحقق `trg_guard_warehouse_stock_revision` أن أي تغيير لـ `stock_revision` ناتج حصراً عن مشغّل داخلي (`pg_trigger_depth() >= 2`) وبمقدار `NEW.stock_revision = OLD.stock_revision + 1` فقط، مع `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated, service_role`.

3. **التصريح الصريح بحدود الضمان:** التصميم يحمي `stock_revision` على مستوى محرك PostgreSQL ضد `PUBLIC` و`anon` و`authenticated` (جميع الأدوار الأربعة بما فيها `owner`) و`service_role` (في الاستدعاءات العادية). أما دور `superuser` / `postgres` المالك للجدول فيملك بحكم طبيعة PostgreSQL قدرة إعادة منح الصلاحيات أو تعديل `session_replication_role`؛ لذا لا ندّعي حماية مطلقة ضد `superuser`.

4. **ثبات مفتاح الرصيد:** يمنع `trg_guard_wsb_id_immutable` تغيير `warehouse_stock_balances.id` لأن مطابقة `OLD/NEW` في Transition Tables تعتمد على هذا المفتاح. ويُرتّب تحديث عدة مخازن حسب `(project_id, warehouse_id)`.

5. **إثبات الصلاحيات الفعلية:** يُشترط اجتياز اختبارات `T-PRIV-01`..`T-PRIV-04` (`has_table_privilege` و`has_column_privilege`) و`T-REV-01`..`T-REV-09` على PostgreSQL حي قبل اعتبار الإصلاح مُثبَتاً عملياً.

## 9. تصميم دليل الحسابات وحسابات النظام المطلوبة قبل التقييم والترحيل المالي للجرد

1. **المشكلة التي أُغلقت:** الأكواد `'1200'` و`'4210'` و`'5120'` ليست مضمونة الوجود تلقائياً في مشروع جديد أو مشروع عدّل دليله، والاعتماد عليها نصياً دون تحقق يسبب فشل اعتماد الجرد أو قيداً معطوباً.

2. **آلية ربط حسابات النظام (`System Account Mapping`) بدون UUID ثابت بين المشاريع:**

   * يُضاف إلى `public.chart_of_accounts` في `Migration 020` عمود `system_role TEXT` مع فهرس فريد جزئي `uq_coa_project_system_role ON public.chart_of_accounts (project_id, system_role) WHERE system_role IS NOT NULL`.

   * الحسابات النظامية المطلوبة لعمليات المشروع (بذر صارم `Fail-Loud` عبر `seed_default_coa_for_project(p_project_id)` — يرفض أي تعارض كود أو `system_role` أو `account_type` بدلاً من `ON CONFLICT DO NOTHING` الصامت):

| `system_role` | الكود القياسي | الاسم العربي | `account_type` | `is_posting` | الاستخدام | 
| ----- | ----- | ----- | ----- | ----- | ----- | 
| `cash_main` | `1110` | الصندوق الرئيسي | `asset` | `TRUE` | المبيعات النقدية والورديات | 
| `bank_main` | `1120` | الحساب البنكي | `asset` | `TRUE` | التحصيل والتسوية البنكية | 
| `ar_customers` | `1130` | ذمم العملاء | `asset` | `TRUE` | الفواتير الآجلة والدفعات | 
| `courier_clearing` | `1140` | تسوية شركات التوصيل (COD) | `asset` | `TRUE` | شحنات وتسويات التوصيل | 
| `inventory_asset` | `1200` | أصل المخزون | `asset` | `TRUE` | استلام المشتريات والصرف وفروقات الجرد | 
| `ap_suppliers` | `2110` | ذمم الموردين | `liability` | `TRUE` | فواتير ومرتجعات الموردين | 
| `sales_revenue` | `4100` | إيرادات المبيعات | `revenue` | `TRUE` | فواتير المبيعات وPOS | 
| `inventory_overage` | `4210` | إيراد فائض الجرد المخزني | `revenue` | `TRUE` | فروقات الجرد الموجبة (`variance > 0`) | 
| `cogs_expense` | `5110` | تكلفة البضاعة المباعة (COGS) | `expense` | `TRUE` | تكلفة الصرف عند البيع | 
| `inventory_shrinkage` | `5120` | مصروف عجز وتلف الجرد | `expense` | `TRUE` | فروقات الجرد السالبة (`variance < 0`) | 

3. **التحقق الإلزامي قبل أي تقييم أو ترحيل مالي (`_resolve_system_coa_account`):**

   * لا يُستدعى `_resolve_system_coa_account` في اعتماد الكميات؛ يُستدعى فقط داخل مسار التقييم والترحيل المالي المستقبلي بعد اعتماد `DEC-04` و`DEC-09`، وقبل إنشاء أي قيد مالي. اعتماد الكميات لا يتطلب وجود حسابات COA لأنه لا ينشئ قيوداً.

   * تتحقق الدالة أن الحساب: (أ) ينتمي إلى `p_project_id` نفسه، (ب) موجود، (ج) `is_active = TRUE`، (د) `is_posting = TRUE`، (هـ) `account_type = expected_type`.

   * عند أي خلل في مسار التقييم المالي، تُطلِق الدالة استثناءً صريحاً قبل إنشاء القيد، مع ضمان ذرية العملية المالية. لا يُستخدم هذا الفحص لمنع اعتماد الكميات فقط.

   * ملاحظة: تبقى طريقة تقييم التكلفة (`WAC`/`FIFO`/`Latest Cost`) معلّقة على قرارك في `DEC-04` ولا تُحسم هنا.

## 10. تصميم ترتيب الأقفال والتزامن (`Unified Lock Ordering Protocol`)

### 10.1 سبب خطر `Deadlock` في `v2.6` وحله الموحد

في `v2.6` كانت حركات المخزون العادية تقفل `warehouse_stock_balances` أولاً ثم يحدّث المشغّل `warehouses.stock_revision` (فيطلب قفل صف `warehouses`)، بينما كانت `approve_stock_audit_quantities_atomic` تقفل `warehouses` أولاً ثم `warehouse_stock_balances` — وهو ترتيب عكسي (`AB-BA`) يؤدي إلى `40P01 deadlock_detected` عند تزامن بيع أو تحويل مع اعتماد جرد.

### 10.2 بروتوكول ترتيب الأقفال الموحد الإلزامي (6 مستويات — بلا أي استثناء)

تلتزم **جميع العمليات الـ 7 المغيّرة للمخزون** بترتيب الأقفال التصاعدي الحتمي التالي داخل المعاملة الواحدة:

| المستوى | الجدول المُقفَل | نوع القفل وترتيب الصفوف | ملاحظة إلزامية | 
| ----- | ----- | ----- | ----- | 
| **L1** | الرأس التشغيلي (`inventory_audit_sessions` / `stock_transfers` / `pos_shifts` / `orders`) | `FOR UPDATE` بترتيب `ORDER BY id ASC` | يمنع تزامن اعتماد مزدوج أو إغلاق وردية أثناء بيع | 
| **L2** | `public.warehouses` | **`FOR UPDATE` بترتيب `ORDER BY id ASC`** | **يُقفَل دائماً قبل `warehouse_stock_balances`**؛ بالتالي عندما يحدّث المشغّل `stock_revision` لاحقاً يكون القفل مُستحوذاً عليه مسبقاً! | 
| **L3** | `public.warehouse_stock_balances` | `FOR UPDATE` بترتيب `ORDER BY warehouse_id ASC, COALESCE(inventory_item_id, variant_id) ASC` | يمنع أي تقاطع بين عمليتين تمسان نفس الصنفين بترتيب مختلف | 
| **L4** | الأصل التجميعي (`inventory_items` / `product_variants`) | `FOR UPDATE` بترتيب `ORDER BY id ASC` | لمزامنة `qty` / `stock_qty` القديمة دون تعارض | 
| **L5** | سجل الحركات (`inventory_movements` / `variant_stock_movements`) | `INSERT` (`idempotency_key` فريد) | إضافة فقط (Append-Only) | 
| **L6** | القيود المحاسبية (`journal_batches` ← `financial_ledger`) | `FOR UPDATE` / `INSERT` ثم `posted` | الترحيل بعد استقرار الأرصدة المخزنية | 

### 10.3 خريطة مطابقة الترتيب على جميع العمليات الـ 7

| العملية | L1 (الرأس) | L2 (المخازن — أولاً) | L3 (الأرصدة) | L4 (الأصل) | L5 (الحركة) | L6 (القيد) | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| **1. `POS Sale`** | `pos_shifts` (`FOR UPDATE`) | `warehouses(shift.warehouse_id)` | `wsb` (`ORDER BY item/var`) | `inventory_items`/`product_variants` | `order_out` | مبيعات + `COGS` | 
| **2. `Purchase Receipt`** | — | `warehouses(target_wh)` | `wsb` (`ORDER BY item/var`) | `inventory_items`/`product_variants` | `purchase_in` | مخزون / ذمم مورد | 
| **3. `Purchase Return`** | `purchase_invoices` (`FOR KEY SHARE`) | `warehouses(target_wh)` | `wsb` (`ORDER BY item/var`) | `inventory_items`/`product_variants` | `adjustment` (`return_out`) | ذمم مورد / مخزون | 
| **4. `Sales Return / Exchange`** | `orders`/`pos_shifts` | `warehouses(target_wh)` | `wsb` (`ORDER BY item/var`) | `inventory_items`/`product_variants` | `return_in` (+ `order_out`) | قيد عكسي للمبيعات و`COGS` | 
| **5. `Warehouse Transfer`** | `stock_transfers` (`FOR UPDATE`) | **`warehouses` (`from_wh`, `to_wh` بترتيب `ORDER BY id ASC`)** | `wsb` للوجهتين (`ORDER BY wh_id, item/var`) | لا تغيير في المجموع الكلي | حركتا تحويل موثقتان | لا أثر ربح/خسارة | 
| **6. `Stock Adjustment / Dispose`** | — | `warehouses(target_wh)` | `wsb` (`ORDER BY item/var`) | `inventory_items`/`product_variants` | `adjustment` | عجز/فائض أو تلف | 
| **7. `Stock Audit Approval`** | `inventory_audit_sessions` (`FOR UPDATE`) | `warehouses(sess.warehouse_id)` (`FOR UPDATE`) | `wsb` (`ORDER BY item/var`) | `inventory_items`/`product_variants` | `adjustment` | مرحلة التقييم المالي اللاحقة (محجوبة على DEC-04/DEC-09) | 

### 10.4 سياسة إعادة المحاولة عند حدوث `Deadlock` (`40P01`)

* على مستوى طبقة الخادم (`server/index.js`) فقط (خارج المعاملة القاعدية): عند استقبال رمز PostgreSQL `40P01` أو `40001` (`serialization_failure`)، يُسمح بإعادة المحاولة بحد أقصى **3 محاولات** مع تأخير عشوائي (`50ms`, `120ms`, `250ms`) وبنفس `Idempotency-Key` الأصلي.

* **ممنوع إخفاء الخطأ:** إذا فشلت المحاولة الثالثة، تُرجَع استجابة `409 CONCURRENCY_CONFLICT` موثقة في السجل دون تكرار أي حركة أو قيد (لأن المعاملة السابقة تراجعت كلياً بـ `ROLLBACK`).

* اختبارات الوحدات (`Unit`) لا تُعدّ دليلاً على السلامة من `Deadlock`؛ الإثبات الوحيد هو اختبارات اتصالين PostgreSQL مستقلين (`T-CONC-01..04` في القسم 17).

## 11. تصميم العلاقات متعددة المستأجرين (`Multi-Tenant Foreign Keys`)

تمت مراجعة جميع الجداول التي تحمل `project_id` في الترحيلات `001`–`018` والمقترحة `019`–`023` للتأكد من عدم وجود أي مفتاح أجنبي أحادي UUID يسمح بربط سجل من مشروع بسجل من مشروع آخر:

| الجدول | العمود / العلاقة | الوضع في `v2.6` / `001–018` | التصحيح في `v2.7` | سياسة `ON DELETE` | 
| ----- | ----- | ----- | ----- | ----- | 
| `pos_held_carts` | `customer_id` | `REFERENCES public.customers(id) ON DELETE SET NULL` (`v2.6:1856`) — **ثغرة عابرة للمشروع** | إضافة `uq_customers_project_id_id UNIQUE (project_id, id)` في `019` + `CONSTRAINT fk_held_carts_customer FOREIGN KEY (project_id, customer_id) REFERENCES public.customers(project_id, id) ON DELETE RESTRICT` في `023` | `ON DELETE RESTRICT` *(آمن مع `project_id NOT NULL` ويمنع فقدان المرجع)* | 
| `pos_held_carts` | `shift_id` | `FOREIGN KEY (project_id, shift_id)` (`v2.6:1863`) — لا يضمن تطابق الفرع | إضافة `uq_pos_shifts_proj_branch_id UNIQUE (project_id, branch_id, id)` وتحويل FK إلى `FOREIGN KEY (project_id, branch_id, shift_id) REFERENCES public.pos_shifts(project_id, branch_id, id) ON DELETE RESTRICT` | `ON DELETE RESTRICT` | 
| `customers` (`001:141`) | `referred_by` | `REFERENCES public.customers(id)` أحادي UUID في `001` (ممنوع تعديل `001`) | مشغّل `trg_guard_customer_referred_by_same_project` في `Migration 019` يتحقق أن `referred_by` ينتمي لنفس `project_id` | يظل `ON DELETE SET NULL` الأصلي في `001` مع ضمان عزل المستأجر | 
| `products` (`001:101`) | مرجع أب للمتغيرات | لم يكن له `UNIQUE (project_id, id)` | إضافة `uq_products_project_id_id UNIQUE (project_id, id)` في `Migration 019` وتحصين `product_variants` بمشغّل تطابق `project_id` مع المنتج الأب | لا تعديل على `001` أو `016` | 
| جميع المفاتيح المركبة الأخرى الـ 20 في `020`–`023` | `coa`, `jb`, `sup_ret`, `sup_adv`, `warehouses`, `wsb`, `transfers`, `audits`, `pos_shifts` | جميعها مركبة بـ `(project_id, ...)` مع `ON DELETE RESTRICT` (أو `CASCADE` للأسطر التابعة لرأسها فقط) | مُتحقَّق من سلامتها بالكامل (`0` مفاتيح مركبة تستخدم `ON DELETE SET NULL`) | `RESTRICT` / `CASCADE` (للأسطر التابعة فقط) | 

## 12. تصميم تقييم الجرد وعلاقته بـ `WAC` (دون حسم `DEC-04` أو `DEC-09`)

### 12.1 الفصل الصريح للمتغيرات الحسابية لكل سطر جرد

* **كمية النظام عند اللقطة (`system_qty_snapshot`):** الرصيد المسجل في `warehouse_stock_balances.qty_on_hand` لحظة فتح الجلسة.

* **صافي الحركات اللاحقة للقطة (`delta_since_snapshot`):** مجموع `qty_delta` للحركات المشروعة التي حدثت على نفس المخزن والصنف بعد `snapshot_stock_revision` وحتى `review_stock_revision` (عند اعتماد `allow_with_delta` في `DEC-05`).

* **الكمية الدفترية المتوقعة (`effective_expected_qty`):** `system_qty_snapshot + delta_since_snapshot`.

* **الكمية الفعلية المعدودة (`counted_qty`):** ما عدّه الموظف فعلياً على الرف.

* **فرق الجرد (`variance_qty`):** `counted_qty - effective_expected_qty` (موجب = فائض، سالب = عجز، صفر = مطابق).

* **تكلفة الوحدة المرجعية (`reference_unit_cost`):** `unit_cost_snapshot` الملتقطة من `warehouse_stock_balances.avg_unit_cost_lyd` (أو حسب قرار `DEC-04`).

* **قيمة الفرق (`variance_value_lyd`):** `round(abs(variance_qty) * reference_unit_cost, 3)`.

### 12.2 جدول السيناريوهات الـ 5 وأثرها المخزني والمحاسبي

| السيناريو | الأثر على `warehouse_stock_balances` | الأثر على `avg_unit_cost_lyd` | الأثر على `COGS` | الأثر المحاسبي المقترح (عند اعتماد `DEC-04`) | 
| ----- | ----- | ----- | ----- | ----- | 
| **1. عجز (`variance < 0`)** | إنقاص `qty_on_hand` بمقدار `abs(variance)` + حركة `adjustment` سالبة | **لا يتغير** `avg_unit_cost_lyd` (تُخصم الكمية بنفس متوسط التكلفة الحالي؛ وتُصفّر القيمة الإجمالية نسبياً) | لا يؤثر مباشرة على `COGS` المبيعات السابقة؛ يُسجَّل كمصروف عجز جرد مستقل | مدين `inventory_shrinkage (5120)` / دائن `inventory_asset (1200)` بقيمة `variance_value_lyd` | 
| **2. فائض (`variance > 0`)** | زيادة `qty_on_hand` بمقدار `variance` + حركة `adjustment` موجبة | يعتمد على **بديل تسعير الفائض أدناه** (مع البديل أ لا يتغير المتوسط) | يحدد تكلفة الصرف المستقبلية للوحدات الفائضة عند بيعها | مدين `inventory_asset (1200)` / دائن `inventory_overage (4210)` بقيمة `variance_value_lyd` | 
| **3. لا يوجد فرق (`variance = 0`)** | لا تعديل على الرصيد ولا حركة تسوية | لا تغيير | لا تغيير | لا يُنشأ قيد محاسبي (ولا دفعة فارغة) | 
| **4. منتج بمتغيرات (`product_variants`)** | التعديل يتم حصراً على صف المتغير في `warehouse_stock_balances` (`variant_id IS NOT NULL`) ومزامنة `product_variants.stock_qty`؛ **ولا يُمسّ** `inventory_items` لمنع الازدواجية | لكل متغير `avg_unit_cost_lyd` مستقل داخل كل مخزن | عند بيع المتغير يُحسب `COGS` من `avg_unit_cost_lyd` الخاص بذلك المتغير والمخزن | يُدرج في `variantsAssetValue` ضمن الأصول المخزنية **فقط بعد اعتماد `DEC-09`** | 
| **5. منتج متعدد المخازن** | التعديل محصور في `warehouse_id` الخاص بجلسة الجرد فقط دون المساس بالمخازن الأخرى | يبقى `avg_unit_cost_lyd` مستقلاً لكل مخزن (لا يُعاد خلط التكلفة بين المخازن) | `COGS` يُقرأ من مخزن البيع نفسه | القيد يعكس أثر المخزن المجرود فقط ويُوسَم بالفرع/المخزن | 

### 12.3 البدائل المحاسبية لتسعير فائض الجرد (`variance > 0`) — بانتظار قرارك مع `DEC-04`

* **البديل (أ) — التسعير بمتوسط التكلفة الحالي للمخزن (`current avg_unit_cost_lyd`):** يحافظ على استقرار `WAC` دون تشويه، ومناسب عند وجود رصيد سابق؛ وإذا كان `avg_unit_cost_lyd = 0` يُشترط إدخال تكلفة مرجعية معتمدة أو آخر تكلفة شراء مسجلة.

* **البديل (ب) — التسعير بآخر تكلفة شراء (`Latest Purchase Cost`):** يعكس أحدث سعر سوقي لكنه يُعدّل `avg_unit_cost_lyd` عند الفائض.

* **البديل (ج) — تكلفة استبدال يدوية يحددها المحاسب عند المراجعة:** أدق للبضاعة التي تغيّر سعرها جذرياً لكنه يتطلب خطوة مراجعة إضافية.

* **ما يمكن بناؤه قبل حسم `DEC-04` مقابل ما ينتظر القرار:** يمكن بناء بنية جلسات الجرد وتسجيل العد والفروقات الكمية والحركات الكمية، بينما **يُعلَّق (`BLOCKED`)** تفعيل الصيغة النهائية لـ `avg_unit_cost_lyd` وقيد التقييم المالي النهائي و`variantsAssetValue` حتى اعتمادك الصريح لـ **`DEC-04`** و`DEC-09`.

## 13. مواصفات المنتجات والمتغيرات للملابس والحقائب والأحذية (متطلب أساسي — 14 معيار قبول)

تُعدّ تغطية القطاعات الثلاثة (**الملابس، الأحذية، الحقائب**) ونظام المتغيرات متطلباً جوهرياً غير اختياري، ومبنية على الأعمدة الفعلية المُثبَتة في `001_initial_schema.sql:101-117` (`products`: `price_lyd`, `image_url`) و`016_pro_variants_and_categories_engine.sql:50-66` (`product_variants`: `product_id`, `sku`, `barcode`, `label`, `attributes_json`, `price_lyd`, `cost_lyd`, `stock_qty`, `min_stock`, `image_url`, `is_active`):

 1. **ملابس متعددة الألوان والمقاسات:** منتج أب واحد (مثل: قميص كتان) يولّد مصفوفة متغيرات (مثلاً: 3 ألوان × 4 مقاسات = 12 متغيراً) مخزنة في `attributes_json` (مثل `{"color":"أسود","size":"L"}`).

 2. **أحذية بمقاسات متعددة:** منتج أب واحد بمقاسات رقمية (`39`–`45`) مع إمكانية إضافة اللون أو القصة كخاصية إضافية.

 3. **حقائب بخصائص اللون/المادة/الحجم:** منتج أب واحد بخصائص مثل `{"color":"بني","material":"جلد طبيعي","size":"متوسط"}`.

 4. **SKU مستقل لكل متغير:** `product_variants.sku` فريد لكل مشروع عند عدم فراغه (`uq_variants_proj_sku` في `Migration 021`).

 5. **Barcode مستقل وفريد لكل متغير:** `product_variants.barcode` فريد لكل مشروع عند عدم فراغه (`uq_variants_proj_barcode` في `Migration 021`) مع مولّد `Code128` SVG وطباعة ملصقات (`STEP 98–99`).

 6. **مخزون مستقل لكل متغير داخل كل مخزن:** عبر `warehouse_stock_balances (project_id, warehouse_id, variant_id)` بنمط `Exclusive-Arc` (`inventory_item_id IS NULL`).

 7. **تسعير مرن للمنتج والمتغير:** السعر الافتراضي من `products.price_lyd` مع قدرة كل متغير على حمل سعره المستقل في `product_variants.price_lyd` وتكلفته المستقلة في `avg_unit_cost_lyd`.

 8. **صور مرتبطة بالمنتج والمتغير:** عرض `product_variants.image_url` عند توفرها والرجوع تلقائياً إلى `products.image_url` عند فراغها في الكتالوج وPOS.

 9. **البيع عبر POS بالمتغير الصحيح:** مسح باركود المتغير أو اختياره من مصفوفة اللون/المقاس يخصم من `warehouse_stock_balances` الخاص بذلك المتغير ومخزن الوردية فقط، ويحفظ `variant_id` و`variant_sku` في `order_items` (`016:102-104`).

10. **المرتجعات والاستبدال للمتغير الصحيح:** إرجاع مقاس `M` واستبداله بمقاس `L` يُنشئ `return_in` لـ `M` و`order_out` لـ `L` مع تسوية فرق السعر إن وجد وقيد محاسبي متوازن.

11. **تقارير المخزون والمبيعات على مستويين:** عرض إجمالي المنتج الأب مع إمكانية التوسيع (`Drill-down`) لكل متغير (مبيعات، رصيد حسب المخزن، راكد/يتيم).

12. **منع تكرار تعريف المتغيرات أو تعارضها:** قيد فريد على توليفة `(project_id, product_id, attributes_json)` للمتغيرات النشطة لمنع إنشاء متغيرين بنفس اللون والمقاس لنفس المنتج (`uq_variants_proj_prod_attrs` في `Migration 021`).

13. **تعدد المتغيرات مع تعدد الفروع والمخازن:** دعم وجود نفس المتغير بأرصدة وتكاليف مختلفة في مخزن فرع طرابلس ومخزن فرع بنغازي وتحويله بينهما عبر `stock_transfers`.

14. **منع اختلاط مخزون المنتج الأب بمخزون المتغيرات:** المنتج الذي له متغيرات يُدار مخزونه حصراً عبر `variant_id` في `warehouse_stock_balances`؛ ويُحظر احتساب رصيد في `inventory_items` ومخزون المتغيرات معاً لنفس المنتج (يُثبت باختبار `T-VAL-04` و`T-VAR-06`).

## 14. خطة الترحيلات مرتبة بالاعتماديات (`Migration Plan` — `Proposed Reference SQL — NOT EXECUTED`)

> **تصريح صريح:** جميع نصوص SQL أدناه مرجعية مقترحة للتنفيذ المستقبلي بعد الاعتماد، **لم تُطبَّق ولم تُختبر على PostgreSQL أو Supabase حي بعد (`NOT RUN`)**. لا تُعدَّل الترحيلات القائمة `001`–`018` مطلقاً.

| الترتيب | ملف الترحيل | الخطوة | يعتمد على | العناصر الأساسية المضافة | 
| ----- | ----- | ----- | ----- | ----- | 
| 1 | `019_granular_rbac_permissions.sql` | `STEP 78` | `001`–`018` | `permissions_json`، 43 صلاحية افتراضية لـ 4 أدوار، فصل `has_project_permission` عن `_has_project_permission_for_user`، `REVOKE FROM PUBLIC` لكل الدوال، المفاتيح المركبة `(project_id, id)` على 7 جداول أب، إسقاط 32 سياسة `FOR ALL` واستبدالها | 
| 2 | `020_coa_journal_batches_and_statements.sql` | `STEP 83A` | `019` | `chart_of_accounts` (`system_role` + بذور + `_resolve_system_coa_account`)، `journal_batches` (حارس الرأس + `FOR KEY SHARE`/`FOR UPDATE` + `uq_jb_single_reversal`)، `supplier_returns` (FK ثلاثي)، `supplier_advances` | 
| 3 | `021_multi_branch_warehouse_and_transfers.sql` | `STEP 84A` | `019`, `020` | `branches` (فهرس تعبيري)، `warehouses` (`uq_warehouses_proj_branch_id` + حماية `stock_revision` بـ `REVOKE UPDATE` و`pg_trigger_depth() >= 2`)، `warehouse_stock_balances` (`Exclusive-Arc`)، `stock_transfers` (`trg_guard_transfer_items_draft_only`)، فهارس تفرد `SKU`/`Barcode`/`attributes_json` على المتغيرات | 
| 4 | `022_stock_audit_sessions.sql` | `STEP 93` | `019`, `020`, `021` | `inventory_audit_sessions`، `inventory_audit_lines`، `approve_stock_audit_quantities_atomic` (كميات فقط؛ دون قيد) بترتيب الأقفال الموحد (L1→L6) والتحقق المسبق من حسابات COA النظامية وMaker-Checker، RLS محصنة | 
| 5 | `023_pos_shifts_and_held_carts.sql` | `STEP 102` | `019`, `021` | `pos_shifts` (`fk_pos_shifts_wh_same_branch` + `uq_pos_shifts_proj_branch_id`)، `pos_shift_cash_events`، `pos_held_carts` (`fk_held_carts_customer (project_id, customer_id)` + `fk_held_carts_shift_same_branch`)، RLS ملكية السلال | 

### 14.1 `Migration 019`: `supabase/migrations/019_granular_rbac_permissions.sql` (`STEP 78`)

```
-- ==============================================================================
-- Migration 019 (v2.7): 43-Permission RBAC, Split RLS/Internal Functions,
--                       REVOKE FROM PUBLIC, Multi-Tenant Keys, 32 Legacy Drops
-- Proposed Reference SQL (NOT EXECUTED) — Design-level Idempotent
-- ==============================================================================
BEGIN;

ALTER TABLE public.project_members
  ADD COLUMN IF NOT EXISTS permissions_json JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_project_members_permissions_obj') THEN
    ALTER TABLE public.project_members
      ADD CONSTRAINT chk_project_members_permissions_obj CHECK (jsonb_typeof(permissions_json) = 'object');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_suppliers_project_id_id') THEN
    ALTER TABLE public.suppliers ADD CONSTRAINT uq_suppliers_project_id_id UNIQUE (project_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_purchase_invoices_project_id_id') THEN
    ALTER TABLE public.purchase_invoices ADD CONSTRAINT uq_purchase_invoices_project_id_id UNIQUE (project_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_purchase_invoices_proj_sup_id') THEN
    ALTER TABLE public.purchase_invoices ADD CONSTRAINT uq_purchase_invoices_proj_sup_id UNIQUE (project_id, supplier_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_inventory_items_project_id_id') THEN
    ALTER TABLE public.inventory_items ADD CONSTRAINT uq_inventory_items_project_id_id UNIQUE (project_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_product_variants_project_id_id') THEN
    ALTER TABLE public.product_variants ADD CONSTRAINT uq_product_variants_project_id_id UNIQUE (project_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_customers_project_id_id') THEN
    ALTER TABLE public.customers ADD CONSTRAINT uq_customers_project_id_id UNIQUE (project_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_products_project_id_id') THEN
    ALTER TABLE public.products ADD CONSTRAINT uq_products_project_id_id UNIQUE (project_id, id);
  END IF;
END $$;

-- القالب الافتراضي للأدوار الأربعة الفعلية (43 صلاحية بوليانية)
CREATE OR REPLACE FUNCTION public.default_permissions_for_role(p_role TEXT)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT CASE p_role
    WHEN 'manager' THEN '{
      "catalog.view": true, "catalog.manage": true,
      "customers.view": true, "customers.manage": true,
      "orders.view": true, "orders.create": true, "orders.manage": true, "orders.refund": true,
      "invoices.create": true, "payments.collect": true,
      "inventory.view": true, "inventory.edit_catalog": true, "inventory.receive": true, "inventory.adjust": true,
      "transfers.create": true, "transfers.approve": true,
      "audit.count": true,
      "procurement.view": true, "procurement.manage_suppliers": true, "procurement.return": true,
      "logistics.view": true, "logistics.manage_partners": true,
      "expenses.create": true,
      "marketing.view": true, "marketing.manage": true,
      "pos.sell": true, "pos.shift.open": true, "pos.shift.close_own": true, "pos.shift.close_any": true,
      "pos.discount": true, "pos.exchange": true
    }'::jsonb
    WHEN 'accountant' THEN '{
      "catalog.view": true,
      "customers.view": true,
      "orders.view": true, "orders.refund": true,
      "invoices.create": true, "payments.collect": true,
      "inventory.view": true,
      "audit.approve": true,
      "procurement.view": true, "procurement.return": true,
      "logistics.view": true, "logistics.settle": true,
      "reports.finance": true, "expenses.create": true,
      "journal.post": true, "journal.reverse": true,
      "payroll.view": true
    }'::jsonb
    WHEN 'staff' THEN '{
      "catalog.view": true,
      "customers.view": true, "customers.manage": true,
      "orders.view": true, "orders.create": true,
      "inventory.view": true,
      "pos.sell": true, "pos.shift.open": true, "pos.shift.close_own": true
    }'::jsonb
    ELSE '{}'::jsonb
  END;
$$;
REVOKE ALL ON FUNCTION public.default_permissions_for_role(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.default_permissions_for_role(TEXT) TO service_role;

-- دالة داخلية حصراً للـ RPCs (ممنوعة عن PUBLIC وanon وauthenticated)
CREATE OR REPLACE FUNCTION public._has_project_permission_for_user(
  p_project_id UUID,
  p_perm TEXT,
  p_user_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role TEXT;
  v_perms JSONB;
  v_defaults JSONB;
BEGIN
  IF p_user_id IS NULL OR p_project_id IS NULL OR p_perm IS NULL OR btrim(p_perm) = '' THEN
    RETURN FALSE;
  END IF;

  IF EXISTS (SELECT 1 FROM public.projects p WHERE p.id = p_project_id AND p.owner_id = p_user_id) THEN
    RETURN TRUE;
  END IF;

  IF p_perm IN ('rbac.manage', 'branches.manage', 'coa.manage', 'payroll.manage') THEN
    RETURN FALSE;
  END IF;

  SELECT pm.role, COALESCE(pm.permissions_json, '{}'::jsonb)
    INTO v_role, v_perms
    FROM public.project_members pm
   WHERE pm.project_id = p_project_id AND pm.user_id = p_user_id
   LIMIT 1;

  IF NOT FOUND THEN RETURN FALSE; END IF;
  IF v_role = 'owner' THEN RETURN TRUE; END IF;

  IF v_perms ? p_perm AND jsonb_typeof(v_perms -> p_perm) = 'boolean' THEN
    RETURN (v_perms ->> p_perm)::BOOLEAN;
  END IF;

  v_defaults := public.default_permissions_for_role(v_role);
  RETURN COALESCE((v_defaults ->> p_perm)::BOOLEAN, FALSE);
END;
$$;
REVOKE ALL ON FUNCTION public._has_project_permission_for_user(UUID, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._has_project_permission_for_user(UUID, TEXT, UUID) TO service_role;

-- دالة RLS المكشوفة للمصادقين: معاملان فقط وتستخدم auth.uid() حصراً (يستحيل فحص صلاحيات مستخدم آخر)
CREATE OR REPLACE FUNCTION public.has_project_permission(
  p_project_id UUID,
  p_perm TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public._has_project_permission_for_user(p_project_id, p_perm, (SELECT auth.uid()));
$$;
REVOKE ALL ON FUNCTION public.has_project_permission(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_project_permission(UUID, TEXT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.update_member_permissions_atomic(
  p_project_id UUID,
  p_actor_user_id UUID,
  p_target_user_id UUID,
  p_permissions_json JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_updated JSONB;
BEGIN
  -- الوصول محصور بـ GRANT EXECUTE إلى service_role فقط؛ لا توجد دالة assertion خارجية غير معرّفة.
  IF NOT EXISTS (SELECT 1 FROM public.projects WHERE id = p_project_id AND owner_id = p_actor_user_id) THEN
    RAISE EXCEPTION 'FORBIDDEN_OWNER_ONLY';
  END IF;
  IF p_permissions_json IS NULL OR jsonb_typeof(p_permissions_json) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_PERMISSIONS_JSON';
  END IF;
  UPDATE public.project_members
     SET permissions_json = p_permissions_json
   WHERE project_id = p_project_id AND user_id = p_target_user_id AND role <> 'owner'
  RETURNING permissions_json INTO v_updated;
  IF NOT FOUND THEN RAISE EXCEPTION 'MEMBER_NOT_FOUND_OR_OWNER_PROTECTED'; END IF;
  RETURN jsonb_build_object('ok', TRUE, 'target_user_id', p_target_user_id, 'permissions_json', v_updated);
END;
$$;
REVOKE ALL ON FUNCTION public.update_member_permissions_atomic(UUID, UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_member_permissions_atomic(UUID, UUID, UUID, JSONB) TO service_role;

-- حماية حقول الكمية عبر ACL حقيقية، لا عبر GUC قابل للتغيير.
-- سحب UPDATE الجدولي أولاً مهم: REVOKE عمودي وحده لا يلغي UPDATE الممنوح على الجدول.
REVOKE UPDATE ON public.inventory_items FROM PUBLIC, anon, authenticated, service_role;
REVOKE UPDATE ON public.product_variants FROM PUBLIC, anon, authenticated, service_role;
-- منح أعمدة التشغيل الآمنة فقط؛ لا تشمل inventory_items.qty أو product_variants.stock_qty أو مفاتيح project_id/id.
GRANT UPDATE (supplier_id, name, sku, unit, base_unit, unit_factor, min_qty, unit_cost_lyd, updated_at)
  ON public.inventory_items TO authenticated, service_role;
GRANT UPDATE (product_id, sku, barcode, label, attributes_json, price_lyd, cost_lyd, min_stock, image_url, is_active, updated_at)
  ON public.product_variants TO authenticated, service_role;
-- تعديل qty/stock_qty يتم حصراً من RPCs SECURITY DEFINER المملوكة لمالك قاعدة البيانات.
-- لا يُستخدم request.jwt.claim.role أو أي Custom GUC كشرط تفويض داخل Trigger.
DROP TRIGGER IF EXISTS trg_guard_inventory_items_qty ON public.inventory_items;
DROP TRIGGER IF EXISTS trg_guard_product_variants_qty ON public.product_variants;
DROP FUNCTION IF EXISTS public.guard_direct_qty_mutation();


```

#### عقد انتقال إلزامي — إيقاف كتابة الكميات من RPCs اللقطة القديمة (`LEGACY-QTY-MIGRATION-01`)

**هذه المعالجة شرط سابق لتفعيل ACL أعلاه في أي بيئة مشتركة أو إنتاجية. لا يكفي سحب صلاحية `UPDATE` وحده، لأن RPCs التالية `SECURITY DEFINER` وتنفذ الكتابة بصلاحيات مالكها:**

1. `public.save_tenant_snapshot_atomic(UUID, JSONB)` في خط الأساس `005/006/007/010` يكتب `inventory_items.qty` ضمن Upsert المخزون؛ النسخة النهائية القائمة في `010_audit_hardening_and_perf.sql` تحتوي على `qty = EXCLUDED.qty`.

2. `public.save_tenant_variants_atomic(UUID, JSONB)` في `016_pro_variants_and_categories_engine.sql` يكتب `product_variants.stock_qty` ضمن Upsert المتغيرات، ويقبل القيمة من `p_snapshot->'productVariants'`.

3. `server/storage.js::saveTenantState` يستدعي RPC اللقطة الأساسية ثم يستدعي `save_tenant_variants_atomic` عند وجود بيانات المتغيرات. لذلك فإن استمرار واجهة الحفظ القديمة بعد تطبيق Migration 019 قد يكتب الكميات خارج مسار `recordStockMovement`/محرك الأرصدة الجديد، حتى لو مُنعت صلاحيات UPDATE المباشرة على الأدوار.

**التنفيذ المطلوب داخل STEP 78 وSTEP 80A، دون تعديل migrations التاريخية `001–018`:**

* قبل نشر ACL على بيئة مستخدمة، أضف في `Migration 019` نسخ `CREATE OR REPLACE FUNCTION` متوافقة من RPCs اللقطة القديمة بحيث:

  * `save_tenant_snapshot_atomic` يحفظ بيانات الصنف الوصفية فقط، ولا يقرأ/يكتب `inventory_items.qty` ولا يغيرها في `ON CONFLICT`.

  * `save_tenant_variants_atomic` يحفظ بيانات المتغيرات الوصفية فقط، ولا يقرأ/يكتب `product_variants.stock_qty` ولا يغيرها في `ON CONFLICT`.

  * لا تُحذف أو تُصفّر أي كمية عند غياب الحقل من JSON، ولا يُسمح بتفسير غياب الحقل كصفر.

  * تظل حماية المستأجر، التحقق من UUID، القفل، الذرية، سلوك الحذف، وقيود المشروع القائمة محفوظة؛ ويجب مراجعة كل جسم دالة كامل لا إجراء استبدال نصي جزئي.

* عدّل `server/storage.js` وطبقة التحويل/التطبيع بحيث تكون حقول الكمية خارج payloads الخاصة باللقطات الوصفية، وأن أي تغيير كمية يمر حصراً عبر RPC مخزني مخصص يسجل الحركة ويحدّث الرصيد المرجعي داخل معاملة واحدة.

* لا تعتبر `variant_stock_movements` أو `inventory_movements` وحدهما رصيداً مرجعياً ما لم تثبت الخطة/الكود كيفية احتساب رصيد افتتاحي موثوق ومصالحة جميع البيانات التاريخية. قبل قطع الكتابة القديمة يجب تنفيذ backfill/reconciliation قابل لإعادة التشغيل يثبت لكل صنف/متغير أن:
  `opening_balance + SUM(accepted_movement_deltas) = canonical_on_hand`
  مع معالجة الكميات الافتتاحية القديمة، السالب/الموجب، التحويلات، المرتجعات، الوحدات، ومخازن/فروع المشروع.

* يجب أن تكون هناك مرحلة توافق قابلة للتراجع: (أ) جرد/نسخة احتياطية ومصالحة قبلية، (ب) نشر RPCs المتوافقة وواجهات القراءة/الكتابة الجديدة، (ج) تحقق بعدي من تطابق الكميات، (د) تفعيل REVOKE/GRANT العمودي، (هـ) اختبار rollback على قاعدة اختبار. لا تُطبق ACL قبل إثبات أن التطبيق لم يعد يعتمد على كتابة الكميات عبر RPCs اللقطة.

* يجب أن تتعامل الخطة مع وجود أكثر من نسخة تطبيق/خادم تعمل بالتزامن: أي نسخة قديمة ترسل payload كاملاً لا يجوز أن تعيد كتابة الكمية. يجب أن ترفض RPC الجديدة الحقول الكمية غير المسموح بها أو تتجاهلها وفق عقد موحد موثق، مع اختبار يمنع silent acceptance أو reset.

* لا تمنح `service_role` صلاحية UPDATE على أعمدة الكمية كحل التفافي. صلاحية `service_role` على RPC محدد لا تعني السماح بمسار snapshot عام لتعديل الكمية.

* يجب توثيق ترتيب نشر Migration 019 مع STEP 80A وعمليات البيانات؛ إذا تعذر ضمان نشر ذري بين قاعدة البيانات والخادم، يجب أن يكون التصميم آمناً في كل مرحلة انتقالية، وإلا يتوقف التنفيذ ولا يطبق Migration.

**اختبارات قبول إلزامية قبل اعتبار STEP 78/80A مكتملين:**

* استدعاء `save_tenant_snapshot_atomic` بكمية مختلفة في payload لا يغير `inventory_items.qty`، ولا ينشئ/يحذف حركة مخزنية.

* استدعاء `save_tenant_variants_atomic` بمتغير `stock` مختلف لا يغير `product_variants.stock_qty`، ولا ينشئ/يحذف حركة مخزنية.

* تحديث الاسم/SKU/السعر/الخصائص عبر مسار اللقطة لا يغير الرصيد الحالي.

* تحديث الكمية عبر RPC الحركة يغير الرصيد مرة واحدة فقط، ويضيف حركة واحدة بمفتاح idempotency، ويحدّث `stock_revision`/الرصيد المرجعي ذرياً.

* إعادة إرسال payload قديم أو تكرار الطلب أو تشغيل نسختين من الخادم لا يعيد كمية قديمة ولا يصفر رصيداً ولا يضاعف الحركة.

* إثبات reconciliation قبل/بعد لكل الأصناف والمتغيرات، مع تقرير فروقات صفري أو قائمة استثناءات معتمدة صراحة.

**حالة هذا العقد:** `NOT IMPLEMENTED / NOT TESTED`. لا يُسمح بوصفه إصلاحاً منفذاً، ولا يُسمح بتفعيل ACL على بيئة الإنتاج قبل استيفاء شروطه واختباراته.

```
CREATE OR REPLACE FUNCTION public.guard_legacy_same_project_refs()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_TABLE_NAME = 'customers' AND NEW.referred_by IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.id = NEW.referred_by AND c.project_id = NEW.project_id) THEN
      RAISE EXCEPTION 'CROSS_TENANT_REFERRAL_FORBIDDEN';
    END IF;
  ELSIF TG_TABLE_NAME = 'product_variants' THEN
    IF NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = NEW.product_id AND p.project_id = NEW.project_id) THEN
      RAISE EXCEPTION 'CROSS_TENANT_VARIANT_PRODUCT_FORBIDDEN';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_legacy_same_project_refs() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_guard_customer_referred_by_same_project ON public.customers;
CREATE TRIGGER trg_guard_customer_referred_by_same_project BEFORE INSERT OR UPDATE OF referred_by, project_id ON public.customers
  FOR EACH ROW EXECUTE FUNCTION public.guard_legacy_same_project_refs();
DROP TRIGGER IF EXISTS trg_guard_variant_product_same_project ON public.product_variants;
CREATE TRIGGER trg_guard_variant_product_same_project BEFORE INSERT OR UPDATE OF product_id, project_id ON public.product_variants
  FOR EACH ROW EXECUTE FUNCTION public.guard_legacy_same_project_refs();

-- إسقاط جميع السياسات الـ 32 الواسعة القديمة (002:12, 005:5, 011:7, 016:4, 017:2, 018:2)
DROP POLICY IF EXISTS suppliers_tenant_isolation ON public.suppliers;
DROP POLICY IF EXISTS inventory_items_tenant_isolation ON public.inventory_items;
DROP POLICY IF EXISTS products_tenant_isolation ON public.products;
DROP POLICY IF EXISTS product_recipes_tenant_isolation ON public.product_recipes;
DROP POLICY IF EXISTS customers_tenant_isolation ON public.customers;
DROP POLICY IF EXISTS orders_tenant_isolation ON public.orders;
DROP POLICY IF EXISTS order_items_tenant_isolation ON public.order_items;
DROP POLICY IF EXISTS inventory_movements_tenant_isolation ON public.inventory_movements;
DROP POLICY IF EXISTS invoices_tenant_isolation ON public.invoices;
DROP POLICY IF EXISTS payments_tenant_isolation ON public.payments;
DROP POLICY IF EXISTS financial_ledger_tenant_isolation ON public.financial_ledger;
DROP POLICY IF EXISTS marketing_campaigns_tenant_isolation ON public.marketing_campaigns;
DROP POLICY IF EXISTS project_settings_tenant_isolation ON public.project_settings;
DROP POLICY IF EXISTS purchases_tenant_isolation ON public.purchases;
DROP POLICY IF EXISTS expenses_tenant_isolation ON public.expenses;
DROP POLICY IF EXISTS sales_returns_tenant_isolation ON public.sales_returns;
DROP POLICY IF EXISTS balance_items_tenant_isolation ON public.balance_items;
DROP POLICY IF EXISTS logistics_partners_tenant_isolation ON public.logistics_partners;
DROP POLICY IF EXISTS courier_settlements_tenant_isolation ON public.courier_settlements;
DROP POLICY IF EXISTS purchase_invoices_tenant_isolation ON public.purchase_invoices;
DROP POLICY IF EXISTS employees_tenant_isolation ON public.employees;
DROP POLICY IF EXISTS employee_advances_tenant_isolation ON public.employee_advances;
DROP POLICY IF EXISTS salary_payments_tenant_isolation ON public.salary_payments;
DROP POLICY IF EXISTS coupons_tenant_isolation ON public.coupons;
DROP POLICY IF EXISTS product_categories_tenant_policy ON public.product_categories;
DROP POLICY IF EXISTS product_attributes_tenant_policy ON public.product_attributes;
DROP POLICY IF EXISTS product_variants_tenant_policy ON public.product_variants;
DROP POLICY IF EXISTS variant_stock_movements_tenant_policy ON public.variant_stock_movements;
DROP POLICY IF EXISTS appointment_settings_tenant_isolation ON public.appointment_settings;
DROP POLICY IF EXISTS appointments_tenant_isolation ON public.appointments;
DROP POLICY IF EXISTS repair_tickets_tenant_isolation ON public.repair_tickets;
DROP POLICY IF EXISTS repair_ticket_parts_tenant_isolation ON public.repair_ticket_parts;

-- السياسات البديلة الدقيقة للـ 32 جدولاً (RPC-only للـ 9 جداول الحساسة + CRUD مقسم للـ 23 جدولاً)
DO $$
DECLARE rec RECORD;
BEGIN
  FOR rec IN SELECT * FROM (VALUES
    ('financial_ledger','reports.finance'),('inventory_movements','inventory.view'),
    ('variant_stock_movements','inventory.view'),('courier_settlements','logistics.view'),
    ('purchases','procurement.view'),('purchase_invoices','procurement.view'),
    ('sales_returns','orders.view'),('employee_advances','payroll.view'),('salary_payments','payroll.view')
  ) AS t(tbl, sel_p) LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', rec.tbl||'_sel_rbac', rec.tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', rec.tbl||'_ins_deny', rec.tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', rec.tbl||'_upd_deny', rec.tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', rec.tbl||'_del_deny', rec.tbl);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.has_project_permission(project_id, %L));', rec.tbl||'_sel_rbac', rec.tbl, rec.sel_p);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (FALSE);', rec.tbl||'_ins_deny', rec.tbl);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);', rec.tbl||'_upd_deny', rec.tbl);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (FALSE);', rec.tbl||'_del_deny', rec.tbl);
  END LOOP;

  FOR rec IN SELECT * FROM (VALUES
    ('suppliers','procurement.view','procurement.manage_suppliers','procurement.manage_suppliers','DENY'),
    ('inventory_items','inventory.view','inventory.edit_catalog','inventory.edit_catalog','DENY'),
    ('products','catalog.view','catalog.manage','catalog.manage','OWNER'),
    ('product_recipes','catalog.view','catalog.manage','catalog.manage','catalog.manage'),
    ('product_categories','catalog.view','catalog.manage','catalog.manage','OWNER'),
    ('product_attributes','catalog.view','catalog.manage','catalog.manage','OWNER'),
    ('product_variants','catalog.view','catalog.manage','catalog.manage','DENY'),
    ('customers','customers.view','customers.manage','customers.manage','OWNER'),
    ('orders','orders.view','orders.create','orders.manage','DENY'),
    ('order_items','orders.view','orders.create','orders.manage','DENY'),
    ('invoices','orders.view','invoices.create','OWNER','DENY'),
    ('payments','orders.view','payments.collect','DENY','DENY'),
    ('marketing_campaigns','marketing.view','marketing.manage','marketing.manage','OWNER'),
    ('coupons','marketing.view','marketing.manage','marketing.manage','OWNER'),
    ('project_settings','MEMBER','settings.manage','settings.manage','DENY'),
    ('expenses','reports.finance','expenses.create','OWNER','DENY'),
    ('balance_items','reports.finance','journal.post','journal.post','DENY'),
    ('logistics_partners','logistics.view','logistics.manage_partners','logistics.manage_partners','DENY'),
    ('employees','payroll.view','payroll.manage','payroll.manage','DENY'),
    ('appointment_settings','MEMBER','settings.manage','settings.manage','DENY'),
    ('appointments','orders.view','orders.manage','orders.manage','OWNER'),
    ('repair_tickets','orders.view','orders.manage','orders.manage','DENY'),
    ('repair_ticket_parts','orders.view','orders.manage','orders.manage','DENY')
  ) AS t(tbl, sel_p, ins_p, upd_p, del_p) LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', rec.tbl||'_sel_rbac', rec.tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', rec.tbl||'_ins_rbac', rec.tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', rec.tbl||'_upd_rbac', rec.tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', rec.tbl||'_del_rbac', rec.tbl);
    IF rec.sel_p = 'MEMBER' THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.is_project_member(project_id));', rec.tbl||'_sel_rbac', rec.tbl);
    ELSE
      EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.has_project_permission(project_id, %L));', rec.tbl||'_sel_rbac', rec.tbl, rec.sel_p);
    END IF;
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (public.has_project_permission(project_id, %L));', rec.tbl||'_ins_rbac', rec.tbl, rec.ins_p);
    IF rec.upd_p = 'DENY' THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);', rec.tbl||'_upd_rbac', rec.tbl);
    ELSIF rec.upd_p = 'OWNER' THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (public.is_project_owner(project_id)) WITH CHECK (public.is_project_owner(project_id));', rec.tbl||'_upd_rbac', rec.tbl);
    ELSE
      EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (public.has_project_permission(project_id, %L)) WITH CHECK (public.has_project_permission(project_id, %L));', rec.tbl||'_upd_rbac', rec.tbl, rec.upd_p, rec.upd_p);
    END IF;
    IF rec.del_p = 'DENY' THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (FALSE);', rec.tbl||'_del_rbac', rec.tbl);
    ELSIF rec.del_p = 'OWNER' THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (public.is_project_owner(project_id));', rec.tbl||'_del_rbac', rec.tbl);
    ELSE
      EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (public.has_project_permission(project_id, %L));', rec.tbl||'_del_rbac', rec.tbl, rec.del_p);
    END IF;
  END LOOP;
END $$;

COMMIT;


```

### 14.1-A بوابات الإغلاق التنفيذية قبل التنفيذ (مضافة في v2.9.1.1)

هذه البنود لا تلغي اعتماد `v2.9.1.1` كمرجع تصميمي، لكنها تمنع وصف الخطة بأنها جاهزة للتطبيق المباشر:

| \# | الحاجب | النطاق | شرط الإغلاق الإلزامي | الحالة | 
| ----- | ----- | ----- | ----- | ----- | 
| 1 | عدم وجود الجسم الكامل المتوافق لدالتي اللقطة | `Migration 019` / `STEP 78` / `STEP 80A` | استخراج تعريفَي `save_tenant_snapshot_atomic` و`save_tenant_variants_atomic` الفعليين من خط الأساس، ثم إعداد `CREATE OR REPLACE FUNCTION` كاملين مع الحفاظ على التواقيع والسلوك الآمن متعدد المستأجرين والذرية والحذف؛ إزالة أي كتابة إلى `inventory_items.qty` و`product_variants.stock_qty`؛ مراجعة diff للدالتين؛ اختبار `T-LEGACY-QTY-01..06` على PostgreSQL قبل تفعيل ACL | `NOT IMPLEMENTED / NOT TESTED` | 
| 2 | عدم وجود RPCs انتقال جلسة الجرد | `Migration 022` / `STEP 92–96` | يبقى `DEC-05` حاجباً. بعد قرار المالك فقط، تُكتب وتُختبر `start_inventory_audit_counting_atomic` و`submit_inventory_audit_review_atomic`، مع قفل النطاق ومعالجة الحركة المتزامنة والتحقق من هوية الفاعل | `BLOCKED — DEC-05` | 
| 3 | عدم وجود دالة تقييم/ترحيل مالي للجرد | `Migration 022` وما يتصل بـ `STEP 81C/84B` | يبقى إنشاء `post_stock_audit_valuation_atomic` وأي قيد مالي محجوباً حتى اعتماد `DEC-04` و`DEC-09`، ثم تصميم الدالة واختبارها محاسبياً وتقنياً | `BLOCKED — DEC-04 / DEC-09` | 
| 4 | عدم تنفيذ بوابة PostgreSQL/Supabase الحية | `STEP 61` والاختبارات الحية لـ `019–023` | اعتماد ترتيب التنفيذ عبر `DEC-01`، وتشغيل البوابات على قاعدة اختبار معزولة مطابقة للإصدار، مع إرفاق سجلات الأوامر والنتائج؛ لا تُستبدل هذه البوابة بفحص ساكن أو `npm test` | `NOT RUN / BLOCKED — DEC-01` | 

**قاعدة ترتيب حرجة:** لا يبدأ تطبيق Migration 019 على قاعدة مستخدمة قبل استكمال جسمَي RPC اللقطة المتوافقين، وترحيل الخادم إلى payload وصفي لا يحمل الكميات، وإتمام المصالحة، واجتياز `T-LEGACY-QTY-01..06`. كتابة SQL لاحقاً أو نجاح فحص نصي لا يحقق هذا الشرط.

### 14.2 `Migration 020`: `supabase/migrations/020_coa_journal_batches_and_statements.sql` (`STEP 83A`)

```
-- ==============================================================================
-- Migration 020 (v2.7): COA with System Account Mapping + Seed + Validation,
--                       Journal Batches (Header+Line Guard & Concurrency),
--                       Supplier Returns (3-col FK) & Advances
-- Proposed Reference SQL (NOT EXECUTED) — Design-level Idempotent
-- ==============================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS public.chart_of_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  code TEXT NOT NULL CHECK (code ~ '^[0-9]{4,8}$'),
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL DEFAULT '',
  account_type TEXT NOT NULL CHECK (account_type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
  parent_code TEXT,
  system_role TEXT CHECK (system_role IS NULL OR system_role IN (
    'cash_main','bank_main','ar_customers','courier_clearing','inventory_asset',
    'ap_suppliers','sales_revenue','inventory_overage','cogs_expense','inventory_shrinkage'
  )),
  is_posting BOOLEAN NOT NULL DEFAULT TRUE,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_coa_project_code UNIQUE (project_id, code),
  CONSTRAINT chk_coa_not_self_parent CHECK (parent_code IS NULL OR parent_code <> code),
  CONSTRAINT fk_coa_parent_same_project FOREIGN KEY (project_id, parent_code)
    REFERENCES public.chart_of_accounts(project_id, code) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_coa_project_system_role
  ON public.chart_of_accounts (project_id, system_role)
  WHERE system_role IS NOT NULL;

CREATE OR REPLACE FUNCTION public.coa_prevent_cycle_and_corruption()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_curr TEXT; v_depth INTEGER := 0;
BEGIN
  IF NEW.parent_code IS NULL THEN RETURN NEW; END IF;
  v_curr := NEW.parent_code;
  WHILE v_curr IS NOT NULL LOOP
    IF v_curr = NEW.code THEN RAISE EXCEPTION 'COA_CYCLE_DETECTED'; END IF;
    v_depth := v_depth + 1;
    IF v_depth > 32 THEN RAISE EXCEPTION 'COA_MAX_DEPTH_EXCEEDED'; END IF;
    SELECT parent_code INTO v_curr FROM public.chart_of_accounts WHERE project_id = NEW.project_id AND code = v_curr;
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.coa_prevent_cycle_and_corruption() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_coa_prevent_cycle ON public.chart_of_accounts;
CREATE TRIGGER trg_coa_prevent_cycle BEFORE INSERT OR UPDATE OF parent_code, code ON public.chart_of_accounts
  FOR EACH ROW EXECUTE FUNCTION public.coa_prevent_cycle_and_corruption();

-- دالة بذر حسابات النظام القياسية (Fail-Loud: لا تستخدم ON CONFLICT DO NOTHING الصامت؛ تنجح موثقة بـ 10 حسابات أو تفشل بخطأ واضح)
CREATE OR REPLACE FUNCTION public._seed_default_coa_internal(p_project_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_req RECORD;
  v_existing RECORD;
  v_code_holder RECORD;
  v_ready_count INTEGER := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.projects WHERE id = p_project_id) THEN
    RAISE EXCEPTION 'PROJECT_NOT_FOUND: %', p_project_id;
  END IF;

  FOR v_req IN SELECT * FROM (VALUES
    ('1110','الصندوق الرئيسي','Main Cash','asset','cash_main'),
    ('1120','الحساب البنكي','Main Bank','asset','bank_main'),
    ('1130','ذمم العملاء','Accounts Receivable','asset','ar_customers'),
    ('1140','تسوية شركات التوصيل','Courier Clearing','asset','courier_clearing'),
    ('1200','أصل المخزون','Inventory Asset','asset','inventory_asset'),
    ('2110','ذمم الموردين','Accounts Payable','liability','ap_suppliers'),
    ('4100','إيرادات المبيعات','Sales Revenue','revenue','sales_revenue'),
    ('4210','فائض الجرد المخزني','Inventory Overage','revenue','inventory_overage'),
    ('5110','تكلفة البضاعة المباعة','Cost of Goods Sold','expense','cogs_expense'),
    ('5120','عجز وتلف الجرد','Inventory Shrinkage','expense','inventory_shrinkage')
  ) AS s(code, name_ar, name_en, account_type, system_role)
  LOOP
    SELECT code, account_type, is_active, is_posting INTO v_existing
      FROM public.chart_of_accounts
     WHERE project_id = p_project_id AND system_role = v_req.system_role
     LIMIT 1;

    IF FOUND THEN
      IF v_existing.account_type <> v_req.account_type OR v_existing.is_active IS DISTINCT FROM TRUE OR v_existing.is_posting IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION 'COA_SEED_CONFLICT_EXISTING_ROLE: project=% role=% code=% type=% active=% posting=%',
          p_project_id, v_req.system_role, v_existing.code, v_existing.account_type, v_existing.is_active, v_existing.is_posting;
      END IF;
    ELSE
      SELECT id, system_role INTO v_code_holder
        FROM public.chart_of_accounts
       WHERE project_id = p_project_id AND code = v_req.code
       LIMIT 1;
      IF FOUND THEN
        RAISE EXCEPTION 'COA_SEED_CONFLICT_CODE_TAKEN: project=% code=% already exists (system_role=%) and blocks required role=%',
          p_project_id, v_req.code, COALESCE(v_code_holder.system_role, 'NULL'), v_req.system_role;
      END IF;
      INSERT INTO public.chart_of_accounts (project_id, code, name_ar, name_en, account_type, system_role, is_posting, is_system, is_active)
      VALUES (p_project_id, v_req.code, v_req.name_ar, v_req.name_en, v_req.account_type, v_req.system_role, TRUE, TRUE, TRUE);
    END IF;
  END LOOP;

  SELECT COUNT(*) INTO v_ready_count
    FROM public.chart_of_accounts
   WHERE project_id = p_project_id
     AND system_role IN ('cash_main','bank_main','ar_customers','courier_clearing','inventory_asset','ap_suppliers','sales_revenue','inventory_overage','cogs_expense','inventory_shrinkage')
     AND is_active = TRUE AND is_posting = TRUE;

  IF v_ready_count <> 10 THEN
    RAISE EXCEPTION 'COA_SEED_INCOMPLETE: project=% expected=10 got=%', p_project_id, v_ready_count;
  END IF;

  RETURN jsonb_build_object('ok', TRUE, 'project_id', p_project_id, 'verified_system_accounts', v_ready_count);
END;
$$;
REVOKE ALL ON FUNCTION public._seed_default_coa_internal(UUID) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.seed_default_coa_for_project(p_project_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- الوصول محصور بـ GRANT EXECUTE إلى service_role فقط؛ لا توجد دالة assertion خارجية غير معرّفة.
  RETURN public._seed_default_coa_internal(p_project_id);
END;
$$;
REVOKE ALL ON FUNCTION public.seed_default_coa_for_project(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.seed_default_coa_for_project(UUID) TO service_role;

-- بذر المشاريع القائمة بصرامة (أي تعارض في مشروع قائم يُوقف الترحيل فوراً برسالة دقيقة بدلاً من تجاهله)
DO $$
DECLARE v_pid UUID;
BEGIN
  FOR v_pid IN SELECT id FROM public.projects ORDER BY id ASC LOOP
    PERFORM public._seed_default_coa_internal(v_pid);
  END LOOP;
END $$;

-- دالة التحقق وجلب كود الحساب النظامي قبل أي قيد (تمنع القيد الجزئي عند نقص أو تعطيل الحساب)
CREATE OR REPLACE FUNCTION public._resolve_system_coa_account(
  p_project_id UUID,
  p_system_role TEXT,
  p_expected_type TEXT
)
RETURNS TEXT LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_acc RECORD;
BEGIN
  SELECT code, account_type, is_active, is_posting INTO v_acc
    FROM public.chart_of_accounts
   WHERE project_id = p_project_id AND system_role = p_system_role
   LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'COA_SYSTEM_ACCOUNT_MISSING: role=%', p_system_role; END IF;
  IF v_acc.is_active IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'COA_ACCOUNT_INACTIVE: role=% code=%', p_system_role, v_acc.code; END IF;
  IF v_acc.is_posting IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'COA_ACCOUNT_NON_POSTING: role=% code=%', p_system_role, v_acc.code; END IF;
  IF v_acc.account_type <> p_expected_type THEN RAISE EXCEPTION 'COA_ACCOUNT_TYPE_MISMATCH: role=% expected=% got=%', p_system_role, p_expected_type, v_acc.account_type; END IF;
  RETURN v_acc.code;
END;
$$;
REVOKE ALL ON FUNCTION public._resolve_system_coa_account(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._resolve_system_coa_account(UUID, TEXT, TEXT) TO service_role;

CREATE TABLE IF NOT EXISTS public.journal_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  entry_no TEXT NOT NULL DEFAULT '',
  entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
  source_type TEXT NOT NULL,
  source_id UUID,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'void')),
  reversal_of_batch_id UUID,
  reversed_by_batch_id UUID,
  idempotency_key TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  posted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_journal_batches_project_id_id UNIQUE (project_id, id),
  CONSTRAINT chk_jb_no_self_reversal CHECK (reversal_of_batch_id IS NULL OR reversal_of_batch_id <> id),
  CONSTRAINT fk_jb_reversal_parent FOREIGN KEY (project_id, reversal_of_batch_id) REFERENCES public.journal_batches(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_jb_reversed_by FOREIGN KEY (project_id, reversed_by_batch_id) REFERENCES public.journal_batches(project_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_jb_project_idem ON public.journal_batches (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';
CREATE UNIQUE INDEX IF NOT EXISTS uq_jb_single_reversal ON public.journal_batches (project_id, reversal_of_batch_id) WHERE reversal_of_batch_id IS NOT NULL;

-- قفل الصلاحيات الفعلية على journal_batches: لا UPDATE ولا DELETE لـ PUBLIC/anon/authenticated/service_role!
-- وINSERT مسموح لـ service_role فقط على الأعمدة غير الحالتية (دون status/posted_at/reversed_by_batch_id) فتبدأ كل دفعة draft حتماً
REVOKE ALL ON public.journal_batches FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.journal_batches TO authenticated, service_role;
GRANT INSERT (project_id, entry_no, entry_date, source_type, source_id, description, reversal_of_batch_id, idempotency_key, created_by)
  ON public.journal_batches TO service_role;

CREATE OR REPLACE FUNCTION public.guard_journal_batch_header()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.posted_at IS NOT NULL OR NEW.reversed_by_batch_id IS NOT NULL THEN
      RAISE EXCEPTION 'JOURNAL_BATCH_MUST_START_DRAFT';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('posted', 'void') THEN RAISE EXCEPTION 'JOURNAL_BATCH_IMMUTABLE_DELETE'; END IF;
    RETURN OLD;
  END IF;
  IF NEW.project_id IS DISTINCT FROM OLD.project_id THEN RAISE EXCEPTION 'JOURNAL_BATCH_PROJECT_IMMUTABLE'; END IF;
  IF OLD.status = 'void' THEN RAISE EXCEPTION 'JOURNAL_BATCH_VOID_IMMUTABLE'; END IF;
  IF OLD.status = 'draft' AND NEW.status = 'posted' THEN
    -- الانتقال draft -> posted محجوب بـ REVOKE UPDATE عن service_role وauthenticated؛ ولا يمر إلا من RPC مملوكة لمالك الجدول مع posted_at إلزامي
    IF NEW.posted_at IS NULL THEN RAISE EXCEPTION 'JOURNAL_BATCH_POSTED_AT_REQUIRED'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'void' THEN
    RAISE EXCEPTION 'JOURNAL_BATCH_DRAFT_CANNOT_VOID_DIRECTLY';
  END IF;
  IF OLD.status = 'posted' THEN
    IF NEW.status = 'void' AND NEW.reversed_by_batch_id IS NOT NULL AND OLD.reversed_by_batch_id IS NULL
       AND EXISTS (SELECT 1 FROM public.journal_batches r WHERE r.project_id = OLD.project_id AND r.id = NEW.reversed_by_batch_id AND r.reversal_of_batch_id = OLD.id AND r.status = 'posted')
       AND NEW.entry_date = OLD.entry_date AND NEW.source_type = OLD.source_type AND NEW.source_id IS NOT DISTINCT FROM OLD.source_id
    THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'JOURNAL_BATCH_POSTED_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_journal_batch_header() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_guard_journal_batch_header ON public.journal_batches;
CREATE TRIGGER trg_guard_journal_batch_header BEFORE INSERT OR UPDATE OR DELETE ON public.journal_batches
  FOR EACH ROW EXECUTE FUNCTION public.guard_journal_batch_header();

ALTER TABLE public.financial_ledger
  ADD COLUMN IF NOT EXISTS journal_batch_id UUID,
  ADD COLUMN IF NOT EXISTS account_code TEXT,
  ADD COLUMN IF NOT EXISTS debit_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (debit_lyd >= 0),
  ADD COLUMN IF NOT EXISTS credit_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (credit_lyd >= 0);
-- financial_posting_status خاص بجلسة الجرد inventory_audit_sessions وليس بصف دفتر الأستاذ العام.
-- لا تضف عمود حالة عام إلى financial_ledger؛ حالة الترحيل المحاسبي الفعلية هي journal_batches.status.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_ledger_single_side_when_batched') THEN
    ALTER TABLE public.financial_ledger ADD CONSTRAINT chk_ledger_single_side_when_batched CHECK (
      journal_batch_id IS NULL OR (account_code IS NOT NULL AND ((debit_lyd > 0 AND credit_lyd = 0) OR (credit_lyd > 0 AND debit_lyd = 0)))
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_ledger_journal_batch') THEN
    ALTER TABLE public.financial_ledger ADD CONSTRAINT fk_ledger_journal_batch FOREIGN KEY (project_id, journal_batch_id) REFERENCES public.journal_batches(project_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_ledger_coa_account') THEN
    ALTER TABLE public.financial_ledger ADD CONSTRAINT fk_ledger_coa_account FOREIGN KEY (project_id, account_code) REFERENCES public.chart_of_accounts(project_id, code) ON DELETE RESTRICT;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.guard_posted_journal_immutable()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_status TEXT; v_is_posting BOOLEAN; v_is_active BOOLEAN;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.journal_batch_id IS NOT NULL THEN
    SELECT status INTO v_status FROM public.journal_batches WHERE project_id = OLD.project_id AND id = OLD.journal_batch_id FOR KEY SHARE;
    IF v_status IN ('posted', 'void') THEN RAISE EXCEPTION 'JOURNAL_LINE_IMMUTABLE'; END IF;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.journal_batch_id IS NOT NULL THEN
    SELECT status INTO v_status FROM public.journal_batches WHERE project_id = NEW.project_id AND id = NEW.journal_batch_id FOR KEY SHARE;
    IF v_status IN ('posted', 'void') THEN RAISE EXCEPTION 'JOURNAL_LINE_IMMUTABLE'; END IF;
    SELECT is_posting, is_active INTO v_is_posting, v_is_active FROM public.chart_of_accounts WHERE project_id = NEW.project_id AND code = NEW.account_code;
    IF v_is_posting IS DISTINCT FROM TRUE OR v_is_active IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'COA_NON_POSTING_OR_INACTIVE'; END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
REVOKE ALL ON FUNCTION public.guard_posted_journal_immutable() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_guard_posted_journal_immutable ON public.financial_ledger;
CREATE TRIGGER trg_guard_posted_journal_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.financial_ledger
  FOR EACH ROW EXECUTE FUNCTION public.guard_posted_journal_immutable();

CREATE OR REPLACE FUNCTION public.check_single_journal_batch_balanced(p_project_id UUID, p_batch_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_status TEXT; v_dr NUMERIC(14,3); v_cr NUMERIC(14,3); v_cnt INTEGER;
BEGIN
  IF p_batch_id IS NULL THEN RETURN; END IF;
  SELECT status INTO v_status FROM public.journal_batches WHERE project_id = p_project_id AND id = p_batch_id;
  IF v_status IS NULL OR v_status <> 'posted' THEN RETURN; END IF;
  SELECT COALESCE(SUM(debit_lyd),0), COALESCE(SUM(credit_lyd),0), COUNT(*) INTO v_dr, v_cr, v_cnt
    FROM public.financial_ledger WHERE project_id = p_project_id AND journal_batch_id = p_batch_id;
  IF v_cnt < 2 OR v_dr <= 0 OR v_dr <> v_cr THEN RAISE EXCEPTION 'JOURNAL_BATCH_UNBALANCED'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.check_single_journal_batch_balanced(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.assert_journal_batch_balanced()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_TABLE_NAME = 'journal_batches' THEN
    PERFORM public.check_single_journal_batch_balanced(NEW.project_id, NEW.id);
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN PERFORM public.check_single_journal_batch_balanced(OLD.project_id, OLD.journal_batch_id);
  ELSIF TG_OP = 'INSERT' THEN PERFORM public.check_single_journal_batch_balanced(NEW.project_id, NEW.journal_batch_id);
  ELSE
    IF OLD.journal_batch_id IS NOT NULL THEN PERFORM public.check_single_journal_batch_balanced(OLD.project_id, OLD.journal_batch_id); END IF;
    IF NEW.journal_batch_id IS NOT NULL AND (NEW.journal_batch_id IS DISTINCT FROM OLD.journal_batch_id OR NEW.project_id IS DISTINCT FROM OLD.project_id) THEN
      PERFORM public.check_single_journal_batch_balanced(NEW.project_id, NEW.journal_batch_id);
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
REVOKE ALL ON FUNCTION public.assert_journal_batch_balanced() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_assert_jb_balanced_lines ON public.financial_ledger;
CREATE CONSTRAINT TRIGGER trg_assert_jb_balanced_lines AFTER INSERT OR UPDATE OR DELETE ON public.financial_ledger
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.assert_journal_batch_balanced();
DROP TRIGGER IF EXISTS trg_assert_jb_balanced_hdr ON public.journal_batches;
CREATE CONSTRAINT TRIGGER trg_assert_jb_balanced_hdr AFTER INSERT OR UPDATE OF status ON public.journal_batches
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.assert_journal_batch_balanced();

CREATE OR REPLACE FUNCTION public.post_journal_batch_atomic(p_project_id UUID, p_batch_id UUID, p_actor_user_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_batch RECORD;
BEGIN
  -- الوصول محصور بـ GRANT EXECUTE إلى service_role فقط؛ لا توجد دالة assertion خارجية غير معرّفة.
  IF NOT public._has_project_permission_for_user(p_project_id, 'journal.post', p_actor_user_id) THEN
    RAISE EXCEPTION 'FORBIDDEN_JOURNAL_POST';
  END IF;
  SELECT * INTO v_batch FROM public.journal_batches WHERE project_id = p_project_id AND id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'JOURNAL_BATCH_NOT_FOUND'; END IF;
  IF v_batch.status <> 'draft' THEN RAISE EXCEPTION 'JOURNAL_BATCH_NOT_DRAFT'; END IF;
  UPDATE public.journal_batches SET status = 'posted', posted_at = NOW() WHERE project_id = p_project_id AND id = p_batch_id;
  PERFORM public.check_single_journal_batch_balanced(p_project_id, p_batch_id);
  RETURN jsonb_build_object('ok', TRUE, 'batch_id', p_batch_id, 'status', 'posted');
END;
$$;
REVOKE ALL ON FUNCTION public.post_journal_batch_atomic(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.post_journal_batch_atomic(UUID, UUID, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.reverse_journal_batch_atomic(p_project_id UUID, p_batch_id UUID, p_actor_user_id UUID, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_orig RECORD; v_rev_id UUID;
BEGIN
  -- الوصول محصور بـ GRANT EXECUTE إلى service_role فقط؛ لا توجد دالة assertion خارجية غير معرّفة.
  IF NOT public._has_project_permission_for_user(p_project_id, 'journal.reverse', p_actor_user_id) THEN
    RAISE EXCEPTION 'FORBIDDEN_JOURNAL_REVERSE';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN RAISE EXCEPTION 'REVERSAL_REASON_REQUIRED'; END IF;
  SELECT * INTO v_orig FROM public.journal_batches WHERE project_id = p_project_id AND id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'JOURNAL_BATCH_NOT_FOUND'; END IF;
  IF v_orig.status <> 'posted' THEN RAISE EXCEPTION 'JOURNAL_BATCH_NOT_POSTED'; END IF;
  IF v_orig.reversed_by_batch_id IS NOT NULL THEN RAISE EXCEPTION 'JOURNAL_BATCH_ALREADY_REVERSED'; END IF;

  INSERT INTO public.journal_batches (project_id, entry_date, source_type, source_id, description, status, reversal_of_batch_id, idempotency_key, created_by)
  VALUES (p_project_id, CURRENT_DATE, 'journal_reversal', v_orig.id, 'قيد عكسي: '||p_reason, 'draft', v_orig.id, 'rev:'||v_orig.id::text, p_actor_user_id)
  RETURNING id INTO v_rev_id;

  INSERT INTO public.financial_ledger (project_id, entry_type, category, title, amount_lyd, direction, reference_type, reference_id, entry_date, journal_batch_id, account_code, debit_lyd, credit_lyd)
  SELECT project_id, entry_type, category, 'عكس: '||title, amount_lyd, CASE WHEN direction='in' THEN 'out' ELSE 'in' END,
         'journal_reversal', v_orig.id, CURRENT_DATE, v_rev_id, account_code, credit_lyd, debit_lyd
    FROM public.financial_ledger WHERE project_id = p_project_id AND journal_batch_id = v_orig.id;

  UPDATE public.journal_batches SET status = 'posted', posted_at = NOW() WHERE project_id = p_project_id AND id = v_rev_id;
  -- يتحقق guard_journal_batch_header من وجود الدفعة العكسية المرحّلة فعلياً في قاعدة البيانات دون الاعتماد على GUC
  UPDATE public.journal_batches SET status = 'void', reversed_by_batch_id = v_rev_id WHERE project_id = p_project_id AND id = v_orig.id;
  RETURN jsonb_build_object('ok', TRUE, 'original_batch_id', v_orig.id, 'reversal_batch_id', v_rev_id);
END;
$$;
REVOKE ALL ON FUNCTION public.reverse_journal_batch_atomic(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reverse_journal_batch_atomic(UUID, UUID, UUID, TEXT) TO service_role;

CREATE TABLE IF NOT EXISTS public.supplier_returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL,
  purchase_invoice_id UUID,
  total_lyd NUMERIC(14,3) NOT NULL CHECK (total_lyd > 0),
  settlement_method TEXT NOT NULL CHECK (settlement_method IN ('ap_credit','cash_refund','bank_refund')),
  reason TEXT NOT NULL DEFAULT '',
  items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  journal_batch_id UUID,
  idempotency_key TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_sup_ret_supplier FOREIGN KEY (project_id, supplier_id) REFERENCES public.suppliers(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_sup_ret_invoice_same_supplier FOREIGN KEY (project_id, supplier_id, purchase_invoice_id) REFERENCES public.purchase_invoices(project_id, supplier_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_sup_ret_jb FOREIGN KEY (project_id, journal_batch_id) REFERENCES public.journal_batches(project_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sup_ret_proj_idem ON public.supplier_returns (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';

CREATE TABLE IF NOT EXISTS public.supplier_advances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL,
  amount_lyd NUMERIC(14,3) NOT NULL CHECK (amount_lyd > 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash','bank')),
  note TEXT NOT NULL DEFAULT '',
  journal_batch_id UUID,
  idempotency_key TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_sup_adv_supplier FOREIGN KEY (project_id, supplier_id) REFERENCES public.suppliers(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_sup_adv_jb FOREIGN KEY (project_id, journal_batch_id) REFERENCES public.journal_batches(project_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sup_adv_proj_idem ON public.supplier_advances (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';

ALTER TABLE public.chart_of_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_advances ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chart_of_accounts, public.supplier_returns, public.supplier_advances FROM PUBLIC, anon;

DROP POLICY IF EXISTS coa_select ON public.chart_of_accounts;
DROP POLICY IF EXISTS coa_insert ON public.chart_of_accounts;
DROP POLICY IF EXISTS coa_update ON public.chart_of_accounts;
DROP POLICY IF EXISTS coa_delete_deny ON public.chart_of_accounts;
CREATE POLICY coa_select ON public.chart_of_accounts FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'reports.finance'));
CREATE POLICY coa_insert ON public.chart_of_accounts FOR INSERT TO authenticated WITH CHECK (public.has_project_permission(project_id, 'coa.manage'));
CREATE POLICY coa_update ON public.chart_of_accounts FOR UPDATE TO authenticated USING (public.has_project_permission(project_id, 'coa.manage')) WITH CHECK (public.has_project_permission(project_id, 'coa.manage'));
CREATE POLICY coa_delete_deny ON public.chart_of_accounts FOR DELETE TO authenticated USING (FALSE);

DROP POLICY IF EXISTS jb_select ON public.journal_batches;
DROP POLICY IF EXISTS jb_insert_deny ON public.journal_batches;
DROP POLICY IF EXISTS jb_update_deny ON public.journal_batches;
DROP POLICY IF EXISTS jb_delete_deny ON public.journal_batches;
CREATE POLICY jb_select ON public.journal_batches FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'reports.finance'));
CREATE POLICY jb_insert_deny ON public.journal_batches FOR INSERT TO authenticated WITH CHECK (FALSE);
CREATE POLICY jb_update_deny ON public.journal_batches FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);
CREATE POLICY jb_delete_deny ON public.journal_batches FOR DELETE TO authenticated USING (FALSE);

DROP POLICY IF EXISTS sup_ret_select ON public.supplier_returns;
DROP POLICY IF EXISTS sup_ret_insert_deny ON public.supplier_returns;
DROP POLICY IF EXISTS sup_ret_update_deny ON public.supplier_returns;
DROP POLICY IF EXISTS sup_ret_delete_deny ON public.supplier_returns;
CREATE POLICY sup_ret_select ON public.supplier_returns FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'procurement.view'));
CREATE POLICY sup_ret_insert_deny ON public.supplier_returns FOR INSERT TO authenticated WITH CHECK (FALSE);
CREATE POLICY sup_ret_update_deny ON public.supplier_returns FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);
CREATE POLICY sup_ret_delete_deny ON public.supplier_returns FOR DELETE TO authenticated USING (FALSE);

DROP POLICY IF EXISTS sup_adv_select ON public.supplier_advances;
DROP POLICY IF EXISTS sup_adv_insert_deny ON public.supplier_advances;
DROP POLICY IF EXISTS sup_adv_update_deny ON public.supplier_advances;
DROP POLICY IF EXISTS sup_adv_delete_deny ON public.supplier_advances;
CREATE POLICY sup_adv_select ON public.supplier_advances FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'procurement.view'));
CREATE POLICY sup_adv_insert_deny ON public.supplier_advances FOR INSERT TO authenticated WITH CHECK (FALSE);
CREATE POLICY sup_adv_update_deny ON public.supplier_advances FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);
CREATE POLICY sup_adv_delete_deny ON public.supplier_advances FOR DELETE TO authenticated USING (FALSE);

COMMIT;


```

### 14.3 `Migration 021`, `022`, `023` (المصحَّحة بالكامل في `v2.7`)

```
-- ==============================================================================
-- Migration 021 (v2.7): Branches, Warehouses (pg_trigger_depth + REVOKE UPDATE),
--                       Exclusive-Arc Balances, Transfers & Variant Uniqueness
-- Proposed Reference SQL (NOT EXECUTED) — Design-level Idempotent
-- ==============================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS public.branches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_branches_project_id_id UNIQUE (project_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_branches_project_code ON public.branches (project_id, lower(code));
CREATE UNIQUE INDEX IF NOT EXISTS uq_branches_one_default ON public.branches (project_id) WHERE is_default = TRUE;

CREATE TABLE IF NOT EXISTS public.warehouses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  stock_revision BIGINT NOT NULL DEFAULT 0 CHECK (stock_revision >= 0),
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_warehouses_project_id_id UNIQUE (project_id, id),
  CONSTRAINT uq_warehouses_proj_branch_id UNIQUE (project_id, branch_id, id),
  CONSTRAINT fk_warehouses_branch FOREIGN KEY (project_id, branch_id) REFERENCES public.branches(project_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_warehouses_project_code ON public.warehouses (project_id, lower(code));
CREATE UNIQUE INDEX IF NOT EXISTS uq_warehouses_one_default ON public.warehouses (project_id) WHERE is_default = TRUE;

-- قفل الصلاحيات الفعلية على warehouses: سحب UPDATE الجدولي أولاً ثم منح UPDATE العمودي على الأعمدة الآمنة فقط (دون stock_revision)
REVOKE ALL ON public.warehouses FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.warehouses TO authenticated, service_role;
GRANT INSERT (project_id, branch_id, code, name, is_default, is_active) ON public.warehouses TO authenticated, service_role;
GRANT UPDATE (branch_id, code, name, is_default, is_active) ON public.warehouses TO authenticated, service_role;

-- حارس يعتمد على نواة PostgreSQL pg_trigger_depth() (>= 2 فقط من داخل مشغّل الأرصدة)
CREATE OR REPLACE FUNCTION public.guard_warehouse_stock_revision()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.project_id IS DISTINCT FROM OLD.project_id THEN RAISE EXCEPTION 'WAREHOUSE_PROJECT_IMMUTABLE'; END IF;
  IF NEW.stock_revision IS DISTINCT FROM OLD.stock_revision THEN
    IF pg_trigger_depth() < 2 THEN
      RAISE EXCEPTION 'STOCK_REVISION_DIRECT_UPDATE_FORBIDDEN: direct UPDATE on stock_revision is blocked';
    END IF;
    IF NEW.stock_revision <> OLD.stock_revision + 1 THEN
      RAISE EXCEPTION 'STOCK_REVISION_NON_MONOTONIC: expected % got %', OLD.stock_revision + 1, NEW.stock_revision;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_warehouse_stock_revision() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_guard_warehouse_stock_revision ON public.warehouses;
CREATE TRIGGER trg_guard_warehouse_stock_revision BEFORE UPDATE ON public.warehouses
  FOR EACH ROW EXECUTE FUNCTION public.guard_warehouse_stock_revision();

CREATE TABLE IF NOT EXISTS public.warehouse_stock_balances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  warehouse_id UUID NOT NULL,
  inventory_item_id UUID,
  variant_id UUID,
  qty_on_hand NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (qty_on_hand >= 0),
  qty_reserved NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (qty_reserved >= 0),
  avg_unit_cost_lyd NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (avg_unit_cost_lyd >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_wsb_exclusive_arc CHECK ((inventory_item_id IS NOT NULL AND variant_id IS NULL) OR (inventory_item_id IS NULL AND variant_id IS NOT NULL)),
  CONSTRAINT chk_wsb_reserved_le_on_hand CHECK (qty_reserved <= qty_on_hand),
  CONSTRAINT fk_wsb_warehouse FOREIGN KEY (project_id, warehouse_id) REFERENCES public.warehouses(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_wsb_inventory_item FOREIGN KEY (project_id, inventory_item_id) REFERENCES public.inventory_items(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_wsb_variant FOREIGN KEY (project_id, variant_id) REFERENCES public.product_variants(project_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_wsb_wh_inv ON public.warehouse_stock_balances (project_id, warehouse_id, inventory_item_id) WHERE inventory_item_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_wsb_wh_var ON public.warehouse_stock_balances (project_id, warehouse_id, variant_id) WHERE variant_id IS NOT NULL;

-- فهارس تفرد SKU وBarcode وتوليفة خصائص المتغيرات للملابس والأحذية والحقائب (القسم 13)
CREATE UNIQUE INDEX IF NOT EXISTS uq_variants_proj_sku ON public.product_variants (project_id, lower(sku)) WHERE sku <> '';
CREATE UNIQUE INDEX IF NOT EXISTS uq_variants_proj_barcode ON public.product_variants (project_id, barcode) WHERE barcode <> '';
CREATE UNIQUE INDEX IF NOT EXISTS uq_variants_proj_prod_attrs ON public.product_variants (project_id, product_id, attributes_json) WHERE is_active = TRUE;

-- مفتاح صف الرصيد ثابت؛ مشغّل UPDATE يطابق OLD/NEW عبر id، لذا تغيير id ممنوع صراحةً.
CREATE OR REPLACE FUNCTION public.guard_wsb_id_immutable()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'WSB_ID_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_wsb_id_immutable() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS trg_guard_wsb_id_immutable ON public.warehouse_stock_balances;
CREATE TRIGGER trg_guard_wsb_id_immutable BEFORE UPDATE OF id ON public.warehouse_stock_balances
  FOR EACH ROW EXECUTE FUNCTION public.guard_wsb_id_immutable();

-- 3 مشغلات FOR EACH STATEMENT بـ Transition Tables: ترفع stock_revision حتمياً بدون أي current_setting أو set_config قابل للتزوير
CREATE OR REPLACE FUNCTION public.bump_wh_rev_on_ins()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_rec RECORD;
BEGIN
  FOR v_rec IN SELECT DISTINCT project_id, warehouse_id FROM new_rows ORDER BY project_id ASC, warehouse_id ASC LOOP
    UPDATE public.warehouses SET stock_revision = stock_revision + 1
     WHERE project_id = v_rec.project_id AND id = v_rec.warehouse_id;
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.bump_wh_rev_on_ins() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.bump_wh_rev_on_del()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_rec RECORD;
BEGIN
  FOR v_rec IN SELECT DISTINCT project_id, warehouse_id FROM old_rows ORDER BY project_id ASC, warehouse_id ASC LOOP
    UPDATE public.warehouses SET stock_revision = stock_revision + 1
     WHERE project_id = v_rec.project_id AND id = v_rec.warehouse_id;
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.bump_wh_rev_on_del() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.bump_wh_rev_on_upd()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_rec RECORD;
BEGIN
  -- يشمل المخزن القديم والجديد عند تغير warehouse_id أو project_id أو هوية الصنف/المتغير أو الكميات/التكلفة، بترتيب `(project_id, warehouse_id)` تصاعدي لمنع Deadlock
  FOR v_rec IN
    SELECT DISTINCT proj_id, wh_id FROM (
      SELECT o.project_id AS proj_id, o.warehouse_id AS wh_id
        FROM old_rows o JOIN new_rows n ON n.id = o.id
       WHERE o.project_id IS DISTINCT FROM n.project_id OR o.warehouse_id IS DISTINCT FROM n.warehouse_id
      UNION
      SELECT n.project_id AS proj_id, n.warehouse_id AS wh_id
        FROM old_rows o JOIN new_rows n ON n.id = o.id
       WHERE o.project_id IS DISTINCT FROM n.project_id OR o.warehouse_id IS DISTINCT FROM n.warehouse_id
          OR o.inventory_item_id IS DISTINCT FROM n.inventory_item_id OR o.variant_id IS DISTINCT FROM n.variant_id
          OR o.qty_on_hand IS DISTINCT FROM n.qty_on_hand OR o.qty_reserved IS DISTINCT FROM n.qty_reserved
          OR o.avg_unit_cost_lyd IS DISTINCT FROM n.avg_unit_cost_lyd
    ) affected
    ORDER BY proj_id ASC, wh_id ASC
  LOOP
    UPDATE public.warehouses SET stock_revision = stock_revision + 1
     WHERE project_id = v_rec.proj_id AND id = v_rec.wh_id;
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.bump_wh_rev_on_upd() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_bump_warehouse_stock_revision ON public.warehouse_stock_balances;
DROP TRIGGER IF EXISTS trg_bump_wh_rev_ins ON public.warehouse_stock_balances;
DROP TRIGGER IF EXISTS trg_bump_wh_rev_del ON public.warehouse_stock_balances;
DROP TRIGGER IF EXISTS trg_bump_wh_rev_upd ON public.warehouse_stock_balances;

CREATE TRIGGER trg_bump_wh_rev_ins AFTER INSERT ON public.warehouse_stock_balances
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.bump_wh_rev_on_ins();
CREATE TRIGGER trg_bump_wh_rev_del AFTER DELETE ON public.warehouse_stock_balances
  REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.bump_wh_rev_on_del();
CREATE TRIGGER trg_bump_wh_rev_upd AFTER UPDATE ON public.warehouse_stock_balances
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.bump_wh_rev_on_upd();

CREATE TABLE IF NOT EXISTS public.stock_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  from_warehouse_id UUID NOT NULL,
  to_warehouse_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','in_transit','completed','cancelled')),
  note TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_by UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_transfers_project_id_id UNIQUE (project_id, id),
  CONSTRAINT chk_transfer_diff_wh CHECK (from_warehouse_id <> to_warehouse_id),
  CONSTRAINT fk_tr_from_wh FOREIGN KEY (project_id, from_warehouse_id) REFERENCES public.warehouses(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_tr_to_wh FOREIGN KEY (project_id, to_warehouse_id) REFERENCES public.warehouses(project_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_transfers_proj_idem ON public.stock_transfers (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';

CREATE TABLE IF NOT EXISTS public.stock_transfer_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  transfer_id UUID NOT NULL,
  inventory_item_id UUID,
  variant_id UUID,
  qty NUMERIC(14,3) NOT NULL CHECK (qty > 0),
  unit_cost_snapshot NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (unit_cost_snapshot >= 0),
  CONSTRAINT chk_tri_exclusive_arc CHECK ((inventory_item_id IS NOT NULL AND variant_id IS NULL) OR (inventory_item_id IS NULL AND variant_id IS NOT NULL)),
  CONSTRAINT fk_tri_transfer FOREIGN KEY (project_id, transfer_id) REFERENCES public.stock_transfers(project_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_tri_inv FOREIGN KEY (project_id, inventory_item_id) REFERENCES public.inventory_items(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_tri_var FOREIGN KEY (project_id, variant_id) REFERENCES public.product_variants(project_id, id) ON DELETE RESTRICT
);

CREATE OR REPLACE FUNCTION public.guard_transfer_items_draft_only()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_status TEXT; v_tr_id UUID; v_proj UUID;
BEGIN
  v_tr_id := COALESCE(NEW.transfer_id, OLD.transfer_id);
  v_proj := COALESCE(NEW.project_id, OLD.project_id);
  SELECT status INTO v_status FROM public.stock_transfers WHERE project_id = v_proj AND id = v_tr_id FOR KEY SHARE;
  IF v_status IS DISTINCT FROM 'draft' THEN RAISE EXCEPTION 'TRANSFER_ITEMS_IMMUTABLE_NON_DRAFT'; END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
REVOKE ALL ON FUNCTION public.guard_transfer_items_draft_only() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_guard_transfer_items_draft_only ON public.stock_transfer_items;
CREATE TRIGGER trg_guard_transfer_items_draft_only BEFORE INSERT OR UPDATE OR DELETE ON public.stock_transfer_items
  FOR EACH ROW EXECUTE FUNCTION public.guard_transfer_items_draft_only();

INSERT INTO public.branches (project_id, code, name, is_default)
SELECT p.id, 'MAIN', 'الفرع الرئيسي', TRUE FROM public.projects p
 WHERE NOT EXISTS (SELECT 1 FROM public.branches b WHERE b.project_id = p.id AND b.is_default = TRUE)
ON CONFLICT DO NOTHING;

INSERT INTO public.warehouses (project_id, branch_id, code, name, is_default)
SELECT b.project_id, b.id, 'WH-MAIN', 'المخزن الرئيسي', TRUE FROM public.branches b
 WHERE b.is_default = TRUE AND NOT EXISTS (SELECT 1 FROM public.warehouses w WHERE w.project_id = b.project_id AND w.is_default = TRUE)
ON CONFLICT DO NOTHING;

ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.warehouses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.warehouse_stock_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_transfer_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.branches, public.warehouse_stock_balances, public.stock_transfers, public.stock_transfer_items FROM PUBLIC, anon;

DROP POLICY IF EXISTS br_select ON public.branches; DROP POLICY IF EXISTS br_insert ON public.branches; DROP POLICY IF EXISTS br_update ON public.branches; DROP POLICY IF EXISTS br_delete_deny ON public.branches;
CREATE POLICY br_select ON public.branches FOR SELECT TO authenticated USING (public.is_project_member(project_id));
CREATE POLICY br_insert ON public.branches FOR INSERT TO authenticated WITH CHECK (public.has_project_permission(project_id, 'branches.manage'));
CREATE POLICY br_update ON public.branches FOR UPDATE TO authenticated USING (public.has_project_permission(project_id, 'branches.manage')) WITH CHECK (public.has_project_permission(project_id, 'branches.manage'));
CREATE POLICY br_delete_deny ON public.branches FOR DELETE TO authenticated USING (FALSE);

DROP POLICY IF EXISTS wh_select ON public.warehouses; DROP POLICY IF EXISTS wh_insert ON public.warehouses; DROP POLICY IF EXISTS wh_update ON public.warehouses; DROP POLICY IF EXISTS wh_delete_deny ON public.warehouses;
CREATE POLICY wh_select ON public.warehouses FOR SELECT TO authenticated USING (public.is_project_member(project_id));
CREATE POLICY wh_insert ON public.warehouses FOR INSERT TO authenticated WITH CHECK (public.has_project_permission(project_id, 'branches.manage'));
CREATE POLICY wh_update ON public.warehouses FOR UPDATE TO authenticated USING (public.has_project_permission(project_id, 'branches.manage')) WITH CHECK (public.has_project_permission(project_id, 'branches.manage'));
CREATE POLICY wh_delete_deny ON public.warehouses FOR DELETE TO authenticated USING (FALSE);

DROP POLICY IF EXISTS wsb_select ON public.warehouse_stock_balances; DROP POLICY IF EXISTS wsb_insert_deny ON public.warehouse_stock_balances; DROP POLICY IF EXISTS wsb_update_deny ON public.warehouse_stock_balances; DROP POLICY IF EXISTS wsb_delete_deny ON public.warehouse_stock_balances;
CREATE POLICY wsb_select ON public.warehouse_stock_balances FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'inventory.view'));
CREATE POLICY wsb_insert_deny ON public.warehouse_stock_balances FOR INSERT TO authenticated WITH CHECK (FALSE);
CREATE POLICY wsb_update_deny ON public.warehouse_stock_balances FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);
CREATE POLICY wsb_delete_deny ON public.warehouse_stock_balances FOR DELETE TO authenticated USING (FALSE);

DROP POLICY IF EXISTS tr_select ON public.stock_transfers; DROP POLICY IF EXISTS tr_insert ON public.stock_transfers; DROP POLICY IF EXISTS tr_update_deny ON public.stock_transfers; DROP POLICY IF EXISTS tr_delete_deny ON public.stock_transfers;
CREATE POLICY tr_select ON public.stock_transfers FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'inventory.view'));
CREATE POLICY tr_insert ON public.stock_transfers FOR INSERT TO authenticated WITH CHECK (public.has_project_permission(project_id, 'transfers.create') AND status = 'draft');
CREATE POLICY tr_update_deny ON public.stock_transfers FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);
CREATE POLICY tr_delete_deny ON public.stock_transfers FOR DELETE TO authenticated USING (FALSE);

DROP POLICY IF EXISTS tri_select ON public.stock_transfer_items; DROP POLICY IF EXISTS tri_insert ON public.stock_transfer_items; DROP POLICY IF EXISTS tri_update_deny ON public.stock_transfer_items; DROP POLICY IF EXISTS tri_delete_deny ON public.stock_transfer_items;
CREATE POLICY tri_select ON public.stock_transfer_items FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'inventory.view'));
CREATE POLICY tri_insert ON public.stock_transfer_items FOR INSERT TO authenticated WITH CHECK (
  public.has_project_permission(project_id, 'transfers.create')
  AND EXISTS (SELECT 1 FROM public.stock_transfers t WHERE t.project_id = stock_transfer_items.project_id AND t.id = stock_transfer_items.transfer_id AND t.status = 'draft')
);
CREATE POLICY tri_update_deny ON public.stock_transfer_items FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);
CREATE POLICY tri_delete_deny ON public.stock_transfer_items FOR DELETE TO authenticated USING (FALSE);

COMMIT;


```

```
-- ==============================================================================
-- Migration 022 (v2.9): Stock Audit Sessions + Quantity-Only Atomic Approval with
--                       Pre-Mutation COA Validation & Unified Lock Order (L1->L6)
-- Proposed Reference SQL (NOT EXECUTED) — Design-level Idempotent
-- ==============================================================================
BEGIN;

ALTER TABLE public.inventory_movements ADD COLUMN IF NOT EXISTS stock_revision_at_mov BIGINT;
ALTER TABLE public.variant_stock_movements ADD COLUMN IF NOT EXISTS stock_revision_at_mov BIGINT;

CREATE TABLE IF NOT EXISTS public.inventory_audit_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  warehouse_id UUID NOT NULL,
  title TEXT NOT NULL DEFAULT 'جلسة جرد',
  scope_type TEXT NOT NULL DEFAULT 'warehouse' CHECK (scope_type IN ('warehouse','category','partial')),
  scope_filter_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  movement_policy TEXT CHECK (movement_policy IN ('allow_with_delta','freeze_scope')), -- NULL حتى اعتماد DEC-05؛ لا قيمة افتراضية
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','counting','review','approved','cancelled')),
  review_version INTEGER NOT NULL DEFAULT 1 CHECK (review_version >= 1),
  snapshot_stock_revision BIGINT NOT NULL DEFAULT 0,
  review_stock_revision BIGINT NOT NULL DEFAULT 0,
  journal_batch_id UUID,
  financial_posting_status TEXT NOT NULL DEFAULT 'not_applicable' CHECK (financial_posting_status IN ('not_applicable','pending_valuation_decision','posted')),
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  approved_by UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_audit_sessions_project_id_id UNIQUE (project_id, id),
  CONSTRAINT chk_audit_financial_state CHECK ((financial_posting_status IN ('not_applicable','pending_valuation_decision') AND journal_batch_id IS NULL) OR (financial_posting_status = 'posted' AND journal_batch_id IS NOT NULL)),
  CONSTRAINT fk_audit_sessions_wh FOREIGN KEY (project_id, warehouse_id) REFERENCES public.warehouses(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_audit_sessions_jb FOREIGN KEY (project_id, journal_batch_id) REFERENCES public.journal_batches(project_id, id) ON DELETE RESTRICT
);
ALTER TABLE public.inventory_audit_sessions
  ADD COLUMN IF NOT EXISTS financial_posting_status TEXT NOT NULL DEFAULT 'not_applicable'
  CHECK (financial_posting_status IN ('not_applicable','pending_valuation_decision','posted'));
-- إزالة أي default/NOT NULL قديم يفرض DEC-05 دون موافقة المالك.
ALTER TABLE public.inventory_audit_sessions
  ALTER COLUMN movement_policy DROP NOT NULL,
  ALTER COLUMN movement_policy DROP DEFAULT;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_audit_financial_state' AND conrelid = 'public.inventory_audit_sessions'::regclass) THEN
    ALTER TABLE public.inventory_audit_sessions ADD CONSTRAINT chk_audit_financial_state
      CHECK ((financial_posting_status IN ('not_applicable','pending_valuation_decision') AND journal_batch_id IS NULL) OR (financial_posting_status = 'posted' AND journal_batch_id IS NOT NULL));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.inventory_audit_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  session_id UUID NOT NULL,
  inventory_item_id UUID,
  variant_id UUID,
  system_qty_snapshot NUMERIC(14,3) NOT NULL,
  delta_since_snapshot NUMERIC(14,3) NOT NULL DEFAULT 0,
  effective_expected_qty NUMERIC(14,3) GENERATED ALWAYS AS (system_qty_snapshot + delta_since_snapshot) STORED,
  counted_qty NUMERIC(14,3) CHECK (counted_qty IS NULL OR counted_qty >= 0),
  variance_qty NUMERIC(14,3) GENERATED ALWAYS AS (CASE WHEN counted_qty IS NULL THEN NULL ELSE counted_qty - (system_qty_snapshot + delta_since_snapshot) END) STORED,
  unit_cost_snapshot NUMERIC(14,4) NOT NULL DEFAULT 0 CHECK (unit_cost_snapshot >= 0),
  recount_requested BOOLEAN NOT NULL DEFAULT FALSE,
  note TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  counted_by UUID REFERENCES auth.users(id) ON DELETE RESTRICT,
  counted_at TIMESTAMPTZ,
  CONSTRAINT chk_audit_line_exclusive_arc CHECK ((inventory_item_id IS NOT NULL AND variant_id IS NULL) OR (inventory_item_id IS NULL AND variant_id IS NOT NULL)),
  CONSTRAINT fk_audit_lines_session FOREIGN KEY (project_id, session_id) REFERENCES public.inventory_audit_sessions(project_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_audit_lines_inv FOREIGN KEY (project_id, inventory_item_id) REFERENCES public.inventory_items(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_audit_lines_var FOREIGN KEY (project_id, variant_id) REFERENCES public.product_variants(project_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_line_inv ON public.inventory_audit_lines (session_id, inventory_item_id) WHERE inventory_item_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_line_var ON public.inventory_audit_lines (session_id, variant_id) WHERE variant_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_lines_proj_idem ON public.inventory_audit_lines (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';

CREATE OR REPLACE FUNCTION public.guard_audit_session_immutable_keys()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.project_id IS DISTINCT FROM OLD.project_id
     OR NEW.warehouse_id IS DISTINCT FROM OLD.warehouse_id OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'AUDIT_SESSION_KEYS_IMMUTABLE';
  END IF;
  IF OLD.status IN ('approved', 'cancelled') THEN RAISE EXCEPTION 'AUDIT_SESSION_FINALIZED'; END IF;
  IF NEW.status IN ('counting','review') AND NEW.movement_policy IS NULL THEN
    RAISE EXCEPTION 'AUDIT_MOVEMENT_POLICY_NOT_APPROVED';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_audit_session_immutable_keys() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_guard_audit_session_immutable_keys ON public.inventory_audit_sessions;
CREATE TRIGGER trg_guard_audit_session_immutable_keys BEFORE UPDATE ON public.inventory_audit_sessions
  FOR EACH ROW EXECUTE FUNCTION public.guard_audit_session_immutable_keys();

-- ACL جلسات الجرد: الأعمدة الحساسة (status/approved_by/approved_at/journal_batch_id/
-- financial_posting_status/movement_policy) ليست قابلة للتعديل المباشر من authenticated أو service_role.
-- انتقال الحالة واعتمادها يتمان من SECURITY DEFINER RPCs المملوكة لمالك قاعدة البيانات فقط.
REVOKE ALL ON public.inventory_audit_sessions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.inventory_audit_sessions TO authenticated, service_role;
GRANT INSERT (project_id, warehouse_id, title, scope_type, scope_filter_json, created_by)
  ON public.inventory_audit_sessions TO authenticated, service_role;
GRANT UPDATE (title, scope_type, scope_filter_json)
  ON public.inventory_audit_sessions TO authenticated, service_role;
REVOKE ALL ON public.inventory_audit_lines FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.inventory_audit_lines TO authenticated, service_role;
GRANT INSERT (project_id, session_id, inventory_item_id, variant_id, system_qty_snapshot, unit_cost_snapshot, note, idempotency_key, counted_by, counted_at)
  ON public.inventory_audit_lines TO service_role;
GRANT UPDATE (counted_qty, recount_requested, note, counted_by, counted_at)
  ON public.inventory_audit_lines TO authenticated, service_role;


-- ملاحظة تنفيذية حاكمة: لا تُنشأ دوال انتقال الجلسة draft->counting->review ولا تُمنح صلاحية تعديل status مباشرة في v2.9.
-- يجب أن يسبق تطبيق Migration 022 اعتماد DEC-05 وإصدار عقد RPC ذري لحالات الجلسة:
-- start_inventory_audit_counting_atomic(...) و submit_inventory_audit_review_atomic(...).
-- يجب أن يطبقا سياسة الحركة المختارة فعلياً (allow_with_delta مع تحديث delta_since_snapshot ذرياً، أو freeze_scope مع منع الحركات ضمن النطاق).
-- إلى حين ذلك: Migration 022 وSTEP 92-96 BLOCKED؛ لا يسمح ببدء جلسة counting ولا يدّعي هذا SQL اكتمال دورة الجرد.

-- المرحلة 1 (الكميات فقط): approve_stock_audit_quantities_atomic
-- تطبق الفروقات الكمية وتسجل حركات adjustment بترتيب الأقفال L1->L5 فقط؛
-- ولا تحسب أي قيمة مالية ولا تعدّل avg_unit_cost_lyd ولا تنشئ أو ترحّل أي قيد محاسبي (التقييم والترحيل المالي محجوبان على DEC-04 وDEC-09)
CREATE OR REPLACE FUNCTION public.approve_stock_audit_quantities_atomic(
  p_project_id UUID, p_session_id UUID, p_expected_review_version INTEGER, p_approver_user_id UUID
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_sess RECORD; v_line RECORD; v_curr_rev BIGINT; v_new_qty NUMERIC(14,3);
  v_uncounted_cnt INTEGER; v_recount_cnt INTEGER; v_adjusted_cnt INTEGER := 0;
  v_fin_status TEXT;
BEGIN
  -- الوصول محصور بـ GRANT EXECUTE إلى service_role فقط؛ لا توجد دالة assertion خارجية غير معرّفة.
  IF p_approver_user_id IS NULL THEN RAISE EXCEPTION 'APPROVER_USER_REQUIRED'; END IF;
  IF NOT public._has_project_permission_for_user(p_project_id, 'audit.approve', p_approver_user_id) THEN
    RAISE EXCEPTION 'FORBIDDEN_AUDIT_APPROVE';
  END IF;

  -- L1: قفل جلسة الجرد أولاً
  SELECT * INTO v_sess FROM public.inventory_audit_sessions WHERE project_id = p_project_id AND id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'AUDIT_SESSION_NOT_FOUND'; END IF;
  IF v_sess.status <> 'review' THEN RAISE EXCEPTION 'AUDIT_NOT_IN_REVIEW'; END IF;
  IF v_sess.movement_policy IS NULL THEN RAISE EXCEPTION 'AUDIT_MOVEMENT_POLICY_NOT_APPROVED'; END IF;
  IF v_sess.created_by = p_approver_user_id OR EXISTS (
    SELECT 1 FROM public.inventory_audit_lines l WHERE l.project_id = p_project_id AND l.session_id = p_session_id AND l.counted_by = p_approver_user_id
  ) THEN RAISE EXCEPTION 'MAKER_CHECKER_VIOLATION'; END IF;

  SELECT COUNT(*) FILTER (WHERE counted_qty IS NULL), COUNT(*) FILTER (WHERE recount_requested = TRUE)
    INTO v_uncounted_cnt, v_recount_cnt
    FROM public.inventory_audit_lines WHERE project_id = p_project_id AND session_id = p_session_id;
  IF v_uncounted_cnt > 0 THEN RAISE EXCEPTION 'AUDIT_INCOMPLETE_UNCOUNTED_LINES'; END IF;
  IF v_recount_cnt > 0 THEN RAISE EXCEPTION 'AUDIT_PENDING_RECOUNT'; END IF;

  -- L2: قفل المخزن دائماً قبل أي رصيد (Unified Lock Ordering)
  SELECT stock_revision INTO v_curr_rev FROM public.warehouses WHERE project_id = p_project_id AND id = v_sess.warehouse_id FOR UPDATE;
  IF v_sess.review_version <> p_expected_review_version OR v_curr_rev <> v_sess.review_stock_revision THEN
    RAISE EXCEPTION 'STALE_AUDIT_SNAPSHOT';
  END IF;

  -- L3 + L4 + L5: تطبيق فروقات الكميات فقط وتسجيل حركات adjustment (unit_cost_lyd = 0 مؤقتاً؛ التقييم المالي معلّق على DEC-04)
  FOR v_line IN
    SELECT * FROM public.inventory_audit_lines
     WHERE project_id = p_project_id AND session_id = p_session_id AND variance_qty IS NOT NULL AND variance_qty <> 0
     ORDER BY COALESCE(inventory_item_id, variant_id) ASC, id ASC
  LOOP
    v_adjusted_cnt := v_adjusted_cnt + 1;
    IF v_line.inventory_item_id IS NOT NULL THEN
      UPDATE public.warehouse_stock_balances SET qty_on_hand = qty_on_hand + v_line.variance_qty, updated_at = NOW()
       WHERE project_id = p_project_id AND warehouse_id = v_sess.warehouse_id AND inventory_item_id = v_line.inventory_item_id
      RETURNING qty_on_hand INTO v_new_qty;
      IF NOT FOUND THEN
        IF v_line.variance_qty < 0 THEN RAISE EXCEPTION 'NEGATIVE_STOCK_ON_AUDIT'; END IF;
        INSERT INTO public.warehouse_stock_balances (project_id, warehouse_id, inventory_item_id, qty_on_hand, avg_unit_cost_lyd)
        VALUES (p_project_id, v_sess.warehouse_id, v_line.inventory_item_id, v_line.variance_qty, 0);
      ELSIF v_new_qty < 0 THEN RAISE EXCEPTION 'NEGATIVE_STOCK_ON_AUDIT'; END IF;

      -- Transition-table trigger زاد العداد بعد statement؛ سجّل القيمة الفعلية لا v_curr_rev + 1 التخمينية.
      SELECT stock_revision INTO v_curr_rev FROM public.warehouses WHERE project_id = p_project_id AND id = v_sess.warehouse_id;
      UPDATE public.inventory_items SET qty = COALESCE((SELECT SUM(qty_on_hand) FROM public.warehouse_stock_balances WHERE project_id = p_project_id AND inventory_item_id = v_line.inventory_item_id), 0)
       WHERE project_id = p_project_id AND id = v_line.inventory_item_id;

      INSERT INTO public.inventory_movements (project_id, inventory_item_id, movement_type, qty_delta, unit_cost_lyd, reference_type, reference_id, idempotency_key, note, stock_revision_at_mov)
      VALUES (p_project_id, v_line.inventory_item_id, 'adjustment', v_line.variance_qty, 0, 'stock_audit', p_session_id, 'audit:'||p_session_id::text||':'||v_line.id::text, '[PENDING_DEC_04_VALUATION] '||COALESCE(v_line.note,''), v_curr_rev);
    ELSE
      UPDATE public.warehouse_stock_balances SET qty_on_hand = qty_on_hand + v_line.variance_qty, updated_at = NOW()
       WHERE project_id = p_project_id AND warehouse_id = v_sess.warehouse_id AND variant_id = v_line.variant_id
      RETURNING qty_on_hand INTO v_new_qty;
      IF NOT FOUND THEN
        IF v_line.variance_qty < 0 THEN RAISE EXCEPTION 'NEGATIVE_STOCK_ON_AUDIT'; END IF;
        INSERT INTO public.warehouse_stock_balances (project_id, warehouse_id, variant_id, qty_on_hand, avg_unit_cost_lyd)
        VALUES (p_project_id, v_sess.warehouse_id, v_line.variant_id, v_line.variance_qty, 0);
      ELSIF v_new_qty < 0 THEN RAISE EXCEPTION 'NEGATIVE_STOCK_ON_AUDIT'; END IF;

      -- Transition-table trigger زاد العداد بعد statement؛ سجّل القيمة الفعلية لا v_curr_rev + 1 التخمينية.
      SELECT stock_revision INTO v_curr_rev FROM public.warehouses WHERE project_id = p_project_id AND id = v_sess.warehouse_id;
      UPDATE public.product_variants SET stock_qty = COALESCE((SELECT SUM(qty_on_hand) FROM public.warehouse_stock_balances WHERE project_id = p_project_id AND variant_id = v_line.variant_id), 0)
       WHERE project_id = p_project_id AND id = v_line.variant_id;

      INSERT INTO public.variant_stock_movements (project_id, variant_id, movement_type, qty_delta, unit_cost_lyd, reference_type, reference_id, idempotency_key, note, stock_revision_at_mov)
      VALUES (p_project_id, v_line.variant_id, 'adjustment', v_line.variance_qty, 0, 'stock_audit', p_session_id, 'audit:'||p_session_id::text||':'||v_line.id::text, '[PENDING_DEC_04_VALUATION] '||COALESCE(v_line.note,''), v_curr_rev);
    END IF;
  END LOOP;

  v_fin_status := CASE WHEN v_adjusted_cnt = 0 THEN 'not_applicable' ELSE 'pending_valuation_decision' END;
  UPDATE public.inventory_audit_sessions
     SET status = 'approved',
         approved_by = p_approver_user_id,
         approved_at = NOW(),
         journal_batch_id = NULL,
         financial_posting_status = v_fin_status
   WHERE project_id = p_project_id AND id = p_session_id;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'session_id', p_session_id,
    'adjusted_lines', v_adjusted_cnt,
    'journal_batch_id', NULL,
    'financial_posting_status', v_fin_status
  );
END;
$$;
REVOKE ALL ON FUNCTION public.approve_stock_audit_quantities_atomic(UUID, UUID, INTEGER, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_stock_audit_quantities_atomic(UUID, UUID, INTEGER, UUID) TO service_role;

-- المرحلة 2 (التقييم والترحيل المالي للجرد): post_stock_audit_valuation_atomic
-- BLOCKED — AWAITING OWNER APPROVAL OF DEC-04 (طريقة التقييم وبديل تسعير الفائض) و DEC-09 (شمول المتغيرات)
-- لا يُكتب لها SQL ترحيل مالي ولا تُفرض معادلة تقييم أو قيد محاسبي قبل موافقة صاحب المشروع الصريحة.

ALTER TABLE public.inventory_audit_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_audit_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inventory_audit_sessions, public.inventory_audit_lines FROM PUBLIC, anon;

DROP POLICY IF EXISTS aud_sess_select ON public.inventory_audit_sessions; DROP POLICY IF EXISTS aud_sess_insert ON public.inventory_audit_sessions; DROP POLICY IF EXISTS aud_sess_update ON public.inventory_audit_sessions; DROP POLICY IF EXISTS aud_sess_delete_deny ON public.inventory_audit_sessions;
CREATE POLICY aud_sess_select ON public.inventory_audit_sessions FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'inventory.view'));
CREATE POLICY aud_sess_insert ON public.inventory_audit_sessions FOR INSERT TO authenticated WITH CHECK (public.has_project_permission(project_id, 'audit.count') AND status IN ('draft','counting') AND created_by = (SELECT auth.uid()));
CREATE POLICY aud_sess_update ON public.inventory_audit_sessions FOR UPDATE TO authenticated USING (public.has_project_permission(project_id, 'audit.count') AND status IN ('draft','counting','review')) WITH CHECK (public.has_project_permission(project_id, 'audit.count') AND status IN ('draft','counting','review'));
CREATE POLICY aud_sess_delete_deny ON public.inventory_audit_sessions FOR DELETE TO authenticated USING (FALSE);

DROP POLICY IF EXISTS aud_line_select ON public.inventory_audit_lines; DROP POLICY IF EXISTS aud_line_insert ON public.inventory_audit_lines; DROP POLICY IF EXISTS aud_line_update ON public.inventory_audit_lines; DROP POLICY IF EXISTS aud_line_delete_deny ON public.inventory_audit_lines;
CREATE POLICY aud_line_select ON public.inventory_audit_lines FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'inventory.view'));
CREATE POLICY aud_line_insert ON public.inventory_audit_lines FOR INSERT TO authenticated WITH CHECK (
  public.has_project_permission(project_id, 'audit.count')
  AND EXISTS (SELECT 1 FROM public.inventory_audit_sessions s WHERE s.project_id = inventory_audit_lines.project_id AND s.id = inventory_audit_lines.session_id AND s.status IN ('draft','counting'))
);
CREATE POLICY aud_line_update ON public.inventory_audit_lines FOR UPDATE TO authenticated
  USING (public.has_project_permission(project_id, 'audit.count') AND (counted_by IS NULL OR counted_by = (SELECT auth.uid())) AND EXISTS (SELECT 1 FROM public.inventory_audit_sessions s WHERE s.project_id = inventory_audit_lines.project_id AND s.id = inventory_audit_lines.session_id AND s.status IN ('draft','counting')))
  WITH CHECK (public.has_project_permission(project_id, 'audit.count') AND counted_by = (SELECT auth.uid()) AND EXISTS (SELECT 1 FROM public.inventory_audit_sessions s WHERE s.project_id = inventory_audit_lines.project_id AND s.id = inventory_audit_lines.session_id AND s.status IN ('draft','counting')));
CREATE POLICY aud_line_delete_deny ON public.inventory_audit_lines FOR DELETE TO authenticated USING (FALSE);

COMMIT;


```

```
-- ==============================================================================
-- Migration 023 (v2.7): POS Shifts & Held Carts with Multi-Tenant Composite FKs
--                       (project_id, customer_id) & (project_id, branch_id, shift_id)
-- Proposed Reference SQL (NOT EXECUTED) — Design-level Idempotent
-- ==============================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS public.pos_shifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL,
  warehouse_id UUID NOT NULL,
  opened_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  opening_cash_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (opening_cash_lyd >= 0),
  cash_sales_lyd NUMERIC(14,3) NOT NULL DEFAULT 0,
  card_sales_lyd NUMERIC(14,3) NOT NULL DEFAULT 0,
  cash_in_lyd NUMERIC(14,3) NOT NULL DEFAULT 0,
  cash_out_lyd NUMERIC(14,3) NOT NULL DEFAULT 0,
  expected_cash_lyd NUMERIC(14,3) NOT NULL DEFAULT 0,
  counted_cash_lyd NUMERIC(14,3),
  variance_lyd NUMERIC(14,3),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  closed_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  closed_at TIMESTAMPTZ,
  close_note TEXT NOT NULL DEFAULT '',
  CONSTRAINT uq_pos_shifts_project_id_id UNIQUE (project_id, id),
  CONSTRAINT uq_pos_shifts_proj_branch_id UNIQUE (project_id, branch_id, id),
  CONSTRAINT fk_pos_shifts_branch FOREIGN KEY (project_id, branch_id) REFERENCES public.branches(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_pos_shifts_wh_same_branch FOREIGN KEY (project_id, branch_id, warehouse_id) REFERENCES public.warehouses(project_id, branch_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_shifts_one_open_per_user ON public.pos_shifts (project_id, branch_id, opened_by) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_pos_shifts_proj_status ON public.pos_shifts (project_id, status, opened_at DESC);

CREATE TABLE IF NOT EXISTS public.pos_shift_cash_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  shift_id UUID NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('cash_in','cash_out','drop')),
  amount_lyd NUMERIC(14,3) NOT NULL CHECK (amount_lyd > 0),
  reason TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_shift_cash_events_shift FOREIGN KEY (project_id, shift_id) REFERENCES public.pos_shifts(project_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_shift_cash_events_proj_idem ON public.pos_shift_cash_events (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';

CREATE TABLE IF NOT EXISTS public.pos_held_carts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  branch_id UUID NOT NULL,
  shift_id UUID,
  label TEXT NOT NULL DEFAULT 'سلة معلقة',
  cart_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  customer_id UUID,
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_held_carts_branch FOREIGN KEY (project_id, branch_id) REFERENCES public.branches(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_held_carts_shift_same_branch FOREIGN KEY (project_id, branch_id, shift_id) REFERENCES public.pos_shifts(project_id, branch_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_held_carts_customer FOREIGN KEY (project_id, customer_id) REFERENCES public.customers(project_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_pos_held_carts_proj_created ON public.pos_held_carts (project_id, created_at DESC);

ALTER TABLE public.pos_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_shift_cash_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_held_carts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pos_shifts, public.pos_shift_cash_events, public.pos_held_carts FROM PUBLIC, anon;

DROP POLICY IF EXISTS pos_shifts_select ON public.pos_shifts; DROP POLICY IF EXISTS pos_shifts_insert ON public.pos_shifts; DROP POLICY IF EXISTS pos_shifts_update_deny ON public.pos_shifts; DROP POLICY IF EXISTS pos_shifts_delete_deny ON public.pos_shifts;
CREATE POLICY pos_shifts_select ON public.pos_shifts FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'pos.sell'));
CREATE POLICY pos_shifts_insert ON public.pos_shifts FOR INSERT TO authenticated WITH CHECK (public.has_project_permission(project_id, 'pos.shift.open') AND status = 'open' AND opened_by = (SELECT auth.uid()));
CREATE POLICY pos_shifts_update_deny ON public.pos_shifts FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);
CREATE POLICY pos_shifts_delete_deny ON public.pos_shifts FOR DELETE TO authenticated USING (FALSE);

DROP POLICY IF EXISTS pos_cash_ev_select ON public.pos_shift_cash_events; DROP POLICY IF EXISTS pos_cash_ev_insert_deny ON public.pos_shift_cash_events; DROP POLICY IF EXISTS pos_cash_ev_update_deny ON public.pos_shift_cash_events; DROP POLICY IF EXISTS pos_cash_ev_delete_deny ON public.pos_shift_cash_events;
CREATE POLICY pos_cash_ev_select ON public.pos_shift_cash_events FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'pos.sell'));
CREATE POLICY pos_cash_ev_insert_deny ON public.pos_shift_cash_events FOR INSERT TO authenticated WITH CHECK (FALSE);
CREATE POLICY pos_cash_ev_update_deny ON public.pos_shift_cash_events FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);
CREATE POLICY pos_cash_ev_delete_deny ON public.pos_shift_cash_events FOR DELETE TO authenticated USING (FALSE);

DROP POLICY IF EXISTS pos_held_select ON public.pos_held_carts; DROP POLICY IF EXISTS pos_held_insert ON public.pos_held_carts; DROP POLICY IF EXISTS pos_held_update ON public.pos_held_carts; DROP POLICY IF EXISTS pos_held_delete ON public.pos_held_carts;
CREATE POLICY pos_held_select ON public.pos_held_carts FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'pos.sell') AND (created_by = (SELECT auth.uid()) OR public.has_project_permission(project_id, 'pos.shift.close_any') OR public.is_project_owner(project_id)));
CREATE POLICY pos_held_insert ON public.pos_held_carts FOR INSERT TO authenticated WITH CHECK (public.has_project_permission(project_id, 'pos.sell') AND created_by = (SELECT auth.uid()));
CREATE POLICY pos_held_update ON public.pos_held_carts FOR UPDATE TO authenticated
  USING (public.has_project_permission(project_id, 'pos.sell') AND (created_by = (SELECT auth.uid()) OR public.has_project_permission(project_id, 'pos.shift.close_any') OR public.is_project_owner(project_id)))
  WITH CHECK (public.has_project_permission(project_id, 'pos.sell') AND (created_by = (SELECT auth.uid()) OR public.has_project_permission(project_id, 'pos.shift.close_any') OR public.is_project_owner(project_id)));
CREATE POLICY pos_held_delete ON public.pos_held_carts FOR DELETE TO authenticated USING (public.has_project_permission(project_id, 'pos.sell') AND (created_by = (SELECT auth.uid()) OR public.has_project_permission(project_id, 'pos.shift.close_any') OR public.is_project_owner(project_id)));

COMMIT;


```

## 15. سجل الخطوات النهائي (`Step Registry` — 45 خطوة ذرية: `STEP 61` + 44 خطوة `STEP 77`–`110`)

> **العدد المرجعي الموحد في كامل الوثيقة:** **45 خطوة** (`STEP 61` للبوابة الحية لـ `001–018` + **44 خطوة تطويرية** `STEP 77`–`STEP 110`). لا توجد أي خطوة مكررة ولا أي اعتماد أمامي (`Forward Reference`).

| \# | STEP ID | العنوان | الترحيل | القرار الحاكم | الحالة | 
| ----- | ----- | ----- | ----- | ----- | ----- | 
| 1 | **`STEP 61`** | بوابة التحقق الحي لـ `001–018` على جهاز المالك | بدون | معلّق: `DEC-01` | `NOT RUN` | 
| 2 | **`STEP 77`** | Design Only — RBAC 43 صلاحية و`019` | بدون | قرارات معتمدة | `NOT RUN` | 
| 3 | **`STEP 81B`** | توحيد نص `release-gate.js` — `CONF-01` | بدون | قرارات معتمدة | `NOT RUN` | 
| 4 | **`STEP 78`** | `Migration 019` + Storage | Migration 019 | قرارات معتمدة | `NOT RUN` | 
| 5 | **`STEP 79`** | `src/core/rbac.js` | بدون | قرارات معتمدة | `NOT RUN` | 
| 6 | **`STEP 80A`** | RBAC المخزون والجرد والفريق + إغلاق التعديل الصامت | بدون | قرارات معتمدة | `NOT RUN` | 
| 7 | **`STEP 80B`** | RBAC الطلبيات والفواتير والتحصيل والتقارير | بدون | قرارات معتمدة | `NOT RUN` | 
| 8 | **`STEP 80C`** | RBAC التوصيل والموردين والخزينة والرواتب | بدون | قرارات معتمدة | `NOT RUN` | 
| 9 | **`STEP 81A`** | حركة `purchase_in` والمخزون التاريخي | بدون | قرارات معتمدة | `NOT RUN` | 
| 10 | **`STEP 81C`** | دالة `WAC` النقية — مستقلة عن المخازن ومعلّقة على `DEC-04` | بدون | معلّق: `DEC-04` | `NOT RUN` | 
| 11 | **`STEP 82`** | الواجهة — لوحة الصلاحيات الـ 43 وإزالة `+`/`-` الصامتة | بدون | قرارات معتمدة | `NOT RUN` | 
| 12 | **`STEP 83A`** | `Migration 020` — `chart_of_accounts`, `journal_batches`, Trigger `OLD`/`NEW`, `reverse_journal_batch_atomic`, `supplier_returns` بـ FK ثلاثي | Migration 020 | قرارات معتمدة | `NOT RUN` | 
| 13 | **`STEP 83B`** | `src/core/coa.js` — الدليل القياسي والقيود المتوازنة وميزان المراجعة | بدون | قرارات معتمدة | `NOT RUN` | 
| 14 | **`STEP 83C`** | ربط العمليات بالقيود المتوازنة + `GET /api/finance/trial-balance` | بدون | قرارات معتمدة | `NOT RUN` | 
| 15 | **`STEP 84A`** | `Migration 021` — الفروع والمخازن و`Exclusive-Arc` ومشغّل `stock_revision` | Migration 021 | قرارات معتمدة | `NOT RUN` | 
| 16 | **`STEP 84B`** | Core+API — `warehouses.js` + ربط `WAC` متعدد المخازن + `variantsAssetValue` + التحويلات | بدون | معلّق: `DEC-04`, `DEC-09` | `NOT RUN` | 
| 17 | **`STEP 84C`** | UI — مبدّل الفرع/المخزن وواجهة التحويلات | بدون | قرارات معتمدة | `NOT RUN` | 
| 18 | **`STEP 85`** | Core+API — كشف وأداء التوصيل COD والتسوية الجزئية | بدون | معلّق: `DEC-08` | `NOT RUN` | 
| 19 | **`STEP 86`** | UI — بطاقة وكشف التوصيل ونافذة التسوية الجزئية | بدون | معلّق: `DEC-08` | `NOT RUN` | 
| 20 | **`STEP 87`** | Core+API — كشف الموردين والمرتجعات والدفعات المقدمة وأعمار الديون | بدون | قرارات معتمدة | `NOT RUN` | 
| 21 | **`STEP 88`** | UI — بطاقة وكشف المورد ومقارنة الأسعار | بدون | قرارات معتمدة | `NOT RUN` | 
| 22 | **`STEP 89`** | Core+API — كشف العميل وأعمار الديون وتنبيه التشابه | بدون | قرارات معتمدة | `NOT RUN` | 
| 23 | **`STEP 90`** | UI — بطاقة العميل الشاملة والإجراءات السياقية | بدون | قرارات معتمدة | `NOT RUN` | 
| 24 | **`STEP 91A`** | Core+API — ترقية `buildDecisionReportsBundle` + ميزان المراجعة + فلاتر الفرع والفترة | بدون | قرارات معتمدة | `NOT RUN` | 
| 25 | **`STEP 91B`** | UI — مركز التقارير التفاعلي + Drill-down + CSV + A4 انتقائي | بدون | قرارات معتمدة | `NOT RUN` | 
| 26 | **`STEP 92`** | Design Only — الجرد و`022` | بدون | معلّق: `DEC-05` (+ `DEC-04` للتقييم) | `NOT RUN` | 
| 27 | **`STEP 93`** | `Migration 022` + Storage | Migration 022 | معلّق: `DEC-05` (+ `DEC-04` للتقييم) | `NOT RUN` | 
| 28 | **`STEP 94`** | `src/core/stock-audit.js` | بدون | معلّق: `DEC-05` (+ `DEC-04` للتقييم) | `NOT RUN` | 
| 29 | **`STEP 95`** | API `/api/stock-audits*` والتزامن | بدون | معلّق: `DEC-05` (+ `DEC-04` للتقييم) | `NOT RUN` | 
| 30 | **`STEP 96`** | UI — شاشة الجرد المخزني | بدون | معلّق: `DEC-05` (+ `DEC-04` للتقييم) | `NOT RUN` | 
| 31 | **`STEP 97A`** | Core+API — بطاقة المتغير ودورة الحجز الـ 6 والراكد/اليتيم | بدون | قرارات معتمدة | `NOT RUN` | 
| 32 | **`STEP 97B`** | UI — بطاقة المتغير و`variantMovements` ومصفوفة المقاسات | بدون | قرارات معتمدة | `NOT RUN` | 
| 33 | **`STEP 98`** | `src/core/barcode.js` — `Code128` SVG نقي | بدون | قرارات معتمدة | `NOT RUN` | 
| 34 | **`STEP 99`** | UI — طباعة ملصقات الباركود | بدون | قرارات معتمدة | `NOT RUN` | 
| 35 | **`STEP 100`** | UI — مركز المستندات الموحد A4/80mm | بدون | قرارات معتمدة | `NOT RUN` | 
| 36 | **`STEP 101`** | Design Only — POS و`023` | بدون | معلّق: `DEC-06` | `NOT RUN` | 
| 37 | **`STEP 102`** | `Migration 023` + Storage | Migration 023 | معلّق: `DEC-06` | `NOT RUN` | 
| 38 | **`STEP 103`** | Core — دورة الوردية الكاملة والسلال المعلقة `src/core/pos.js` | بدون | معلّق: `DEC-06` | `NOT RUN` | 
| 39 | **`STEP 104`** | Core+API — `posCheckout`, `posExchange` All-or-Nothing و`/api/pos/*` | بدون | معلّق: `DEC-06` | `NOT RUN` | 
| 40 | **`STEP 105`** | UI — شاشة POS وإدارة الوردية | بدون | معلّق: `DEC-06` | `NOT RUN` | 
| 41 | **`STEP 106`** | Verification Gate — القطاعات الـ 3 + اختبارات التزامن الحقيقية لـ PG + E2E | بدون | قرارات معتمدة | `NOT RUN` | 
| 42 | **`STEP 107`** | UI — البحث `Ctrl+K` + مركز التنبيهات + الجوال | بدون | قرارات معتمدة | `NOT RUN` | 
| 43 | **`STEP 108`** | Core+API — `advisor-queries.js` للأسئلة الـ 6 | بدون | قرارات معتمدة | `NOT RUN` | 
| 44 | **`STEP 109`** | UI — بطاقة المستشار الموثّق | بدون | قرارات معتمدة | `NOT RUN` | 
| 45 | **`STEP 110`** | Final Release Gate — `001–023` | بدون | معلّق: `DEC-01` | `NOT RUN` | 

### خريطة الاعتماديات المرجعية (`DAG`)

خريطة الاعتماديات الكاملة (`DAG` — القسم #11)

> **برهان الصلاحية الكامل:** صفر دورات اعتماد، صفر جدول أو عمود أو Trigger أو سياسة RLS أو دالة RPC مستخدمة قبل إنشائها، وفصل تام بين دالة `WAC` النقية (`81C`) وربطها بـ `warehouse_stock_balances` (`84B`) بعد `Migration 021` (`84A`).

| Step | الترحيل المعتمد عليه | السابق | الدوال/الجداول المنشأة أو المعدّلة | الاختبار المحدد | 
| ----- | ----- | ----- | ----- | ----- | 
| **61** | `001–018` | `76` | التحقق الحي على جهاز المالك قبل `019` سحابياً | `diagnose:live`, `test:supabase-live`, `test:rls-live`, `test:ai-live`, `test:e2e` | 
| **77** | `001–018` | Baseline | `docs/PRO_RBAC_DESIGN_SPEC.md` | `npm test` (`109/109`) | 
| **81B** | `001–018` | Baseline | `scripts/release-gate.js` (`CONF-01`) | `tests/live_diagnostics.test.js` | 
| **78** | ينشئ **`019`** | `77` (+`61` سحابياً) | `permissions_json`, `has_project_permission`, `DROP POLICY` للقديمة | عقد `019` + `live_diagnostics.test.js` | 
| **79** | `019` (`78`) | `78` | `src/core/rbac.js` (43 صلاحية) | `tests/rbac_core.test.js` | 
| **80A** | `019` (`78`) | `79` | `server/index.js` (`inventory.*`, `audit.*`, `PATCH`→حركة), `inventory.js` (UUID) | `tests/p0_rbac_inventory.test.js` | 
| **80B** | `019` (`78`) | `80A` | `server/index.js` (`orders.*`, `invoices.create`, `payments.collect`, `reports.finance`, إزالة `admin`) | `tests/p0_rbac_orders_finance.test.js` | 
| **80C** | `019` (`78`) | `80B` | `server/index.js` (`logistics.*`, `procurement.*`, `treasury.transfer`, `payroll.manage`) | `tests/p0_rbac_partners_treasury.test.js` | 
| **81A** | `001–019` | `80A` | `procurement.js` (`purchase_in`), `computeHistoricalReconciliationDelta` | `tests/p0_accounting_stock.test.js` | 
| **81C** | `001–019` | `81A`, `DEC-04` | `src/core/wac.js` (`computeNextWacLYD` النقية فقط) | `tests/wac_formula_unit.test.js` | 
| **82** | `019` (`78`) | `80C`, `81A` | `frontend/index.html` (لوحة 43 صلاحية + إزالة `+`/`-` الصامتة) | `build:standalone` + `p0_rbac_inventory.test.js` | 
| **83A** | ينشئ **`020`** | `81A`, `DEC-08` | `chart_of_accounts`, `journal_batches`, Trigger `OLD`/`NEW`, `reverse_journal_batch_atomic`, `supplier_returns` (FK ثلاثي), `supplier_advances`, 16 سياسة RLS | عقد `020` + `atomic_persistence.test.js` | 
| **83B** | `020` (`83A`) | `83A` | `src/core/coa.js` + `trg_validate_journal_source` | `tests/coa_double_entry.test.js` | 
| **83C** | `020` (`83A`) | `80B`, `83B` | ربط `finance.js`/`procurement.js`/`treasury.js` + `/api/finance/trial-balance` | `tests/coa_double_entry.test.js` | 
| **84A** | ينشئ **`021`** | `83A` | `branches`, `warehouses(stock_revision)`, `warehouse_stock_balances(Exclusive-Arc)`, `trg_bump_warehouse_stock_revision`, `stock_transfers*`, 20 سياسة RLS | عقد `021` + مطابقة الأرصدة | 
| **84B** | `021` (`84A`) | `80C`, `81C`, `83C`, `84A`, `DEC-09` | `src/core/warehouses.js` + ربط `WAC` بالمخازن + `variantsAssetValue` + `/api/warehouses*`, `/transfers*` | `multi_warehouse_transfers.test.js` + `p0_accounting_valuation.test.js` | 
| **84C** | `021` (`84A`) | `84B` | `frontend/index.html` (مبدّل الفرع/المخزن + التحويلات) | `build:standalone` + `multi_warehouse_transfers.test.js` | 
| **85** | `020` (`83A`) | `80C`, `83C` | `treasury.js` (7 بنود COD + `DEC-08` + `Idempotency`) + `/api/logistics/*` | `tests/statements_courier.test.js` | 
| **86** | `020` (`83A`) | `85` | `frontend/index.html` (بطاقة وكشف التوصيل + تسوية جزئية وإيصال) | `build:standalone` + `statements_courier.test.js` | 
| **87** | `020`, `021` | `80C`, `83C`, `84B` | `procurement.js` (كشف مورد + مرتجع + دفعة مقدمة + أعمار + أسعار) + `/api/procurement/*` | `tests/statements_supplier.test.js` | 
| **88** | `020` (`83A`) | `87` | `frontend/index.html` (بطاقة وكشف مورد + مقارنة أسعار) | `build:standalone` + `statements_supplier.test.js` | 
| **89** | `001–020` | `80B`, `83C` | `crm.js` (كشف عميل + أعمار + تشابه بلا دمج) + `/api/crm/*` | `tests/statements_customer.test.js` | 
| **90** | `001–020` | `89` | `frontend/index.html` (بطاقة عميل شاملة + إجراءات سياقية) | `build:standalone` + `statements_customer.test.js` | 
| **91A** | `001–021` | `84B`, `85`, `87`, `89` | `reports.js` (`fromDate/toDate/comparePrev/branchId` + ميزان المراجعة) + `/api/reports/bundle` | `tests/reports_hub.test.js` | 
| **91B** | `001–021` | `91A` | `frontend/index.html` (`#finReportsHub` + Drill-down + CSV + A4 انتقائي) | `build:standalone` + `reports_hub.test.js` | 
| **92** | `001–021` | `84B`, `DEC-05` | `docs/PRO_STOCK_AUDIT_DESIGN_SPEC.md` | ثبات `npm test` | 
| **93** | ينشئ **`022`** | `92` | `inventory_audit_sessions`, `inventory_audit_lines(Exclusive-Arc)`, `approve_stock_audit_quantities_atomic`, 8 سياسات RLS | عقد `022` + `atomic_persistence.test.js` | 
| **94** | `016`, `021`, `022` | `83C`, `93` | `src/core/stock-audit.js` | `tests/stock_audit.test.js` (Unit) | 
| **95** | `022` (`93`) | `80A`, `94` | `server/index.js`: `/api/stock-audits*` | `tests/stock_audit.test.js` (HTTP + تزامن) | 
| **96** | `022` (`93`) | `95` | `frontend/index.html` (واجهة الجرد الكاملة) | `build:standalone` + `stock_audit.test.js` | 
| **97A** | `016`, `021`, `022` | `84B`, `95` | `inventory.js` (`sellable/inactive/totalOnHand`, حجز 6 مراحل, راكد/يتيم) + `/api/inventory/card`, `/stagnant` | `tests/variants_lifecycle.test.js` | 
| **97B** | `016`, `021`, `022` | `97A` | `frontend/index.html` (بطاقة المتغير + `variantMovements`) | `build:standalone` + `variants_lifecycle.test.js` | 
| **98** | `016` | `80A` | `src/core/barcode.js` (`Code128` SVG نقي) | `tests/barcode_docs.test.js` | 
| **99** | `016` | `98` | `frontend/index.html` (`#barcodePrintModal`) | `build:standalone` + `barcode_docs.test.js` | 
| **100** | `001–022` | `86`, `88`, `90`, `99` | `frontend/index.html` (`#docPreviewModal` A4/80mm) | `build:standalone` + `barcode_docs.test.js` | 
| **101** | `001–022` | `84B`, `100`, `DEC-06` | `docs/PRO_POS_DESIGN_SPEC.md` | ثبات `npm test` | 
| **102** | ينشئ **`023`** | `101` | `pos_shifts`, `pos_shift_cash_events`, `pos_held_carts`, 12 سياسة RLS | عقد `023` + `atomic_persistence.test.js` | 
| **103** | `023` (`102`) | `102` | `src/core/pos.js` (دورة الوردية الـ 5 وتعليق السلة) | `tests/pos_shifts.test.js` (Unit) | 
| **104** | `016`, `021`, `023` | `80B`, `83C`, `84B`, `103` | `posCheckout`, `posExchange` + `/api/pos/*` | `tests/pos_shifts.test.js` (HTTP + فشل جزئي + تزامن) | 
| **105** | `023` (`102`) | `100`, `104` | `frontend/index.html` (شاشة POS والورديات) | `build:standalone` + `pos_shifts.test.js` | 
| **106** | `016`, `021–023` | `105` | `pro_variants_all_sectors.test.js` + اختبارات تزامن PG في `live_supabase_integration.test.js` + `browser_e2e.py` | `npm test` + `py_compile` (`test:supabase-live` و`test:e2e` على جهاز المالك) | 
| **107** | `001–023` | `91B`, `97B`, `105` | `frontend/index.html` (`Ctrl+K` + `#notifCenterDrawer` + الجوال) | `build:standalone` + `platform.test.js` | 
| **108** | `001–023` | `91A`, `95`, `97A` | `src/core/advisor-queries.js` + `intelligence.js` + `ai-provider.js` | `tests/advisor_queries.test.js` | 
| **109** | `001–023` | `108` | `frontend/index.html` (بطاقة المستشار الموثّق) | `build:standalone` + `advisor_queries.test.js` | 
| **110** | `001–023` | `77`–`109` | `release-gate.js`, `live-diagnostics.js`, `STEP_BY_STEP_LAUNCH_GUIDE.md`, `RELEASE_GATE_REPORT.md` | `build:standalone` + `npm test` + `release:gate` | 

## 16. جميع خطوات التنفيذ الذرية الـ 45 بقالب الـ 13 عنصراً الموحد

> **قالب الخطوة الموحد (13 عنصراً):** (1) STEP ID والعنوان والهدف الدقيق، (2) المتطلبات السابقة، (3) الملفات والجداول والدوال المتأثرة، (4) التغييرات المطلوبة بالتفصيل، (5) SQL/الكود المقترح، (6) ترتيب التنفيذ، (7) اختبارات ما قبل التنفيذ، (8) اختبارات ما بعد التنفيذ، (9) معايير القبول القابلة للقياس، (10) خطة التراجع غير الهدامة، (11) المخاطر والاعتماديات، (12) العقد البرمجي الدقيق (`API/RPC/Inputs/Outputs/Errors`)، (13) عقد التوقف (`STOP Contract`).

#### 1. `STEP 61` — بوابة التحقق الحي لـ `001–018` على جهاز المالك

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) إثبات تطبيق `001–018` وRLS وGemini وSelenium حياً قبل تراكم `019–023`. (2) `STEP 76`. (3) `REMEDIATION_STATE.md:143`, `RELEASE_GATE_REPORT.md:17-27`. (4) `LIVE_DIAGNOSTICS_REPORT.md`, `RELEASE_GATE_REPORT.md`. (5) تشغيل أوامر التحقق الحي على جهاز المالك. (6) `diagnose:live`, `test:supabase-live` (على قاعدة اختبار `CONFIRM_TEST_DATABASE=YES_ISOLATED_TEST_DB`), `test:rls-live`, `test:ai-live`, `test:e2e`. (7) منع الاتصال بقاعدة الإنتاج؛ عدم تسريب `.env`. (8) حزمة التحقق الحي الكاملة. (9) `0 FAIL` في كل البنود الحية. (10) `npm test` `109/109`. (11) قرائي/قاعدة اختبار معزولة. (12) `STOP` واعتماد التقرير الحي قبل `STEP 78` سحابياً. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** CLI `npm run diagnose:live && npm run test:supabase-live && npm run test:rls-live && npm run test:ai-live` | مدخلات: `.env` حي | مخرجات: `{pass, fail, skipped, migrationRange:'001-018'}` | أخطاء/فشل: `ENV_MISSING`, `503 SUPABASE_UNREACHABLE`, تعارض `001-015` vs `001-018` (يوقف الاعتماد الحي دون تعديل بيانات).

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 61` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: معلّق: `DEC-01`).

#### 2. `STEP 77` — Design Only — RBAC 43 صلاحية و`019`

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) اعتماد تصميم الـ 43 صلاحية وفصل `owner/admin/staff` ومخطط `019`. (2) Baseline `109/109`. (3) `server/index.js:175-177`, `002_rls_and_functions.sql:92-102`. (4) إنشاء `docs/PRO_RBAC_DESIGN_SPEC.md` فقط. (5) توثيق الـ 43 صلاحية والسياسات الواسعة الـ 20 الواجب إسقاطها. (6) جدول القسم 5 وSQL القسم 6.1. (7) صفر تعديل كود/SQL. (8) `npm test` ثابت `109/109`. (9) `43/43` صلاحية؛ `0` ملف كود معدّل. (10) `109/109 PASS`. (11) حذف الوثيقة. (12) `STOP` وموافقة المالك لـ `STEP 78`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** Design Spec لمصفوفة الأدوار الـ 4 (`owner/manager/accountant/staff`) + `platform_admin` × 43 صلاحية | مدخلات: `001_initial_schema.sql:33`, `002/005/011/016/017/018` | مخرجات: وثيقة/مواصفة معتمدة لـ `Migration 019` | أخطاء/فشل: بقاء أي سياسة `FOR ALL` أو دمج دورين دون قرار. 

  $$
  تحديث v2.7: اعتماد السجل المرجعي الموحد لـ 43 صلاحية بوليانية + `pos.discount_max_pct` وفصل الأدوار الـ 4 `owner/manager/accountant/staff` + `platform_admin`
  $$

  .

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 77` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 3. `STEP 81B` — توحيد نص `release-gate.js` — `CONF-01`

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) ربط عنوان الترحيلات السحابية بـ `EXPECTED_MIGRATIONS`. (2) Baseline. (3) `RELEASE_GATE_REPORT.md:11,22`, `scripts/release-gate.js`. (4) `scripts/release-gate.js`, `tests/live_diagnostics.test.js`. (5) إزالة النص الثابت `001–015`. (6) توليد المدى ديناميكياً من `EXPECTED_MIGRATIONS`. (7) لا تغيير في الكود التشغيلي. (8) `node --test tests/live_diagnostics.test.js` + `npm test`. (9) `0` تكرار لـ `001–015` في `release-gate.js`. (10) `109/109 PASS`. (11) `.remediation_backups/step81b/`. (12) `STOP` وعرض `diff`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `scripts/release-gate.js` (`resolveMigrationRange()`) | مدخلات: ملفات `supabase/migrations/*.sql` | مخرجات: نص موحد `001–018` (أو الأحدث) في `RELEASE_GATE_REPORT.md` | أخطاء/فشل: `MIGRATION_COUNT_MISMATCH` إذا اختلف العدد الفعلي عن المعلن.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 81B` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 4. `STEP 78` — `Migration 019` + Storage

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) إضافة `permissions_json` و`has_project_permission` والقيود المركّبة وإسقاط السياسات الواسعة الـ 20. (2) `STEP 77` (+ `STEP 61` قبل السحابة). (3) `001:29-35`, `002:92-102`, `005:224-226`, `011:217-219`, `016:118-179`. (4) `019_granular_rbac_permissions.sql`, `server/storage.js`, `scripts/live-diagnostics.js`, `tests/live_diagnostics.test.js`. (5) تنفيذ SQL القسم 6.1 وتحديث `EXPECTED_MIGRATIONS` إلى `001–019`، مع استبدال نسختي RPC اللقطة القديمة بعقد الوصف فقط قبل تفعيل ACL. (6) `permissions_json`, `has_project_permission`, `update_member_permissions_atomic`, `DROP POLICY` للقديمة، ونسخ متوافقة من `save_tenant_snapshot_atomic` و`save_tenant_variants_atomic` لا تكتب الكميات. يجب أن يتضمن ناتج الخطوة ملف SQL كاملاً بجسمَي `CREATE OR REPLACE FUNCTION` الفعليين، لا مجرد وصف أو TODO، مع مراجعة مقارنة إلى تعريفَي خط الأساس. (7) `REVOKE anon`, `service_role` للـ RPC المحددة فقط، ACL أعمدة الكمية، `001–018` لم تُمس تاريخياً، مع إثبات أن التطبيق لم يعد يعتمد على الكتابة الكمية عبر اللقطات. (8) اختبارات عقد SQL + اختبارات عدم تغيير الكمية عبر RPC اللقطة + `npm test` + (لاحقاً `test:rls-live`). (9) `0` سياسة `FOR ALL` واسعة باقية على الجداول المالية/المخزنية، و`0` مسار snapshot يكتب كمية مرجعية. (10) `109/109` + عقد `019`. (11) `.remediation_backups/step78/` + حظر `DROP COLUMN` بعد البيانات. (12) `STOP` مع تصريح `Live Supabase: NOT TESTED`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** SQL `Migration 019` + RPC `update_member_permissions_atomic(p_project_id, p_actor_user_id, p_target_user_id, p_permissions_json)` + `has_project_permission(p_project_id, p_perm)` + `default_permissions_for_role(p_role)` | مخرجات: `{ok, target_user_id, permissions_json}` | أخطاء/فشل: `403 FORBIDDEN_OWNER_ONLY`, `400 INVALID_PERMISSIONS_JSON`, `404 MEMBER_NOT_FOUND_OR_OWNER_PROTECTED`, SQL `42501` عند تجاوز RLS أو تعديل `qty` مباشرة. 

  $$
  تحديث v2.7: `REVOKE ALL FROM PUBLIC` لكل الدوال + فصل `has_project_permission(project_id, perm)` لـ RLS عن `_has_project_permission_for_user` للـ RPCs + `uq_customers_project_id_id` + `uq_products_project_id_id` + إسقاط السياسات الـ 32
  $$

  .

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 78` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 5. `STEP 79` — `src/core/rbac.js`

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) تنفيذ محرك الـ 43 صلاحية وفصل `admin` وسلوك `{}` والنسخ القديمة. (2) `STEP 78`. (3) `src/core/auth.js:13-17`, `src/core/migration.js`. (4) إنشاء `src/core/rbac.js`, `tests/rbac_core.test.js`; تعديل `package.json`. (5) `DEFAULT_STAFF_PERMISSIONS`, `resolvePermissions`, `hasPermission`, `checkDiscountLimit`, `assertMakerChecker`. (6) `owner=43/43`, `admin=false` للمستأجرين, `staff=14` تشغيلية افتراضياً, رفض القيم غير الصالحة بـ `400`. (7) `Fail-Closed` للنسخ القديمة و`{}`. (8) `node --test tests/rbac_core.test.js` (اختبار مستقل لكل صلاحية حساسة ولكل دور). (9) `43/43` مغطاة؛ `0` ترقية صامتة. (10) `npm test`. (11) `.remediation_backups/step79/`. (12) `STOP` وعرض مخرج `rbac_core.test.js`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `src/core/rbac.js`: `hasPermission(member, perm)`, `getEffectivePermissions(role, overrides)`, `assertPermission(session, perm)` | مدخلات: `{role, permissionsJson, perm}` | مخرجات: `{allowed:boolean, source:'owner'|'override'|'role_default'|'denied'}` | أخطاء/فشل: `ERR_FORBIDDEN_PERMISSION (403)`, `ERR_PLATFORM_ADMIN_TENANT_DENIED (403)`, `ERR_UNKNOWN_ROLE (400)`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 79` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 6. `STEP 80A` — RBAC المخزون والجرد والفريق + إغلاق التعديل الصامت

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) حماية مسارات المخزون والجرد والفريق وإغلاق `PATCH /api/inventory/:id` الصامت. (2) `STEP 79`. (3) `server/index.js:1440, 1630-1705`, `src/core/inventory.js:463, 536`. (4) `server/index.js`, `src/core/inventory.js`, `tests/p0_rbac_inventory.test.js`, `package.json`. (5) فرض `inventory.*`, `audit.*`, `members.manage_permissions`؛ تحويل `PATCH /api/inventory/:id` إلى `recordStockMovement`؛ استبدال `generateId` بـ `generateUUID`؛ إضافة `PUT /api/project/members/:id/permissions`؛ وإزالة أي تمرير لـ `qty/stock_qty` من `saveTenantState` وpayloads اللقطة، وربط كل تغييرات الكمية بـ RPC الحركة المعتمد فقط. (6) ربط `requirePermission` على المسارات المذكورة، واختبار كل مسار كتابة قديم وجديد بما فيها RPCs اللقطة القديمة بعد استبدالها في Migration 019. (7) عزل `project_id` + منع `admin` + حركة مخزنية إلزامية. (8) HTTP: `staff` ينجح في `POST /api/inventory/purchases` (`201`) ويُرفض في `waste`/`PATCH`/`audit` (`403`)؛ `admin` يُرفض (`403`)؛ `PATCH` المالك يكتب حركة. (9) `0` تعديل صامت؛ `100%` دقة `201/403`. (10) `npm test`. (11) `.remediation_backups/step80a/`. (12) `STOP` مع جدول نتائج `200/403`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `PATCH /api/inventory/:id` (وصف فقط، يرفض `qty`), `POST /api/inventory/:id/adjust` (`{qtyDelta, reason, idempotencyKey}`), `POST /api/inventory/:id/dispose`, `PUT /api/members/:userId/permissions` | مخرجات: `{item, movement}` / `{ok, permissionsJson}` | أخطاء/فشل: `400 DIRECT_QTY_MUTATION_FORBIDDEN`, `403 FORBIDDEN_PERMISSION`, `422 NEGATIVE_STOCK`, `409 DUPLICATE_IDEMPOTENCY_KEY`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 80A` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 7. `STEP 80B` — RBAC الطلبيات والفواتير والتحصيل والتقارير

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) فصل `invoices.create` عن `payments.collect` وإزالة وراثة `admin` في `requireOwner`. (2) `STEP 80A`. (3) `server/index.js:175-185, 1708-1760, 1866-1968`. (4) `server/index.js`, `tests/p0_rbac_orders_finance.test.js`, `package.json`. (5) تعديل `requireOwner` لحصرها بـ `owner` فقط؛ ربط `orders.*`, `invoices.create`, `payments.collect`, `reports.finance`. (6) فحص صلاحية كل مسار على حدة. (7) منع `admin` من مسارات المستأجرين. (8) HTTP: `admin`=`403`؛ `staff`=`201` في `orders`/`invoices`/`payments` و`403` في `cancel`/`return`/`reports/bundle`/`export.csv`. (9) `100%` تطابق `201/403`. (10) `npm test`. (11) `.remediation_backups/step80b/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `POST /api/orders`, `PATCH /api/orders/:id`, `POST /api/invoices` (`invoices.create`), `POST /api/payments` (`payments.collect`), `GET /api/reports/*` (`reports.finance`) | مخرجات: `{order|invoice|payment}` | أخطاء/فشل: `403 FORBIDDEN_PERMISSION` (فصل إنشاء الفاتورة عن التحصيل)، `409 DUPLICATE_INVOICE_FOR_ORDER`, `422 OVERPAYMENT_NOT_ALLOWED`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 80B` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 8. `STEP 80C` — RBAC التوصيل والموردين والخزينة والرواتب

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) فصل `logistics.manage_partners` عن `logistics.settle` و`procurement.invoice` عن `pay`/`return` وحماية `treasury.transfer`/`payroll.manage`. (2) `STEP 80B`. (3) `server/index.js:1794-1865`. (4) `server/index.js`, `tests/p0_rbac_partners_treasury.test.js`, `package.json`. (5) ربط `requirePermission` على كل مسار في النطاق. (6) حصر `treasury.transfer` و`payroll.manage` بالمالك فقط. (7) `Fail-Closed` لكل عملية مالية. (8) HTTP: `staff`=`201` في `procurement/invoices` و`403` في `logistics/partners`, `logistics/settle`, `procurement/pay`, `treasury/transfer`, `payroll/salaries`؛ `admin`=`403`. (9) `100%` تطابق `201/403`. (10) `npm test`. (11) `.remediation_backups/step80c/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `POST/PATCH /api/logistics/partners` (`logistics.manage_partners`), `POST /api/logistics/settlements` (`logistics.settle`), `/api/procurement/*`, `/api/treasury/transfer` (`journal.post`), `/api/payroll/*` (`payroll.manage`) | مخرجات: `{partner|settlement|transfer|payroll}` | أخطاء/فشل: `403 FORBIDDEN_PERMISSION`, `400 INVALID_AMOUNT`, `409 DUPLICATE_IDEMPOTENCY_KEY`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 80C` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 9. `STEP 81A` — حركة `purchase_in` والمخزون التاريخي

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) تسجيل `purchase_in` داخل `recordPurchaseInvoice` وحساب `opening_reconciliation_delta` دون تعديل الأرصدة القديمة. (2) `STEP 80A`. (3) `src/core/procurement.js:110-118`. (4) `src/core/procurement.js`, `src/core/inventory.js`, `tests/p0_accounting_stock.test.js`, `package.json`. (5) استبدال التعديل المباشر بـ `recordStockMovement(..., { type: 'purchase_in' })` + `computeHistoricalReconciliationDelta`. (6) عدم المساس بـ `finance.js` أو الأرصدة القديمة. (7) `idempotencyKey` لكل بند شراء. (8) اختبار وحدة يثبت `qty === SUM(movements) + opening_reconciliation_delta` (`0.000`). (9) فارق `0.000`؛ `0` تعديل لـ `netProfit`. (10) `npm test`. (11) `.remediation_backups/step81a/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `src/core/procurement.js`: `recordPurchaseInvoice(state, {supplierId, items[], idempotencyKey})` + `POST /api/procurement/invoices` | مخرجات: `{invoice, movements:[{movement_type:'purchase_in',...}]}` | أخطاء/فشل: `403 FORBIDDEN_PERMISSION`, `422 INVALID_QTY_OR_COST`, `409 DUPLICATE_IDEMPOTENCY_KEY` (Rollback كامل عند فشل أي سطر).

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 81A` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 10. `STEP 81C` — دالة `WAC` النقية — مستقلة عن المخازن ومعلّقة على `DEC-04`

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) إنشاء `src/core/wac.js` (`computeNextWacLYD`) بدقة `0.001 د.ل` دون افتراض وجود `warehouse_stock_balances`. (2) `STEP 81A` + اعتماد `DEC-04`. (3) `src/core/money.js`, `src/core/inventory.js:476`. (4) إنشاء `src/core/wac.js`, `tests/wac_formula_unit.test.js`; تعديل `package.json`. (5) دالة حسابية نقية مع معالجة `oldQty=0` والكسور ورفض القيم السالبة. (6) `toMilliemes`/`roundLYD`. (7) لا آثار جانبية. (8) `10×20 + 10×30 => 25.000`؛ `0×0 + 5×18 => 18.000`؛ رفض سالب. (9) دقة `0.000 د.ل`. (10) `npm test`. (11) `.remediation_backups/step81c/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `src/core/valuation.js`: `computeWac({oldQty, oldAvgCost, inQty, inUnitCost})`, `computeCogs({qty, avgCost})` (نقية مستقلة عن المخازن) | مخرجات: `{newQty, newAvgCost, cogsTotal}` (4 منازل للتكلفة، 3 للمبالغ) | أخطاء/فشل: `ERR_NEGATIVE_QTY`, `ERR_NEGATIVE_COST`, `ERR_INVALID_RETURN_COST`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 81C` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: معلّق: `DEC-04`).

#### 11. `STEP 82` — الواجهة — لوحة الصلاحيات الـ 43 وإزالة `+`/`-` الصامتة

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) واجهة ضبط صلاحيات الموظف للمالك وإلزام سبب الحركة عند تعديل الرصيد. (2) `STEP 80C`, `81A`. (3) `frontend/index.html:5411`, `#authModal`. (4) `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/p0_rbac_inventory.test.js`. (5) ربط `PUT /api/project/members/:id/permissions` وعكس الصلاحيات في الأزرار. (6) استخدام توكنز CSS القائمة. (7) الحماية الحقيقية تبقى على الخادم. (8) `npm run build:standalone` + `SHA-256` + `npm test`. (9) تطابق بايت-لبايت؛ `0` كلاسات مفقودة. (10) اختبارات `STEP 27–37`. (11) `.remediation_backups/step82/`. (12) `STOP` مع تصريح `Browser E2E: NOT TESTED`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** UI `#teamPermissionsModal` تستدعي `GET /api/members` و`PUT /api/members/:userId/permissions` + إزالة أزرار `+`/`-` الصامتة من `#inventoryTable` وربطها بـ `POST /api/inventory/:id/adjust` | أخطاء/فشل: عرض تنبيه `403` لغير المالك وتعطيل الإرسال عند فشل التحقق.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 82` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 12. `STEP 83A` — `Migration 020` — `chart_of_accounts`, `journal_batches`, Trigger `OLD`/`NEW`, `reverse_journal_batch_atomic`, `supplier_returns` بـ FK ثلاثي

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) تنفيذ SQL القسم 6.2 كاملاً. (2) `STEP 81A`, `DEC-08`. (3) `001:238-251`, `011:107-125`. (4) `020_coa_journal_batches_and_statements.sql`, `server/storage.js`, `src/core/migration.js`, `scripts/live-diagnostics.js`, `tests/atomic_persistence.test.js`. (5) إنشاء الجداول الـ 4 والمشغلات الـ 3 و16 سياسة RLS وRPC العكس. (6) التوافق الكامل مع `financial_ledger` القديم (`journal_batch_id IS NULL`). (7) `ON DELETE RESTRICT` + منع تعديل المرحّل + فحص `OLD` و`NEW`. (8) عقد SQL + استيراد نسخة قديمة + (PG الحي: نقل سطر بين دفعتين + رفض غير متوازن + رفض فاتورة لمورد آخر). (9) `16/16` سياسة RLS؛ `0` مساس بـ `001–019`. (10) `npm test`. (11) تراجع غير هدّام (حظر `DROP`). (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** SQL `Migration 020` + RPCs `post_journal_batch_atomic(project_id, batch_id, actor)` و`reverse_journal_batch_atomic(project_id, batch_id, actor, reason)` | مخرجات: `{ok, batch_id, reversal_batch_id}` | أخطاء/فشل: `JOURNAL_BATCH_UNBALANCED`, `JOURNAL_BATCH_POSTED_IMMUTABLE`, `JOURNAL_LINE_IMMUTABLE`, `JOURNAL_BATCH_ALREADY_REVERSED`, `COA_CYCLE_DETECTED`, `COA_NON_POSTING_ACCOUNT`, `23503` (مفتاح ثلاثي لمرتجع المورد). 

  $$
  تحديث v2.7: عمود `system_role` + `seed_default_coa_for_project` + `_resolve_system_coa_account` + حارس الرأس بدون GUC + `REVOKE FROM PUBLIC`
  $$

  .

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 83A` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 13. `STEP 83B` — `src/core/coa.js` — الدليل القياسي والقيود المتوازنة وميزان المراجعة

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) تنفيذ `seedDefaultChartOfAccounts`, `postBalancedJournalBatch`, `reverseJournalBatch`, `buildTrialBalance` ومشغّل `trg_validate_journal_source`. (2) `STEP 83A`. (3) `src/core/finance.js:43-72`. (4) إنشاء `src/core/coa.js`, `tests/coa_double_entry.test.js`; تعديل `package.json`. (5) رفض الدفعة غير المتوازنة أو على حساب تجميعي (`is_posting=false`) أو بدورة شجرة؛ التحقق من وجود `source_id`. (6) `money.js` بدقة `0.001 د.ل`. (7) منع تعديل المرحّل ومنع عكس نفس الدفعة مرتين. (8) اختبارات وحدة لتوازن القيود ونقل سطر والقيد العكسي وميزان المراجعة (`0.000 د.ل`). (9) `totalDebit === totalCredit`. (10) `npm test`. (11) `.remediation_backups/step83b/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `src/core/coa.js`: `seedDefaultCoa(projectId)`, `buildBalancedJournalBatch({sourceType, sourceId, lines[]})`, `computeTrialBalance(entries)` | مخرجات: `{batch, lines[], totalDebit, totalCredit, isBalanced:true}` | أخطاء/فشل: `ERR_UNBALANCED_JOURNAL`, `ERR_NON_POSTING_ACCOUNT`, `ERR_COA_CYCLE`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 83B` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 14. `STEP 83C` — ربط العمليات بالقيود المتوازنة + `GET /api/finance/trial-balance`

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) إصدار دفعات قيود متوازنة من البيع والشراء والمرتجعات والتسويات والتحويلات وتعريض ميزان المراجعة. (2) `STEP 80B`, `83B`. (3) `src/core/finance.js`, `procurement.js`, `treasury.js`, `server/index.js`. (4) تعديل الملفات الأربعة + `tests/coa_double_entry.test.js`. (5) ربط `postBalancedJournalBatch` + مسار `GET /api/finance/trial-balance` (`reports.finance`) + `POST /api/finance/journals/:id/reverse` (`owner` فقط). (6) الحفاظ على حقول `ledger` القديمة للتوافق. (7) ذرية المستند والقيد + `Idempotency-Key`. (8) HTTP لدورة (بيع+شراء+مرتجع+تسوية+قيد عكسي) يثبت توازن ميزان المراجعة `0.000 د.ل` و`403` لـ `staff`/`admin`. (9) `0` دفعة غير متوازنة. (10) `npm test`. (11) `.remediation_backups/step83c/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `GET /api/finance/trial-balance?from=&to=&branchId=`, `GET /api/finance/gl/:accountCode`, `POST /api/finance/journals/:id/reverse` (`{reason}`) | مخرجات: `{accounts[], totalDebit, totalCredit, isBalanced}` / `{reversalBatchId}` | أخطاء/فشل: `403 FORBIDDEN_PERMISSION`, `400 REVERSAL_REASON_REQUIRED`, `409 JOURNAL_BATCH_ALREADY_REVERSED`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 83C` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 15. `STEP 84A` — `Migration 021` — الفروع والمخازن و`Exclusive-Arc` ومشغّل `stock_revision`

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) تنفيذ SQL القسم 6.3 كاملاً. (2) `STEP 83A`. (3) `001:84`, `016:50`. (4) `021_multi_branch_warehouse_and_transfers.sql`, `server/storage.js`, `src/core/migration.js`, `scripts/live-diagnostics.js`, `tests/atomic_persistence.test.js`. (5) إنشاء الجداول الـ 5 و`trg_bump_warehouse_stock_revision` و20 سياسة RLS وفرع/مخزن افتراضي للمشاريع القائمة. (6) حارس `set_config(..., '1', true)` يمنع الزيادة المزدوجة لـ `stock_revision`. (7) منع الكتابة المباشرة على `warehouse_stock_balances` في RLS + `Exclusive-Arc` FKs. (8) عقد SQL + مطابقة أرصدة الترحيل `0.000` + (PG الحي: رفض مرجع يتيم/مزدوج/عابر للمستأجرين + زيادة `stock_revision` عند أي تعديل). (9) `20/20` سياسة RLS؛ `0` أرصدة يتيمة. (10) `npm test`. (11) تراجع غير هدّام. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** SQL `Migration 021` (`branches`, `warehouses`, `warehouse_stock_balances`, `stock_transfers`, `stock_transfer_items` + `uq_branches_project_code` التعبيري + `uq_warehouses_proj_branch_id` + `trg_guard_warehouse_stock_revision` + `trg_bump_warehouse_stock_revision`) | أخطاء/فشل: `STOCK_REVISION_DIRECT_UPDATE_FORBIDDEN`, `STOCK_REVISION_NON_MONOTONIC`, `23505`, `23514` (Exclusive-Arc). 

  $$
  تحديث v2.7: `REVOKE UPDATE (stock_revision)` + `pg_trigger_depth() >= 2` بدلاً من GUC + `uq_variants_proj_sku/barcode/prod_attrs` + `trg_guard_transfer_items_draft_only` + ترتيب الأقفال L1→L6
  $$

  .

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 84A` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 16. `STEP 84B` — Core+API — `warehouses.js` + ربط `WAC` متعدد المخازن + `variantsAssetValue` + التحويلات

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) ربط `computeNextWacLYD` (`81C`) بـ `warehouse_stock_balances` (`84A`) وضم `variantsAssetValue` (`DEC-09`) بلا ازدواج وتنفيذ التحويلات بين المخازن. (2) `STEP 80C`, `81C`, `83C`, `84A`, `DEC-09`. (3) `src/core/finance.js:565`, `src/core/wac.js`. (4) إنشاء `src/core/warehouses.js`, `tests/multi_warehouse_transfers.test.js`, `tests/p0_accounting_valuation.test.js`; تعديل `src/core/finance.js`, `server/index.js`, `package.json`. (5) مسارات `/api/branches*`, `/api/warehouses*`, `/api/transfers*` (`branches.manage`, `transfers.create`, `transfers.approve_receive`)؛ `WAC` مستقل لكل مخزن؛ قيد متوازن `1300→1300` للتحويل. (6) قفل المخزن التسلسلي + `Idempotency-Key`. (7) منع الازدواج بين الأب والمتغيرات؛ شمول المعطّل ذي الرصيد `> 0`. (8) HTTP: شراء بسعرين في مخزنين (استقلال `WAC`) + تحويل 5 قطع (استلام 3 ثم 2) + `0` أثر على `P&L` + `403` لـ `staff` عند الاعتماد. (9) مطابقة `0.000 د.ل`. (10) `npm test`. (11) `.remediation_backups/step84b/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `src/core/warehouses.js` + `POST /api/branches`, `POST /api/warehouses`, `POST /api/transfers` (`draft`), `POST /api/transfers/:id/approve` (RPC ذرية) + `computeBalanceSheet` (`variantsAssetValue`) | مخرجات: `{transfer, fromBalance, toBalance}` | أخطاء/فشل: `400 SAME_WAREHOUSE`, `403 MAKER_CHECKER_VIOLATION`, `422 INSUFFICIENT_STOCK`, `409 DUPLICATE_IDEMPOTENCY_KEY`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 84B` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: معلّق: `DEC-04`, `DEC-09`).

#### 17. `STEP 84C` — UI — مبدّل الفرع/المخزن وواجهة التحويلات

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) إضافة مبدّل الفرع/المخزن ودرج التحويلات في الواجهة. (2) `STEP 84B`. (3) `frontend/index.html:866-940`. (4) `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/multi_warehouse_transfers.test.js`. (5) اختيار الفرع/المخزن + إنشاء/إرسال/استلام تحويل. (6) ربط `/api/warehouses` و`/api/transfers`. (7) عكس الصلاحيات في الأزرار. (8) `build:standalone` + `SHA-256` + `npm test`. (9) تطابق بايت-لبايت. (10) `npm test`. (11) `.remediation_backups/step84c/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** UI مبدّل الفرع/المخزن + درج التحويلات يستدعي `GET /api/branches`, `GET /api/warehouses`, `POST /api/transfers`, `POST /api/transfers/:id/approve` | أخطاء/فشل: منع اختيار نفس المخزن مصدراً ووجهة، عرض `403` إذا حاول المنشئ الاعتماد.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 84C` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 18. `STEP 85` — Core+API — كشف وأداء التوصيل COD والتسوية الجزئية

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) تنفيذ 7 بنود COD و`signedBalanceLYD`/`balanceDirection` (`DEC-08`) و`idempotencyKey` في التسوية. (2) `STEP 80C`, `83C`. (3) `src/core/treasury.js:135-293`. (4) `src/core/treasury.js`, `server/index.js`, `tests/statements_courier.test.js`, `package.json`. (5) `buildCourierStatement`, `computeCourierPerformance`, `GET /api/logistics/statement`, `/performance`, تحديث `POST /api/logistics/settle`. (6) قيد مزدوج متوازن (`1100`+`5210` مقابل `1250`). (7) `logistics.settle` + `Idempotency-Key`. (8) HTTP: 7 بنود، رصيد سالب، تسوية جزئية، إعادة إرسال بنفس المفتاح (`0` تكرار)، و`403` لـ `staff`/`admin`. (9) مطابقة `0.000 د.ل` مع `courier_cod`. (10) `npm test`. (11) `.remediation_backups/step85/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `GET /api/logistics/partners/:id/statement?from=&to=`, `GET /api/logistics/partners/:id/balance` (`{signedBalanceLYD, balanceDirection}`), `POST /api/logistics/settlements` (`{partnerId, amountLYD, method:'cash'|'bank', idempotencyKey}`) | أخطاء/فشل: `403 FORBIDDEN_PERMISSION`, `400 INVALID_SETTLEMENT_AMOUNT`, `409 DUPLICATE_IDEMPOTENCY_KEY`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 85` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: معلّق: `DEC-08`).

#### 19. `STEP 86` — UI — بطاقة وكشف التوصيل ونافذة التسوية الجزئية

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) واجهة كشف الشحنات والتسوية الجزئية باختيار القناة والرسوم وإيصال التسوية. (2) `STEP 85`. (3) `frontend/index.html:3130-3196`. (4) `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/statements_courier.test.js`. (5) استبدال زر «تسوية للكاش» بنافذة تسوية كاملة + درج كشف الشركة. (6) توليد `Idempotency-Key` لكل تسوية. (7) إخفاء التسوية عن غير المخوّل. (8) `build:standalone` + `SHA-256` + `npm test`. (9) تطابق بايت-لبايت. (10) `npm test`. (11) `.remediation_backups/step86/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** UI بطاقة وكشف شركة التوصيل ونافذة التسوية الجزئية (نقد/بنك) مع إظهار شارة الاتجاه (`لنا`/`علينا`) دون `Math.max(0,...)` | أخطاء/فشل: تعطيل التسوية لمن لا يملك `logistics.settle`، ومعالجة `409` عند التكرار.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 86` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: معلّق: `DEC-08`).

#### 20. `STEP 87` — Core+API — كشف الموردين والمرتجعات والدفعات المقدمة وأعمار الديون

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) تنفيذ `buildSupplierStatement`, `recordSupplierReturn` (بحركة `purchase_out` وFK ثلاثي), `recordSupplierAdvance`, `computePayablesAging`, ومسار `/price-trends`. (2) `STEP 80C`, `83C`, `84B`. (3) `src/core/procurement.js:145-310`. (4) `src/core/procurement.js`, `server/index.js`, `tests/statements_supplier.test.js`, `package.json`. (5) مسارات `/api/procurement/statement`, `/price-trends`, `/returns`, `/advances`. (6) قيود متوازنة + تحديث `warehouse_stock_balances`. (7) `procurement.pay`/`return` + `Idempotency-Key` + التحقق من تطابق المورد والفاتورة. (8) HTTP: سداد مختلط، مرتجع لفاتورة المورد (`201`)، رفض مرتجع لفاتورة مورد آخر (`400/409`)، دفعة مقدمة، أعمار ديون، و`403` لـ `staff`/`admin`. (9) مطابقة `0.000 د.ل`. (10) `npm test`. (11) `.remediation_backups/step87/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `GET /api/suppliers/:id/statement?from=&to=`, `POST /api/suppliers/:id/returns` (`{purchaseInvoiceId, items[], settlementMethod, reason, idempotencyKey}`), `POST /api/suppliers/:id/advances` (`{amountLYD, paymentMethod, idempotencyKey}`), `GET /api/reports/ap-aging` | أخطاء/فشل: `400 SUPPLIER_INVOICE_MISMATCH`, `422 EXCEEDS_RETURNABLE_QTY`, `403 FORBIDDEN_PERMISSION`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 87` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 21. `STEP 88` — UI — بطاقة وكشف المورد ومقارنة الأسعار

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) درج بطاقة وكشف المورد بشارة الاتجاه والسداد المختلط وتبويب تطور الأسعار. (2) `STEP 87`. (3) `frontend/index.html:3198-3303`. (4) `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/statements_supplier.test.js`. (5) ربط `/statement`, `/price-trends`, `/returns`, `/advances`. (6) ترقيم `limit=50` + Drill-down. (7) عكس صلاحيات السداد والمرتجع. (8) `build:standalone` + `SHA-256` + `npm test`. (9) تطابق بايت-لبايت. (10) `npm test`. (11) `.remediation_backups/step88/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** UI بطاقة وكشف حساب المورد ومقارنة أسعار الموردين ونافذة المرتجع/الدفعة المقدمة | أخطاء/فشل: التحقق من مطابقة الفاتورة للمورد قبل الإرسال وعرض أخطاء الخادم بدقة.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 88` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 22. `STEP 89` — Core+API — كشف العميل وأعمار الديون وتنبيه التشابه

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) تنفيذ `buildCustomerStatement`, `computeCustomerAging`, `findSimilarCustomers`. (2) `STEP 80B`, `83C`. (3) `src/core/crm.js:57-235`. (4) `src/core/crm.js`, `server/index.js`, `tests/statements_customer.test.js`, `package.json`. (5) مسارا `GET /api/crm/statement` و`/duplicates`. (6) مطابقة `invoices`/`payments`/`returns`. (7) صفر دمج صامت؛ عزل `project_id`. (8) HTTP: مطابقة رصيد العميل `0.000 د.ل` + كشف تشابه بلا دمج تلقائي + `403` لـ `admin`. (9) فارق `0.000 د.ل`. (10) `npm test`. (11) `.remediation_backups/step89/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `GET /api/customers/:id/statement?from=&to=`, `GET /api/reports/ar-aging`, `GET /api/customers/duplicates?phone=&name=` | مخرجات: `{openingBalance, rows[], closingBalance, agingBuckets, possibleDuplicates[]}` | أخطاء/فشل: `403 FORBIDDEN_PERMISSION`, `404 CUSTOMER_NOT_FOUND`, `400 INVALID_DATE_RANGE`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 89` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 23. `STEP 90` — UI — بطاقة العميل الشاملة والإجراءات السياقية

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) درج عميل شامل بكشف حسابه وأعمار ديونه وإجراءاته المباشرة وتنبيه التشابه. (2) `STEP 89`. (3) `frontend/index.html:2987-3050`. (4) `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/statements_customer.test.js`. (5) أزرار مباشرة (طلبية، فاتورة، تحصيل، مرتجع، كشف PDF) + تنبيه تشابه. (6) ترقيم + طباعة نظيفة. (7) صلاحيات التحصيل والمرتجع. (8) `build:standalone` + `SHA-256` + `npm test`. (9) تطابق بايت-لبايت. (10) `npm test`. (11) `.remediation_backups/step90/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** UI بطاقة العميل الشاملة بكشف الحساب وأعمار الديون وتنبيه تشابه الرقم/الاسم | أخطاء/فشل: إخفاء تحصيل الدفعة لمن لا يملك `payments.collect`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 90` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 24. `STEP 91A` — Core+API — ترقية `buildDecisionReportsBundle` + ميزان المراجعة + فلاتر الفرع والفترة

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) دعم `fromDate/toDate/comparePrev/branchId` وضم ميزان المراجعة. (2) `STEP 84B`, `85`, `87`, `89`. (3) `src/core/reports.js:22-202`, `server/index.js:1866`. (4) `src/core/reports.js`, `server/index.js`, `tests/reports_hub.test.js`, `package.json`. (5) تحديث `buildDecisionReportsBundle` و`GET /api/reports/bundle`. (6) الحفاظ على التوافق العكسي عند غياب الفلاتر. (7) `reports.finance`. (8) HTTP: مطابقة P&L/Cash Flow/Trial Balance للفترة والفرع (`0.000 د.ل`) + `403` لـ `staff`/`admin`. (9) مطابقة `0.000 د.ل`. (10) `npm test`. (11) `.remediation_backups/step91a/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `GET /api/reports/decision-bundle?from=&to=&branchId=&warehouseId=`, `GET /api/reports/export?key=&format=csv|pdf` (مع تعقيم `CSV Injection` و`UTF-8 BOM`) | أخطاء/فشل: `403 FORBIDDEN_PERMISSION`, `400 UNSUPPORTED_FORMAT`, `413 EXPORT_LIMIT_EXCEEDED`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 91A` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 25. `STEP 91B` — UI — مركز التقارير التفاعلي + Drill-down + CSV + A4 انتقائي

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) ترقية `#finReportsHub` وربطه بـ `/api/reports/bundle` و`/api/finance/export.csv`. (2) `STEP 91A`. (3) `frontend/index.html:3353-3395`. (4) `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/reports_hub.test.js`. (5) قائمة أقسام + فلاتر فترة/فرع + مقارنة + Drill-down + زر CSV + نافذة طباعة A4 انتقائية. (6) احترام توكنز الثيمات. (7) `reports.finance`. (8) `build:standalone` + `SHA-256` + `npm test`. (9) تطابق بايت-لبايت. (10) `npm test`. (11) `.remediation_backups/step91b/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** UI `#financeReportsHub` مع Drill-down لحركات الحساب، فلاتر الفرع/المخزن، وتصدير CSV/A4 انتقائي | أخطاء/فشل: إخفاء تقارير الربحية والميزانية عن غير حاملي `reports.finance`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 91B` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 26. `STEP 92` — Design Only — الجرد و`022`

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) اعتماد تصميم الجرد بـ `warehouses.stock_revision` وExclusive-Arc ومخطط `022`. (2) `STEP 84B`, `DEC-05`. (3) `src/core/inventory.js:451, 1104`. (4) إنشاء `docs/PRO_STOCK_AUDIT_DESIGN_SPEC.md` فقط. (5) توثيق القسم 6.4 والقسم 8. (6) صفر كود/SQL. (7) لا تعديل. (8) `npm test` ثابت. (9) موافقة المالك. (10) `npm test`. (11) حذف الوثيقة. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** Design Spec لدورة الجرد الكاملة الـ 12 و`Migration 022` وآلية `review_stock_revision` وMaker-Checker | أخطاء/فشل: رفض أي تصميم يسمح باعتماد أسطر غير معدودة أو تجاوز `stock_revision`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 92` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: معلّق: `DEC-05` (+ `DEC-04` للتقييم)).

#### 27. `STEP 93` — `Migration 022` + Storage (محجوب حتى اعتماد DEC-05 وعقد انتقال الجلسة)

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) تنفيذ SQL القسم 6.4 (`inventory_audit_sessions`, `inventory_audit_lines` Exclusive-Arc, `approve_stock_audit_quantities_atomic`, 8 سياسات RLS). (2) `STEP 92`. (3) `021`, `server/storage.js`. (4) `022_stock_audit_sessions.sql`, `server/storage.js`, `src/core/migration.js`, `scripts/live-diagnostics.js`, `tests/atomic_persistence.test.js`. (5) SQL القسم 6.4 + `EXPECTED_MIGRATIONS` (`001–022`). (6) ربط `warehouse_id` و`review_stock_revision`. (7) `REVOKE anon` + منع تعديل `locked` + منع `DELETE`. (8) عقد SQL + توافق عكسي + `npm test`. (9) `8/8` سياسات RLS؛ `0` مساس بـ `001–021`. (10) `npm test`. (11) تراجع غير هدّام. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** SQL `Migration 022` + RPC `approve_stock_audit_quantities_atomic(p_project_id, p_session_id, p_expected_review_version, p_approver_user_id)` | مخرجات: `{ok, session_id, adjusted_lines, journal_batch_id: null, financial_posting_status}`؛ لا تُرجع `total_loss_lyd` أو `total_gain_lyd` ولا تنشئ قيداً | أخطاء/فشل: `FORBIDDEN_AUDIT_APPROVE`, `AUDIT_NOT_IN_REVIEW`, `MAKER_CHECKER_VIOLATION`, `AUDIT_INCOMPLETE_UNCOUNTED_LINES`, `AUDIT_PENDING_RECOUNT`, `STALE_AUDIT_SNAPSHOT`, `NEGATIVE_STOCK_ON_AUDIT`, `AUDIT_APPROVAL_MUST_USE_RPC`, `AUDIT_SESSION_KEYS_IMMUTABLE`. 

  $$
  تحديث v2.7: التحقق المسبق من حسابات COA النظامية عبر `_resolve_system_coa_account` قبل أي تعديل + ترتيب الأقفال الموحد `L1→L6` لمنع Deadlock + التقييم المالي معلّق على `DEC-04` و`DEC-09`
  $$

  .

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 93` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: معلّق: `DEC-05` (+ `DEC-04` للتقييم)).

#### 28. `STEP 94` — `src/core/stock-audit.js`

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) تنفيذ دورة الجرد الـ 12 وحساب `physical_variance` و`recount_required` و`409 STALE_AUDIT_SNAPSHOT` والقيد المتوازن. (2) `STEP 83C`, `93`. (3) `src/core/inventory.js:451, 1104`. (4) إنشاء `src/core/stock-audit.js`, `tests/stock_audit.test.js`; تعديل `package.json`. (5) `createAuditSession`, `recordAuditCount`, `finalizeAuditReview`, `approveAuditSession`. (6) قفل المخزن وفحص `stock_revision` + `audit_adj:*`. (7) `Maker-Checker` + قفل نهائي `locked`. (8) اختبارات وحدة شاملة (مواد+متغيرات، عد أعمى، باركود مكرر، حركة بيع/شراء/هدر/مرتجع/تحويل بعد المراجعة → `409 STALE_AUDIT_SNAPSHOT`). (9) `0` تسوية مكررة؛ `100%` رفض `409` للقديم. (10) `npm test`. (11) `.remediation_backups/step94/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `src/core/stock-audit.js`: `createAuditSnapshot`, `recordCountLine`, `reconcileDeltasSinceSnapshot`, `prepareReviewSummary` | مخرجات: `{lines[], uncountedCount, recountCount, totalLossLYD, totalGainLYD, reviewStockRevision}` | أخطاء/فشل: `ERR_NEGATIVE_COUNT`, `ERR_LOCKED_SESSION`, `ERR_STALE_SNAPSHOT`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 94` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: معلّق: `DEC-05` (+ `DEC-04` للتقييم)).

#### 29. `STEP 95` — API `/api/stock-audits*` والتزامن

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) تعريض مسارات الجرد محمية بـ `audit.count`/`audit.approve` و`assertMakerChecker`. (2) `STEP 80A`, `94`. (3) `server/index.js:1665`. (4) `server/index.js`, `tests/stock_audit.test.js`. (5) `GET/POST /api/stock-audits`, `/count`, `/review`, `/approve`. (6) `withTenantMutation` + فحص `expectedReviewVersion`. (7) `staff` يعدّ (`200`) ويُرفض في الاعتماد (`403`)؛ `admin`=`403`؛ منع اعتماد العادّ. (8) HTTP: بيع/شراء/هدر/مرتجع متزامن مع الجرد + اعتماد مزدوج + عزل Tenant A/B + `npm test` (مع تصريح أن PG الحي يُختبر في `test:supabase-live`). (9) حركة تسوية واحدة فقط؛ `100%` عزل. (10) `npm test`. (11) `.remediation_backups/step95/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `POST /api/stock-audits`, `PUT /api/stock-audits/:id/lines/:lineId` (`{countedQty, recountRequested, idempotencyKey}`), `POST /api/stock-audits/:id/submit-review`, `POST /api/stock-audits/:id/approve` (`{expectedReviewVersion}`) | أخطاء/فشل: `409 STALE_AUDIT_SNAPSHOT`, `403 MAKER_CHECKER_VIOLATION`, `422 AUDIT_INCOMPLETE_UNCOUNTED_LINES`, `422 AUDIT_PENDING_RECOUNT`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 95` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: معلّق: `DEC-05` (+ `DEC-04` للتقييم)).

#### 30. `STEP 96` — UI — شاشة الجرد المخزني

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) واجهة جلسات الجرد للمواد والمتغيرات (باركود + عد أعمى + مراجعة + اعتماد + تقرير مقفل). (2) `STEP 95`. (3) `frontend/index.html` (`viewOps -> inventory`). (4) `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/stock_audit.test.js`. (5) معالج الجلسة + عد سريع بالباركود + إبراز غير المعدود + طباعة ورقة العد والتقرير. (6) ربط `/api/stock-audits*`. (7) إخفاء رصيد النظام في العد الأعمى + زر الاعتماد للمخوّل فقط. (8) `build:standalone` + `SHA-256` + `npm test`. (9) تطابق بايت-لبايت. (10) `npm test`. (11) `.remediation_backups/step96/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** UI شاشة الجرد المخزني (قراءة باركود + عدّ فعلي + إعادة عد + شاشة مراجعة الفروقات + زر إعادة تحديث اللقطة عند `409 STALE_AUDIT_SNAPSHOT`) | أخطاء/فشل: فصل زر الاعتماد (`audit.approve`) عن شاشة العد (`audit.count`).

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 96` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: معلّق: `DEC-05` (+ `DEC-04` للتقييم)).

#### 31. `STEP 97A` — Core+API — بطاقة المتغير ودورة الحجز الـ 6 والراكد/اليتيم

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) تنفيذ `sellableOnHand`/`inactiveOnHand`/`totalOnHand` ومنع تعطيل متغير بحجز نشط (`409`) ودورة الحجز الـ 6 وكشف المقاسات اليتيمة الراكدة. (2) `STEP 84B`, `95`. (3) `src/core/inventory.js:549, 1054-1142`, `server/index.js:1449`. (4) `src/core/inventory.js`, `server/index.js`, `tests/variants_lifecycle.test.js`, `package.json`. (5) `computeVariantReservations`, `getStagnantItems`, `getItemMovementCard`, `/api/inventory/card`, `/stagnant`. (6) منع الحجز/الخصم/التحرير المكرر. (7) `inventory.view`/`adjust`. (8) اختبارات HTTP: إنشاء/تعديل/إلغاء/تسليم/مرتجع/تعطيل متغير برصيد وبحجز (`409`) وإعادة تفعيل. (9) `totalOnHand === sellableOnHand + inactiveOnHand` `100%`. (10) `npm test`. (11) `.remediation_backups/step97a/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `PATCH /api/variants/:id/status` (رفض التعطيل إذا `qty_on_hand > 0` أو `qty_reserved > 0`), `POST /api/variants/reserve`, `POST /api/variants/release`, `GET /api/variants/health` (الراكد/اليتيم) | أخطاء/فشل: `409 VARIANT_HAS_ACTIVE_STOCK`, `409 OUT_OF_STOCK_LAST_UNIT`, `409 DUPLICATE_RESERVATION_KEY`. 

  $$
  تحديث v2.7: استيفاء معايير القبول الـ 14 الكاملة للملابس والأحذية والحقائب والمتغيرات في القسم 13 (SKU/Barcode/صور/مخازن متعددة/عدم اختلاط مخزون الأب) + اختبارات التزامن `T-CONC-01..04`
  $$

  .

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 97A` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 32. `STEP 97B` — UI — بطاقة المتغير و`variantMovements` ومصفوفة المقاسات

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) عرض بطاقة المنتج والمتغير وحركاته ومصفوفة المقاسات والراكد وزر مسودة الشراء. (2) `STEP 97A`. (3) `frontend/index.html:2920-2985`. (4) `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/variants_lifecycle.test.js`. (5) ربط `/api/inventory/card`, `/stagnant`, `/api/variants/movements`. (6) ترقيم + فلاتر. (7) `inventory.view`. (8) `build:standalone` + `SHA-256` + `npm test`. (9) تطابق بايت-لبايت. (10) `npm test`. (11) `.remediation_backups/step97b/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** UI بطاقة المتغير ومصفوفة المقاسات/الألوان وسجل `variantMovements` | أخطاء/فشل: منع الحجز المزدوج من الواجهة وإظهار المتاح الفعلي (`qty_on_hand - qty_reserved`). 

  $$
  تحديث v2.7: استيفاء معايير القبول الـ 14 الكاملة للملابس والأحذية والحقائب والمتغيرات في القسم 13 (SKU/Barcode/صور/مخازن متعددة/عدم اختلاط مخزون الأب) + اختبارات التزامن `T-CONC-01..04`
  $$

  .

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 97B` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 33. `STEP 98` — `src/core/barcode.js` — `Code128` + `QR` SVG نقي وموحّد (منتجات، فواتير، متجر، صيانة، مواعيد، شحن، واتساب)

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) مولّد باركود `Code128` و`QR` (`ISO/IEC 18004`) بصيغة SVG نقية بلا أي تبعيات خارجية + قوالب ملصقات ملابس/أحذية/حقائب (`Code128` أو `Code128 + QR`) + باركود و`QR` الفاتورة + محرك `QR` موحّد لرابط المتجر (`/store/:slug`)، حجز المواعيد العام، تذاكر الصيانة والضمان، ملصقات الشحن والتوصيل، ورابط واتساب السريع. (2) `STEP 80A`. (3) `src/core/inventory.js` (`sku`/`barcode`) و`server/index.js`. (4) إنشاء `src/core/barcode.js`, `tests/barcode_docs.test.js`; تعديل `server/index.js`, `package.json`. (5) `encodeCode128`, `renderBarcodeSvg`, `generateCode128Svg`, `validateEan13`, `encodeQrMatrix`, `renderQrSvg`, `generateQrSvg`, `buildInvoiceQrPayload`, `buildInvoiceCodesBundle`, `buildEntityQrBundle`, `buildVariantLabelHtml`. (6) حساب Checksum قياسي (`Modulo 103` لـ `Code128` وتصحيح خطأ `Reed-Solomon` لـ `QR`) + تهريب HTML (`escapeHtml`). (7) حماية XSS + عزل المستأجرين + حظر `admin` (`403`) بدون إضافة صلاحيات خارج الـ 43 صلاحية. (8) اختبار ترميز `Code128`/`EAN-13`/`QR` وحقن `<script>` والبحث الموحّد بالسكانر (صنف/متغير/فاتورة/طلبية/صيانة) ورموز الفاتورة والمتجر + `npm test`. (9) `0` تبعيات؛ `0` XSS. (10) `npm test`. (11) `.remediation_backups/step98/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `src/core/barcode.js`: `generateCode128Svg(code)`, `generateQrSvg(text)`, `validateEan13(code)`, `buildInvoiceCodesBundle(invoice, opts)`, `buildEntityQrBundle(type, payload)` | المسارات: `POST /api/barcodes/generate`, `GET /api/barcodes/lookup?code=` (صنف/متغير/فاتورة/طلبية/صيانة), `GET /api/invoices/:id/codes`, `GET /api/qr/entity?type=&id=` (store/product/invoice/order/repair/booking/whatsapp) | مخرجات: `{svg, qrSvg, code, targetType, target}` | أخطاء/فشل: `400 INVALID_BARCODE_CHARS`, `400 INVALID_QR_PAYLOAD`, `409 BARCODE_ALREADY_EXISTS`, `404 BARCODE_NOT_FOUND`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 98` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 34. `STEP 99` — UI — طباعة ملصقات الباركود و`QR` (المنتجات، الفواتير، المتجر، التذاكر، التوصيل)

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) نافذة `#barcodePrintModal` بمقاسات `40×25mm`/`50×30mm`/`A4` مع مفتاح تفعيل **`Code128` فقط** أو **`Code128 + QR` معاً** على الملصق + دمج **باركود و`QR` الفاتورة** تلقائياً في قوالب الطباعة + بطاقة طباعة/تنزيل **`QR` المتجر الإلكتروني ورابط الحجز العام وواتساب** + دعم `QR` تذاكر الصيانة وملصقات الشحن. (2) `STEP 98`. (3) `frontend/index.html` (المنتجات والمتغيرات والفواتير والمتجر). (4) `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/barcode_docs.test.js`. (5) معاينة حية ونسخ ومفاتيح (الاسم/اللون/المقاس/الخامة/SKU/السعر/QR) + زر طباعة/تنزيل `QR` المتجر وربط المسح السريع `GET /api/barcodes/lookup`. (6) `@media print` قياسي. (7) عدم الادعاء بطابعة عتادية محددة. (8) `build:standalone` + `SHA-256` + `npm test`. (9) تطابق بايت-لبايت. (10) `npm test`. (11) `.remediation_backups/step99/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** UI `#barcodePrintModal` (مقاسات `40×25mm` و`50×30mm` و`A4` مع خيار `QR` وتعقيم `escapeHtml` للاسم والسعر) + دمج باركود/`QR` في طباعة الفواتير + نافذة/بطاقة `QR` المتجر | أخطاء/فشل: منع الطباعة لرمز فارغ أو غير صالح.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 99` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 35. `STEP 100` — UI — مركز المستندات الموحد A4/80mm

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) توحيد معاينة وطباعة الفواتير والإيصالات والكشوف (`A4` و`80mm/58mm`). (2) `STEP 86`, `88`, `90`, `99`. (3) `frontend/index.html:3393,5083,5548,6699,6964`. (4) `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/barcode_docs.test.js`. (5) `#docPreviewModal` لـ 5 أنواع مستندات بشعار المتجر وتوقيت الإنشاء. (6) إجراءات طباعة وواتساب ومرتجع. (7) تهريب HTML كامل. (8) `build:standalone` + `SHA-256` + `npm test`. (9) تطابق بايت-لبايت. (10) `npm test`. (11) `.remediation_backups/step100/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** UI مركز المستندات الموحد (`renderDocumentHtml({type, id, paper:'a4'|'80mm'})`) مع تعقيم كامل ضد Stored XSS ودعم RTL | أخطاء/فشل: `400 INVALID_PAPER_SIZE`, `404 DOCUMENT_NOT_FOUND`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 100` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 36. `STEP 101` — Design Only — POS و`023`

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) اعتماد تصميم POS ودورة الوردية الكاملة والذرية ومخطط `023`. (2) `STEP 84B`, `100`, `DEC-06`. (3) `frontend/index.html:805-835`. (4) إنشاء `docs/PRO_POS_DESIGN_SPEC.md` فقط. (5) توثيق القسم 6.5 و7. (6) صفر كود/SQL. (7) لا تعديل. (8) `npm test` ثابت. (9) موافقة المالك. (10) `npm test`. (11) حذف الوثيقة. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** Design Spec لـ POS و`Migration 023` (تطابق المخزن والفرع، ملكية الوردية والسلال المعلقة، فصل `pos.sell`/`pos.discount`/`pos.exchange`/`pos.shift.*`، منع `Offline POS` — `DEC-06`) | أخطاء/فشل: أي تصميم يفتقر لـ `Idempotency-Key` أو يسمح بخصم غير مفحوص خادمياً.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 101` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: معلّق: `DEC-06`).

#### 37. `STEP 102` — `Migration 023` + Storage

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) تنفيذ SQL القسم 6.5 (`pos_shifts`, `pos_shift_cash_events`, `pos_held_carts`, 12 سياسة RLS). (2) `STEP 101`. (3) `021`, `server/storage.js`. (4) `023_pos_shifts_and_held_carts.sql`, `server/storage.js`, `src/core/migration.js`, `scripts/live-diagnostics.js`, `tests/atomic_persistence.test.js`. (5) SQL القسم 6.5 + `EXPECTED_MIGRATIONS` (`001–023`). (6) قيد `uq_pos_shifts_one_open_per_user`. (7) `REVOKE anon` + حصر تعديل الوردية بـ RPC. (8) عقد SQL + توافق عكسي + `npm test`. (9) `12/12` سياسة RLS؛ `0` مساس بـ `001–022`. (10) `npm test`. (11) تراجع غير هدّام. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** SQL `Migration 023` (`pos_shifts` مع `fk_pos_shifts_wh_same_branch`, `pos_shift_cash_events`, `pos_held_carts` مع `ON DELETE RESTRICT` + 12 سياسة RLS) | أخطاء/فشل: `23503` (مخزن لا يتبع الفرع), `23505` (`uq_pos_shifts_one_open_per_user`), `42501` (`opened_by <> auth.uid()` أو تعديل سلة الغير). 

  $$
  تحديث v2.7: `fk_held_carts_customer (project_id, customer_id)` + `fk_held_carts_shift_same_branch (project_id, branch_id, shift_id)` + `REVOKE FROM PUBLIC`
  $$

  .

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 102` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: معلّق: `DEC-06`).

#### 38. `STEP 103` — Core — دورة الوردية الكاملة والسلال المعلقة `src/core/pos.js`

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) تنفيذ `openPosShift`, `recordShiftCashIO`, `closePosShift`, `reopenPosShift`, `holdPosCart`, `resumePosCart`. (2) `STEP 102`. (3) `src/core/treasury.js`, `src/core/finance.js`. (4) إنشاء `src/core/pos.js`, `tests/pos_shifts.test.js`; تعديل `package.json`. (5) مطابقة `expectedCashLYD` بدقة `0.001 د.ل` + منع فتح ورديتين + سبب إلزامي لإعادة الفتح دون مسح الإغلاق الأول. (6) `money.js` + `auditLog`. (7) `Idempotency-Key` للسحب/الإيداع. (8) اختبارات وحدة لدورة الوردية الـ 5 + `npm test`. (9) فارق `0.000 د.ل`. (10) `npm test`. (11) `.remediation_backups/step103/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `src/core/pos.js`: `openShift`, `recordShiftCashEvent`, `closeShift`, `holdCart`, `resumeHeldCart` | مخرجات: `{shift, expectedCashLYD, varianceLYD}` | أخطاء/فشل: `ERR_SHIFT_ALREADY_OPEN`, `ERR_WAREHOUSE_BRANCH_MISMATCH`, `ERR_FORBIDDEN_CLOSE_OTHER_SHIFT`, `ERR_HELD_CART_OWNERSHIP`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 103` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: معلّق: `DEC-06`).

#### 39. `STEP 104` — Core+API — `posCheckout`, `posExchange` All-or-Nothing و`/api/pos/*`

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) تنفيذ البيع السريع والاستبدال الذري محمياً بصلاحيات POS الثماني و`Idempotency-Key`. (2) `STEP 80B`, `83C`, `84B`, `103`. (3) `server/index.js`, `src/core/orders.js`, `src/core/coa.js`. (4) `src/core/pos.js`, `server/index.js`, `tests/pos_shifts.test.js`. (5) مسارات `/api/pos/shifts/*`, `/hold*`, `/checkout`, `/exchange`؛ ذرية كاملة (تراجع عند أي فشل جزئي)؛ قيد مزدوج متوازن؛ تحديث `warehouse_stock_balances` و`stock_revision`. (6) `deepClone` rollback محلياً + معاملة PG سحابياً. (7) فرض `pos.shift.open/close/cash_io/reopen`, `pos.sell`, `pos.discount`, `pos.discount_max_pct`, `pos.exchange`. (8) HTTP: دفع مختلط، بيع آجل، حقن فشل دفع بعد الفاتورة (`0` أثر متبقٍ)، إعادة إرسال بـ `Idempotency-Key` (`0` تكرار)، سباق آخر قطعة (`1×200` + `1×409`)، استبدال مقاس `M→L` بفرق سعر، و`403` لتجاوز الخصم. (9) `0` فاتورة يتيمة؛ `0` تكرار؛ `100%` دقة `403/409`. (10) `npm test`. (11) `.remediation_backups/step104/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `POST /api/pos/shifts/open`, `POST /api/pos/shifts/:id/cash-event`, `POST /api/pos/shifts/:id/close`, `POST /api/pos/checkout` (`{shiftId, lines[], payments[], discountPct, idempotencyKey}`), `POST /api/pos/exchange` | مخرجات: `{order, invoice, movements[], journalBatchId, receipt}` | أخطاء/فشل: `409 NO_OPEN_SHIFT`, `409 OUT_OF_STOCK`, `403 DISCOUNT_EXCEEDS_MAX_PCT`, `400 PAYMENT_SUM_MISMATCH`, `409 DUPLICATE_IDEMPOTENCY_KEY`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 104` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: معلّق: `DEC-06`).

#### 40. `STEP 105` — UI — شاشة POS وإدارة الوردية

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) بناء شاشة الكاشير ونافذة الخصم والورديات وربط الطباعة الحرارية بـ `#docPreviewModal`. (2) `STEP 100`, `104`. (3) `frontend/index.html:805-835, 1322-1365`. (4) `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/pos_shifts.test.js`. (5) اختصارات `F2/F3/F4/F8/F9/F10`، اختيار متغير، خصم 3 صيغ مع سبب، حفظ `Idempotency-Key` في `sessionStorage` عند انقطاع الشبكة، وإدارة الوردية. (6) احترام الثيمات الـ 3. (7) عكس صلاحيات POS الثماني. (8) `build:standalone` + `SHA-256` + `npm test`. (9) تطابق بايت-لبايت؛ ≤ 3 خطوات للبيع. (10) `npm test`. (11) `.remediation_backups/step105/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** UI شاشة POS الكاشير + إدارة الوردية + السلال المعلقة + الدفع المقسّم + إعادة المحاولة الآمنة عبر `Idempotency-Key` عند انقطاع الشبكة | أخطاء/فشل: منع البيع دون وردية مفتوحة وإخفاء أزرار الخصم/الاستبدال/إغلاق وردية الغير حسب الصلاحية.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 105` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: معلّق: `DEC-06`).

#### 41. `STEP 106` — Verification Gate — القطاعات الـ 3 + اختبارات التزامن الحقيقية لـ PG + E2E

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) اختبارات قبول كاملة للملابس (3 محاور) والأحذية (مقاسات `36–46` + يتيم + استبدال) والحقائب (خامات بتكاليف مختلفة) + إضافة اختبارات التزامن متعدد الاتصالات في `live_supabase_integration.test.js` وتحديث `browser_e2e.py`. (2) `STEP 105`. (3) `tests/pro_variants.test.js`, `tests/live_supabase_integration.test.js`, `tests/browser_e2e.py`. (4) إنشاء `tests/pro_variants_all_sectors.test.js` وتحديث `live_supabase_integration.test.js` و`browser_e2e.py` و`package.json`. (5) كتابة السيناريوهات الـ 9 للتزامن والأمان (القسم 12). (6) اتصالات PG متوازية حقيقية في `test:supabase-live`. (7) لا ادعاء بنجاح حي داخل العزل. (8) `npm test` + `python3 -m py_compile tests/browser_e2e.py`. (9) `100%` نجاح محلي + جاهزية `test:supabase-live` و`test:e2e` لجهاز المالك. (10) `npm test`. (11) `.remediation_backups/step106/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** بوابة تحقق شاملة (القطاعات الـ 3: ملابس/أحذية/حقائب + اختبارات التزامن الـ 12 على PostgreSQL حي + `test:rls-live` + E2E) | مخرجات: تقرير تحقق موثق بأدلة حية | أخطاء/فشل: أي فشل تزامن أو RLS يوقف الانتقال إلى `STEP 107`. 

  $$
  تحديث v2.7: استيفاء معايير القبول الـ 14 الكاملة للملابس والأحذية والحقائب والمتغيرات في القسم 13 (SKU/Barcode/صور/مخازن متعددة/عدم اختلاط مخزون الأب) + اختبارات التزامن `T-CONC-01..04`
  $$

  .

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 106` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 42. `STEP 107` — UI — البحث `Ctrl+K` + مركز التنبيهات + الجوال

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) ترقية `globalSearchInput` للبحث بالـ SKU/Barcode/عملاء/موردين/توصيل وفتح السجل + `#notifCenterDrawer` + مبدّل الفترة للجوال. (2) `STEP 91B`, `97B`, `105`. (3) `frontend/index.html:897, 4455-4469`. (4) `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/platform.test.js`. (5) `Ctrl+K`، فتح السجل الدقيق، جرس التنبيهات، الإجراءات السريعة، ومبدّل الفترة للجوال. (6) احترام `44px` وWCAG AA. (7) فلترة التنبيهات حسب صلاحية المستخدم. (8) `build:standalone` + `SHA-256` + `npm test`. (9) تطابق بايت-لبايت. (10) `npm test`. (11) `.remediation_backups/step107/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `GET /api/search?q=&limit=20` (مصفّى حسب صلاحيات الدور) + UI `Ctrl+K` ومركز التنبيهات والتجاوب على الجوال | أخطاء/فشل: `400 QUERY_TOO_SHORT`, `429 RATE_LIMITED` (عدم تسريب فواتير/مالية لـ `staff`).

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 107` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 43. `STEP 108` — Core+API — `advisor-queries.js` للأسئلة الـ 6

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) محللات حتمية موثّقة المصدر للأسئلة الـ 6. (2) `STEP 91A`, `95`, `97A`. (3) `src/core/intelligence.js:183-282`, `server/ai-provider.js`. (4) إنشاء `src/core/advisor-queries.js`, `tests/advisor_queries.test.js`; تعديل `intelligence.js`, `ai-provider.js`, `package.json`. (5) 6 محللات تُرجع `{ period, filters, dataSource, verifiedFacts, interpretation }`. (6) تمرير `verifiedFacts` دون PII إلى `ai-provider.js`. (7) `reports.finance` للأسئلة المالية. (8) اختبار الـ 6 أسئلة ومطابقة أرقامها وحجب PII + `npm test`. (9) `6/6` موثّقة المصدر؛ `0` أرقام مخترعة. (10) `npm test`. (11) `.remediation_backups/step108/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** `src/core/advisor-queries.js` + `POST /api/advisor/query` (`{questionKey, from, to, branchId}`) للأسئلة الحتمية الـ 6 الموثقة المصدر | مخرجات: `{answer, metrics, sources[], scope}` | أخطاء/فشل: `403 FORBIDDEN_PERMISSION`, `400 UNKNOWN_QUESTION_KEY`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 108` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 44. `STEP 109` — UI — بطاقة المستشار الموثّق

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) عرض الأسئلة الـ 6 الجاهزة وشارة الفترة/المصدر والفصل البصري ورابط التقرير. (2) `STEP 108`. (3) `frontend/index.html` (بطاقة المستشار). (4) `frontend/index.html`, `dist/mashroui-min-beiti-v2.html`, `tests/advisor_queries.test.js`. (5) أزرار الأسئلة الـ 6 وشارة المصدر وزر فتح التقرير. (6) توكنز الثيمات. (7) إخفاء الأسئلة المالية عن غير المخوّل. (8) `build:standalone` + `SHA-256` + `npm test`. (9) تطابق بايت-لبايت. (10) `npm test`. (11) `.remediation_backups/step109/`. (12) `STOP`. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** UI بطاقة المستشار الموثّق مع الأسئلة الـ 6 الجاهزة وشارة الفترة والمصدر | أخطاء/فشل: إخفاء المؤشرات المالية الحساسة عن غير حاملي `reports.finance`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 109` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: قرارات معتمدة).

#### 45. `STEP 110` — Final Release Gate — `001–023`

* **العناصر (1)–(12) والاعتماديات والعقد البرمجي:** (1) تحديث `release-gate.js`, `live-diagnostics.js`, `STEP_BY_STEP_LAUNCH_GUIDE.md`, `RELEASE_GATE_REPORT.md` لـ `001–023`. (2) `STEP 77`–`109`. (3) `scripts/release-gate.js`, `scripts/live-diagnostics.js`. (4) الملفات الأربعة. (5) التحقق من `001–023` + إرفاق أوامر Windows CMD للتحقق الحي النهائي. (6) فصل صارم بين المحلي والحي. (7) عدم إصدار `GO` في العزل. (8) `build:standalone` + `npm test` + `release:gate`. (9) `100% PASS` محلياً + قرار صادق `PENDING LIVE VERIFICATION` حتى تنفيذ البوابة الحية على جهاز المالك (`GO`). (10) `npm test`. (11) `.remediation_backups/step110/`. (12) `STOP` نهائي. **(13) العقد البرمجي الدقيق (API/RPC/Inputs/Outputs/Errors):** بوابة الإطلاق النهائية `scripts/release-gate.js` (`001–023`): تشغيل `npm test`, `npm run build`, `diagnose:live`, `test:supabase-live` (شاملاً Idempotency لمرتين), `test:rls-live`, ومطابقة `SHA-256` بين `frontend/index.html` و`dist/mashroui-min-beiti-v2.html` | أخطاء/فشل: `EXIT 1` عند أي فشل أو بقاء سياسة `FOR ALL` أو عدم تطابق `dist`.

* **(13) عقد التوقف والاعتماد (`STOP Contract`):** بعد تنفيذ `STEP 110` وتشغيل اختبارات ما بعد التنفيذ، تُعرَض نتائج الاختبارات (مع فصل المحلي عن الحي) والفروقات (`diff`) على صاحب المشروع، ويتوقف التنفيذ تماماً حتى صدور موافقة صريحة قبل الخطوة التالية (القرار الحاكم: معلّق: `DEC-01`).

## 17. مصفوفة الاختبارات الشاملة (فصل صارم بين المستويات التسعة والحالات الفعلية)

> **قاعدة الصدق الإلزامية:** لا يُوسَم أي اختبار بـ `PASSED` ما لم يكن قد شُغّل فعلياً وأنتج دليلاً قابلاً للتحقق. جميع اختبارات `PostgreSQL` و`RLS` و`Multi-tenant` و`Concurrency` و`Live Supabase` لـ `019`–`023` تحمل الحالة **`NOT RUN`** أو **`BLOCKED`** لأن الترحيلات لم تُطبَّق بعد.

| Test ID | العيب / المتطلب | المستوى | الهدف | الإعداد وخطوات التنفيذ | النتيجة المتوقعة | النتيجة الفعلية والدليل | الحالة | 
| ----- | ----- | ----- | ----- | ----- | ----- | ----- | ----- | 
| `T-BASE-01` | خط الأساس `STEP 76` | `Unit` + `Integration` (محلي/Mock) | إثبات سلامة الحزمة الحالية | تشغيل `npm test` على نسخة قراءة فقط من `STEP 76` | نجاح 109 اختبار محلي دون فشل | `109/109 PASS` (لا يُثبت RLS أو Supabase الحي) | **`PASSED`** | 
| `T-BASE-02` | تطابق البناء `dist` | `Static analysis` | مطابقة `frontend/index.html` و`dist/mashroui-min-beiti-v2.html` | حساب `SHA-256` للملفين | بصمة وحجم متطابقان | `554,785 bytes`, `sha256=b30ae3b5...` | **`PASSED`** | 
| `T-DOC-01` | `DEF-01`, `DEF-08` | `Static analysis` | اتساق عدّ الصلاحيات (`43`) والخطوات (`45`) وفحص الاعتماديات | فحص آلي لوثيقة `v2.9` | 43 صلاحية و45 خطوة؛ لا دورات ولا مراجع أمامية | تم التحقق يدوياً من العددين فقط؛ فحص DAG الآلي لم يُنفّذ | **`NOT RUN`** | 
| `T-RBAC-01..20` | `DEF-01` (43 صلاحية × 4 أدوار + `platform_admin`) | `Unit` + `Integration` + `RLS` | إثبات تطبيق كل صلاحية من الـ 43 و`pos.discount_max_pct` وعزل `platform_admin` | مصفوفة استدعاءات HTTP وSQL بـ JWT حقيقي لكل دور (`owner`, `manager`, `accountant`, `staff`, `platform_admin`) | سماح للمخول ورفض `403`/`42501` لغير المخول | لم يُنفَّذ (`019` لم يُطبَّق) | **`NOT RUN`** | 
| `T-FN-01` | `DEF-02` (`EXECUTE PUBLIC`) | `PostgreSQL` / `RLS` | إثبات فشل `anon` في استدعاء أي دالة في `019`–`023` | الاتصال بدور `anon` واستدعاء `has_project_permission`, `_has_project_permission_for_user`, `approve_stock_audit_quantities_atomic`, `bump_wh_rev_on_ins`, `bump_wh_rev_on_del`, `bump_wh_rev_on_upd` | رفض جميعها برمز `42501 permission denied` | لم يُنفَّذ | **`NOT RUN`** | 
| `T-FN-02` | `DEF-02` (منع فحص صلاحيات الغير) | `PostgreSQL` / `Multi-tenant` | إثبات استحالة استعلام `authenticated` عن صلاحيات مستخدم آخر | محاولة استدعاء `has_project_permission(proj, perm, other_uid)` و`_has_project_permission_for_user(...)` بدور `authenticated` | الأولى `42883 undefined_function` (معاملان فقط)، الثانية `42501 permission denied` | لم يُنفَّذ | **`NOT RUN`** | 
| `T-FN-03` | `DEF-02` (عمل RLS مع الدالة المصححة) | `RLS` | إثبات استمرار عمل جميع سياسات RLS بعد `REVOKE FROM PUBLIC` | قراءة `orders` و`inventory_items` بدور `staff` مخوّل | إرجاع صفوف مشروعه فقط وعزل المشاريع الأخرى | لم يُنفَّذ | **`NOT RUN`** | 
| `T-FN-04` | `DEF-02` (عدم منح `service_role` صلاحيات زائدة) | `PostgreSQL` | إثبات أن دوال المشغلات `bump_wh_rev_on_ins/del/upd` مسحوبة من `service_role` | فحص `information_schema.routine_privileges` و`has_function_privilege('service_role', ...)` | `FALSE` لكل دوال المشغلات الداخلية | لم يُنفَّذ | **`NOT RUN`** | 
| `T-REV-01..09` | `DEF-03` (`stock_revision` بدون GUC) | `PostgreSQL` / `RLS` | (1) تعديل `stock_revision` من `owner`، (2) تزوير GUC، (3) محاولة استدعاء Trigger functions مباشرة، (4) تعديل الرصيد مباشرة، (5) نقل `warehouse_id` من A→B، (6) تغيير `id`، (7) تحديث متعدد الصفوف، (8) revision لكل حركة جرد، (9) `ROLLBACK` | تنفيذ الاستعلامات المحددة بدور `authenticated` و`service_role` | رفض (1)–(4) حسب ACL/حدود Trigger؛ (5) يرفع A وB؛ (6) يرفض بـ `WSB_ID_IMMUTABLE`؛ (7) يرفع كل مخزن متأثر مرة لكل statement؛ (8) يسجل القيمة الفعلية؛ (9) يعيد العدّاد | لم يُنفَّذ | **`NOT RUN`** | 
| `T-COA-01..06` | `DEF-04` (حسابات COA قبل التقييم والترحيل المالي للجرد) | `PostgreSQL` | اختبار 6 حالات: مشروع جديد بلا بذور، مشروع مكتمل، حساب مفقود، حساب معطل، حساب من مشروع آخر، حساب بطبيعة خاطئة | استدعاء `_resolve_system_coa_account`/`seed_default_coa_for_project` على كل حالة؛ لا تستدعِ اعتماد الكميات لاختبار COA لأنه لا ينشئ قيداً مالياً | نجاح الحسابات النظامية العشرة المكتملة فقط؛ فشل حالات الحساب المفقود/المعطل/المشروع الآخر/النوع الخاطئ بأكواد `COA_*` قبل أي قيد مالي | لم يُنفَّذ | **`NOT RUN`** | 
| `T-CONC-01` | `DEF-05` (حركة مخزون مقابل اعتماد جرد) | `Concurrency` (اتصالان PG) | إثبات عدم حدوث `Deadlock` عند تزامن بيع/تعديل مع `approve_stock_audit_quantities_atomic` | اتصال A يبدأ `POS Sale` (يقفل L2 `warehouses` ثم L3 `wsb`) واتصال B يستدعي `approve_stock_audit_quantities_atomic` | صفر `40P01`؛ أحدهما يلتزم والآخر يرفض بـ `STALE_AUDIT_SNAPSHOT` دون تعليق | لم يُنفَّذ | **`NOT RUN`** | 
| `T-CONC-02` | `DEF-05` (نقل مخزون مقابل بيع) | `Concurrency` (اتصالان PG) | تزامن `stock_transfers` (`A→B`) مع `POS Sale` على مخزن A | اتصالان متوازيان يلتزمان بترتيب L1→L6 | صفر `40P01` ورصيد نهائي دقيق بلا سالب | لم يُنفَّذ | **`NOT RUN`** | 
| `T-CONC-03` | `DEF-05` (استلام مشتريات مقابل تعديل مخزون) | `Concurrency` (اتصالان PG) | تزامن `purchase_in` مع `adjustment` على نفس المخزن والصنف | اتصالان متوازيان بترتيب L1→L6 | صفر `40P01` وحركتان موثقتان ورصيد دقيق | لم يُنفَّذ | **`NOT RUN`** | 
| `T-CONC-04` | `DEF-05` (عمليتا نقل متعاكستان `A→B` و`B→A`) | `Concurrency` (اتصالان PG) | إثبات منع `Deadlock` عبر قفل المخزنين بترتيب `ORDER BY id ASC` | اتصال A ينقل `A→B` واتصال B ينقل `B→A` في نفس اللحظة | صفر `40P01` وإتمام العمليتين بسلام | لم يُنفَّذ | **`NOT RUN`** | 
| `T-TENANT-01..05` | `DEF-06`, `NEW-01`, `NEW-02` | `Multi-tenant security` / `PostgreSQL` | (1) ربط `pos_held_carts` بعميل من مشروع آخر، (2) ربط سلة بوردية فرع آخر، (3) نقل ملكية سجل لمشروع آخر، (4) إحالة عميل من مشروع آخر، (5) متغير لمنتج من مشروع آخر | محاولة `INSERT`/`UPDATE` عبر مشروعين A وB | رفض جميعها بـ `23503` / `CROSS_TENANT_*` / `42501` | لم يُنفَّذ | **`NOT RUN`** | 
| `T-VAL-01..04` | `DEF-07` (تقييم الجرد و`WAC` وعدم الازدواجية) | `Unit` + `PostgreSQL` | (1) فائض، (2) عجز، (3) صفر فرق، (4) عدم ازدواجية قيمة المخزون بين المنتج الأب والمتغيرات | تشغيل دوال التقييم + فحص الميزانية | توازن القيد وعدم ازدواجية الاحتساب | محجوب على `DEC-04` و`DEC-09` | **`BLOCKED`** | 
| `T-VAR-01..06` | `DEF-09`, `NEW-03` (ملابس/أحذية/حقائب) | `Integration` + `PostgreSQL` + `E2E` | دورة كاملة: إنشاء (لون×مقاس/أحذية/حقائب) → `SKU`/`Barcode` فريد → صور → مخزنين → بيع POS → مرتجع واستبدال → جرد → تقارير → منع تكرار المتغير → عدم اختلاط مخزون الأب | سيناريو تكاملي شامل للقطاعات الـ 3 | استيفاء جميع المعايير الـ 14 في القسم 13 | لم يُنفَّذ (`E2E_BROWSER_ENV_BLOCKED`) | **`NOT RUN`** | 
| `T-ACC-01..04` | `NEW-04` (حماية `journal_batches`) | `PostgreSQL` + `Concurrency` | (1) تعديل/حذف دفعة `posted`، (2) عكس مزدوج متوازي، (3) إضافة سطر بالتوازي مع الترحيل، (4) قيد غير متوازن | تنفيذ على PostgreSQL حي باتصالين | رفض التلاعب والعكس المزدوج والقيد غير المتوازن | لم يُنفَّذ | **`NOT RUN`** | 
| `T-TRF-02` | `NEW-05` (`stock_transfer_items`) | `PostgreSQL` | محاولة تعديل/حذف سطر تحويل بعد `completed` عبر `service_role` | `UPDATE`/`DELETE` على `stock_transfer_items` | رفض بـ `TRANSFER_ITEMS_IMMUTABLE_NON_DRAFT` | لم يُنفَّذ | **`NOT RUN`** | 
| `T-PRIV-01..05` | عيب #1 و#4 (صلاحيات الجدول والأعمدة) | `PostgreSQL` | إثبات أن `REVOKE` العمودي لم يُتجاوَز بصلاحية جدولية وأن `service_role` و`authenticated` لا يملكان `UPDATE` على `stock_revision` ولا `journal_batches` | فحص `has_table_privilege('authenticated','public.warehouses','UPDATE')`, `has_column_privilege('authenticated','public.warehouses','stock_revision','UPDATE')`, `has_column_privilege('authenticated','public.warehouses','name','UPDATE')`, `has_column_privilege('service_role','public.warehouses','stock_revision','UPDATE')`, و`has_table_privilege('service_role','public.journal_batches','UPDATE')` | `FALSE`, `FALSE`, `TRUE`, `FALSE`, `FALSE` على التوالي | لم يُنفَّذ | **`NOT RUN`** | 
| `T-REV-07` | عيب #1 (استحالة التزوير بـ `set_config`) | `PostgreSQL` | إثبات أن `set_config('app.*', '1', true)` لا يعطّل زيادة `stock_revision` | تشغيل `set_config` عشوائياً ثم تعديل `warehouse_stock_balances` | ارتفاع `stock_revision` بمقدار `+1` حتمياً عبر `FOR EACH STATEMENT` دون أي تأثر بـ GUC | لم يُنفَّذ | **`NOT RUN`** | 
| `T-COA-07..08` | عيب #5 (بذر COA الصارم `Fail-Loud`) | `PostgreSQL` | (7) وجود حساب مخصص بالكود `'1200'` بلا `system_role` ثم استدعاء `seed_default_coa_for_project`؛ (8) إعادة استدعاء البذر على مشروع مبذور بسلاسة | تنفيذ الدالة على الحالتين | (7) فشل صريح `COA_SEED_CONFLICT_CODE_TAKEN` دون تجاهل صامت؛ (8) نجاح موثق `{ok:true, verified_system_accounts:10}` | لم يُنفَّذ | **`NOT RUN`** | 
| `T-ACC-05` | عيب #3 (`NEW-04`: منع `draft → posted` المباشر) | `PostgreSQL` | محاولة `UPDATE journal_batches SET status='posted'` مباشرة بدور `authenticated` وبدور `service_role` | تنفيذ `UPDATE` المباشر ثم استدعاء `post_journal_batch_atomic` | رفض الـ `UPDATE` المباشر بـ `42501 permission denied` لكلا الدورين؛ ونجاح `post_journal_batch_atomic` فقط لفاعل يملك `journal.post` | لم يُنفَّذ | **`NOT RUN`** | 
| `T-LIVE-01` | `STEP 61` و`STEP 110` | `Live Supabase` | تشغيل `diagnose:live`, `test:supabase-live` (شاملاً Idempotency مرتين), `test:rls-live`, `test:ai-live` | تشغيل على Supabase حي ببيئة `.env` | نجاح جميع البوابات الحية | لم يُنفَّذ (بيئة معزولة) | **`BLOCKED`** | 

## 18. معايير القبول النهائية القابلة للقياس

1. **الصلاحيات وRLS:** `43/43` صلاحية بوليانية (+ `pos.discount_max_pct`) متطابقة بين الكود و`Migration 019` والاختبارات؛ `0` سياسات `FOR ALL` متبقية لبيانات المشاريع في `pg_policies`؛ `0` دوال حساسة تملك `EXECUTE` لـ `PUBLIC` أو `anon`.

2. **المخزون والتزامن:** `0` أخطاء `40P01` في اختبارات التزامن `T-CONC-01..04`؛ نجاح `T-REV-01..09`؛ تطبيق ترتيب الأقفال `L1→L6` في جميع العمليات الـ 7.

3. **المحاسبة والجرد:** نجاح `T-COA-01..08` لمسار COA المالي؛ نجاح `T-AUDIT-01..08` لمسار اعتماد الكميات؛ `0` قيود مالية تنشأ من اعتماد الكميات؛ `0` دفعات مرحّلة غير متوازنة؛ `Assets = Liabilities + Equity` بعد حسم سياسات التقييم.

4. **عزل المستأجرين والمتغيرات:** نجاح `T-TENANT-01..05` و`T-VAR-01..06` (استيفاء المعايير الـ 14 للملابس والحقائب والأحذية).

5. **البناء والبوابة الحية:** تطابق `SHA-256` بين `frontend/index.html` و`dist/mashroui-min-beiti-v2.html` ونجاح `STEP 61` و`STEP 110` حياً.

## 19. خطة التراجع غير الهدامة (`Rollback Strategy`)

* **قاعدة إلزامية:** يُمنع استخدام `DROP TABLE` أو `DROP COLUMN` في التراجع بعد تخزين أي بيانات حقيقية في الإنتاج.

* **تراجع الترحيلات (`019`–`023`):** يتم عبر Feature Flags في التطبيق لتعطيل المسارات الجديدة مع الإبقاء على الجداول والبيانات والسجلات المحاسبية والمخزنية سليمة، مع أخذ نسخة احتياطية كاملة (`pg_dump`) قبل تطبيق كل ترحيل.

* **تراجع الكود:** `git revert` ذري لكل `STEP` مستقلة على حدة دون التأثير على الخطوات المعتمدة سابقاً.

## 20. قائمة المخاطر المتبقية

1. **حدود حماية PostgreSQL ضد `superuser`:** كما وُثّق بصدق في القسم 8، يمكن لـ `superuser` أو جلسة تعطل المشغلات (`session_replication_role = 'replica'`) تجاوز `trg_guard_warehouse_stock_revision`؛ المعالجة التنظيمية هي حصر مفاتيح `service_role` في الخادم الموثوق وعدم منح وصول SQL مباشر للتطبيق.

2. **تعليق التقييم المالي على `DEC-04` و`DEC-09`:** لا يمكن قفل معادلة `avg_unit_cost_lyd` وتسعير فائض الجرد والميزانية قبل اعتماد هذين القرارين.

3. **تعذر التحقق الحي في البيئة المعزولة:** لم تُشغَّل الترحيلات `019`–`023` ولا `test:rls-live` ولا `test:e2e` (`E2E_BROWSER_ENV_BLOCKED`) حتى الآن، ويبقى أي ادعاء بعملها الحقيقي غير مُثبت حتى تشغيلها على بيئة Supabase/PostgreSQL حقيقية.

## 21. العناصر التي تتطلب موافقة صاحب المشروع قبل التنفيذ وجدول حالة النقاط التسع

### 21.1 القرارات الـ 6 التي تتطلب موافقتك الصريحة

1. **`DEC-01`:** هل نبدأ بإغلاق `STEP 61` حياً (`001–018`) أولاً أم ننفّذ `STEP 77–82` محلياً بالتوازي؟

2. **`DEC-04`:** اختيار طريقة تقييم المخزون (`WAC` vs `FIFO` vs `Latest Cost`) وبديل تسعير فائض الجرد (`أ` / `ب` / `ج` في القسم 12.3).

3. **`DEC-05`:** اختيار سياسة الحركات أثناء الجرد (`allow_with_delta` أو `freeze_scope`). لا يفرض v2.9 أياً منهما افتراضياً، وتظل جلسات الجرد في `draft` حتى اعتمادك الصريح.

4. **`DEC-06`:** تأكيد منع `Offline POS` الكامل حالياً والاكتفاء بـ `Idempotency-Key` لاستعادة المحاولات.

5. **`DEC-08`:** اعتماد عرض الرصيد الموقّع لشركة التوصيل (`signedBalanceLYD` + `balanceDirection`) وإزالة `Math.max(0,...)`.

6. **`DEC-09`:** اعتماد شمول `variantsAssetValue` في الميزانية (`STEP 84B`) بعد حسم `DEC-04`.

### 21.2 الجدول النهائي لحالة النقاط التسع الإلزامية من مراجعة `v2.6`

| \# | النقطة الإلزامية | الحالة التصميمية في `v2.9` | الحالة التنفيذية / الحية | سبب الحجب (إن وُجد) | 
| ----- | ----- | ----- | ----- | ----- | 
| 1 | توحيد عدد صلاحيات RBAC (`43` صلاحية بوليانية + `pos.discount_max_pct`) | **مُغلق تصميمياً** (القسم 5 و14.1 و15–16) | `NOT RUN` | بانتظار اعتماد `v2.9` وتطبيق `019` | 
| 2 | معالجة `EXECUTE PUBLIC` وفصل دالة RLS عن الدالة الداخلية | **مُغلق تصميمياً** (القسم 7 و14.1–14.3) | `NOT RUN` | بانتظار اختبار `T-FN-01..04` حياً | 
| 3 | إعادة تصميم `stock_revision` بدون GUC كحاجز أمني | **مُغلق تصميمياً** (القسم 8 و14.3) | `NOT RUN` | بانتظار اختبار `T-REV-01..09` حياً | 
| 4 | حسابات COA النظامية المطلوبة قبل التقييم والترحيل المالي للجرد | **مُغلق تصميمياً** (القسم 9 و14.2–14.3) | `NOT RUN` | بانتظار اختبار `T-COA-01..06` حياً | 
| 5 | حل تعارض ترتيب الأقفال (`Deadlock`) ببروتوكول موحد `L1→L6` | **مُغلق تصميمياً** (القسم 10 و14.3) | `NOT RUN` | بانتظار `T-CONC-01..04` باتصالين PG | 
| 6 | إصلاح `pos_held_carts.customer_id` وجميع العلاقات متعددة المستأجرين | **مُغلق تصميمياً** (القسم 11 و14.1 و14.3) | `NOT RUN` | بانتظار `T-TENANT-01..05` حياً | 
| 7 | دلالات تقييم الجرد وعلاقتها بـ `WAC` | **`BLOCKED` جزئياً** (القسم 12 مكتمل ببدائله) | `BLOCKED` | **محجوب على قرارك في `DEC-04` و`DEC-09`** | 
| 8 | توحيد عدد الخطوات (`45` خطوة) وقالب الـ `13` عنصراً | **مُغلق تصميمياً** (القسم 15 و16) | `NOT RUN` | بانتظار اعتماد بدء `STEP 61` أو `STEP 77` | 
| 9 | دعم الملابس والحقائب والأحذية ونظام المتغيرات (14 معياراً) | **مُغلق تصميمياً** (القسم 13 و`STEP 97A/97B/106`) | `NOT RUN` | بانتظار التنفيذ واختبار `T-VAR-01..06` | 

## 22. القرار النهائي للجاهزية التنفيذية: **`NO-GO`**

* **القرار:** **`NO-GO` للتنفيذ المباشر حالياً.**

* **المبررات الموضوعية:**

  1. وجود **6 قرارات معلقة** (`DEC-01`, `DEC-04`, `DEC-05`, `DEC-06`, `DEC-08`, `DEC-09`) لم يصدر اعتمادك بشأنها بعد (وخاصة `DEC-04` و`DEC-09` اللذان يحجبان تقييم الجرد والميزانية، و`DEC-01` الذي يحدد ترتيب البوابة الحية).

  2. بوابة التحقق الحي **`STEP 61`** للترحيلات القائمة `001`–`018` لا تزال **`BLOCKED` / `NOT RUN`**.

  3. جميع الترحيلات المقترحة (`019`–`023`) واختبارات `PostgreSQL`/`RLS`/`Concurrency` مصنَّفة **`NOT RUN`** ولم تُختبر على محرك PostgreSQL/Supabase حي بعد.

* **شرط التحول إلى `GO` (لبدء أول خطوة منفردة فقط):** مراجعتك لوثيقة `v2.9` واعتمادك الصريح للقرارات المعلقة (أو تحديد الخطوة الأولى المعتمدة منفردةً، سواء `STEP 61` أو `STEP 77`).

## 23. سجل إغلاق العيوب الخمسة في `v2.8` (تاريخي)

| \# | العيب في `v2.7` | موضعه في `v2.7` | التصحيح الفعلي في `v2.8` | اختبار الإثبات المطلوب (`NOT RUN`) | هل ما زال يمنع التنفيذ؟ | 
| ----- | ----- | ----- | ----- | ----- | ----- | 
| 1 | استخدام `current_setting(v_dedup, true)` القابل للتزوير لتجاوز زيادة `stock_revision` + غياب إثبات صلاحيات `UPDATE` | القسم 8 و`Migration 021` (`_bump_single_warehouse_rev`) | إزالة `current_setting`/`v_dedup` كلياً؛ استبدالها بـ 3 مشغلات `FOR EACH STATEMENT` (`bump_wh_rev_on_ins/del/upd`) مع `Transition Tables` + سحب `UPDATE` الجدولي من `PUBLIC/anon/authenticated/service_role` ومنح `UPDATE` العمودي على الأعمدة الآمنة فقط | `T-REV-01..09` + `T-PRIV-01..05` | **نعم (حتى يُثبَت عملياً على PostgreSQL حي)** — مغلق تصميمياً | 
| 2 | تناقض تعليق `DEC-04`/`DEC-09` مع تنفيذ التقييم والترحيل المالي داخل `approve_stock_audit_quantities_atomic` | القسم 12 و`Migration 022` (`approve_stock_audit_quantities_atomic`) | فصل اعتماد الكميات (`approve_stock_audit_quantities_atomic`: كميات وحركات `adjustment` فقط مع `financial_posting_status = 'pending_valuation_decision'` و`journal_batch_id = NULL`) عن التقييم والترحيل المالي (`post_stock_audit_valuation_atomic` المصنّفة `BLOCKED — AWAITING DEC-04 & DEC-09`) | `T-VAL-01..04` (`BLOCKED`) + اختبار عدم إنشاء قيد في `approve_stock_audit_quantities_atomic` | **نعم (التقييم والترحيل المالي محجوبان على قرارك في `DEC-04` و`DEC-09`)** | 
| 3 | `NEW-04`: سماح `guard_journal_batch_header` بالانتقال المباشر `draft → posted` دون منع قاعدي | القسم 3 و`Migration 020` (`guard_journal_batch_header`) | `REVOKE ALL ON public.journal_batches FROM PUBLIC, anon, authenticated, service_role` + قصر `INSERT` على الأعمدة غير الحالتية (بداية `draft` إجبارية) + حصر `UPDATE` (`draft→posted` و`posted→void`) داخل RPCs (`SECURITY DEFINER`) المملوكة لمالك الجدول | `T-ACC-01..05` + `T-PRIV-04` | **نعم (حتى يُثبَت عملياً بـ `T-ACC-05` على PostgreSQL حي)** — مغلق تصميمياً | 
| 4 | احتمال تجاوز `REVOKE UPDATE (stock_revision)` بصلاحية `UPDATE` جدولية في PostgreSQL | `Migration 021` (`REVOKE UPDATE (stock_revision)`) | `REVOKE ALL ON public.warehouses` أولاً ثم `GRANT UPDATE (branch_id, code, name, is_default, is_active)` فقط (دون `stock_revision`) لكل من `authenticated` و`service_role` | `T-PRIV-01..05` (`has_table_privilege` و`has_column_privilege`) | **نعم (حتى يُثبَت عملياً بـ `T-PRIV-01..05`)** — مغلق تصميمياً | 
| 5 | تجاهل صامت لتعارض كود أو `system_role` في `seed_default_coa_for_project` بسبب `ON CONFLICT DO NOTHING` | `Migration 020` (`seed_default_coa_for_project`) | إزالة `ON CONFLICT DO NOTHING` واستبدالها بدالة `_seed_default_coa_internal` تفحص كل حساب من الـ 10 وتطلق `COA_SEED_CONFLICT_CODE_TAKEN` أو `COA_SEED_CONFLICT_EXISTING_ROLE` أو `COA_SEED_INCOMPLETE` عند أي تعارض وتوثق النجاح بـ `verified_system_accounts: 10` | `T-COA-07..08` | **نعم (حتى يُثبَت عملياً بـ `T-COA-07..08` على PostgreSQL حي)** — مغلق تصميمياً | 

## 24. إضافات الإثبات الإلزامية في `v2.9`

هذه الاختبارات **مواصفات اختبار فقط**؛ حالتها جميعاً `NOT RUN` إلى أن تُنفّذ فعلياً على PostgreSQL. لا يجوز تحويلها إلى `PASSED` بمجرد كتابة SQL أو مراجعة الوثيقة.

| Test ID | الغرض | طريقة الإثبات | النتيجة المطلوبة | الحالة | 
| ----- | ----- | ----- | ----- | ----- | 
| `T-SQL-01` | سلامة صياغة `ALTER TABLE financial_ledger` | تطبيق Migration 020 على قاعدة اختبار نظيفة وعلى نسخة ترقية مماثلة لخط الأساس | لا يوجد syntax error؛ الأعمدة الأربعة المقصودة موجودة؛ لا يوجد `financial_posting_status` في `financial_ledger` | `NOT RUN` | 
| `T-AUDIT-01` | وجود حقل حالة التقييم في الجدول الصحيح | فحص `information_schema.columns` بعد Migration 022 | `inventory_audit_sessions.financial_posting_status` موجود بنوع/قيد صحيحين | `NOT RUN` | 
| `T-AUDIT-02` | ذرية اعتماد الكميات | جلسة مراجعة فيها عدة أسطر؛ نفّذ اعتماداً ناجحاً ثم حالة فشل في سطر لاحق | نجاح: الجلسة `approved`، الحالة المالية `pending_valuation_decision` عند وجود فروق، `journal_batch_id IS NULL`؛ فشل: لا تغيّر جزئي في الأرصدة أو الحركات أو الجلسة | `NOT RUN` | 
| `T-AUDIT-03` | عقد RPC الموحد | افحص `pg_proc`, `routine_privileges`, وكل مراجع الدوال في الوثيقة والكود | اسم واحد `approve_stock_audit_quantities_atomic`؛ لا مرجع تنفيذي إلى الاسم القديم؛ `EXECUTE` لـ `service_role` فقط | `NOT RUN` | 
| `T-AUDIT-04` | منع تعديل أعمدة اعتماد الجرد مباشرة | جرّب من `authenticated` و`service_role` تحديث `status`, `approved_by`, `approved_at`, `journal_batch_id`, `financial_posting_status`, `movement_policy` | رفض مباشر بـ `42501`؛ نجاح المسار المصرح عبر RPC فقط | `NOT RUN` | 
| `T-AUDIT-05` | عدم حسم `DEC-05` | أنشئ جلسة دون `movement_policy` وحاول نقلها إلى `counting` ثم `review` | تبقى `draft`؛ يرفض الانتقال بـ `AUDIT_MOVEMENT_POLICY_NOT_APPROVED`؛ لا قيمة افتراضية | `NOT RUN` | 
| `T-AUDIT-06` | اكتمال عقد انتقال الجلسة بعد اعتماد DEC-05 | بعد قرار المالك، افحص وجود RPCs `start_inventory_audit_counting_atomic` و`submit_inventory_audit_review_atomic` واختبر سياسة الحركة على اتصالات متزامنة | لا يسمح بالانتقال دون RPC؛ `allow_with_delta` يحدّث `delta_since_snapshot` ذرياً أو `freeze_scope` يرفض الحركة ضمن النطاق | `BLOCKED — DEC-05` | 
| `T-AUDIT-07` | منع تزوير هوية العادّ | من مستخدم A حاول تحديث `counted_by` إلى UID مستخدم B، ثم أعد المحاولة بـ UID A | يرفض التزوير؛ يقبل فقط `counted_by = auth.uid()`، وتحافظ Maker-Checker على هوية الفاعل الحقيقية | `NOT RUN` | 
| `T-AUDIT-08` | حفظ أثر هوية المنشئ والعادّ والمعتمد | افحص FK وسياسة حذف مستخدم مرتبط بسجل جرد | `ON DELETE RESTRICT` يمنع محو أثر التدقيق؛ لا يتحول `created_by/counted_by/approved_by` إلى NULL بسبب حذف المستخدم | `NOT RUN` | 
| `T-REV-08` | تسجيل revision الفعلي لكل حركة جرد | اعتماد جلسة متعددة الأسطر مع التحقق من قيمة العداد بعد كل statement | `stock_revision_at_mov` يساوي قيمة `warehouses.stock_revision` الفعلية بعد تعديل الرصيد المقابل لكل سطر، لا `v_curr_rev + 1` ثابتة | `NOT RUN` | 
| `T-REV-09` | منع تغيير مفتاح رصيد المخزن | محاولة تغيير `warehouse_stock_balances.id` عبر `authenticated` و`service_role` | رفض بـ `WSB_ID_IMMUTABLE` أو `42501`؛ لا يوجد مسار يغيّر المفتاح | `NOT RUN` | 
| `T-PRIV-05` | منع تحديث الكميات مباشرة | افحص `has_table_privilege` و`has_column_privilege` ثم جرّب UPDATE على `inventory_items.qty` و`product_variants.stock_qty` | لا يمتلك أي دور تطبيق صلاحية تعديل الكميتين مباشرة؛ تبقى الأعمدة الآمنة المصرح بها قابلة للتعديل حسب RLS | `NOT RUN` | 
| `T-LEGACY-QTY-01` | منع RPC اللقطة الأساسية من كتابة الكميات | استدعِ `save_tenant_snapshot_atomic` بكمية `qty` مختلفة عن القيمة المخزنة | تبقى `inventory_items.qty` كما هي؛ لا حركة جديدة ولا حذف/تصفير | `NOT RUN` | 
| `T-LEGACY-QTY-02` | منع RPC لقطة المتغيرات من كتابة الكميات | استدعِ `save_tenant_variants_atomic` بقيمة `stock` مختلفة | تبقى `product_variants.stock_qty` كما هي؛ لا حركة جديدة ولا حذف/تصفير | `NOT RUN` | 
| `T-LEGACY-QTY-03` | عدم تأثر الرصيد بحفظ البيانات الوصفية | غيّر الاسم/SKU/السعر/الخصائص عبر اللقطة | تتغير البيانات الوصفية فقط، وتبقى الكمية وrevision ثابتتين | `NOT RUN` | 
| `T-LEGACY-QTY-04` | حصر الكتابة الكمية في محرك الحركة | نفّذ حركة كمية صحيحة مع `idempotency_key` | تحديث واحد للرصيد، حركة واحدة، revision صحيح، ومعاملة ذرية | `NOT RUN` | 
| `T-LEGACY-QTY-05` | مقاومة payload قديم أو خادم قديم | أرسل snapshot كاملاً يتضمن كميات قديمة، وكرر الطلب، وشغّل محاولتين متزامنتين | لا overwrite ولا reset ولا double movement؛ السلوك موثق (رفض أو تجاهل آمن) | `NOT RUN` | 
| `T-LEGACY-QTY-06` | مصالحة الكميات عند الانتقال | قارن الرصيد القديم مع opening balance + الحركات المقبولة + التحويلات/المرتجعات | تقرير reconciliation موثق؛ لا يُفعّل REVOKE/GRANT قبل صفر فروقات غير معتمدة | `NOT RUN` | 
| `T-FN-05` | عدم وجود استدعاءات غير معرفة في الترحيلات الجديدة | `grep`/static scan لكل SQL وRPCs في `019–023`، مع التحقق من خط الأساس `006` منفصلاً | لا استدعاء إلى دالة غير معرفة داخل `019–023`؛ يجوز استخدام `assert_service_role_caller` فقط إذا كان عقدها وصلاحياتها معروفين ومقصودين؛ ACL للدوال الجديدة موثقة مستقلاً | `NOT RUN` | 
| `T-FN-06` | عدم تجاوز حواجز الكمية بتزوير GUC | نفّذ `set_config('request.jwt.claim.role','service_role',true)` من دور `authenticated` ثم حاول تعديل الكمية | لا تتغير الكمية؛ لا توجد دالة حماية تعتمد على هذا GUC | `NOT RUN` | 
| `T-DOC-02` | اتساق اسم دالة الجرد | افحص سجل RBAC، migration 022، API، الخطوات، ومصفوفة الاختبارات | الاسم الوحيد هو `approve_stock_audit_quantities_atomic` والعقد يعكس كميات فقط | `NOT RUN` | 

### 24.1 قواعد قبول SQL قبل أي تطبيق

 1. يجب تطبيق كل Migration منفردة على PostgreSQL محلي/اختباري مطابق للإصدار المستهدف، مع `ON_ERROR_STOP=1`، وتسجيل المخرجات ورقم PostgreSQL.

 2. يجب اختبار إعادة تطبيق Migration على قاعدة اختبار مهيأة للحالة المقصودة؛ `IF NOT EXISTS` وحده لا يثبت idempotency ولا يعالج اختلاف تعريف العمود أو القيد الموجود مسبقاً.

 3. لا تُفعّل صلاحيات منع تعديل `qty/stock_qty` قبل اجتياز `T-LEGACY-QTY-01..06` وإرفاق تقرير reconciliation؛ يجب اختبار نسخ RPC المتوافقة على PostgreSQL فعلياً.

 4. يجب أن تبقى كل اختبارات الترحيل والـ RPCs الجديدة موسومة `NOT RUN` حتى تنفيذها فعلياً؛ لا يُستنتج نجاحها من مراجعة النص أو الاختبارات الوحدوية فقط.

 5. يجب تشغيل فحص مراجع الدوال: كل `PERFORM public.*` و`EXECUTE FUNCTION public.*` و`GRANT/REVOKE ON FUNCTION` يجب أن يقابل تعريفاً فعلياً بالتوقيع نفسه أو دالة موجودة موثقة في خط الأساس.

 6. لا يسمح بتنفيذ `Migration 022` على بيئة حقيقية قبل حسم `DEC-05` وإضافة/اختبار RPCs انتقال الجلسة `start_inventory_audit_counting_atomic` و`submit_inventory_audit_review_atomic` وسياسة الحركة المختارة؛ كما لا يسمح بمسار تقييم أو قيد مالي للجرد قبل `DEC-04` و`DEC-09`.

 7. يجب التحقق من صلاحيات الأعمدة الفعلية بعد جميع المنح السابقة واللاحقة؛ لا يكفي فحص نص `REVOKE` في ملف migration.

 8. يجب تشغيل اختبارات التزامن باتصالين مستقلين على الأقل، وإرفاق SQL المتزامن، ونتائج كل اتصال، وSQLSTATE، والأرصدة النهائية.

 9. لا يُسمح بنشر `Migration 019` قبل تسليم جسمي RPC اللقطة المتوافقين كاملين ومراجعتهما واختبارهما؛ لا يُقبل TODO أو وصف نصي بديلاً عن SQL الفعلي في حزمة التنفيذ.

10. يجب أن يكون جدول الاختبارات موحد الأعمدة، وأن يحمل كل اختبار حالة صريحة من `NOT RUN` أو `BLOCKED` أو نتيجة منفذة مدعومة بسجل.

### 24.2 قاعدة الحقيقة التنفيذية

* v2.9.1.1 **وثيقة تصميم مرجعية فقط**؛ لا تدّعي أنها طُبقت أو أن SQL اجتاز parser أو PostgreSQL.

* نتائج `109/109 PASS` و`build:standalone` تخص خط الأساس `STEP 76` كما ورد في تقارير المشروع، ولا تثبت سلامة Migrations `019–023`.

* جميع الاختبارات الجديدة في هذا القسم `NOT RUN`.

* أي تعديل لاحق على v2.9 يجب أن يصدر كتغيير موثق برقم إصدار جديد، ولا يجوز لـ Gemini أن يغيّر القرارات أو يحذف اختبارات أو يعلن نجاحاً غير مثبت.

## سجل إصدار v2.9.1

* **نوع الإصدار:** تصحيحي محدود فوق v2.9؛ لا يعيد فتح القرارات المحاسبية المعتمدة ولا يحذف أي نطاق وظيفي.

* **التغييرات الجوهرية:** FK `approved_by` إلى `ON DELETE RESTRICT`؛ تصحيح نطاق `assert_service_role_caller`؛ عقد إيقاف الكتابة الكمية من RPCs اللقطة القديمة؛ توسيع STEP 78 وSTEP 80A؛ إضافة `T-LEGACY-QTY-01..06`.

* **المحافظة على الثوابت:** 43 صلاحية RBAC، 45 خطوة، `general / both / multi / extend`، دعم الملابس والحقائب والأحذية ونظام المتغيرات، والقرارات المعلقة `DEC-01/04/05/06/08/09`.

* **حالة التنفيذ:** هذه وثيقة تصميم/خطة فقط. لم تُعدّل ملفات المشروع البرمجية أو SQL، ولم تُنفّذ أي Migration أو PostgreSQL/RLS/Concurrency/Live/E2E tests.

* **قرار الإطلاق:** `NO-GO` حتى استكمال القرارات المعلقة، تنفيذ الخطوات الذرية، واجتياز بوابات الاختبار الحقيقية المحددة في هذه الوثيقة.

## سجل إصدار v2.9.1.1

* **نوع الإصدار:** تصحيح وثائقي/تنفيذي محدود فوق `v2.9.1`؛ لا يعيد تصميم المنتج ولا يغير القرارات المحاسبية المعتمدة.

* **إصلاحات التنسيق:** فصل عقد انتقال الكميات عن كتلة SQL، وإعادة فتح كتلة SQL عند استئناف التعريفات.

* **إصلاحات الفهرسة:** استبدال المعرّف المتعارض بمعرّف مستقل `LEGACY-QTY-MIGRATION-01` مع الإبقاء على `NEW-03` للمتغيرات و`NEW-05` لأسطر تحويل المخزون.

* **إصلاحات الاختبارات:** إضافة عمود الحالة إلى `T-LEGACY-QTY-01..06`، وتوحيد ترقيم قواعد القبول في القسم 24.1.

* **بوابات التنفيذ:** توثيق الحواجز الأربعة: جسما RPC اللقطة الكاملان، RPCs انتقال جلسة الجرد بعد `DEC-05`، دالة التقييم بعد `DEC-04/DEC-09`، والبوابة الحية بعد `DEC-01`.

* **ثوابت محفوظة:** 43 صلاحية، 45 خطوة، `general / both / multi / extend`، دعم الملابس والحقائب والأحذية ونظام المتغيرات، والقرارات المعلقة `DEC-01/04/05/06/08/09`.

* **حالة التنفيذ:** وثيقة فقط؛ لم تُعدّل ملفات المشروع أو SQL، ولم تُنفذ أي Migration أو اختبارات PostgreSQL/RLS/Concurrency/Live/E2E.

* **قرار الإطلاق:** `NO-GO` حتى استيفاء بوابات التنفيذ والاختبارات الفعلية.

* **الاعتماد النهائي وحوكمة المراحل:** تم إغلاق الملاحظات التحريرية الثلاث (تحديث الترويسة واسم الملف، توحيد ترقيم جدول القسم 1 من `1` إلى `14`، وتصحيح عنوان سجل إصدار `v2.9.1` السابق)، وتثبيت قاعدة طلب الموافقة الصريحة من مالك المشروع عند الوصول لكل مرحلة في الخطة.

## قاعدة تسليم النسخة الكاملة بعد كل مرحلة (تعديل حوكمة مالك المشروع)
- **التزام تسليم إلزامي:** بعد تنفيذ أي مرحلة (أو خطوة تنتهي بعقد `STOP`) في هذه الخطة، يجب تجهيز وتسليم **نسخة كاملة ومحدّثة من المشروع (ملف ZIP كامل)** قابلة للتحميل المباشر من قِبل مالك المشروع، ولا يُنتقل إلى المرحلة التالية قبل تسليم النسخة وصدور الموافقة الصريحة.
