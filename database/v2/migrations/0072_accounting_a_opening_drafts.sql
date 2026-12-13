-- R6-3 الجزء أ (3): مستند الأرصدة الافتتاحية بمسودة (كله أو لا شيء عبر opening.post القائم)،
-- وفتح السنوات الناقصة من سنة الافتتاح حتى السنة الجارية (دَين R5: فتح السنة تلقائياً).
SET LOCAL ROLE qayd_owner;

-- السنوات بلا تداخل ولا فجوة. الجديد: سنة تُلحق قبل أول سنة حين تطلبها open_years_through وحدها (علم المعاملة).
CREATE OR REPLACE FUNCTION app_private.check_fiscal_year() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_month smallint;
  v_last date;
  v_first date;
BEGIN
  SELECT p.fiscal_start_month INTO v_month FROM app.accounting_profiles p WHERE p.company_id = NEW.company_id;
  IF v_month IS NOT NULL AND (extract(month FROM NEW.start_date)::smallint <> v_month OR extract(day FROM NEW.start_date)::int <> 1) THEN
    PERFORM app_private.invalid('start_date');
  END IF;
  IF NEW.end_date <> (NEW.start_date + interval '1 year' - interval '1 day')::date THEN
    PERFORM app_private.invalid('end_date');
  END IF;
  SELECT max(y.end_date), min(y.start_date) INTO v_last, v_first FROM app.fiscal_years y WHERE y.company_id = NEW.company_id;
  IF v_last IS NOT NULL AND NEW.start_date <> v_last + 1
     AND NOT (current_setting('qayd.prepend_year', true) = 'on' AND NEW.end_date + 1 = v_first) THEN
    PERFORM app_private.invalid('start_date');
  END IF;
  RETURN NEW;
END $$;

-- يفتح كل سنة ناقصة من السنة التي فيها p_from إلى السنة التي فيها اليوم (بتوقيت الشركة).
-- الإلحاق قبل أول سنة يُرفض إن كانت أي سنة مقفلة (لا تُفتح سنة قبل سنة أُقفلت).
CREATE FUNCTION app_private.open_years_through(p_company uuid, p_from date) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_month smallint;
  v_today date;
  v_target date;
  v_first date;
  v_last date;
  n integer := 0;
BEGIN
  PERFORM app_private.lock_period_exclusive(p_company);
  SELECT coalesce((SELECT p.fiscal_start_month FROM app.accounting_profiles p WHERE p.company_id = p_company), 1) INTO v_month;
  SELECT (now() AT TIME ZONE c.timezone)::date INTO v_today FROM app.companies c WHERE c.id = p_company;
  v_target := make_date(extract(year FROM p_from)::int - CASE WHEN extract(month FROM p_from)::int < v_month THEN 1 ELSE 0 END, v_month, 1);
  SELECT min(y.start_date), max(y.end_date) INTO v_first, v_last FROM app.fiscal_years y WHERE y.company_id = p_company;
  IF v_first IS NULL THEN
    PERFORM app_private.open_fiscal_year(p_company, v_target);
    n := 1;
    v_first := v_target;
    v_last := (v_target + interval '1 year' - interval '1 day')::date;
  END IF;
  IF v_target < v_first THEN
    IF EXISTS (SELECT 1 FROM app.fiscal_years y WHERE y.company_id = p_company AND y.status = 'closed') THEN
      RAISE EXCEPTION 'a later year is closed' USING ERRCODE = 'QDSTA', DETAIL = 'LATER_CLOSED';
    END IF;
    PERFORM set_config('qayd.prepend_year', 'on', true);
    WHILE v_target < v_first LOOP
      v_first := (v_first - interval '1 year')::date;
      PERFORM app_private.open_fiscal_year(p_company, v_first);
      n := n + 1;
    END LOOP;
    PERFORM set_config('qayd.prepend_year', 'off', true);
  END IF;
  WHILE v_last < greatest(p_from, v_today) LOOP
    PERFORM app_private.open_fiscal_year(p_company, v_last + 1);
    v_last := (v_last + interval '1 year')::date;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

CREATE TABLE app.opening_drafts (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id           uuid NOT NULL,
  status       text NOT NULL CHECK (status IN ('draft', 'posted')),
  branch_id    uuid NOT NULL,
  doc_date     date NOT NULL,
  note         text CHECK (char_length(note) BETWEEN 1 AND 300),
  lines        jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) <= 300),
  entry_ids    uuid[],
  created_by   uuid NOT NULL,
  updated_by   uuid NOT NULL,
  version      integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK ((status = 'posted') = (entry_ids IS NOT NULL)),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX opening_drafts_branch_idx ON app.opening_drafts (company_id, branch_id, id);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.opening_drafts FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.opening_drafts FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'created_by', 'created_at');
ALTER TABLE app.opening_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.opening_drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.opening_drafts FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

