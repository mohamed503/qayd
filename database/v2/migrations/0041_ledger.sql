-- الأستاذ العام (R5-02؛ R2-04 §3–§4 و§8، R2-05): السنوات والفترات وقفل الفرع، مجموعات الأبعاد،
-- القيود والسطور إدراج فقط بتوازن مؤجل لكل قيد، ودوال الترحيل والعكس والقيد اليدوي.
SET LOCAL ROLE qayd_owner;

-- قيمة البُعد تتبع تعريفها بمفتاح أجنبي مركب
ALTER TABLE app.dimension_values
  ADD CONSTRAINT dimension_values_def_id_key UNIQUE (company_id, definition_id, id);

-- السنوات المالية والفترات وقفل الفرع ---------------------------------------
CREATE TABLE app.fiscal_years (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  start_date date NOT NULL,
  end_date   date NOT NULL,
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, start_date),
  CHECK (end_date = (start_date + interval '1 year' - interval '1 day')::date)
);

CREATE TABLE app.periods (
  company_id     uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id             uuid NOT NULL,
  fiscal_year_id uuid NOT NULL,
  no             smallint NOT NULL CHECK (no >= 1 AND no <= 12),
  start_date     date NOT NULL,
  end_date       date NOT NULL,
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'soft_closed', 'closed')),
  version        integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, fiscal_year_id, no),
  UNIQUE (company_id, start_date),
  CHECK (end_date >= start_date),
  FOREIGN KEY (company_id, fiscal_year_id) REFERENCES app.fiscal_years (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

CREATE TABLE app.branch_locks (
  company_id     uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  branch_id      uuid NOT NULL,
  locked_through date NOT NULL,
  version        integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, branch_id),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);

-- مجموعات الأبعاد والأبعاد الإلزامية على الحساب (B17) -----------------------
CREATE TABLE app.dimension_sets (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  signature  text NOT NULL CHECK (char_length(signature) >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, signature)
);

