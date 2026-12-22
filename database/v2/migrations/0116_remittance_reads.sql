-- R6-9 التوريد وتسوية شركات التوصيل وكشف الحساب والاستثناءات (4/4):
-- القراءات: قائمة كشوف التوريد، بطاقة كشف التوريد، قائمة الاستثناءات، سجل أحداث التوصيل،
-- الشحنات المسلمة غير المورَّدة، كشف الحساب الكامل للمندوب/شركة التوصيل، وفحوص الإقفال.
SET LOCAL ROLE qayd_owner;

-- 1. قائمة كشوف التوريد ------------------------------------------------------------------------------------------------
CREATE FUNCTION app.list_remittances(p_q text, p_courier uuid, p_status text, p_after uuid)
RETURNS TABLE (id uuid, number text, courier_id uuid, courier_name text, branch_id uuid, treasury_id uuid, treasury_name text,
  remittance_date date, source text, external_ref text, currency text, gross_amount numeric, commission numeric,
  fees numeric, claim_offset numeric, net_amount numeric, status text, lines_count integer, exceptions_count integer,
  created_at timestamptz, settled_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{logistics.view,courier.manage,courier.remittance.record,courier.remittance.settle,courier.remittance.resolve,reports.finance}') THEN
    PERFORM app_private.require_any('logistics.view');
  END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('draft', 'settled', 'cancelled') THEN
    PERFORM app_private.invalid('status');
  END IF;
  RETURN QUERY SELECT r.id, app_private.document_number(r.branch_id, 'courier_remittance', r.year, r.no),
    r.courier_id, pt.name, r.branch_id, r.treasury_id, tr.name,
    r.remittance_date, r.source, r.external_ref, r.currency, r.gross_amount, r.commission,
    r.fees, r.claim_offset, r.net_amount, r.status,
    (SELECT count(*)::integer FROM app.remittance_lines l WHERE l.company_id = c AND l.remittance_id = r.id),
    (SELECT count(*)::integer FROM app.remittance_lines l WHERE l.company_id = c AND l.remittance_id = r.id AND l.match_status <> 'matched'),
    r.created_at, r.settled_at, r.version
  FROM app.courier_remittances r
  JOIN app.parties pt ON pt.company_id = r.company_id AND pt.id = r.courier_id
  JOIN app.treasuries tr ON tr.company_id = r.company_id AND tr.id = r.treasury_id
  WHERE r.company_id = c
    AND (p_after IS NULL OR r.id < p_after)
    AND (p_courier IS NULL OR r.courier_id = p_courier)
    AND (p_status IS NULL OR r.status = p_status)
    AND (p_q IS NULL OR app_private.q_match(p_q, app_private.document_number(r.branch_id, 'courier_remittance', r.year, r.no), pt.name, r.external_ref, r.note))
  ORDER BY r.id DESC LIMIT 101;
END $$;

-- 2. بطاقة كشف توريد واحد بسطوره واستثناءاته --------------------------------------------------------------------------
CREATE FUNCTION app.read_remittance(p_id uuid) RETURNS TABLE (id uuid, remittance jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.courier_remittances;
BEGIN
  IF NOT app_private.has_any_scope('{logistics.view,courier.manage,courier.remittance.record,courier.remittance.settle,courier.remittance.resolve,reports.finance}') THEN
    PERFORM app_private.require_any('logistics.view');
  END IF;
  SELECT * INTO r FROM app.courier_remittances x WHERE x.company_id = c AND x.id = p_id;
  IF r.id IS NULL THEN RETURN; END IF;
  RETURN QUERY SELECT r.id, jsonb_build_object(
    'id', r.id,
    'number', app_private.document_number(r.branch_id, 'courier_remittance', r.year, r.no),
    'branch', r.branch_id,
    'branchName', (SELECT b.name FROM app.branches b WHERE b.company_id = c AND b.id = r.branch_id),
    'courier', r.courier_id,
    'courierName', (SELECT p.name FROM app.parties p WHERE p.company_id = c AND p.id = r.courier_id),
    'treasury', r.treasury_id,
    'treasuryName', (SELECT t.name FROM app.treasuries t WHERE t.company_id = c AND t.id = r.treasury_id),
    'date', r.remittance_date, 'source', r.source, 'externalRef', r.external_ref, 'currency', r.currency,
    'gross', r.gross_amount, 'commission', r.commission, 'fees', r.fees, 'claimOffset', r.claim_offset, 'net', r.net_amount,
    'status', r.status, 'entry', r.entry_id, 'note', r.note,
    'createdBy', r.created_by, 'settledBy', r.settled_by, 'createdAt', r.created_at, 'settledAt', r.settled_at, 'version', r.version,
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'line', l.line_no, 'shipment', l.shipment_id,
        'shipmentNumber', CASE WHEN s.id IS NOT NULL THEN app_private.document_number(s.branch_id, 'shipment', s.year, s.no) END,
        'waybill', l.waybill_no, 'expected', l.expected_amount, 'reported', l.reported_amount,
        'commission', l.commission, 'fees', l.fees, 'variance', l.variance,
        'matchStatus', l.match_status, 'settled', l.settled, 'note', l.note
      ) ORDER BY l.line_no), '[]')
      FROM app.remittance_lines l
      LEFT JOIN app.shipments s ON s.company_id = l.company_id AND s.id = l.shipment_id
      WHERE l.company_id = c AND l.remittance_id = r.id),
    'exceptions', (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', e.id, 'line', e.line_no, 'kind', e.kind, 'amount', e.amount, 'status', e.status,
        'waybill', e.waybill_no, 'shipment', e.shipment_id, 'resolution', e.resolution, 'entry', e.entry_id,
        'resolvedAt', e.resolved_at, 'version', e.version
      ) ORDER BY e.line_no), '[]')
      FROM app.remittance_exceptions e WHERE e.company_id = c AND e.remittance_id = r.id)
  );
