-- القالب العام إصدار 2 (R6-01 §4.3، Q9، E5، E6): أربعة مستويات بعرض 1،1،2،3 بلا قفزات تحت أي أب، والمستوى الثاني
-- متداول وغير متداول (term) للأصول والالتزامات، يرثه الابن من أبيه. القواعد بالأدوار لا بالأرقام فتُنسخ من v1 كما هي.
-- تطبيق القالب يُدرج الحسابات بلا رقم فيأخذها من next_code (نقطة الترقيم الواحدة، 0053) ويطابقها برقم القالب:
-- هذا يملأ العدّادات ويبرهن أن القالب بلا قفزات. شركة على قالب بالترقيم القديم لا تُرقّى إلى قالب بالترقيم الآلي.
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.accounting_templates NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_accounts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_role_accounts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_kind_accounts NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_conditions NO FORCE ROW LEVEL SECURITY;

-- الترقيم: legacy أرقام يكتبها القالب، auto أرقام من next_code تطابق القالب. القوالب الجديدة آلية.
ALTER TABLE app.accounting_templates ADD COLUMN numbering text NOT NULL DEFAULT 'auto' CHECK (numbering IN ('legacy', 'auto'));
UPDATE app.accounting_templates SET numbering = 'legacy';

-- المدة: للأصول والالتزامات فقط، يختارها المستوى الثاني ويرثها ما تحته.
ALTER TABLE app.template_accounts ADD COLUMN term text CHECK (term IN ('current', 'non_current'));
ALTER TABLE app.template_accounts ADD CHECK (term IS NULL OR type IN ('asset', 'liability'));
ALTER TABLE app.accounts ADD COLUMN term text CHECK (term IN ('current', 'non_current'));
ALTER TABLE app.accounts ADD CHECK (term IS NULL OR type IN ('asset', 'liability'));

-- الابن يرث مدة أبيه إن كانت له، ولا يختار مدة إلا ابن الجذر (المستوى الثاني).
CREATE FUNCTION app_private.inherit_term() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  p record;
BEGIN
  IF NEW.parent_id IS NULL THEN
    NEW.term := NULL;
    RETURN NEW;
  END IF;
  SELECT x.term, x.parent_id INTO p FROM app.accounts x WHERE x.company_id = NEW.company_id AND x.id = NEW.parent_id;
  IF p.term IS NOT NULL THEN
    NEW.term := p.term;
  ELSIF p.parent_id IS NOT NULL THEN
    NEW.term := NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION app_private.guard_term() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NEW.term IS DISTINCT FROM OLD.term THEN
    RAISE EXCEPTION 'term is immutable' USING ERRCODE = 'QDVAL', DETAIL = 'term';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t06_term BEFORE INSERT ON app.accounts FOR EACH ROW EXECUTE FUNCTION app_private.inherit_term();
CREATE TRIGGER t22_term BEFORE UPDATE OF term ON app.accounts FOR EACH ROW EXECUTE FUNCTION app_private.guard_term();

-- v1 يتقاعد، وv2 الافتراضي ------------------------------------------------------------------
UPDATE app.accounting_templates SET status = 'retired', is_default = false WHERE key = 'general' AND version = 1;
INSERT INTO app.accounting_templates (key, version, name, review_kind, reviewed_at, is_default, numbering) VALUES
  ('general', 2, 'عام (تجارة وخدمات)', 'claude_professional', '2026-12-12T00:00:00Z', true, 'auto');

