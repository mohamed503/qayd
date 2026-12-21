-- R6-8B: أوامر وقراءات 3PL (إعداد ملف 3PL، إنشاء الشحنة بـB2 ومنع السيريال، صرف 3PL، راجع 3PL، وفصل مهام الفقد)
SET LOCAL ROLE qayd_owner;

-- 1. تحديث courier.set_profile لدعم mode = '3pl' وserials_allowed وإنشاء مخزنَي التخزين والفحص تلقائياً ------------------
CREATE OR REPLACE FUNCTION app_private.do_courier_set_profile(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  v_party uuid := nullif(p ->> 'party', '')::uuid;
  v_kind text := coalesce(p ->> 'kind', 'company');
  v_name text := nullif(btrim(coalesce(p ->> 'name', '')), '');
  b uuid := nullif(p ->> 'branch', '')::uuid;
  old app.courier_profiles;
  v_mode text;
  v_serials boolean;
  w uuid;
  w_store uuid;
  w_q3pl uuid;
  v_pname text;
  v_ver integer;
  ph text;
BEGIN
  PERFORM app_private.require('courier.manage');
  IF p ? 'liable' AND jsonb_typeof(p -> 'liable') <> 'boolean' THEN
    PERFORM app_private.invalid('liable');
  END IF;
  IF p ? 'serials_allowed' AND jsonb_typeof(p -> 'serials_allowed') <> 'boolean' THEN
    PERFORM app_private.invalid('serials_allowed');
  END IF;
  IF v_kind NOT IN ('company', 'private') THEN
    PERFORM app_private.invalid('kind');
  END IF;
  IF coalesce(p ->> 'principal', CASE v_kind WHEN 'company' THEN 'courier' ELSE 'store' END) NOT IN ('courier', 'store') THEN
    PERFORM app_private.invalid('principal');
  END IF;
  IF p ? 'mode' AND coalesce(p ->> 'mode', '') NOT IN ('self', '3pl') THEN
    PERFORM app_private.invalid('mode');
  END IF;
  IF v_party IS NULL THEN
    IF v_name IS NULL OR char_length(v_name) > 120 THEN
      PERFORM app_private.invalid('name');
    END IF;
    ph := CASE WHEN nullif(btrim(coalesce(p ->> 'phone', '')), '') IS NOT NULL THEN app_private.norm_phone(p ->> 'phone') END;
    v_party := app_private.new_id();
    INSERT INTO app.parties (company_id, id, kind, name, phone) VALUES (c, v_party, CASE v_kind WHEN 'company' THEN 'organization' ELSE 'person' END, v_name, ph);
    PERFORM app_private.record_company_event(c, u, 'party_created', v_party);
  ELSIF NOT EXISTS (SELECT 1 FROM app.parties x WHERE x.company_id = c AND x.id = v_party AND x.merged_into IS NULL) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT x.name INTO v_pname FROM app.parties x WHERE x.company_id = c AND x.id = v_party;
  INSERT INTO app.party_roles (company_id, party_id, role, created_by) VALUES (c, v_party, 'courier', u)
  ON CONFLICT (company_id, party_id, role) DO UPDATE SET status = 'active' WHERE app.party_roles.status <> 'active';
  SELECT * INTO old FROM app.courier_profiles x WHERE x.company_id = c AND x.party_id = v_party FOR UPDATE;
  v_mode := coalesce(p ->> 'mode', old.fulfillment_mode, 'self');
  v_serials := coalesce((p ->> 'serials_allowed')::boolean, old.serials_allowed, false);
  IF v_mode = '3pl' AND v_kind <> 'company' THEN
    PERFORM app_private.invalid_why('mode', 'THREE_PL_COMPANY_ONLY', NULL);
  END IF;
  IF old.party_id IS NULL THEN
    IF b IS NULL OR NOT EXISTS (SELECT 1 FROM app.branches x WHERE x.company_id = c AND x.id = b AND x.status = 'active') THEN
      PERFORM app_private.invalid('branch');
    END IF;
    w := app_private.new_id();
    INSERT INTO app.warehouses (id, company_id, home_branch_id, name, kind)
    VALUES (w, c, b, left('في الطريق: ' || v_pname, 120), 'transit');
    PERFORM app_private.record_company_event(c, u, 'warehouse_created', w);
    IF v_mode = '3pl' THEN
      w_store := app_private.new_id();
      INSERT INTO app.warehouses (id, company_id, home_branch_id, name, kind)
      VALUES (w_store, c, b, left('مخزون لدى: ' || v_pname, 120), 'sales');
      INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) VALUES (c, b, w_store);
      PERFORM app_private.record_company_event(c, u, 'warehouse_created', w_store);
      w_q3pl := app_private.new_id();
      INSERT INTO app.warehouses (id, company_id, home_branch_id, name, kind)
      VALUES (w_q3pl, c, b, left('فحص راجع: ' || v_pname, 120), 'quarantine');
      PERFORM app_private.record_company_event(c, u, 'warehouse_created', w_q3pl);
    END IF;
    INSERT INTO app.courier_profiles (company_id, party_id, kind, delivery_principal, fulfillment_mode, default_fee, refusal_fee, liable_for_loss,
      branch_id, transit_warehouse_id, storage_warehouse_id, quarantine_3pl_id, serials_allowed, created_by)
    VALUES (c, v_party, v_kind, coalesce(p ->> 'principal', CASE v_kind WHEN 'company' THEN 'courier' ELSE 'store' END), v_mode,
      coalesce(app_private.money_arg(p -> 'fee', 'fee'), 0), coalesce(app_private.money_arg(p -> 'refusal_fee', 'refusal_fee'), 0),
      coalesce((p ->> 'liable')::boolean, false), b, w, w_store, w_q3pl, CASE WHEN v_mode = '3pl' THEN v_serials ELSE false END, u);
    v_ver := 1;
  ELSE
    IF p_expected IS NOT NULL AND old.version <> p_expected THEN
      RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = old.version::text;
    END IF;
    IF old.fulfillment_mode = '3pl' AND v_mode = 'self' THEN
      PERFORM app_private.invalid_why('mode', 'MODE_LOCKED', NULL);
    END IF;
    w_store := old.storage_warehouse_id;
    w_q3pl := old.quarantine_3pl_id;
    IF old.fulfillment_mode = 'self' AND v_mode = '3pl' THEN
      w_store := app_private.new_id();
      INSERT INTO app.warehouses (id, company_id, home_branch_id, name, kind)
      VALUES (w_store, c, old.branch_id, left('مخزون لدى: ' || v_pname, 120), 'sales');
      INSERT INTO app.branch_warehouses (company_id, branch_id, warehouse_id) VALUES (c, old.branch_id, w_store);
      PERFORM app_private.record_company_event(c, u, 'warehouse_created', w_store);
      w_q3pl := app_private.new_id();
      INSERT INTO app.warehouses (id, company_id, home_branch_id, name, kind)
      VALUES (w_q3pl, c, old.branch_id, left('فحص راجع: ' || v_pname, 120), 'quarantine');
      PERFORM app_private.record_company_event(c, u, 'warehouse_created', w_q3pl);
    END IF;
    UPDATE app.courier_profiles x SET kind = v_kind, delivery_principal = coalesce(p ->> 'principal', x.delivery_principal),
      fulfillment_mode = v_mode, storage_warehouse_id = w_store, quarantine_3pl_id = w_q3pl,
      serials_allowed = CASE WHEN v_mode = '3pl' THEN v_serials ELSE false END,
      default_fee = CASE WHEN p ? 'fee' THEN coalesce(app_private.money_arg(p -> 'fee', 'fee'), 0) ELSE x.default_fee END,
      refusal_fee = CASE WHEN p ? 'refusal_fee' THEN coalesce(app_private.money_arg(p -> 'refusal_fee', 'refusal_fee'), 0) ELSE x.refusal_fee END,
      liable_for_loss = coalesce((p ->> 'liable')::boolean, x.liable_for_loss),
      status = coalesce(p ->> 'status', x.status), version = x.version + 1
    WHERE x.company_id = c AND x.party_id = v_party RETURNING x.version INTO v_ver;
  END IF;
  PERFORM app_private.record_company_event(c, u, 'courier_profile_set', v_party);
  RETURN app_private.res('courier_profile', v_party, v_ver);
