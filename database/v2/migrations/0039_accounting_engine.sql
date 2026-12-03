-- محرك القيود (R5-01؛ R2-04B §3–§4، R2-04 §3 و§5 بعد مراجعة R5-PLAN §6).
-- المنصة: الأدوار والأحداث ومصادرها ومتطابقاتها، والقالب العام (حسابات وأدوار وقواعد). الشركة: الملف والدليل والأبعاد
-- والفروق عن القالب (مجموعات قواعد بإصدار) واشتقاق الحساب. لا كود حساب ولا اسم قطاع في المنطق: كلها بيانات.
SET LOCAL ROLE qayd_owner;

-- المنصة ----------------------------------------------------------------
CREATE TABLE app.accounting_templates (
  key         text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  version     smallint NOT NULL CHECK (version > 0),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  review_kind text NOT NULL CHECK (review_kind IN ('claude_professional', 'licensed_accountant')),
  reviewed_at timestamptz NOT NULL,
  is_default  boolean NOT NULL DEFAULT false,
  PRIMARY KEY (key, version)
);
-- قالب افتراضي واحد للشركة الجديدة: الاسم بيانات لا كود (K6).
CREATE UNIQUE INDEX accounting_templates_default_key ON app.accounting_templates ((true)) WHERE is_default;

-- الدور: أنواع الحساب المقبولة، ونوع المراقبة (حساب مراقبة لا يقبل قيداً يدوياً، وسطره محمي في القواعد).
CREATE TABLE app.posting_roles (
  key           text NOT NULL PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  account_types text[] NOT NULL CHECK (cardinality(account_types) >= 1 AND cardinality(account_types) <= 2
                  AND account_types <@ ARRAY['asset', 'liability', 'equity', 'income', 'expense']),
  control_kind  text CHECK (control_kind IN ('inventory', 'receivable', 'payable', 'treasury', 'custody')),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired'))
);

