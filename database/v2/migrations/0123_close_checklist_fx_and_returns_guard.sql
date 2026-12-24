SET LOCAL ROLE qayd_owner;

-- ============================================================================
-- قيد — الجيل الثاني (v2)
-- الترحيل 0123: إصلاح فحص مطابقة الخزائن الأجنبية عند الإقفال (P0)
--               وحراسة حفظ مرتجع المبيعات بلا فاتورة وزبون (P1)
-- ============================================================================

-- 1. P0: app_private.close_checklist
--    لخزائن العملة الأجنبية (x.currency <> v_cur) يُخزّن app.treasury_balances.balance
--    بعملة الخزينة نفسها (كما في apply_subledgers وdo_fx_revalue)، بينما يُسجّل
--    فرق إعادة التقييم (fx_revaluation) بالعملة الأساسية (v_cur). لذلك يُقارن رصيد
--    الخزينة الأجنبية بمجموع l.amount_tx للسطور المقيدة بعملة الخزينة، مع حظر أي سطور
--    غير مرتبطة بإعادة التقييم مقيدة بعملة مخالفة لعملة الخزينة.
CREATE OR REPLACE FUNCTION app_private.close_checklist(p_company uuid, p_period uuid)
RETURNS TABLE (check_item text, check_status text, check_detail jsonb)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_start date;
  v_end date;
  v_cur text;
  v_tz text;
  v_bad jsonb;
  v_num numeric;
  v_cnt integer;
  oc record;