-- الدليل: (رقم، اسم، أب، مدة المستوى الثاني، رقم v1 المقابل لحساب الترحيل). النوع والمراقبة من حساب v1، والتجميعي من جذره.
-- جدول عمل للترحيل وحده (لا صلاحية لجداول مؤقتة)، يُحذف بعد البرهان.
CREATE TABLE app_private.chart_v2 (code text PRIMARY KEY, name text, parent text, term text, v1 text);
INSERT INTO app_private.chart_v2 VALUES
  ('1', 'الأصول', NULL, NULL, NULL),
  ('11', 'الأصول المتداولة', '1', 'current', NULL),
  ('1101', 'النقدية وما في حكمها', '11', NULL, NULL),
  ('1101001', 'الصندوق', '1101', NULL, '1101'), ('1101002', 'البنك', '1101', NULL, '1102'),
  ('1101003', 'تحويلات خزائن بالطريق', '1101', NULL, '1103'), ('1101004', 'مقبوضات قيد التحصيل', '1101', NULL, '1160'),
  ('1102', 'الذمم المدينة', '11', NULL, NULL),
  ('1102001', 'الذمم المدينة', '1102', NULL, '1110'), ('1102002', 'مخصص الخسائر الائتمانية', '1102', NULL, '1111'),
  ('1103', 'المخزون', '11', NULL, NULL),
  ('1103001', 'المخزون', '1103', NULL, '1120'), ('1103002', 'مخزون بالطريق', '1103', NULL, '1121'),
  ('1103003', 'مخصص تخفيض المخزون', '1103', NULL, '1122'),
  ('1104', 'العهد والمطالبات', '11', NULL, NULL),
  ('1104001', 'عهدة المندوبين', '1104', NULL, '1130'), ('1104002', 'مطالبات على المندوبين', '1104', NULL, '1131'),
  ('1105', 'مدفوعات مقدمة وأرصدة مدينة أخرى', '11', NULL, NULL),
  ('1105001', 'ضريبة قابلة للخصم', '1105', NULL, '1140'), ('1105002', 'سلف الموظفين', '1105', NULL, '1150'),
  ('1105003', 'دفعات مقدمة للموردين', '1105', NULL, '1151'),
  ('12', 'الأصول غير المتداولة', '1', 'non_current', NULL),
  ('1201', 'الممتلكات والمعدات', '12', NULL, NULL),
  ('2', 'الالتزامات', NULL, NULL, NULL),
  ('21', 'الالتزامات المتداولة', '2', 'current', NULL),
  ('2101', 'الذمم الدائنة والمستحقات', '21', NULL, NULL),
  ('2101001', 'الذمم الدائنة', '2101', NULL, '2101'), ('2101002', 'بضاعة مستلمة لم تُفوتر', '2101', NULL, '2102'),
  ('2101003', 'مدفوعات قيد الصرف', '2101', NULL, '2140'),
  ('2102', 'دفعات مقدمة من الزبائن', '21', NULL, NULL),
  ('2102001', 'عربون الزبائن', '2102', NULL, '2110'),
  ('2103', 'ضرائب ورواتب مستحقة', '21', NULL, NULL),
  ('2103001', 'ضريبة مستحقة', '2103', NULL, '2120'), ('2103002', 'رواتب مستحقة', '2103', NULL, '2130'),
  ('22', 'الالتزامات غير المتداولة', '2', 'non_current', NULL),
  ('2201', 'القروض طويلة الأجل', '22', NULL, NULL),
  ('3', 'حقوق الملكية', NULL, NULL, NULL),
  ('31', 'حقوق المالك', '3', NULL, NULL),
  ('3101', 'رأس المال والمسحوبات', '31', NULL, NULL),
  ('3101001', 'رأس المال', '3101', NULL, '3101'), ('3101002', 'المسحوبات', '3101', NULL, '3102'),
  ('3102', 'الأرباح المحتجزة والأرصدة الافتتاحية', '31', NULL, NULL),
  ('3102001', 'الأرباح المحتجزة', '3102', NULL, '3110'), ('3102002', 'أرصدة افتتاحية', '3102', NULL, '3120'),
  ('4', 'الإيرادات', NULL, NULL, NULL),
  ('41', 'إيرادات النشاط', '4', NULL, NULL),
  ('4101', 'المبيعات', '41', NULL, NULL),
  ('4101001', 'المبيعات', '4101', NULL, '4101'), ('4101002', 'مردودات المبيعات', '4101', NULL, '4102'),
  ('4101003', 'خصم المبيعات', '4101', NULL, '4103'),
  ('4102', 'إيرادات الخدمات', '41', NULL, NULL),
  ('4102001', 'إيراد التوصيل', '4102', NULL, '4110'),
  ('42', 'إيرادات أخرى', '4', NULL, NULL),
  ('4201', 'فوائض وإيرادات متنوعة', '42', NULL, NULL),
  ('4201001', 'فائض المخزون', '4201', NULL, '4120'), ('4201002', 'عربون مصادَر', '4201', NULL, '4130'),
  ('4201003', 'إيرادات أخرى', '4201', NULL, '4190'),
  ('5', 'المصروفات', NULL, NULL, NULL),
  ('51', 'تكلفة المبيعات', '5', NULL, NULL),
  ('5101', 'تكلفة البضاعة والمخزون', '51', NULL, NULL),
  ('5101001', 'تكلفة المبيعات', '5101', NULL, '5101'), ('5101002', 'فروق أسعار الشراء', '5101', NULL, '5102'),
  ('5101003', 'تخفيض المخزون', '5101', NULL, '5103'), ('5101004', 'عجز وتلف المخزون', '5101', NULL, '5110'),
  ('52', 'المصروفات التشغيلية', '5', NULL, NULL),
  ('5201', 'الرواتب والأجور', '52', NULL, NULL),
  ('5201001', 'الرواتب', '5201', NULL, '5120'),
  ('5202', 'المصروفات العامة والصيانة', '52', NULL, NULL),
  ('5202001', 'مصروفات عامة', '5202', NULL, '5130'), ('5202002', 'تكلفة الصيانة', '5202', NULL, '5131'),
  ('5203', 'العمولات والتوصيل', '52', NULL, NULL),
  ('5203001', 'عمولات قنوات الدفع', '5203', NULL, '5140'), ('5203002', 'مصروف التوصيل', '5203', NULL, '5141'),
  ('53', 'خسائر وفروق', '5', NULL, NULL),
  ('5301', 'خسائر المندوبين والائتمان', '53', NULL, NULL),
  ('5301001', 'خسائر المندوبين', '5301', NULL, '5150'), ('5301002', 'خسائر ائتمانية', '5301', NULL, '5160'),
  ('5302', 'فروق الصندوق والتقريب والعملة', '53', NULL, NULL),
  ('5302001', 'فروق الصندوق', '5302', NULL, '5170'), ('5302002', 'فروق التقريب', '5302', NULL, '5180'),
  ('5302003', 'فروق العملة المحققة', '5302', NULL, '5190'), ('5302004', 'فروق العملة غير المحققة', '5302', NULL, '5191');