CREATE TABLE app.accounting_event_types (
  key        text NOT NULL PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  name       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  capability text NOT NULL DEFAULT 'core' CHECK (capability ~ '^[a-z][a-z0-9_]{1,39}$'),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired'))
);
-- مصادر المبالغ والصفات المتاحة للحدث: لا صيغ ولا SQL من المستخدم.
CREATE TABLE app.accounting_event_sources (
  event_key text NOT NULL REFERENCES app.accounting_event_types (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  key       text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  kind      text NOT NULL CHECK (kind IN ('amount', 'attribute')),
  "values"  text[] NOT NULL DEFAULT '{}' CHECK ((kind = 'amount') = (cardinality("values") = 0)),
  PRIMARY KEY (event_key, key)
);
-- متطابقة: المبلغ المشتق = Σ معامل × مبلغ أساسي (مثل total = revenue − discount + tax).
CREATE TABLE app.accounting_event_identities (
  event_key   text NOT NULL,
  amount_key  text NOT NULL,
  term_key    text NOT NULL,
  coefficient smallint NOT NULL CHECK (coefficient IN (-1, 1)),
  PRIMARY KEY (event_key, amount_key, term_key),
  CHECK (amount_key <> term_key),
  FOREIGN KEY (event_key, amount_key) REFERENCES app.accounting_event_sources (event_key, key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (event_key, term_key) REFERENCES app.accounting_event_sources (event_key, key) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX accounting_event_identities_term_idx ON app.accounting_event_identities (event_key, term_key);

CREATE TABLE app.template_accounts (
  template_key  text NOT NULL,
  version       smallint NOT NULL,
  code          text NOT NULL CHECK (code ~ '^[0-9A-Za-z][0-9A-Za-z.-]{0,19}$'),
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  type          text NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
  parent_code   text,
  is_posting    boolean NOT NULL,
  control_kind  text CHECK (control_kind IN ('inventory', 'receivable', 'payable', 'treasury', 'custody')),
  PRIMARY KEY (template_key, version, code),
  FOREIGN KEY (template_key, version) REFERENCES app.accounting_templates (key, version) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (template_key, version, parent_code) REFERENCES app.template_accounts (template_key, version, code) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX template_accounts_parent_idx ON app.template_accounts (template_key, version, parent_code) WHERE parent_code IS NOT NULL;
CREATE TABLE app.template_role_accounts (
  template_key text NOT NULL,
  version      smallint NOT NULL,
  role         text NOT NULL REFERENCES app.posting_roles (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  code         text NOT NULL,
  PRIMARY KEY (template_key, version, role),
  FOREIGN KEY (template_key, version, code) REFERENCES app.template_accounts (template_key, version, code) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX template_role_accounts_code_idx ON app.template_role_accounts (template_key, version, code);
CREATE INDEX template_role_accounts_role_idx ON app.template_role_accounts (role);
CREATE TABLE app.template_rule_sets (
  template_key text NOT NULL,
  version      smallint NOT NULL,
  event_key    text NOT NULL REFERENCES app.accounting_event_types (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  PRIMARY KEY (template_key, version, event_key),
  FOREIGN KEY (template_key, version) REFERENCES app.accounting_templates (key, version) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX template_rule_sets_event_idx ON app.template_rule_sets (event_key);
CREATE TABLE app.template_rule_lines (
  template_key  text NOT NULL,
  version       smallint NOT NULL,
  event_key     text NOT NULL,
  line_no       smallint NOT NULL CHECK (line_no BETWEEN 1 AND 500),
  group_no      smallint NOT NULL CHECK (group_no BETWEEN 1 AND 50),
  side          text NOT NULL CHECK (side IN ('debit', 'credit')),
  amount_source text NOT NULL,
  role          text NOT NULL REFERENCES app.posting_roles (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  locked        boolean NOT NULL,
  PRIMARY KEY (template_key, version, event_key, line_no),
  FOREIGN KEY (template_key, version, event_key) REFERENCES app.template_rule_sets (template_key, version, event_key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (event_key, amount_source) REFERENCES app.accounting_event_sources (event_key, key) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX template_rule_lines_role_idx ON app.template_rule_lines (role);
CREATE INDEX template_rule_lines_source_idx ON app.template_rule_lines (event_key, amount_source);
CREATE TABLE app.template_rule_conditions (
  template_key text NOT NULL,
  version      smallint NOT NULL,
  event_key    text NOT NULL,
  group_no     smallint NOT NULL CHECK (group_no BETWEEN 1 AND 50),
  attribute    text NOT NULL,
  operator     text NOT NULL CHECK (operator IN ('eq', 'ne', 'in')),
  "values"     text[] NOT NULL CHECK (cardinality("values") BETWEEN 1 AND 20),
  PRIMARY KEY (template_key, version, event_key, group_no, attribute),
  FOREIGN KEY (template_key, version, event_key) REFERENCES app.template_rule_sets (template_key, version, event_key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (event_key, attribute) REFERENCES app.accounting_event_sources (event_key, key) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX template_rule_conditions_attr_idx ON app.template_rule_conditions (event_key, attribute);

-- الشركة ----------------------------------------------------------------
-- العملة الأساسية في companies.base_currency (لا تكرار). الضريبة معطّلة (Q16)، والجرد مستمر وحده.
CREATE TABLE app.accounting_profiles (
  company_id         uuid NOT NULL PRIMARY KEY REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  template_key       text NOT NULL,
  template_version   smallint NOT NULL,
  fiscal_start_month smallint NOT NULL DEFAULT 1 CHECK (fiscal_start_month BETWEEN 1 AND 12),
  inventory_method   text NOT NULL DEFAULT 'perpetual' CHECK (inventory_method = 'perpetual'),
  rounding_cap       numeric(18,3) NOT NULL DEFAULT 0.010 CHECK (rounding_cap BETWEEN 0.001 AND 1),
  tax_regime         text NOT NULL DEFAULT 'none' CHECK (tax_regime = 'none'),
  version            integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (template_key, template_version) REFERENCES app.accounting_templates (key, version) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX accounting_profiles_template_idx ON app.accounting_profiles (template_key, template_version);

-- الدليل: شجرة بلا دورات (الأب ثابت ويسبق الابن)، والأب تجميعي من نوع الابن، والمراقبة حساب ترحيل.
CREATE TABLE app.accounts (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id           uuid NOT NULL,
  code         text NOT NULL CHECK (code ~ '^[0-9A-Za-z][0-9A-Za-z.-]{0,19}$'),
  name         text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120),
  type         text NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
  parent_id    uuid,
  is_posting   boolean NOT NULL,
  control_kind text CHECK (control_kind IN ('inventory', 'receivable', 'payable', 'treasury', 'custody')),
  currency     text CHECK (currency ~ '^[A-Z]{3}$'),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version      integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK (control_kind IS NULL OR is_posting),
  CHECK (currency IS NULL OR is_posting),
  FOREIGN KEY (company_id, parent_id) REFERENCES app.accounts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX accounts_code_key ON app.accounts (company_id, upper(code));
CREATE INDEX accounts_parent_idx ON app.accounts (company_id, parent_id) WHERE parent_id IS NOT NULL;

CREATE TABLE app.cost_centers (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  code       text NOT NULL CHECK (code ~ '^[0-9A-Za-z][0-9A-Za-z.-]{0,19}$'),
  name       text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120),
  parent_id  uuid,
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, parent_id) REFERENCES app.cost_centers (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX cost_centers_code_key ON app.cost_centers (company_id, upper(code));
CREATE INDEX cost_centers_parent_idx ON app.cost_centers (company_id, parent_id) WHERE parent_id IS NOT NULL;

-- أبعاد لأي قطاع بلا أعمدة جديدة (R2-04B §4). مجموعات الأبعاد على السطر مع الأستاذ (R5-2).
CREATE TABLE app.dimension_definitions (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  key        text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  name       text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 60),
  status     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id)
);
CREATE UNIQUE INDEX dimension_definitions_key ON app.dimension_definitions (company_id, key);
CREATE TABLE app.dimension_values (
  company_id    uuid NOT NULL,
  id            uuid NOT NULL,
  definition_id uuid NOT NULL,
  code          text NOT NULL CHECK (code ~ '^[0-9A-Za-z][0-9A-Za-z.-]{0,19}$'),
  name          text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, definition_id) REFERENCES app.dimension_definitions (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX dimension_values_code_key ON app.dimension_values (company_id, definition_id, upper(code));

-- فروق الشركة عن القالب: مجموعة قواعد كاملة لحدث، بإصدار وتاريخ سريان، وتفعيل للأمام فقط.
CREATE TABLE app.posting_rule_sets (
  company_id    uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id            uuid NOT NULL,
  event_key     text NOT NULL REFERENCES app.accounting_event_types (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version       integer NOT NULL CHECK (version > 0),
  valid_from    date NOT NULL,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'validated', 'active', 'retired')),
  review_kind   text NOT NULL DEFAULT 'company_accountant' CHECK (review_kind IN ('company_accountant', 'claude_professional', 'licensed_accountant')),
  reviewed_at   timestamptz,
  drafted_by    uuid NOT NULL,
  validated_by  uuid,
  validated_at  timestamptz,
  activated_by  uuid,
  activated_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, id, event_key),
  CHECK ((status = 'draft') = (validated_at IS NULL)),
  CHECK ((status IN ('active', 'retired')) = (activated_at IS NOT NULL))
);
CREATE UNIQUE INDEX posting_rule_sets_version_key ON app.posting_rule_sets (company_id, event_key, version);
CREATE INDEX posting_rule_sets_event_idx ON app.posting_rule_sets (event_key);
CREATE INDEX posting_rule_sets_effective_idx ON app.posting_rule_sets (company_id, event_key, valid_from DESC) WHERE status = 'active';
CREATE TABLE app.posting_rule_lines (
  company_id    uuid NOT NULL,
  rule_set_id   uuid NOT NULL,
  event_key     text NOT NULL,
  line_no       smallint NOT NULL CHECK (line_no BETWEEN 1 AND 500),
  group_no      smallint NOT NULL CHECK (group_no BETWEEN 1 AND 50),
  side          text NOT NULL CHECK (side IN ('debit', 'credit')),
  amount_source text NOT NULL,
  role          text NOT NULL REFERENCES app.posting_roles (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  locked        boolean NOT NULL,
  PRIMARY KEY (company_id, rule_set_id, line_no),
  FOREIGN KEY (company_id, rule_set_id, event_key) REFERENCES app.posting_rule_sets (company_id, id, event_key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (event_key, amount_source) REFERENCES app.accounting_event_sources (event_key, key) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX posting_rule_lines_set_idx ON app.posting_rule_lines (company_id, rule_set_id, event_key);
CREATE INDEX posting_rule_lines_role_idx ON app.posting_rule_lines (role);
CREATE INDEX posting_rule_lines_source_idx ON app.posting_rule_lines (event_key, amount_source);
CREATE TABLE app.posting_conditions (
  company_id  uuid NOT NULL,
  rule_set_id uuid NOT NULL,
  event_key   text NOT NULL,
  group_no    smallint NOT NULL CHECK (group_no BETWEEN 1 AND 50),
  attribute   text NOT NULL,
  operator    text NOT NULL CHECK (operator IN ('eq', 'ne', 'in')),
  "values"    text[] NOT NULL CHECK (cardinality("values") BETWEEN 1 AND 20),
  PRIMARY KEY (company_id, rule_set_id, group_no, attribute),
  FOREIGN KEY (company_id, rule_set_id, event_key) REFERENCES app.posting_rule_sets (company_id, id, event_key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (event_key, attribute) REFERENCES app.accounting_event_sources (event_key, key) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX posting_conditions_set_idx ON app.posting_conditions (company_id, rule_set_id, event_key);
CREATE INDEX posting_conditions_attr_idx ON app.posting_conditions (event_key, attribute);

-- اشتقاق الحساب: دور + مفتاح أبعاد ← حساب، إدراج فقط بتاريخ سريان. account فارغ = إلغاء التخصيص من تاريخه.
-- الأوزان قوى 2 (فرع 8، نشاط 4، تصنيف 2، نوع مخزن 1)؛ فالتعادل لا يقع إلا لمفتاح مطابق، والفهرس الفريد يمنعه.
CREATE TABLE app.account_determination (
  company_id     uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id             uuid NOT NULL,
  role           text NOT NULL REFERENCES app.posting_roles (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  account_id     uuid,
  branch_id      uuid,
  activity_id    uuid,
  category_id    uuid,
  warehouse_kind text CHECK (warehouse_kind IN ('sales', 'central', 'transit', 'quarantine', 'damaged')),
  valid_from     date NOT NULL,
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK (account_id IS NOT NULL OR num_nonnulls(branch_id, activity_id, category_id, warehouse_kind) > 0),
  FOREIGN KEY (company_id, account_id) REFERENCES app.accounts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, activity_id) REFERENCES app.activities (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, category_id) REFERENCES app.categories (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX account_determination_key ON app.account_determination
  (company_id, role, branch_id, activity_id, category_id, warehouse_kind, valid_from) NULLS NOT DISTINCT;
CREATE INDEX account_determination_account_idx ON app.account_determination (company_id, account_id) WHERE account_id IS NOT NULL;
CREATE INDEX account_determination_branch_idx ON app.account_determination (company_id, branch_id) WHERE branch_id IS NOT NULL;
CREATE INDEX account_determination_activity_idx ON app.account_determination (company_id, activity_id) WHERE activity_id IS NOT NULL;
CREATE INDEX account_determination_category_idx ON app.account_determination (company_id, category_id) WHERE category_id IS NOT NULL;
CREATE INDEX account_determination_role_idx ON app.account_determination (role);

-- الثوابت ----------------------------------------------------------------
-- الأب تجميعي ومن نوع الابن.
CREATE FUNCTION app_private.check_account_parent() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE p record;
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    SELECT a.type, a.is_posting INTO p FROM app.accounts a WHERE a.company_id = NEW.company_id AND a.id = NEW.parent_id;
    IF FOUND AND (p.is_posting OR p.type <> NEW.type) THEN
      PERFORM app_private.invalid('parent');
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- الحساب يطابق الدور: قابل للترحيل ونشط، نوعه من أنواع الدور، ونوع مراقبته مساوٍ لنوع مراقبة الدور.
CREATE FUNCTION app_private.check_determination() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  a record;
  r record;
BEGIN
  SELECT x.account_types, x.control_kind, x.status INTO r FROM app.posting_roles x WHERE x.key = NEW.role;
  IF FOUND AND r.status <> 'active' THEN
    PERFORM app_private.invalid('role');
  END IF;
  IF NEW.account_id IS NOT NULL THEN
    SELECT x.type, x.is_posting, x.control_kind, x.status INTO a FROM app.accounts x WHERE x.company_id = NEW.company_id AND x.id = NEW.account_id;
    IF FOUND AND (NOT a.is_posting OR a.status <> 'active' OR NOT a.type = ANY (r.account_types) OR a.control_kind IS DISTINCT FROM r.control_kind) THEN
      PERFORM app_private.invalid('account');
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- حالة مجموعة القواعد للأمام فقط؛ والسريان والسطور ثابتة بعد المسودة.
CREATE FUNCTION app_private.check_rule_set_status() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NOT (OLD.status = NEW.status
       OR (OLD.status, NEW.status) IN (('draft', 'validated'), ('validated', 'active'), ('active', 'retired'))) THEN
    RAISE EXCEPTION 'rule set status % -> %', OLD.status, NEW.status USING ERRCODE = 'QDSTA', DETAIL = 'RULE_SET_STATE';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE TRIGGER t05_parent BEFORE INSERT ON app.accounts FOR EACH ROW EXECUTE FUNCTION app_private.check_account_parent();
CREATE TRIGGER t05_check BEFORE INSERT ON app.account_determination FOR EACH ROW EXECUTE FUNCTION app_private.check_determination();
CREATE TRIGGER t05_status BEFORE UPDATE ON app.posting_rule_sets FOR EACH ROW EXECUTE FUNCTION app_private.check_rule_set_status();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.posting_rule_sets FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(
  'company_id', 'id', 'event_key', 'version', 'valid_from', 'drafted_by', 'created_at');
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.accounting_profiles FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.accounting_profiles FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'created_at');
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.accounts FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.accounts FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(
  'company_id', 'id', 'code', 'type', 'parent_id', 'is_posting', 'control_kind', 'currency', 'created_at');
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.cost_centers FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.cost_centers FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'code', 'parent_id', 'created_at');
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.dimension_definitions FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.dimension_definitions FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'key', 'created_at');
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.dimension_values FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'definition_id', 'code', 'created_at');
DO $$
DECLARE t text;
BEGIN
  -- السطور والشروط والاشتقاق إدراج فقط: التغيير صف أو مجموعة جديدة
  FOREACH t IN ARRAY ARRAY['posting_rule_lines', 'posting_conditions', 'account_determination'] LOOP
    EXECUTE format('CREATE TRIGGER t40_keep BEFORE UPDATE OR DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['accounting_profiles', 'accounts', 'cost_centers', 'dimension_definitions', 'dimension_values', 'posting_rule_sets'] LOOP
    EXECUTE format('CREATE TRIGGER t40_keep BEFORE DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete()', t);
  END LOOP;
END $$;

-- المحرك (دوال نقية على بيانات المنصة) -------------------------------------
-- بنية القاعدة: المصدر مبلغ من قائمة الحدث، والدور نشط، والشرط على صفة الحدث وقيمها، ولكل شرط مجموعة فيها سطور.
-- يرجع اسم الحقل المخالف أو NULL. السطور: [{line, group, side, amount, role}]، والشروط: [{group, attribute, operator, values}].
CREATE FUNCTION app_private.rule_problem(p_event text, p_lines jsonb, p_conds jsonb) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) NOT BETWEEN 2 AND 100
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) e
       WHERE jsonb_typeof(e) <> 'object' OR (e - '{line,group,side,amount,role}'::text[]) <> '{}'::jsonb
          OR jsonb_typeof(e -> 'line') IS DISTINCT FROM 'number' OR jsonb_typeof(e -> 'group') IS DISTINCT FROM 'number'
          OR NOT CASE WHEN (e ->> 'line') ~ '^[0-9]{1,3}$' THEN (e ->> 'line')::int BETWEEN 1 AND 500 ELSE false END
          OR NOT CASE WHEN (e ->> 'group') ~ '^[0-9]{1,2}$' THEN (e ->> 'group')::int BETWEEN 1 AND 50 ELSE false END
          OR coalesce(e ->> 'side', '') NOT IN ('debit', 'credit')
          OR NOT EXISTS (SELECT 1 FROM app.accounting_event_sources s WHERE s.event_key = p_event AND s.key = e ->> 'amount' AND s.kind = 'amount')
          OR NOT EXISTS (SELECT 1 FROM app.posting_roles r WHERE r.key = e ->> 'role' AND r.status = 'active'))
     OR (SELECT count(DISTINCT e ->> 'line') FROM jsonb_array_elements(p_lines) e) <> jsonb_array_length(p_lines) THEN
    RETURN 'lines';
  END IF;
  IF jsonb_typeof(coalesce(p_conds, '[]')) <> 'array' OR jsonb_array_length(coalesce(p_conds, '[]')) > 50
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(p_conds, '[]')) e
       LEFT JOIN app.accounting_event_sources s ON s.event_key = p_event AND s.key = e ->> 'attribute' AND s.kind = 'attribute'
       WHERE jsonb_typeof(e) <> 'object' OR (e - '{group,attribute,operator,values}'::text[]) <> '{}'::jsonb
          OR jsonb_typeof(e -> 'group') IS DISTINCT FROM 'number'
          OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) l WHERE l ->> 'group' = e ->> 'group')
          OR s.key IS NULL OR coalesce(e ->> 'operator', '') NOT IN ('eq', 'ne', 'in')
          OR jsonb_typeof(e -> 'values') IS DISTINCT FROM 'array' OR jsonb_array_length(e -> 'values') NOT BETWEEN 1 AND 20
          OR (e ->> 'operator' IN ('eq', 'ne') AND jsonb_array_length(e -> 'values') <> 1)
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(e -> 'values') v WHERE jsonb_typeof(v) <> 'string' OR NOT (v #>> '{}') = ANY (s."values")))
     OR (SELECT count(DISTINCT (e ->> 'group', e ->> 'attribute')) FROM jsonb_array_elements(coalesce(p_conds, '[]')) e)
        <> jsonb_array_length(coalesce(p_conds, '[]')) THEN
    RETURN 'conditions';
  END IF;
  RETURN NULL;
END $$;

-- التوازن الرمزي: كل مجموعة تتوازن وحدها بعد تعويض المبالغ المشتقة بمتطابقات الحدث.
-- (الشرط يخص المجموعة كلها، فأي مجموعات تُطبَّق تعطي قيداً متوازناً لكل قيم المبالغ التي تحقق المتطابقات.)
CREATE FUNCTION app_private.rule_unbalanced(p_event text, p_lines jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  WITH l AS (SELECT (e ->> 'group')::int AS g, CASE e ->> 'side' WHEN 'debit' THEN 1 ELSE -1 END AS s, e ->> 'amount' AS a
             FROM jsonb_array_elements(p_lines) e),
  x AS (SELECT l.g, coalesce(i.term_key, l.a) AS k, l.s * coalesce(i.coefficient, 1) AS v
        FROM l LEFT JOIN app.accounting_event_identities i ON i.event_key = p_event AND i.amount_key = l.a)
  SELECT EXISTS (SELECT 1 FROM x GROUP BY x.g, x.k HAVING sum(x.v) <> 0)
$$;

-- سطور قالب لحدث بصيغة المحرك.
CREATE FUNCTION app_private.template_lines(p_template text, p_version smallint, p_event text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('line', l.line_no, 'group', l.group_no, 'side', l.side, 'amount', l.amount_source, 'role', l.role)
    ORDER BY l.line_no), '[]')
  FROM app.template_rule_lines l WHERE l.template_key = p_template AND l.version = p_version AND l.event_key = p_event
$$;

-- RLS --------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['accounting_profiles', 'accounts', 'cost_centers', 'dimension_definitions', 'dimension_values',
      'posting_rule_sets', 'posting_rule_lines', 'posting_conditions', 'account_determination'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- البذور: القالب العام v1 (R2-04 §5 بعد مراجعة R5-PLAN §6؛ مراجعة Claude المهنية، G1) -----------------
INSERT INTO app.accounting_templates (key, version, name, review_kind, reviewed_at, is_default) VALUES
  ('general', 1, 'عام (تجارة وخدمات)', 'claude_professional', '2026-12-03T00:00:00Z', true);

INSERT INTO app.posting_roles (key, name, account_types, control_kind) VALUES
  ('inventory', 'المخزون', '{asset}', 'inventory'),
  ('inventory_transit', 'مخزون بالطريق', '{asset}', 'inventory'),
  ('receivables', 'الذمم المدينة', '{asset}', 'receivable'),
  ('payables', 'الذمم الدائنة', '{liability}', 'payable'),
  ('treasury', 'الخزينة', '{asset}', 'treasury'),
  ('treasury_transit', 'تحويلات خزائن بالطريق', '{asset}', 'treasury'),
  ('courier_clearing', 'عهدة المندوب (موقّع)', '{asset,liability}', 'custody'),
  ('credit_loss_allowance', 'مخصص الخسائر الائتمانية', '{asset}', NULL),
  ('inventory_nrv_allowance', 'مخصص تخفيض المخزون', '{asset}', NULL),
  ('courier_claims', 'مطالبات على المندوبين', '{asset}', NULL),
  ('tax_recoverable', 'ضريبة قابلة للخصم', '{asset}', NULL),
  ('employee_advances', 'سلف الموظفين', '{asset}', NULL),
  ('supplier_advances', 'دفعات مقدمة للموردين', '{asset}', NULL),
  ('outstanding_receipts', 'مقبوضات قيد التحصيل', '{asset}', NULL),
  ('grni', 'بضاعة مستلمة لم تُفوتر', '{liability}', NULL),
  ('customer_deposits', 'عربون الزبائن', '{liability}', NULL),
  ('tax_payable', 'ضريبة مستحقة', '{liability}', NULL),
  ('payroll_payable', 'رواتب مستحقة', '{liability}', NULL),
  ('outstanding_payments', 'مدفوعات قيد الصرف', '{liability}', NULL),
  ('owner_capital', 'رأس المال', '{equity}', NULL),
  ('owner_drawings', 'المسحوبات', '{equity}', NULL),
  ('retained_earnings', 'الأرباح المحتجزة', '{equity}', NULL),
  ('opening_equity', 'أرصدة افتتاحية', '{equity}', NULL),
  ('sales_revenue', 'المبيعات', '{income}', NULL),
  ('sales_returns', 'مردودات المبيعات', '{income}', NULL),
  ('sales_discount', 'خصم المبيعات', '{income}', NULL),
  ('delivery_revenue', 'إيراد التوصيل', '{income}', NULL),
  ('inventory_overage', 'فائض المخزون', '{income}', NULL),
  ('deposit_forfeit', 'عربون مصادَر', '{income}', NULL),
  ('other_income', 'إيرادات أخرى', '{income}', NULL),
  ('cogs', 'تكلفة المبيعات', '{expense}', NULL),
  ('purchase_variance', 'فروق أسعار الشراء', '{expense}', NULL),
  ('inventory_writedown', 'تخفيض المخزون إلى صافي القيمة', '{expense}', NULL),
  ('inventory_shrinkage', 'عجز وتلف المخزون', '{expense}', NULL),
  ('payroll_expense', 'الرواتب', '{expense}', NULL),
  ('expense_general', 'مصروفات عامة', '{expense}', NULL),
  ('maintenance_cost', 'تكلفة الصيانة', '{expense}', NULL),
  ('channel_fees', 'عمولات قنوات الدفع', '{expense}', NULL),
  ('delivery_expense', 'مصروف التوصيل', '{expense}', NULL),
  ('courier_loss', 'خسائر المندوبين', '{expense}', NULL),
  ('credit_loss_expense', 'خسائر ائتمانية', '{expense}', NULL),
  ('cash_over_short', 'فروق الصندوق', '{expense,income}', NULL),
  ('rounding', 'فروق التقريب', '{expense,income}', NULL),
  ('fx_realized', 'فروق العملة المحققة', '{expense,income}', NULL),
  ('fx_unrealized', 'فروق العملة غير المحققة', '{expense,income}', NULL);

-- الدليل: آباء تجميعية، وحساب ترحيل لكل دور (والبنك بلا دور: خزائن R5-4).
INSERT INTO app.template_accounts (template_key, version, code, name, type, parent_code, is_posting, control_kind) VALUES
  ('general', 1, '1', 'الأصول', 'asset', NULL, false, NULL),
  ('general', 1, '2', 'الالتزامات', 'liability', NULL, false, NULL),
  ('general', 1, '3', 'حقوق الملكية', 'equity', NULL, false, NULL),
  ('general', 1, '4', 'الإيرادات', 'income', NULL, false, NULL),
  ('general', 1, '5', 'المصروفات', 'expense', NULL, false, NULL);
INSERT INTO app.template_accounts (template_key, version, code, name, type, parent_code, is_posting, control_kind)
SELECT 'general', 1, x.code, x.name, r.account_types[1], left(x.code, 1), true, r.control_kind
FROM (VALUES
  ('1101', 'الصندوق', 'treasury'), ('1102', 'البنك', NULL), ('1103', 'تحويلات خزائن بالطريق', 'treasury_transit'),
  ('1110', 'الذمم المدينة', 'receivables'), ('1111', 'مخصص الخسائر الائتمانية', 'credit_loss_allowance'),
  ('1120', 'المخزون', 'inventory'), ('1121', 'مخزون بالطريق', 'inventory_transit'), ('1122', 'مخصص تخفيض المخزون', 'inventory_nrv_allowance'),
  ('1130', 'عهدة المندوبين', 'courier_clearing'), ('1131', 'مطالبات على المندوبين', 'courier_claims'),
  ('1140', 'ضريبة قابلة للخصم', 'tax_recoverable'), ('1150', 'سلف الموظفين', 'employee_advances'),
  ('1151', 'دفعات مقدمة للموردين', 'supplier_advances'), ('1160', 'مقبوضات قيد التحصيل', 'outstanding_receipts'),
  ('2101', 'الذمم الدائنة', 'payables'), ('2102', 'بضاعة مستلمة لم تُفوتر', 'grni'), ('2110', 'عربون الزبائن', 'customer_deposits'),
  ('2120', 'ضريبة مستحقة', 'tax_payable'), ('2130', 'رواتب مستحقة', 'payroll_payable'), ('2140', 'مدفوعات قيد الصرف', 'outstanding_payments'),
  ('3101', 'رأس المال', 'owner_capital'), ('3102', 'المسحوبات', 'owner_drawings'), ('3110', 'الأرباح المحتجزة', 'retained_earnings'),
  ('3120', 'أرصدة افتتاحية', 'opening_equity'),
  ('4101', 'المبيعات', 'sales_revenue'), ('4102', 'مردودات المبيعات', 'sales_returns'), ('4103', 'خصم المبيعات', 'sales_discount'),
  ('4110', 'إيراد التوصيل', 'delivery_revenue'), ('4120', 'فائض المخزون', 'inventory_overage'), ('4130', 'عربون مصادَر', 'deposit_forfeit'),
  ('4190', 'إيرادات أخرى', 'other_income'),
  ('5101', 'تكلفة المبيعات', 'cogs'), ('5102', 'فروق أسعار الشراء', 'purchase_variance'), ('5103', 'تخفيض المخزون', 'inventory_writedown'),
  ('5110', 'عجز وتلف المخزون', 'inventory_shrinkage'), ('5120', 'الرواتب', 'payroll_expense'), ('5130', 'مصروفات عامة', 'expense_general'),
  ('5131', 'تكلفة الصيانة', 'maintenance_cost'), ('5140', 'عمولات قنوات الدفع', 'channel_fees'), ('5141', 'مصروف التوصيل', 'delivery_expense'),
  ('5150', 'خسائر المندوبين', 'courier_loss'), ('5160', 'خسائر ائتمانية', 'credit_loss_expense'), ('5170', 'فروق الصندوق', 'cash_over_short'),
  ('5180', 'فروق التقريب', 'rounding'), ('5190', 'فروق العملة المحققة', 'fx_realized'), ('5191', 'فروق العملة غير المحققة', 'fx_unrealized')
) AS x (code, name, role)
JOIN app.posting_roles r ON r.key = coalesce(x.role, 'treasury');
INSERT INTO app.template_role_accounts (template_key, version, role, code)
SELECT 'general', 1, x.role, x.code FROM (VALUES
  ('treasury', '1101'), ('treasury_transit', '1103'), ('receivables', '1110'), ('credit_loss_allowance', '1111'), ('inventory', '1120'),
  ('inventory_transit', '1121'), ('inventory_nrv_allowance', '1122'), ('courier_clearing', '1130'), ('courier_claims', '1131'),
  ('tax_recoverable', '1140'), ('employee_advances', '1150'), ('supplier_advances', '1151'), ('outstanding_receipts', '1160'),
  ('payables', '2101'), ('grni', '2102'), ('customer_deposits', '2110'), ('tax_payable', '2120'), ('payroll_payable', '2130'),
  ('outstanding_payments', '2140'), ('owner_capital', '3101'), ('owner_drawings', '3102'), ('retained_earnings', '3110'),
  ('opening_equity', '3120'), ('sales_revenue', '4101'), ('sales_returns', '4102'), ('sales_discount', '4103'),
  ('delivery_revenue', '4110'), ('inventory_overage', '4120'), ('deposit_forfeit', '4130'), ('other_income', '4190'),
  ('cogs', '5101'), ('purchase_variance', '5102'), ('inventory_writedown', '5103'), ('inventory_shrinkage', '5110'),
  ('payroll_expense', '5120'), ('expense_general', '5130'), ('maintenance_cost', '5131'), ('channel_fees', '5140'),
  ('delivery_expense', '5141'), ('courier_loss', '5150'), ('credit_loss_expense', '5160'), ('cash_over_short', '5170'),
  ('rounding', '5180'), ('fx_realized', '5190'), ('fx_unrealized', '5191')
) AS x (role, code);

-- الأحداث ومصادرها (مبالغ وصفات بقيمها) ومتطابقاتها.
INSERT INTO app.accounting_event_types (key, name) VALUES
  ('sale', 'بيع'), ('sale_return', 'مرتجع بيع'), ('deposit_received', 'عربون حجز'), ('deposit_refunded', 'رد عربون'),
  ('deposit_forfeited', 'مصادرة عربون'), ('courier_dispatched', 'تسليم للمندوب'), ('courier_delivered', 'تم التسليم'),
  ('courier_returned', 'رجوع قبل البيع'), ('courier_settled', 'توريد المندوب'), ('courier_fee', 'رسم أو عمولة مندوب'),
  ('purchase_receipt', 'استلام شراء'), ('purchase_invoice', 'فاتورة شراء'), ('purchase_return', 'مرتجع مورد'),
  ('stock_transfer_out', 'تحويل مخزون: إرسال'), ('stock_transfer_in', 'تحويل مخزون: استلام'), ('stock_gain', 'فائض مخزون'),
  ('stock_loss', 'عجز أو تلف أو فقد مخزون'), ('stock_opening', 'مخزون افتتاحي'), ('expense', 'مصروف'),
  ('payroll_accrued', 'استحقاق رواتب'), ('payroll_paid', 'دفع رواتب'), ('advance_granted', 'سلفة موظف'),
  ('treasury_transfer_out', 'تحويل خزائن: إرسال'), ('treasury_transfer_in', 'تحويل خزائن: استلام'),
  ('cash_count_difference', 'فرق عد الصندوق'), ('customer_receipt', 'قبض من زبون'), ('supplier_payment', 'دفع لمورد'),
  ('owner_capital', 'رأس مال من المالك'), ('owner_drawing', 'مسحوبات المالك');
INSERT INTO app.accounting_event_sources (event_key, key, kind, "values")
SELECT x.event, x.key, x.kind, x.vals FROM (VALUES
  ('sale', 'revenue', 'amount', '{}'::text[]), ('sale', 'discount', 'amount', '{}'), ('sale', 'tax', 'amount', '{}'),
  ('sale', 'total', 'amount', '{}'), ('sale', 'cost', 'amount', '{}'), ('sale', 'settlement', 'attribute', '{cash,credit}'),
  ('sale_return', 'revenue', 'amount', '{}'), ('sale_return', 'discount', 'amount', '{}'), ('sale_return', 'tax', 'amount', '{}'),
  ('sale_return', 'total', 'amount', '{}'), ('sale_return', 'cost', 'amount', '{}'), ('sale_return', 'settlement', 'attribute', '{cash,credit}'),
  ('courier_delivered', 'collected', 'amount', '{}'), ('courier_delivered', 'deposit', 'amount', '{}'),
  ('courier_delivered', 'revenue', 'amount', '{}'), ('courier_delivered', 'tax', 'amount', '{}'), ('courier_delivered', 'cost', 'amount', '{}'),
  ('purchase_invoice', 'goods', 'amount', '{}'), ('purchase_invoice', 'tax', 'amount', '{}'), ('purchase_invoice', 'total', 'amount', '{}'),
  ('expense', 'net', 'amount', '{}'), ('expense', 'tax', 'amount', '{}'), ('expense', 'total', 'amount', '{}'),
  ('expense', 'settlement', 'attribute', '{cash,credit}'),
  ('payroll_paid', 'payable', 'amount', '{}'), ('payroll_paid', 'advances', 'amount', '{}'), ('payroll_paid', 'net', 'amount', '{}'),
  ('cash_count_difference', 'amount', 'amount', '{}'), ('cash_count_difference', 'direction', 'attribute', '{short,over}')
) AS x (event, key, kind, vals)
UNION ALL
SELECT e.key, 'amount', 'amount', '{}' FROM app.accounting_event_types e
WHERE e.key NOT IN ('sale', 'sale_return', 'courier_delivered', 'purchase_invoice', 'expense', 'payroll_paid', 'cash_count_difference');
INSERT INTO app.accounting_event_identities (event_key, amount_key, term_key, coefficient) VALUES
  ('sale', 'total', 'revenue', 1), ('sale', 'total', 'discount', -1), ('sale', 'total', 'tax', 1),
  ('sale_return', 'total', 'revenue', 1), ('sale_return', 'total', 'discount', -1), ('sale_return', 'total', 'tax', 1),
  ('courier_delivered', 'revenue', 'collected', 1), ('courier_delivered', 'revenue', 'deposit', 1), ('courier_delivered', 'revenue', 'tax', -1),
  ('purchase_invoice', 'total', 'goods', 1), ('purchase_invoice', 'total', 'tax', 1),
  ('expense', 'total', 'net', 1), ('expense', 'total', 'tax', 1),
  ('payroll_paid', 'payable', 'net', 1), ('payroll_paid', 'payable', 'advances', 1);

-- القواعد: (حدث، سطر، مجموعة، جانب، مبلغ، دور). السطر المحمي = دور مراقبة.
INSERT INTO app.template_rule_sets (template_key, version, event_key) SELECT 'general', 1, key FROM app.accounting_event_types;
INSERT INTO app.template_rule_lines (template_key, version, event_key, line_no, group_no, side, amount_source, role, locked)
SELECT 'general', 1, x.event, x.line, x.grp, CASE x.side WHEN 'D' THEN 'debit' ELSE 'credit' END, x.amount, x.role, r.control_kind IS NOT NULL
FROM (VALUES
  ('sale', 1, 1, 'D', 'total', 'treasury'), ('sale', 2, 1, 'C', 'revenue', 'sales_revenue'), ('sale', 3, 1, 'D', 'discount', 'sales_discount'),
  ('sale', 4, 1, 'C', 'tax', 'tax_payable'),
  ('sale', 5, 2, 'D', 'total', 'receivables'), ('sale', 6, 2, 'C', 'revenue', 'sales_revenue'), ('sale', 7, 2, 'D', 'discount', 'sales_discount'),
  ('sale', 8, 2, 'C', 'tax', 'tax_payable'),
  ('sale', 9, 3, 'D', 'cost', 'cogs'), ('sale', 10, 3, 'C', 'cost', 'inventory'),
  ('sale_return', 1, 1, 'D', 'revenue', 'sales_returns'), ('sale_return', 2, 1, 'C', 'discount', 'sales_discount'),
  ('sale_return', 3, 1, 'D', 'tax', 'tax_payable'), ('sale_return', 4, 1, 'C', 'total', 'treasury'),
  ('sale_return', 5, 2, 'D', 'revenue', 'sales_returns'), ('sale_return', 6, 2, 'C', 'discount', 'sales_discount'),
  ('sale_return', 7, 2, 'D', 'tax', 'tax_payable'), ('sale_return', 8, 2, 'C', 'total', 'receivables'),
  ('sale_return', 9, 3, 'D', 'cost', 'inventory'), ('sale_return', 10, 3, 'C', 'cost', 'cogs'),
  ('deposit_received', 1, 1, 'D', 'amount', 'treasury'), ('deposit_received', 2, 1, 'C', 'amount', 'customer_deposits'),
  ('deposit_refunded', 1, 1, 'D', 'amount', 'customer_deposits'), ('deposit_refunded', 2, 1, 'C', 'amount', 'treasury'),
  ('deposit_forfeited', 1, 1, 'D', 'amount', 'customer_deposits'), ('deposit_forfeited', 2, 1, 'C', 'amount', 'deposit_forfeit'),
  ('courier_dispatched', 1, 1, 'D', 'amount', 'inventory_transit'), ('courier_dispatched', 2, 1, 'C', 'amount', 'inventory'),
  ('courier_delivered', 1, 1, 'D', 'collected', 'courier_clearing'), ('courier_delivered', 2, 1, 'D', 'deposit', 'customer_deposits'),
  ('courier_delivered', 3, 1, 'C', 'revenue', 'sales_revenue'), ('courier_delivered', 4, 1, 'C', 'tax', 'tax_payable'),
  ('courier_delivered', 5, 2, 'D', 'cost', 'cogs'), ('courier_delivered', 6, 2, 'C', 'cost', 'inventory_transit'),
  ('courier_returned', 1, 1, 'D', 'amount', 'inventory'), ('courier_returned', 2, 1, 'C', 'amount', 'inventory_transit'),
  ('courier_settled', 1, 1, 'D', 'amount', 'treasury'), ('courier_settled', 2, 1, 'C', 'amount', 'courier_clearing'),
  ('courier_fee', 1, 1, 'D', 'amount', 'delivery_expense'), ('courier_fee', 2, 1, 'C', 'amount', 'courier_clearing'),
  ('purchase_receipt', 1, 1, 'D', 'amount', 'inventory'), ('purchase_receipt', 2, 1, 'C', 'amount', 'grni'),
  ('purchase_invoice', 1, 1, 'D', 'goods', 'grni'), ('purchase_invoice', 2, 1, 'D', 'tax', 'tax_recoverable'),
  ('purchase_invoice', 3, 1, 'C', 'total', 'payables'),
  ('purchase_return', 1, 1, 'D', 'amount', 'payables'), ('purchase_return', 2, 1, 'C', 'amount', 'inventory'),
  ('stock_transfer_out', 1, 1, 'D', 'amount', 'inventory_transit'), ('stock_transfer_out', 2, 1, 'C', 'amount', 'inventory'),
  ('stock_transfer_in', 1, 1, 'D', 'amount', 'inventory'), ('stock_transfer_in', 2, 1, 'C', 'amount', 'inventory_transit'),
  ('stock_gain', 1, 1, 'D', 'amount', 'inventory'), ('stock_gain', 2, 1, 'C', 'amount', 'inventory_overage'),
  ('stock_loss', 1, 1, 'D', 'amount', 'inventory_shrinkage'), ('stock_loss', 2, 1, 'C', 'amount', 'inventory'),
  ('stock_opening', 1, 1, 'D', 'amount', 'inventory'), ('stock_opening', 2, 1, 'C', 'amount', 'opening_equity'),
  ('expense', 1, 1, 'D', 'net', 'expense_general'), ('expense', 2, 1, 'D', 'tax', 'tax_recoverable'), ('expense', 3, 1, 'C', 'total', 'treasury'),
  ('expense', 4, 2, 'D', 'net', 'expense_general'), ('expense', 5, 2, 'D', 'tax', 'tax_recoverable'), ('expense', 6, 2, 'C', 'total', 'payables'),
  ('payroll_accrued', 1, 1, 'D', 'amount', 'payroll_expense'), ('payroll_accrued', 2, 1, 'C', 'amount', 'payroll_payable'),
  ('payroll_paid', 1, 1, 'D', 'payable', 'payroll_payable'), ('payroll_paid', 2, 1, 'C', 'net', 'treasury'),
  ('payroll_paid', 3, 1, 'C', 'advances', 'employee_advances'),
  ('advance_granted', 1, 1, 'D', 'amount', 'employee_advances'), ('advance_granted', 2, 1, 'C', 'amount', 'treasury'),
  ('treasury_transfer_out', 1, 1, 'D', 'amount', 'treasury_transit'), ('treasury_transfer_out', 2, 1, 'C', 'amount', 'treasury'),
  ('treasury_transfer_in', 1, 1, 'D', 'amount', 'treasury'), ('treasury_transfer_in', 2, 1, 'C', 'amount', 'treasury_transit'),
  ('cash_count_difference', 1, 1, 'D', 'amount', 'cash_over_short'), ('cash_count_difference', 2, 1, 'C', 'amount', 'treasury'),
  ('cash_count_difference', 3, 2, 'D', 'amount', 'treasury'), ('cash_count_difference', 4, 2, 'C', 'amount', 'cash_over_short'),
  ('customer_receipt', 1, 1, 'D', 'amount', 'treasury'), ('customer_receipt', 2, 1, 'C', 'amount', 'receivables'),
  ('supplier_payment', 1, 1, 'D', 'amount', 'payables'), ('supplier_payment', 2, 1, 'C', 'amount', 'treasury'),
  ('owner_capital', 1, 1, 'D', 'amount', 'treasury'), ('owner_capital', 2, 1, 'C', 'amount', 'owner_capital'),
  ('owner_drawing', 1, 1, 'D', 'amount', 'owner_drawings'), ('owner_drawing', 2, 1, 'C', 'amount', 'treasury')
) AS x (event, line, grp, side, amount, role)
JOIN app.posting_roles r ON r.key = x.role;
INSERT INTO app.template_rule_conditions (template_key, version, event_key, group_no, attribute, operator, "values") VALUES
  ('general', 1, 'sale', 1, 'settlement', 'eq', '{cash}'), ('general', 1, 'sale', 2, 'settlement', 'eq', '{credit}'),
  ('general', 1, 'sale_return', 1, 'settlement', 'eq', '{cash}'), ('general', 1, 'sale_return', 2, 'settlement', 'eq', '{credit}'),
  ('general', 1, 'expense', 1, 'settlement', 'eq', '{cash}'), ('general', 1, 'expense', 2, 'settlement', 'eq', '{credit}'),
  ('general', 1, 'cash_count_difference', 1, 'direction', 'eq', '{short}'), ('general', 1, 'cash_count_difference', 2, 'direction', 'eq', '{over}');

-- برهان البذور: المتطابقات على مبالغ أساسية، وكل قاعدة قالب سليمة البنية ومتوازنة، ولكل دور فيها حساب يطابقه.
DO $$
DECLARE
  t record;
  bad text;
BEGIN
  IF EXISTS (SELECT 1 FROM app.accounting_event_identities i JOIN app.accounting_event_identities j
             ON j.event_key = i.event_key AND j.amount_key = i.term_key) THEN
    RAISE EXCEPTION 'identity term is derived';
  END IF;
  FOR t IN SELECT s.template_key, s.version, s.event_key FROM app.template_rule_sets s LOOP
    bad := app_private.rule_problem(t.event_key, app_private.template_lines(t.template_key, t.version, t.event_key),
      (SELECT coalesce(jsonb_agg(jsonb_build_object('group', c.group_no, 'attribute', c.attribute, 'operator', c.operator, 'values', to_jsonb(c."values"))), '[]')
       FROM app.template_rule_conditions c WHERE c.template_key = t.template_key AND c.version = t.version AND c.event_key = t.event_key));
    IF bad IS NOT NULL OR app_private.rule_unbalanced(t.event_key, app_private.template_lines(t.template_key, t.version, t.event_key)) THEN
      RAISE EXCEPTION 'template rule % % is invalid (%)', t.template_key, t.event_key, coalesce(bad, 'unbalanced');
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM app.template_rule_lines l WHERE NOT EXISTS (SELECT 1 FROM app.template_role_accounts r
             WHERE r.template_key = l.template_key AND r.version = l.version AND r.role = l.role)) THEN
    RAISE EXCEPTION 'template role without account';
  END IF;
  IF EXISTS (SELECT 1 FROM app.template_role_accounts r JOIN app.template_accounts a USING (template_key, version, code)
             JOIN app.posting_roles p ON p.key = r.role
             WHERE NOT a.is_posting OR NOT a.type = ANY (p.account_types) OR a.control_kind IS DISTINCT FROM p.control_kind) THEN
    RAISE EXCEPTION 'template account does not fit its role';
  END IF;
END $$;

-- بيانات المنصة: قراءة للمالك، والكتابة بترحيل فقط.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['accounting_templates', 'posting_roles', 'accounting_event_types', 'accounting_event_sources',
      'accounting_event_identities', 'template_accounts', 'template_role_accounts', 'template_rule_sets', 'template_rule_lines',
      'template_rule_conditions'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY catalog_read ON app.%I FOR SELECT TO qayd_owner USING (true)', t);
  END LOOP;
END $$;