BEGIN
  SELECT p.start_date, p.end_date INTO v_start, v_end FROM app.periods p WHERE p.company_id = p_company AND p.id = p_period;
  IF v_start IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT x.base_currency, x.timezone INTO v_cur, v_tz FROM app.companies x WHERE x.id = p_company;

  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT e.id FROM app.journal_entries e
    CROSS JOIN LATERAL (SELECT count(*) AS n, coalesce(sum(l.amount), 0) AS s FROM app.journal_lines l WHERE l.company_id = e.company_id AND l.entry_id = e.id) t
    WHERE e.company_id = p_company AND e.entry_date >= v_start AND e.entry_date <= v_end AND (t.n < 2 OR t.s <> 0) LIMIT 20) z;
  check_item := 'unbalanced_entry'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('entries', v_bad);
  RETURN NEXT;

  SELECT coalesce(sum(l.amount), 0) INTO v_num FROM app.journal_lines l WHERE l.company_id = p_company AND l.book = 'main' AND l.entry_date <= v_end;
  check_item := 'trial_balance'; check_status := CASE WHEN v_num = 0 THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('sum', v_num);
  RETURN NEXT;

  SELECT coalesce(jsonb_agg(jsonb_build_object('warehouse', z.w, 'stock', z.sv, 'ledger', z.lv)), '[]') INTO v_bad FROM (
    SELECT coalesce(s.w, j.w) AS w, coalesce(s.v, 0) AS sv, coalesce(j.v, 0) AS lv
    FROM (SELECT b.warehouse_id AS w, sum(b.value) AS v FROM app.stock_balances b WHERE b.company_id = p_company GROUP BY 1) s
    FULL JOIN (SELECT l.warehouse_id AS w, sum(l.amount) AS v FROM app.journal_lines l
               JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
               WHERE l.company_id = p_company AND l.book = 'main' AND a.control_kind = 'inventory' GROUP BY 1) j ON j.w = s.w
    WHERE coalesce(s.v, 0) <> coalesce(j.v, 0) LIMIT 20) z;
  check_item := 'inventory'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('warehouses', v_bad);
  RETURN NEXT;

  SELECT coalesce(jsonb_agg(jsonb_build_object('treasury_id', z.t, 'balance', z.b, 'ledger', z.l)), '[]') INTO v_bad FROM (
    SELECT b.treasury_id AS t, b.balance AS b,
      coalesce((SELECT sum(CASE WHEN x.currency = v_cur THEN l.amount ELSE l.amount_tx END)
        FROM app.journal_lines l
        WHERE l.company_id = b.company_id AND l.treasury_id = b.treasury_id AND l.account_id = x.account_id
          AND (x.currency = v_cur OR l.currency = x.currency) AND l.book = 'main'), 0) AS l,
      (x.currency <> v_cur AND EXISTS (
        SELECT 1 FROM app.journal_lines l
        JOIN app.journal_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
        WHERE l.company_id = b.company_id AND l.treasury_id = b.treasury_id AND l.account_id = x.account_id
          AND l.book = 'main' AND l.currency <> x.currency
          AND e.source_type IS DISTINCT FROM 'fx_revaluation'
      )) AS foreign_mismatch
    FROM app.treasury_balances b JOIN app.treasuries x ON x.company_id = b.company_id AND x.id = b.treasury_id
    WHERE b.company_id = p_company) z WHERE z.b <> z.l OR z.foreign_mismatch;
  check_item := 'treasury'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('treasuries', v_bad);
  RETURN NEXT;

  SELECT coalesce(jsonb_agg(jsonb_build_object('party', z.p, 'account', z.a, 'balance', z.b, 'ledger', z.l, 'open', z.o)), '[]') INTO v_bad FROM (
    SELECT b.party_id AS p, b.account_id AS a, b.balance AS b,
      coalesce((SELECT sum(l.amount) FROM app.journal_lines l WHERE l.company_id = b.company_id AND l.party_id = b.party_id AND l.account_id = b.account_id AND l.book = 'main'), 0) AS l,
      coalesce((SELECT sum(CASE o.side WHEN 'debit' THEN o.open ELSE -o.open END) FROM app.open_items o
        WHERE o.company_id = b.company_id AND o.party_id = b.party_id AND o.account_id = b.account_id), 0) AS o
    FROM app.party_balances b WHERE b.company_id = p_company) z WHERE z.b <> z.l OR z.b <> z.o;
  check_item := 'party'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('parties', v_bad);
  RETURN NEXT;

  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT d.id FROM app.stock_documents d
    WHERE d.company_id = p_company AND (d.occurred_at AT TIME ZONE v_tz)::date <= v_end
      AND NOT EXISTS (SELECT 1 FROM app.journal_entries e WHERE e.company_id = d.company_id AND e.source_type = 'stock_document' AND e.source_id = d.id)
      AND CASE
        WHEN d.reverses_id IS NOT NULL THEN EXISTS (SELECT 1 FROM app.journal_entries e WHERE e.company_id = d.company_id AND e.source_type = 'stock_document' AND e.source_id = d.reverses_id)
        WHEN EXISTS (SELECT 1 FROM app.stock_posting_rules r WHERE r.stock_type = d.type AND r.direction = 'move') THEN
          EXISTS (SELECT 1 FROM app.stock_movements m WHERE m.company_id = d.company_id AND m.document_id = d.id GROUP BY m.warehouse_id HAVING sum(m.value_delta) <> 0)
        WHEN EXISTS (SELECT 1 FROM app.stock_posting_rules r WHERE r.stock_type = d.type) THEN
          EXISTS (SELECT 1 FROM app.stock_movements m WHERE m.company_id = d.company_id AND m.document_id = d.id AND m.value_delta <> 0)
        ELSE false END
    UNION ALL
    SELECT e.id FROM app.journal_entries e
    WHERE e.company_id = p_company AND e.source_type = 'stock_document'
      AND NOT EXISTS (SELECT 1 FROM app.stock_documents d WHERE d.company_id = e.company_id AND d.id = e.source_id)
    LIMIT 20) z;
  check_item := 'document_entry'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('documents', v_bad);
  RETURN NEXT;

  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT r.id FROM app.approval_requests r
    WHERE r.company_id = p_company AND r.status = 'pending' AND r.operation <> 'periods.reopen'
      AND coalesce(app_private.safe_date(r.payload ->> 'date'), (r.created_at AT TIME ZONE v_tz)::date) >= v_start
      AND coalesce(app_private.safe_date(r.payload ->> 'date'), (r.created_at AT TIME ZONE v_tz)::date) <= v_end
    LIMIT 20) z;
  check_item := 'pending_approval'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('requests', v_bad);
  RETURN NEXT;

  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT s.id FROM app.pos_shifts s
    WHERE s.company_id = p_company AND s.status <> 'closed' AND (s.opened_at AT TIME ZONE v_tz)::date <= v_end LIMIT 20) z;
  check_item := 'open_shift'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('shifts', v_bad);
  RETURN NEXT;

  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT t.id FROM app.treasury_transfers t
    WHERE t.company_id = p_company AND t.status = 'sent' AND (t.created_at AT TIME ZONE v_tz)::date <= v_end LIMIT 20) z;
  check_item := 'treasury_transit'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('transfers', v_bad);
  RETURN NEXT;

  IF NOT EXISTS (SELECT 1 FROM app.fx_revaluations v WHERE v.company_id = p_company AND v.as_of = v_end) THEN
    SELECT coalesce(jsonb_agg(z.cur), '[]') INTO v_bad FROM (
      SELECT DISTINCT q.cur FROM (
        SELECT t.currency AS cur FROM app.treasuries t
        WHERE t.company_id = p_company AND t.currency <> v_cur
          AND EXISTS (SELECT 1 FROM app.journal_lines l WHERE l.company_id = t.company_id AND l.treasury_id = t.id AND l.entry_date <= v_end)
        UNION ALL
        SELECT o.currency FROM app.open_items o
        WHERE o.company_id = p_company AND o.currency <> v_cur AND o.monetary AND o.open > 0) q) z;
  ELSE
    v_bad := '[]';
  END IF;
  check_item := 'revaluation'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('currencies', v_bad);
  RETURN NEXT;

  SELECT coalesce(sum(b.value), 0) INTO v_num FROM app.stock_balances b JOIN app.warehouses w ON w.company_id = b.company_id AND w.id = b.warehouse_id
  WHERE b.company_id = p_company AND w.kind = 'transit';
  check_item := 'stock_in_transit'; check_status := 'ok'; check_detail := jsonb_build_object('value', v_num, 'info', true);
  RETURN NEXT;

  -- R6-8: العربون والعهدة ومخازن المندوبين
  SELECT * INTO oc FROM app_private.order_close_checks(p_company);
  check_item := 'order_deposits'; check_status := CASE WHEN oc.deposits_ok THEN 'ok' ELSE 'blocked' END; check_detail := oc.deposits;
  RETURN NEXT;
  check_item := 'courier_custody'; check_status := CASE WHEN oc.custody_ok THEN 'ok' ELSE 'blocked' END; check_detail := oc.custody;
  RETURN NEXT;
  check_item := 'courier_transit'; check_status := CASE WHEN oc.transit_ok THEN 'ok' ELSE 'blocked' END; check_detail := oc.transit;
  RETURN NEXT;

  -- R6-9: تنبيهات التوريد (مسودات توريد غير مسوّاة + استثناءات مفتوحة) كمعلومة إقفال
  SELECT count(*)::integer INTO v_cnt FROM app.courier_remittances r
  WHERE r.company_id = p_company AND r.status = 'draft' AND r.remittance_date <= v_end;
  check_item := 'remittance_drafts'; check_status := 'ok'; check_detail := jsonb_build_object('count', v_cnt, 'info', true);
  RETURN NEXT;

  SELECT count(*)::integer, coalesce(sum(e.amount), 0) INTO v_cnt, v_num FROM app.remittance_exceptions e
  WHERE e.company_id = p_company AND e.status = 'open';
  check_item := 'remittance_exceptions_open'; check_status := 'ok'; check_detail := jsonb_build_object('count', v_cnt, 'amount', v_num, 'info', true);
  RETURN NEXT;
