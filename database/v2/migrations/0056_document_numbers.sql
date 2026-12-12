-- الرقم المقروء للمستند (R6-01 §4.4، Q12، A4): اختصار الفرع ثابت (branches.doc_prefix)، واختصار لكل نوع مستند
-- (app.document_types) بمفتاح أجنبي من document_counters فلا نوع بلا اختصار. document_number ⇒ TRP-JV-2026-000123،
-- ويظهر حقلاً number في قراءات القيود والسند.
SET LOCAL ROLE qayd_owner;

CREATE TABLE app.document_types (
  doc_type text NOT NULL PRIMARY KEY CHECK (doc_type ~ '^[a-z_]{2,30}$'),
  prefix   text NOT NULL UNIQUE CHECK (prefix ~ '^[A-Z]{2}$'),
  name     text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60)
);
INSERT INTO app.document_types (doc_type, prefix, name) VALUES
  ('journal', 'JV', 'قيد'), ('journal_tax', 'JT', 'قيد ضريبي'), ('receipt', 'RV', 'سند قبض'), ('disbursement', 'PV', 'سند صرف'),
  ('expense', 'EX', 'مصروف'), ('stock', 'ST', 'مستند مخزون'), ('transfer', 'TR', 'تحويل'), ('count', 'CN', 'جرد'),
  ('reservation', 'RS', 'حجز'), ('stock_request', 'RQ', 'طلب فرع'), ('invoice', 'SI', 'فاتورة مبيعات');
ALTER TABLE app.document_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.document_types FORCE ROW LEVEL SECURITY;
CREATE POLICY catalog_read ON app.document_types FOR SELECT TO qayd_owner USING (true);
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.document_types FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('doc_type', 'prefix');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.document_types FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

ALTER TABLE app.document_counters ADD FOREIGN KEY (doc_type) REFERENCES app.document_types (doc_type) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX document_counters_doc_type_idx ON app.document_counters (doc_type);

