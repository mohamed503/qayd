-- R6-9 التوريد وتسوية شركات التوصيل وكشف الحساب والاستثناءات (3/4):
-- الأوامر السبعة عبر app.run_command:
--   1. courier.record_event       — تسجيل حدث تتبع مع منع التكرار وتعليق الأحداث خارج الترتيب وتحريرها
--   2. courier.record_remittance  — تسجيل كشف توريد (يدوي أو مستورد) ومطابقة السطور آلياً
--   3. courier.settle_remittance  — اعتماد وترحيل التوريد بقيد مركّب وفتح الاستثناءات
--   4. courier.cancel_remittance  — إلغاء مسودة توريد قبل التسوية
--   5. courier.resolve_exception  — معالجة استثناء (ربط، إغلاق مكرر، رد زيادة، أو إثبات زيادة كإيراد آخر بـ MFA+SoD)
--   6. courier.write_off_short    — شطب عجز توريد بأمر مستقل (MFA + SoD ضد مسجّل التوريد)
--   7. courier.collect_claim      — تحصيل تعويض فقد/تلف من شركة التوصيل إلى الخزينة
SET LOCAL ROLE qayd_owner;

-- 1. courier.record_event ----------------------------------------------------------------------------------------------
CREATE FUNCTION app_private.do_courier_record_event(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_courier uuid := (p ->> 'courier')::uuid;
  v_event_id text := btrim(coalesce(p ->> 'event_id', ''));
  v_ship_id uuid := NULLIF(btrim(coalesce(p ->> 'shipment', '')), '')::uuid;
  v_waybill text := NULLIF(btrim(coalesce(p ->> 'waybill', '')), '');
  v_type text := btrim(coalesce(p ->> 'event_type', ''));
  v_occurred timestamptz := coalesce((p ->> 'occurred_at')::timestamptz, now());
  v_payload jsonb := coalesce(p -> 'payload', '{}'::jsonb);
  cp app.courier_profiles;
  ex app.courier_events;
  s app.shipments;
  v_id uuid;
  v_status text := 'applied';
  v_held_reason text;
  v_applied_at timestamptz;
  v_released integer := 0;
BEGIN
  IF v_courier IS NULL THEN PERFORM app_private.invalid('courier'); END IF;
  IF char_length(v_event_id) NOT BETWEEN 1 AND 120 THEN PERFORM app_private.invalid('event_id'); END IF;
  IF v_type NOT IN ('dispatched', 'in_transit', 'attempt', 'delivered', 'partial', 'returning', 'returned', 'lost', 'remitted') THEN
    PERFORM app_private.invalid('event_type');
  END IF;
  IF jsonb_typeof(v_payload) <> 'object' THEN PERFORM app_private.invalid('payload'); END IF;
  IF v_ship_id IS NULL AND v_waybill IS NULL THEN PERFORM app_private.invalid('shipment'); END IF;

  SELECT * INTO cp FROM app.courier_profiles x WHERE x.company_id = c AND x.party_id = v_courier;
  IF cp.party_id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  PERFORM app_private.require('courier.events.record', cp.branch_id);

  -- منع التكرار بالـ event_id (idempotency): إرجاع الحدث القائم دون أي أثر إضافي
  SELECT * INTO ex FROM app.courier_events x WHERE x.company_id = c AND x.courier_id = v_courier AND x.event_id = v_event_id;
  IF ex.id IS NOT NULL THEN
    PERFORM app_private.record_company_event(c, app.user_id(), 'courier_event_duplicate', ex.id);
    RETURN app_private.res('courier_event', ex.id, 1);
  END IF;

  IF v_ship_id IS NOT NULL THEN
    SELECT * INTO s FROM app.shipments x WHERE x.company_id = c AND x.id = v_ship_id;
    IF s.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
    IF s.courier_id <> v_courier THEN PERFORM app_private.invalid_why('shipment', 'COURIER_MISMATCH', NULL); END IF;
    v_waybill := coalesce(v_waybill, s.waybill_no);
  ELSIF v_waybill IS NOT NULL THEN
    SELECT * INTO s FROM app.shipments x
    WHERE x.company_id = c AND x.courier_id = v_courier
      AND (x.waybill_no = v_waybill OR app_private.document_number(x.branch_id, 'shipment', x.year, x.no) = v_waybill)
    ORDER BY x.created_at DESC LIMIT 1;
    IF s.id IS NOT NULL THEN
      v_ship_id := s.id;
    END IF;
  END IF;

  -- التحقق من ترتيب الأحداث: الحدث خارج الترتيب يُعلَّق (held) حتى يصل سابقه
  IF v_ship_id IS NULL THEN
    v_status := 'held';
    v_held_reason := 'بانتظار مطابقة رقم البوليصة مع شحنة مسجّلة';
  ELSIF v_type IN ('in_transit', 'attempt', 'delivered', 'partial', 'returning', 'lost') THEN
    IF s.status IN ('created', 'packed') AND NOT EXISTS (
      SELECT 1 FROM app.courier_events e
      WHERE e.company_id = c AND e.shipment_id = v_ship_id AND e.event_type = 'dispatched' AND e.status = 'applied'
    ) THEN
      v_status := 'held';
      v_held_reason := 'بانتظار تسجيل خروج الشحنة للتوصيل';
    END IF;
  ELSIF v_type = 'returned' THEN
    IF s.status NOT IN ('returning', 'closed') AND NOT EXISTS (
      SELECT 1 FROM app.courier_events e
      WHERE e.company_id = c AND e.shipment_id = v_ship_id AND e.event_type = 'returning' AND e.status = 'applied'
    ) THEN
      v_status := 'held';
      v_held_reason := 'بانتظار تسجيل بدء إرجاع الشحنة';
    END IF;
  ELSIF v_type = 'remitted' THEN
    IF NOT (s.status = 'closed' AND s.result IN ('delivered', 'partial')) AND NOT EXISTS (
      SELECT 1 FROM app.courier_events e
      WHERE e.company_id = c AND e.shipment_id = v_ship_id AND e.event_type IN ('delivered', 'partial') AND e.status = 'applied'
    ) THEN
      v_status := 'held';
      v_held_reason := 'بانتظار تسجيل تسليم الشحنة';
    END IF;
  END IF;

  IF v_status = 'applied' THEN
    v_applied_at := now();
  END IF;

  v_id := app_private.new_id();
  INSERT INTO app.courier_events (company_id, id, courier_id, event_id, shipment_id, waybill_no, event_type, occurred_at, status, held_reason, applied_at, payload, created_by, operation_id)
  VALUES (c, v_id, v_courier, v_event_id, v_ship_id, v_waybill, v_type, v_occurred, v_status, v_held_reason, v_applied_at, v_payload, app.user_id(), p_op);

  -- تحرير الأحداث المعلّقة التي كانت تنتظر هذا الحدث
  IF v_status = 'applied' AND v_ship_id IS NOT NULL THEN
    IF v_type = 'dispatched' THEN
      UPDATE app.courier_events SET status = 'applied', held_reason = NULL, applied_at = now()
      WHERE company_id = c AND shipment_id = v_ship_id AND status = 'held'
        AND event_type IN ('in_transit', 'attempt', 'delivered', 'partial', 'returning', 'lost');
      GET DIAGNOSTICS v_released = ROW_COUNT;
      -- إذا تحرّر حدث تسليم أو إرجاع، حرر ما يعتمد عليه أيضاً
      IF EXISTS (SELECT 1 FROM app.courier_events WHERE company_id = c AND shipment_id = v_ship_id AND status = 'applied' AND event_type = 'returning') THEN
        UPDATE app.courier_events SET status = 'applied', held_reason = NULL, applied_at = now()
        WHERE company_id = c AND shipment_id = v_ship_id AND status = 'held' AND event_type = 'returned';
      END IF;
      IF EXISTS (SELECT 1 FROM app.courier_events WHERE company_id = c AND shipment_id = v_ship_id AND status = 'applied' AND event_type IN ('delivered', 'partial')) THEN
        UPDATE app.courier_events SET status = 'applied', held_reason = NULL, applied_at = now()
        WHERE company_id = c AND shipment_id = v_ship_id AND status = 'held' AND event_type = 'remitted';
      END IF;
    ELSIF v_type = 'returning' THEN
      UPDATE app.courier_events SET status = 'applied', held_reason = NULL, applied_at = now()
      WHERE company_id = c AND shipment_id = v_ship_id AND status = 'held' AND event_type = 'returned';
      GET DIAGNOSTICS v_released = ROW_COUNT;
    ELSIF v_type IN ('delivered', 'partial') THEN
      UPDATE app.courier_events SET status = 'applied', held_reason = NULL, applied_at = now()
      WHERE company_id = c AND shipment_id = v_ship_id AND status = 'held' AND event_type = 'remitted';
      GET DIAGNOSTICS v_released = ROW_COUNT;
    END IF;
  END IF;

  PERFORM app_private.record_company_event(c, app.user_id(), 'courier_event_recorded', v_id);
  RETURN app_private.res('courier_event', v_id, 1);
END $$;

-- 2. courier.record_remittance -----------------------------------------------------------------------------------------
CREATE FUNCTION app_private.do_courier_record_remittance(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_courier uuid := (p ->> 'courier')::uuid;
  v_treasury uuid := (p ->> 'treasury')::uuid;
  v_date date := coalesce((p ->> 'date')::date, app_private.op_date(p_op));
  v_source text := coalesce(NULLIF(btrim(coalesce(p ->> 'source', '')), ''), 'manual');
  v_ext_ref text := NULLIF(btrim(coalesce(p ->> 'external_ref', '')), '');
  v_note text := NULLIF(btrim(coalesce(p ->> 'note', '')), '');
  v_claim_offset numeric := coalesce((p ->> 'claim_offset')::numeric, 0);
  v_hdr_comm numeric := (p ->> 'commission')::numeric;
  v_hdr_fees numeric := (p ->> 'fees')::numeric;
  v_lines jsonb := p -> 'lines';
  cp app.courier_profiles;
  tr app.treasuries;
  v_base_cur text;
  v_id uuid;
  v_year smallint;
  v_no bigint;
  v_gross numeric := 0;
  v_sum_comm numeric := 0;
  v_sum_fees numeric := 0;
  v_comm numeric := 0;
  v_fees numeric := 0;
  v_net numeric := 0;
  v_claims_bal numeric;
  v_seen uuid[] := '{}';
  v_matched_cnt integer := 0;
  v_exc_cnt integer := 0;
  el jsonb;
  i integer := 0;
  v_ship_id uuid;
  v_wb text;
  v_rep numeric;
  v_lcomm numeric;
  v_lfees numeric;
  v_lnote text;
  v_exp numeric;
  v_var numeric;
  v_mstatus text;
  s app.shipments;
  v_rows jsonb := '[]'::jsonb;
BEGIN
  IF v_courier IS NULL THEN PERFORM app_private.invalid('courier'); END IF;
  IF v_treasury IS NULL THEN PERFORM app_private.invalid('treasury'); END IF;
  IF v_source NOT IN ('manual', 'import') THEN PERFORM app_private.invalid('source'); END IF;
  IF v_claim_offset < 0 THEN PERFORM app_private.invalid('claim_offset'); END IF;
  IF v_hdr_comm IS NOT NULL AND v_hdr_comm < 0 THEN PERFORM app_private.invalid('commission'); END IF;
  IF v_hdr_fees IS NOT NULL AND v_hdr_fees < 0 THEN PERFORM app_private.invalid('fees'); END IF;
  IF v_lines IS NULL OR jsonb_typeof(v_lines) <> 'array' OR jsonb_array_length(v_lines) = 0 THEN
    PERFORM app_private.invalid_why('lines', 'NO_LINES', NULL);
  END IF;

  SELECT * INTO cp FROM app.courier_profiles x WHERE x.company_id = c AND x.party_id = v_courier;
  IF cp.party_id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  PERFORM app_private.require('courier.remittance.record', cp.branch_id);

  SELECT x.base_currency INTO v_base_cur FROM app.companies x WHERE x.id = c;
  SELECT * INTO tr FROM app.treasuries x WHERE x.company_id = c AND x.id = v_treasury;
  IF tr.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  IF tr.status <> 'active' THEN PERFORM app_private.invalid_why('treasury', 'TREASURY_INACTIVE', NULL); END IF;
  IF tr.currency <> v_base_cur THEN PERFORM app_private.invalid_why('treasury', 'TREASURY_CURRENCY', NULL); END IF;

  IF v_claim_offset > 0 THEN
    v_claims_bal := app_private.claims_party_balance(v_courier);
    IF v_claim_offset > v_claims_bal THEN
      PERFORM app_private.invalid_why('claim_offset', 'CLAIM_OFFSET_EXCEEDS_BALANCE', NULL);
    END IF;
  END IF;

  -- معالجة ومطابقة كل سطر قبل الكتابة
  FOR el IN SELECT jsonb_array_elements(v_lines) LOOP
    i := i + 1;
    v_ship_id := NULLIF(btrim(coalesce(el ->> 'shipment', '')), '')::uuid;
    v_wb := NULLIF(btrim(coalesce(el ->> 'waybill', '')), '');
    v_rep := (el ->> 'reported_amount')::numeric;
    v_lcomm := coalesce((el ->> 'commission')::numeric, 0);
    v_lfees := coalesce((el ->> 'fees')::numeric, 0);
    v_lnote := NULLIF(btrim(coalesce(el ->> 'note', '')), '');
    IF v_rep IS NULL OR v_rep < 0 THEN PERFORM app_private.invalid('reported_amount'); END IF;
    IF v_lcomm < 0 THEN PERFORM app_private.invalid('commission'); END IF;
    IF v_lfees < 0 THEN PERFORM app_private.invalid('fees'); END IF;
    IF v_ship_id IS NULL AND v_wb IS NULL THEN PERFORM app_private.invalid('waybill'); END IF;

    s := NULL;
    IF v_ship_id IS NOT NULL THEN
      SELECT * INTO s FROM app.shipments x WHERE x.company_id = c AND x.id = v_ship_id;
      IF s.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
      IF s.courier_id <> v_courier THEN PERFORM app_private.invalid_why('shipment', 'COURIER_MISMATCH', NULL); END IF;
      v_wb := coalesce(v_wb, s.waybill_no, app_private.document_number(s.branch_id, 'shipment', s.year, s.no));
    ELSE
      SELECT * INTO s FROM app.shipments x
      WHERE x.company_id = c AND x.courier_id = v_courier
        AND (x.waybill_no = v_wb OR app_private.document_number(x.branch_id, 'shipment', x.year, x.no) = v_wb)
      ORDER BY x.created_at DESC LIMIT 1;
      IF s.id IS NOT NULL THEN
        v_ship_id := s.id;
      END IF;
    END IF;

    IF v_ship_id IS NULL THEN
      v_exp := 0;
      v_var := v_rep;
      v_mstatus := 'unknown_waybill';
      v_exc_cnt := v_exc_cnt + 1;
      v_gross := v_gross + v_rep;
    ELSE
      SELECT coalesce(inv.cod, s.cod_amount) INTO v_exp
      FROM (SELECT 1) _d
      LEFT JOIN app.sales_invoices inv ON inv.company_id = c AND inv.id = s.invoice_id;
      v_var := v_rep - v_exp;

      IF v_ship_id = ANY(v_seen) THEN
        v_mstatus := 'duplicate_in_file';
        v_exc_cnt := v_exc_cnt + 1;
      ELSIF EXISTS (SELECT 1 FROM app.remittance_lines rl WHERE rl.company_id = c AND rl.shipment_id = v_ship_id AND rl.settled) THEN
        v_mstatus := 'already_settled';
        v_exc_cnt := v_exc_cnt + 1;
      ELSIF v_rep = v_exp THEN
        v_mstatus := 'matched';
        v_matched_cnt := v_matched_cnt + 1;
        v_gross := v_gross + v_rep;
      ELSIF v_rep < v_exp THEN
        v_mstatus := 'short';
        v_exc_cnt := v_exc_cnt + 1;
        v_gross := v_gross + v_rep;
      ELSE
        v_mstatus := 'over';
        v_exc_cnt := v_exc_cnt + 1;
        v_gross := v_gross + v_rep;
      END IF;
      v_seen := array_append(v_seen, v_ship_id);
    END IF;

    v_sum_comm := v_sum_comm + v_lcomm;
    v_sum_fees := v_sum_fees + v_lfees;
    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'line_no', i, 'shipment_id', v_ship_id, 'waybill_no', v_wb,
      'expected_amount', v_exp, 'reported_amount', v_rep, 'commission', v_lcomm, 'fees', v_lfees,
      'variance', v_var, 'match_status', v_mstatus, 'note', v_lnote
    ));
  END LOOP;

  v_comm := coalesce(v_hdr_comm, v_sum_comm);
  v_fees := coalesce(v_hdr_fees, v_sum_fees);
  v_net := v_gross + v_claim_offset - v_comm - v_fees;
  IF v_net < 0 THEN
    PERFORM app_private.invalid_why('commission', 'REMITTANCE_NEGATIVE_NET', NULL);
  END IF;

  v_id := app_private.new_id();
  v_year := extract(year FROM v_date)::smallint;
  v_no := app_private.next_document_no(cp.branch_id, 'courier_remittance', v_year);

  INSERT INTO app.courier_remittances (
    company_id, id, branch_id, year, no, courier_id, treasury_id, remittance_date, source, external_ref,
    currency, gross_amount, commission, fees, claim_offset, net_amount, status, note, created_by, operation_id
  ) VALUES (
    c, v_id, cp.branch_id, v_year, v_no, v_courier, v_treasury, v_date, v_source, v_ext_ref,
    v_base_cur, v_gross, v_comm, v_fees, v_claim_offset, v_net, 'draft', v_note, app.user_id(), p_op
  );

  INSERT INTO app.remittance_lines (
    company_id, remittance_id, line_no, shipment_id, waybill_no, expected_amount, reported_amount,
    commission, fees, variance, match_status, settled, note
  )
  SELECT c, v_id, (x ->> 'line_no')::smallint, NULLIF(x ->> 'shipment_id', '')::uuid, x ->> 'waybill_no',
    (x ->> 'expected_amount')::numeric, (x ->> 'reported_amount')::numeric,
    (x ->> 'commission')::numeric, (x ->> 'fees')::numeric,
    (x ->> 'variance')::numeric, x ->> 'match_status', false, x ->> 'note'
  FROM jsonb_array_elements(v_rows) x;

  PERFORM app_private.record_company_event(c, app.user_id(), 'courier_remittance_recorded', v_id);
  RETURN app_private.res('courier_remittance', v_id, 1);