END $$;

-- 2. P1: app_private.do_sales_return_save
--    منع 500 INTERNAL (check_violation) عند حفظ مرتجع مبيعات بلا فاتورة وبلا زبون
--    عبر إرجاع 422 FIELD_INVALID للحقل 'customer' بما يطابق قيد الجدول (R11).
CREATE OR REPLACE FUNCTION app_private.do_sales_return_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  d app.sales_returns;
  v_id uuid;
  v_branch uuid;
  v_wh uuid;
  v_inv uuid;
  v_cu uuid;
  v_date date := app_private.date_arg(p ->> 'date', 'date');
  v_body jsonb;
  v_ver integer;
BEGIN
  BEGIN
    v_branch := (p ->> 'branch')::uuid;
    v_wh := (p ->> 'warehouse')::uuid;
    v_inv := nullif(p ->> 'invoice', '')::uuid;
    v_cu := nullif(p ->> 'customer', '')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('return');
  END;
  PERFORM app_private.require('sales.return', v_branch);
  IF NOT EXISTS (SELECT 1 FROM app.branch_warehouses x WHERE x.company_id = c AND x.branch_id = v_branch AND x.warehouse_id = v_wh) THEN
    PERFORM app_private.invalid('warehouse');
  END IF;
  IF v_inv IS NOT NULL THEN
    SELECT x.customer_id INTO v_cu FROM app.sales_invoices x WHERE x.company_id = c AND x.id = v_inv AND x.status = 'posted';
    IF NOT FOUND THEN
      PERFORM app_private.invalid('invoice');
    END IF;
  ELSIF v_cu IS NOT NULL THEN
    PERFORM app_private.sales_customer(v_cu, 0);
  ELSE
    PERFORM app_private.invalid('customer');
  END IF;
  IF jsonb_typeof(coalesce(p -> 'lines', '[]')) <> 'array' OR jsonb_array_length(coalesce(p -> 'lines', '[]')) > 200 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  IF coalesce(p ->> 'refund', 'cash') NOT IN ('cash', 'store_credit') THEN
    PERFORM app_private.invalid('refund');
  END IF;
  IF coalesce(p ->> 'cash_treasury', '') !~ '^([0-9a-f-]{36})?$' THEN
    PERFORM app_private.invalid('cash_treasury');
  END IF;
  v_body := jsonb_strip_nulls(jsonb_build_object('lines', coalesce(p -> 'lines', '[]'), 'refund', coalesce(p ->> 'refund', 'cash'), 'cash_treasury', nullif(p ->> 'cash_treasury', '')));
  IF p ->> 'return' IS NULL THEN
    v_id := app_private.new_id();
    INSERT INTO app.sales_returns (company_id, id, channel, status, branch_id, warehouse_id, invoice_id, customer_id, doc_date, note, body, created_by, updated_by)
    VALUES (c, v_id, 'office', 'draft', v_branch, v_wh, v_inv, v_cu, v_date, nullif(btrim(coalesce(p ->> 'note', '')), ''), v_body, u, u)
    RETURNING version INTO v_ver;
  ELSE
    d := app_private.return_guard(p ->> 'return', coalesce(p -> 'version', 'null'::jsonb));
    v_id := d.id;
    UPDATE app.sales_returns x SET branch_id = v_branch, warehouse_id = v_wh, invoice_id = v_inv, customer_id = v_cu, doc_date = v_date,
      note = nullif(btrim(coalesce(p ->> 'note', '')), ''), body = v_body, updated_by = u
    WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO v_ver;
  END IF;
  PERFORM app_private.record_company_event(c, u, 'sales_return_saved', v_id);
  RETURN app_private.res('sales_return', v_id, v_ver);
END $$;