CREATE FUNCTION app_private.opening_draft_lines(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE x jsonb;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'array' OR jsonb_array_length(p) > 300 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR x IN SELECT jsonb_array_elements(p) LOOP
    IF jsonb_typeof(x) <> 'object'
       OR (x - '{event,amount,currency,treasury_id,party,employee,due_date,direction,advance,description}'::text[]) <> '{}'::jsonb THEN
      PERFORM app_private.invalid('lines');
    END IF;
  END LOOP;
  RETURN p;
END $$;

CREATE FUNCTION app_private.guard_opening_draft(p_draft uuid, p_version jsonb) RETURNS app.opening_drafts
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.opening_drafts;
BEGIN
  SELECT * INTO d FROM app.opening_drafts x WHERE x.company_id = app.company_id() AND x.id = p_draft FOR UPDATE;
  IF d.id IS NULL OR NOT app_private.can('coa.manage') THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF jsonb_typeof(p_version) IS DISTINCT FROM 'number' OR (p_version::text)::numeric <> d.version THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  IF d.status <> 'draft' THEN
    RAISE EXCEPTION 'draft already posted' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
  END IF;
  RETURN d;
END $$;

CREATE FUNCTION app_private.do_opening_draft_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  b uuid := (p ->> 'branch')::uuid;
  l jsonb := app_private.opening_draft_lines(coalesce(p -> 'lines', '[]'));
  d app.opening_drafts;
  v_id uuid;
  ver integer;
BEGIN
  PERFORM app_private.require('coa.manage');
  IF NOT EXISTS (SELECT 1 FROM app.branches x WHERE x.company_id = c AND x.id = b) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF p ->> 'draft' IS NULL THEN
    v_id := app_private.new_id();
    INSERT INTO app.opening_drafts (company_id, id, status, branch_id, doc_date, note, lines, created_by, updated_by)
    VALUES (c, v_id, 'draft', b, app_private.date_arg(p ->> 'date', 'date'), nullif(btrim(p ->> 'note'), ''), l, app.user_id(), app.user_id())
    RETURNING version INTO ver;
  ELSE
    d := app_private.guard_opening_draft((p ->> 'draft')::uuid, p -> 'version');
    v_id := d.id;
    UPDATE app.opening_drafts x SET branch_id = b, doc_date = app_private.date_arg(p ->> 'date', 'date'), note = nullif(btrim(p ->> 'note'), ''),
      lines = l, updated_by = app.user_id()
    WHERE x.company_id = c AND x.id = v_id RETURNING x.version INTO ver;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'opening_draft_saved', v_id);
  RETURN app_private.res('opening_draft', v_id, ver);
END $$;