END $$;

-- 2. تحديث orders.create لاختيار storage_warehouse_id افتراضياً إن غاب warehouse لمندوب 3PL -----------------------------
CREATE OR REPLACE FUNCTION app_private.do_orders_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  b uuid := (p ->> 'branch')::uuid;
  w uuid := nullif(p ->> 'warehouse', '')::uuid;
  cu uuid := nullif(p ->> 'customer', '')::uuid;
  ph text := nullif(btrim(coalesce(p ->> 'phone', '')), '');
  v_name text := nullif(btrim(coalesce(p ->> 'name', '')), '');
  v_new boolean := false;
  v_res jsonb;
  v_id uuid;
  r app.reservations;
  n app.reservations;
BEGIN
  PERFORM app_private.require('reservations.create', b);
  IF w IS NULL AND nullif(p ->> 'courier', '') IS NOT NULL THEN
    SELECT cp.storage_warehouse_id INTO w FROM app.courier_profiles cp
    WHERE cp.company_id = c AND cp.party_id = (p ->> 'courier')::uuid AND cp.fulfillment_mode = '3pl' AND cp.status = 'active';
  END IF;
  IF cu IS NULL THEN
    IF ph IS NULL THEN
      PERFORM app_private.invalid('phone');
    END IF;
    ph := app_private.norm_phone(ph);
    SELECT pa.id INTO cu FROM app.parties pa
    WHERE pa.company_id = c AND pa.phone = ph AND pa.merged_into IS NULL
    ORDER BY EXISTS (SELECT 1 FROM app.customers x WHERE x.company_id = pa.company_id AND x.party_id = pa.id) DESC, pa.created_at, pa.id LIMIT 1;
    IF cu IS NULL THEN
      SELECT x.party_id INTO cu FROM app.customers x JOIN app.parties pa ON pa.company_id = x.company_id AND pa.id = x.party_id
      WHERE x.company_id = c AND x.phone = ph AND pa.merged_into IS NULL ORDER BY x.created_at, x.party_id LIMIT 1;
    END IF;
    IF cu IS NULL THEN
      IF v_name IS NULL OR char_length(v_name) > 120 THEN
        PERFORM app_private.invalid('name');
      END IF;
      PERFORM app_private.require('customers.manage', b);
      cu := app_private.new_id();
      INSERT INTO app.parties (company_id, id, kind, name, phone) VALUES (c, cu, 'person', v_name, ph);
      v_new := true;
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM app.parties pa WHERE pa.company_id = c AND pa.id = cu AND pa.merged_into IS NULL) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.customers x WHERE x.company_id = c AND x.party_id = cu) THEN
    ph := coalesce(ph, (SELECT pa.phone FROM app.parties pa WHERE pa.company_id = c AND pa.id = cu));
    IF ph IS NULL THEN
      PERFORM app_private.invalid('phone');
    END IF;
    INSERT INTO app.customers (company_id, party_id, phone) VALUES (c, cu, ph);
    IF NOT v_new THEN
      PERFORM app_private.record_company_event(c, u, 'customer_created', cu);
    END IF;
  END IF;
  INSERT INTO app.customer_branches (company_id, customer_id, branch_id) VALUES (c, cu, b) ON CONFLICT DO NOTHING;
  IF v_new THEN
    PERFORM app_private.record_company_event(c, u, 'customer_created', cu);
  END IF;

  v_res := app_private.do_reservations_reserve(p_op, jsonb_strip_nulls(jsonb_build_object('branch', b, 'warehouse', w, 'customer', cu,
    'source', coalesce(p ->> 'source', 'whatsapp'), 'lines', p -> 'lines', 'waitlist', p -> 'waitlist')), NULL);
  v_id := (v_res ->> 'id')::uuid;
  SELECT * INTO r FROM app.reservations x WHERE x.company_id = c AND x.id = v_id FOR UPDATE;
  n := app_private.order_fields(p, b, r);
  UPDATE app.reservations x SET fulfillment = n.fulfillment, city_id = n.city_id, area = n.area, street = n.street, landmark = n.landmark,
    phone2 = n.phone2, order_discount = n.order_discount, delivery_fee = n.delivery_fee, fee_payer = n.fee_payer, store_fee_share = n.store_fee_share,
    courier_id = n.courier_id, marketer_id = n.marketer_id, allow_open_package = n.allow_open_package, note = n.note
  WHERE x.company_id = c AND x.id = v_id;
  RETURN v_res || app_private.phone_warnings(ph, cu);
END $$;

-- 3. تحديث shipments.create لملء fulfillment_mode/operator_party_id وتطبيق B2 ومنع السيريال في 3PL ---------------------
CREATE OR REPLACE FUNCTION app_private.do_shipments_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  r app.reservations := app_private.guard_reservation((p ->> 'reservation')::uuid, 'shipments.dispatch');
  pr app.courier_profiles;
  v_id uuid := app_private.new_id();
  y integer := extract(year FROM app_private.op_date(p_op))::integer;
  v_lines jsonb := '[]';
  x jsonb;
  l app.reservation_lines;
  q numeric;
  i integer := 0;
  v_first boolean;
  v_goods numeric;
  v_fee numeric := 0;
  v_store numeric := 0;
