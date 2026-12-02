-- أوامر التوفر وطلبات الصنف بين الفروع وقراءاتها ومهمة الانتهاء (R2-02B، R4-06).
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('stock_requests.create', 1, 'company', 'do_stock_requests_create', 'stock_requests.create', 'payload', 'normal', false, false, false, 20, '{register,supplier_branch,kind,lines,customer,note}', true, NULL, NULL, '{}'),
  ('stock_requests.accept', 1, 'company', 'do_stock_requests_accept', 'stock_requests.respond', 'entity', 'normal', false, false, false, 20, '{request,lines,reason}', true, NULL, NULL, '{}'),
  ('stock_requests.reject', 1, 'company', 'do_stock_requests_reject', 'stock_requests.respond', 'entity', 'normal', false, false, false, 20, '{request,reason_code,note,suggested_variant}', true, NULL, NULL, '{}'),
  ('stock_requests.cancel', 1, 'company', 'do_stock_requests_cancel', 'stock_requests.create', 'entity', 'normal', true, false, false, 1, '{request,reason}', true, NULL, NULL, '{}'),
  ('stock_requests.release', 1, 'company', 'do_stock_requests_release', 'stock_requests.respond', 'entity', 'normal', true, false, false, 1, '{request,reason}', true, NULL, NULL, '{}'),
  ('stock_requests.ship', 1, 'company', 'do_stock_requests_ship', 'stock_requests.respond', 'entity', 'normal', false, false, false, 1, '{request,transit}', true, NULL, NULL, '{}'),
  ('stock_requests.set_settings', 1, 'company', 'do_stock_requests_set_settings', 'branches.manage', 'payload', 'high', false, false, false, 1, '{branch,shares,low_max,answer_minutes,hold_pickup_hours,hold_ship_hours}', true, NULL, NULL, '{}');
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
    ELSE 'membership' END
$$;

-- إعدادات الفرع (الغائب = افتراضيات R2-02B).
CREATE FUNCTION app_private.avail_settings_of(p_company uuid, p_branch uuid,
  OUT shares boolean, OUT low_max smallint, OUT answer_minutes smallint, OUT hold_pickup_hours smallint, OUT hold_ship_hours smallint)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  SELECT x.shares, x.low_max, x.answer_minutes, x.hold_pickup_hours, x.hold_ship_hours
  INTO shares, low_max, answer_minutes, hold_pickup_hours, hold_ship_hours
  FROM app.branch_availability_settings x WHERE x.company_id = p_company AND x.branch_id = p_branch;
  IF NOT FOUND THEN
    SELECT true, 2::smallint, 120::smallint, 24::smallint, 48::smallint INTO shares, low_max, answer_minutes, hold_pickup_hours, hold_ship_hours;
  END IF;
END $$;

