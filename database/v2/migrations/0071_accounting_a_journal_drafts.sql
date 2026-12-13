-- R6-3 الجزء أ (2): القيد اليدوي مسودةً بطراز فواتير R6-2: تُحفظ ناقصة أو غير متوازنة وبلا رقم،
-- والرقم JV يُعطى عند الترحيل (عبر journal.post نفسه: ledger_manual والموافقات)، ودفتر القيود بحالة «معكوس».
SET LOCAL ROLE qayd_owner;

CREATE TABLE app.journal_drafts (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id           uuid NOT NULL,
  status       text NOT NULL CHECK (status IN ('draft', 'submitted', 'posted')),
  branch_id    uuid NOT NULL,
  doc_date     date NOT NULL,
  description  text CHECK (char_length(description) BETWEEN 1 AND 300),
  reason       text CHECK (char_length(reason) BETWEEN 1 AND 300),
  lines        jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) <= 200),
  entry_id     uuid,
  approval_id  uuid,
  created_by   uuid NOT NULL,
  updated_by   uuid NOT NULL,
  version      integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK ((status = 'posted') = (entry_id IS NOT NULL)),
  CHECK ((status = 'submitted') = (approval_id IS NOT NULL)),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, approval_id) REFERENCES app.approval_requests (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX journal_drafts_branch_idx ON app.journal_drafts (company_id, branch_id, id);
CREATE INDEX journal_drafts_approval_idx ON app.journal_drafts (company_id, approval_id) WHERE approval_id IS NOT NULL;
CREATE UNIQUE INDEX journal_drafts_entry_key ON app.journal_drafts (company_id, entry_id) WHERE entry_id IS NOT NULL;
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.journal_drafts FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.journal_drafts FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'created_by', 'created_at');
ALTER TABLE app.journal_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.journal_drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.journal_drafts FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- سطور المسودة كما كتبها المستخدم: كائنات بالمفاتيح المعروفة فقط، والفحص الكامل عند الترحيل.
CREATE FUNCTION app_private.journal_draft_lines(p jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE x jsonb;
BEGIN
  IF p IS NULL OR jsonb_typeof(p) <> 'array' OR jsonb_array_length(p) > 200 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR x IN SELECT jsonb_array_elements(p) LOOP
    IF jsonb_typeof(x) <> 'object' OR (x - '{account,debit,credit,branch,cost_center,dimensions,memo}'::text[]) <> '{}'::jsonb THEN
      PERFORM app_private.invalid('lines');
    END IF;
  END LOOP;
  RETURN p;
END $$;

-- المسودة للتعديل: بنسختها، ويراها من يرحّل في فرعها، ولا تُعدّل بعد الإرسال أو الترحيل.
CREATE FUNCTION app_private.guard_journal_draft(p_draft uuid, p_version jsonb) RETURNS app.journal_drafts
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.journal_drafts;
BEGIN
  SELECT * INTO d FROM app.journal_drafts x WHERE x.company_id = app.company_id() AND x.id = p_draft FOR UPDATE;
  IF d.id IS NULL OR NOT app_private.can('journal.post', d.branch_id) THEN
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

CREATE FUNCTION app_private.do_journal_draft_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  b uuid := (p ->> 'branch')::uuid;
  l jsonb := app_private.journal_draft_lines(coalesce(p -> 'lines', '[]'));
  d app.journal_drafts;
  v_id uuid;
  ver integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.branches x WHERE x.company_id = c AND x.id = b) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require('journal.post', b);
  IF p ->> 'draft' IS NULL THEN
    v_id := app_private.new_id();
    INSERT INTO app.journal_drafts (company_id, id, status, branch_id, doc_date, description, reason, lines, created_by, updated_by)
    VALUES (c, v_id, 'draft', b, app_private.date_arg(p ->> 'date', 'date'), nullif(btrim(p ->> 'description'), ''), nullif(btrim(p ->> 'reason'), ''), l,
      app.user_id(), app.user_id())
    RETURNING version INTO ver;
  ELSE
    d := app_private.guard_journal_draft((p ->> 'draft')::uuid, p -> 'version');
    v_id := d.id;
    UPDATE app.journal_drafts x SET branch_id = b, doc_date = app_private.date_arg(p ->> 'date', 'date'),
      description = nullif(btrim(p ->> 'description'), ''), reason = nullif(btrim(p ->> 'reason'), ''), lines = l, updated_by = app.user_id()
    WHERE x.company_id = c AND x.id = v_id RETURNING x.version INTO ver;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'journal_draft_saved', v_id);
  RETURN app_private.res('journal_draft', v_id, ver);