END $$;

-- 3. قائمة استثناءات التوريد -------------------------------------------------------------------------------------------
CREATE FUNCTION app.list_remittance_exceptions(p_courier uuid, p_status text, p_kind text, p_after uuid)
RETURNS TABLE (id uuid, remittance_id uuid, remittance_number text, line_no smallint, courier_id uuid, courier_name text,
  shipment_id uuid, shipment_number text, waybill_no text, kind text, amount numeric, status text, resolution text,
  entry_id uuid, created_at timestamptz, resolved_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{logistics.view,courier.manage,courier.remittance.record,courier.remittance.settle,courier.remittance.resolve,courier.short.writeoff,reports.finance}') THEN
    PERFORM app_private.require_any('logistics.view');
  END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('open', 'resolved', 'written_off', 'refunded', 'income_recognized', 'cancelled') THEN
    PERFORM app_private.invalid('status');
  END IF;
  IF p_kind IS NOT NULL AND p_kind NOT IN ('short', 'over', 'unknown_waybill', 'duplicate') THEN
    PERFORM app_private.invalid('kind');
  END IF;
  RETURN QUERY SELECT e.id, e.remittance_id, app_private.document_number(r.branch_id, 'courier_remittance', r.year, r.no),
    e.line_no, e.courier_id, pt.name, e.shipment_id,
    CASE WHEN s.id IS NOT NULL THEN app_private.document_number(s.branch_id, 'shipment', s.year, s.no) END,
    e.waybill_no, e.kind, e.amount, e.status, e.resolution, e.entry_id, e.created_at, e.resolved_at, e.version
  FROM app.remittance_exceptions e
  JOIN app.courier_remittances r ON r.company_id = e.company_id AND r.id = e.remittance_id
  JOIN app.parties pt ON pt.company_id = e.company_id AND pt.id = e.courier_id
  LEFT JOIN app.shipments s ON s.company_id = e.company_id AND s.id = e.shipment_id
  WHERE e.company_id = c
    AND (p_after IS NULL OR e.id < p_after)
    AND (p_courier IS NULL OR e.courier_id = p_courier)
    AND (p_status IS NULL OR e.status = p_status)
    AND (p_kind IS NULL OR e.kind = p_kind)
  ORDER BY e.id DESC LIMIT 101;
END $$;

-- 4. سجل أحداث التتبع --------------------------------------------------------------------------------------------------
CREATE FUNCTION app.list_courier_events(p_courier uuid, p_status text, p_after uuid)
RETURNS TABLE (id uuid, courier_id uuid, courier_name text, event_id text, shipment_id uuid, shipment_number text,
  waybill_no text, event_type text, occurred_at timestamptz, status text, held_reason text, applied_at timestamptz, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{logistics.view,courier.manage,courier.events.record,shipments.dispatch,shipments.deliver}') THEN
    PERFORM app_private.require_any('logistics.view');
  END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('applied', 'held') THEN
    PERFORM app_private.invalid('status');
  END IF;
  RETURN QUERY SELECT ev.id, ev.courier_id, pt.name, ev.event_id, ev.shipment_id,
    CASE WHEN s.id IS NOT NULL THEN app_private.document_number(s.branch_id, 'shipment', s.year, s.no) END,
    ev.waybill_no, ev.event_type, ev.occurred_at, ev.status, ev.held_reason, ev.applied_at, ev.created_at
  FROM app.courier_events ev
  JOIN app.parties pt ON pt.company_id = ev.company_id AND pt.id = ev.courier_id
  LEFT JOIN app.shipments s ON s.company_id = ev.company_id AND s.id = ev.shipment_id
  WHERE ev.company_id = c
    AND (p_after IS NULL OR ev.id < p_after)
    AND (p_courier IS NULL OR ev.courier_id = p_courier)
    AND (p_status IS NULL OR ev.status = p_status)
  ORDER BY ev.id DESC LIMIT 101;
END $$;

-- 5. الشحنات المسلَّمة غير المورَّدة لشركة/مندوب (لتسهيل اختيار سطور التوريد اليدوي) ------------------------------------
CREATE FUNCTION app.list_unsettled_shipments(p_courier uuid)
RETURNS TABLE (id uuid, number text, waybill_no text, reservation_id uuid, order_number text, customer_name text,
  delivered_at timestamptz, cod_amount numeric, store_fee numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{logistics.view,courier.manage,courier.remittance.record,courier.remittance.settle,courier.remittance.resolve}') THEN
    PERFORM app_private.require_any('logistics.view');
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
  ORDER BY s.delivered_at DESC NULLS LAST, s.id DESC LIMIT 200;
END $$;

-- 6. كشف الحساب الكامل للمندوب أو شركة التوصيل ------------------------------------------------------------------------
--    يعرض: المسلَّم، المورَّد، العمولات والرسوم، المطالبات والتحصيلات، المشطوب، الاستثناءات المفتوحة،
--    الرصيد الصافي (عهدة + مطالبات)، مطابقة مجموع الأرصدة لحساب العهدة، وسجل الحركات المتسلسل بالرصيد الجاري.
CREATE FUNCTION app.courier_statement(p_party uuid, p_from date, p_to date)
RETURNS TABLE (id uuid, statement jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  cp app.courier_profiles;
  v_name text;
  v_phone text;
  v_cur text;
  v_custody numeric;
  v_claims numeric;
  v_all_custody_parties numeric;
  v_all_custody_ledger numeric;
  v_delivered numeric := 0;
  v_remitted numeric := 0;
  v_commissions numeric := 0;
  v_fees numeric := 0;
  v_claims_incurred numeric := 0;
  v_claims_collected numeric := 0;
  v_short_written_off numeric := 0;
  v_over_refunded numeric := 0;
  v_over_income numeric := 0;
  v_open_short numeric := 0;
  v_open_over numeric := 0;
  v_open_unknown numeric := 0;
  v_open_dup numeric := 0;
  v_opening numeric := 0;
  v_moves jsonb := '[]'::jsonb;
BEGIN
  IF NOT app_private.has_any_scope('{logistics.view,courier.manage,courier.remittance.record,courier.remittance.settle,courier.remittance.resolve,reports.finance}') THEN
    PERFORM app_private.require_any('logistics.view');
  END IF;
  SELECT * INTO cp FROM app.courier_profiles x WHERE x.company_id = c AND x.party_id = p_party;
  IF cp.party_id IS NULL THEN RETURN; END IF;

  SELECT p.name, p.phone INTO v_name, v_phone FROM app.parties p WHERE p.company_id = c AND p.id = p_party;
  SELECT x.base_currency INTO v_cur FROM app.companies x WHERE x.id = c;

  v_custody := app_private.custody_party_balance(p_party);
  v_claims := app_private.claims_party_balance(p_party);

  -- التحقق من الثابت المحاسبي: Σ أرصدة المناديب = حساب العهدة في دفتر الأستاذ
  SELECT coalesce(sum(b.balance), 0) INTO v_all_custody_parties
  FROM app.party_balances b
  WHERE b.company_id = c AND b.account_id IN (SELECT app_private.event_side_accounts(c, 'courier_settled', 'credit'));
  SELECT coalesce(sum(l.amount), 0) INTO v_all_custody_ledger
  FROM app.journal_lines l
  WHERE l.company_id = c AND l.book = 'main' AND l.account_id IN (SELECT app_private.event_side_accounts(c, 'courier_settled', 'credit'));

  -- إجماليات المسلَّم والمورَّد والعمولات والرسوم في الفترة
  SELECT coalesce(sum(i.cod), 0) INTO v_delivered
  FROM app.sales_invoices i
  WHERE i.company_id = c AND i.courier_id = p_party AND i.status = 'posted' AND i.channel = 'delivery'
    AND (p_from IS NULL OR i.doc_date >= p_from) AND (p_to IS NULL OR i.doc_date <= p_to);

  SELECT coalesce(sum(r.gross_amount), 0), coalesce(sum(r.commission), 0), coalesce(sum(r.fees), 0), coalesce(sum(r.claim_offset), 0)
  INTO v_remitted, v_commissions, v_fees, v_claims_collected
  FROM app.courier_remittances r
  WHERE r.company_id = c AND r.courier_id = p_party AND r.status = 'settled'
    AND (p_from IS NULL OR r.remittance_date >= p_from) AND (p_to IS NULL OR r.remittance_date <= p_to);

  -- إضافة رسوم الرفض المرحّلة عبر courier_fee + التحصيلات المباشرة للمطالبات + المطالبات المسجّلة
  SELECT v_fees + coalesce(sum(CASE WHEN e.event_key = 'courier_fee' AND l.amount < 0 THEN -l.amount ELSE 0 END), 0),
         coalesce(sum(CASE WHEN e.event_key = 'courier_loss_claim' AND l.amount > 0 THEN l.amount ELSE 0 END), 0),
         v_claims_collected + coalesce(sum(CASE WHEN e.event_key = 'courier_claim_collected' AND l.amount < 0 THEN -l.amount ELSE 0 END), 0),
         coalesce(sum(CASE WHEN e.event_key = 'courier_short_writeoff' AND l.amount < 0 THEN -l.amount ELSE 0 END), 0),
         coalesce(sum(CASE WHEN e.event_key = 'courier_over_refund' AND l.amount > 0 THEN l.amount ELSE 0 END), 0),
         coalesce(sum(CASE WHEN e.event_key = 'courier_over_income' AND l.amount > 0 THEN l.amount ELSE 0 END), 0)
  INTO v_fees, v_claims_incurred, v_claims_collected, v_short_written_off, v_over_refunded, v_over_income
  FROM app.journal_lines l
  JOIN app.journal_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
  WHERE l.company_id = c AND l.party_id = p_party AND l.book = 'main'
    AND (p_from IS NULL OR l.entry_date >= p_from) AND (p_to IS NULL OR l.entry_date <= p_to);

  -- الاستثناءات المفتوحة حالياً
  SELECT coalesce(sum(CASE WHEN kind = 'short' THEN amount ELSE 0 END), 0),
         coalesce(sum(CASE WHEN kind = 'over' THEN amount ELSE 0 END), 0),
         coalesce(sum(CASE WHEN kind = 'unknown_waybill' THEN amount ELSE 0 END), 0),
         coalesce(sum(CASE WHEN kind = 'duplicate' THEN amount ELSE 0 END), 0)
  INTO v_open_short, v_open_over, v_open_unknown, v_open_dup
  FROM app.remittance_exceptions ex
  WHERE ex.company_id = c AND ex.courier_id = p_party AND ex.status = 'open';

  -- الرصيد الافتتاحي قبل p_from
  IF p_from IS NOT NULL THEN
    SELECT coalesce(sum(l.amount), 0) INTO v_opening
    FROM app.journal_lines l
    JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
    WHERE l.company_id = c AND l.party_id = p_party AND l.book = 'main' AND a.control_kind = 'custody'
      AND l.entry_date < p_from;
  END IF;

  -- سطور كشف الحساب بالرصيد الجاري
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'date', q.entry_date, 'entry', q.entry_id, 'event', q.event_key, 'account', q.account_name,
    'description', q.description, 'debit', q.debit, 'credit', q.credit, 'balance', q.running_balance
  ) ORDER BY q.entry_date, q.entry_id, q.line_no), '[]') INTO v_moves
  FROM (
    SELECT l.entry_date, l.entry_id, l.line_no, e.event_key, a.name AS account_name,
      coalesce(e.description, '') AS description,
      CASE WHEN l.amount > 0 THEN l.amount ELSE 0 END AS debit,
      CASE WHEN l.amount < 0 THEN -l.amount ELSE 0 END AS credit,
      v_opening + sum(l.amount) OVER (ORDER BY l.entry_date, l.entry_id, l.line_no) AS running_balance
    FROM app.journal_lines l
    JOIN app.journal_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
    JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
    WHERE l.company_id = c AND l.party_id = p_party AND l.book = 'main' AND a.control_kind = 'custody'
      AND (p_from IS NULL OR l.entry_date >= p_from) AND (p_to IS NULL OR l.entry_date <= p_to)
  ) q;

  RETURN QUERY SELECT cp.party_id, jsonb_build_object(
    'courier', cp.party_id, 'name', v_name, 'phone', v_phone, 'kind', cp.kind, 'currency', v_cur,
    'from', p_from, 'to', p_to,
    'openingBalance', v_opening,
    'delivered', v_delivered,
    'remitted', v_remitted,
    'commissions', v_commissions,
    'fees', v_fees,
    'claimsIncurred', v_claims_incurred,
    'claimsCollected', v_claims_collected,
    'shortWrittenOff', v_short_written_off,
    'overRefunded', v_over_refunded,
    'overIncome', v_over_income,
    'openExceptions', jsonb_build_object(
      'short', v_open_short, 'over', v_open_over, 'unknownWaybill', v_open_unknown, 'duplicate', v_open_dup,
      'total', v_open_short + v_open_over + v_open_unknown + v_open_dup
    ),
    'custodyBalance', v_custody,
    'claimsBalance', v_claims,
    'netBalance', v_custody + v_claims,
    'clearingReconciled', v_all_custody_parties = v_all_custody_ledger,
    'clearingPartiesTotal', v_all_custody_parties,
    'clearingLedgerTotal', v_all_custody_ledger,
    'movements', v_moves
  );
END $$;

REVOKE ALL ON FUNCTION app.list_remittances(text, uuid, text, uuid), app.read_remittance(uuid),
  app.list_remittance_exceptions(uuid, text, text, uuid), app.list_courier_events(uuid, text, uuid),
  app.list_unsettled_shipments(uuid), app.courier_statement(uuid, date, date) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.list_remittances(text, uuid, text, uuid), app.read_remittance(uuid),
  app.list_remittance_exceptions(uuid, text, text, uuid), app.list_courier_events(uuid, text, uuid),
  app.list_unsettled_shipments(uuid), app.courier_statement(uuid, date, date) TO qayd_app;

-- 7. سياسات قراءة للعامل qayd_ops وإضافة فحص الاستثناءات وكشوف التوريد المعلّقة لقائمة الإقفال -------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['courier_remittances', 'remittance_exceptions'] LOOP
    EXECUTE format('CREATE POLICY ops_read ON app.%I FOR SELECT TO qayd_ops USING (true)', t);
    EXECUTE format('GRANT SELECT ON app.%I TO qayd_ops', t);
  END LOOP;
END $$;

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
    SELECT b.treasury_id AS t, b.balance AS b, coalesce((SELECT sum(l.amount) FROM app.journal_lines l
        WHERE l.company_id = b.company_id AND l.treasury_id = b.treasury_id AND l.account_id = x.account_id AND l.book = 'main'), 0) AS l
    FROM app.treasury_balances b JOIN app.treasuries x ON x.company_id = b.company_id AND x.id = b.treasury_id
    WHERE b.company_id = p_company) z WHERE z.b <> z.l;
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