BEGIN
  PERFORM app_private.require('shipments.dispatch', r.branch_id);
  IF r.fulfillment <> 'courier' THEN
    PERFORM app_private.invalid_why('reservation', 'NOT_DELIVERY', NULL);
  END IF;
  IF r.hold_status <> 'confirmed' OR r.stage NOT IN ('reserved', 'packing', 'out', 'returning') THEN
    RAISE EXCEPTION 'order not confirmed' USING ERRCODE = 'QDSTA', DETAIL = 'ORDER_NOT_CONFIRMED';
  END IF;
  SELECT * INTO pr FROM app.courier_profiles x WHERE x.company_id = c AND x.party_id = coalesce(nullif(p ->> 'courier', '')::uuid, r.courier_id) AND x.status = 'active';
  IF pr.party_id IS NULL THEN
    PERFORM app_private.invalid('courier');
  END IF;
  IF pr.fulfillment_mode = '3pl' AND r.warehouse_id IS DISTINCT FROM pr.storage_warehouse_id THEN
    RAISE EXCEPTION 'order warehouse must match 3pl storage warehouse' USING ERRCODE = 'QDSTA', DETAIL = 'THREE_PL_WAREHOUSE_MISMATCH';
  END IF;
  IF p -> 'lines' IS NULL OR p -> 'lines' = 'null'::jsonb THEN
    FOR l IN SELECT * FROM app.reservation_lines y2 WHERE y2.company_id = c AND y2.reservation_id = r.id ORDER BY y2.line_no LOOP
      q := app_private.order_line_unshipped(r.id, l.line_no);
      IF q > 0 THEN
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('line', l.line_no, 'qty', q));
      END IF;
    END LOOP;
  ELSE
    IF jsonb_typeof(p -> 'lines') <> 'array' THEN
      PERFORM app_private.invalid('lines');
    END IF;
    FOR x IN SELECT jsonb_array_elements(p -> 'lines') LOOP
      IF jsonb_typeof(x) <> 'object' OR (x - '{line,qty}'::text[]) <> '{}'::jsonb OR jsonb_typeof(x -> 'line') <> 'number' THEN
        PERFORM app_private.invalid('lines');
      END IF;
      q := app_private.qty_arg(x -> 'qty', false);
      IF q > coalesce(app_private.order_line_unshipped(r.id, (x ->> 'line')::smallint), 0) THEN
        RAISE EXCEPTION 'more than ordered' USING ERRCODE = 'QDSTA', DETAIL = 'SHIPMENT_QTY_EXCEEDED';
      END IF;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('line', (x ->> 'line')::integer, 'qty', q));
    END LOOP;
  END IF;
  IF jsonb_array_length(v_lines) = 0 THEN
    PERFORM app_private.invalid_why('lines', 'NO_LINES', NULL);
  END IF;
  IF (SELECT count(DISTINCT e ->> 'line') FROM jsonb_array_elements(v_lines) e) <> jsonb_array_length(v_lines) THEN
    PERFORM app_private.invalid('lines');
  END IF;
  IF pr.fulfillment_mode = '3pl' AND NOT pr.serials_allowed THEN
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_lines) e
        JOIN app.reservation_lines rl ON rl.company_id = c AND rl.reservation_id = r.id AND rl.line_no = (e ->> 'line')::smallint
        JOIN app.product_variants pv ON pv.company_id = c AND pv.id = rl.variant_id
        JOIN app.products pp ON pp.company_id = c AND pp.id = pv.product_id
        WHERE pp.track_serial) THEN
      RAISE EXCEPTION 'serial items are not allowed for this 3pl courier' USING ERRCODE = 'QDSTA', DETAIL = 'SERIAL_NOT_ALLOWED_3PL';
    END IF;
  END IF;
  v_first := NOT EXISTS (SELECT 1 FROM app.shipments s WHERE s.company_id = c AND s.reservation_id = r.id AND s.result IS DISTINCT FROM 'cancelled');
  IF v_first THEN
    IF pr.delivery_principal = 'store' THEN
      v_fee := CASE r.fee_payer WHEN 'customer' THEN r.delivery_fee WHEN 'split' THEN r.delivery_fee - r.store_fee_share ELSE 0 END;
    END IF;
    v_store := CASE r.fee_payer WHEN 'store' THEN r.delivery_fee WHEN 'split' THEN r.store_fee_share ELSE 0 END;
  END IF;
  SELECT coalesce(sum(round((e ->> 'qty')::numeric * coalesce(rl.unit_price, 0), 3)), 0) INTO v_goods
  FROM jsonb_array_elements(v_lines) e JOIN app.reservation_lines rl ON rl.company_id = c AND rl.reservation_id = r.id AND rl.line_no = (e ->> 'line')::smallint;
  INSERT INTO app.shipments (company_id, id, reservation_id, branch_id, year, no, fulfillment_mode, operator_party_id, courier_id, warehouse_id, transit_warehouse_id,
    cod_amount, declared_value, delivery_fee, store_fee, allow_open_package, external_ref, waybill_no, carrier_data, created_by)
  VALUES (c, v_id, r.id, r.branch_id, y, app_private.next_document_no(r.branch_id, 'shipment', y),
    pr.fulfillment_mode, CASE WHEN pr.fulfillment_mode = '3pl' THEN pr.party_id END,
    pr.party_id, r.warehouse_id, pr.transit_warehouse_id,
    greatest(0, v_goods - CASE WHEN v_first THEN r.order_discount ELSE 0 END + v_fee - r.deposit_balance),
    coalesce(app_private.money_arg(p -> 'declared', 'declared'), v_goods), v_fee, v_store, r.allow_open_package,
    nullif(btrim(p ->> 'external_ref'), ''), nullif(btrim(p ->> 'waybill'), ''), CASE WHEN jsonb_typeof(p -> 'carrier_data') = 'object' THEN p -> 'carrier_data' END, u);
  FOR x IN SELECT jsonb_array_elements(v_lines) LOOP
    i := i + 1;
    INSERT INTO app.shipment_lines (company_id, shipment_id, line_no, reservation_id, order_line_no, variant_id, qty, unit_price)
    SELECT c, v_id, i, r.id, rl.line_no, rl.variant_id, (x ->> 'qty')::numeric, coalesce(rl.unit_price, 0)
    FROM app.reservation_lines rl WHERE rl.company_id = c AND rl.reservation_id = r.id AND rl.line_no = (x ->> 'line')::smallint;
  END LOOP;
  IF r.courier_id IS DISTINCT FROM pr.party_id THEN
    UPDATE app.reservations x SET courier_id = pr.party_id WHERE x.company_id = c AND x.id = r.id;
  END IF;
  PERFORM app_private.reservation_event(c, r.id, 'packing', u, NULL);
  PERFORM app_private.order_refresh(p_op, r.id);
  PERFORM app_private.record_company_event(c, u, 'shipment_created', v_id);
  RETURN app_private.res('shipment', v_id, 1);
END $$;

-- 4. منع التجهيز اليدوي وكشف التسليم الورقي لشحنات 3PL (تُصرف بأمر shipments.dispatch_tpl) -------------------------------
CREATE OR REPLACE FUNCTION app_private.do_shipments_pack(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.shipments := app_private.shipment_guard(p ->> 'shipment', 'shipments.pack');
  x jsonb;
  v_code text;
  v_var uuid;
  v_unit uuid;
  v_n numeric;
  l app.shipment_lines;
  v_serial boolean;
BEGIN
  IF s.fulfillment_mode = '3pl' THEN
    RAISE EXCEPTION '3pl shipment uses dispatch_3pl' USING ERRCODE = 'QDSTA', DETAIL = 'USE_3PL_DISPATCH';
  END IF;
  IF s.status NOT IN ('created', 'packed') THEN
    RAISE EXCEPTION 'shipment is with the courier' USING ERRCODE = 'QDSTA', DETAIL = 'SHIPMENT_OUT';
  END IF;
  IF jsonb_typeof(p -> 'scans') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'scans') = 0 OR jsonb_array_length(p -> 'scans') > 500 THEN
    PERFORM app_private.invalid('scans');
  END IF;
  FOR x IN SELECT jsonb_array_elements(p -> 'scans') LOOP
    IF jsonb_typeof(x) <> 'string' OR char_length(x #>> '{}') NOT BETWEEN 1 AND 64 THEN
      PERFORM app_private.invalid('scans');
    END IF;
    v_code := x #>> '{}';
    v_var := NULL;
    v_unit := NULL;
    v_n := 1;
    SELECT b.variant_id, coalesce(vu.factor, 1) INTO v_var, v_n FROM app.variant_barcodes b
    LEFT JOIN app.variant_units vu ON vu.company_id = b.company_id AND vu.variant_id = b.variant_id AND vu.id = b.unit_id
    WHERE b.company_id = c AND b.barcode = app_private.norm_code(v_code);
    IF v_var IS NULL THEN
      SELECT su.id, su.variant_id INTO v_unit, v_var FROM app.serial_identifiers si JOIN app.serial_units su ON su.company_id = si.company_id AND su.id = si.unit_id
      WHERE si.company_id = c AND si.value = app_private.norm_serial(v_code) AND su.disposition = 'stock' AND su.warehouse_id = s.warehouse_id;
      v_n := 1;
    END IF;
    IF v_var IS NULL THEN
      RAISE EXCEPTION 'unknown scan' USING ERRCODE = 'QDSTA', DETAIL = 'SCAN_UNKNOWN';
    END IF;
    SELECT * INTO l FROM app.shipment_lines y WHERE y.company_id = c AND y.shipment_id = s.id AND y.variant_id = v_var ORDER BY y.line_no LIMIT 1;
    IF l.line_no IS NULL THEN
      RAISE EXCEPTION 'item not in this order' USING ERRCODE = 'QDSTA', DETAIL = 'SCAN_NOT_IN_ORDER';
    END IF;
    SELECT pp.track_serial INTO v_serial FROM app.product_variants pv JOIN app.products pp ON pp.company_id = pv.company_id AND pp.id = pv.product_id
    WHERE pv.company_id = c AND pv.id = v_var;
    IF v_serial AND v_unit IS NULL THEN
      RAISE EXCEPTION 'scan the unit serial' USING ERRCODE = 'QDSTA', DETAIL = 'SERIAL_REQUIRED';
    END IF;
    IF v_unit IS NOT NULL AND l.serials ? v_unit::text THEN
      RAISE EXCEPTION 'unit already packed' USING ERRCODE = 'QDSTA', DETAIL = 'SCAN_EXCEEDS';
    END IF;
    IF l.packed + v_n > l.qty THEN
      RAISE EXCEPTION 'more than ordered' USING ERRCODE = 'QDSTA', DETAIL = 'SCAN_EXCEEDS';
    END IF;
    UPDATE app.shipment_lines y SET packed = y.packed + v_n,
      serials = CASE WHEN v_unit IS NOT NULL THEN y.serials || jsonb_build_array(v_unit) ELSE y.serials END
    WHERE y.company_id = c AND y.shipment_id = s.id AND y.line_no = l.line_no;
  END LOOP;
  UPDATE app.shipments x SET status = CASE WHEN NOT EXISTS (SELECT 1 FROM app.shipment_lines y WHERE y.company_id = c AND y.shipment_id = s.id AND y.packed < y.qty)
    THEN 'packed' ELSE 'created' END, version = x.version + 1 WHERE x.company_id = c AND x.id = s.id;
  IF (SELECT x.status FROM app.shipments x WHERE x.company_id = c AND x.id = s.id) = 'packed' THEN
    PERFORM app_private.reservation_event(c, s.reservation_id, 'packed', app.user_id(), NULL);
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'shipment_packed', s.id);
  RETURN app_private.res('shipment', s.id, s.version + 1);