-- تعديل إعدادات مشاركة التوفر للفرع.
CREATE FUNCTION app_private.do_stock_requests_set_settings(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  b uuid := (p ->> 'branch')::uuid;
  ver integer;
BEGIN
  PERFORM app_private.require('branches.manage', b);
  IF NOT EXISTS (SELECT 1 FROM app.branches x WHERE x.company_id = c AND x.id = b) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO app.branch_availability_settings (company_id, branch_id, shares, low_max, answer_minutes, hold_pickup_hours, hold_ship_hours)
  VALUES (c, b, coalesce((p ->> 'shares')::boolean, true), coalesce((p ->> 'low_max')::smallint, 2),
    coalesce((p ->> 'answer_minutes')::smallint, 120), coalesce((p ->> 'hold_pickup_hours')::smallint, 24), coalesce((p ->> 'hold_ship_hours')::smallint, 48))
  ON CONFLICT (company_id, branch_id) DO UPDATE SET
    shares = coalesce((p ->> 'shares')::boolean, app.branch_availability_settings.shares),
    low_max = coalesce((p ->> 'low_max')::smallint, app.branch_availability_settings.low_max),
    answer_minutes = coalesce((p ->> 'answer_minutes')::smallint, app.branch_availability_settings.answer_minutes),
    hold_pickup_hours = coalesce((p ->> 'hold_pickup_hours')::smallint, app.branch_availability_settings.hold_pickup_hours),
    hold_ship_hours = coalesce((p ->> 'hold_ship_hours')::smallint, app.branch_availability_settings.hold_ship_hours),
    version = app.branch_availability_settings.version + 1
  RETURNING version INTO ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_request_settings_set', b);
  RETURN app_private.res('branch', b, ver);
END $$;

-- إنشاء طلب صنف من فرع آخر: لا أثر على المخزون، وبحد 10 طلبات مفتوحة لكل نقطة بيع (بقفل صف النقطة).
CREATE FUNCTION app_private.do_stock_requests_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  reg_id uuid := (p ->> 'register')::uuid;
  sup_b uuid := (p ->> 'supplier_branch')::uuid;
  k text := p ->> 'kind';
  cu uuid := (p ->> 'customer')::uuid;
  reg app.pos_registers;
  sup_w uuid;
  st record;
  l jsonb := '[]';
  x jsonb;
  i integer := 0;
  v_id uuid := app_private.new_id();
  y integer := app_private.company_year();
BEGIN
  IF k IS NULL OR k NOT IN ('pickup_there', 'ship_here') THEN PERFORM app_private.invalid('kind'); END IF;
  IF jsonb_typeof(p -> 'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'lines') = 0 OR jsonb_array_length(p -> 'lines') > 20 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR x IN SELECT jsonb_array_elements(p -> 'lines') LOOP
    i := i + 1;
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - '{variant,qty}'::text[]) <> '{}'::jsonb OR jsonb_typeof(x -> 'variant') IS DISTINCT FROM 'string' THEN
      PERFORM app_private.invalid('lines');
    END IF;
    l := l || jsonb_build_object('line', i, 'variant', x ->> 'variant', 'qty', app_private.qty_arg(x -> 'qty', false));
  END LOOP;
  IF (SELECT count(DISTINCT e ->> 'variant') FROM jsonb_array_elements(l) e) <> i THEN PERFORM app_private.invalid('lines'); END IF;

  -- قفل صف نقطة البيع لحساب حد الـ10 طلبات المفتوحة ذرياً
  SELECT * INTO reg FROM app.pos_registers r WHERE r.company_id = c AND r.id = reg_id FOR UPDATE;
  IF reg.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  PERFORM app_private.require('stock_requests.create', NULL, NULL, reg_id, app_private.variant_activities(l));
  IF reg.branch_id = sup_b THEN PERFORM app_private.invalid('supplier_branch'); END IF;

  IF (SELECT count(*) FROM app.stock_requests sr WHERE sr.company_id = c AND sr.requester_register_id = reg_id AND sr.status IN ('requested', 'held')) >= 10 THEN
    RAISE EXCEPTION 'open request limit reached' USING ERRCODE = 'QDSTA', DETAIL = 'REQUEST_LIMIT';
  END IF;

  SELECT * INTO st FROM app_private.avail_settings_of(c, sup_b);
  IF NOT st.shares THEN
    RAISE EXCEPTION 'supplier branch does not share availability' USING ERRCODE = 'P0002';
  END IF;
  SELECT bw.warehouse_id INTO sup_w FROM app.branch_warehouses bw
  JOIN app.branches br ON br.company_id = bw.company_id AND br.id = bw.branch_id
  JOIN app.warehouses wh ON wh.company_id = bw.company_id AND wh.id = bw.warehouse_id
  WHERE bw.company_id = c AND bw.branch_id = sup_b AND br.status = 'active' AND wh.status = 'active' AND bw.sellable
  ORDER BY bw.priority ASC, bw.warehouse_id ASC LIMIT 1;
  IF sup_w IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;

  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(l) e (variant uuid) LEFT JOIN app.product_variants v ON v.company_id = c AND v.id = e.variant WHERE v.id IS NULL) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(l) e (variant uuid) JOIN app.product_variants v ON v.company_id = c AND v.id = e.variant
       JOIN app.products pr ON pr.company_id = c AND pr.id = v.product_id WHERE pr.kind = 'service') THEN
    PERFORM app_private.invalid('lines');
  END IF;
  IF cu IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.customers cx WHERE cx.company_id = c AND cx.party_id = cu) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO app.stock_requests (company_id, id, kind, requester_branch_id, requester_register_id, supplier_branch_id, supplier_warehouse_id,
    status, requested_by, customer_id, note, answer_by, year, no)
  VALUES (c, v_id, k, reg.branch_id, reg_id, sup_b, sup_w, 'requested', app.user_id(), cu, nullif(btrim(p ->> 'note'), ''),
    now() + make_interval(mins => st.answer_minutes), y, app_private.next_document_no(reg.branch_id, 'stock_request', y));
  INSERT INTO app.stock_request_lines (company_id, request_id, line_no, variant_id, qty)
  SELECT c, v_id, e.line, e.variant, e.qty FROM jsonb_to_recordset(l) e (line smallint, variant uuid, qty numeric);

  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_request_created', v_id);
  RETURN app_private.res('stock_request', v_id, 1);
END $$;

