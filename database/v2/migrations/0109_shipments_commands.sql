-- R6-8 الطلبات والعربون والتوصيل (4/5): الشحنة. الإنشاء والتجهيز بالمسح (D14)، كشف التسليم ونقل المخزون إلى مخزن طريق المندوب
-- (D15)، المحاولات (D16)، التسليم الكامل والجزئي بفاتورة واحدة وقيد واحد (D17، D18، E7)، رسم المندوب على المحل (D19)،
-- الاستبدال برصيد الزبون بلا تحصيل سالب (D20)، استلام الراجع إلى الفحص وفحصه (D21)، والفقد (D22).
SET LOCAL ROLE qayd_owner;

-- 1. الفحص بمصدر ثانٍ (D21): سطر شحنة راجع بدل سطر مرتجع ---------------------------------------------------------------
ALTER TABLE app.return_inspections ALTER COLUMN return_id DROP NOT NULL;
ALTER TABLE app.return_inspections ALTER COLUMN line_no DROP NOT NULL;
ALTER TABLE app.return_inspections ADD COLUMN shipment_id uuid;
ALTER TABLE app.return_inspections ADD COLUMN shipment_line_no smallint;
ALTER TABLE app.return_inspections ADD CONSTRAINT return_inspections_shipment_fkey FOREIGN KEY (company_id, shipment_id, shipment_line_no)
  REFERENCES app.shipment_lines (company_id, shipment_id, line_no) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE app.return_inspections ADD CONSTRAINT return_inspections_source_check
  CHECK ((return_id IS NOT NULL AND line_no IS NOT NULL AND shipment_id IS NULL AND shipment_line_no IS NULL)
      OR (return_id IS NULL AND line_no IS NULL AND shipment_id IS NOT NULL AND shipment_line_no IS NOT NULL));
CREATE INDEX return_inspections_shipment_idx ON app.return_inspections (company_id, shipment_id, shipment_line_no) WHERE shipment_id IS NOT NULL;

-- 2. مساعدات -------------------------------------------------------------------------------------------------------
-- الشحنة مقفلة مع صلاحيتها بفرعها. خارج النطاق = غير موجودة.
CREATE FUNCTION app_private.shipment_guard(p_id text, p_permission text, p_warehouse uuid DEFAULT NULL) RETURNS app.shipments
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.shipments;
BEGIN
  IF coalesce(p_id, '') !~ '^[0-9a-f-]{36}$' THEN
    PERFORM app_private.invalid('shipment');
  END IF;
  SELECT * INTO s FROM app.shipments x WHERE x.company_id = c AND x.id = p_id::uuid FOR UPDATE;
  IF s.id IS NULL OR NOT app_private.can(p_permission, s.branch_id, coalesce(p_warehouse, CASE WHEN p_permission = 'shipments.pack' THEN s.warehouse_id END)) THEN
    PERFORM app_private.require_any(p_permission);
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require(p_permission, s.branch_id, coalesce(p_warehouse, CASE WHEN p_permission = 'shipments.pack' THEN s.warehouse_id END));
  RETURN s;
END $$;

-- ما لم يُشحن من سطر الطلب (الشحنات غير الملغاة)
CREATE FUNCTION app_private.order_line_unshipped(p_order uuid, p_line smallint) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT l.qty - coalesce((SELECT sum(sl.qty) FROM app.shipment_lines sl JOIN app.shipments s ON s.company_id = sl.company_id AND s.id = sl.shipment_id
    WHERE sl.company_id = l.company_id AND sl.reservation_id = l.reservation_id AND sl.order_line_no = l.line_no AND s.result IS DISTINCT FROM 'cancelled'), 0)
  FROM app.reservation_lines l WHERE l.company_id = app.company_id() AND l.reservation_id = p_order AND l.line_no = p_line
$$;