END $$;

CREATE OR REPLACE FUNCTION app_private.do_shipments_handover(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  pr app.courier_profiles;
  v_ids uuid[];
  s app.shipments;
  l app.shipment_lines;
  v_branch uuid;
  v_doc uuid := app_private.new_id();
  v_man uuid := app_private.new_id();
  y integer := extract(year FROM app_private.op_date(p_op))::integer;
  v_lock jsonb := '[]';
  v_mv jsonb;
  v_ln integer := 0;
  v_cost numeric := 0;
  v_cod numeric := 0;
  v_decl numeric := 0;
  cl record;
  v_rem numeric;
BEGIN
  IF jsonb_typeof(p -> 'shipments') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'shipments') = 0 OR jsonb_array_length(p -> 'shipments') > 200 THEN
    PERFORM app_private.invalid('shipments');
  END IF;
  SELECT array_agg(DISTINCT (e #>> '{}')::uuid ORDER BY (e #>> '{}')::uuid) INTO v_ids FROM jsonb_array_elements(p -> 'shipments') e;
  IF array_length(v_ids, 1) <> jsonb_array_length(p -> 'shipments') THEN
    PERFORM app_private.invalid('shipments');
  END IF;
  SELECT * INTO pr FROM app.courier_profiles x WHERE x.company_id = c AND x.party_id = (p ->> 'courier')::uuid AND x.status = 'active';
  IF pr.party_id IS NULL THEN
    PERFORM app_private.invalid('courier');
  END IF;
  FOR s IN SELECT * FROM app.shipments x WHERE x.company_id = c AND x.id = ANY (v_ids) ORDER BY x.id FOR UPDATE LOOP
    IF v_branch IS NULL THEN
      v_branch := s.branch_id;
      PERFORM app_private.require('shipments.dispatch', v_branch);
    END IF;
    IF s.branch_id <> v_branch OR s.courier_id <> pr.party_id THEN
      PERFORM app_private.invalid('shipments');
    END IF;
    IF s.fulfillment_mode = '3pl' THEN
      RAISE EXCEPTION '3pl shipment uses dispatch_3pl' USING ERRCODE = 'QDSTA', DETAIL = 'USE_3PL_DISPATCH';
    END IF;
    IF s.status <> 'packed' THEN
      RAISE EXCEPTION 'shipment not packed' USING ERRCODE = 'QDSTA', DETAIL = 'SHIPMENT_NOT_PACKED';
    END IF;
    v_cod := v_cod + s.cod_amount;
    v_decl := v_decl + s.declared_value;
    SELECT v_lock || coalesce(jsonb_agg(jsonb_build_object('warehouse', s.warehouse_id, 'variant', y2.variant_id)), '[]') INTO v_lock
    FROM app.shipment_lines y2 WHERE y2.company_id = c AND y2.shipment_id = s.id;
  END LOOP;
  IF (SELECT count(*) FROM app.shipments x WHERE x.company_id = c AND x.id = ANY (v_ids)) <> array_length(v_ids, 1) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.lock_stock(c, v_lock || (SELECT jsonb_agg(jsonb_build_object('warehouse', pr.transit_warehouse_id, 'variant', e ->> 'variant')) FROM jsonb_array_elements(v_lock) e));

  FOR s IN SELECT * FROM app.shipments x WHERE x.company_id = c AND x.id = ANY (v_ids) ORDER BY x.id LOOP
    FOR l IN SELECT * FROM app.shipment_lines y2 WHERE y2.company_id = c AND y2.shipment_id = s.id AND y2.packed > 0 ORDER BY y2.line_no LOOP
      SELECT sc.id, sc.open INTO cl FROM app.stock_claims sc WHERE sc.company_id = c AND sc.reservation_id = l.reservation_id AND sc.line_no = l.order_line_no AND sc.open > 0;
      IF cl.id IS NULL OR cl.open < l.packed THEN
        RAISE EXCEPTION 'not reserved' USING ERRCODE = 'QDSTA', DETAIL = 'NOT_AVAILABLE';
      END IF;
      PERFORM app_private.claims_consume(c, ARRAY[cl.id]);
      v_rem := cl.open - l.packed;
      IF v_rem > 0 THEN
        PERFORM app_private.claims_add(c, 'reservation', l.reservation_id, NULL, NULL,
          jsonb_build_array(jsonb_build_object('warehouse', s.warehouse_id, 'variant', l.variant_id, 'qty', v_rem, 'line', l.order_line_no)), true);
      END IF;
      v_mv := app_private.stock_move_line(v_doc, 'handover', v_ln + 1, s.warehouse_id, s.transit_warehouse_id, l.variant_id, l.packed, l.serials, NULL);
      v_ln := v_ln + 2;
      v_cost := v_cost + (v_mv ->> 'value')::numeric;
      UPDATE app.shipment_lines y2 SET cost = (v_mv ->> 'value')::numeric, lots = v_mv -> 'lots'
      WHERE y2.company_id = c AND y2.shipment_id = s.id AND y2.line_no = l.line_no;
    END LOOP;
  END LOOP;
  PERFORM app_private.stock_document(v_doc, 'handover', v_branch, p_op, NULL);
  INSERT INTO app.courier_manifests (company_id, id, branch_id, year, no, courier_id, shipments, cod_total, declared_total, cost_total, stock_document_id, created_by, operation_id)
  VALUES (c, v_man, v_branch, y, app_private.next_document_no(v_branch, 'courier_manifest', y), pr.party_id, array_length(v_ids, 1), v_cod, v_decl, v_cost, v_doc, u, p_op);
  FOR s IN SELECT * FROM app.shipments x WHERE x.company_id = c AND x.id = ANY (v_ids) ORDER BY x.id LOOP
    UPDATE app.shipments x SET status = 'out', manifest_id = v_man, handover_document_id = v_doc, dispatched_by = u, version = x.version + 1
    WHERE x.company_id = c AND x.id = s.id;
    PERFORM app_private.reservation_event(c, s.reservation_id, 'dispatched', u, NULL);
    PERFORM app_private.order_refresh(p_op, s.reservation_id);
  END LOOP;
  PERFORM app_private.record_company_event(c, u, 'courier_manifest_issued', v_man);
  RETURN app_private.res('courier_manifest', v_man, 1);
END $$;

-- 5. B1: أمر صرف شحنة 3PL (shipments.dispatch_tpl): من storage_warehouse_id إلى transit_warehouse_id مباشرة بلا كشف ورقي --
CREATE FUNCTION app_private.do_shipments_dispatch_tpl(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  s app.shipments := app_private.shipment_guard(p ->> 'shipment', 'shipments.dispatch');
  pr app.courier_profiles;
  l app.shipment_lines;
  v_doc uuid := app_private.new_id();
  v_mv jsonb;
  v_ln integer := 0;
  cl record;
  v_rem numeric;
  v_serial boolean;
  v_units jsonb;
  v_line_in jsonb;
  v_smap jsonb := '{}';
  v_waybill text := nullif(btrim(coalesce(p ->> 'waybill', '')), '');
  v_ext text := nullif(btrim(coalesce(p ->> 'external_ref', '')), '');
  v_cd jsonb := CASE WHEN jsonb_typeof(p -> 'carrier_data') = 'object' THEN p -> 'carrier_data' END;
BEGIN
  IF s.fulfillment_mode <> '3pl' THEN
    RAISE EXCEPTION 'not a 3pl shipment' USING ERRCODE = 'QDSTA', DETAIL = 'NOT_3PL_SHIPMENT';
  END IF;
  IF s.status <> 'created' THEN
    RAISE EXCEPTION 'shipment already dispatched' USING ERRCODE = 'QDSTA', DETAIL = 'SHIPMENT_OUT';
  END IF;
  SELECT * INTO pr FROM app.courier_profiles x WHERE x.company_id = c AND x.party_id = s.courier_id AND x.status = 'active';
  IF pr.party_id IS NULL THEN
    PERFORM app_private.invalid('courier');
  END IF;
  IF jsonb_typeof(p -> 'lines') = 'array' THEN
    FOR v_line_in IN SELECT jsonb_array_elements(p -> 'lines') LOOP
      IF jsonb_typeof(v_line_in) <> 'object' OR jsonb_typeof(v_line_in -> 'line') <> 'number' OR jsonb_typeof(v_line_in -> 'serials') <> 'array' THEN
        PERFORM app_private.invalid('lines');
      END IF;
      v_smap := jsonb_set(v_smap, ARRAY[(v_line_in ->> 'line')], v_line_in -> 'serials');
    END LOOP;
  END IF;
  PERFORM app_private.lock_stock(c, (SELECT jsonb_agg(z) FROM (
    SELECT jsonb_build_object('warehouse', w, 'variant', y.variant_id) z
    FROM app.shipment_lines y, unnest(ARRAY[s.warehouse_id, s.transit_warehouse_id]) w
    WHERE y.company_id = c AND y.shipment_id = s.id) zz));

  FOR l IN SELECT * FROM app.shipment_lines y WHERE y.company_id = c AND y.shipment_id = s.id ORDER BY y.line_no LOOP
    SELECT pp.track_serial INTO v_serial FROM app.product_variants pv JOIN app.products pp ON pp.company_id = pv.company_id AND pp.id = pv.product_id
    WHERE pv.company_id = c AND pv.id = l.variant_id;
    v_units := '[]';
    IF v_serial THEN
      IF NOT pr.serials_allowed THEN
        RAISE EXCEPTION 'serial items are not allowed for this 3pl courier' USING ERRCODE = 'QDSTA', DETAIL = 'SERIAL_NOT_ALLOWED_3PL';
      END IF;
      IF v_smap ? l.line_no::text THEN
        SELECT coalesce(jsonb_agg(su.id ORDER BY su.id), '[]') INTO v_units FROM app.serial_units su
        WHERE su.company_id = c AND su.variant_id = l.variant_id AND su.disposition = 'stock' AND su.warehouse_id = s.warehouse_id
          AND su.id::text IN (SELECT jsonb_array_elements_text(v_smap -> l.line_no::text));
      END IF;
      IF jsonb_array_length(v_units) <> l.qty THEN
        RAISE EXCEPTION 'serial units required' USING ERRCODE = 'QDSTA', DETAIL = 'SERIAL_REQUIRED';
      END IF;
    END IF;
    SELECT sc.id, sc.open INTO cl FROM app.stock_claims sc WHERE sc.company_id = c AND sc.reservation_id = l.reservation_id AND sc.line_no = l.order_line_no AND sc.open > 0;
    IF cl.id IS NULL OR cl.open < l.qty THEN
      RAISE EXCEPTION 'not reserved' USING ERRCODE = 'QDSTA', DETAIL = 'NOT_AVAILABLE';
    END IF;
    PERFORM app_private.claims_consume(c, ARRAY[cl.id]);
    v_rem := cl.open - l.qty;
    IF v_rem > 0 THEN
      PERFORM app_private.claims_add(c, 'reservation', l.reservation_id, NULL, NULL,
        jsonb_build_array(jsonb_build_object('warehouse', s.warehouse_id, 'variant', l.variant_id, 'qty', v_rem, 'line', l.order_line_no)), true);
    END IF;
    v_mv := app_private.stock_move_line(v_doc, 'handover', v_ln + 1, s.warehouse_id, s.transit_warehouse_id, l.variant_id, l.qty, v_units, NULL);
    v_ln := v_ln + 2;
    UPDATE app.shipment_lines y2 SET packed = l.qty, serials = v_units, cost = (v_mv ->> 'value')::numeric, lots = v_mv -> 'lots'
    WHERE y2.company_id = c AND y2.shipment_id = s.id AND y2.line_no = l.line_no;
  END LOOP;
  PERFORM app_private.stock_document(v_doc, 'handover', s.branch_id, p_op, NULL);
  UPDATE app.shipments x SET status = 'out', handover_document_id = v_doc, dispatched_by = u,
    waybill_no = coalesce(v_waybill, x.waybill_no),
    external_ref = coalesce(v_ext, x.external_ref),
    carrier_data = CASE WHEN v_cd IS NOT NULL THEN coalesce(x.carrier_data, '{}'::jsonb) || v_cd ELSE x.carrier_data END,
    version = x.version + 1
  WHERE x.company_id = c AND x.id = s.id;
  PERFORM app_private.reservation_event(c, s.reservation_id, 'dispatched', u, NULL);
  PERFORM app_private.order_refresh(p_op, s.reservation_id);
  PERFORM app_private.record_company_event(c, u, 'shipment_dispatched_tpl', s.id);
  RETURN app_private.res('shipment', s.id, s.version + 1);
END $$;

-- 6. تحديث shipments.receive_return لتوجيه راجع 3PL إلى quarantine_3pl_id لا إلى مخزن فحص المحل -------------------------
CREATE OR REPLACE FUNCTION app_private.do_shipments_receive_return(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s0 app.shipments;
  s app.shipments;
  q uuid;
  v_pick jsonb;
  x jsonb;
  l app.shipment_lines;
  v_doc uuid := app_private.new_id();
  v_mv jsonb;
  v_ln integer := 0;
  v_units jsonb;
  v_lots jsonb;
  v_code text;
  v_var uuid;
  v_unit uuid;
  v_map jsonb := '{}';
BEGIN
  SELECT * INTO s0 FROM app.shipments x0 WHERE x0.company_id = c AND x0.id = nullif(p ->> 'shipment', '')::uuid;
  IF s0.id IS NULL THEN
    PERFORM app_private.require_any('shipments.receive_return');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF s0.fulfillment_mode = '3pl' THEN
    SELECT cp.quarantine_3pl_id INTO q FROM app.courier_profiles cp WHERE cp.company_id = c AND cp.party_id = s0.courier_id;
  ELSE
    q := app_private.branch_quarantine(c, s0.branch_id);
  END IF;
  s := app_private.shipment_guard(p ->> 'shipment', 'shipments.receive_return', q);
  IF s.status NOT IN ('out', 'returning') THEN
    RAISE EXCEPTION 'shipment not with the courier' USING ERRCODE = 'QDSTA', DETAIL = 'SHIPMENT_NOT_OUT';
  END IF;
  IF jsonb_typeof(p -> 'scans') = 'array' THEN
    FOR x IN SELECT jsonb_array_elements(p -> 'scans') LOOP
      v_code := x #>> '{}';
      v_var := NULL;
      v_unit := NULL;
      SELECT b.variant_id INTO v_var FROM app.variant_barcodes b WHERE b.company_id = c AND b.barcode = app_private.norm_code(v_code);
      IF v_var IS NULL THEN
        SELECT su.id, su.variant_id INTO v_unit, v_var FROM app.serial_identifiers si JOIN app.serial_units su ON su.company_id = si.company_id AND su.id = si.unit_id
        WHERE si.company_id = c AND si.value = app_private.norm_serial(v_code) AND su.disposition = 'stock' AND su.warehouse_id = s.transit_warehouse_id;
      END IF;
      SELECT * INTO l FROM app.shipment_lines y WHERE y.company_id = c AND y.shipment_id = s.id AND y.variant_id = v_var ORDER BY y.line_no LIMIT 1;
      IF v_var IS NULL OR l.line_no IS NULL THEN
        RAISE EXCEPTION 'item not in this shipment' USING ERRCODE = 'QDSTA', DETAIL = 'SCAN_NOT_IN_ORDER';
      END IF;
      v_map := jsonb_set(v_map, ARRAY[l.line_no::text], jsonb_build_object('line', l.line_no, 'qty', coalesce((v_map -> l.line_no::text ->> 'qty')::numeric, 0) + 1,
        'serials', coalesce(v_map -> l.line_no::text -> 'serials', '[]') || CASE WHEN v_unit IS NOT NULL THEN jsonb_build_array(v_unit) ELSE '[]' END));
    END LOOP;
    SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('line', (e.value ->> 'line')::integer, 'qty', e.value -> 'qty',
      'serials', CASE WHEN jsonb_array_length(e.value -> 'serials') > 0 THEN e.value -> 'serials' END))) INTO v_pick FROM jsonb_each(v_map) e;
    v_pick := app_private.shipment_pick(s.id, v_pick);
  ELSE
    v_pick := app_private.shipment_pick(s.id, p -> 'lines');
  END IF;
  IF jsonb_array_length(v_pick) = 0 THEN
    PERFORM app_private.invalid_why('lines', 'NO_LINES', NULL);
  END IF;
  PERFORM app_private.lock_stock(c, (SELECT jsonb_agg(z) FROM (
    SELECT jsonb_build_object('warehouse', w, 'variant', y.variant_id) z FROM app.shipment_lines y, unnest(ARRAY[s.transit_warehouse_id, q]) w
    WHERE y.company_id = c AND y.shipment_id = s.id) zz));
  FOR x IN SELECT jsonb_array_elements(v_pick) LOOP
    SELECT * INTO l FROM app.shipment_lines y WHERE y.company_id = c AND y.shipment_id = s.id AND y.line_no = (x ->> 'line')::smallint;
    v_units := '[]';
    v_lots := NULL;
    IF jsonb_array_length(l.serials) > 0 THEN
      IF jsonb_typeof(x -> 'serials') = 'array' THEN
        SELECT coalesce(jsonb_agg(su.id ORDER BY su.id), '[]') INTO v_units FROM app.serial_units su
        WHERE su.company_id = c AND l.serials ? su.id::text AND su.disposition = 'stock' AND su.warehouse_id = s.transit_warehouse_id
          AND su.id::text IN (SELECT jsonb_array_elements_text(x -> 'serials'));
      ELSE
        v_units := app_private.shipment_units(l, s.transit_warehouse_id, (x ->> 'qty')::numeric::integer);
      END IF;
      IF jsonb_array_length(v_units) <> (x ->> 'qty')::numeric THEN
        PERFORM app_private.invalid_why('lines', 'SERIALS', l.line_no);
      END IF;
    ELSIF jsonb_array_length(l.lots) > 0 THEN
      v_lots := app_private.shipment_lots(l, s.transit_warehouse_id, (x ->> 'qty')::numeric);
    END IF;
    v_mv := app_private.stock_move_line(v_doc, 'courier_return', v_ln + 1, s.transit_warehouse_id, q, l.variant_id, (x ->> 'qty')::numeric, v_units, v_lots);
    v_ln := v_ln + 2;
    UPDATE app.shipment_lines y SET received = y.received + (x ->> 'qty')::numeric WHERE y.company_id = c AND y.shipment_id = s.id AND y.line_no = l.line_no;
  END LOOP;
  PERFORM app_private.stock_document(v_doc, 'courier_return', s.branch_id, p_op, NULL);
  UPDATE app.shipments x SET quarantine_id = q, return_document_id = v_doc, status = 'returning', version = x.version + 1 WHERE x.company_id = c AND x.id = s.id;
  PERFORM app_private.shipment_refresh(s.id);
  PERFORM app_private.reservation_event(c, s.reservation_id, 'return_received', app.user_id(), NULL);
  PERFORM app_private.order_refresh(p_op, s.reservation_id);
  PERFORM app_private.record_company_event(c, app.user_id(), 'shipment_return_received', s.id);
  RETURN app_private.res('shipment', s.id, s.version + 1);
END $$;

-- 7. تحديث shipments.report_loss لحفظ فصل المهام عبر dispatched_by عند غياب manifest_id في شحنات 3PL ----------------------
CREATE OR REPLACE FUNCTION app_private.do_shipments_report_loss(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.shipments := app_private.shipment_guard(p ->> 'shipment', 'shipments.report_loss');
  pr app.courier_profiles;
  v_reason text := nullif(btrim(coalesce(p ->> 'reason', '')), '');
  v_pick jsonb := app_private.shipment_pick(s.id, p -> 'lines');
  x jsonb;
  l app.shipment_lines;
  v_doc uuid := app_private.new_id();
  v_out jsonb;
  v_cost numeric := 0;
  v_units jsonb;
  v_lots jsonb;
  v_liable boolean;
  v_entry uuid;
  i integer := 0;
BEGIN
  IF p ? 'acknowledged' AND jsonb_typeof(p -> 'acknowledged') <> 'boolean' THEN
    PERFORM app_private.invalid('acknowledged');
  END IF;
  IF s.status NOT IN ('out', 'returning') THEN
    RAISE EXCEPTION 'shipment not with the courier' USING ERRCODE = 'QDSTA', DETAIL = 'SHIPMENT_NOT_OUT';
  END IF;
  IF v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  IF jsonb_array_length(v_pick) = 0 THEN
    PERFORM app_private.invalid_why('lines', 'NO_LINES', NULL);
  END IF;
  PERFORM app_private.sod_check_document('shipments.report_loss', 'shipments.dispatch',
    coalesce((SELECT m.created_by FROM app.courier_manifests m WHERE m.company_id = c AND m.id = s.manifest_id), s.dispatched_by), v_reason);
  SELECT * INTO pr FROM app.courier_profiles x WHERE x.company_id = c AND x.party_id = s.courier_id;
  v_liable := pr.liable_for_loss OR coalesce((p ->> 'acknowledged')::boolean, false);
  PERFORM app_private.lock_stock(c, (SELECT jsonb_agg(jsonb_build_object('warehouse', s.transit_warehouse_id, 'variant', y.variant_id))
    FROM app.shipment_lines y WHERE y.company_id = c AND y.shipment_id = s.id));
  FOR x IN SELECT jsonb_array_elements(v_pick) LOOP
    i := i + 1;
    SELECT * INTO l FROM app.shipment_lines y WHERE y.company_id = c AND y.shipment_id = s.id AND y.line_no = (x ->> 'line')::smallint;
    v_units := CASE WHEN jsonb_array_length(l.serials) > 0 THEN app_private.shipment_units(l, s.transit_warehouse_id, (x ->> 'qty')::numeric::integer) END;
    v_lots := CASE WHEN jsonb_array_length(l.lots) > 0 THEN app_private.shipment_lots(l, s.transit_warehouse_id, (x ->> 'qty')::numeric) END;
    v_out := app_private.stock_apply(v_doc, 'courier_loss', false, jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('line', i,
      'warehouse', s.transit_warehouse_id, 'variant', l.variant_id, 'qty', -(x ->> 'qty')::numeric, 'serials', v_units, 'lots', v_lots))));
    v_cost := v_cost - (v_out -> 0 ->> 'value')::numeric;
    UPDATE app.shipment_lines y SET lost = y.lost + (x ->> 'qty')::numeric WHERE y.company_id = c AND y.shipment_id = s.id AND y.line_no = l.line_no;
  END LOOP;
  PERFORM app_private.stock_document(v_doc, 'courier_loss', s.branch_id, p_op, NULL);
  v_entry := app_private.ledger_post(p_op, CASE WHEN v_liable THEN 'courier_loss_claim' ELSE 'courier_loss_expense' END, 'shipment', s.id,
    app_private.op_date(p_op), s.branch_id, jsonb_build_object('amount', v_cost), '{}',
    app_private.subledger_context(NULL, NULL, s.courier_id) || jsonb_build_object(
      'warehouses', jsonb_build_object('inventory_transit', s.transit_warehouse_id),
      'description', 'فقد الشحنة ' || app_private.document_number(s.branch_id, 'shipment', s.year, s.no)));
  UPDATE app.shipments x SET loss_entry_id = v_entry, status = CASE WHEN x.status = 'out' THEN 'returning' ELSE x.status END, version = x.version + 1
  WHERE x.company_id = c AND x.id = s.id;
  PERFORM app_private.shipment_refresh(s.id);
  PERFORM app_private.reservation_event(c, s.reservation_id, 'lost', app.user_id(), v_reason);
  PERFORM app_private.order_refresh(p_op, s.reservation_id);
  PERFORM app_private.record_company_event(c, app.user_id(), 'shipment_loss_reported', s.id);
  RETURN app_private.res('shipment', s.id, s.version + 1);
END $$;

-- 8. تحديث القراءات لعرض وضع 3PL ومخازن التخزين والفحص ------------------------------------------------------------------
DROP FUNCTION app.list_couriers();
CREATE FUNCTION app.list_couriers() RETURNS TABLE (id uuid, name text, phone text, code text, kind text, principal text, mode text, serials_allowed boolean,
  fee numeric, refusal_fee numeric, liable boolean, status text, branch_id uuid, transit_warehouse_id uuid, storage_warehouse_id uuid, quarantine_3pl_id uuid,
  custody numeric, claims numeric, goods_value numeric, goods_qty numeric, storage_value numeric, storage_qty numeric,
  shipments_out integer, cod_out numeric, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{logistics.view,courier.manage,shipments.dispatch,shipments.deliver}') THEN
    PERFORM app_private.require_any('logistics.view');
  END IF;
  RETURN QUERY SELECT cp.party_id, p.name, p.phone, p.code, cp.kind, cp.delivery_principal, cp.fulfillment_mode, cp.serials_allowed,
    cp.default_fee, cp.refusal_fee, cp.liable_for_loss, cp.status, cp.branch_id, cp.transit_warehouse_id, cp.storage_warehouse_id, cp.quarantine_3pl_id,
    app_private.custody_party_balance(cp.party_id), app_private.claims_party_balance(cp.party_id),
    (SELECT coalesce(sum(b.value), 0) FROM app.stock_balances b WHERE b.company_id = c AND b.warehouse_id = cp.transit_warehouse_id),
    (SELECT coalesce(sum(b.on_hand), 0) FROM app.stock_balances b WHERE b.company_id = c AND b.warehouse_id = cp.transit_warehouse_id),
    (SELECT coalesce(sum(b.value), 0) FROM app.stock_balances b WHERE b.company_id = c AND cp.storage_warehouse_id IS NOT NULL AND b.warehouse_id = cp.storage_warehouse_id),
    (SELECT coalesce(sum(b.on_hand), 0) FROM app.stock_balances b WHERE b.company_id = c AND cp.storage_warehouse_id IS NOT NULL AND b.warehouse_id = cp.storage_warehouse_id),
    (SELECT count(*)::integer FROM app.shipments s WHERE s.company_id = c AND s.courier_id = cp.party_id AND s.status IN ('out', 'returning')),
    (SELECT coalesce(sum(s.cod_amount), 0) FROM app.shipments s WHERE s.company_id = c AND s.courier_id = cp.party_id AND s.status = 'out'),
    cp.version
  FROM app.courier_profiles cp JOIN app.parties p ON p.company_id = cp.company_id AND p.id = cp.party_id
  WHERE cp.company_id = c ORDER BY p.name, cp.party_id;
END $$;
REVOKE ALL ON FUNCTION app.list_couriers() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_couriers() TO qayd_app;

CREATE OR REPLACE FUNCTION app.read_courier(p_party uuid) RETURNS TABLE (id uuid, courier jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  cp app.courier_profiles;
BEGIN
  IF NOT app_private.has_any_scope('{logistics.view,courier.manage,shipments.dispatch,shipments.deliver}') THEN
    PERFORM app_private.require_any('logistics.view');
  END IF;
  SELECT * INTO cp FROM app.courier_profiles x WHERE x.company_id = c AND x.party_id = p_party;
  IF cp.party_id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT cp.party_id, jsonb_build_object('id', cp.party_id, 'name', (SELECT p.name FROM app.parties p WHERE p.company_id = c AND p.id = cp.party_id),
    'kind', cp.kind, 'principal', cp.delivery_principal, 'mode', cp.fulfillment_mode, 'serialsAllowed', cp.serials_allowed,
    'fee', cp.default_fee, 'refusalFee', cp.refusal_fee, 'liable', cp.liable_for_loss, 'status', cp.status,
    'branch', cp.branch_id, 'transitWarehouse', cp.transit_warehouse_id, 'storageWarehouse', cp.storage_warehouse_id, 'quarantineWarehouse', cp.quarantine_3pl_id,
    'version', cp.version, 'custody', app_private.custody_party_balance(cp.party_id), 'claims', app_private.claims_party_balance(cp.party_id),
    'goods', (SELECT coalesce(jsonb_agg(jsonb_build_object('variant', b.variant_id, 'name', pr.name, 'label', v.label, 'qty', b.on_hand, 'value', b.value) ORDER BY pr.name), '[]')
      FROM app.stock_balances b JOIN app.product_variants v ON v.company_id = b.company_id AND v.id = b.variant_id
      JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
      WHERE b.company_id = c AND b.warehouse_id = cp.transit_warehouse_id AND b.on_hand <> 0),
    'storageGoods', (SELECT coalesce(jsonb_agg(jsonb_build_object('variant', b.variant_id, 'name', pr.name, 'label', v.label, 'qty', b.on_hand, 'value', b.value) ORDER BY pr.name), '[]')
      FROM app.stock_balances b JOIN app.product_variants v ON v.company_id = b.company_id AND v.id = b.variant_id
      JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
      WHERE b.company_id = c AND cp.storage_warehouse_id IS NOT NULL AND b.warehouse_id = cp.storage_warehouse_id AND b.on_hand <> 0),
    'quarantineGoods', (SELECT coalesce(jsonb_agg(jsonb_build_object('variant', b.variant_id, 'name', pr.name, 'label', v.label, 'qty', b.on_hand, 'value', b.value) ORDER BY pr.name), '[]')
      FROM app.stock_balances b JOIN app.product_variants v ON v.company_id = b.company_id AND v.id = b.variant_id
      JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
      WHERE b.company_id = c AND cp.quarantine_3pl_id IS NOT NULL AND b.warehouse_id = cp.quarantine_3pl_id AND b.on_hand <> 0),
    'shipments', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'number', app_private.document_number(s.branch_id, 'shipment', s.year, s.no),
        'order', s.reservation_id, 'mode', s.fulfillment_mode, 'status', s.status, 'cod', s.cod_amount, 'returnDueAt', s.return_due_at, 'attempts', s.attempts) ORDER BY s.created_at DESC), '[]')
      FROM app.shipments s WHERE s.company_id = c AND s.courier_id = cp.party_id AND s.status IN ('out', 'returning')),
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('date', l.entry_date, 'entry', l.entry_id, 'event', e.event_key, 'amount', l.amount,
        'description', e.description) ORDER BY l.entry_date, l.entry_id), '[]')
      FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
      JOIN app.journal_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
      WHERE l.company_id = c AND l.party_id = cp.party_id AND a.control_kind = 'custody' AND l.book = 'main'));
