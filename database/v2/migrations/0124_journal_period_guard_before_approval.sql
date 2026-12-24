SET LOCAL ROLE qayd_owner;

-- الترحيل 0124: فحص قفل الفترة المحاسبية وقفل الفرع قبل بوابة الموافقات في القيود اليدوية والعكسية.
-- يمنع إنشاء طلب اعتماد (approval_request) معلّق لتاريخ فترة مقفلة أو فرع مقفل، ويرد فوراً بـ 409 PERIOD_CLOSED.

CREATE OR REPLACE FUNCTION app_private.do_journal_post(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_branch uuid := (p ->> 'branch')::uuid;
  v_branches uuid[] := ARRAY[v_branch];
  v_elem jsonb;
  v_lbr uuid;
  v_date date;
  v_id uuid;
  v_amt numeric;
  v_gate jsonb;
BEGIN
  PERFORM app_private.require_actor('journal.post', v_branch);
  IF jsonb_typeof(p -> 'lines') = 'array' THEN
    FOR v_elem IN SELECT jsonb_array_elements(p -> 'lines') LOOP
      IF jsonb_typeof(v_elem) = 'object' AND v_elem ? 'branch' THEN
        BEGIN
          v_lbr := (v_elem ->> 'branch')::uuid;
        EXCEPTION WHEN invalid_text_representation THEN
          PERFORM app_private.invalid('lines');
        END;
        IF v_lbr IS NOT NULL THEN
          PERFORM app_private.require_actor('journal.post', v_lbr);
          IF NOT (v_lbr = ANY (v_branches)) THEN
            v_branches := array_append(v_branches, v_lbr);
          END IF;
        END IF;
      END IF;
    END LOOP;
  END IF;
  v_date := app_private.date_arg(p ->> 'date', 'date');
  PERFORM app_private.lock_period_shared(c);
  PERFORM app_private.check_posting_date(c, v_date, 'manual', v_branches);
  BEGIN
    SELECT sum((x ->> 'debit')::numeric) INTO v_amt FROM jsonb_array_elements(p -> 'lines') x WHERE x ? 'debit';
  EXCEPTION WHEN OTHERS THEN
    v_amt := NULL;
  END;
  v_gate := app_private.approval_gate(p_op, 'journal.post', p, v_amt, v_branch);
  IF v_gate IS NOT NULL THEN
    RETURN v_gate;
  END IF;
  v_id := app_private.ledger_manual(p_op, v_branch, v_date, p -> 'lines', p ->> 'description', p ->> 'reason');
  PERFORM app_private.record_company_event(c, app.user_id(), 'journal_posted', v_id);
  RETURN app_private.res('journal_entry', v_id, 1);
END $$;

CREATE OR REPLACE FUNCTION app_private.do_journal_reverse(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  orig app.journal_entries;
  v_date date;
  v_branches uuid[];
  v_id uuid;
  v_gate jsonb;
BEGIN
  IF app_private.approval_requester() IS NULL THEN
    PERFORM app_private.require_any('journal.reverse');
  END IF;
  SELECT * INTO orig FROM app.journal_entries e WHERE e.company_id = c AND e.id = (p ->> 'entry')::uuid;
  IF orig.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require_actor('journal.reverse', orig.branch_id);
  IF orig.kind = 'event' THEN
    RAISE EXCEPTION 'event entry reverses via source document' USING ERRCODE = 'QDSTA', DETAIL = 'SOURCE_DOCUMENT';
  END IF;
  IF p ? 'date' AND p ->> 'date' IS NOT NULL THEN
    v_date := app_private.date_arg(p ->> 'date', 'date');
  ELSE
    SELECT (now() AT TIME ZONE x.timezone)::date INTO v_date FROM app.companies x WHERE x.id = c;
  END IF;
  SELECT ARRAY(
    SELECT DISTINCT b FROM (
      SELECT orig.branch_id AS b
      UNION ALL
      SELECT l.branch_id FROM app.journal_lines l WHERE l.company_id = c AND l.entry_id = orig.id
    ) s
  ) INTO v_branches;
  PERFORM app_private.lock_period_shared(c);
  PERFORM app_private.check_posting_date(c, v_date, 'reversal', v_branches);
  v_gate := app_private.approval_gate(p_op, 'journal.reverse', p,
    (SELECT sum(l.amount) FROM app.journal_lines l WHERE l.company_id = c AND l.entry_id = orig.id AND l.amount > 0), orig.branch_id);
  IF v_gate IS NOT NULL THEN
    RETURN v_gate;
  END IF;
  v_id := app_private.ledger_reverse(p_op, orig.id, v_date, p ->> 'reason');
  PERFORM app_private.record_company_event(c, app.user_id(), 'journal_reversed', v_id);
  RETURN app_private.res('journal_entry', v_id, 1);
END $$;