CREATE FUNCTION app_private.do_opening_draft_delete(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.opening_drafts;
BEGIN
  d := app_private.guard_opening_draft((p ->> 'draft')::uuid, p -> 'version');
  DELETE FROM app.opening_drafts x WHERE x.company_id = d.company_id AND x.id = d.id;
  PERFORM app_private.record_company_event(d.company_id, app.user_id(), 'opening_draft_deleted', d.id);
  RETURN app_private.res('opening_draft', d.id);
END $$;

-- الترحيل: يفتح السنوات الناقصة، ثم كل سطر عبر do_opening_post في المعاملة نفسها (كله أو لا شيء).
-- خطأ السطر يُعاد بسببه ورقمه في HINT (السبب[:السطر])؛ DETAIL يبقى كما هو.
CREATE FUNCTION app_private.do_opening_draft_post(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.opening_drafts;
  x jsonb;
  n integer := 0;
  r jsonb;
  v_ids uuid[] := '{}';
  v_state text;
  v_detail text;
  v_hint text;
  v_msg text;
  ver integer;
BEGIN
  PERFORM app_private.require('coa.manage');
  d := app_private.guard_opening_draft((p ->> 'draft')::uuid, p -> 'version');
  IF jsonb_array_length(d.lines) = 0 THEN
    PERFORM app_private.invalid_why('lines', 'LINE_COUNT', NULL);
  END IF;
  PERFORM app_private.open_years_through(c, d.doc_date);
  FOR x IN SELECT e FROM jsonb_array_elements(d.lines) e LOOP
    n := n + 1;
    BEGIN
      r := app_private.do_opening_post(p_op, x || jsonb_build_object('branch', d.branch_id, 'date', d.doc_date::text), NULL);
    EXCEPTION WHEN SQLSTATE 'QDVAL' OR SQLSTATE 'QDSTA' THEN
      GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_detail = PG_EXCEPTION_DETAIL, v_hint = PG_EXCEPTION_HINT, v_msg = MESSAGE_TEXT;
      RAISE EXCEPTION '%', v_msg USING ERRCODE = v_state, DETAIL = v_detail,
        HINT = coalesce(nullif(split_part(v_hint, ':', 1), ''), CASE WHEN v_state = 'QDVAL' THEN 'FIELD_INVALID' ELSE v_detail END) || ':' || n;
    END;
    v_ids := v_ids || (r ->> 'id')::uuid;
  END LOOP;
  UPDATE app.opening_drafts x SET status = 'posted', entry_ids = v_ids, updated_by = app.user_id()
  WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'opening_draft_posted', d.id);
  RETURN app_private.res('opening_draft', d.id, ver);
END $$;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('opening.save_draft', 1, 'company', 'do_opening_draft_save', 'coa.manage', 'company', 'normal', false, false, false, 300, '{draft,version,branch,date,note,lines}', true, NULL, NULL, '{}'),
  ('opening.delete_draft', 1, 'company', 'do_opening_draft_delete', 'coa.manage', 'company', 'normal', false, false, false, 1, '{draft,version}', true, NULL, NULL, '{}'),
  ('opening.post_draft', 1, 'company', 'do_opening_draft_post', 'coa.manage', 'company', 'high', false, false, false, 300, '{draft,version}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- مستندات الافتتاح: الأحدث أولاً، بإجمالي المدين (أصول) والدائن (التزامات) حسب جانب الحدث.
CREATE FUNCTION app_private.opening_side(p_line jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE
    WHEN p_line ->> 'event' IN ('opening_customer_credit', 'opening_payable', 'opening_customer_deposit') THEN 'credit'
    WHEN p_line ->> 'event' = 'opening_courier_custody' AND p_line ->> 'direction' = 'credit' THEN 'credit'
    WHEN p_line ->> 'event' IS NULL THEN NULL
    ELSE 'debit' END
$$;

CREATE FUNCTION app.list_opening_drafts(p_status text, p_after uuid)
RETURNS TABLE (id uuid, status text, branch_id uuid, doc_date date, note text, lines integer, debit numeric, credit numeric,
  entries integer, updated_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  -- مثل الدليل: المالك (coa.manage) أو صاحب القواعد أو التقارير المالية يقرأ؛ الترحيل نفسه للمالك وحده.
  IF NOT (app_private.can('coa.manage') OR app_private.can('accounting.rules.manage')) THEN
    PERFORM app_private.require_any('reports.finance');
  END IF;
  RETURN QUERY SELECT x.id, x.status, x.branch_id, x.doc_date, x.note, jsonb_array_length(x.lines),
    (SELECT coalesce(sum((e ->> 'amount')::numeric), 0) FROM jsonb_array_elements(x.lines) e
      WHERE app_private.opening_side(e) = 'debit' AND jsonb_typeof(e -> 'amount') = 'number' AND NOT e ? 'currency'),
    (SELECT coalesce(sum((e ->> 'amount')::numeric), 0) FROM jsonb_array_elements(x.lines) e
      WHERE app_private.opening_side(e) = 'credit' AND jsonb_typeof(e -> 'amount') = 'number' AND NOT e ? 'currency'),
    coalesce(cardinality(x.entry_ids), 0), x.updated_at, x.version
  FROM app.opening_drafts x
  WHERE x.company_id = c AND (p_status IS NULL OR x.status = p_status) AND (p_after IS NULL OR x.id < p_after)
  ORDER BY x.id DESC LIMIT 101;
END $$;

-- المستند بسطوره، وقيوده بأرقامها بعد الترحيل.
CREATE FUNCTION app.read_opening_draft(p_draft uuid)
RETURNS TABLE (id uuid, status text, branch_id uuid, doc_date date, note text, lines jsonb, entries jsonb, updated_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  -- مثل الدليل: المالك (coa.manage) أو صاحب القواعد أو التقارير المالية يقرأ؛ الترحيل نفسه للمالك وحده.
  IF NOT (app_private.can('coa.manage') OR app_private.can('accounting.rules.manage')) THEN
    PERFORM app_private.require_any('reports.finance');
  END IF;
  RETURN QUERY SELECT x.id, x.status, x.branch_id, x.doc_date, x.note, x.lines,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', je.id, 'number', app_private.document_number(je.branch_id, 'journal', je.year, je.no),
        'event', je.event_key,
        'amount', (SELECT sum(l.amount) FROM app.journal_lines l WHERE l.company_id = c AND l.entry_id = je.id AND l.amount > 0))
      ORDER BY u.n), '[]')
     FROM unnest(x.entry_ids) WITH ORDINALITY u (eid, n)
     JOIN app.journal_entries je ON je.company_id = c AND je.id = u.eid),
    x.updated_at, x.version
  FROM app.opening_drafts x
  WHERE x.company_id = c AND x.id = p_draft;
END $$;

GRANT EXECUTE ON FUNCTION app.list_opening_drafts(text, uuid), app.read_opening_draft(uuid) TO qayd_app;

-- عملة الشركة الأساسية وملفها المحاسبي للواجهة (إجماليات الافتتاح تستثني البنود الأجنبية، وشاشات الجزء ب تحتاجها)
CREATE FUNCTION app.read_accounting_profile()
RETURNS TABLE (base_currency text, fiscal_start_month integer, rounding_cap numeric, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT (app_private.can('coa.manage') OR app_private.can('accounting.rules.manage')) THEN
    PERFORM app_private.require_any('reports.finance');
  END IF;
  RETURN QUERY SELECT x.base_currency, p.fiscal_start_month::integer, p.rounding_cap::numeric, p.version
  FROM app.companies x JOIN app.accounting_profiles p ON p.company_id = x.id
  WHERE x.id = c;
END $$;
GRANT EXECUTE ON FUNCTION app.read_accounting_profile() TO qayd_app;