END $$;

CREATE OR REPLACE FUNCTION app.read_order(p_order uuid) RETURNS TABLE (id uuid, sales_order jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.reservations;
BEGIN
  SELECT * INTO r FROM app.reservations x WHERE x.company_id = c AND x.id = p_order;
  IF r.id IS NULL OR NOT app_private.orders_can_view(r.branch_id) THEN
    IF NOT app_private.has_any_scope('{reservations.view,orders.view,shipments.deliver,shipments.dispatch}') THEN
      PERFORM app_private.require_any('reservations.view');
    END IF;
    RETURN;
  END IF;
  RETURN QUERY SELECT r.id, jsonb_build_object(
    'id', r.id, 'number', app_private.document_number(r.branch_id, 'reservation', r.year, r.no), 'stage', r.stage, 'holdStatus', r.hold_status,
    'closeReason', r.close_reason, 'stageAt', r.stage_at, 'source', r.source, 'fulfillment', r.fulfillment, 'branch', r.branch_id, 'warehouse', r.warehouse_id,
    'branchName', (SELECT b.name FROM app.branches b WHERE b.company_id = c AND b.id = r.branch_id),
    'customer', r.customer_id, 'customerName', (SELECT p.name FROM app.parties p WHERE p.company_id = c AND p.id = r.customer_id),
    'phone', (SELECT x.phone FROM app.customers x WHERE x.company_id = c AND x.party_id = r.customer_id), 'phone2', r.phone2,
    'city', r.city_id, 'cityName', (SELECT ct.name FROM app.cities ct WHERE ct.id = r.city_id), 'area', r.area, 'street', r.street, 'landmark', r.landmark,
    'discount', r.order_discount, 'fee', r.delivery_fee, 'feePayer', r.fee_payer, 'storeShare', r.store_fee_share, 'allowOpen', r.allow_open_package, 'note', r.note,
    'courier', r.courier_id, 'courierName', (SELECT p.name FROM app.parties p WHERE p.company_id = c AND p.id = r.courier_id),
    'courierMode', (SELECT cp.fulfillment_mode FROM app.courier_profiles cp WHERE cp.company_id = c AND cp.party_id = r.courier_id),
    'marketer', r.marketer_id, 'gross', app_private.order_gross(r.id), 'total', app_private.order_total(r), 'depositBalance', r.deposit_balance,
    'confirmBy', r.confirm_by, 'createdAt', r.created_at, 'version', r.version,
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('line', l.line_no, 'variant', l.variant_id, 'name', pr.name, 'label', v.label, 'qty', l.qty,
        'price', l.unit_price, 'unshipped', app_private.order_line_unshipped(r.id, l.line_no),
        'held', (SELECT coalesce(sum(s.open), 0) FROM app.stock_claims s WHERE s.company_id = c AND s.reservation_id = r.id AND s.line_no = l.line_no),
        'tracking', CASE WHEN pr.track_serial THEN 'serial' WHEN pr.track_lot THEN 'lot' END) ORDER BY l.line_no), '[]')
      FROM app.reservation_lines l JOIN app.product_variants v ON v.company_id = l.company_id AND v.id = l.variant_id
      JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id WHERE l.company_id = c AND l.reservation_id = r.id),
    'deposits', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'amount', d.amount, 'method', d.method,
        'number', CASE WHEN d.no IS NOT NULL THEN app_private.document_number(d.branch_id, 'order_deposit', d.year, d.no) END,
        'treasuryName', (SELECT t.name FROM app.treasuries t WHERE t.company_id = c AND t.id = d.treasury_id), 'reason', d.reason, 'at', d.created_at) ORDER BY d.created_at, d.id), '[]')
      FROM app.order_deposits d WHERE d.company_id = c AND d.reservation_id = r.id),
    'shipments', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'number', app_private.document_number(s.branch_id, 'shipment', s.year, s.no),
        'type', s.shipment_type, 'mode', s.fulfillment_mode, 'operator', s.operator_party_id, 'status', s.status, 'result', s.result,
        'courier', s.courier_id, 'cod', s.cod_amount, 'declared', s.declared_value,
        'fee', s.delivery_fee, 'storeFee', s.store_fee, 'allowOpen', s.allow_open_package, 'attempts', s.attempts, 'returnDueAt', s.return_due_at, 'quarantine', s.quarantine_id,
        'waybill', s.waybill_no, 'externalRef', s.external_ref, 'invoice', s.invoice_id,
        'invoiceNumber', (SELECT app_private.document_number(i.branch_id, 'invoice', i.year, i.no) FROM app.sales_invoices i WHERE i.company_id = c AND i.id = s.invoice_id),
        'manifestNumber', (SELECT app_private.document_number(m.branch_id, 'courier_manifest', m.year, m.no) FROM app.courier_manifests m WHERE m.company_id = c AND m.id = s.manifest_id),
        'manifest', s.manifest_id,
        'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('line', l.line_no, 'orderLine', l.order_line_no, 'variant', l.variant_id, 'qty', l.qty,
            'packed', l.packed, 'delivered', l.delivered, 'received', l.received, 'lost', l.lost, 'withCourier', l.packed - l.delivered - l.received - l.lost,
            'inspected', (SELECT coalesce(sum(i.base_qty), 0) FROM app.return_inspections i WHERE i.company_id = c AND i.shipment_id = s.id AND i.shipment_line_no = l.line_no),
            'name', (SELECT pp.name FROM app.product_variants pv JOIN app.products pp ON pp.company_id = pv.company_id AND pp.id = pv.product_id
              WHERE pv.company_id = c AND pv.id = l.variant_id),
            'price', l.unit_price, 'cost', l.cost) ORDER BY l.line_no), '[]') FROM app.shipment_lines l WHERE l.company_id = c AND l.shipment_id = s.id),
        'attemptsLog', (SELECT coalesce(jsonb_agg(jsonb_build_object('result', a.result, 'note', a.note, 'at', a.at) ORDER BY a.at), '[]')
          FROM app.delivery_attempts a WHERE a.company_id = c AND a.shipment_id = s.id)) ORDER BY s.created_at, s.id), '[]')
      FROM app.shipments s WHERE s.company_id = c AND s.reservation_id = r.id),
    'invoices', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'number', app_private.document_number(i.branch_id, 'invoice', i.year, i.no),
        'total', i.total, 'deposit', i.deposit, 'cod', i.cod, 'fee', i.delivery_fee, 'channel', i.channel) ORDER BY i.posted_at), '[]')
      FROM app.sales_invoices i WHERE i.company_id = c AND i.reservation_id = r.id AND i.status = 'posted'),
    'events', (SELECT coalesce(jsonb_agg(jsonb_build_object('type', e.type, 'at', e.at, 'reason', e.reason) ORDER BY e.at, e.id), '[]')
      FROM app.reservation_events e WHERE e.company_id = c AND e.reservation_id = r.id));
END $$;

-- 9. تحديث سجل الأوامر: إضافة serials_allowed لـcourier.set_profile وتسجيل shipments.dispatch_tpl ------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
UPDATE app.command_types
SET payload_keys = '{party,name,phone,kind,principal,mode,serials_allowed,fee,refusal_fee,liable,branch,status}'
WHERE type = 'courier.set_profile' AND version = 1;

INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields, operator_ok) VALUES
  ('shipments.dispatch_tpl', 1, 'company', 'do_shipments_dispatch_tpl', 'shipments.dispatch', 'entity', 'normal', false, false, false, 200,
   '{shipment,waybill,external_ref,carrier_data,lines}', true, NULL, NULL, '{}', false);
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;