-- اختصار الفرع: حروف لاتينية كبيرة وأرقام تبدأ بحرف (2–5)، فريد في الشركة، ثابت. الافتراضي B + رقم الفرع (B01).
ALTER TABLE app.branches ADD COLUMN doc_prefix text CHECK (doc_prefix ~ '^[A-Z][A-Z0-9]{1,4}$');
CREATE FUNCTION app_private.default_doc_prefix(p_code text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT 'B' || coalesce(nullif(left(regexp_replace(upper(p_code), '[^A-Z0-9]', '', 'g'), 4), ''), '0')
$$;
ALTER TABLE app.branches NO FORCE ROW LEVEL SECURITY;
UPDATE app.branches SET doc_prefix = app_private.default_doc_prefix(code);
ALTER TABLE app.branches FORCE ROW LEVEL SECURITY;
ALTER TABLE app.branches ALTER COLUMN doc_prefix SET NOT NULL;
CREATE UNIQUE INDEX branches_doc_prefix_key ON app.branches (company_id, doc_prefix);

CREATE FUNCTION app_private.branch_doc_prefix() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.doc_prefix := coalesce(NEW.doc_prefix, app_private.default_doc_prefix(NEW.code));
  ELSIF NEW.doc_prefix IS DISTINCT FROM OLD.doc_prefix THEN
    RAISE EXCEPTION 'doc_prefix is immutable' USING ERRCODE = 'QDVAL', DETAIL = 'doc_prefix';
  END IF;
  RETURN NEW;
END $$;
-- بعد t05_code (الرقم أولاً ثم الاختصار الافتراضي منه)
CREATE TRIGGER t06_doc_prefix BEFORE INSERT ON app.branches FOR EACH ROW EXECUTE FUNCTION app_private.branch_doc_prefix();
CREATE TRIGGER t22_doc_prefix BEFORE UPDATE OF doc_prefix ON app.branches FOR EACH ROW EXECUTE FUNCTION app_private.branch_doc_prefix();

-- TRP-JV-2026-000123: ستة أرقام على الأقل (لا امتلاء)
CREATE FUNCTION app_private.document_number(p_branch uuid, p_type text, p_year integer, p_no bigint) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT b.doc_prefix || '-' || t.prefix || '-' || p_year::text || '-' || CASE WHEN p_no >= 1000000 THEN p_no::text ELSE lpad(p_no::text, 6, '0') END
  FROM app.branches b, app.document_types t
  WHERE b.company_id = app.company_id() AND b.id = p_branch AND t.doc_type = p_type
$$;

-- القراءات (نسخ 0042 و0045 مع number في آخر الصف) ------------------------------------------------
DROP FUNCTION app.list_journal(date, date, uuid);
DROP FUNCTION app.read_journal_entry(uuid);
DROP FUNCTION app.list_entries_by_source(text, uuid, uuid);
DROP FUNCTION app.read_payment(uuid);
CREATE FUNCTION app.list_journal(p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, book text, kind text, branch_id uuid, year smallint, no bigint, entry_date date, period_id uuid,
  posted_at timestamptz, event_key text, source_type text, source_id uuid, reverses_id uuid, description text, reason text, number text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_all boolean := false;
  v_branches uuid[];
  v_from date;
  v_to date;
  v_after_date date;
BEGIN
  IF app_private.can('accounting.rules.manage') THEN
    v_all := true;
  ELSE
    PERFORM app_private.require_any('reports.finance');
    v_all := app_private.scope_is_all('reports.finance');
    IF NOT v_all THEN v_branches := app_private.scope_branches('reports.finance'); END IF;
  END IF;
  v_from := p_from;
  v_to := p_to;
  IF p_after IS NOT NULL THEN
    SELECT e.entry_date INTO v_after_date FROM app.journal_entries e WHERE e.company_id = c AND e.id = p_after;
    IF v_after_date IS NULL THEN RETURN; END IF;
  END IF;
  RETURN QUERY
  SELECT e.id, e.book, e.kind, e.branch_id, e.year, e.no, e.entry_date, e.period_id, e.posted_at,
         e.event_key, e.source_type, e.source_id, e.reverses_id, e.description, e.reason,
         app_private.document_number(e.branch_id, CASE e.book WHEN 'tax' THEN 'journal_tax' ELSE 'journal' END, e.year, e.no)
  FROM app.journal_entries e
  WHERE e.company_id = c AND e.book = 'main'
    AND (v_from IS NULL OR e.entry_date >= v_from)
    AND (v_to IS NULL OR e.entry_date <= v_to)
    AND (v_after_date IS NULL OR (e.entry_date, e.id) > (v_after_date, p_after))
    AND (v_all OR e.branch_id = ANY (v_branches))
  ORDER BY e.entry_date, e.id
  LIMIT 101;
END $$;

CREATE FUNCTION app.read_journal_entry(p_entry uuid)
RETURNS TABLE (id uuid, book text, kind text, branch_id uuid, year smallint, no bigint, entry_date date, period_id uuid,
  posted_at timestamptz, event_key text, source_type text, source_id uuid, rule_source text, rule_set_id uuid,
  template_key text, template_version smallint, reverses_id uuid, description text, reason text, lines jsonb, number text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_all boolean := false;
  v_branches uuid[];
BEGIN
  IF app_private.can('accounting.rules.manage') THEN
    v_all := true;
  ELSE
    PERFORM app_private.require_any('reports.finance');
    v_all := app_private.scope_is_all('reports.finance');
    IF NOT v_all THEN v_branches := app_private.scope_branches('reports.finance'); END IF;
  END IF;
  RETURN QUERY
  SELECT e.id, e.book, e.kind, e.branch_id, e.year, e.no, e.entry_date, e.period_id, e.posted_at,
         e.event_key, e.source_type, e.source_id, e.rule_source, e.rule_set_id, e.template_key, e.template_version,
         e.reverses_id, e.description, e.reason,
         (SELECT coalesce(jsonb_agg(jsonb_build_object(
            'line_no', l.line_no, 'account_id', l.account_id, 'amount', l.amount, 'currency', l.currency,
            'amount_tx', l.amount_tx, 'rate', l.rate, 'branch_id', l.branch_id, 'activity_id', l.activity_id,
            'cost_center_id', l.cost_center_id, 'dimension_set_id', l.dimension_set_id, 'warehouse_id', l.warehouse_id,
            'rule_set_version', l.rule_set_version, 'rule_line', l.rule_line, 'memo', l.memo
          ) ORDER BY l.line_no), '[]'::jsonb)
          FROM app.journal_lines l WHERE l.company_id = c AND l.entry_id = e.id),
         app_private.document_number(e.branch_id, CASE e.book WHEN 'tax' THEN 'journal_tax' ELSE 'journal' END, e.year, e.no)
  FROM app.journal_entries e
  WHERE e.company_id = c AND e.id = p_entry AND (v_all OR e.branch_id = ANY (v_branches));
END $$;

CREATE FUNCTION app.list_entries_by_source(p_type text, p_source uuid, p_after uuid)
RETURNS TABLE (id uuid, book text, kind text, branch_id uuid, year smallint, no bigint, entry_date date, period_id uuid,
  posted_at timestamptz, event_key text, source_type text, source_id uuid, reverses_id uuid, description text, reason text, number text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_all boolean := false;
  v_branches uuid[];
BEGIN
  IF app_private.can('accounting.rules.manage') THEN
    v_all := true;
  ELSE
    PERFORM app_private.require_any('reports.finance');
    v_all := app_private.scope_is_all('reports.finance');
    IF NOT v_all THEN v_branches := app_private.scope_branches('reports.finance'); END IF;
  END IF;
  IF p_type IS NULL OR p_source IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT e.id, e.book, e.kind, e.branch_id, e.year, e.no, e.entry_date, e.period_id, e.posted_at,
         e.event_key, e.source_type, e.source_id, e.reverses_id, e.description, e.reason,
         app_private.document_number(e.branch_id, CASE e.book WHEN 'tax' THEN 'journal_tax' ELSE 'journal' END, e.year, e.no)
  FROM app.journal_entries e
  WHERE e.company_id = c AND e.book = 'main' AND e.source_type = p_type AND e.source_id = p_source
    AND (v_all OR e.branch_id = ANY (v_branches))
    AND (p_after IS NULL OR e.id > p_after)
  ORDER BY e.id
  LIMIT 101;
END $$;

CREATE FUNCTION app.read_payment(p_payment uuid)
RETURNS TABLE (id uuid, direction text, party_id uuid, branch_id uuid, payment_date date, amount numeric(18,3), currency text,
  year smallint, no bigint, reason text, created_at timestamptz, splits jsonb, number text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s record;
BEGIN
  PERFORM app_private.require_member();
  SELECT * INTO s FROM app_private.read_scope('{payments.collect,payments.disburse,reports.finance}');
  RETURN QUERY
  SELECT x.id, x.direction, x.party_id, x.branch_id, x.payment_date, x.amount, x.currency, x.year, x.no, x.reason, x.created_at,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('line_no', ps.line_no, 'treasury_id', ps.treasury_id, 'amount', ps.amount,
       'channel', ps.channel, 'reference', ps.reference, 'entry_id', ps.entry_id) ORDER BY ps.line_no), '[]'::jsonb)
     FROM app.payment_splits ps WHERE ps.company_id = c AND ps.payment_id = x.id),
    app_private.document_number(x.branch_id, CASE x.direction WHEN 'receive' THEN 'receipt' ELSE 'disbursement' END, x.year, x.no)
  FROM app.payments x
  WHERE x.company_id = c AND x.id = p_payment AND (s.is_all OR x.branch_id = ANY (s.branches));
END $$;

GRANT EXECUTE ON FUNCTION app.list_journal(date, date, uuid), app.read_journal_entry(uuid), app.list_entries_by_source(text, uuid, uuid), app.read_payment(uuid) TO qayd_app;