INSERT INTO app.template_accounts (template_key, version, code, name, type, parent_code, is_posting, control_kind, term)
WITH RECURSIVE tree AS (
  SELECT c.code, c.term, 1 AS depth FROM app_private.chart_v2 c WHERE c.parent IS NULL
  UNION ALL
  SELECT c.code, coalesce(c.term, tree.term), tree.depth + 1 FROM app_private.chart_v2 c JOIN tree ON c.parent = tree.code)
SELECT 'general', 2, c.code, c.name, coalesce(o.type, r.type), c.parent, o.code IS NOT NULL, o.control_kind, tree.term
FROM app_private.chart_v2 c JOIN tree ON tree.code = c.code
LEFT JOIN app.template_accounts o ON o.template_key = 'general' AND o.version = 1 AND o.code = c.v1
JOIN app.template_accounts r ON r.template_key = 'general' AND r.version = 1 AND r.code = left(c.code, 1)
ORDER BY tree.depth, c.code;

-- الأدوار وأنواع المخازن عبر خريطة v1 → v2، والقواعد وشروطها كما هي.
INSERT INTO app.template_role_accounts (template_key, version, role, code)
SELECT 'general', 2, r.role, c.code FROM app.template_role_accounts r JOIN app_private.chart_v2 c ON c.v1 = r.code
WHERE r.template_key = 'general' AND r.version = 1 ORDER BY r.role;
INSERT INTO app.template_kind_accounts (template_key, version, role, warehouse_kind, code)
SELECT 'general', 2, k.role, k.warehouse_kind, c.code FROM app.template_kind_accounts k JOIN app_private.chart_v2 c ON c.v1 = k.code
WHERE k.template_key = 'general' AND k.version = 1 ORDER BY k.role, k.warehouse_kind;
INSERT INTO app.template_rule_sets (template_key, version, event_key)
SELECT 'general', 2, s.event_key FROM app.template_rule_sets s WHERE s.template_key = 'general' AND s.version = 1 ORDER BY s.event_key;
INSERT INTO app.template_rule_lines (template_key, version, event_key, line_no, group_no, side, amount_source, role, locked)
SELECT 'general', 2, l.event_key, l.line_no, l.group_no, l.side, l.amount_source, l.role, l.locked
FROM app.template_rule_lines l WHERE l.template_key = 'general' AND l.version = 1 ORDER BY l.event_key, l.line_no;
INSERT INTO app.template_rule_conditions (template_key, version, event_key, group_no, attribute, operator, "values")
SELECT 'general', 2, x.event_key, x.group_no, x.attribute, x.operator, x."values"
FROM app.template_rule_conditions x WHERE x.template_key = 'general' AND x.version = 1 ORDER BY x.event_key, x.group_no, x.attribute;