-- حالة الشحنة من سطورها: لا شيء معلَّق مع المندوب ⇒ مغلقة بنتيجتها
CREATE FUNCTION app_private.shipment_refresh(p_ship uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.shipments;
  t record;
BEGIN
  SELECT * INTO s FROM app.shipments x WHERE x.company_id = c AND x.id = p_ship;
  IF s.status NOT IN ('out', 'returning') THEN
    RETURN;
  END IF;
  SELECT sum(l.packed - l.delivered - l.received - l.lost) AS pending, sum(l.delivered) AS deliv, sum(l.received) AS recv, sum(l.lost) AS lost
  INTO t FROM app.shipment_lines l WHERE l.company_id = c AND l.shipment_id = s.id;
  IF t.pending = 0 THEN
    UPDATE app.shipments x SET status = 'closed', version = x.version + 1,
      result = CASE WHEN t.deliv > 0 AND t.recv + t.lost = 0 THEN 'delivered' WHEN t.deliv > 0 THEN 'partial'
                    WHEN t.recv > 0 THEN 'refused' ELSE 'lost' END
    WHERE x.company_id = c AND x.id = s.id;
  END IF;
END $$;

-- مرحلة الطلب من شحناته؛ ولا شيء باقٍ ⇒ إغلاق (أو يبقى ينتظر قرار العربون الزائد، D8)
CREATE FUNCTION app_private.order_refresh(p_op uuid, p_order uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.reservations;
  v_new text;
  v_left numeric;
BEGIN
  SELECT * INTO r FROM app.reservations x WHERE x.company_id = c AND x.id = p_order FOR UPDATE;
  IF r.stage = 'closed' THEN
    RETURN;
  END IF;
  SELECT coalesce(sum(app_private.order_line_unshipped(r.id, l.line_no)), 0) INTO v_left FROM app.reservation_lines l WHERE l.company_id = c AND l.reservation_id = r.id;
  v_new := CASE
    WHEN EXISTS (SELECT 1 FROM app.shipments s WHERE s.company_id = c AND s.reservation_id = r.id AND s.status = 'out') THEN 'out'
    WHEN EXISTS (SELECT 1 FROM app.shipments s WHERE s.company_id = c AND s.reservation_id = r.id AND s.status = 'returning') THEN 'returning'
    WHEN EXISTS (SELECT 1 FROM app.shipments s WHERE s.company_id = c AND s.reservation_id = r.id AND s.status IN ('created', 'packed')) THEN 'packing'
    WHEN v_left > 0 THEN 'reserved' END;
  IF v_new IS NULL THEN
    IF r.deposit_balance = 0 THEN
      PERFORM app_private.order_close(p_op, r);
      RETURN;
    END IF;
    v_new := CASE WHEN EXISTS (SELECT 1 FROM app.shipment_lines l WHERE l.company_id = c AND l.reservation_id = r.id AND l.received > 0) THEN 'returning' ELSE 'out' END;
  END IF;
  IF v_new <> r.stage THEN
    UPDATE app.reservations x SET stage = v_new, stage_at = now(), version = x.version + 1 WHERE x.company_id = c AND x.id = r.id;
  END IF;
END $$;

-- قطع سطر الشحنة التي ما زالت في مخزن (طريق المندوب عادة)، بترتيب المعرّف، حتى n
CREATE FUNCTION app_private.shipment_units(p_line app.shipment_lines, p_wh uuid, p_n integer) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce(jsonb_agg(z.id ORDER BY z.id), '[]') FROM (
    SELECT u.id FROM app.serial_units u WHERE u.company_id = app.company_id() AND p_line.serials ? u.id::text
      AND u.disposition = 'stock' AND u.warehouse_id = p_wh ORDER BY u.id LIMIT p_n) z
$$;

-- نقل كمية متغير بين مخزنين في مستند واحد (سطر صادر ثم سطر وارد بالقيمة نفسها والدفعات والقطع). يعيد {value, lots, serials}.
CREATE FUNCTION app_private.stock_move_line(p_doc uuid, p_type text, p_line integer, p_from uuid, p_to uuid, p_variant uuid, p_qty numeric, p_units jsonb, p_lots jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_out jsonb;
  v_val numeric;
BEGIN
  v_out := app_private.stock_apply(p_doc, p_type, false, jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('line', p_line, 'warehouse', p_from,
    'variant', p_variant, 'qty', -p_qty, 'serials', CASE WHEN jsonb_array_length(coalesce(p_units, '[]')) > 0 THEN p_units END,
    'lots', CASE WHEN jsonb_array_length(coalesce(p_lots, '[]')) > 0 THEN p_lots END))));
  v_val := -((v_out -> 0 ->> 'value')::numeric);
  PERFORM app_private.stock_apply(p_doc, p_type, false, jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('line', p_line + 1,
    'warehouse', p_to, 'variant', p_variant, 'qty', p_qty, 'value', v_val,
    'serials', CASE WHEN jsonb_array_length(coalesce(p_units, '[]')) > 0 THEN (SELECT jsonb_agg(jsonb_build_object('unit', x)) FROM jsonb_array_elements_text(p_units) x) END,
    'lots', CASE WHEN jsonb_array_length(coalesce(v_out -> 0 -> 'lots', '[]')) > 0 THEN v_out -> 0 -> 'lots' END))));
  RETURN jsonb_build_object('value', v_val, 'lots', coalesce(v_out -> 0 -> 'lots', '[]'), 'serials', coalesce(p_units, '[]'));
END $$;

-- دفعات سطر الشحنة الموجودة في مخزن، بقدر الكمية (من لقطة التجهيز)
CREATE FUNCTION app_private.shipment_lots(p_line app.shipment_lines, p_wh uuid, p_qty numeric) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_rem numeric := p_qty;
  v_take numeric;
  v jsonb := '[]';
  lt jsonb;
BEGIN
  FOR lt IN SELECT jsonb_array_elements(p_line.lots) LOOP
    EXIT WHEN v_rem <= 0;
    SELECT least(v_rem, greatest(0, lb.on_hand - lb.reserved)) INTO v_take FROM app.lot_balances lb
    WHERE lb.company_id = c AND lb.warehouse_id = p_wh AND lb.variant_id = p_line.variant_id AND lb.lot_id = (lt ->> 'lot')::uuid;
    CONTINUE WHEN coalesce(v_take, 0) <= 0;
    v := v || jsonb_build_array(jsonb_build_object('lot', lt ->> 'lot', 'qty', v_take));
    v_rem := v_rem - v_take;
  END LOOP;
  IF v_rem > 0 THEN
    RAISE EXCEPTION 'quantity not with the courier' USING ERRCODE = 'QDSTA', DETAIL = 'SHIPMENT_QTY_EXCEEDED';
  END IF;
  RETURN v;
END $$;

-- كمية مطلوبة لكل سطر شحنة: [{line, qty}] أو الكل المعلَّق
CREATE FUNCTION app_private.shipment_pick(p_ship uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v jsonb := '[]';
  x jsonb;
  l app.shipment_lines;
  q numeric;
BEGIN
  IF p IS NULL OR p = 'null'::jsonb THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('line', z.line_no, 'qty', z.pend) ORDER BY z.line_no), '[]') INTO v
    FROM (SELECT x2.line_no, x2.packed - x2.delivered - x2.received - x2.lost AS pend FROM app.shipment_lines x2 WHERE x2.company_id = c AND x2.shipment_id = p_ship) z
    WHERE z.pend > 0;
    RETURN v;
  END IF;
  IF jsonb_typeof(p) <> 'array' OR jsonb_array_length(p) = 0 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR x IN SELECT jsonb_array_elements(p) LOOP
    IF jsonb_typeof(x) <> 'object' OR (x - '{line,qty,serials}'::text[]) <> '{}'::jsonb OR jsonb_typeof(x -> 'line') <> 'number' THEN
      PERFORM app_private.invalid('lines');
    END IF;
    SELECT * INTO l FROM app.shipment_lines y WHERE y.company_id = c AND y.shipment_id = p_ship AND y.line_no = (x ->> 'line')::smallint;
    IF l.line_no IS NULL THEN
      PERFORM app_private.invalid_why('lines', 'LINE', (x ->> 'line')::integer);
    END IF;
    q := app_private.qty_arg(x -> 'qty', false);
    IF q > l.packed - l.delivered - l.received - l.lost THEN
      RAISE EXCEPTION 'quantity not with the courier' USING ERRCODE = 'QDSTA', DETAIL = 'SHIPMENT_QTY_EXCEEDED';
    END IF;
    v := v || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('line', l.line_no, 'qty', q, 'serials', x -> 'serials')));
  END LOOP;
  IF (SELECT count(DISTINCT e ->> 'line') FROM jsonb_array_elements(v) e) <> jsonb_array_length(v) THEN
    PERFORM app_private.invalid('lines');
  END IF;
  RETURN v;