END $$;

CREATE FUNCTION app_private.do_journal_draft_delete(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.journal_drafts;
BEGIN
  d := app_private.guard_journal_draft((p ->> 'draft')::uuid, p -> 'version');
  DELETE FROM app.journal_drafts x WHERE x.company_id = d.company_id AND x.id = d.id;
  PERFORM app_private.record_company_event(d.company_id, app.user_id(), 'journal_draft_deleted', d.id);
  RETURN app_private.res('journal_draft', d.id);
END $$;

-- الترحيل: بالرمز، وعبر do_journal_post نفسه (الصلاحية لكل فرع، والموافقات، وledger_manual بأسبابه).
-- السطر بلا فرع يأخذ فرع الرأس. إن طلبت السياسة موافقة تصير المسودة «مرسلة» ومعها الطلب، ولا تُعدّل.
CREATE FUNCTION app_private.do_journal_draft_post_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.journal_drafts;
  r jsonb;
  v_reason text;
  ver integer;
BEGIN
  PERFORM app_private.require_second_factor();
  d := app_private.guard_journal_draft((p ->> 'draft')::uuid, p -> 'version');
  v_reason := coalesce(nullif(btrim(p ->> 'reason'), ''), d.reason);
  r := app_private.do_journal_post(p_op, jsonb_strip_nulls(jsonb_build_object(
    'branch', d.branch_id, 'date', d.doc_date::text, 'description', d.description, 'reason', v_reason,
    'lines', (SELECT coalesce(jsonb_agg(CASE WHEN x ? 'branch' THEN x ELSE x || jsonb_build_object('branch', d.branch_id) END ORDER BY n), '[]')
              FROM jsonb_array_elements(d.lines) WITH ORDINALITY e (x, n)))), p_expected);
  IF r ->> 'type' = 'journal_entry' THEN
    UPDATE app.journal_drafts x SET status = 'posted', entry_id = (r ->> 'id')::uuid, reason = v_reason, updated_by = app.user_id()
    WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO ver;
  ELSE
    UPDATE app.journal_drafts x SET status = 'submitted', approval_id = (r ->> 'id')::uuid, reason = v_reason, updated_by = app.user_id()
    WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO ver;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'journal_draft_posted', d.id);
  RETURN app_private.res('journal_draft', d.id, ver);