CREATE TABLE app.dimension_set_items (
  company_id    uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  set_id        uuid NOT NULL,
  definition_id uuid NOT NULL,
  value_id      uuid NOT NULL,
  PRIMARY KEY (company_id, set_id, definition_id),
  FOREIGN KEY (company_id, set_id) REFERENCES app.dimension_sets (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, definition_id) REFERENCES app.dimension_definitions (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, definition_id, value_id) REFERENCES app.dimension_values (company_id, definition_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX dimension_set_items_def_val_idx ON app.dimension_set_items (company_id, definition_id, value_id);

CREATE TABLE app.account_dimension_rules (
  company_id    uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  account_id    uuid NOT NULL,
  definition_id uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, account_id, definition_id),
  FOREIGN KEY (company_id, account_id) REFERENCES app.accounts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, definition_id) REFERENCES app.dimension_definitions (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX account_dimension_rules_def_idx ON app.account_dimension_rules (company_id, definition_id);

-- القيود والسطور (إدراج فقط؛ التوازن عند COMMIT) ----------------------------
CREATE TABLE app.journal_entries (
  company_id       uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id               uuid NOT NULL,
  book             text NOT NULL DEFAULT 'main' CHECK (book IN ('main', 'tax')),
  kind             text NOT NULL CHECK (kind IN ('event', 'manual', 'reversal')),
  branch_id        uuid NOT NULL,
  year             smallint NOT NULL CHECK (year >= 2000 AND year <= 2199),
  no               bigint NOT NULL CHECK (no > 0),
  entry_date       date NOT NULL,
  period_id        uuid NOT NULL,
  posted_at        timestamptz NOT NULL DEFAULT now(),
  posted_txid      xid8 NOT NULL DEFAULT pg_current_xact_id(),
  actor_id         uuid NOT NULL,
  operation_id     uuid NOT NULL,
  entry_seq        smallint NOT NULL DEFAULT 1 CHECK (entry_seq >= 1 AND entry_seq <= 50),
  event_key        text REFERENCES app.accounting_event_types (key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  source_type      text CHECK (source_type IS NULL OR source_type ~ '^[a-z_]{2,40}$'),
  source_id        uuid,
  rule_source      text CHECK (rule_source IS NULL OR rule_source IN ('company', 'template')),
  rule_set_id      uuid,
  template_key     text,
  template_version smallint,
  reverses_id      uuid,
  description      text CHECK (description IS NULL OR (char_length(description) >= 1 AND char_length(description) <= 300)),
  reason           text CHECK (reason IS NULL OR (char_length(reason) >= 3 AND char_length(reason) <= 300)),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, branch_id, book, year, no),
  UNIQUE (company_id, operation_id, entry_seq),
  UNIQUE (company_id, reverses_id),
  CHECK ((source_type IS NULL) = (source_id IS NULL)),
  CHECK (kind <> 'event' OR (event_key IS NOT NULL AND source_type IS NOT NULL AND rule_source IS NOT NULL AND reverses_id IS NULL)),
  CHECK (kind <> 'manual' OR (event_key IS NULL AND rule_source IS NULL AND reverses_id IS NULL AND reason IS NOT NULL)),
  CHECK (kind <> 'reversal' OR (reverses_id IS NOT NULL AND reason IS NOT NULL)),
  CHECK (rule_source IS NULL OR (rule_source = 'company' AND rule_set_id IS NOT NULL AND template_key IS NULL AND template_version IS NULL)
         OR (rule_source = 'template' AND rule_set_id IS NULL AND template_key IS NOT NULL AND template_version IS NOT NULL)),
  CHECK (rule_source IS NOT NULL OR (rule_set_id IS NULL AND template_key IS NULL AND template_version IS NULL)),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, period_id) REFERENCES app.periods (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, rule_set_id) REFERENCES app.posting_rule_sets (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (template_key, template_version) REFERENCES app.accounting_templates (key, version) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, reverses_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX journal_entries_date_idx ON app.journal_entries (company_id, entry_date, id);
CREATE INDEX journal_entries_source_idx ON app.journal_entries (company_id, source_type, source_id);
CREATE INDEX journal_entries_period_idx ON app.journal_entries (company_id, period_id);
CREATE INDEX journal_entries_rule_set_idx ON app.journal_entries (company_id, rule_set_id);
CREATE INDEX journal_entries_template_idx ON app.journal_entries (template_key, template_version);
CREATE INDEX journal_entries_event_idx ON app.journal_entries (event_key);

CREATE TABLE app.journal_lines (
  company_id       uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  entry_id         uuid NOT NULL,
  line_no          smallint NOT NULL CHECK (line_no >= 1 AND line_no <= 500),
  id               uuid NOT NULL DEFAULT app_private.new_id(),
  book             text NOT NULL CHECK (book IN ('main', 'tax')),
  entry_date       date NOT NULL,
  account_id       uuid NOT NULL,
  amount           numeric(18,3) NOT NULL CHECK (amount <> 0),
  currency         text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  amount_tx        numeric(18,6) NOT NULL CHECK (amount_tx <> 0),
  rate             numeric(20,10) NOT NULL CHECK (rate > 0),
  branch_id        uuid NOT NULL,
  activity_id      uuid,
  cost_center_id   uuid,
  dimension_set_id uuid,
  warehouse_id     uuid,
  rule_set_version integer CHECK (rule_set_version IS NULL OR rule_set_version > 0),
  rule_line        smallint CHECK (rule_line IS NULL OR (rule_line >= 1 AND rule_line <= 500)),
  memo             text CHECK (memo IS NULL OR (char_length(memo) >= 1 AND char_length(memo) <= 200)),
  PRIMARY KEY (company_id, entry_id, line_no),
  UNIQUE (company_id, id), -- مؤشر ترقيم كشف الحساب لكل سطر (مراجعة R5-2: قيد بسطرين على الحساب نفسه)
  CHECK ((rule_set_version IS NULL) = (rule_line IS NULL)),
  FOREIGN KEY (company_id, entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, account_id) REFERENCES app.accounts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, activity_id) REFERENCES app.activities (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, cost_center_id) REFERENCES app.cost_centers (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, dimension_set_id) REFERENCES app.dimension_sets (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX journal_lines_account_idx ON app.journal_lines (company_id, account_id, entry_date, entry_id, line_no);
CREATE INDEX journal_lines_branch_idx ON app.journal_lines (company_id, branch_id);
CREATE INDEX journal_lines_activity_idx ON app.journal_lines (company_id, activity_id);
CREATE INDEX journal_lines_cost_center_idx ON app.journal_lines (company_id, cost_center_id);
CREATE INDEX journal_lines_dimension_set_idx ON app.journal_lines (company_id, dimension_set_id);
CREATE INDEX journal_lines_warehouse_idx ON app.journal_lines (company_id, warehouse_id);

-- القوادح وحراسة الدفتر ----------------------------------------------------
CREATE FUNCTION app_private.forbid_update() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'rows of % are never updated', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;

-- السنوات بلا تداخل ولا فجوة وتبدأ في أول شهر السنة المالية
CREATE FUNCTION app_private.check_fiscal_year() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_month smallint;
  v_last date;
BEGIN
  SELECT p.fiscal_start_month INTO v_month FROM app.accounting_profiles p WHERE p.company_id = NEW.company_id;
  IF v_month IS NOT NULL AND (extract(month FROM NEW.start_date)::smallint <> v_month OR extract(day FROM NEW.start_date)::int <> 1) THEN
    PERFORM app_private.invalid('start_date');
  END IF;
  IF NEW.end_date <> (NEW.start_date + interval '1 year' - interval '1 day')::date THEN
    PERFORM app_private.invalid('end_date');
  END IF;
  SELECT max(y.end_date) INTO v_last FROM app.fiscal_years y WHERE y.company_id = NEW.company_id;
  IF v_last IS NOT NULL AND NEW.start_date <> v_last + 1 THEN
    PERFORM app_private.invalid('start_date');
  END IF;
  RETURN NEW;
END $$;

-- السطر يُدرج فقط في معاملة رأسه، ويطابق الدفتر والتاريخ، والحساب صالح، ومراقبة المخزون لها مخزن.
CREATE FUNCTION app_private.check_journal_line() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  h record;
  a record;
BEGIN
  SELECT e.book, e.entry_date, e.posted_txid INTO h
  FROM app.journal_entries e WHERE e.company_id = NEW.company_id AND e.id = NEW.entry_id;
  IF NOT FOUND OR h.posted_txid <> pg_current_xact_id() THEN
    RAISE EXCEPTION 'ledger line outside entry transaction' USING ERRCODE = 'QDSTA', DETAIL = 'LEDGER_LINE_OUTSIDE_ENTRY';
  END IF;
  IF NEW.book <> h.book OR NEW.entry_date <> h.entry_date THEN
    RAISE EXCEPTION 'journal line mismatches entry header' USING ERRCODE = 'check_violation';
  END IF;
  SELECT x.is_posting, x.status, x.control_kind INTO a
  FROM app.accounts x WHERE x.company_id = NEW.company_id AND x.id = NEW.account_id;
  IF NOT FOUND OR NOT a.is_posting OR a.status <> 'active' THEN
    RAISE EXCEPTION 'account is not postable' USING ERRCODE = 'check_violation';
  END IF;
  IF (coalesce(a.control_kind = 'inventory', false)) IS DISTINCT FROM (NEW.warehouse_id IS NOT NULL) THEN
    RAISE EXCEPTION 'inventory control account requires warehouse' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- شبكة أمان التوازن عند COMMIT (مؤجلة: تعمل بهوية qayd_app فتحتاج SECURITY DEFINER)
CREATE FUNCTION app_private.check_journal_balance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_cnt integer;
  v_sum numeric(18,3);
BEGIN
  SELECT count(*)::integer, coalesce(sum(l.amount), 0) INTO v_cnt, v_sum
  FROM app.journal_lines l WHERE l.company_id = NEW.company_id AND l.entry_id = NEW.id;
  IF v_cnt < 2 OR v_sum <> 0 THEN
    RAISE EXCEPTION 'journal entry unbalanced' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER t05_year BEFORE INSERT ON app.fiscal_years FOR EACH ROW EXECUTE FUNCTION app_private.check_fiscal_year();
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.fiscal_years FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.fiscal_years FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'start_date', 'end_date', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.fiscal_years FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.periods FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.periods FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'fiscal_year_id', 'no', 'start_date', 'end_date', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.periods FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.branch_locks FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.branch_locks FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'branch_id', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.branch_locks FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

CREATE TRIGGER t40_keep BEFORE UPDATE OR DELETE ON app.dimension_sets FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t40_keep BEFORE UPDATE OR DELETE ON app.dimension_set_items FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t40_keep BEFORE UPDATE OR DELETE ON app.account_dimension_rules FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.journal_entries FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_no_delete BEFORE DELETE ON app.journal_entries FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t41_no_trunc BEFORE TRUNCATE ON app.journal_entries FOR EACH STATEMENT EXECUTE FUNCTION app_private.forbid_delete();
CREATE CONSTRAINT TRIGGER t90_balance AFTER INSERT ON app.journal_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.check_journal_balance();

CREATE TRIGGER t05_line BEFORE INSERT ON app.journal_lines FOR EACH ROW EXECUTE FUNCTION app_private.check_journal_line();
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.journal_lines FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_no_delete BEFORE DELETE ON app.journal_lines FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
CREATE TRIGGER t41_no_trunc BEFORE TRUNCATE ON app.journal_lines FOR EACH STATEMENT EXECUTE FUNCTION app_private.forbid_delete();

-- RLS ---------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fiscal_years', 'periods', 'branch_locks', 'dimension_sets', 'dimension_set_items',
      'account_dimension_rules', 'journal_entries', 'journal_lines'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- الدوال الداخلية ----------------------------------------------------------
-- الفترات وقفلها (L6)
CREATE FUNCTION app_private.open_fiscal_year(p_company uuid, p_start date) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_id uuid := app_private.new_id();
  i smallint;
BEGIN
  INSERT INTO app.fiscal_years (company_id, id, start_date, end_date)
  VALUES (p_company, v_id, p_start, (p_start + interval '1 year' - interval '1 day')::date);
  FOR i IN 1 .. 12 LOOP
    INSERT INTO app.periods (company_id, id, fiscal_year_id, no, start_date, end_date)
    VALUES (p_company, app_private.new_id(), v_id, i,
      (p_start + make_interval(months => i - 1))::date,
      (p_start + make_interval(months => i) - interval '1 day')::date);
  END LOOP;
  RETURN v_id;
END $$;

CREATE FUNCTION app_private.period_lock_key(p_company uuid) RETURNS bigint
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT hashtextextended('period:' || p_company::text, 0)
$$;

CREATE FUNCTION app_private.lock_period_shared(p_company uuid) RETURNS void
LANGUAGE sql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT pg_advisory_xact_lock_shared(app_private.period_lock_key(p_company))
$$;

CREATE FUNCTION app_private.lock_period_exclusive(p_company uuid) RETURNS void
LANGUAGE sql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT pg_advisory_xact_lock(app_private.period_lock_key(p_company))
$$;

CREATE FUNCTION app_private.check_posting_date(p_company uuid, p_date date, p_kind text, p_branches uuid[]) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v record;
BEGIN
  SELECT p.id, p.status INTO v FROM app.periods p
  WHERE p.company_id = p_company AND p.start_date <= p_date AND p.end_date >= p_date;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no fiscal period for %', p_date USING ERRCODE = 'QDSTA', DETAIL = 'NO_PERIOD';
  END IF;
  IF v.status = 'closed' OR (v.status = 'soft_closed' AND p_kind = 'event') THEN
    RAISE EXCEPTION 'period is %', v.status USING ERRCODE = 'QDSTA', DETAIL = 'PERIOD_CLOSED';
  END IF;
  IF EXISTS (SELECT 1 FROM app.branch_locks b
             WHERE b.company_id = p_company AND b.branch_id = ANY (p_branches) AND b.locked_through >= p_date) THEN
    RAISE EXCEPTION 'branch is locked for %', p_date USING ERRCODE = 'QDSTA', DETAIL = 'PERIOD_CLOSED';
  END IF;
  RETURN v.id;
END $$;

-- تحديث apply_accounting_template: فتح السنة المالية الجارية إن لم توجد سنة للشركة (G3)
CREATE OR REPLACE FUNCTION app_private.apply_accounting_template(p_company uuid, p_template text, p_user uuid) RETURNS smallint
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  t app.accounting_templates;
  pr app.accounting_profiles;
  a record;
  ex record;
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
  FOR a IN WITH RECURSIVE tree AS (
      SELECT x.code, x.name, x.type, x.parent_code, x.is_posting, x.control_kind, 1 AS depth FROM app.template_accounts x
      WHERE x.template_key = t.key AND x.version = t.version AND x.parent_code IS NULL
      UNION ALL
      SELECT x.code, x.name, x.type, x.parent_code, x.is_posting, x.control_kind, tree.depth + 1 FROM app.template_accounts x
      JOIN tree ON x.parent_code = tree.code WHERE x.template_key = t.key AND x.version = t.version)
    SELECT * FROM tree ORDER BY tree.depth, tree.code LOOP
    SELECT x.id, x.type, x.is_posting, x.control_kind INTO ex FROM app.accounts x WHERE x.company_id = p_company AND upper(x.code) = upper(a.code);
    IF ex.id IS NULL THEN
      INSERT INTO app.accounts (company_id, id, code, name, type, parent_id, is_posting, control_kind)
      VALUES (p_company, app_private.new_id(), a.code, a.name, a.type,
        (SELECT x.id FROM app.accounts x WHERE x.company_id = p_company AND upper(x.code) = upper(a.parent_code)), a.is_posting, a.control_kind);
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
  RETURN t.version;
END $$;

-- مصدر واحد للحقيقة في اشتقاق الحساب: account_candidates ثم resolve_account
CREATE FUNCTION app_private.account_candidates(p_company uuid, p_role text, p_date date,
  p_branch uuid DEFAULT NULL, p_activity uuid DEFAULT NULL, p_category uuid DEFAULT NULL, p_warehouse_kind text DEFAULT NULL)
RETURNS TABLE (branch_id uuid, activity_id uuid, category_id uuid, warehouse_kind text, valid_from date, account_id uuid, weight integer)
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT d.branch_id, d.activity_id, d.category_id, d.warehouse_kind, d.valid_from, d.account_id,
    (CASE WHEN d.branch_id IS NULL THEN 0 ELSE 8 END + CASE WHEN d.activity_id IS NULL THEN 0 ELSE 4 END
     + CASE WHEN d.category_id IS NULL THEN 0 ELSE 2 END + CASE WHEN d.warehouse_kind IS NULL THEN 0 ELSE 1 END)::integer AS weight
  FROM (
    SELECT DISTINCT ON (x.branch_id, x.activity_id, x.category_id, x.warehouse_kind)
      x.branch_id, x.activity_id, x.category_id, x.warehouse_kind, x.valid_from, x.account_id
    FROM app.account_determination x
    WHERE x.company_id = p_company AND x.role = p_role AND x.valid_from <= p_date
      AND (x.branch_id IS NULL OR x.branch_id = p_branch) AND (x.activity_id IS NULL OR x.activity_id = p_activity)
      AND (x.category_id IS NULL OR x.category_id = p_category) AND (x.warehouse_kind IS NULL OR x.warehouse_kind = p_warehouse_kind)
    ORDER BY x.branch_id, x.activity_id, x.category_id, x.warehouse_kind, x.valid_from DESC) d
  ORDER BY weight DESC
$$;

CREATE OR REPLACE FUNCTION app_private.resolve_account(p_company uuid, p_role text, p_date date,
  p_branch uuid DEFAULT NULL, p_activity uuid DEFAULT NULL, p_category uuid DEFAULT NULL, p_warehouse_kind text DEFAULT NULL) RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT c.account_id FROM app_private.account_candidates(p_company, p_role, p_date, p_branch, p_activity, p_category, p_warehouse_kind) c
  WHERE c.account_id IS NOT NULL ORDER BY c.weight DESC LIMIT 1
$$;

-- مجموعة الأبعاد: توحيد بنفس القيم في صف واحد عبر signature
CREATE FUNCTION app_private.dimension_set(p_company uuid, p_dims jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_sig text;
  v_id uuid;
  v_ins uuid;
  v_bad boolean;
BEGIN
  IF p_dims IS NULL OR p_dims = 'null'::jsonb OR p_dims = '{}'::jsonb THEN
    RETURN NULL;
  END IF;
  IF jsonb_typeof(p_dims) <> 'object' THEN
    PERFORM app_private.invalid('dimensions');
  END IF;
  WITH pairs AS (
    SELECT e.key AS k, CASE WHEN jsonb_typeof(e.value) = 'string' THEN e.value #>> '{}' END AS code
    FROM jsonb_each(p_dims) e
  ), resolved AS (
    SELECT p.k, p.code, d.id AS def_id, v.id AS val_id
    FROM pairs p
    LEFT JOIN app.dimension_definitions d ON d.company_id = p_company AND d.key = p.k AND d.status = 'active'
    LEFT JOIN app.dimension_values v ON v.company_id = p_company AND v.definition_id = d.id AND upper(v.code) = upper(p.code) AND v.status = 'active'
  )
  SELECT bool_or(r.code IS NULL OR r.def_id IS NULL OR r.val_id IS NULL),
         string_agg(r.def_id::text || ':' || r.val_id::text, ',' ORDER BY r.def_id)
  INTO v_bad, v_sig FROM resolved r;
  IF coalesce(v_bad, true) OR v_sig IS NULL THEN
    PERFORM app_private.invalid('dimensions');
  END IF;
  SELECT s.id INTO v_id FROM app.dimension_sets s WHERE s.company_id = p_company AND s.signature = v_sig;
  IF v_id IS NULL THEN
    v_id := app_private.new_id();
    INSERT INTO app.dimension_sets (company_id, id, signature) VALUES (p_company, v_id, v_sig)
    ON CONFLICT (company_id, signature) DO NOTHING RETURNING id INTO v_ins;
    IF v_ins IS NOT NULL THEN
      INSERT INTO app.dimension_set_items (company_id, set_id, definition_id, value_id)
      SELECT p_company, v_id, d.id, v.id
      FROM jsonb_each_text(p_dims) e
      JOIN app.dimension_definitions d ON d.company_id = p_company AND d.key = e.key AND d.status = 'active'
      JOIN app.dimension_values v ON v.company_id = p_company AND v.definition_id = d.id AND upper(v.code) = upper(e.value) AND v.status = 'active';
    ELSE
      SELECT s.id INTO v_id FROM app.dimension_sets s WHERE s.company_id = p_company AND s.signature = v_sig;
    END IF;
  END IF;
  RETURN v_id;
END $$;

-- تحليل مبلغ عشري (رقم أو نص) بثلاث منازل على الأكثر، ≥ 0
CREATE FUNCTION app_private.parse_amount(p jsonb, p_field text) RETURNS numeric(18,3)
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  s text;
  v numeric;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) NOT IN ('number', 'string') THEN
    PERFORM app_private.invalid(p_field);
  END IF;
  s := p #>> '{}';
  IF s !~ '^[0-9]{1,15}(\.[0-9]{1,3})?$' THEN
    PERFORM app_private.invalid(p_field);
  END IF;
  v := s::numeric;
  IF v < 0 OR v > 999999999999999.999 THEN
    PERFORM app_private.invalid(p_field);
  END IF;
  RETURN v::numeric(18,3);
END $$;

-- الكاتب الوحيد للأستاذ من الأحداث -----------------------------------------
CREATE FUNCTION app_private.ledger_post(
  p_op uuid, p_event text, p_source_type text, p_source_id uuid, p_date date, p_branch uuid,
  p_amounts jsonb, p_attrs jsonb DEFAULT '{}', p_context jsonb DEFAULT '{}', p_book text DEFAULT 'main')
RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_cur text;
  v_rule record;
  v_key text;
  v_val jsonb;
  v_amt numeric(18,3);
  v_amts jsonb := '{}'::jsonb;
  v_attrs jsonb := coalesce(p_attrs, '{}'::jsonb);
  v_ctx jsonb := coalesce(p_context, '{}'::jsonb);
  v_whs jsonb := coalesce(v_ctx -> 'warehouses', '{}'::jsonb);
  v_act uuid := (v_ctx ->> 'activity')::uuid;
  v_cat uuid := (v_ctx ->> 'category')::uuid;
  v_cc uuid := (v_ctx ->> 'cost_center')::uuid;
  v_desc text := nullif(btrim(v_ctx ->> 'description'), '');
  v_dim_set uuid;
  v_id_bad text;
  v_attr_bad text;
  v_rule_ver integer;
  v_lines jsonb := '[]'::jsonb;
  v_sum numeric(18,3) := 0;
  v_cnt integer := 0;
  v_acc uuid;
  v_acc_ctl text;
  v_wh uuid;
  v_wk text;
  v_period uuid;
  v_no bigint;
  v_seq smallint;
  v_entry uuid := app_private.new_id();
  r record;
BEGIN
  IF p_book IS NULL OR p_book NOT IN ('main', 'tax') THEN
    PERFORM app_private.invalid('book');
  END IF;
  IF p_event IS NULL OR NOT EXISTS (SELECT 1 FROM app.accounting_event_types e WHERE e.key = p_event AND e.status = 'active') THEN
    PERFORM app_private.invalid('event');
  END IF;
  IF p_amounts IS NULL OR jsonb_typeof(p_amounts) <> 'object' THEN
    PERFORM app_private.invalid('amounts');
  END IF;
  IF jsonb_typeof(v_attrs) <> 'object' THEN
    PERFORM app_private.invalid('attrs');
  END IF;
  IF jsonb_typeof(v_ctx) <> 'object' OR (v_ctx ? 'warehouses' AND jsonb_typeof(v_whs) <> 'object') THEN
    PERFORM app_private.invalid('context');
  END IF;

  -- 2. المبالغ
  FOR v_key, v_val IN SELECT e.key, e.value FROM jsonb_each(p_amounts) e LOOP
    IF NOT EXISTS (SELECT 1 FROM app.accounting_event_sources s WHERE s.event_key = p_event AND s.key = v_key AND s.kind = 'amount') THEN
      PERFORM app_private.invalid('amounts');
    END IF;
    v_amt := app_private.parse_amount(v_val, 'amounts');
    v_amts := v_amts || jsonb_build_object(v_key, v_amt);
  END LOOP;

  -- 3. المتطابقات
  SELECT i.amount_key INTO v_id_bad
  FROM app.accounting_event_identities i
  WHERE i.event_key = p_event
  GROUP BY i.amount_key
  HAVING coalesce((v_amts ->> i.amount_key)::numeric, 0)
      <> sum(i.coefficient * coalesce((v_amts ->> i.term_key)::numeric, 0))
  LIMIT 1;
  IF v_id_bad IS NOT NULL THEN
    PERFORM app_private.invalid(v_id_bad);
  END IF;

  -- 4. الصفات (الممررة يجب أن تكون من قائمة الحدث وقيمها)
  FOR v_key, v_val IN SELECT e.key, e.value FROM jsonb_each(v_attrs) e LOOP
    IF jsonb_typeof(v_val) <> 'string'
       OR NOT EXISTS (SELECT 1 FROM app.accounting_event_sources s
                      WHERE s.event_key = p_event AND s.key = v_key AND s.kind = 'attribute' AND (v_val #>> '{}') = ANY (s."values")) THEN
      PERFORM app_private.invalid(v_key);
    END IF;
  END LOOP;

  -- 5. القاعدة الفعالة
  SELECT * INTO v_rule FROM app_private.effective_rules(c, p_event, p_date);
  IF v_rule.source IS NULL THEN
    RAISE EXCEPTION 'no posting rule for % on %', p_event, p_date USING ERRCODE = 'QDSTA', DETAIL = 'NO_POSTING_RULE';
  END IF;

  -- صفة تشترطها مجموعة في القاعدة الفعالة وغائبة ⇒ invalid(attribute)
  IF v_rule.source = 'company' THEN
    SELECT k.attribute INTO v_attr_bad FROM app.posting_conditions k
    WHERE k.company_id = c AND k.rule_set_id = v_rule.rule_set_id AND NOT (v_attrs ? k.attribute) LIMIT 1;
    v_rule_ver := v_rule.version;
  ELSE
    SELECT k.attribute INTO v_attr_bad FROM app.template_rule_conditions k
    WHERE k.template_key = v_rule.template_key AND k.version = v_rule.template_version AND k.event_key = p_event
      AND NOT (v_attrs ? k.attribute) LIMIT 1;
    v_rule_ver := v_rule.template_version;
  END IF;
  IF v_attr_bad IS NOT NULL THEN
    PERFORM app_private.invalid(v_attr_bad);
  END IF;

  -- 6–7. السطور واشتقاق الحسابات
  FOR r IN
    WITH src_lines AS (
      SELECT l.line_no, l.group_no, l.side, l.amount_source, l.role
      FROM app.posting_rule_lines l
      WHERE v_rule.source = 'company' AND l.company_id = c AND l.rule_set_id = v_rule.rule_set_id
      UNION ALL
      SELECT l.line_no, l.group_no, l.side, l.amount_source, l.role
      FROM app.template_rule_lines l
      WHERE v_rule.source = 'template' AND l.template_key = v_rule.template_key AND l.version = v_rule.template_version AND l.event_key = p_event
    ), src_conds AS (
      SELECT k.group_no, k.attribute, k.operator, k."values"
      FROM app.posting_conditions k
      WHERE v_rule.source = 'company' AND k.company_id = c AND k.rule_set_id = v_rule.rule_set_id
      UNION ALL
      SELECT k.group_no, k.attribute, k.operator, k."values"
      FROM app.template_rule_conditions k
      WHERE v_rule.source = 'template' AND k.template_key = v_rule.template_key AND k.version = v_rule.template_version AND k.event_key = p_event
    )
    SELECT l.line_no, l.side, l.amount_source, l.role
    FROM src_lines l
    WHERE NOT EXISTS (
      SELECT 1 FROM src_conds k
      WHERE k.group_no = l.group_no
        AND NOT CASE k.operator
          WHEN 'ne' THEN NOT ((v_attrs ->> k.attribute) = ANY (k."values"))
          ELSE (v_attrs ->> k.attribute) = ANY (k."values")
        END
    )
    ORDER BY l.line_no
  LOOP
    v_amt := coalesce((v_amts ->> r.amount_source)::numeric(18,3), 0);
    IF v_amt = 0 THEN
      CONTINUE;
    END IF;
    v_wh := NULL;
    v_wk := NULL;
    IF v_whs ? r.role AND v_whs ->> r.role IS NOT NULL THEN
      BEGIN
        v_wh := (v_whs ->> r.role)::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        PERFORM app_private.invalid('warehouses');
      END;
      SELECT w.kind INTO v_wk FROM app.warehouses w WHERE w.company_id = c AND w.id = v_wh;
      IF NOT FOUND THEN
        PERFORM app_private.invalid('warehouses');
      END IF;
    END IF;
    v_acc := app_private.resolve_account(c, r.role, p_date, p_branch, v_act, v_cat, v_wk);
    IF v_acc IS NULL THEN
      RAISE EXCEPTION 'no account for role %', r.role USING ERRCODE = 'QDSTA', DETAIL = 'NO_ACCOUNT_FOR_ROLE';
    END IF;
    SELECT a.control_kind INTO v_acc_ctl FROM app.accounts a WHERE a.company_id = c AND a.id = v_acc;
    IF v_acc_ctl = 'inventory' AND v_wh IS NULL THEN
      PERFORM app_private.invalid('warehouses');
    END IF;
    IF v_acc_ctl IS DISTINCT FROM 'inventory' THEN
      v_wh := NULL;
    END IF;
    IF r.side = 'credit' THEN
      v_amt := -v_amt;
    END IF;
    v_cnt := v_cnt + 1;
    v_sum := v_sum + v_amt;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'line_no', v_cnt, 'account_id', v_acc, 'amount', v_amt, 'warehouse_id', v_wh, 'rule_line', r.line_no));
  END LOOP;

  -- كل المبالغ صفر ⇒ لا قيد ولا قفل ولا رقم
  IF v_cnt = 0 THEN
    RETURN NULL;
  END IF;

  -- 8. الأبعاد والبُعد الإلزامي
  v_dim_set := app_private.dimension_set(c, v_ctx -> 'dimensions');
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_lines) x
    JOIN app.account_dimension_rules adr ON adr.company_id = c AND adr.account_id = (x ->> 'account_id')::uuid
    WHERE v_dim_set IS NULL OR NOT EXISTS (
      SELECT 1 FROM app.dimension_set_items di
      WHERE di.company_id = c AND di.set_id = v_dim_set AND di.definition_id = adr.definition_id)
  ) THEN
    PERFORM app_private.invalid('dimensions');
  END IF;

  -- 9. التوازن
  IF v_cnt < 2 OR v_sum <> 0 THEN
    PERFORM app_private.invalid('amounts');
  END IF;

  -- 10. القفل L6 ثم فحص تاريخ الترحيل
  PERFORM app_private.lock_period_shared(c);
  v_period := app_private.check_posting_date(c, p_date, 'event', ARRAY[p_branch]);

  -- 11. L7 عدّاد القيد آخر قفل في المعاملة
  SELECT x.base_currency INTO v_cur FROM app.companies x WHERE x.id = c;
  v_no := app_private.next_document_no(p_branch, CASE WHEN p_book = 'tax' THEN 'journal_tax' ELSE 'journal' END, extract(year FROM p_date)::int);
  SELECT coalesce(max(e.entry_seq), 0)::smallint + 1 INTO v_seq
  FROM app.journal_entries e WHERE e.company_id = c AND e.operation_id = p_op;

  -- 12. إدراج الرأس ثم السطور
  INSERT INTO app.journal_entries (
    company_id, id, book, kind, branch_id, year, no, entry_date, period_id, actor_id, operation_id, entry_seq,
    event_key, source_type, source_id, rule_source, rule_set_id, template_key, template_version, description)
  VALUES (
    c, v_entry, p_book, 'event', p_branch, extract(year FROM p_date)::smallint, v_no, p_date, v_period, app.user_id(), p_op, v_seq,
    p_event, p_source_type, p_source_id, v_rule.source, v_rule.rule_set_id, v_rule.template_key, v_rule.template_version, v_desc);

  INSERT INTO app.journal_lines (
    company_id, entry_id, line_no, book, entry_date, account_id, amount, currency, amount_tx, rate,
    branch_id, activity_id, cost_center_id, dimension_set_id, warehouse_id, rule_set_version, rule_line)
  SELECT
    c, v_entry, (x ->> 'line_no')::smallint, p_book, p_date, (x ->> 'account_id')::uuid, (x ->> 'amount')::numeric(18,3),
    v_cur, (x ->> 'amount')::numeric(18,6), 1,
    p_branch, v_act, v_cc, v_dim_set, (x ->> 'warehouse_id')::uuid, v_rule_ver, (x ->> 'rule_line')::smallint
  FROM jsonb_array_elements(v_lines) x;

  RETURN v_entry;
END $$;

-- عكس قيد (تاريخ العكس هو الذي يُفحص؛ يغلق F48) -----------------------------
CREATE FUNCTION app_private.ledger_reverse(
  p_op uuid, p_entry uuid, p_date date, p_reason text, p_source_type text DEFAULT NULL, p_source_id uuid DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  orig app.journal_entries;
  v_branches uuid[];
  v_period uuid;
  v_no bigint;
  v_seq smallint;
  v_id uuid := app_private.new_id();
BEGIN
  SELECT * INTO orig FROM app.journal_entries e WHERE e.company_id = c AND e.id = p_entry;
  IF orig.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF orig.kind = 'reversal' THEN
    RAISE EXCEPTION 'cannot reverse a reversal' USING ERRCODE = 'QDSTA', DETAIL = 'REVERSAL_OF_REVERSAL';
  END IF;
  IF EXISTS (SELECT 1 FROM app.journal_entries e WHERE e.company_id = c AND e.reverses_id = p_entry) THEN
    RAISE EXCEPTION 'already reversed' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_REVERSED';
  END IF;
  SELECT ARRAY(
    SELECT DISTINCT b FROM (
      SELECT orig.branch_id AS b
      UNION ALL
      SELECT l.branch_id FROM app.journal_lines l WHERE l.company_id = c AND l.entry_id = p_entry
    ) s
  ) INTO v_branches;

  PERFORM app_private.lock_period_shared(c);
  v_period := app_private.check_posting_date(c, p_date, 'reversal', v_branches);
  v_no := app_private.next_document_no(orig.branch_id, CASE WHEN orig.book = 'tax' THEN 'journal_tax' ELSE 'journal' END, extract(year FROM p_date)::int);
  SELECT coalesce(max(e.entry_seq), 0)::smallint + 1 INTO v_seq
  FROM app.journal_entries e WHERE e.company_id = c AND e.operation_id = p_op;

  INSERT INTO app.journal_entries (
    company_id, id, book, kind, branch_id, year, no, entry_date, period_id, actor_id, operation_id, entry_seq,
    event_key, source_type, source_id, rule_source, rule_set_id, template_key, template_version, reverses_id, description, reason)
  VALUES (
    c, v_id, orig.book, 'reversal', orig.branch_id, extract(year FROM p_date)::smallint, v_no, p_date, v_period, app.user_id(), p_op, v_seq,
    orig.event_key, coalesce(p_source_type, orig.source_type), coalesce(p_source_id, orig.source_id),
    orig.rule_source, orig.rule_set_id, orig.template_key, orig.template_version, orig.id, orig.description, p_reason);

  INSERT INTO app.journal_lines (
    company_id, entry_id, line_no, book, entry_date, account_id, amount, currency, amount_tx, rate,
    branch_id, activity_id, cost_center_id, dimension_set_id, warehouse_id, rule_set_version, rule_line, memo)
  SELECT
    c, v_id, l.line_no, orig.book, p_date, l.account_id, -l.amount, l.currency, -l.amount_tx, l.rate,
    l.branch_id, l.activity_id, l.cost_center_id, l.dimension_set_id, l.warehouse_id, l.rule_set_version, l.rule_line, l.memo
  FROM app.journal_lines l
  WHERE l.company_id = c AND l.entry_id = p_entry
  ORDER BY l.line_no;

  RETURN v_id;
END $$;

-- القيد اليدوي (حساب المراقبة ممنوع) ---------------------------------------
CREATE FUNCTION app_private.ledger_manual(
  p_op uuid, p_branch uuid, p_date date, p_lines jsonb, p_description text, p_reason text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_cur text;
  v_elem jsonb;
  v_idx integer := 0;
  v_acc uuid;
  v_acc_row record;
  v_br uuid;
  v_cc uuid;
  v_dim uuid;
  v_amt numeric(18,3);
  v_sum numeric(18,3) := 0;
  v_built jsonb := '[]'::jsonb;
  v_branches uuid[] := ARRAY[p_branch];
  v_period uuid;
  v_no bigint;
  v_seq smallint;
  v_entry uuid := app_private.new_id();
BEGIN
  IF p_reason IS NULL OR char_length(btrim(p_reason)) < 3 OR char_length(btrim(p_reason)) > 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = p_branch AND b.status = 'active') THEN
    PERFORM app_private.invalid('branch');
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array'
     OR jsonb_array_length(p_lines) < 2 OR jsonb_array_length(p_lines) > 200 THEN
    PERFORM app_private.invalid('lines');
  END IF;

  FOR v_elem IN SELECT jsonb_array_elements(p_lines) LOOP
    v_idx := v_idx + 1;
    IF jsonb_typeof(v_elem) <> 'object'
       OR (v_elem - '{account,debit,credit,branch,cost_center,dimensions,memo}'::text[]) <> '{}'::jsonb
       OR (v_elem ? 'debit') = (v_elem ? 'credit') THEN
      PERFORM app_private.invalid('lines');
    END IF;
    BEGIN
      v_acc := (v_elem ->> 'account')::uuid;
      v_br := (v_elem ->> 'branch')::uuid;
      v_cc := (v_elem ->> 'cost_center')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      PERFORM app_private.invalid('lines');
    END;
    IF v_acc IS NULL OR v_br IS NULL THEN
      PERFORM app_private.invalid('lines');
    END IF;
    IF v_elem ? 'debit' THEN
      v_amt := app_private.parse_amount(v_elem -> 'debit', 'lines');
      IF v_amt <= 0 THEN PERFORM app_private.invalid('lines'); END IF;
    ELSE
      v_amt := app_private.parse_amount(v_elem -> 'credit', 'lines');
      IF v_amt <= 0 THEN PERFORM app_private.invalid('lines'); END IF;
      v_amt := -v_amt;
    END IF;
    SELECT a.is_posting, a.status, a.control_kind INTO v_acc_row
    FROM app.accounts a WHERE a.company_id = c AND a.id = v_acc;
    IF NOT FOUND OR NOT v_acc_row.is_posting OR v_acc_row.status <> 'active' OR v_acc_row.control_kind IS NOT NULL THEN
      PERFORM app_private.invalid('lines');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = v_br AND b.status = 'active') THEN
      PERFORM app_private.invalid('lines');
    END IF;
    IF v_cc IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.cost_centers x WHERE x.company_id = c AND x.id = v_cc AND x.status = 'active') THEN
      PERFORM app_private.invalid('lines');
    END IF;
    v_dim := app_private.dimension_set(c, v_elem -> 'dimensions');
    IF EXISTS (
      SELECT 1 FROM app.account_dimension_rules adr
      WHERE adr.company_id = c AND adr.account_id = v_acc
        AND (v_dim IS NULL OR NOT EXISTS (
          SELECT 1 FROM app.dimension_set_items di
          WHERE di.company_id = c AND di.set_id = v_dim AND di.definition_id = adr.definition_id))
    ) THEN
      PERFORM app_private.invalid('dimensions');
    END IF;
    IF NOT (v_br = ANY (v_branches)) THEN
      v_branches := array_append(v_branches, v_br);
    END IF;
    v_sum := v_sum + v_amt;
    v_built := v_built || jsonb_build_array(jsonb_build_object(
      'line_no', v_idx, 'account_id', v_acc, 'amount', v_amt, 'branch_id', v_br,
      'cost_center_id', v_cc, 'dimension_set_id', v_dim, 'memo', nullif(btrim(v_elem ->> 'memo'), '')));
  END LOOP;

  IF v_sum <> 0 THEN
    PERFORM app_private.invalid('lines');
  END IF;

  PERFORM app_private.lock_period_shared(c);
  v_period := app_private.check_posting_date(c, p_date, 'manual', v_branches);
  SELECT x.base_currency INTO v_cur FROM app.companies x WHERE x.id = c;
  v_no := app_private.next_document_no(p_branch, 'journal', extract(year FROM p_date)::int);
  SELECT coalesce(max(e.entry_seq), 0)::smallint + 1 INTO v_seq
  FROM app.journal_entries e WHERE e.company_id = c AND e.operation_id = p_op;

  INSERT INTO app.journal_entries (
    company_id, id, book, kind, branch_id, year, no, entry_date, period_id, actor_id, operation_id, entry_seq, description, reason)
  VALUES (
    c, v_entry, 'main', 'manual', p_branch, extract(year FROM p_date)::smallint, v_no, p_date, v_period, app.user_id(), p_op, v_seq,
    nullif(btrim(p_description), ''), btrim(p_reason));

  INSERT INTO app.journal_lines (
    company_id, entry_id, line_no, book, entry_date, account_id, amount, currency, amount_tx, rate,
    branch_id, cost_center_id, dimension_set_id, memo)
  SELECT
    c, v_entry, (x ->> 'line_no')::smallint, 'main', p_date, (x ->> 'account_id')::uuid, (x ->> 'amount')::numeric(18,3),
    v_cur, (x ->> 'amount')::numeric(18,6), 1,
    (x ->> 'branch_id')::uuid, (x ->> 'cost_center_id')::uuid, (x ->> 'dimension_set_id')::uuid, x ->> 'memo'
  FROM jsonb_array_elements(v_built) x;

  RETURN v_entry;
END $$;
