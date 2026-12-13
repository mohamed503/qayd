-- R6-3 الجزء أ (1): أسباب رفض مسمّاة للقيد اليدوي، وتحقق ثنائي على الترحيل والعكس وإقفال السنة،
-- ومفتاح بُعد يولّده الخادم، وقراءتا الأبعاد الإلزامية وأقفال الفروع.
-- لا يتغير DETAIL القديم في أي خطأ (الاختبارات القديمة تبقى كما هي)؛ السبب يضاف في HINT.
SET LOCAL ROLE qayd_owner;

-- A1: خطأ تحقق بسبب ورقم سطر. DETAIL = الحقل كما في invalid، وHINT = السبب[:رقم السطر].
CREATE FUNCTION app_private.invalid_why(p_field text, p_why text, p_line integer) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'invalid %', p_field USING ERRCODE = 'QDVAL', DETAIL = p_field,
    HINT = p_why || coalesce(':' || p_line::text, '');
END $$;

-- القاعدة نفسها كما في 0041 تماماً (حساب حركة فعّال بلا نوع رقابي)، والجديد أن كل رفض يسمّي سببه وسطره.
CREATE OR REPLACE FUNCTION app_private.ledger_manual(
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
    PERFORM app_private.invalid_why('lines', 'LINE_COUNT', NULL);
  END IF;

  FOR v_elem IN SELECT jsonb_array_elements(p_lines) LOOP
    v_idx := v_idx + 1;
    IF jsonb_typeof(v_elem) <> 'object'
       OR (v_elem - '{account,debit,credit,branch,cost_center,dimensions,memo}'::text[]) <> '{}'::jsonb
       OR (v_elem ? 'debit') = (v_elem ? 'credit') THEN
      PERFORM app_private.invalid_why('lines', CASE WHEN jsonb_typeof(v_elem) = 'object' AND v_elem ? 'debit' AND v_elem ? 'credit' THEN 'BOTH_SIDES' WHEN jsonb_typeof(v_elem) = 'object' AND NOT v_elem ? 'debit' AND NOT v_elem ? 'credit' THEN 'NO_AMOUNT' ELSE 'LINE_SHAPE' END, v_idx);
    END IF;
    BEGIN
      v_acc := (v_elem ->> 'account')::uuid;
      v_br := (v_elem ->> 'branch')::uuid;
      v_cc := (v_elem ->> 'cost_center')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      PERFORM app_private.invalid_why('lines', 'LINE_SHAPE', v_idx);
    END;
    IF v_acc IS NULL OR v_br IS NULL THEN
      PERFORM app_private.invalid_why('lines', CASE WHEN v_acc IS NULL THEN 'ACCOUNT_MISSING' ELSE 'BRANCH_MISSING' END, v_idx);
    END IF;
    IF v_elem ? 'debit' THEN
      v_amt := app_private.parse_amount(v_elem -> 'debit', 'lines');
      IF v_amt <= 0 THEN PERFORM app_private.invalid_why('lines', 'NO_AMOUNT', v_idx); END IF;
    ELSE
      v_amt := app_private.parse_amount(v_elem -> 'credit', 'lines');
      IF v_amt <= 0 THEN PERFORM app_private.invalid_why('lines', 'NO_AMOUNT', v_idx); END IF;
      v_amt := -v_amt;
    END IF;
    SELECT a.is_posting, a.status, a.control_kind INTO v_acc_row
    FROM app.accounts a WHERE a.company_id = c AND a.id = v_acc;
    IF NOT FOUND OR NOT v_acc_row.is_posting OR v_acc_row.status <> 'active' OR v_acc_row.control_kind IS NOT NULL THEN
      PERFORM app_private.invalid_why('lines', CASE WHEN NOT FOUND THEN 'ACCOUNT_MISSING' WHEN NOT v_acc_row.is_posting THEN 'GROUP_ACCOUNT' WHEN v_acc_row.status <> 'active' THEN 'ACCOUNT_INACTIVE' ELSE 'CONTROL_ACCOUNT' END, v_idx);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = v_br AND b.status = 'active') THEN
      PERFORM app_private.invalid_why('lines', 'BRANCH_INACTIVE', v_idx);
    END IF;
    IF v_cc IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.cost_centers x WHERE x.company_id = c AND x.id = v_cc AND x.status = 'active') THEN
      PERFORM app_private.invalid_why('lines', 'COST_CENTER_INACTIVE', v_idx);
    END IF;
    v_dim := app_private.dimension_set(c, v_elem -> 'dimensions');
    IF EXISTS (
      SELECT 1 FROM app.account_dimension_rules adr
      WHERE adr.company_id = c AND adr.account_id = v_acc
        AND (v_dim IS NULL OR NOT EXISTS (
          SELECT 1 FROM app.dimension_set_items di
          WHERE di.company_id = c AND di.set_id = v_dim AND di.definition_id = adr.definition_id))
    ) THEN
      PERFORM app_private.invalid_why('dimensions', 'DIMENSION_REQUIRED', v_idx);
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
    PERFORM app_private.invalid_why('lines', 'UNBALANCED', NULL);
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