-- قبول الطلب (كلي أو جزئي): صلاحية respond على مخزن المورّد + SoD + حجز claims نوع request.
CREATE FUNCTION app_private.do_stock_requests_accept(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  sr app.stock_requests;
  st record;
  h_until timestamptz;
  req_lines jsonb := p -> 'lines';
  all_lines jsonb;
  claim_lines jsonb := '[]';
  rl record;
  aq numeric;
BEGIN
  SELECT * INTO sr FROM app.stock_requests x WHERE x.company_id = c AND x.id = (p ->> 'request')::uuid FOR UPDATE;
  IF sr.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  SELECT jsonb_agg(jsonb_build_object('variant', t.variant_id)) INTO all_lines FROM app.stock_request_lines t WHERE t.company_id = c AND t.request_id = sr.id;
  PERFORM app_private.require_stock('stock_requests.respond', sr.supplier_warehouse_id, all_lines);
  IF sr.status <> 'requested' THEN
    RAISE EXCEPTION 'request is %', sr.status USING ERRCODE = 'QDSTA', DETAIL = 'INVALID_STATUS';
  END IF;
  PERFORM app_private.sod_check_document('stock_requests.respond', 'stock_requests.create', sr.requested_by, p ->> 'reason');

  SELECT * INTO st FROM app_private.avail_settings_of(c, sr.supplier_branch_id);
  h_until := now() + make_interval(hours => CASE sr.kind WHEN 'pickup_there' THEN st.hold_pickup_hours ELSE st.hold_ship_hours END);

  FOR rl IN SELECT * FROM app.stock_request_lines t WHERE t.company_id = c AND t.request_id = sr.id ORDER BY t.line_no LOOP
    IF req_lines IS NOT NULL AND jsonb_typeof(req_lines) = 'array' THEN
      SELECT (e ->> 'qty')::numeric INTO aq FROM jsonb_array_elements(req_lines) e WHERE (e ->> 'line')::smallint = rl.line_no LIMIT 1;
      aq := coalesce(aq, 0);
    ELSE
      aq := rl.qty;
    END IF;
    IF aq < 0 OR aq > rl.qty OR round(aq, 3) <> aq THEN PERFORM app_private.invalid('lines'); END IF;
    UPDATE app.stock_request_lines t SET accepted_qty = aq WHERE t.company_id = c AND t.request_id = sr.id AND t.line_no = rl.line_no;
    IF aq > 0 THEN
      claim_lines := claim_lines || jsonb_build_object('warehouse', sr.supplier_warehouse_id, 'variant', rl.variant_id, 'qty', aq, 'line', rl.line_no);
    END IF;
  END LOOP;
  IF jsonb_array_length(claim_lines) = 0 THEN PERFORM app_private.invalid('lines'); END IF;

  PERFORM app_private.lock_stock(c, claim_lines);
  PERFORM app_private.claims_add(c, 'request', sr.id, NULL, h_until, claim_lines, true);

  UPDATE app.stock_requests x SET status = 'held', responded_by = app.user_id(), hold_until = h_until, version = x.version + 1
  WHERE x.company_id = c AND x.id = sr.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_request_accepted', sr.id);
  RETURN app_private.res('stock_request', sr.id, sr.version + 1);
END $$;

-- رفض الطلب بسبب مع متغير بديل مقترح اختيارياً.
CREATE FUNCTION app_private.do_stock_requests_reject(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  sr app.stock_requests;
  rc text := p ->> 'reason_code';
  nt text := nullif(btrim(p ->> 'note'), '');
  sv uuid := (p ->> 'suggested_variant')::uuid;
  all_lines jsonb;
BEGIN
  IF rc IS NULL OR rc NOT IN ('sold', 'damaged', 'reserved', 'other') THEN PERFORM app_private.invalid('reason_code'); END IF;
  IF rc = 'other' AND (nt IS NULL OR char_length(nt) < 3) THEN PERFORM app_private.invalid('note'); END IF;
  SELECT * INTO sr FROM app.stock_requests x WHERE x.company_id = c AND x.id = (p ->> 'request')::uuid FOR UPDATE;
  IF sr.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  SELECT jsonb_agg(jsonb_build_object('variant', t.variant_id)) INTO all_lines FROM app.stock_request_lines t WHERE t.company_id = c AND t.request_id = sr.id;
  PERFORM app_private.require_stock('stock_requests.respond', sr.supplier_warehouse_id, all_lines);
  IF sr.status <> 'requested' THEN RAISE EXCEPTION 'request is %', sr.status USING ERRCODE = 'QDSTA'; END IF;
  PERFORM app_private.sod_check_document('stock_requests.respond', 'stock_requests.create', sr.requested_by, coalesce(nt, rc));
  IF sv IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM app.product_variants pv WHERE pv.company_id = c AND pv.id = sv) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
    UPDATE app.stock_request_lines t SET suggested_variant_id = sv WHERE t.company_id = c AND t.request_id = sr.id AND t.line_no = 1;
  END IF;
  UPDATE app.stock_requests x SET status = 'rejected', responded_by = app.user_id(), reason_code = rc, note = coalesce(nt, x.note), version = x.version + 1
  WHERE x.company_id = c AND x.id = sr.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_request_rejected', sr.id);
  RETURN app_private.res('stock_request', sr.id, sr.version + 1);
END $$;

-- إلغاء الطلب من الطالب: يحرر claims، وإذا وُجد تحويل مرتبط لم يُرسل يُلغى في المعاملة نفسها.
CREATE FUNCTION app_private.do_stock_requests_cancel(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  sr app.stock_requests;
  tr app.stock_transfers;
  why text := nullif(btrim(p ->> 'reason'), '');
  l jsonb;
BEGIN
  IF why IS NULL OR char_length(why) < 3 THEN PERFORM app_private.invalid('reason'); END IF;
  SELECT * INTO sr FROM app.stock_requests x WHERE x.company_id = c AND x.id = (p ->> 'request')::uuid FOR UPDATE;
  IF sr.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  SELECT jsonb_agg(jsonb_build_object('warehouse', sr.supplier_warehouse_id, 'variant', t.variant_id)) INTO l FROM app.stock_request_lines t WHERE t.company_id = c AND t.request_id = sr.id;
  PERFORM app_private.require('stock_requests.create', NULL, NULL, sr.requester_register_id, app_private.variant_activities(l));
  IF sr.status NOT IN ('requested', 'held', 'shipped') THEN
    RAISE EXCEPTION 'request is %', sr.status USING ERRCODE = 'QDSTA', DETAIL = 'INVALID_STATUS';
  END IF;
  IF sr.transfer_id IS NOT NULL THEN
    SELECT * INTO tr FROM app.stock_transfers t WHERE t.company_id = c AND t.id = sr.transfer_id FOR UPDATE;
    IF tr.status IN ('dispatched', 'received') THEN
      RAISE EXCEPTION 'linked transfer already dispatched' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_DISPATCHED';
    END IF;
    IF tr.status IN ('draft', 'approved') THEN
      PERFORM app_private.lock_stock(c, l);
      PERFORM app_private.claims_close(c, ARRAY(SELECT s.id FROM app.stock_claims s WHERE s.company_id = c AND s.transfer_id = tr.id AND s.open > 0));
      UPDATE app.stock_transfers t SET status = 'cancelled', cancelled_by = app.user_id(), cancelled_at = now(), cancel_reason = why, version = t.version + 1
      WHERE t.company_id = c AND t.id = tr.id;
    END IF;
  ELSIF sr.status = 'held' THEN
    PERFORM app_private.lock_stock(c, l);
    PERFORM app_private.claims_close(c, ARRAY(SELECT s.id FROM app.stock_claims s WHERE s.company_id = c AND s.request_id = sr.id AND s.open > 0));
  END IF;
  UPDATE app.stock_requests x SET status = 'cancelled', note = why, version = x.version + 1 WHERE x.company_id = c AND x.id = sr.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_request_cancelled', sr.id);
  RETURN app_private.res('stock_request', sr.id, sr.version + 1);
END $$;

-- تحرير حجز الطلب من أي الطرفين قبل الشحن.
CREATE FUNCTION app_private.do_stock_requests_release(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  sr app.stock_requests;
  why text := nullif(btrim(p ->> 'reason'), '');
  l jsonb;
  acts uuid[];
BEGIN
  IF why IS NULL OR char_length(why) < 3 THEN PERFORM app_private.invalid('reason'); END IF;
  SELECT * INTO sr FROM app.stock_requests x WHERE x.company_id = c AND x.id = (p ->> 'request')::uuid FOR UPDATE;
  IF sr.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  SELECT jsonb_agg(jsonb_build_object('warehouse', sr.supplier_warehouse_id, 'variant', t.variant_id)) INTO l FROM app.stock_request_lines t WHERE t.company_id = c AND t.request_id = sr.id;
  acts := app_private.variant_activities(l);
  IF NOT (app_private.can('stock_requests.respond', NULL, sr.supplier_warehouse_id, NULL, acts)
       OR app_private.can('stock_requests.create', NULL, NULL, sr.requester_register_id, acts)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF sr.status <> 'held' THEN RAISE EXCEPTION 'request is %', sr.status USING ERRCODE = 'QDSTA'; END IF;
  PERFORM app_private.lock_stock(c, l);
  PERFORM app_private.claims_close(c, ARRAY(SELECT s.id FROM app.stock_claims s WHERE s.company_id = c AND s.request_id = sr.id AND s.open > 0));
  UPDATE app.stock_requests x SET status = 'released', note = why, version = x.version + 1 WHERE x.company_id = c AND x.id = sr.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_request_released', sr.id);
  RETURN app_private.res('stock_request', sr.id, sr.version + 1);
END $$;

-- شحن الطلب (ship_here من held): ينشئ تحويلاً approved وينقل claims من الطلب إلى التحويل تحت قفل الرصيد نفسه بلا فجوة.
CREATE FUNCTION app_private.do_stock_requests_ship(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  sr app.stock_requests;
  to_w uuid;
  trw uuid := (p ->> 'transit')::uuid;
  tr_cnt integer;
  tr_id uuid := app_private.new_id();
  y integer := app_private.company_year();
  claim_lines jsonb;
  all_lines jsonb;
BEGIN
  SELECT * INTO sr FROM app.stock_requests x WHERE x.company_id = c AND x.id = (p ->> 'request')::uuid FOR UPDATE;
  IF sr.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  SELECT jsonb_agg(jsonb_build_object('variant', t.variant_id)) INTO all_lines FROM app.stock_request_lines t WHERE t.company_id = c AND t.request_id = sr.id;
  PERFORM app_private.require_stock('stock_requests.respond', sr.supplier_warehouse_id, all_lines);
  IF sr.kind <> 'ship_here' OR sr.status <> 'held' THEN
    RAISE EXCEPTION 'request cannot be shipped' USING ERRCODE = 'QDSTA', DETAIL = 'INVALID_STATUS';
  END IF;

  SELECT bw.warehouse_id INTO to_w FROM app.branch_warehouses bw JOIN app.warehouses wh ON wh.company_id = bw.company_id AND wh.id = bw.warehouse_id
  WHERE bw.company_id = c AND bw.branch_id = sr.requester_branch_id AND bw.sellable AND wh.status = 'active'
  ORDER BY bw.priority ASC, bw.warehouse_id ASC LIMIT 1;
  IF to_w IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;

  IF trw IS NULL THEN
    SELECT count(*), min(w.id::text)::uuid INTO tr_cnt, trw
    FROM app.warehouses w WHERE w.company_id = c AND w.home_branch_id = sr.supplier_branch_id AND w.kind = 'transit' AND w.status = 'active';
    IF tr_cnt <> 1 OR trw IS NULL THEN PERFORM app_private.invalid('transit'); END IF;
  END IF;

  SELECT jsonb_agg(jsonb_build_object('warehouse', sr.supplier_warehouse_id, 'variant', t.variant_id, 'qty', t.accepted_qty, 'line', t.line_no) ORDER BY t.line_no)
  INTO claim_lines FROM app.stock_request_lines t WHERE t.company_id = c AND t.request_id = sr.id AND coalesce(t.accepted_qty, 0) > 0;

  -- قفل الرصيد نفسه ثم إغلاق claims الطلب وفتح claims التحويل في المعاملة نفسها بلا فجوة
  PERFORM app_private.lock_stock(c, claim_lines);

  INSERT INTO app.stock_transfers (company_id, id, from_warehouse_id, to_warehouse_id, transit_warehouse_id, branch_id, year, no, status, note, created_by, approved_by, approved_at, request_id)
  VALUES (c, tr_id, sr.supplier_warehouse_id, to_w, trw, sr.supplier_branch_id, y, app_private.next_document_no(sr.supplier_branch_id, 'transfer', y),
    'approved', sr.note, sr.requested_by, app.user_id(), now(), sr.id);
  INSERT INTO app.stock_transfer_lines (company_id, transfer_id, line_no, variant_id, qty)
  SELECT c, tr_id, t.line_no, t.variant_id, t.accepted_qty FROM app.stock_request_lines t
  WHERE t.company_id = c AND t.request_id = sr.id AND coalesce(t.accepted_qty, 0) > 0;

  PERFORM app_private.claims_close(c, ARRAY(SELECT s.id FROM app.stock_claims s WHERE s.company_id = c AND s.request_id = sr.id AND s.open > 0));
  PERFORM app_private.claims_add(c, 'transfer', tr_id, NULL, NULL, claim_lines, true);

  UPDATE app.stock_requests x SET status = 'shipped', transfer_id = tr_id, version = x.version + 1 WHERE x.company_id = c AND x.id = sr.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_request_shipped', sr.id);
  RETURN app_private.res('transfer', tr_id, 1);
END $$;

-- تحديث transfers.receive ليُكمل حالة الطلب المرتبط إلى fulfilled عند اكتمال استلام التحويل.
CREATE OR REPLACE FUNCTION app_private.do_transfers_receive(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  tr app.stock_transfers;
  to_branch uuid;
  is_final boolean := coalesce((p ->> 'final')::boolean, false);
  why text := nullif(btrim(p ->> 'reason'), '');
  all_lines jsonb;
  lock_pairs jsonb;
  req_lines jsonb := coalesce(p -> 'lines', '[]'::jsonb);
  x jsonb;
  ln smallint;
  rq numeric;
  tl app.stock_transfer_lines;
  rem_q numeric;
  rem_v numeric;
  rec_v numeric;
  rec_out jsonb := '[]';
  rec_in jsonb := '[]';
  rec_cnt integer := 0;
  loss_lines jsonb := '[]';
  d_rec uuid;
  d_loss uuid;
  done boolean;
  alloc_lots jsonb;
  new_dl jsonb;
  le jsonb;
  need numeric;
  avail numeric;
  take numeric;
BEGIN
  SELECT * INTO tr FROM app.stock_transfers x WHERE x.company_id = c AND x.id = (p ->> 'transfer')::uuid FOR UPDATE;
  IF tr.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  SELECT jsonb_agg(jsonb_build_object('variant', t.variant_id)) INTO all_lines FROM app.stock_transfer_lines t WHERE t.company_id = c AND t.transfer_id = tr.id;
  PERFORM app_private.require_stock('inventory.receive', tr.to_warehouse_id, all_lines);
  IF tr.status <> 'dispatched' THEN RAISE EXCEPTION 'transfer is %', tr.status USING ERRCODE = 'QDSTA', DETAIL = 'INVALID_STATUS'; END IF;
  IF jsonb_typeof(req_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(req_lines) > 500 THEN PERFORM app_private.invalid('lines'); END IF;
  IF NOT is_final AND jsonb_array_length(req_lines) = 0 THEN PERFORM app_private.invalid('lines'); END IF;
  IF (SELECT count(DISTINCT (e ->> 'line')::integer) FROM jsonb_array_elements(req_lines) e) <> jsonb_array_length(req_lines) THEN PERFORM app_private.invalid('lines'); END IF;

  SELECT jsonb_agg(u.x) INTO lock_pairs FROM (
    SELECT jsonb_build_object('warehouse', tr.transit_warehouse_id, 'variant', t.variant_id) AS x FROM app.stock_transfer_lines t WHERE t.company_id = c AND t.transfer_id = tr.id
    UNION ALL
    SELECT jsonb_build_object('warehouse', tr.to_warehouse_id, 'variant', t.variant_id) AS x FROM app.stock_transfer_lines t WHERE t.company_id = c AND t.transfer_id = tr.id
  ) u;
  PERFORM app_private.lock_stock(c, lock_pairs);

  SELECT w.home_branch_id INTO to_branch FROM app.warehouses w WHERE w.company_id = c AND w.id = tr.to_warehouse_id;

  FOR x IN SELECT jsonb_array_elements(req_lines) LOOP
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - '{line,qty}'::text[]) <> '{}'::jsonb
       OR jsonb_typeof(x -> 'line') IS DISTINCT FROM 'number' OR jsonb_typeof(x -> 'qty') IS DISTINCT FROM 'number' THEN
      PERFORM app_private.invalid('lines');
    END IF;
    ln := (x ->> 'line')::smallint;
    rq := (x ->> 'qty')::numeric;
    IF rq < 0 OR round(rq, 3) <> rq THEN PERFORM app_private.invalid('lines'); END IF;
    SELECT * INTO tl FROM app.stock_transfer_lines t WHERE t.company_id = c AND t.transfer_id = tr.id AND t.line_no = ln;
    IF tl.line_no IS NULL THEN PERFORM app_private.invalid('lines'); END IF;
    rem_q := tl.dispatched_qty - tl.received_qty - tl.lost_qty;
    IF rq > rem_q THEN RAISE EXCEPTION 'received exceeds dispatched' USING ERRCODE = 'QDSTA', DETAIL = 'EXCEEDS_DISPATCHED'; END IF;
    IF rq > 0 THEN
      rem_v := tl.dispatched_value - tl.settled_value;
      rec_v := CASE WHEN rq = rem_q THEN rem_v ELSE least(rem_v, round(tl.dispatched_value * rq / tl.dispatched_qty, 3)) END;
      alloc_lots := NULL;
      new_dl := tl.dispatched_lots;
      IF tl.dispatched_lots IS NOT NULL THEN
        alloc_lots := '[]'::jsonb;
        new_dl := '[]'::jsonb;
        need := rq;
        FOR le IN SELECT jsonb_array_elements(tl.dispatched_lots) LOOP
          avail := (le ->> 'qty')::numeric - (le ->> 'settled')::numeric;
          take := CASE WHEN need > 0 AND avail > 0 THEN least(need, avail) ELSE 0 END;
          IF take > 0 THEN
            alloc_lots := alloc_lots || jsonb_build_object('lot', le ->> 'lot', 'qty', take);
            need := need - take;
          END IF;
          new_dl := new_dl || jsonb_build_object('lot', le ->> 'lot', 'qty', (le ->> 'qty')::numeric, 'settled', (le ->> 'settled')::numeric + take);
        END LOOP;
      END IF;
      rec_cnt := rec_cnt + 1;
      rec_out := rec_out || (jsonb_build_object('warehouse', tr.transit_warehouse_id, 'variant', tl.variant_id, 'qty', -rq, 'value', -rec_v, 'line', rec_cnt)
        || CASE WHEN alloc_lots IS NOT NULL THEN jsonb_build_object('lots', alloc_lots) ELSE '{}' END);
      rec_in := rec_in || (jsonb_build_object('warehouse', tr.to_warehouse_id, 'variant', tl.variant_id, 'qty', rq, 'value', rec_v, 'line', rec_cnt)
        || CASE WHEN alloc_lots IS NOT NULL THEN jsonb_build_object('lots', alloc_lots) ELSE '{}' END);
      UPDATE app.stock_transfer_lines t SET received_qty = t.received_qty + rq, settled_value = t.settled_value + rec_v, dispatched_lots = new_dl
      WHERE t.company_id = c AND t.transfer_id = tr.id AND t.line_no = ln;
    END IF;
  END LOOP;

  IF NOT is_final AND rec_cnt = 0 THEN PERFORM app_private.invalid('lines'); END IF;

  IF rec_cnt > 0 THEN
    d_rec := app_private.new_id();
    SELECT jsonb_agg(jsonb_set(e, '{line}', to_jsonb((e ->> 'line')::integer + rec_cnt))) INTO rec_in FROM jsonb_array_elements(rec_in) e;
    PERFORM app_private.stock_apply(d_rec, 'transfer_receive', false, rec_out);
    PERFORM app_private.stock_apply(d_rec, 'transfer_receive', false, rec_in);
    PERFORM app_private.stock_document(d_rec, 'transfer_receive', to_branch, p_op, NULL);
  END IF;

  IF is_final THEN
    FOR tl IN SELECT * FROM app.stock_transfer_lines t WHERE t.company_id = c AND t.transfer_id = tr.id ORDER BY t.line_no LOOP
      rem_q := tl.dispatched_qty - tl.received_qty - tl.lost_qty;
      IF rem_q > 0 THEN
        IF why IS NULL OR char_length(why) < 3 THEN PERFORM app_private.invalid('reason'); END IF;
        rem_v := tl.dispatched_value - tl.settled_value;
        alloc_lots := NULL;
        new_dl := tl.dispatched_lots;
        IF tl.dispatched_lots IS NOT NULL THEN
          SELECT jsonb_agg(jsonb_build_object('lot', e ->> 'lot', 'qty', (e ->> 'qty')::numeric - (e ->> 'settled')::numeric))
          INTO alloc_lots FROM jsonb_array_elements(tl.dispatched_lots) e WHERE (e ->> 'qty')::numeric > (e ->> 'settled')::numeric;
          SELECT jsonb_agg(jsonb_build_object('lot', e ->> 'lot', 'qty', (e ->> 'qty')::numeric, 'settled', (e ->> 'qty')::numeric))
          INTO new_dl FROM jsonb_array_elements(tl.dispatched_lots) e;
        END IF;
        loss_lines := loss_lines || (jsonb_build_object('warehouse', tr.transit_warehouse_id, 'variant', tl.variant_id, 'qty', -rem_q, 'value', -rem_v)
          || CASE WHEN alloc_lots IS NOT NULL THEN jsonb_build_object('lots', alloc_lots) ELSE '{}' END);
        UPDATE app.stock_transfer_lines t SET lost_qty = t.lost_qty + rem_q, settled_value = t.dispatched_value, lost_reason = why, dispatched_lots = new_dl
        WHERE t.company_id = c AND t.transfer_id = tr.id AND t.line_no = tl.line_no;
      END IF;
    END LOOP;
    IF jsonb_array_length(loss_lines) > 0 THEN
      d_loss := app_private.new_id();
      PERFORM app_private.stock_apply(d_loss, 'loss', false, loss_lines);
      PERFORM app_private.stock_document(d_loss, 'loss', to_branch, p_op, NULL);
    END IF;
  END IF;

  SELECT NOT EXISTS (SELECT 1 FROM app.stock_transfer_lines t WHERE t.company_id = c AND t.transfer_id = tr.id AND t.received_qty + t.lost_qty < t.dispatched_qty) INTO done;
  IF done THEN
    UPDATE app.stock_transfers x SET status = 'received', received_by = app.user_id(), received_at = now(), version = x.version + 1
    WHERE x.company_id = c AND x.id = tr.id;
    IF tr.request_id IS NOT NULL THEN
      UPDATE app.stock_requests sr SET status = 'fulfilled', version = sr.version + 1
      WHERE sr.company_id = c AND sr.id = tr.request_id AND sr.status = 'shipped';
    END IF;
  ELSE
    UPDATE app.stock_transfers x SET version = x.version + 1 WHERE x.company_id = c AND x.id = tr.id;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_transfer_received', tr.id);
  RETURN app_private.res('transfer', tr.id, tr.version + 1);
END $$;

-- قراءة التوفر في الفروع الأخرى بدرجة فقط (بلا كمية ولا تكلفة ولا معرّف مخزن).
CREATE FUNCTION app.list_availability(p_variant uuid, p_register uuid, p_after uuid)
RETURNS TABLE (id uuid, branch_id uuid, branch_name text, level text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  my_branch uuid;
BEGIN
  PERFORM app_private.require_any('stock.availability_others');
  IF p_variant IS NULL OR p_register IS NULL THEN RETURN; END IF;
  IF NOT app_private.can('stock.availability_others', NULL, NULL, p_register) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT r.branch_id INTO my_branch FROM app.pos_registers r WHERE r.company_id = c AND r.id = p_register;
  IF my_branch IS NULL THEN RETURN; END IF;
  RETURN QUERY SELECT br.id, br.id, br.name,
    CASE WHEN avail <= 0 THEN 'none' WHEN avail <= coalesce(st.low_max, 2) THEN 'low' ELSE 'available' END
  FROM app.branches br
  LEFT JOIN app.branch_availability_settings st ON st.company_id = br.company_id AND st.branch_id = br.id
  CROSS JOIN LATERAL (
    SELECT coalesce(sum(sb.on_hand - sb.reserved), 0) AS avail
    FROM app.branch_warehouses bw
    JOIN app.warehouses wh ON wh.company_id = bw.company_id AND wh.id = bw.warehouse_id AND wh.status = 'active'
    LEFT JOIN app.stock_balances sb ON sb.company_id = bw.company_id AND sb.warehouse_id = bw.warehouse_id AND sb.variant_id = p_variant
    WHERE bw.company_id = br.company_id AND bw.branch_id = br.id AND bw.sellable
  ) a
  WHERE br.company_id = c AND br.status = 'active' AND br.id <> my_branch AND coalesce(st.shares, true)
    AND (p_after IS NULL OR br.id > p_after)
  ORDER BY br.id LIMIT 101;
END $$;

-- قراءة قائمة الطلبات (incoming / outgoing).
CREATE FUNCTION app.list_stock_requests(p_box text, p_after uuid)
RETURNS TABLE (id uuid, year smallint, no bigint, kind text, status text, requester_branch_id uuid, supplier_branch_id uuid, answer_by timestamptz, hold_until timestamptz, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT (app_private.can('stock_requests.create') OR app_private.can('stock_requests.respond')
       OR EXISTS (SELECT 1 FROM app.pos_registers r WHERE r.company_id = c AND app_private.can('stock_requests.create', NULL, NULL, r.id))
       OR EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND app_private.can('stock_requests.respond', NULL, w.id))) THEN
    PERFORM app_private.require_any('stock_requests.create');
  END IF;
  RETURN QUERY SELECT sr.id, sr.year, sr.no, sr.kind, sr.status, sr.requester_branch_id, sr.supplier_branch_id, sr.answer_by, sr.hold_until, sr.created_at, sr.version
  FROM app.stock_requests sr
  WHERE sr.company_id = c
    AND (p_after IS NULL OR sr.id > p_after)
    AND ((p_box = 'incoming' AND app_private.can('stock_requests.respond', NULL, sr.supplier_warehouse_id))
      OR (p_box = 'outgoing' AND app_private.can('stock_requests.create', NULL, NULL, sr.requester_register_id))
      OR (p_box IS NULL AND (app_private.can('stock_requests.respond', NULL, sr.supplier_warehouse_id) OR app_private.can('stock_requests.create', NULL, NULL, sr.requester_register_id))))
  ORDER BY sr.id LIMIT 101;
END $$;

-- قراءة طلب واحد: الخصوصية (الاسم الأول وآخر رقمين قبل القبول لفرع المورّد؛ الكامل بعد القبول أو للفرع الطالب).
CREATE FUNCTION app.read_stock_request(p_request uuid)
RETURNS TABLE (id uuid, year smallint, no bigint, kind text, status text, requester_branch_id uuid, supplier_branch_id uuid,
  customer_name text, customer_phone text, reason_code text, note text, answer_by timestamptz, hold_until timestamptz, transfer_id uuid, version integer, lines jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  sr app.stock_requests;
  is_req boolean;
  is_sup boolean;
  full_cu boolean;
BEGIN
  IF NOT (app_private.can('stock_requests.create') OR app_private.can('stock_requests.respond')
       OR EXISTS (SELECT 1 FROM app.pos_registers r WHERE r.company_id = c AND app_private.can('stock_requests.create', NULL, NULL, r.id))
       OR EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND app_private.can('stock_requests.respond', NULL, w.id))) THEN
    PERFORM app_private.require_any('stock_requests.create');
  END IF;
  SELECT * INTO sr FROM app.stock_requests x WHERE x.company_id = c AND x.id = p_request;
  IF sr.id IS NULL THEN RETURN; END IF;
  is_req := app_private.can('stock_requests.create', NULL, NULL, sr.requester_register_id);
  is_sup := app_private.can('stock_requests.respond', NULL, sr.supplier_warehouse_id);
  IF NOT (is_req OR is_sup) THEN RETURN; END IF;
  full_cu := is_req OR sr.status IN ('held', 'shipped', 'fulfilled', 'released');
  RETURN QUERY SELECT sr.id, sr.year, sr.no, sr.kind, sr.status, sr.requester_branch_id, sr.supplier_branch_id,
    CASE WHEN p.id IS NULL THEN NULL WHEN full_cu THEN p.name ELSE split_part(p.name, ' ', 1) END,
    CASE WHEN cu.party_id IS NULL THEN NULL WHEN full_cu THEN cu.phone ELSE repeat('*', greatest(0, char_length(cu.phone) - 2)) || right(cu.phone, 2) END,
    sr.reason_code, sr.note, sr.answer_by, sr.hold_until, sr.transfer_id, sr.version,
    (SELECT jsonb_agg(jsonb_build_object('line', l.line_no, 'variant', l.variant_id, 'qty', l.qty, 'acceptedQty', l.accepted_qty, 'suggestedVariant', l.suggested_variant_id) ORDER BY l.line_no)
     FROM app.stock_request_lines l WHERE l.company_id = c AND l.request_id = sr.id)
  FROM (SELECT 1) d
  LEFT JOIN app.customers cu ON cu.company_id = c AND cu.party_id = sr.customer_id
  LEFT JOIN app.parties p ON p.company_id = c AND p.id = cu.party_id;
END $$;

GRANT EXECUTE ON FUNCTION app.list_availability(uuid, uuid, uuid), app.list_stock_requests(text, uuid), app.read_stock_request(uuid) TO qayd_app;

-- مهمة العامل: إنهاء الطلبات غير المجابة بعد answer_by وتحرير الطلبات المحجوزة بعد hold_until.
ALTER TABLE app.jobs NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.jobs (id, kind, every, next_operation_id) VALUES (app_private.new_id(), 'stock_requests.expire', '1 minute', app_private.new_id());
ALTER TABLE app.jobs FORCE ROW LEVEL SECURITY;

CREATE POLICY ops_read ON app.stock_requests FOR SELECT TO qayd_ops USING (true);
CREATE POLICY ops_update ON app.stock_requests FOR UPDATE TO qayd_ops USING (true) WITH CHECK (true);
GRANT SELECT ON app.stock_requests TO qayd_ops;
GRANT UPDATE (status, version) ON app.stock_requests TO qayd_ops;

SET LOCAL ROLE qayd_ops;
CREATE FUNCTION app.worker_expire_requests() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r record;
  lines jsonb;
  cids uuid[];
  n integer := 0;
BEGIN
  -- 1) طلبات لم يُجَب عليها قبل answer_by ⇒ expired (لا قبول آلي أبداً)
  FOR r IN SELECT x.company_id, x.id FROM app.stock_requests x
    WHERE x.status = 'requested' AND x.answer_by <= now() ORDER BY x.answer_by LIMIT 200 FOR UPDATE SKIP LOCKED LOOP
    n := n + 1;
    UPDATE app.stock_requests x SET status = 'expired', version = x.version + 1 WHERE x.company_id = r.company_id AND x.id = r.id;
  END LOOP;
  -- 2) طلبات محجوزة تجاوزت hold_until ⇒ تحرير claims ثم expired
  FOR r IN SELECT x.company_id, x.id FROM app.stock_requests x
    WHERE x.status = 'held' AND x.hold_until <= now() ORDER BY x.hold_until LIMIT 200 FOR UPDATE SKIP LOCKED LOOP
    n := n + 1;
    SELECT coalesce(jsonb_agg(jsonb_build_object('warehouse', s.warehouse_id, 'variant', s.variant_id)), '[]'),
      coalesce(array_agg(s.id ORDER BY s.id), '{}')
    INTO lines, cids FROM app.stock_claims s WHERE s.company_id = r.company_id AND s.request_id = r.id AND s.open > 0;
    IF array_length(cids, 1) > 0 THEN
      PERFORM app_private.lock_stock(r.company_id, lines, false);
      PERFORM app_private.claims_close(r.company_id, cids);
    END IF;
    UPDATE app.stock_requests x SET status = 'expired', version = x.version + 1 WHERE x.company_id = r.company_id AND x.id = r.id;
  END LOOP;
  RETURN n >= 200;
END $$;
GRANT EXECUTE ON FUNCTION app.worker_expire_requests() TO qayd_worker;
SET LOCAL ROLE qayd_owner;