-- برهان القالب v2 ---------------------------------------------------------------------------
DO $$
DECLARE
  n bigint;
BEGIN
  -- كل حساب في v1 له مقابل في v2 بالنوع والمراقبة والترحيل نفسها
  SELECT count(*) INTO n FROM app.template_accounts o
  WHERE o.template_key = 'general' AND o.version = 1 AND o.is_posting AND NOT EXISTS (
    SELECT 1 FROM app_private.chart_v2 c JOIN app.template_accounts v ON v.template_key = 'general' AND v.version = 2 AND v.code = c.code
    WHERE c.v1 = o.code AND v.type = o.type AND v.is_posting AND v.control_kind IS NOT DISTINCT FROM o.control_kind);
  IF n <> 0 THEN RAISE EXCEPTION 'chart v2: % v1 accounts unmapped', n; END IF;
  -- كل دور وكل نوع مخزن في v1 له حساب في v2، والقواعد بعددها
  IF (SELECT count(*) FROM app.template_role_accounts WHERE template_key = 'general' AND version = 2)
     <> (SELECT count(*) FROM app.template_role_accounts WHERE template_key = 'general' AND version = 1)
  OR (SELECT count(*) FROM app.template_kind_accounts WHERE template_key = 'general' AND version = 2)
     <> (SELECT count(*) FROM app.template_kind_accounts WHERE template_key = 'general' AND version = 1)
  OR (SELECT count(*) FROM app.template_rule_lines WHERE template_key = 'general' AND version = 2)
     <> (SELECT count(*) FROM app.template_rule_lines WHERE template_key = 'general' AND version = 1) THEN
    RAISE EXCEPTION 'chart v2: roles, kinds or rules not copied';
  END IF;
  IF (SELECT string_agg(d.width::text, ',' ORDER BY d.level) FROM app.numbering_defaults d WHERE d.entity = 'account') <> '1,1,2,3' THEN
    RAISE EXCEPTION 'chart v2: account widths changed';
  END IF;
  -- عرض كل مستوى من عروض الترقيم، والترحيل في المستوى الرابع وحده، والجذر خمسة أصناف
  SELECT count(*) INTO n FROM app.template_accounts v
  WHERE v.template_key = 'general' AND v.version = 2 AND (
    char_length(v.code) NOT IN (1, 2, 4, 7)
    OR char_length(coalesce(v.parent_code, '')) <> CASE char_length(v.code) WHEN 1 THEN 0 WHEN 2 THEN 1 WHEN 4 THEN 2 ELSE 4 END
    OR v.is_posting <> (char_length(v.code) = 7)
    OR (v.parent_code IS NULL) <> (char_length(v.code) = 1)
    OR (v.parent_code IS NOT NULL AND left(v.code, char_length(v.parent_code)) <> v.parent_code));
  IF n <> 0 THEN RAISE EXCEPTION 'chart v2: % accounts break level widths', n; END IF;
  -- لا قفزة: أبناء كل أب 1..n
  SELECT count(*) INTO n FROM (
    SELECT right(v.code, char_length(v.code) - char_length(coalesce(v.parent_code, '')))::int AS no,
      row_number() OVER (PARTITION BY v.parent_code ORDER BY v.code) AS k
    FROM app.template_accounts v WHERE v.template_key = 'general' AND v.version = 2) s WHERE s.no <> s.k;
  IF n <> 0 THEN RAISE EXCEPTION 'chart v2: % codes skip', n; END IF;
  -- المدة: المستوى الثاني تحت 1 و2 متداول وغير متداول، والابن يرث أباه
  SELECT count(*) INTO n FROM app.template_accounts v
  LEFT JOIN app.template_accounts p ON p.template_key = v.template_key AND p.version = v.version AND p.code = v.parent_code
  WHERE v.template_key = 'general' AND v.version = 2 AND (
    (char_length(v.code) = 2 AND v.type IN ('asset', 'liability') AND v.term IS NULL)
    OR (char_length(v.code) > 2 AND v.term IS DISTINCT FROM p.term));
  IF n <> 0 THEN RAISE EXCEPTION 'chart v2: % accounts break term', n; END IF;
