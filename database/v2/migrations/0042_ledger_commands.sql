-- أوامر وقراءات الأستاذ (R5-02): القيد اليدوي والعكس، فتح السنة المالية، قفل الفرع، البُعد الإلزامي،
-- وقراءات دفتر الأستاذ ودفتر القيود والمصدر و«لماذا هذا الحساب؟» والسنوات المالية.
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('journal.post', 1, 'company', 'do_journal_post', 'journal.post', 'payload', 'high', true, false, false, 200, '{branch,date,lines,description,reason}', true, NULL, NULL, '{}'),
  ('journal.reverse', 1, 'company', 'do_journal_reverse', 'journal.reverse', 'entity', 'high', true, false, false, 1, '{entry,date,reason}', true, NULL, NULL, '{}'),
  ('periods.open_year', 1, 'company', 'do_periods_open_year', 'periods.close', 'company', 'high', false, false, true, 1, '{}', true, NULL, NULL, '{}'),
  ('periods.lock_branch', 1, 'company', 'do_periods_lock_branch', 'periods.close', 'company', 'high', false, false, false, 1, '{branch,through}', true, NULL, NULL, '{}'),
  ('accounts.require_dimension', 1, 'company', 'do_accounts_require_dimension', 'coa.manage', 'company', 'high', false, false, false, 1, '{account,dimension}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- مراجعة R5-2 (قرار المالك): القيد اليدوي أخطر باب للتلاعب، فخطره عالٍ ويطلب MFA كعكس القيد
-- (FORCE RLS على الكتالوج يحجب التحديث بصمت، فيُرفع ويعاد في المعاملة نفسها، ويُفحص أن الصف تغيّر)
ALTER TABLE app.permissions NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE n integer;
BEGIN
  UPDATE app.permissions SET risk = 'high' WHERE key = 'journal.post' AND risk = 'normal';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'journal.post risk not raised (% rows)', n; END IF;
END $$;
ALTER TABLE app.permissions FORCE ROW LEVEL SECURITY;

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
    WHEN p_action = 'device_code_issued' THEN 'device_enrollment'
    WHEN p_action LIKE 'device\_%' THEN 'device'
    WHEN p_action LIKE 'operator\_%' THEN 'operator_session'
    WHEN p_action LIKE 'attribute\_%' THEN 'attribute_definition'
    WHEN p_action LIKE 'category\_%' THEN 'category'
    WHEN p_action LIKE 'product\_%' THEN 'product'
    WHEN p_action IN ('variant_updated', 'barcode_added', 'barcode_removed', 'unit_added', 'reference_cost_set', 'recipe_set') THEN 'product_variant'
    WHEN p_action = 'template_applied' THEN 'template_application'
    WHEN p_action LIKE 'stock\_request\_%' THEN 'stock_request'
    WHEN p_action LIKE 'stock\_transfer\_%' THEN 'transfer'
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
    WHEN p_action LIKE 'journal\_%' THEN 'journal_entry'
    WHEN p_action = 'fiscal_year_opened' THEN 'fiscal_year'
    WHEN p_action = 'branch_locked' THEN 'branch_lock'
    ELSE 'membership' END
$$;

-- منع تغيير شهر بداية السنة المالية بعد وجود سنة مالية (R5-02 §3.3)
CREATE OR REPLACE FUNCTION app_private.do_accounting_set_profile(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  pr app.accounting_profiles;
BEGIN
  PERFORM app_private.require('accounting.rules.manage');
  SELECT * INTO pr FROM app.accounting_profiles x WHERE x.company_id = c FOR UPDATE;
  IF pr.company_id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF pr.version <> p_expected THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = pr.version::text;
  END IF;
  IF p ? 'fiscal_start_month' AND (p ->> 'fiscal_start_month')::smallint IS DISTINCT FROM pr.fiscal_start_month
     AND EXISTS (SELECT 1 FROM app.fiscal_years y WHERE y.company_id = c) THEN
    RAISE EXCEPTION 'fiscal year already exists' USING ERRCODE = 'QDSTA', DETAIL = 'FISCAL_YEAR_EXISTS';
  END IF;
  IF p ? 'rounding_cap' AND (jsonb_typeof(p -> 'rounding_cap') <> 'number' OR (p ->> 'rounding_cap')::numeric < 0.001 OR (p ->> 'rounding_cap')::numeric > 1) THEN
    PERFORM app_private.invalid('rounding_cap');
  END IF;
  UPDATE app.accounting_profiles x SET
    fiscal_start_month = coalesce((p ->> 'fiscal_start_month')::smallint, x.fiscal_start_month),
    rounding_cap = coalesce(app_private.money_arg(p -> 'rounding_cap', 'rounding_cap'), x.rounding_cap)
  WHERE x.company_id = c;
  PERFORM app_private.record_company_event(c, app.user_id(), 'accounting_profile_set', c);
  RETURN app_private.res('accounting_profile', c, pr.version + 1);
END $$;

-- معالجة تواريخ غير موجودة تقويمياً (مثل 2026-02-30) كخطأ تحقق 422 بدل 500
CREATE OR REPLACE FUNCTION app_private.date_arg(p text, p_field text) RETURNS date
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF p IS NULL OR p !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    PERFORM app_private.invalid(p_field);
  END IF;
  RETURN p::date;
EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
  PERFORM app_private.invalid(p_field);
END $$;

-- معالجات الأوامر الخمسة ---------------------------------------------------
CREATE FUNCTION app_private.do_journal_post(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_branch uuid := (p ->> 'branch')::uuid;
  v_elem jsonb;
  v_lbr uuid;
  v_id uuid;
BEGIN
  PERFORM app_private.require('journal.post', v_branch);
  IF jsonb_typeof(p -> 'lines') = 'array' THEN
    FOR v_elem IN SELECT jsonb_array_elements(p -> 'lines') LOOP
      IF jsonb_typeof(v_elem) = 'object' AND v_elem ? 'branch' THEN
        BEGIN
          v_lbr := (v_elem ->> 'branch')::uuid;
        EXCEPTION WHEN invalid_text_representation THEN
          PERFORM app_private.invalid('lines');
        END;
        IF v_lbr IS NOT NULL THEN
          PERFORM app_private.require('journal.post', v_lbr);
        END IF;
      END IF;
    END LOOP;
  END IF;
  v_id := app_private.ledger_manual(p_op, v_branch, app_private.date_arg(p ->> 'date', 'date'), p -> 'lines', p ->> 'description', p ->> 'reason');
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'journal_posted', v_id);
  RETURN app_private.res('journal_entry', v_id, 1);
END $$;

CREATE FUNCTION app_private.do_journal_reverse(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  orig app.journal_entries;
  v_date date;
  v_id uuid;
BEGIN
  PERFORM app_private.require_any('journal.reverse');
  SELECT * INTO orig FROM app.journal_entries e WHERE e.company_id = c AND e.id = (p ->> 'entry')::uuid;
  IF orig.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require('journal.reverse', orig.branch_id);
  IF orig.kind = 'event' THEN
    RAISE EXCEPTION 'event entry reverses via source document' USING ERRCODE = 'QDSTA', DETAIL = 'SOURCE_DOCUMENT';
  END IF;
  IF p ? 'date' AND p ->> 'date' IS NOT NULL THEN
    v_date := app_private.date_arg(p ->> 'date', 'date');
  ELSE
    SELECT (now() AT TIME ZONE x.timezone)::date INTO v_date FROM app.companies x WHERE x.id = c;
  END IF;
  v_id := app_private.ledger_reverse(p_op, orig.id, v_date, p ->> 'reason');
  PERFORM app_private.record_company_event(c, app.user_id(), 'journal_reversed', v_id);
  RETURN app_private.res('journal_entry', v_id, 1);
END $$;

CREATE FUNCTION app_private.do_periods_open_year(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_last date;
  v_today date;
  v_month smallint;
  v_start date;
  v_id uuid;
BEGIN
  PERFORM app_private.require('periods.close');
  SELECT max(y.end_date) INTO v_last FROM app.fiscal_years y WHERE y.company_id = c;
  IF v_last IS NOT NULL THEN
    v_start := v_last + 1;
  ELSE
    SELECT (now() AT TIME ZONE x.timezone)::date INTO v_today FROM app.companies x WHERE x.id = c;
    SELECT coalesce(pr.fiscal_start_month, 1) INTO v_month FROM app.accounting_profiles pr WHERE pr.company_id = c;
    v_month := coalesce(v_month, 1);
    v_start := make_date(extract(year FROM v_today)::int - CASE WHEN extract(month FROM v_today)::int < v_month THEN 1 ELSE 0 END, v_month, 1);
  END IF;
  v_id := app_private.open_fiscal_year(c, v_start);
  PERFORM app_private.record_company_event(c, app.user_id(), 'fiscal_year_opened', v_id);
  RETURN app_private.res('fiscal_year', v_id, 1);
END $$;

CREATE FUNCTION app_private.do_periods_lock_branch(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_branch uuid := (p ->> 'branch')::uuid;
  v_through date := app_private.date_arg(p ->> 'through', 'through');
  v_today date;
  v_cur date;
  v_ver integer;
BEGIN
  PERFORM app_private.require('periods.close');
  IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = v_branch) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT (now() AT TIME ZONE x.timezone)::date INTO v_today FROM app.companies x WHERE x.id = c;
  IF v_through > v_today THEN
    PERFORM app_private.invalid('through');
  END IF;
  PERFORM app_private.lock_period_exclusive(c);
  SELECT b.locked_through INTO v_cur FROM app.branch_locks b WHERE b.company_id = c AND b.branch_id = v_branch FOR UPDATE;
  IF FOUND THEN
    IF v_through < v_cur THEN
      RAISE EXCEPTION 'cannot move branch lock backward' USING ERRCODE = 'QDSTA', DETAIL = 'LOCK_BACKWARD';
    END IF;
    UPDATE app.branch_locks b SET locked_through = v_through WHERE b.company_id = c AND b.branch_id = v_branch RETURNING b.version INTO v_ver;
  ELSE
    INSERT INTO app.branch_locks (company_id, branch_id, locked_through) VALUES (c, v_branch, v_through) RETURNING version INTO v_ver;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'branch_locked', v_branch);
  RETURN app_private.res('branch_lock', v_branch, v_ver);
END $$;

CREATE FUNCTION app_private.do_accounts_require_dimension(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_acc uuid := (p ->> 'account')::uuid;
  v_def uuid;
BEGIN
  PERFORM app_private.require('coa.manage');
  IF NOT EXISTS (SELECT 1 FROM app.accounts a WHERE a.company_id = c AND a.id = v_acc) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT d.id INTO v_def FROM app.dimension_definitions d WHERE d.company_id = c AND d.key = p ->> 'dimension' AND d.status = 'active';
  IF v_def IS NULL THEN
    PERFORM app_private.invalid('dimension');
  END IF;
  INSERT INTO app.account_dimension_rules (company_id, account_id, definition_id) VALUES (c, v_acc, v_def);
  PERFORM app_private.record_company_event(c, app.user_id(), 'account_dimension_required', v_acc);
  RETURN app_private.res('account', v_acc);
END $$;

-- القراءات الست ------------------------------------------------------------
CREATE FUNCTION app.list_account_ledger(p_account uuid, p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, entry_id uuid, line_no smallint, entry_date date, branch_id uuid, amount numeric(18,3), currency text,
  amount_tx numeric(18,6), rate numeric(20,10), activity_id uuid, cost_center_id uuid, dimension_set_id uuid, warehouse_id uuid,
  rule_set_version integer, rule_line smallint, memo text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_all boolean := false;
  v_branches uuid[];
  v_from date;
  v_to date;
  v_after_date date;
  v_after_entry uuid;
  v_after_line smallint;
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
  -- المؤشر سطر لا قيد: قيد بسطرين على الحساب نفسه لا يُقطع بين صفحتين
  IF p_after IS NOT NULL THEN
    SELECT l.entry_date, l.entry_id, l.line_no INTO v_after_date, v_after_entry, v_after_line
    FROM app.journal_lines l WHERE l.company_id = c AND l.id = p_after AND l.account_id = p_account;
    IF v_after_date IS NULL THEN RETURN; END IF;
  END IF;
  RETURN QUERY
  SELECT l.id, l.entry_id, l.line_no, l.entry_date, l.branch_id, l.amount, l.currency, l.amount_tx, l.rate,
         l.activity_id, l.cost_center_id, l.dimension_set_id, l.warehouse_id, l.rule_set_version, l.rule_line, l.memo
  FROM app.journal_lines l
  WHERE l.company_id = c AND l.account_id = p_account AND l.book = 'main'
    AND (v_from IS NULL OR l.entry_date >= v_from)
    AND (v_to IS NULL OR l.entry_date <= v_to)
    AND (v_after_date IS NULL OR (l.entry_date, l.entry_id, l.line_no) > (v_after_date, v_after_entry, v_after_line))
    AND (v_all OR l.branch_id = ANY (v_branches))
  ORDER BY l.entry_date, l.entry_id, l.line_no
  LIMIT 101;
END $$;

CREATE FUNCTION app.list_journal(p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, book text, kind text, branch_id uuid, year smallint, no bigint, entry_date date, period_id uuid,
  posted_at timestamptz, event_key text, source_type text, source_id uuid, reverses_id uuid, description text, reason text)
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
         e.event_key, e.source_type, e.source_id, e.reverses_id, e.description, e.reason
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
  template_key text, template_version smallint, reverses_id uuid, description text, reason text, lines jsonb)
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
          FROM app.journal_lines l WHERE l.company_id = c AND l.entry_id = e.id)
  FROM app.journal_entries e
  WHERE e.company_id = c AND e.id = p_entry AND (v_all OR e.branch_id = ANY (v_branches));
END $$;

CREATE FUNCTION app.list_entries_by_source(p_type text, p_source uuid, p_after uuid)
RETURNS TABLE (id uuid, book text, kind text, branch_id uuid, year smallint, no bigint, entry_date date, period_id uuid,
  posted_at timestamptz, event_key text, source_type text, source_id uuid, reverses_id uuid, description text, reason text)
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
         e.event_key, e.source_type, e.source_id, e.reverses_id, e.description, e.reason
  FROM app.journal_entries e
  WHERE e.company_id = c AND e.book = 'main' AND e.source_type = p_type AND e.source_id = p_source
    AND (v_all OR e.branch_id = ANY (v_branches))
    AND (p_after IS NULL OR e.id > p_after)
  ORDER BY e.id
  LIMIT 101;
END $$;

CREATE FUNCTION app.explain_account(p_role text, p_date date, p_branch uuid, p_activity uuid, p_category uuid, p_warehouse_kind text)
RETURNS TABLE (role text, account jsonb, candidates jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_date date;
  v_win integer;
  v_acc_id uuid;
  v_acc jsonb;
  v_cands jsonb;
BEGIN
  IF NOT app_private.can('accounting.rules.manage') THEN
    PERFORM app_private.require_any('reports.finance');
  END IF;
  IF p_role IS NULL OR NOT EXISTS (SELECT 1 FROM app.posting_roles r WHERE r.key = p_role) THEN
    RETURN;
  END IF;
  IF p_date IS NOT NULL THEN
    v_date := p_date;
  ELSE
    SELECT (now() AT TIME ZONE x.timezone)::date INTO v_date FROM app.companies x WHERE x.id = c;
  END IF;
  SELECT x.weight, x.account_id INTO v_win, v_acc_id
  FROM app_private.account_candidates(c, p_role, v_date, p_branch, p_activity, p_category, p_warehouse_kind) x
  WHERE x.account_id IS NOT NULL ORDER BY x.weight DESC LIMIT 1;
  IF v_acc_id IS NOT NULL THEN
    SELECT jsonb_build_object('id', a.id, 'code', a.code, 'name', a.name) INTO v_acc
    FROM app.accounts a WHERE a.company_id = c AND a.id = v_acc_id;
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'branch', x.branch_id, 'activity', x.activity_id, 'category', x.category_id, 'warehouse_kind', x.warehouse_kind,
    'valid_from', x.valid_from, 'account', x.account_id, 'weight', x.weight,
    'winner', (x.account_id IS NOT NULL AND x.weight = v_win)
  ) ORDER BY x.weight DESC), '[]'::jsonb) INTO v_cands
  FROM app_private.account_candidates(c, p_role, v_date, p_branch, p_activity, p_category, p_warehouse_kind) x;
  RETURN QUERY SELECT p_role, v_acc, v_cands;
END $$;

CREATE FUNCTION app.list_fiscal_years(p_after uuid)
RETURNS TABLE (id uuid, start_date date, end_date date, status text, version integer, periods jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_after_start date;
BEGIN
  IF NOT app_private.can('accounting.rules.manage') THEN
    PERFORM app_private.require_any('reports.finance');
  END IF;
  IF p_after IS NOT NULL THEN
    SELECT y.start_date INTO v_after_start FROM app.fiscal_years y WHERE y.company_id = c AND y.id = p_after;
    IF v_after_start IS NULL THEN RETURN; END IF;
  END IF;
  RETURN QUERY
  SELECT y.id, y.start_date, y.end_date, y.status, y.version,
         (SELECT coalesce(jsonb_agg(jsonb_build_object(
            'id', p.id, 'no', p.no, 'start_date', p.start_date, 'end_date', p.end_date, 'status', p.status, 'version', p.version
          ) ORDER BY p.no), '[]'::jsonb)
          FROM app.periods p WHERE p.company_id = c AND p.fiscal_year_id = y.id)
  FROM app.fiscal_years y
  WHERE y.company_id = c AND (v_after_start IS NULL OR (y.start_date, y.id) > (v_after_start, p_after))
  ORDER BY y.start_date, y.id
  LIMIT 101;
END $$;

GRANT EXECUTE ON FUNCTION
  app.list_account_ledger(uuid, date, date, uuid),
  app.list_journal(date, date, uuid),
  app.read_journal_entry(uuid),
  app.list_entries_by_source(text, uuid, uuid),
  app.explain_account(text, date, uuid, uuid, uuid, text),
  app.list_fiscal_years(uuid)
TO qayd_app;