END $$;

-- 3. courier.settle_remittance -----------------------------------------------------------------------------------------
CREATE FUNCTION app_private.do_courier_settle_remittance(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_rem_id uuid := (p ->> 'remittance')::uuid;
  v_ver integer := (p ->> 'version')::integer;
  rem app.courier_remittances;
  l app.remittance_lines;
  v_claims_bal numeric;
  v_entry uuid;
  v_num text;
  v_exc_id uuid;
  v_exc_kind text;
  v_exc_amt numeric;
  v_exc_cnt integer := 0;
BEGIN
  IF v_rem_id IS NULL THEN PERFORM app_private.invalid('remittance'); END IF;

  SELECT * INTO rem FROM app.courier_remittances x WHERE x.company_id = c AND x.id = v_rem_id FOR UPDATE;
  IF rem.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  PERFORM app_private.require('courier.remittance.settle', rem.branch_id);

  IF rem.status <> 'draft' THEN
    RAISE EXCEPTION 'remittance is not draft' USING ERRCODE = 'QDSTA', DETAIL = 'REMITTANCE_SEALED';
  END IF;
  IF v_ver IS NOT NULL AND rem.version <> v_ver THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER';
  END IF;
  IF rem.gross_amount = 0 AND rem.claim_offset = 0 THEN
    PERFORM app_private.invalid_why('remittance', 'REMITTANCE_ZERO_AMOUNT', NULL);
  END IF;

  IF rem.claim_offset > 0 THEN
    v_claims_bal := app_private.claims_party_balance(rem.courier_id);
    IF rem.claim_offset > v_claims_bal THEN
      PERFORM app_private.invalid_why('claim_offset', 'CLAIM_OFFSET_EXCEEDS_BALANCE', NULL);
    END IF;
  END IF;

  -- تحقق من عدم تسوية أي شحنة من سطور هذا الكشف في كشف آخر أثناء المسودة
  IF EXISTS (
    SELECT 1 FROM app.remittance_lines rl
    JOIN app.remittance_lines prev ON prev.company_id = rl.company_id AND prev.shipment_id = rl.shipment_id AND prev.settled
    WHERE rl.company_id = c AND rl.remittance_id = rem.id AND rl.match_status IN ('matched', 'short', 'over')
  ) THEN
    RAISE EXCEPTION 'shipment already settled' USING ERRCODE = 'QDSTA', DETAIL = 'SHIPMENT_ALREADY_SETTLED';
  END IF;

  v_num := app_private.document_number(rem.branch_id, 'courier_remittance', rem.year, rem.no);

  -- ترحيل القيد المركّب: العمولة والرسوم منفصلة في مصروف التوصيل، وصافي التحصيل في الخزينة، وإجمالي المحصّل على العهدة
  v_entry := app_private.ledger_post(
    p_op, 'courier_remittance_settled', 'courier_remittance', rem.id,
    rem.remittance_date, rem.branch_id,
    jsonb_build_object(
      'net', rem.net_amount,
      'commission', rem.commission,
      'fees', rem.fees,
      'gross', rem.gross_amount,
      'claim_offset', rem.claim_offset
    ),
    '{}'::jsonb,
    app_private.subledger_context(rem.treasury_id, NULL, rem.courier_id)
      || jsonb_build_object('description', 'تسوية كشف توريد ' || v_num)
  );

  -- تعليم السطور المُسوّاة وفتح الاستثناءات لكل سطر غير مطابق
  UPDATE app.remittance_lines SET settled = true
  WHERE company_id = c AND remittance_id = rem.id AND match_status IN ('matched', 'short', 'over');

  FOR l IN
    SELECT * FROM app.remittance_lines x
    WHERE x.company_id = c AND x.remittance_id = rem.id AND x.match_status <> 'matched'
    ORDER BY x.line_no
  LOOP
    v_exc_kind := CASE l.match_status
      WHEN 'short' THEN 'short'
      WHEN 'over' THEN 'over'
      WHEN 'unknown_waybill' THEN 'unknown_waybill'
      ELSE 'duplicate'
    END;
    v_exc_amt := CASE l.match_status
      WHEN 'short' THEN abs(l.variance)
      WHEN 'over' THEN abs(l.variance)
      ELSE l.reported_amount
    END;
    v_exc_id := app_private.new_id();
    INSERT INTO app.remittance_exceptions (
      company_id, id, remittance_id, line_no, courier_id, shipment_id, waybill_no, kind, amount, status, created_by
    ) VALUES (
      c, v_exc_id, rem.id, l.line_no, rem.courier_id, l.shipment_id, l.waybill_no, v_exc_kind, v_exc_amt, 'open', app.user_id()
    );
    v_exc_cnt := v_exc_cnt + 1;
  END LOOP;

  UPDATE app.courier_remittances
  SET status = 'settled', entry_id = v_entry, settled_by = app.user_id(), settled_at = now(), version = version + 1
  WHERE company_id = c AND id = rem.id;

  PERFORM app_private.record_company_event(c, app.user_id(), 'courier_remittance_settled', rem.id);
  RETURN app_private.res('courier_remittance', rem.id, rem.version + 1);
END $$;

-- 4. courier.cancel_remittance -----------------------------------------------------------------------------------------
CREATE FUNCTION app_private.do_courier_cancel_remittance(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_rem_id uuid := (p ->> 'remittance')::uuid;
  v_reason text := NULLIF(btrim(coalesce(p ->> 'reason', '')), '');
  rem app.courier_remittances;
BEGIN
  IF v_rem_id IS NULL THEN PERFORM app_private.invalid('remittance'); END IF;
  SELECT * INTO rem FROM app.courier_remittances x WHERE x.company_id = c AND x.id = v_rem_id FOR UPDATE;
  IF rem.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT (app_private.can('courier.remittance.settle', rem.branch_id) OR app_private.can('courier.remittance.record', rem.branch_id)) THEN
    PERFORM app_private.require('courier.remittance.record', rem.branch_id);
  END IF;
  IF rem.status <> 'draft' THEN
    RAISE EXCEPTION 'remittance is sealed' USING ERRCODE = 'QDSTA', DETAIL = 'REMITTANCE_SEALED';
  END IF;

  UPDATE app.courier_remittances
  SET status = 'cancelled', note = coalesce(v_reason, note), version = version + 1
  WHERE company_id = c AND id = rem.id;

  PERFORM app_private.record_company_event(c, app.user_id(), 'courier_remittance_cancelled', rem.id);
  RETURN app_private.res('courier_remittance', rem.id, rem.version + 1);
END $$;

-- 5. courier.resolve_exception -----------------------------------------------------------------------------------------
CREATE FUNCTION app_private.do_courier_resolve_exception(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_exc_id uuid := (p ->> 'exception')::uuid;
  v_action text := btrim(coalesce(p ->> 'action', ''));
  v_ship_id uuid := NULLIF(btrim(coalesce(p ->> 'shipment', '')), '')::uuid;
  v_treasury uuid := NULLIF(btrim(coalesce(p ->> 'treasury', '')), '')::uuid;
  v_reason text := NULLIF(btrim(coalesce(p ->> 'reason', '')), '');
  exc app.remittance_exceptions;
  rem app.courier_remittances;
  s app.shipments;
  tr app.treasuries;
  v_base_cur text;
  v_entry uuid;
  v_new_status text;
BEGIN
  IF v_exc_id IS NULL THEN PERFORM app_private.invalid('exception'); END IF;
  IF v_action NOT IN ('match', 'close', 'refund', 'income') THEN PERFORM app_private.invalid('action'); END IF;
  IF v_reason IS NULL OR char_length(v_reason) < 3 THEN PERFORM app_private.invalid('reason'); END IF;

  SELECT * INTO exc FROM app.remittance_exceptions x WHERE x.company_id = c AND x.id = v_exc_id FOR UPDATE;
  IF exc.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  IF exc.status <> 'open' THEN
    RAISE EXCEPTION 'exception is closed' USING ERRCODE = 'QDSTA', DETAIL = 'EXCEPTION_CLOSED';
  END IF;
  SELECT * INTO rem FROM app.courier_remittances x WHERE x.company_id = c AND x.id = exc.remittance_id;

  -- العجز لا يُغلق صامتاً عبر resolve_exception: يجب تحصيله أو شطبه عبر courier.write_off_short
  IF exc.kind = 'short' THEN
    PERFORM app_private.invalid_why('action', 'SHORT_MUST_USE_WRITEOFF', NULL);
  END IF;

  IF v_action = 'match' THEN
    PERFORM app_private.require('courier.remittance.resolve', rem.branch_id);
    IF exc.kind NOT IN ('unknown_waybill', 'over') THEN
      PERFORM app_private.invalid_why('action', 'INVALID_EXCEPTION_ACTION', NULL);
    END IF;
    IF v_ship_id IS NULL THEN PERFORM app_private.invalid('shipment'); END IF;
    SELECT * INTO s FROM app.shipments x WHERE x.company_id = c AND x.id = v_ship_id;
    IF s.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
    IF s.courier_id <> exc.courier_id THEN PERFORM app_private.invalid_why('shipment', 'COURIER_MISMATCH', NULL); END IF;
    IF EXISTS (SELECT 1 FROM app.remittance_lines rl WHERE rl.company_id = c AND rl.shipment_id = v_ship_id AND rl.settled) THEN
      RAISE EXCEPTION 'shipment already settled' USING ERRCODE = 'QDSTA', DETAIL = 'SHIPMENT_ALREADY_SETTLED';
    END IF;
    IF exc.kind = 'unknown_waybill' THEN
      UPDATE app.remittance_lines SET shipment_id = v_ship_id, settled = true
      WHERE company_id = c AND remittance_id = exc.remittance_id AND line_no = exc.line_no;
    END IF;
    v_new_status := 'resolved';
  ELSIF v_action = 'close' THEN
    PERFORM app_private.require('courier.remittance.resolve', rem.branch_id);
    IF exc.kind <> 'duplicate' THEN
      PERFORM app_private.invalid_why('action', 'INVALID_EXCEPTION_ACTION', NULL);
    END IF;
    v_new_status := 'resolved';
  ELSIF v_action = 'refund' THEN
    PERFORM app_private.require('courier.remittance.resolve', rem.branch_id);
    IF exc.kind NOT IN ('over', 'unknown_waybill') THEN
      PERFORM app_private.invalid_why('action', 'INVALID_EXCEPTION_ACTION', NULL);
    END IF;
    IF v_treasury IS NULL THEN PERFORM app_private.invalid('treasury'); END IF;
    IF exc.amount <= 0 THEN PERFORM app_private.invalid('amount'); END IF;
    SELECT x.base_currency INTO v_base_cur FROM app.companies x WHERE x.id = c;
    SELECT * INTO tr FROM app.treasuries x WHERE x.company_id = c AND x.id = v_treasury;
    IF tr.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
    IF tr.status <> 'active' THEN PERFORM app_private.invalid_why('treasury', 'TREASURY_INACTIVE', NULL); END IF;
    IF tr.currency <> v_base_cur THEN PERFORM app_private.invalid_why('treasury', 'TREASURY_CURRENCY', NULL); END IF;
    v_entry := app_private.ledger_post(
      p_op, 'courier_over_refund', 'remittance_exception', exc.id,
      app_private.op_date(p_op), rem.branch_id,
      jsonb_build_object('amount', exc.amount), '{}'::jsonb,
      app_private.subledger_context(v_treasury, NULL, exc.courier_id)
        || jsonb_build_object('description', 'رد زيادة توريد — ' || v_reason)
    );
    v_new_status := 'refunded';
  ELSIF v_action = 'income' THEN
    -- إثبات زيادة كإيراد آخر يتطلب صلاحية عالية (MFA) وفصل مهام عن مسجّل التوريد
    PERFORM app_private.require('courier.over.income', rem.branch_id);
    IF exc.kind <> 'over' THEN
      PERFORM app_private.invalid_why('action', 'INVALID_EXCEPTION_ACTION', NULL);
    END IF;
    IF exc.amount <= 0 THEN PERFORM app_private.invalid('amount'); END IF;
    PERFORM app_private.sod_check_document('courier.over.income', 'courier.remittance.record', rem.created_by, v_reason);
    v_entry := app_private.ledger_post(
      p_op, 'courier_over_income', 'remittance_exception', exc.id,
      app_private.op_date(p_op), rem.branch_id,
      jsonb_build_object('amount', exc.amount), '{}'::jsonb,
      app_private.subledger_context(NULL, NULL, exc.courier_id)
        || jsonb_build_object('description', 'إثبات زيادة توريد كإيراد آخر — ' || v_reason)
    );
    v_new_status := 'income_recognized';
  END IF;

  UPDATE app.remittance_exceptions
  SET status = v_new_status, shipment_id = coalesce(v_ship_id, shipment_id), resolution = v_reason,
      entry_id = v_entry, resolved_by = app.user_id(), resolved_at = now(), version = version + 1
  WHERE company_id = c AND id = exc.id;

  PERFORM app_private.record_company_event(c, app.user_id(), 'remittance_exception_resolved', exc.id);
  RETURN app_private.res('remittance_exception', exc.id, exc.version + 1);
END $$;

-- 6. courier.write_off_short -------------------------------------------------------------------------------------------
CREATE FUNCTION app_private.do_courier_write_off_short(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_exc_id uuid := (p ->> 'exception')::uuid;
  v_reason text := NULLIF(btrim(coalesce(p ->> 'reason', '')), '');
  exc app.remittance_exceptions;
  rem app.courier_remittances;
  v_entry uuid;
BEGIN
  IF v_exc_id IS NULL THEN PERFORM app_private.invalid('exception'); END IF;
  IF v_reason IS NULL OR char_length(v_reason) < 3 THEN PERFORM app_private.invalid('reason'); END IF;

  SELECT * INTO exc FROM app.remittance_exceptions x WHERE x.company_id = c AND x.id = v_exc_id FOR UPDATE;
  IF exc.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  IF exc.status <> 'open' THEN
    RAISE EXCEPTION 'exception is closed' USING ERRCODE = 'QDSTA', DETAIL = 'EXCEPTION_CLOSED';
  END IF;
  IF exc.kind <> 'short' THEN
    PERFORM app_private.invalid_why('exception', 'NOT_A_SHORTAGE', NULL);
  END IF;
  IF exc.amount <= 0 THEN PERFORM app_private.invalid('amount'); END IF;

  SELECT * INTO rem FROM app.courier_remittances x WHERE x.company_id = c AND x.id = exc.remittance_id;
  PERFORM app_private.require('courier.short.writeoff', rem.branch_id);
  PERFORM app_private.sod_check_document('courier.short.writeoff', 'courier.remittance.record', rem.created_by, v_reason);

  v_entry := app_private.ledger_post(
    p_op, 'courier_short_writeoff', 'remittance_exception', exc.id,
    app_private.op_date(p_op), rem.branch_id,
    jsonb_build_object('amount', exc.amount), '{}'::jsonb,
    app_private.subledger_context(NULL, NULL, exc.courier_id)
      || jsonb_build_object('description', 'شطب عجز توريد — ' || v_reason)
  );

  UPDATE app.remittance_exceptions
  SET status = 'written_off', resolution = v_reason, entry_id = v_entry,
      resolved_by = app.user_id(), resolved_at = now(), version = version + 1
  WHERE company_id = c AND id = exc.id;

  PERFORM app_private.record_company_event(c, app.user_id(), 'remittance_exception_written_off', exc.id);
  RETURN app_private.res('remittance_exception', exc.id, exc.version + 1);
END $$;

-- 7. courier.collect_claim ---------------------------------------------------------------------------------------------
CREATE FUNCTION app_private.do_courier_collect_claim(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_courier uuid := (p ->> 'courier')::uuid;
  v_treasury uuid := (p ->> 'treasury')::uuid;
  v_amount numeric := (p ->> 'amount')::numeric;
  v_date date := coalesce((p ->> 'date')::date, app_private.op_date(p_op));
  v_note text := NULLIF(btrim(coalesce(p ->> 'note', '')), '');
  cp app.courier_profiles;
  tr app.treasuries;
  v_base_cur text;
  v_claims_bal numeric;
  v_entry uuid;
BEGIN
  IF v_courier IS NULL THEN PERFORM app_private.invalid('courier'); END IF;
  IF v_treasury IS NULL THEN PERFORM app_private.invalid('treasury'); END IF;
  IF v_amount IS NULL OR v_amount <= 0 THEN PERFORM app_private.invalid('amount'); END IF;

  SELECT * INTO cp FROM app.courier_profiles x WHERE x.company_id = c AND x.party_id = v_courier;
  IF cp.party_id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  PERFORM app_private.require('courier.remittance.resolve', cp.branch_id);

  SELECT x.base_currency INTO v_base_cur FROM app.companies x WHERE x.id = c;
  SELECT * INTO tr FROM app.treasuries x WHERE x.company_id = c AND x.id = v_treasury;
  IF tr.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  IF tr.status <> 'active' THEN PERFORM app_private.invalid_why('treasury', 'TREASURY_INACTIVE', NULL); END IF;
  IF tr.currency <> v_base_cur THEN PERFORM app_private.invalid_why('treasury', 'TREASURY_CURRENCY', NULL); END IF;

  v_claims_bal := app_private.claims_party_balance(v_courier);
  IF v_amount > v_claims_bal THEN
    PERFORM app_private.invalid_why('amount', 'CLAIM_COLLECT_EXCEEDS_BALANCE', NULL);
  END IF;

  v_entry := app_private.ledger_post(
    p_op, 'courier_claim_collected', 'courier_profile', cp.party_id,
    v_date, cp.branch_id,
    jsonb_build_object('amount', v_amount), '{}'::jsonb,
    app_private.subledger_context(v_treasury, NULL, v_courier)
      || jsonb_build_object('description', coalesce('تحصيل تعويض فقد/تلف — ' || v_note, 'تحصيل تعويض فقد/تلف من شركة توصيل'))
  );

  PERFORM app_private.record_company_event(c, app.user_id(), 'courier_claim_collected', cp.party_id);
  RETURN app_private.res('courier_profile', cp.party_id, cp.version);
END $$;

-- 8. تسجيل الأوامر السبعة في command_types ----------------------------------------------------------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields, operator_ok) VALUES
  ('courier.record_event', 1, 'company', 'do_courier_record_event', 'courier.events.record', 'entity', 'normal', false, false, false, 1,
   '{courier,event_id,shipment,waybill,event_type,occurred_at,payload}', true, NULL, NULL, '{}', false),
  ('courier.record_remittance', 1, 'company', 'do_courier_record_remittance', 'courier.remittance.record', 'entity', 'normal', false, false, false, 500,
   '{courier,treasury,date,source,external_ref,commission,fees,claim_offset,note,lines}', true, NULL, NULL, '{}', false),
  ('courier.settle_remittance', 1, 'company', 'do_courier_settle_remittance', 'courier.remittance.settle', 'entity', 'normal', false, false, false, 1,
   '{remittance,version}', true, NULL, NULL, '{}', false),
  ('courier.cancel_remittance', 1, 'company', 'do_courier_cancel_remittance', 'courier.remittance.record', 'entity', 'normal', false, false, false, 1,
   '{remittance,reason}', true, NULL, NULL, '{}', false),
  ('courier.resolve_exception', 1, 'company', 'do_courier_resolve_exception', 'courier.remittance.resolve', 'entity', 'normal', true, false, false, 1,
   '{exception,action,shipment,treasury,reason}', true, NULL, NULL, '{}', false),
  ('courier.write_off_short', 1, 'company', 'do_courier_write_off_short', 'courier.short.writeoff', 'entity', 'high', true, false, false, 1,
   '{exception,reason}', true, NULL, NULL, '{}', false),
  ('courier.collect_claim', 1, 'company', 'do_courier_collect_claim', 'courier.remittance.resolve', 'entity', 'normal', false, false, false, 1,
   '{courier,treasury,amount,date,note}', true, NULL, NULL, '{}', false);
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;