END $$;
DROP TABLE app_private.chart_v2;

ALTER TABLE app.template_rule_conditions FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_lines FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_rule_sets FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_kind_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_role_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE app.accounting_templates FORCE ROW LEVEL SECURITY;

-- تطبيق القالب (نسخة 0048 كاملة مع الترقيم الآلي) ------------------------------------------------
-- القالب الآلي: الحساب الناقص يُدرج بلا رقم فيأخذه من next_code، ويجب أن يساوي رقم القالب (لا قفزة ولا تعارض).
CREATE OR REPLACE FUNCTION app_private.apply_accounting_template(p_company uuid, p_template text, p_user uuid) RETURNS smallint
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  t app.accounting_templates;
  pr app.accounting_profiles;
  a record;
  ex record;
  v_id uuid;
  v_code text;
  v_old text;
  v_today date;
  v_month smallint;
  v_start date;
BEGIN
  SELECT * INTO t FROM app.accounting_templates x WHERE x.key = coalesce(p_template, (SELECT d.key FROM app.accounting_templates d WHERE d.is_default))
    AND x.status = 'active' ORDER BY x.version DESC LIMIT 1;
  IF t.key IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO pr FROM app.accounting_profiles x WHERE x.company_id = p_company FOR UPDATE;
  IF pr.company_id IS NOT NULL AND pr.template_key <> t.key THEN
    RAISE EXCEPTION 'company uses template %', pr.template_key USING ERRCODE = 'QDSTA', DETAIL = 'TEMPLATE_CONFLICT';
  ELSIF pr.company_id IS NOT NULL AND pr.template_version >= t.version THEN
    RAISE EXCEPTION 'template applied' USING ERRCODE = 'QDSTA', DETAIL = 'TEMPLATE_APPLIED';
  END IF;
  IF pr.company_id IS NOT NULL THEN
    SELECT x.numbering INTO v_old FROM app.accounting_templates x WHERE x.key = pr.template_key AND x.version = pr.template_version;
    IF v_old IS DISTINCT FROM t.numbering THEN
      RAISE EXCEPTION 'template % is renumbered', t.version USING ERRCODE = 'QDSTA', DETAIL = 'TEMPLATE_RENUMBERED';
    END IF;
  END IF;
  FOR a IN WITH RECURSIVE tree AS (
      SELECT x.code, x.name, x.type, x.parent_code, x.is_posting, x.control_kind, x.term, 1 AS depth FROM app.template_accounts x
      WHERE x.template_key = t.key AND x.version = t.version AND x.parent_code IS NULL
      UNION ALL
      SELECT x.code, x.name, x.type, x.parent_code, x.is_posting, x.control_kind, x.term, tree.depth + 1 FROM app.template_accounts x
      JOIN tree ON x.parent_code = tree.code WHERE x.template_key = t.key AND x.version = t.version)
    SELECT * FROM tree ORDER BY tree.depth, tree.code LOOP
    SELECT x.id, x.type, x.is_posting, x.control_kind INTO ex FROM app.accounts x WHERE x.company_id = p_company AND upper(x.code) = upper(a.code);
    IF ex.id IS NULL THEN
      v_id := app_private.new_id();
      INSERT INTO app.accounts (company_id, id, code, name, type, parent_id, is_posting, control_kind, term)
      VALUES (p_company, v_id, CASE WHEN t.numbering = 'legacy' THEN a.code END, a.name, a.type,
        (SELECT x.id FROM app.accounts x WHERE x.company_id = p_company AND upper(x.code) = upper(a.parent_code)), a.is_posting, a.control_kind, a.term)
      RETURNING code INTO v_code;
      IF v_code <> a.code THEN
        RAISE EXCEPTION 'account % numbered %', a.code, v_code USING ERRCODE = 'QDSTA', DETAIL = 'TEMPLATE_CONFLICT';
      END IF;
    ELSIF ex.type <> a.type OR ex.is_posting <> a.is_posting OR ex.control_kind IS DISTINCT FROM a.control_kind THEN
      RAISE EXCEPTION 'account % conflicts with the template', a.code USING ERRCODE = 'QDSTA', DETAIL = 'TEMPLATE_CONFLICT';
    END IF;
  END LOOP;
  INSERT INTO app.account_determination (company_id, id, role, account_id, valid_from, created_by)
  SELECT p_company, app_private.new_id(), r.role, x.id, DATE '2000-01-01', p_user
  FROM app.template_role_accounts r JOIN app.accounts x ON x.company_id = p_company AND upper(x.code) = upper(r.code)
  WHERE r.template_key = t.key AND r.version = t.version
    AND NOT EXISTS (SELECT 1 FROM app.account_determination d WHERE d.company_id = p_company AND d.role = r.role
      AND num_nonnulls(d.branch_id, d.activity_id, d.category_id, d.warehouse_kind) = 0)
  ORDER BY r.role;
  -- R5-3: حساب الدور بنوع المخزن (مثل مخزون العبور)
  INSERT INTO app.account_determination (company_id, id, role, account_id, warehouse_kind, valid_from, created_by)
  SELECT p_company, app_private.new_id(), k.role, x.id, k.warehouse_kind, DATE '2000-01-01', p_user
  FROM app.template_kind_accounts k JOIN app.accounts x ON x.company_id = p_company AND upper(x.code) = upper(k.code)
  WHERE k.template_key = t.key AND k.version = t.version
    AND NOT EXISTS (SELECT 1 FROM app.account_determination d WHERE d.company_id = p_company AND d.role = k.role
      AND d.warehouse_kind = k.warehouse_kind AND num_nonnulls(d.branch_id, d.activity_id, d.category_id) = 0)
  ORDER BY k.role, k.warehouse_kind;
  IF pr.company_id IS NULL THEN
    INSERT INTO app.accounting_profiles (company_id, template_key, template_version) VALUES (p_company, t.key, t.version);
    v_month := 1;
  ELSE
    UPDATE app.accounting_profiles x SET template_version = t.version WHERE x.company_id = p_company;
    v_month := pr.fiscal_start_month;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.fiscal_years y WHERE y.company_id = p_company) THEN
    SELECT (now() AT TIME ZONE c.timezone)::date INTO v_today FROM app.companies c WHERE c.id = p_company;
    v_start := make_date(extract(year FROM v_today)::int - CASE WHEN extract(month FROM v_today)::int < v_month THEN 1 ELSE 0 END, v_month, 1);
    PERFORM app_private.open_fiscal_year(p_company, v_start);
  END IF;
  -- R5-6: الموافقات الافتراضية (Q15)
  PERFORM app_private.seed_approval_policies(p_company, p_user);
  RETURN t.version;
