-- الدفعة 3 — تحسين الأداء وقابلية التوسع (ترحيل 0122):
-- 1. تحسين app.report_account_statement لتجميع ما قبل المؤشر على جدول journal_lines مباشرة وحصر الربط والنافذة في 201 صف فقط.
-- 2. تحويل فهرس ai_audit_log_day_idx إلى فهرس مغطٍ INCLUDE (tokens_in, tokens_out) لفحص Index Only Scan.
-- 3. ترقية app.list_pos_shifts وapp.list_unsettled_shipments إلى تصفح بالمؤشر (Keyset Pagination) بصفحة 100 صف.
SET LOCAL ROLE qayd_owner;

-- 1. تحسين كشف الحساب (report_account_statement) ----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app.report_account_statement(p_account uuid, p_from date, p_to date, p_branch uuid, p_cost_center uuid, p_after uuid)
RETURNS TABLE (id uuid, row_kind text, entry_id uuid, line_no smallint, entry_date date, number text, entry_kind text, source_type text, source_id uuid,
  description text, account_id uuid, account_code text, account_name text, branch_id uuid, cost_center_id uuid, cost_center_name text,
  debit numeric(18,3), credit numeric(18,3), balance numeric(18,3), opening numeric(18,3), reversed boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_all boolean;
  v_branches uuid[];
  v_from date;
  v_to date;
  v_set uuid[];
  v_open numeric(18,3);
  v_base numeric(18,3);
  v_after_date date;
  v_after_entry uuid;
  v_after_line smallint;
  acc app.accounts;
BEGIN
  PERFORM app_private.require_any('reports.finance');
  v_all := app_private.scope_is_all('reports.finance');
  IF NOT v_all THEN
    v_branches := app_private.scope_branches('reports.finance');
    IF p_branch IS NOT NULL AND NOT (p_branch = ANY (v_branches)) THEN RETURN; END IF;
  END IF;
  SELECT * INTO acc FROM app.accounts a WHERE a.company_id = c AND a.id = p_account;
  IF acc.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  v_from := coalesce(p_from, '-infinity'::date);
  SELECT coalesce(p_to, (now() AT TIME ZONE x.timezone)::date) INTO v_to FROM app.companies x WHERE x.id = c;
  WITH RECURSIVE d AS (
    SELECT acc.id AS id
    UNION ALL
    SELECT x.id FROM d JOIN app.accounts x ON x.company_id = c AND x.parent_id = d.id
  ) SELECT array_agg(d.id) INTO v_set FROM d;

  SELECT coalesce(sum(l.amount), 0) INTO v_open
  FROM app.journal_lines l
  WHERE l.company_id = c AND l.account_id = ANY (v_set) AND l.book = 'main' AND l.entry_date < v_from
    AND (p_branch IS NULL OR l.branch_id = p_branch) AND (v_all OR l.branch_id = ANY (v_branches))
    AND (p_cost_center IS NULL OR l.cost_center_id = p_cost_center);

  IF p_after IS NOT NULL AND p_after <> acc.id THEN
    SELECT l.entry_date, l.entry_id, l.line_no INTO v_after_date, v_after_entry, v_after_line
    FROM app.journal_lines l WHERE l.company_id = c AND l.id = p_after AND l.account_id = ANY (v_set);
    IF v_after_date IS NULL THEN RETURN; END IF;
  END IF;

  -- عند التصفح بعد المؤشر نجمع صافي الحركات السابقة للمؤشر داخل الفترة على journal_lines مباشرة دون ربط أو نافذة على كل السجل.
  v_base := v_open;
  IF v_after_date IS NOT NULL THEN
    SELECT v_open + coalesce(sum(l.amount), 0) INTO v_base
    FROM app.journal_lines l
    WHERE l.company_id = c AND l.account_id = ANY (v_set) AND l.book = 'main'
      AND l.entry_date >= v_from AND l.entry_date <= least(v_to, v_after_date)
      AND (l.entry_date, l.entry_id, l.line_no) <= (v_after_date, v_after_entry, v_after_line)
      AND (p_branch IS NULL OR l.branch_id = p_branch) AND (v_all OR l.branch_id = ANY (v_branches))
      AND (p_cost_center IS NULL OR l.cost_center_id = p_cost_center);
  END IF;

  RETURN QUERY
  SELECT acc.id, 'opening'::text, NULL::uuid, NULL::smallint, CASE WHEN p_from IS NOT NULL THEN v_from - 1 END, NULL::text, NULL::text, NULL::text, NULL::uuid,
    NULL::text, acc.id, acc.code, acc.name, NULL::uuid, NULL::uuid, NULL::text,
    greatest(v_open, 0)::numeric(18,3), greatest(-v_open, 0)::numeric(18,3), v_open, v_open, false
  WHERE p_after IS NULL
  UNION ALL
  SELECT * FROM (
    WITH page_lines AS (
      SELECT l.id, l.company_id, l.entry_id, l.line_no, l.entry_date, l.memo, l.account_id, l.branch_id, l.cost_center_id, l.amount
      FROM app.journal_lines l
      WHERE l.company_id = c AND l.account_id = ANY (v_set) AND l.book = 'main'
        AND l.entry_date >= v_from AND l.entry_date <= v_to
        AND (p_branch IS NULL OR l.branch_id = p_branch) AND (v_all OR l.branch_id = ANY (v_branches))
        AND (p_cost_center IS NULL OR l.cost_center_id = p_cost_center)
        AND (v_after_date IS NULL OR (l.entry_date, l.entry_id, l.line_no) > (v_after_date, v_after_entry, v_after_line))
      ORDER BY l.entry_date, l.entry_id, l.line_no
      LIMIT 201
    )
    SELECT l.id, 'line'::text, l.entry_id, l.line_no, l.entry_date,
      app_private.document_number(e.branch_id, 'journal', e.year, e.no), e.kind, e.source_type, e.source_id,
      coalesce(l.memo, e.description, e.reason), l.account_id, a.code, a.name, l.branch_id, l.cost_center_id, cc.name,
      greatest(l.amount, 0)::numeric(18,3), greatest(-l.amount, 0)::numeric(18,3),
      (v_base + sum(l.amount) OVER (ORDER BY l.entry_date, l.entry_id, l.line_no))::numeric(18,3),
      v_open,
      (e.kind = 'reversal' OR EXISTS (SELECT 1 FROM app.journal_entries r WHERE r.company_id = c AND r.reverses_id = e.id))
    FROM page_lines l
    JOIN app.journal_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
    JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
    LEFT JOIN app.cost_centers cc ON cc.company_id = l.company_id AND cc.id = l.cost_center_id
    ORDER BY l.entry_date, l.entry_id, l.line_no
  ) z;
END $$;
REVOKE ALL ON FUNCTION app.report_account_statement(uuid, date, date, uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.report_account_statement(uuid, date, date, uuid, uuid, uuid) TO qayd_app;

-- 2. فهرس مغطٍ لسجل تدقيق المساعد الذكي لحساب حصة التوكنات اليومية بـ Index Only Scan ----------------------------------
DROP INDEX IF EXISTS app.ai_audit_log_day_idx;
CREATE INDEX ai_audit_log_day_idx
  ON app.ai_audit_log (company_id, created_at)
  INCLUDE (tokens_in, tokens_out);

-- 3. تصفح بالمؤشر لورديات نقطة البيع (list_pos_shifts) ----------------------------------------------------------------
DROP FUNCTION IF EXISTS app.list_pos_shifts(text, uuid);
CREATE FUNCTION app.list_pos_shifts(p_status text DEFAULT NULL, p_register uuid DEFAULT NULL, p_after uuid DEFAULT NULL)
RETURNS TABLE (id uuid, shift jsonb, branch_id uuid, register_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_after_at timestamptz;
BEGIN
  IF NOT app_private.can('pos.shift.close_any') THEN
    PERFORM app_private.require_any('pos.sell');
  END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('open', 'pending', 'closed', 'review') THEN
    PERFORM app_private.invalid('status');
  END IF;
  IF p_after IS NOT NULL THEN
    SELECT s.opened_at INTO v_after_at
    FROM app.pos_shifts s
    WHERE s.company_id = c AND s.id = p_after;
    IF v_after_at IS NULL THEN RETURN; END IF;
  END IF;
  RETURN QUERY
  SELECT s.id, app_private.pos_shift_json(s, app_private.can('pos.shift.close_any', s.branch_id, NULL, s.register_id)), s.branch_id, r.name
  FROM app.pos_shifts s JOIN app.pos_registers r ON r.company_id = s.company_id AND r.id = s.register_id
  WHERE s.company_id = c
    AND (p_register IS NULL OR s.register_id = p_register)
    AND (p_status IS NULL OR (p_status = 'review' AND s.opening_difference <> 0 AND s.opening_reviewed_by IS NULL) OR s.status = p_status)
    AND (s.opened_by = app.user_id() OR app_private.can('pos.shift.close_any', s.branch_id, NULL, s.register_id))
    AND (v_after_at IS NULL OR (s.opened_at, s.id) < (v_after_at, p_after))
  ORDER BY s.opened_at DESC, s.id DESC
  LIMIT 101;
END $$;
REVOKE ALL ON FUNCTION app.list_pos_shifts(text, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_pos_shifts(text, uuid, uuid) TO qayd_app;

-- 4. تصفح بالمؤشر للشحنات غير المورّدة (list_unsettled_shipments) -----------------------------------------------------
DROP FUNCTION IF EXISTS app.list_unsettled_shipments(uuid);
CREATE FUNCTION app.list_unsettled_shipments(p_courier uuid, p_after uuid DEFAULT NULL)
RETURNS TABLE (id uuid, number text, waybill_no text, reservation_id uuid, order_number text, customer_name text,
  delivered_at timestamptz, cod_amount numeric, store_fee numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_after_at timestamptz;
  v_has_after boolean := false;
BEGIN
  IF NOT app_private.has_any_scope('{logistics.view,courier.manage,courier.remittance.record,courier.remittance.settle,courier.remittance.resolve}') THEN
    PERFORM app_private.require_any('logistics.view');
  END IF;
  IF p_after IS NOT NULL THEN
    SELECT s.delivered_at, true INTO v_after_at, v_has_after
    FROM app.shipments s
    WHERE s.company_id = c AND s.id = p_after;
    IF NOT coalesce(v_has_after, false) THEN RETURN; END IF;
  END IF;
  RETURN QUERY SELECT s.id, app_private.document_number(s.branch_id, 'shipment', s.year, s.no),
    s.waybill_no, s.reservation_id, app_private.document_number(r.branch_id, 'reservation', r.year, r.no),
    pt.name, s.delivered_at, coalesce(inv.cod, s.cod_amount), s.store_fee
  FROM app.shipments s
  JOIN app.reservations r ON r.company_id = s.company_id AND r.id = s.reservation_id
  JOIN app.parties pt ON pt.company_id = r.company_id AND pt.id = r.customer_id
  LEFT JOIN app.sales_invoices inv ON inv.company_id = s.company_id AND inv.id = s.invoice_id
  WHERE s.company_id = c
    AND (p_courier IS NULL OR s.courier_id = p_courier)
    AND s.status = 'closed' AND s.result IN ('delivered', 'partial')
    AND coalesce(inv.cod, s.cod_amount) > 0
    AND NOT EXISTS (SELECT 1 FROM app.remittance_lines rl WHERE rl.company_id = c AND rl.shipment_id = s.id AND rl.settled)
    AND (NOT v_has_after OR (
      CASE
        WHEN v_after_at IS NULL THEN s.delivered_at IS NULL AND s.id < p_after
        ELSE (s.delivered_at IS NULL OR s.delivered_at < v_after_at OR (s.delivered_at = v_after_at AND s.id < p_after))
      END
    ))
  ORDER BY s.delivered_at DESC NULLS LAST, s.id DESC
  LIMIT 101;
END $$;
REVOKE ALL ON FUNCTION app.list_unsettled_shipments(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_unsettled_shipments(uuid, uuid) TO qayd_app;