-- A1: الفترة المقفلة وقفل الفرع والإقفال المبدئي يبقى DETAIL فيها PERIOD_CLOSED، ويضاف السبب الدقيق.
CREATE OR REPLACE FUNCTION app_private.check_posting_date(p_company uuid, p_date date, p_kind text, p_branches uuid[]) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE v record;
BEGIN
  SELECT p.id, p.status INTO v FROM app.periods p
  WHERE p.company_id = p_company AND p.start_date <= p_date AND p.end_date >= p_date;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no fiscal period for %', p_date USING ERRCODE = 'QDSTA', DETAIL = 'NO_PERIOD', HINT = 'NO_PERIOD';
  END IF;
  IF v.status = 'closed' OR (v.status = 'soft_closed' AND p_kind = 'event') THEN
    RAISE EXCEPTION 'period is %', v.status USING ERRCODE = 'QDSTA', DETAIL = 'PERIOD_CLOSED',
      HINT = CASE WHEN v.status = 'closed' THEN 'PERIOD_CLOSED' ELSE 'SOFT_CLOSED' END;
  END IF;
  IF EXISTS (SELECT 1 FROM app.branch_locks b
             WHERE b.company_id = p_company AND b.branch_id = ANY (p_branches) AND b.locked_through >= p_date) THEN
    RAISE EXCEPTION 'branch is locked for %', p_date USING ERRCODE = 'QDSTA', DETAIL = 'PERIOD_CLOSED', HINT = 'BRANCH_LOCKED';
  END IF;
  RETURN v.id;
END $$;

-- A2: التحقق بالرمز (جلسة موثقة + إعادة تحقق حديثة) قبل ترحيل القيد اليدوي وعكسه وإقفال السنة،
-- كما في التخفيض (0066). المعتمِد في مسار الموافقات يمر بالغلاف نفسه لأن المنفّذ يقرأ handler من الكتالوج.
CREATE FUNCTION app_private.do_journal_post_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_second_factor();
  RETURN app_private.do_journal_post(p_op, p, p_expected);
END $$;

CREATE FUNCTION app_private.do_journal_reverse_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_second_factor();
  RETURN app_private.do_journal_reverse(p_op, p, p_expected);
END $$;

CREATE FUNCTION app_private.do_periods_close_year_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_second_factor();
  RETURN app_private.do_periods_close_year(p_op, p, p_expected);
END $$;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE n integer;
BEGIN
  UPDATE app.command_types SET handler = handler || '_mfa'
  WHERE type IN ('journal.post', 'journal.reverse', 'periods.close_year') AND handler NOT LIKE '%\_mfa';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 3 THEN RAISE EXCEPTION 'journal handlers not switched (% rows)', n; END IF;
END $$;
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- ملاحظة المالك 4: لا يُجبر المستخدم على كتابة مفتاح إنجليزي. إن غاب المفتاح يولّده الخادم dim_1، dim_2...
CREATE OR REPLACE FUNCTION app_private.do_dimensions_define(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v uuid := app_private.new_id();
  v_key text := nullif(btrim(p ->> 'key'), '');
  v_n integer;
  x jsonb;
BEGIN
  PERFORM app_private.require('coa.manage');
  IF jsonb_typeof(coalesce(p -> 'values', '[]')) <> 'array' THEN
    PERFORM app_private.invalid('values');
  END IF;
  IF v_key IS NULL THEN
    PERFORM 1 FROM app.companies x WHERE x.id = c FOR UPDATE;
    SELECT count(*) + 1 INTO v_n FROM app.dimension_definitions d WHERE d.company_id = c;
    WHILE EXISTS (SELECT 1 FROM app.dimension_definitions d WHERE d.company_id = c AND d.key = 'dim_' || v_n) LOOP
      v_n := v_n + 1;
    END LOOP;
    v_key := 'dim_' || v_n;
  END IF;
  INSERT INTO app.dimension_definitions (company_id, id, key, name) VALUES (c, v, v_key, p ->> 'name');
  FOR x IN SELECT jsonb_array_elements(coalesce(p -> 'values', '[]')) LOOP
    PERFORM app_private.add_dimension_value(v, x);
  END LOOP;
  PERFORM app_private.record_company_event(c, app.user_id(), 'dimension_defined', v);
  RETURN app_private.res('dimension_definition', v, 1);
END $$;

-- A6: قراءة الأبعاد الإلزامية لكل حساب (لتنبيه منضدة القيد قبل الترحيل) وأقفال الفروع.
CREATE FUNCTION app.list_dimension_rules(p_after uuid)
RETURNS TABLE (id uuid, dimensions jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT (app_private.can('coa.manage') OR app_private.can('accounting.rules.manage')) THEN
    PERFORM app_private.require_any('reports.finance');
  END IF;
  -- صف لكل حساب (المعرّف = معرّف الحساب) وفيه الأبعاد الإلزامية عليه.
  RETURN QUERY SELECT r.account_id,
    jsonb_agg(jsonb_build_object('id', d.id, 'key', d.key, 'name', d.name) ORDER BY d.key)
  FROM app.account_dimension_rules r
  JOIN app.dimension_definitions d ON d.company_id = c AND d.id = r.definition_id
  WHERE r.company_id = c AND (p_after IS NULL OR r.account_id > p_after)
  GROUP BY r.account_id
  ORDER BY r.account_id LIMIT 101;
END $$;
GRANT EXECUTE ON FUNCTION app.list_dimension_rules(uuid) TO qayd_app;

CREATE FUNCTION app.list_branch_locks(p_after uuid)
RETURNS TABLE (id uuid, branch_id uuid, locked_through date, version integer, updated_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.can('accounting.rules.manage') THEN
    PERFORM app_private.require_any('reports.finance');
  END IF;
  RETURN QUERY SELECT b.branch_id, b.branch_id, b.locked_through, b.version, b.updated_at
  FROM app.branch_locks b
  WHERE b.company_id = c AND (p_after IS NULL OR b.branch_id > p_after)
  ORDER BY b.branch_id LIMIT 101;
END $$;
GRANT EXECUTE ON FUNCTION app.list_branch_locks(uuid) TO qayd_app;