END $$;

-- المركز المالي (نسخة 0051 مع المدة): term لكل سطر، وterm_total مجموع قسمه ومدته على التقرير كله قبل التصفح.
DROP FUNCTION app.report_balance_sheet(date, uuid);
CREATE FUNCTION app.report_balance_sheet(p_as_of date, p_after uuid)
RETURNS TABLE (id uuid, code text, name text, type text, section text, term text, balance numeric(18,3), term_total numeric(18,3))
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_all boolean;
  v_branches uuid[];
  v_to date;
  v_after_code text;
BEGIN
  PERFORM app_private.require_any('reports.finance');
  v_all := app_private.scope_is_all('reports.finance');
  IF NOT v_all THEN v_branches := app_private.scope_branches('reports.finance'); END IF;
  SELECT coalesce(p_as_of, (now() AT TIME ZONE x.timezone)::date) INTO v_to FROM app.companies x WHERE x.id = c;
  IF p_after IS NOT NULL THEN
    SELECT a.code INTO v_after_code FROM app.accounts a WHERE a.company_id = c AND a.id = p_after;
    IF v_after_code IS NULL THEN RETURN; END IF;
  END IF;
  RETURN QUERY
  WITH m AS (SELECT * FROM app_private.ledger_movement(c, '-infinity'::date, v_to, v_all, v_branches, NULL)),
  b AS (
    SELECT a.id, a.code, a.name, a.type, a.term, m.debit - m.credit AS net,
      EXISTS (SELECT 1 FROM app.account_determination d JOIN app.posting_roles r ON r.key = d.role
              WHERE d.company_id = c AND d.account_id = a.id AND cardinality(r.account_types) > 1) AS signed
    FROM app.accounts a JOIN m ON m.account_id = a.id
    WHERE a.company_id = c AND m.debit - m.credit <> 0
  ),
  s AS (
    SELECT b.id, b.code, b.name, b.type, b.term,
      CASE WHEN b.type IN ('income', 'expense') THEN 'profit'
           WHEN b.signed THEN CASE WHEN b.net > 0 THEN 'asset' ELSE 'liability' END
           ELSE b.type END AS section,
      (CASE WHEN b.type IN ('income', 'expense') THEN -b.net
            WHEN b.signed THEN abs(b.net)
            WHEN b.type = 'asset' THEN b.net
            ELSE -b.net END)::numeric(18,3) AS balance
    FROM b
  ),
  w AS (SELECT s.*, sum(s.balance) OVER (PARTITION BY s.section, s.term)::numeric(18,3) AS term_total FROM s)
  SELECT w.id, w.code, w.name, w.type, w.section, w.term, w.balance, w.term_total
  FROM w
  WHERE v_after_code IS NULL OR (w.code, w.id) > (v_after_code, p_after)
  ORDER BY w.code, w.id
  LIMIT 501;
END $$;

GRANT EXECUTE ON FUNCTION app.report_balance_sheet(date, uuid) TO qayd_app;