END $$;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('journal.save_draft', 1, 'company', 'do_journal_draft_save', 'journal.post', 'payload', 'normal', false, false, false, 200, '{draft,version,branch,date,description,reason,lines}', true, NULL, NULL, '{}'),
  ('journal.delete_draft', 1, 'company', 'do_journal_draft_delete', 'journal.post', 'payload', 'normal', false, false, false, 1, '{draft,version}', true, NULL, NULL, '{}'),
  ('journal.post_draft', 1, 'company', 'do_journal_draft_post_mfa', 'journal.post', 'payload', 'high', false, false, false, 200, '{draft,version,reason}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION app_private.entity_of(p_action text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE
    WHEN p_action IN ('member_invited', 'invitation_revoked') THEN 'invitation'
    WHEN p_action IN ('role_granted', 'role_revoked') THEN 'role_grant'
    WHEN p_action LIKE 'role\_%' THEN 'role'
    WHEN p_action LIKE 'exception\_%' THEN 'permission_exception'
    WHEN p_action LIKE 'ownership\_%' THEN 'ownership_offer'
    WHEN p_action LIKE 'group\_%' THEN 'group_grant'
    WHEN p_action LIKE 'transfer\_%' THEN 'company_transfer'
    WHEN p_action LIKE 'sod\_%' OR p_action = 'company_created' THEN 'company'
    WHEN p_action IN ('branch_created', 'warehouse_created', 'register_created') THEN left(p_action, -8)
    WHEN p_action = 'device_code_issued' THEN 'device_enrollment'
    WHEN p_action LIKE 'device\_%' THEN 'device'
    WHEN p_action LIKE 'operator\_%' THEN 'operator_session'
    WHEN p_action LIKE 'attribute\_%' THEN 'attribute_definition'
    WHEN p_action LIKE 'category\_%' THEN 'category'
    WHEN p_action LIKE 'product\_%' THEN 'product'
    WHEN p_action LIKE 'brand\_%' THEN 'brand' -- R6-2B
    WHEN p_action IN ('variant_updated', 'barcode_added', 'barcode_removed', 'unit_added', 'reference_cost_set', 'recipe_set') THEN 'product_variant'
    WHEN p_action = 'template_applied' THEN 'template_application'
    WHEN p_action LIKE 'stock\_request\_%' THEN 'stock_request'
    WHEN p_action LIKE 'stock\_transfer\_%' THEN 'transfer'
    WHEN p_action LIKE 'stock\_writedown\_%' THEN 'stock_writedown'
    WHEN p_action LIKE 'stock\_draft\_%' THEN 'stock_draft' -- R6-2
    WHEN p_action LIKE 'stock\_%' THEN 'stock_document'
    WHEN p_action LIKE 'count\_%' THEN 'count'
    WHEN p_action LIKE 'lot\_%' THEN 'lot'
    WHEN p_action LIKE 'substitution\_%' THEN 'substitution_group'
    WHEN p_action LIKE 'customer\_%' THEN 'customer'
    WHEN p_action = 'reservation_policy_set' THEN 'reservation_policy'
    WHEN p_action LIKE 'reservation\_%' THEN 'reservation'
    WHEN p_action LIKE 'account\_%' THEN 'account'
    WHEN p_action LIKE 'cost\_center\_%' THEN 'cost_center'
    WHEN p_action LIKE 'dimension\_%' THEN 'dimension_definition'
    WHEN p_action LIKE 'accounting\_%' THEN 'accounting_profile'
    WHEN p_action = 'determination_set' THEN 'account_determination'
    WHEN p_action LIKE 'rule\_set\_%' THEN 'posting_rule_set'
    WHEN p_action LIKE 'journal\_draft\_%' THEN 'journal_draft' -- R6-3
    WHEN p_action LIKE 'opening\_draft\_%' THEN 'opening_draft' -- R6-3
    WHEN p_action LIKE 'journal\_%' THEN 'journal_entry'
    WHEN p_action LIKE 'fiscal\_year\_%' THEN 'fiscal_year'
    WHEN p_action = 'branch_locked' THEN 'branch_lock'
    WHEN p_action LIKE 'party\_%' THEN 'party'
    WHEN p_action LIKE 'treasury\_transfer\_%' THEN 'treasury_transfer'
    WHEN p_action LIKE 'treasury\_%' THEN 'treasury'
    WHEN p_action LIKE 'payment\_%' THEN 'payment'
    WHEN p_action = 'allocation_recorded' THEN 'allocation'
    WHEN p_action = 'receivable_written_off' THEN 'open_item'
    WHEN p_action = 'credit_allowance_set' THEN 'credit_allowance'
    WHEN p_action = 'fx_policy_set' THEN 'fx_rate_policy'
    WHEN p_action = 'fx_revalued' THEN 'fx_revaluation'
    WHEN p_action LIKE 'fx\_rate\_%' THEN 'fx_rate'
    WHEN p_action LIKE 'approval\_policy\_%' THEN 'approval_policy'
    WHEN p_action LIKE 'approval\_%' THEN 'approval_request'
    WHEN p_action LIKE 'expense\_%' THEN 'expense'
    WHEN p_action LIKE 'payroll\_%' THEN 'payroll_run'
    WHEN p_action = 'advance_granted' THEN 'employee_advance'
    WHEN p_action LIKE 'period\_%' THEN 'period'
    ELSE 'membership' END
$$;

-- مسودات القيود: الأحدث أولاً، لمن يرحّل في فرعها. الرقم لا يظهر إلا بعد الترحيل.
CREATE FUNCTION app.list_journal_drafts(p_status text, p_after uuid)
RETURNS TABLE (id uuid, status text, branch_id uuid, doc_date date, description text, lines integer, debit numeric, credit numeric,
  entry_id uuid, number text, approval_id uuid, approval_status text, updated_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('journal.post');
  RETURN QUERY SELECT x.id, x.status, x.branch_id, x.doc_date, x.description, jsonb_array_length(x.lines),
    (SELECT coalesce(sum((e ->> 'debit')::numeric), 0) FROM jsonb_array_elements(x.lines) e WHERE e ->> 'debit' ~ '^\d{1,15}(\.\d{1,3})?$'),
    (SELECT coalesce(sum((e ->> 'credit')::numeric), 0) FROM jsonb_array_elements(x.lines) e WHERE e ->> 'credit' ~ '^\d{1,15}(\.\d{1,3})?$'),
    x.entry_id,
    CASE WHEN je.id IS NOT NULL THEN app_private.document_number(je.branch_id, 'journal', je.year, je.no) END,
    x.approval_id, ar.status, x.updated_at, x.version
  FROM app.journal_drafts x
  LEFT JOIN app.journal_entries je ON je.company_id = x.company_id AND je.id = x.entry_id
  LEFT JOIN app.approval_requests ar ON ar.company_id = x.company_id AND ar.id = x.approval_id
  WHERE x.company_id = c AND (p_status IS NULL OR x.status = p_status) AND (p_after IS NULL OR x.id < p_after)
    AND app_private.can('journal.post', x.branch_id)
  ORDER BY x.id DESC LIMIT 101;
END $$;

CREATE FUNCTION app.read_journal_draft(p_draft uuid)
RETURNS TABLE (id uuid, status text, branch_id uuid, doc_date date, description text, reason text, lines jsonb,
  entry_id uuid, number text, approval_id uuid, approval_status text, updated_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('journal.post');
  RETURN QUERY SELECT x.id, x.status, x.branch_id, x.doc_date, x.description, x.reason, x.lines, x.entry_id,
    CASE WHEN je.id IS NOT NULL THEN app_private.document_number(je.branch_id, 'journal', je.year, je.no) END,
    x.approval_id, ar.status, x.updated_at, x.version
  FROM app.journal_drafts x
  LEFT JOIN app.journal_entries je ON je.company_id = x.company_id AND je.id = x.entry_id
  LEFT JOIN app.approval_requests ar ON ar.company_id = x.company_id AND ar.id = x.approval_id
  WHERE x.company_id = c AND x.id = p_draft AND app_private.can('journal.post', x.branch_id);
END $$;

-- دفتر القيود للمنضدة: الأحدث أولاً، بمرشح النوع (manual، reversal، event، reversed = ما عُكس)، والإجمالي،
-- ورقم القيد العاكس إن عُكس ورقم الأصل إن كان عكساً. نسخة list_journal (0056) تبقى كما هي.
CREATE FUNCTION app.list_journal_book(p_kind text, p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, kind text, branch_id uuid, entry_date date, number text, description text, reason text,
  total numeric, lines integer, source_type text, reverses_id uuid, reverses_number text, reversed_by uuid, reversed_by_number text, posted_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_all boolean := false;
  v_branches uuid[];
  v_after_date date;
BEGIN
  IF app_private.can('accounting.rules.manage') THEN
    v_all := true;
  ELSE
    PERFORM app_private.require_any('reports.finance');
    v_all := app_private.scope_is_all('reports.finance');
    IF NOT v_all THEN v_branches := app_private.scope_branches('reports.finance'); END IF;
  END IF;
  IF p_kind IS NOT NULL AND p_kind NOT IN ('manual', 'reversal', 'event', 'reversed') THEN
    PERFORM app_private.invalid('kind');
  END IF;
  IF p_after IS NOT NULL THEN
    SELECT e.entry_date INTO v_after_date FROM app.journal_entries e WHERE e.company_id = c AND e.id = p_after;
    IF v_after_date IS NULL THEN RETURN; END IF;
  END IF;
  RETURN QUERY
  SELECT e.id, e.kind, e.branch_id, e.entry_date,
    app_private.document_number(e.branch_id, 'journal', e.year, e.no), e.description, e.reason,
    (SELECT coalesce(sum(l.amount), 0) FROM app.journal_lines l WHERE l.company_id = c AND l.entry_id = e.id AND l.amount > 0),
    (SELECT count(*)::integer FROM app.journal_lines l WHERE l.company_id = c AND l.entry_id = e.id),
    e.source_type, e.reverses_id,
    CASE WHEN o.id IS NOT NULL THEN app_private.document_number(o.branch_id, 'journal', o.year, o.no) END,
    r.id, CASE WHEN r.id IS NOT NULL THEN app_private.document_number(r.branch_id, 'journal', r.year, r.no) END,
    e.posted_at
  FROM app.journal_entries e
  LEFT JOIN app.journal_entries o ON o.company_id = c AND o.id = e.reverses_id
  LEFT JOIN app.journal_entries r ON r.company_id = c AND r.reverses_id = e.id
  WHERE e.company_id = c AND e.book = 'main'
    AND (p_kind IS NULL OR (p_kind = 'reversed' AND r.id IS NOT NULL) OR (p_kind <> 'reversed' AND e.kind = p_kind))
    AND (p_from IS NULL OR e.entry_date >= p_from)
    AND (p_to IS NULL OR e.entry_date <= p_to)
    AND (v_after_date IS NULL OR (e.entry_date, e.id) < (v_after_date, p_after))
    AND (v_all OR e.branch_id = ANY (v_branches))
  ORDER BY e.entry_date DESC, e.id DESC
  LIMIT 101;
END $$;

GRANT EXECUTE ON FUNCTION app.list_journal_drafts(text, uuid), app.read_journal_draft(uuid), app.list_journal_book(text, date, date, uuid) TO qayd_app;