END $$;

-- 3. إنشاء الشحنة: من طلب توصيل مؤكَّد، بسطوره غير المشحونة (أو ما يحدده الأمر). الرسوم على أول شحنة للطلب:
--    delivery_fee ما يدفعه الزبون حين يكون المحل أصيلاً (إيراد توصيل)؛ store_fee ما يتحمله المحل لشركة أصيلة (D19).
CREATE FUNCTION app_private.do_shipments_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  v_first := NOT EXISTS (SELECT 1 FROM app.shipments s WHERE s.company_id = c AND s.reservation_id = r.id AND s.result IS DISTINCT FROM 'cancelled');
  IF v_first THEN
    -- ما يدفعه الزبون رسماً: إيراد لنا حين المحل أصيل وحده (A-4)؛ وما يتحمله المحل (توصيل مجاني أو دعم جزئي) مصروف بالحدث courier_fee (D19)
    IF pr.delivery_principal = 'store' THEN
      v_fee := CASE r.fee_payer WHEN 'customer' THEN r.delivery_fee WHEN 'split' THEN r.delivery_fee - r.store_fee_share ELSE 0 END;
    END IF;
    v_store := CASE r.fee_payer WHEN 'store' THEN r.delivery_fee WHEN 'split' THEN r.store_fee_share ELSE 0 END;
  END IF;
  SELECT coalesce(sum(round((e ->> 'qty')::numeric * coalesce(rl.unit_price, 0), 3)), 0) INTO v_goods
  FROM jsonb_array_elements(v_lines) e JOIN app.reservation_lines rl ON rl.company_id = c AND rl.reservation_id = r.id AND rl.line_no = (e ->> 'line')::smallint;
  INSERT INTO app.shipments (company_id, id, reservation_id, branch_id, year, no, courier_id, warehouse_id, transit_warehouse_id, cod_amount, declared_value,
    delivery_fee, store_fee, allow_open_package, external_ref, waybill_no, carrier_data, created_by)
  VALUES (c, v_id, r.id, r.branch_id, y, app_private.next_document_no(r.branch_id, 'shipment', y), pr.party_id, r.warehouse_id, pr.transit_warehouse_id,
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

-- إلغاء شحنة لم تخرج (يُفك تجهيزها)
CREATE FUNCTION app_private.do_shipments_cancel(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.shipments := app_private.shipment_guard(p ->> 'shipment', 'shipments.dispatch');
BEGIN
  IF s.status NOT IN ('created', 'packed') THEN
    RAISE EXCEPTION 'shipment is with the courier' USING ERRCODE = 'QDSTA', DETAIL = 'SHIPMENT_OUT';
  END IF;
  UPDATE app.shipment_lines l SET packed = 0, serials = '[]' WHERE l.company_id = c AND l.shipment_id = s.id;
  UPDATE app.shipments x SET status = 'closed', result = 'cancelled', version = x.version + 1 WHERE x.company_id = c AND x.id = s.id;
  PERFORM app_private.order_refresh(p_op, s.reservation_id);
  PERFORM app_private.record_company_event(c, app.user_id(), 'shipment_cancelled', s.id);
  RETURN app_private.res('shipment', s.id, s.version + 1);
END $$;

-- 4. التجهيز بالمسح (D14): كل مسحة قطعة واحدة: باركود الصنف (أو وحدته بمعاملها) أو رقم القطعة (سيريال) في المخزن البيعي.
--    مسحة لصنف خارج الشحنة ⇒ SCAN_NOT_IN_ORDER، وزائدة ⇒ SCAN_EXCEEDS، ومجهولة ⇒ SCAN_UNKNOWN، وباركود لصنف بقطع ⇒ SERIAL_REQUIRED.
CREATE FUNCTION app_private.do_shipments_pack(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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

CREATE FUNCTION app_private.do_shipments_unpack(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.shipments := app_private.shipment_guard(p ->> 'shipment', 'shipments.pack');
BEGIN
  IF s.status NOT IN ('created', 'packed') THEN
    RAISE EXCEPTION 'shipment is with the courier' USING ERRCODE = 'QDSTA', DETAIL = 'SHIPMENT_OUT';
  END IF;
  UPDATE app.shipment_lines l SET packed = 0, serials = '[]' WHERE l.company_id = c AND l.shipment_id = s.id;
  UPDATE app.shipments x SET status = 'created', version = x.version + 1 WHERE x.company_id = c AND x.id = s.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'shipment_unpacked', s.id);
  RETURN app_private.res('shipment', s.id, s.version + 1);
END $$;

-- 5. كشف التسليم (D15): مندوب واحد، شحنات مجهّزة من فرع واحد؛ مستند مخزون handover واحد ينقل الكل إلى مخزن طريق المندوب
--    بتكلفته (قاعدة move: م بضاعة في الطريق · د المخزون)، ويستهلك المحجوز بقدر المجهّز ويعيد حجز الباقي. كل شيء أو لا شيء.
CREATE FUNCTION app_private.do_shipments_handover(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  -- قفل الشحنات بترتيب المعرّف وفحصها
  FOR s IN SELECT * FROM app.shipments x WHERE x.company_id = c AND x.id = ANY (v_ids) ORDER BY x.id FOR UPDATE LOOP
    IF v_branch IS NULL THEN
      v_branch := s.branch_id;
      PERFORM app_private.require('shipments.dispatch', v_branch);
    END IF;
    IF s.branch_id <> v_branch OR s.courier_id <> pr.party_id THEN
      PERFORM app_private.invalid('shipments');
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
      -- المحجوز: يُستهلك بقدر المجهّز، والباقي يُحجز من جديد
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
    UPDATE app.shipments x SET status = 'out', manifest_id = v_man, version = x.version + 1 WHERE x.company_id = c AND x.id = s.id;
    PERFORM app_private.reservation_event(c, s.reservation_id, 'dispatched', u, NULL);
    PERFORM app_private.order_refresh(p_op, s.reservation_id);
  END LOOP;
  PERFORM app_private.record_company_event(c, u, 'courier_manifest_issued', v_man);
  RETURN app_private.res('courier_manifest', v_man, 1);
END $$;

-- 6. المحاولة (D16): لا مال ولا مخزون
CREATE FUNCTION app_private.do_shipments_record_attempt(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.shipments := app_private.shipment_guard(p ->> 'shipment', 'shipments.deliver');
  v_id uuid := app_private.new_id();
BEGIN
  IF s.status <> 'out' THEN
    RAISE EXCEPTION 'shipment not with the courier' USING ERRCODE = 'QDSTA', DETAIL = 'SHIPMENT_NOT_OUT';
  END IF;
  IF coalesce(p ->> 'result', '') NOT IN ('no_answer', 'postponed', 'refused', 'wrong_address') THEN
    PERFORM app_private.invalid('result');
  END IF;
  INSERT INTO app.delivery_attempts (company_id, id, shipment_id, result, note, created_by, operation_id)
  VALUES (c, v_id, s.id, p ->> 'result', nullif(btrim(p ->> 'note'), ''), app.user_id(), p_op);
  UPDATE app.shipments x SET attempts = x.attempts + 1, version = x.version + 1 WHERE x.company_id = c AND x.id = s.id;
  PERFORM app_private.reservation_event(c, s.reservation_id, 'attempt', app.user_id(), p ->> 'result');
  PERFORM app_private.record_company_event(c, app.user_id(), 'shipment_attempt_recorded', s.id);
  RETURN app_private.res('shipment', s.id, s.version + 1);
END $$;

-- رسم المندوب على المحل (D19): قيد مستقل مرتبط بالشحنة: م مصروف التوصيل · د عهدة المندوب (بطرفه)
CREATE FUNCTION app_private.shipment_fee(p_op uuid, s app.shipments, p_amount numeric, p_what text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF coalesce(p_amount, 0) <= 0 THEN
    RETURN NULL;
  END IF;
  RETURN app_private.ledger_post(p_op, 'courier_fee', 'shipment', s.id, app_private.op_date(p_op), s.branch_id, jsonb_build_object('amount', p_amount), '{}',
    app_private.subledger_context(NULL, NULL, s.courier_id) || jsonb_build_object('description',
      p_what || ' ' || app_private.document_number(s.branch_id, 'shipment', s.year, s.no)));
END $$;

-- 7. التسليم الكامل والجزئي (D17، D18، D20): فاتورة بيع مرحّلة بقناة delivery من مخزن طريق المندوب بالمسلَّم وحده، وقيدها الواحد
--    بأرجل العربون والتحصيل وإيراد التوصيل؛ خصم الطلب بالنسبة التراكمية (آخر جزء يأخذ الباقي)؛ رصيد الزبون للاستبدال بقدر الفاتورة
--    (لا تحصيل سالب)؛ والباقي «راجع في الطريق» بمهلة السياسة.
CREATE FUNCTION app_private.do_shipments_deliver(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  s app.shipments := app_private.shipment_guard(p ->> 'shipment', 'shipments.deliver');
  r app.reservations;
  pr app.courier_profiles;
  pol record;
  v_pick jsonb := app_private.shipment_pick(s.id, p -> 'lines');
  x jsonb;
  l app.shipment_lines;
  v_in jsonb := '[]';
  v_lines jsonb;
  v_units jsonb;
  v_all_units jsonb := '[]';
  v_now numeric := 0;
  v_before numeric;
  v_total_gross numeric;
  v_disc numeric;
  v_fee numeric;
  v_goods numeric;
  v_total numeric;
  v_dep numeric;
  v_sc numeric;
  v_avail numeric;
  v_cod numeric;
  v_res jsonb;
  v_inv uuid;
  v_entry uuid;
  v_date date := app_private.op_date(p_op);
  e jsonb;
  v_partial boolean;
BEGIN
  IF s.status <> 'out' THEN
    RAISE EXCEPTION 'shipment not with the courier' USING ERRCODE = 'QDSTA', DETAIL = 'SHIPMENT_NOT_OUT';
  END IF;
  IF jsonb_array_length(v_pick) = 0 THEN
    PERFORM app_private.invalid_why('lines', 'NO_LINES', NULL);
  END IF;
  SELECT * INTO r FROM app.reservations x WHERE x.company_id = c AND x.id = s.reservation_id FOR UPDATE;
  SELECT * INTO pr FROM app.courier_profiles x WHERE x.company_id = c AND x.party_id = s.courier_id;
  SELECT * INTO pol FROM app_private.order_policy();
  FOR x IN SELECT jsonb_array_elements(v_pick) LOOP
    SELECT * INTO l FROM app.shipment_lines y WHERE y.company_id = c AND y.shipment_id = s.id AND y.line_no = (x ->> 'line')::smallint;
    v_units := '[]';
    IF jsonb_array_length(l.serials) > 0 THEN
      IF jsonb_typeof(x -> 'serials') = 'array' THEN
        SELECT coalesce(jsonb_agg(su.id ORDER BY su.id), '[]') INTO v_units FROM app.serial_units su
        WHERE su.company_id = c AND l.serials ? su.id::text AND su.disposition = 'stock' AND su.warehouse_id = s.transit_warehouse_id
          AND (su.id::text IN (SELECT jsonb_array_elements_text(x -> 'serials'))
               OR EXISTS (SELECT 1 FROM app.serial_identifiers si WHERE si.company_id = c AND si.unit_id = su.id
                 AND si.value IN (SELECT app_private.norm_serial(t) FROM jsonb_array_elements_text(x -> 'serials') t)));
      ELSE
        v_units := app_private.shipment_units(l, s.transit_warehouse_id, (x ->> 'qty')::numeric::integer);
      END IF;
      IF jsonb_array_length(v_units) <> (x ->> 'qty')::numeric THEN
        PERFORM app_private.invalid_why('lines', 'SERIALS', l.line_no);
      END IF;
      v_all_units := v_all_units || v_units;
    END IF;
    v_now := v_now + round((x ->> 'qty')::numeric * l.unit_price, 3);
    v_in := v_in || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('variant', l.variant_id, 'qty', (x ->> 'qty')::numeric, 'price', l.unit_price,
      'serials', CASE WHEN jsonb_array_length(v_units) > 0 THEN v_units END)));
  END LOOP;

  -- خصم الطلب على المسلَّم بالنسبة التراكمية: نصيب (قبل + الآن) − نصيب (قبل)، والكامل يأخذ الخصم كله بالضبط
  SELECT coalesce(sum(round(y.delivered * y.unit_price, 3)), 0) INTO v_before FROM app.shipment_lines y WHERE y.company_id = c AND y.reservation_id = r.id;
  v_total_gross := app_private.order_gross(r.id);
  v_disc := app_private.pro_rata(r.order_discount, v_before + v_now, v_total_gross) - app_private.pro_rata(r.order_discount, v_before, v_total_gross);
  v_fee := CASE WHEN pr.delivery_principal = 'store' THEN s.delivery_fee ELSE 0 END;  -- رسم شركة أصيلة ليس إيراداً لنا (A-4)
  v_goods := v_now - v_disc;
  v_total := v_goods + v_fee;
  v_dep := least(r.deposit_balance, v_total);
  v_sc := least(coalesce(app_private.money_arg(p -> 'store_credit', 'store_credit'), 0), v_total - v_dep);
  IF v_sc > 0 THEN
    v_avail := app_private.store_credit_lock(r.customer_id);
    IF v_avail < v_sc THEN
      RAISE EXCEPTION 'store credit short' USING ERRCODE = 'QDSTA', DETAIL = 'STORE_CREDIT_SHORT';
    END IF;
  END IF;
  v_cod := v_total - v_dep - v_sc;

  v_in := app_private.sales_lines_arg(v_in);
  v_lines := app_private.sales_price_lines(v_in, r.customer_id, r.branch_id, v_date);
  FOR e IN SELECT jsonb_array_elements(v_lines) LOOP
    IF e ->> 'source' = 'manual' THEN
      v_lines := jsonb_set(v_lines, ARRAY[((e ->> 'line')::integer - 1)::text, 'source'], '"reservation"');
    END IF;
  END LOOP;
  v_res := app_private.sales_commit(p_op, jsonb_strip_nulls(jsonb_build_object('id', app_private.new_id(), 'channel', 'delivery', 'branch', s.branch_id,
    'warehouse', s.warehouse_id, 'stock_warehouse', s.transit_warehouse_id, 'stock_type', 'courier_delivery', 'customer', r.customer_id,
    'rep', app_private.rep_on(r.customer_id, v_date), 'marketer', r.marketer_id, 'reservation', r.id, 'shipment', s.id, 'courier', s.courier_id,
    'date', v_date, 'discount_pct', 0, 'subtotal', v_now, 'discount', v_disc, 'total', v_total, 'cash', 0, 'card', 0, 'credit', 0, 'rounding', 0,
    'tendered', 0, 'change', 0, 'store_credit', CASE WHEN v_sc > 0 THEN v_sc END, 'deposit', CASE WHEN v_dep > 0 THEN v_dep END,
    'cod', CASE WHEN v_cod > 0 THEN v_cod END, 'delivery_fee', CASE WHEN v_fee > 0 THEN v_fee END)), v_lines);
  v_inv := (v_res ->> 'id')::uuid;
  SELECT i.entry_id INTO v_entry FROM app.sales_invoices i WHERE i.company_id = c AND i.id = v_inv;
  -- القطع المسلَّمة مباعة (حركة courier_delivery تعلّمها مفقودة كغيرها من الصادر غير البيع)
  IF jsonb_array_length(v_all_units) > 0 THEN
    UPDATE app.serial_units su SET disposition = 'sold', version = su.version + 1
    WHERE su.company_id = c AND su.id IN (SELECT (t)::uuid FROM jsonb_array_elements_text(v_all_units) t) AND su.disposition = 'lost' AND su.warehouse_id IS NULL;
  END IF;
  IF v_dep > 0 THEN
    PERFORM app_private.deposit_row(p_op, r, 'applied', v_dep, NULL, NULL, NULL, NULL, v_inv, v_entry, app_private.new_id(), NULL);
    UPDATE app.reservations x SET deposit_balance = x.deposit_balance - v_dep WHERE x.company_id = c AND x.id = r.id;
  END IF;
  FOR x IN SELECT jsonb_array_elements(v_pick) LOOP
    UPDATE app.shipment_lines y SET delivered = y.delivered + (x ->> 'qty')::numeric WHERE y.company_id = c AND y.shipment_id = s.id AND y.line_no = (x ->> 'line')::smallint;
  END LOOP;
  v_partial := EXISTS (SELECT 1 FROM app.shipment_lines y WHERE y.company_id = c AND y.shipment_id = s.id AND y.packed - y.delivered - y.received - y.lost > 0);
  INSERT INTO app.delivery_attempts (company_id, id, shipment_id, result, note, created_by, operation_id)
  VALUES (c, app_private.new_id(), s.id, CASE WHEN v_partial THEN 'partial' ELSE 'delivered' END, nullif(btrim(p ->> 'note'), ''), u, p_op);
  UPDATE app.shipments x SET invoice_id = v_inv, delivered_at = now(), attempts = x.attempts + 1,
    status = CASE WHEN v_partial THEN 'returning' ELSE x.status END,
    return_due_at = CASE WHEN v_partial THEN now() + make_interval(days => pol.return_due_days) END,
    fee_entry_id = app_private.shipment_fee(p_op, s, s.store_fee, 'رسم توصيل الشحنة'), version = x.version + 1
  WHERE x.company_id = c AND x.id = s.id;
  PERFORM app_private.shipment_refresh(s.id);
  PERFORM app_private.reservation_event(c, r.id, CASE WHEN v_partial THEN 'partial' ELSE 'delivered' END, u, NULL);
  PERFORM app_private.order_refresh(p_op, r.id);
  PERFORM app_private.record_company_event(c, u, 'shipment_delivered', s.id);
  RETURN v_res || jsonb_build_object('shipment', s.id, 'cod', v_cod, 'deposit', v_dep, 'store_credit', v_sc, 'discount', v_disc);
END $$;

-- 8. الرفض والراجع (D16، D19): الشحنة كلها «راجع في الطريق» بمهلة؛ رسم الرفض من ملف المندوب على المحل إن طُلب
CREATE FUNCTION app_private.do_shipments_mark_returning(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.shipments := app_private.shipment_guard(p ->> 'shipment', 'shipments.deliver');
  pr app.courier_profiles;
  pol record;
BEGIN
  IF p ? 'refusal_fee' AND jsonb_typeof(p -> 'refusal_fee') <> 'boolean' THEN
    PERFORM app_private.invalid('refusal_fee');
  END IF;
  IF s.status <> 'out' THEN
    RAISE EXCEPTION 'shipment not with the courier' USING ERRCODE = 'QDSTA', DETAIL = 'SHIPMENT_NOT_OUT';
  END IF;
  SELECT * INTO pr FROM app.courier_profiles x WHERE x.company_id = c AND x.party_id = s.courier_id;
  SELECT * INTO pol FROM app_private.order_policy();
  IF NOT EXISTS (SELECT 1 FROM app.delivery_attempts a WHERE a.company_id = c AND a.shipment_id = s.id AND a.result = 'refused') THEN
    INSERT INTO app.delivery_attempts (company_id, id, shipment_id, result, note, created_by, operation_id)
    VALUES (c, app_private.new_id(), s.id, 'refused', nullif(btrim(p ->> 'reason'), ''), app.user_id(), p_op);
  END IF;
  UPDATE app.shipments x SET status = 'returning', return_due_at = now() + make_interval(days => pol.return_due_days), attempts = x.attempts + 1,
    fee_entry_id = CASE WHEN coalesce((p ->> 'refusal_fee')::boolean, true) THEN app_private.shipment_fee(p_op, s, pr.refusal_fee, 'رسم رفض الشحنة') END,
    version = x.version + 1
  WHERE x.company_id = c AND x.id = s.id;
  PERFORM app_private.reservation_event(c, s.reservation_id, 'returning', app.user_id(), p ->> 'reason');
  PERFORM app_private.order_refresh(p_op, s.reservation_id);
  PERFORM app_private.record_company_event(c, app.user_id(), 'shipment_returning', s.id);
  RETURN app_private.res('shipment', s.id, s.version + 1);
END $$;

-- 9. استلام الراجع (D21): بالمسح أو بالسطور، من مخزن طريق المندوب إلى مخزن الفحص (لا المتاح): م مخزون الفحص · د بضاعة في الطريق
CREATE FUNCTION app_private.do_shipments_receive_return(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s0 app.shipments;
  s app.shipments;
  q uuid;
  v_pick jsonb;
  x jsonb;
  l app.shipment_lines;
  v_units jsonb;
  v_lots jsonb;
  v_doc uuid := app_private.new_id();
  v_ln integer := 0;
  v_mv jsonb;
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
  q := app_private.branch_quarantine(c, s0.branch_id);
  s := app_private.shipment_guard(p ->> 'shipment', 'shipments.receive_return', q);
  IF s.status NOT IN ('out', 'returning') THEN
    RAISE EXCEPTION 'shipment not with the courier' USING ERRCODE = 'QDSTA', DETAIL = 'SHIPMENT_NOT_OUT';
  END IF;
  -- بالمسح: كل مسحة قطعة (باركود أو رقم قطعة في مخزن طريق المندوب)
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
  RETURN app_private.res('shipment', s.id, s.version + 1) || jsonb_build_object('quarantine', q);
END $$;

-- 10. الفقد (D22، O5): بالتكلفة؛ مندوب ملزم أو أقرّ كتابة ⇒ م مطالبات على المندوبين (بطرفه) · د بضاعة في الطريق، وإلا م خسائر المندوبين.
--     فصل المهام: من أصدر كشف التسليم لا يُبلغ عن فقد شحناته (نفس المستند)، إلا بسبب في وضع الاعتماد الذاتي المسجَّل.
CREATE FUNCTION app_private.do_shipments_report_loss(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
    (SELECT m.created_by FROM app.courier_manifests m WHERE m.company_id = c AND m.id = s.manifest_id), v_reason);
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
  RETURN app_private.res('shipment', s.id, s.version + 1) || jsonb_build_object('cost', v_cost, 'liable', v_liable);
END $$;

-- 11. فحص راجع الشحنة (D21) بمنطق returns.inspect (0104) على سطر الشحنة: من مخزن الفحص إلى المخزن البيعي للطلب، أو تخفيض، أو هالك.
CREATE FUNCTION app_private.do_shipments_inspect(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  u uuid := app.user_id();
  sh app.shipments;
  sl app.shipment_lines;
  pr app.products;
  v_dec text := p ->> 'decision';
  v_qty numeric;
  v_done numeric;
  v_reason text := nullif(btrim(coalesce(p ->> 'reason', '')), '');
  v_amt numeric := 0;
  v_to uuid;
  v_doc uuid := app_private.new_id();
  v_units jsonb := '[]';
  v_lots jsonb := '[]';
  v_rem numeric;
  v_take numeric;
  lt jsonb;
  v_out jsonb;
  v_val numeric;
  v_net numeric;
  v_oh numeric;
  v_share numeric := 0;
  v_entry uuid;
  v_id uuid := app_private.new_id();
  v_date date := app_private.op_date(p_op);
BEGIN
  IF coalesce(p ->> 'shipment', '') !~ '^[0-9a-f-]{36}$' OR jsonb_typeof(p -> 'line') IS DISTINCT FROM 'number' THEN
    PERFORM app_private.invalid('shipment');
  END IF;
  SELECT * INTO sh FROM app.shipments x WHERE x.company_id = c AND x.id = (p ->> 'shipment')::uuid AND x.quarantine_id IS NOT NULL FOR UPDATE;
  IF sh.id IS NULL OR NOT app_private.can('returns.inspect', sh.branch_id, sh.quarantine_id) THEN
    PERFORM app_private.require_any('returns.inspect');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require('returns.inspect', sh.branch_id, sh.quarantine_id);
  SELECT * INTO sl FROM app.shipment_lines x WHERE x.company_id = c AND x.shipment_id = sh.id AND x.line_no = (p ->> 'line')::smallint;
  IF sl.line_no IS NULL THEN
    PERFORM app_private.invalid('line');
  END IF;
  SELECT pp.* INTO pr FROM app.product_variants v JOIN app.products pp ON pp.company_id = v.company_id AND pp.id = v.product_id WHERE v.company_id = c AND v.id = sl.variant_id;
  IF v_dec IS NULL OR v_dec NOT IN ('sound', 'discounted', 'scrap') THEN
    PERFORM app_private.invalid('decision');
  END IF;
  v_qty := app_private.parse_amount(p -> 'qty', 'qty');
  IF v_qty <= 0 OR (pr.track_serial AND v_qty <> trunc(v_qty)) THEN
    PERFORM app_private.invalid('qty');
  END IF;
  SELECT coalesce(sum(i.base_qty), 0) INTO v_done FROM app.return_inspections i WHERE i.company_id = c AND i.shipment_id = sh.id AND i.shipment_line_no = sl.line_no;
  IF v_done + v_qty > sl.received THEN
    RAISE EXCEPTION 'inspection exceeds returned quantity' USING ERRCODE = 'QDSTA', DETAIL = 'INSPECT_QTY_EXCEEDED';
  END IF;
  IF v_dec <> 'sound' THEN
    PERFORM app_private.require_second_factor();
    IF v_reason IS NULL OR char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
      PERFORM app_private.invalid('reason');
    END IF;
  END IF;
  v_to := coalesce(nullif(p ->> 'warehouse', '')::uuid, sh.warehouse_id);
  IF v_dec <> 'scrap' AND NOT EXISTS (SELECT 1 FROM app.branch_warehouses x WHERE x.company_id = c AND x.branch_id = sh.branch_id AND x.warehouse_id = v_to) THEN
    PERFORM app_private.invalid('warehouse');
  END IF;
  IF pr.track_serial THEN
    v_units := app_private.shipment_units(sl, sh.quarantine_id, v_qty::integer);
    IF jsonb_array_length(v_units) <> v_qty THEN
      RAISE EXCEPTION 'inspection exceeds quarantine' USING ERRCODE = 'QDSTA', DETAIL = 'INSPECT_QTY_EXCEEDED';
    END IF;
  END IF;
  IF pr.track_lot THEN
    v_rem := v_qty;
    FOR lt IN SELECT jsonb_array_elements(sl.lots) LOOP
      EXIT WHEN v_rem <= 0;
      SELECT least(v_rem, greatest(0, lb.on_hand - lb.reserved)) INTO v_take FROM app.lot_balances lb
      WHERE lb.company_id = c AND lb.warehouse_id = sh.quarantine_id AND lb.variant_id = sl.variant_id AND lb.lot_id = (lt ->> 'lot')::uuid;
      CONTINUE WHEN coalesce(v_take, 0) <= 0;
      v_lots := v_lots || jsonb_build_array(jsonb_build_object('lot', lt ->> 'lot', 'qty', v_take));
      v_rem := v_rem - v_take;
    END LOOP;
    IF v_rem > 0 THEN
      RAISE EXCEPTION 'inspection exceeds quarantine' USING ERRCODE = 'QDSTA', DETAIL = 'INSPECT_QTY_EXCEEDED';
    END IF;
  END IF;
  IF v_dec = 'discounted' THEN
    v_amt := app_private.parse_amount(p -> 'amount', 'amount');
    IF v_amt <= 0 THEN
      PERFORM app_private.invalid('amount');
    END IF;
    PERFORM app_private.stock_writedown(p_op, jsonb_build_object('warehouse', sh.quarantine_id, 'variant', sl.variant_id, 'amount', v_amt, 'reason', v_reason), false);
  END IF;
  PERFORM 1 FROM app.stock_balances b WHERE b.company_id = c AND b.warehouse_id = sh.quarantine_id AND b.variant_id = sl.variant_id FOR UPDATE;
  SELECT b.on_hand INTO v_oh FROM app.stock_balances b WHERE b.company_id = c AND b.warehouse_id = sh.quarantine_id AND b.variant_id = sl.variant_id;
  v_net := app_private.writedown_net(sh.quarantine_id, sl.variant_id);
  IF v_net > 0 AND coalesce(v_oh, 0) > 0 THEN
    v_share := app_private.pro_rata(v_net, v_qty, v_oh);
  END IF;
  IF v_dec = 'scrap' THEN
    v_out := app_private.stock_apply(v_doc, 'damage', false, jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('line', 1, 'warehouse', sh.quarantine_id,
      'variant', sl.variant_id, 'qty', -v_qty, 'serials', CASE WHEN pr.track_serial THEN v_units END, 'lots', CASE WHEN pr.track_lot THEN v_lots END))));
    PERFORM app_private.stock_document(v_doc, 'damage', sh.branch_id, p_op, NULL);
    IF v_share > 0 THEN
      v_entry := app_private.ledger_post(p_op, 'stock_writedown_reversal', 'stock_writedown', v_id, v_date, sh.branch_id, jsonb_build_object('amount', v_share), '{}', '{}');
      INSERT INTO app.inventory_writedowns (company_id, id, warehouse_id, variant_id, kind, amount, entry_id, reason, actor_id, operation_id)
      VALUES (c, app_private.new_id(), sh.quarantine_id, sl.variant_id, 'reversal', v_share, v_entry, 'عكس التخفيض عند إهلاك راجع', u, p_op);
    END IF;
  ELSE
    PERFORM app_private.stock_move_line(v_doc, 'quarantine_release', 1, sh.quarantine_id, v_to, sl.variant_id, v_qty,
      CASE WHEN pr.track_serial THEN v_units END, CASE WHEN pr.track_lot THEN v_lots END);
    PERFORM app_private.stock_document(v_doc, 'quarantine_release', sh.branch_id, p_op, NULL);
    IF v_share > 0 THEN
      SELECT e.id INTO v_entry FROM app.journal_entries e WHERE e.company_id = c AND e.source_type = 'stock_document' AND e.source_id = v_doc ORDER BY e.entry_seq LIMIT 1;
      INSERT INTO app.inventory_writedowns (company_id, id, warehouse_id, variant_id, kind, amount, entry_id, reason, actor_id, operation_id) VALUES
        (c, app_private.new_id(), sh.quarantine_id, sl.variant_id, 'move_out', v_share, v_entry, 'نقل التخفيض مع خروج الراجع من الفحص', u, p_op),
        (c, app_private.new_id(), v_to, sl.variant_id, 'move_in', v_share, v_entry, 'نقل التخفيض مع خروج الراجع من الفحص', u, p_op);
    END IF;
  END IF;
  INSERT INTO app.return_inspections (company_id, id, shipment_id, shipment_line_no, base_qty, decision, writedown, reason, warehouse_id, stock_document_id, created_by, operation_id)
  VALUES (c, v_id, sh.id, sl.line_no, v_qty, v_dec, v_amt, v_reason, CASE WHEN v_dec = 'scrap' THEN sh.quarantine_id ELSE v_to END, v_doc, u, p_op);
  PERFORM app_private.record_company_event(c, u, 'return_inspected', v_id);
  RETURN app_private.res('return_inspection', v_id, 1);
END $$;

-- 12. الأوامر -----------------------------------------------------------------------------------------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields, operator_ok) VALUES
  ('shipments.create', 1, 'company', 'do_shipments_create', 'shipments.dispatch', 'entity', 'normal', false, false, false, 200,
   '{reservation,courier,lines,declared,external_ref,waybill,carrier_data}', true, NULL, NULL, '{}', false),
  ('shipments.cancel', 1, 'company', 'do_shipments_cancel', 'shipments.dispatch', 'entity', 'normal', false, false, false, 1, '{shipment}', true, NULL, NULL, '{}', false),
  ('shipments.pack', 1, 'company', 'do_shipments_pack', 'shipments.pack', 'entity', 'normal', false, false, false, 500, '{shipment,scans}', true, NULL, NULL, '{}', false),
  ('shipments.unpack', 1, 'company', 'do_shipments_unpack', 'shipments.pack', 'entity', 'normal', false, false, false, 1, '{shipment}', true, NULL, NULL, '{}', false),
  ('shipments.handover', 1, 'company', 'do_shipments_handover', 'shipments.dispatch', 'entity', 'normal', false, false, false, 200, '{courier,shipments}', true, NULL, NULL, '{}', false),
  ('shipments.record_attempt', 1, 'company', 'do_shipments_record_attempt', 'shipments.deliver', 'entity', 'normal', false, false, false, 1, '{shipment,result,note}', true, NULL, NULL, '{}', false),
  ('shipments.deliver', 1, 'company', 'do_shipments_deliver', 'shipments.deliver', 'entity', 'normal', false, false, false, 200, '{shipment,lines,store_credit,note}', true, NULL, NULL, '{}', false),
  ('shipments.mark_returning', 1, 'company', 'do_shipments_mark_returning', 'shipments.deliver', 'entity', 'normal', false, false, false, 1, '{shipment,reason,refusal_fee}', true, NULL, NULL, '{}', false),
  ('shipments.receive_return', 1, 'company', 'do_shipments_receive_return', 'shipments.receive_return', 'entity', 'normal', false, false, false, 500, '{shipment,scans,lines}', true, NULL, NULL, '{}', false),
  ('shipments.report_loss', 1, 'company', 'do_shipments_report_loss', 'shipments.report_loss', 'entity', 'high', true, false, false, 200, '{shipment,lines,reason,acknowledged}', true, NULL, NULL, '{}', false),
  ('shipments.inspect', 1, 'company', 'do_shipments_inspect', 'returns.inspect', 'entity', 'high', false, false, false, 1, '{shipment,line,qty,decision,amount,warehouse,reason}', true, NULL, NULL, '{}', false);
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;
