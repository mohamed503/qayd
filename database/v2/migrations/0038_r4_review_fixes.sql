-- مراجعة Claude لـ R4-4..R4-7 (V1–V9): إصلاحات على ما نفّذه Gemini، بلا تعديل 0001–0037.
SET LOCAL ROLE qayd_owner;

-- V1/V2: العكس يخرج الدفعة نفسها ولو كانت منتهية أو محظورة، والقطعة المعروفة تعود بمعرّفها.
CREATE OR REPLACE FUNCTION app_private.stock_apply(p_document uuid, p_type text, p_reversal boolean, p_lines jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  dir text;
  k bigint;
  l record;
  b record;
  q numeric;
  v numeric;
  ref numeric;
  res jsonb := '[]';
  n_lines integer;
  n_explicit integer;
  has_line boolean;
  today date;
  lot_res jsonb;
  ser_res jsonb;
  le jsonb;
  lid uuid;
  lno text;
  lexp date;
  lq numeric;
  lsum numeric;
  lot_row app.lots;
  lb_row app.lot_balances;
  first_fefo uuid;
  rem numeric;
  take numeric;
  lb record;
  se jsonb;
  su_id uuid;
  su_ids uuid[];
  su_row app.serial_units;
  v_sn text;
  v_im1 text;
  v_im2 text;
  v_uc numeric;
  spec_sum numeric;
  disp text;
  id_val text;
BEGIN
  SELECT t.direction INTO dir FROM app.stock_movement_types t WHERE t.key = p_type;
  IF dir IS NULL OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) = 0 OR jsonb_array_length(p_lines) > 500 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  n_lines := jsonb_array_length(p_lines);
  SELECT count(*) INTO n_explicit FROM jsonb_array_elements(p_lines) e WHERE e ? 'line';
  IF n_explicit <> 0 AND n_explicit <> n_lines THEN
    PERFORM app_private.invalid('lines');
  END IF;
  has_line := n_explicit = n_lines;
  IF has_line THEN
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) e
         WHERE jsonb_typeof(e -> 'line') IS DISTINCT FROM 'number'
            OR (e ->> 'line')::numeric <> floor((e ->> 'line')::numeric)
            OR (e ->> 'line')::numeric < 1 OR (e ->> 'line')::numeric > 32767)
       OR (SELECT count(DISTINCT (e ->> 'line')::integer) FROM jsonb_array_elements(p_lines) e) <> n_lines THEN
      PERFORM app_private.invalid('lines');
    END IF;
  END IF;
  IF p_reversal THEN
    dir := CASE dir WHEN 'in' THEN 'out' WHEN 'out' THEN 'in' ELSE dir END;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid, qty numeric, value numeric)
       WHERE x.warehouse IS NULL OR x.variant IS NULL OR x.qty IS NULL OR x.qty = 0 OR round(x.qty, 3) <> x.qty
         OR (dir = 'in' AND x.qty < 0) OR (dir = 'out' AND x.qty > 0) OR sign(x.value) = -sign(x.qty))
     OR (SELECT count(DISTINCT (x.warehouse, x.variant)) FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid)) <> n_lines THEN
    PERFORM app_private.invalid('lines');
  END IF;

  FOR k IN SELECT DISTINCT hashtextextended('stock:' || c::text || ':' || x.warehouse::text, 0) FROM jsonb_to_recordset(p_lines) x (warehouse uuid) ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock_shared(k);
  END LOOP;

  IF p_type <> 'count_adjust' AND EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid)
    JOIN app.warehouse_freezes f ON f.company_id = c AND f.warehouse_id = x.warehouse
    JOIN app.count_sessions cs ON cs.company_id = c AND cs.id = f.count_session_id
    WHERE cs.scope = 'warehouse'
       OR EXISTS (SELECT 1 FROM app.count_lines cl WHERE cl.company_id = c AND cl.session_id = cs.id AND cl.variant_id = x.variant)
  ) THEN
    RAISE EXCEPTION 'warehouse frozen by stock count' USING ERRCODE = 'QDSTA', DETAIL = 'WAREHOUSE_FROZEN';
  END IF;

  FOR l IN SELECT x.warehouse, x.variant, x.qty, w.status AS w_status, v2.status AS v_status, p.kind, p.status AS p_status
    FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid, qty numeric)
    LEFT JOIN app.warehouses w ON w.company_id = c AND w.id = x.warehouse
    LEFT JOIN app.product_variants v2 ON v2.company_id = c AND v2.id = x.variant
    LEFT JOIN app.products p ON p.company_id = c AND p.id = v2.product_id LOOP
    IF l.w_status IS NULL OR l.v_status IS NULL THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
    END IF;
    IF l.kind = 'service' THEN
      PERFORM app_private.invalid('lines');
    END IF;
    IF l.w_status <> 'active' OR (l.qty > 0 AND NOT p_reversal AND (l.v_status <> 'active' OR l.p_status <> 'active')) THEN
      RAISE EXCEPTION 'inactive warehouse or variant' USING ERRCODE = 'QDSTA';
    END IF;
  END LOOP;

  INSERT INTO app.stock_balances (company_id, warehouse_id, variant_id)
  SELECT c, x.warehouse, x.variant FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid) ORDER BY 2, 3
  ON CONFLICT DO NOTHING;
  PERFORM 1 FROM app.stock_balances s
  WHERE s.company_id = c AND (s.warehouse_id, s.variant_id) IN (SELECT x.warehouse, x.variant FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid))
  ORDER BY s.warehouse_id, s.variant_id FOR UPDATE;

  FOR l IN SELECT (e.x ->> 'warehouse')::uuid AS warehouse, (e.x ->> 'variant')::uuid AS variant,
      (e.x ->> 'qty')::numeric AS qty, (e.x ->> 'value')::numeric AS value,
      CASE WHEN has_line THEN (e.x ->> 'line')::smallint ELSE e.ord::smallint END AS line_no,
      e.x -> 'lots' AS lots, e.x -> 'serials' AS serials,
      p.track_lot, p.track_expiry, p.track_serial, p.valuation, p.min_shelf_days
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY e (x, ord)
    JOIN app.product_variants pv ON pv.company_id = c AND pv.id = (e.x ->> 'variant')::uuid
    JOIN app.products p ON p.company_id = c AND p.id = pv.product_id
    ORDER BY 1, 2 LOOP
    SELECT s.on_hand, s.value, s.seq, s.held_at, s.reserved INTO b FROM app.stock_balances s
    WHERE s.company_id = c AND s.warehouse_id = l.warehouse AND s.variant_id = l.variant;
    IF b.held_at IS NOT NULL THEN
      RAISE EXCEPTION 'stock balance held by integrity check' USING ERRCODE = 'QDSTA', DETAIL = 'STOCK_HELD';
    END IF;
    q := l.qty;
    IF q < 0 AND -q > b.on_hand THEN
      RAISE EXCEPTION 'insufficient stock' USING ERRCODE = 'QDSTA', DETAIL = 'INSUFFICIENT_STOCK';
    END IF;
    IF q < 0 AND b.on_hand + q < b.reserved THEN
      RAISE EXCEPTION 'below reserved' USING ERRCODE = 'QDSTA', DETAIL = 'BELOW_RESERVED';
    END IF;

    -- التحقق المسبق للسيريال وحساب قيمة specific قبل كتابة الحركة
    ser_res := NULL;
    spec_sum := NULL;
    su_ids := '{}';
    IF l.track_serial THEN
      IF q <> floor(q) OR l.serials IS NULL OR jsonb_typeof(l.serials) <> 'array' OR jsonb_array_length(l.serials) <> abs(q)::integer THEN
        PERFORM app_private.invalid('serials');
      END IF;
      IF q > 0 THEN
        spec_sum := 0;
        FOR se IN SELECT jsonb_array_elements(l.serials) LOOP
          IF jsonb_typeof(se) <> 'object' THEN PERFORM app_private.invalid('serials'); END IF;
          -- قطعة معروفة بمعرّفها (عكس صادر): تعود إلى المخزن بتكلفتها المسجلة
          IF se ? 'unit' THEN
            su_id := (se ->> 'unit')::uuid;
            SELECT * INTO su_row FROM app.serial_units u WHERE u.company_id = c AND u.id = su_id FOR UPDATE;
            IF su_row.id IS NULL OR su_row.variant_id <> l.variant THEN
              PERFORM app_private.invalid('serials');
            END IF;
            IF su_row.disposition = 'stock' THEN
              RAISE EXCEPTION 'serial already in stock' USING ERRCODE = 'QDSTA', DETAIL = 'SERIAL_IN_STOCK';
            END IF;
            IF l.valuation = 'specific' THEN
              spec_sum := spec_sum + coalesce(su_row.unit_cost, 0);
            END IF;
            UPDATE app.serial_units u SET disposition = 'stock', warehouse_id = l.warehouse, version = u.version + 1 WHERE u.company_id = c AND u.id = su_id;
            su_ids := array_append(su_ids, su_id);
            CONTINUE;
          END IF;
          v_sn := CASE WHEN se ? 'sn' AND nullif(btrim(se ->> 'sn'), '') IS NOT NULL THEN app_private.norm_serial(se ->> 'sn') END;
          v_im1 := CASE WHEN se ? 'imei1' AND nullif(btrim(se ->> 'imei1'), '') IS NOT NULL THEN app_private.norm_serial(se ->> 'imei1') END;
          v_im2 := CASE WHEN se ? 'imei2' AND nullif(btrim(se ->> 'imei2'), '') IS NOT NULL THEN app_private.norm_serial(se ->> 'imei2') END;
          IF v_sn IS NULL AND v_im1 IS NULL AND v_im2 IS NULL THEN
            PERFORM app_private.invalid('serials');
          END IF;
          IF (v_im1 IS NOT NULL AND NOT app_private.imei_ok(v_im1)) OR (v_im2 IS NOT NULL AND NOT app_private.imei_ok(v_im2)) THEN
            IF coalesce((se ->> 'imei_override')::boolean, false) AND char_length(btrim(coalesce(se ->> 'reason', ''))) >= 3 THEN
              PERFORM app_private.require('stock.lot_override', NULL, l.warehouse);
            ELSE
              PERFORM app_private.invalid('imei');
            END IF;
          END IF;
          v_uc := app_private.money_arg(se -> 'unit_cost', 'unit_cost');
          IF l.valuation = 'specific' THEN
            IF v_uc IS NULL THEN PERFORM app_private.invalid('unit_cost'); END IF;
            spec_sum := spec_sum + v_uc;
          END IF;
          -- هل القطعة موجودة مسبقاً (رجوع/إعادة شراء)؟
          SELECT si.unit_id INTO su_id FROM app.serial_identifiers si
          WHERE si.company_id = c AND si.value IN (v_sn, v_im1, v_im2) LIMIT 1;
          IF su_id IS NOT NULL THEN
            SELECT * INTO su_row FROM app.serial_units u WHERE u.company_id = c AND u.id = su_id FOR UPDATE;
            IF su_row.disposition = 'stock' THEN
              RAISE EXCEPTION 'serial already in stock' USING ERRCODE = 'QDSTA', DETAIL = 'SERIAL_IN_STOCK';
            END IF;
            IF su_row.variant_id <> l.variant THEN
              PERFORM app_private.invalid('serials');
            END IF;
            UPDATE app.serial_units u SET disposition = 'stock', warehouse_id = l.warehouse,
              unit_cost = CASE WHEN l.valuation = 'specific' THEN coalesce(v_uc, u.unit_cost) ELSE NULL END, version = u.version + 1
            WHERE u.company_id = c AND u.id = su_id;
          ELSE
            su_id := app_private.new_id();
            INSERT INTO app.serial_units (company_id, id, variant_id, warehouse_id, disposition, unit_cost)
            VALUES (c, su_id, l.variant, l.warehouse, 'stock', CASE WHEN l.valuation = 'specific' THEN v_uc END);
            IF v_sn IS NOT NULL THEN INSERT INTO app.serial_identifiers (company_id, unit_id, kind, value) VALUES (c, su_id, 'sn', v_sn); END IF;
            IF v_im1 IS NOT NULL THEN INSERT INTO app.serial_identifiers (company_id, unit_id, kind, value) VALUES (c, su_id, 'imei1', v_im1); END IF;
            IF v_im2 IS NOT NULL THEN INSERT INTO app.serial_identifiers (company_id, unit_id, kind, value) VALUES (c, su_id, 'imei2', v_im2); END IF;
          END IF;
          su_ids := array_append(su_ids, su_id);
        END LOOP;
        IF l.valuation = 'specific' THEN
          v := spec_sum;
        END IF;
      ELSE
        -- صادر سيريال: حلّ المعرّفات ثم قفل serial_units بترتيب المعرّف (L3)
        FOR se IN SELECT jsonb_array_elements(l.serials) LOOP
          su_id := NULL;
          IF jsonb_typeof(se) = 'string' THEN
            id_val := se #>> '{}';
            IF id_val ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
              SELECT u.id INTO su_id FROM app.serial_units u WHERE u.company_id = c AND u.id = id_val::uuid;
            END IF;
            IF su_id IS NULL THEN
              SELECT si.unit_id INTO su_id FROM app.serial_identifiers si WHERE si.company_id = c AND si.value = app_private.norm_serial(id_val);
            END IF;
          ELSIF jsonb_typeof(se) = 'object' THEN
            IF se ? 'unit' THEN su_id := (se ->> 'unit')::uuid;
            ELSE
              id_val := coalesce(se ->> 'value', se ->> 'sn', se ->> 'imei1', se ->> 'imei2');
              SELECT si.unit_id INTO su_id FROM app.serial_identifiers si WHERE si.company_id = c AND si.value = app_private.norm_serial(id_val);
            END IF;
          END IF;
          IF su_id IS NULL THEN
            RAISE EXCEPTION 'serial not in stock' USING ERRCODE = 'QDSTA', DETAIL = 'SERIAL_NOT_IN_STOCK';
          END IF;
          su_ids := array_append(su_ids, su_id);
        END LOOP;
        IF (SELECT count(DISTINCT x) FROM unnest(su_ids) x) <> array_length(su_ids, 1) THEN
          PERFORM app_private.invalid('serials');
        END IF;
        -- قفل serial_units بترتيب id (L3)
        PERFORM 1 FROM app.serial_units u WHERE u.company_id = c AND u.id = ANY (su_ids) ORDER BY u.id FOR UPDATE;
        disp := CASE p_type WHEN 'sale' THEN 'sold' WHEN 'loss' THEN 'lost' WHEN 'damage' THEN 'scrapped' WHEN 'purchase_return' THEN 'supplier' ELSE 'lost' END;
        spec_sum := 0;
        FOREACH su_id IN ARRAY (SELECT array_agg(x ORDER BY x) FROM unnest(su_ids) x) LOOP
          SELECT * INTO su_row FROM app.serial_units u WHERE u.company_id = c AND u.id = su_id;
          IF su_row.id IS NULL OR su_row.variant_id <> l.variant OR su_row.disposition <> 'stock' OR su_row.warehouse_id <> l.warehouse THEN
            RAISE EXCEPTION 'serial not in stock' USING ERRCODE = 'QDSTA', DETAIL = 'SERIAL_NOT_IN_STOCK';
          END IF;
          IF EXISTS (SELECT 1 FROM app.claim_serials cs WHERE cs.company_id = c AND cs.unit_id = su_id AND cs.open) THEN
            RAISE EXCEPTION 'serial reserved' USING ERRCODE = 'QDSTA', DETAIL = 'BELOW_RESERVED';
          END IF;
          IF l.valuation = 'specific' THEN
            spec_sum := spec_sum + coalesce(su_row.unit_cost, 0);
          END IF;
          UPDATE app.serial_units u SET disposition = disp, warehouse_id = NULL, version = u.version + 1 WHERE u.company_id = c AND u.id = su_id;
        END LOOP;
        IF l.valuation = 'specific' THEN
          v := -spec_sum;
        END IF;
      END IF;
      ser_res := to_jsonb(su_ids);
    ELSIF l.serials IS NOT NULL AND jsonb_typeof(l.serials) <> 'null' THEN
      PERFORM app_private.invalid('serials');
    END IF;

    IF NOT (l.track_serial AND l.valuation = 'specific') THEN
      IF l.value IS NOT NULL THEN
        v := l.value;
      ELSIF b.on_hand > 0 THEN
        v := round(b.value * q / b.on_hand, 3);
      ELSE
        SELECT r.cost INTO ref FROM app.variant_reference_costs r WHERE r.company_id = c AND r.variant_id = l.variant ORDER BY r.set_at DESC, r.id DESC LIMIT 1;
        IF ref IS NULL THEN
          PERFORM app_private.invalid('cost');
        END IF;
        v := round(ref * q, 3);
      END IF;
    END IF;
    IF b.on_hand + q = 0 THEN
      v := -b.value;
    END IF;
    IF b.value + v < 0 THEN
      RAISE EXCEPTION 'stock value below zero' USING ERRCODE = 'QDSTA', DETAIL = 'VALUE_BELOW_ZERO';
    END IF;
    INSERT INTO app.stock_movements (company_id, warehouse_id, variant_id, seq, document_id, line_no, qty_delta, value_delta, on_hand_after, value_after)
    VALUES (c, l.warehouse, l.variant, b.seq + 1, p_document, l.line_no, q, v, b.on_hand + q, b.value + v);
    UPDATE app.stock_balances s SET on_hand = b.on_hand + q, value = b.value + v, seq = b.seq + 1
    WHERE s.company_id = c AND s.warehouse_id = l.warehouse AND s.variant_id = l.variant;

    IF l.track_serial THEN
      INSERT INTO app.movement_serials (company_id, warehouse_id, variant_id, seq, unit_id)
      SELECT c, l.warehouse, l.variant, b.seq + 1, x FROM unnest(su_ids) x;
    END IF;

    lot_res := NULL;
    IF l.track_lot THEN
      lot_res := '[]'::jsonb;
      IF today IS NULL THEN
        today := app_private.company_today(c);
      END IF;
      IF q > 0 THEN
        IF l.lots IS NULL OR jsonb_typeof(l.lots) <> 'array' OR jsonb_array_length(l.lots) = 0 THEN
          PERFORM app_private.invalid('lots');
        END IF;
        lsum := 0;
        FOR le IN SELECT jsonb_array_elements(l.lots) LOOP
          lq := app_private.qty_arg(le -> 'qty', false);
          lsum := lsum + lq;
          lid := (le ->> 'lot')::uuid;
          lno := CASE WHEN le ? 'lot_no' THEN app_private.norm_lot_no(le ->> 'lot_no') END;
          lexp := CASE WHEN le ? 'expiry' AND nullif(le ->> 'expiry', '') IS NOT NULL THEN (le ->> 'expiry')::date END;
          IF lid IS NOT NULL THEN
            SELECT * INTO lot_row FROM app.lots lt WHERE lt.company_id = c AND lt.id = lid AND lt.variant_id = l.variant;
            IF lot_row.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
            IF lexp IS NOT NULL AND lot_row.expiry_date IS DISTINCT FROM lexp THEN PERFORM app_private.invalid('expiry'); END IF;
          ELSIF lno IS NOT NULL THEN
            SELECT * INTO lot_row FROM app.lots lt WHERE lt.company_id = c AND lt.variant_id = l.variant AND lt.lot_no = lno;
            IF lot_row.id IS NULL THEN
              IF l.track_expiry AND lexp IS NULL THEN PERFORM app_private.invalid('expiry'); END IF;
              lid := app_private.new_id();
              INSERT INTO app.lots (company_id, id, variant_id, lot_no, expiry_date) VALUES (c, lid, l.variant, lno, lexp) RETURNING * INTO lot_row;
            ELSE
              IF lexp IS NOT NULL AND lot_row.expiry_date IS DISTINCT FROM lexp THEN PERFORM app_private.invalid('expiry'); END IF;
              lid := lot_row.id;
            END IF;
          ELSE
            PERFORM app_private.invalid('lots');
          END IF;
          INSERT INTO app.lot_balances (company_id, warehouse_id, variant_id, lot_id) VALUES (c, l.warehouse, l.variant, lid) ON CONFLICT DO NOTHING;
          PERFORM 1 FROM app.lot_balances lb0 WHERE lb0.company_id = c AND lb0.warehouse_id = l.warehouse AND lb0.variant_id = l.variant AND lb0.lot_id = lid FOR UPDATE;
          UPDATE app.lot_balances lb0 SET on_hand = lb0.on_hand + lq WHERE lb0.company_id = c AND lb0.warehouse_id = l.warehouse AND lb0.variant_id = l.variant AND lb0.lot_id = lid;
          INSERT INTO app.movement_lots (company_id, warehouse_id, variant_id, seq, lot_id, qty_delta) VALUES (c, l.warehouse, l.variant, b.seq + 1, lid, lq);
          lot_res := lot_res || jsonb_build_object('lot', lid, 'qty', lq);
        END LOOP;
        IF lsum <> q THEN PERFORM app_private.invalid('lots'); END IF;
      ELSE
        PERFORM 1 FROM app.lot_balances lb0 WHERE lb0.company_id = c AND lb0.warehouse_id = l.warehouse AND lb0.variant_id = l.variant ORDER BY lb0.lot_id FOR UPDATE;
        IF l.lots IS NOT NULL AND jsonb_typeof(l.lots) = 'array' AND jsonb_array_length(l.lots) > 0 THEN
          lsum := 0;
          SELECT x.lot_id INTO first_fefo FROM app.lot_balances x JOIN app.lots lt ON lt.company_id = x.company_id AND lt.id = x.lot_id
          WHERE x.company_id = c AND x.warehouse_id = l.warehouse AND x.variant_id = l.variant AND x.on_hand - x.reserved > 0
            AND lt.status = 'ok' AND (lt.expiry_date IS NULL OR lt.expiry_date >= today + l.min_shelf_days)
          ORDER BY lt.expiry_date ASC NULLS LAST, x.lot_id ASC LIMIT 1;
          FOR le IN SELECT jsonb_array_elements(l.lots) LOOP
            lq := app_private.qty_arg(le -> 'qty', false);
            lsum := lsum + lq;
            lid := (le ->> 'lot')::uuid;
            IF lid IS NULL AND le ? 'lot_no' THEN
              SELECT lt.id INTO lid FROM app.lots lt WHERE lt.company_id = c AND lt.variant_id = l.variant AND lt.lot_no = app_private.norm_lot_no(le ->> 'lot_no');
            END IF;
            SELECT * INTO lot_row FROM app.lots lt WHERE lt.company_id = c AND lt.id = lid AND lt.variant_id = l.variant;
            IF lot_row.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
            IF (lot_row.status <> 'ok' OR (lot_row.expiry_date IS NOT NULL AND lot_row.expiry_date < today + l.min_shelf_days))
               AND NOT p_reversal AND p_type NOT IN ('damage', 'loss', 'adjustment', 'count_adjust', 'purchase_return', 'transfer_dispatch', 'transfer_receive') THEN
              RAISE EXCEPTION 'lot blocked or expired' USING ERRCODE = 'QDSTA', DETAIL = 'LOT_UNSELLABLE';
            END IF;
            IF p_type = 'sale' AND first_fefo IS NOT NULL AND lot_row.id <> first_fefo THEN
              PERFORM app_private.require('stock.lot_override', NULL, l.warehouse);
            END IF;
            SELECT * INTO lb_row FROM app.lot_balances lb0 WHERE lb0.company_id = c AND lb0.warehouse_id = l.warehouse AND lb0.variant_id = l.variant AND lb0.lot_id = lid;
            IF lb_row.lot_id IS NULL OR lb_row.on_hand - lb_row.reserved < lq THEN
              RAISE EXCEPTION 'lot not available' USING ERRCODE = 'QDSTA', DETAIL = 'NOT_AVAILABLE';
            END IF;
            UPDATE app.lot_balances lb0 SET on_hand = lb0.on_hand - lq WHERE lb0.company_id = c AND lb0.warehouse_id = l.warehouse AND lb0.variant_id = l.variant AND lb0.lot_id = lid;
            INSERT INTO app.movement_lots (company_id, warehouse_id, variant_id, seq, lot_id, qty_delta) VALUES (c, l.warehouse, l.variant, b.seq + 1, lid, -lq);
            lot_res := lot_res || jsonb_build_object('lot', lid, 'qty', lq);
          END LOOP;
          IF lsum <> -q THEN PERFORM app_private.invalid('lots'); END IF;
        ELSE
          rem := -q;
          FOR lb IN SELECT x.lot_id, (x.on_hand - x.reserved) AS avail
            FROM app.lot_balances x JOIN app.lots lt ON lt.company_id = x.company_id AND lt.id = x.lot_id
            WHERE x.company_id = c AND x.warehouse_id = l.warehouse AND x.variant_id = l.variant
              AND x.on_hand - x.reserved > 0 AND lt.status = 'ok' AND (lt.expiry_date IS NULL OR lt.expiry_date >= today + l.min_shelf_days)
            ORDER BY lt.expiry_date ASC NULLS LAST, x.lot_id ASC LOOP
            EXIT WHEN rem <= 0;
            take := least(rem, lb.avail);
            UPDATE app.lot_balances lb0 SET on_hand = lb0.on_hand - take WHERE lb0.company_id = c AND lb0.warehouse_id = l.warehouse AND lb0.variant_id = l.variant AND lb0.lot_id = lb.lot_id;
            INSERT INTO app.movement_lots (company_id, warehouse_id, variant_id, seq, lot_id, qty_delta) VALUES (c, l.warehouse, l.variant, b.seq + 1, lb.lot_id, -take);
            lot_res := lot_res || jsonb_build_object('lot', lb.lot_id, 'qty', take);
            rem := rem - take;
          END LOOP;
          IF rem > 0 THEN
            RAISE EXCEPTION 'not available in sellable lots' USING ERRCODE = 'QDSTA', DETAIL = 'NOT_AVAILABLE';
          END IF;
        END IF;
      END IF;
    ELSIF l.lots IS NOT NULL AND jsonb_typeof(l.lots) <> 'null' THEN
      PERFORM app_private.invalid('lots');
    END IF;

    res := res || (jsonb_build_object('line', l.line_no, 'warehouse', l.warehouse, 'variant', l.variant, 'qty', q, 'value', v, 'seq', b.seq + 1)
      || CASE WHEN lot_res IS NOT NULL THEN jsonb_build_object('lots', lot_res) ELSE '{}' END
      || CASE WHEN ser_res IS NOT NULL THEN jsonb_build_object('serials', ser_res) ELSE '{}' END);
  END LOOP;
  RETURN res;
END $$;

-- V1/V2: العكس يمرر دفعات الحركة الأصلية وقطعها صراحة (لا FEFO ولا رفض لنقص التفصيل).
CREATE OR REPLACE FUNCTION app_private.do_stock_reverse(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  src uuid := (p ->> 'document')::uuid;
  o app.stock_documents;
  d uuid := app_private.new_id();
  l jsonb;
  w uuid;
BEGIN
  SELECT * INTO o FROM app.stock_documents x WHERE x.company_id = c AND x.id = src FOR UPDATE;
  IF o.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('warehouse', m.warehouse_id, 'variant', m.variant_id, 'qty', -m.qty_delta, 'value', -m.value_delta)
      || coalesce((SELECT jsonb_build_object('lots', jsonb_agg(jsonb_build_object('lot', ml.lot_id, 'qty', abs(ml.qty_delta)) ORDER BY ml.lot_id))
           FROM app.movement_lots ml WHERE ml.company_id = c AND ml.warehouse_id = m.warehouse_id AND ml.variant_id = m.variant_id AND ml.seq = m.seq HAVING count(*) > 0), '{}'::jsonb)
      || coalesce((SELECT jsonb_build_object('serials', jsonb_agg(CASE WHEN m.qty_delta > 0 THEN to_jsonb(ms.unit_id::text) ELSE jsonb_build_object('unit', ms.unit_id) END ORDER BY ms.unit_id))
           FROM app.movement_serials ms WHERE ms.company_id = c AND ms.warehouse_id = m.warehouse_id AND ms.variant_id = m.variant_id AND ms.seq = m.seq HAVING count(*) > 0), '{}'::jsonb)
    ORDER BY m.line_no)
  INTO l FROM app.stock_movements m WHERE m.company_id = c AND m.document_id = src;
  FOR w IN SELECT DISTINCT (x ->> 'warehouse')::uuid FROM jsonb_array_elements(l) x LOOP
    PERFORM app_private.require_stock('inventory.adjust', w, (SELECT jsonb_agg(x) FROM jsonb_array_elements(l) x WHERE (x ->> 'warehouse')::uuid = w));
  END LOOP;
  IF o.reverses_id IS NOT NULL OR NOT (SELECT t.manual FROM app.stock_movement_types t WHERE t.key = o.type) THEN
    RAISE EXCEPTION 'document cannot be reversed' USING ERRCODE = 'QDSTA', DETAIL = 'NOT_REVERSIBLE';
  END IF;
  IF EXISTS (SELECT 1 FROM app.stock_documents x WHERE x.company_id = c AND x.reverses_id = src) THEN
    RAISE EXCEPTION 'document already reversed' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_REVERSED';
  END IF;
  PERFORM app_private.stock_apply(d, o.type, true, l);
  PERFORM app_private.stock_document(d, o.type, o.branch_id, p_op, src);
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_reversed', d);
  RETURN app_private.res('stock_document', d, 1);
END $$;

-- V4: جرد المتغير لا يشمل صنفاً بدفعات أو سيريال (جرده بالدفعة أو بالقطعة غير مبني بعد).
CREATE OR REPLACE FUNCTION app_private.do_counts_start(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  w uuid := (p ->> 'warehouse')::uuid;
  pol text := p ->> 'policy';
  sc text := p ->> 'scope';
  vars jsonb := p -> 'variants';
  wh app.warehouses;
  s_id uuid := app_private.new_id();
  y integer := app_private.company_year();
  acts uuid[] := '{}';
BEGIN
  IF pol IS NULL OR pol NOT IN ('freeze', 'live') THEN
    PERFORM app_private.invalid('policy');
  END IF;
  IF sc IS NULL OR sc NOT IN ('warehouse', 'lines') THEN
    PERFORM app_private.invalid('scope');
  END IF;
  SELECT * INTO wh FROM app.warehouses x WHERE x.company_id = c AND x.id = w;
  IF wh.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF sc = 'lines' THEN
    IF jsonb_typeof(vars) IS DISTINCT FROM 'array' OR jsonb_array_length(vars) = 0 OR jsonb_array_length(vars) > 500 THEN
      PERFORM app_private.invalid('variants');
    END IF;
    IF (SELECT count(DISTINCT e #>> '{}') FROM jsonb_array_elements(vars) e) <> jsonb_array_length(vars) THEN
      PERFORM app_private.invalid('variants');
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(vars) e(v) LEFT JOIN app.product_variants pv ON pv.company_id = c AND pv.id = e.v::uuid WHERE pv.id IS NULL) THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(vars) e(v) JOIN app.product_variants pv ON pv.company_id = c AND pv.id = e.v::uuid
         JOIN app.products pr ON pr.company_id = c AND pr.id = pv.product_id WHERE pr.kind = 'service') THEN
      PERFORM app_private.invalid('variants');
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(vars) e(v) JOIN app.product_variants pv ON pv.company_id = c AND pv.id = e.v::uuid
         JOIN app.products pr ON pr.company_id = c AND pr.id = pv.product_id WHERE pr.track_lot OR pr.track_serial) THEN
      RAISE EXCEPTION 'tracked variants are counted by lot or unit' USING ERRCODE = 'QDSTA', DETAIL = 'TRACKED_COUNT_UNSUPPORTED';
    END IF;
    SELECT ARRAY(SELECT DISTINCT pr.activity_id FROM jsonb_array_elements_text(vars) e(v)
      JOIN app.product_variants pv ON pv.company_id = c AND pv.id = e.v::uuid
      JOIN app.products pr ON pr.company_id = c AND pr.id = pv.product_id WHERE pr.activity_id IS NOT NULL ORDER BY 1) INTO acts;
  ELSE
    IF vars IS NOT NULL AND jsonb_typeof(vars) <> 'null' THEN
      PERFORM app_private.invalid('variants');
    END IF;
  END IF;

  PERFORM app_private.require('audit.count', NULL, w, NULL, acts);
  IF wh.status <> 'active' THEN
    RAISE EXCEPTION 'inactive warehouse' USING ERRCODE = 'QDSTA';
  END IF;

  -- L2 حصري على المخزن
  PERFORM pg_advisory_xact_lock(hashtextextended('stock:' || c::text || ':' || w::text, 0));

  IF EXISTS (SELECT 1 FROM app.count_sessions cs WHERE cs.company_id = c AND cs.warehouse_id = w AND cs.status = 'open') THEN
    RAISE EXCEPTION 'count session already open' USING ERRCODE = 'QDSTA', DETAIL = 'COUNT_OPEN';
  END IF;

  INSERT INTO app.count_sessions (company_id, id, warehouse_id, branch_id, year, no, policy, scope, status, started_by)
  VALUES (c, s_id, w, wh.home_branch_id, y, app_private.next_document_no(wh.home_branch_id, 'count', y), pol, sc, 'open', app.user_id());

  IF sc = 'warehouse' THEN
    INSERT INTO app.count_lines (company_id, session_id, variant_id, snapshot_qty, snapshot_seq)
    SELECT c, s_id, sb.variant_id, sb.on_hand, sb.seq FROM app.stock_balances sb
    WHERE sb.company_id = c AND sb.warehouse_id = w ORDER BY sb.variant_id;
  ELSE
    INSERT INTO app.stock_balances (company_id, warehouse_id, variant_id)
    SELECT c, w, e.v::uuid FROM jsonb_array_elements_text(vars) e(v) ORDER BY 3 ON CONFLICT DO NOTHING;
    INSERT INTO app.count_lines (company_id, session_id, variant_id, snapshot_qty, snapshot_seq)
    SELECT c, s_id, sb.variant_id, sb.on_hand, sb.seq FROM app.stock_balances sb
    WHERE sb.company_id = c AND sb.warehouse_id = w AND sb.variant_id = ANY (ARRAY(SELECT e.v::uuid FROM jsonb_array_elements_text(vars) e(v)))
    ORDER BY sb.variant_id;
  END IF;

  IF pol = 'freeze' THEN
    INSERT INTO app.warehouse_freezes (company_id, warehouse_id, count_session_id) VALUES (c, w, s_id);
  END IF;

  PERFORM app_private.record_company_event(c, app.user_id(), 'count_started', s_id);
  RETURN app_private.res('count', s_id, 1);
END $$;

CREATE OR REPLACE FUNCTION app_private.do_counts_record(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  cs app.count_sessions;
  x jsonb;
  v uuid;
  q numeric;
  cl app.count_lines;
  exp_q numeric;
  c_seq bigint;
BEGIN
  IF jsonb_typeof(p -> 'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'lines') = 0 OR jsonb_array_length(p -> 'lines') > 500 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  IF (SELECT count(DISTINCT e ->> 'variant') FROM jsonb_array_elements(p -> 'lines') e) <> jsonb_array_length(p -> 'lines') THEN
    PERFORM app_private.invalid('lines');
  END IF;

  SELECT * INTO cs FROM app.count_sessions s WHERE s.company_id = c AND s.id = (p ->> 'session')::uuid FOR UPDATE;
  IF cs.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require_stock('audit.count', cs.warehouse_id, p -> 'lines');
  IF cs.status <> 'open' THEN
    RAISE EXCEPTION 'count session is %', cs.status USING ERRCODE = 'QDSTA', DETAIL = 'INVALID_STATUS';
  END IF;

  FOR x IN SELECT jsonb_array_elements(p -> 'lines') LOOP
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - '{variant,qty}'::text[]) <> '{}'::jsonb
       OR jsonb_typeof(x -> 'variant') IS DISTINCT FROM 'string' OR jsonb_typeof(x -> 'qty') IS DISTINCT FROM 'number' THEN
      PERFORM app_private.invalid('lines');
    END IF;
    v := (x ->> 'variant')::uuid;
    q := (x ->> 'qty')::numeric;
    IF q < 0 OR q > 99999999999.999 OR round(q, 3) <> q THEN
      PERFORM app_private.invalid('lines');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.product_variants pv JOIN app.products pr ON pr.company_id = c AND pr.id = pv.product_id
         WHERE pv.company_id = c AND pv.id = v AND pr.kind <> 'service') THEN
      IF NOT EXISTS (SELECT 1 FROM app.product_variants pv WHERE pv.company_id = c AND pv.id = v) THEN
        RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
      END IF;
      PERFORM app_private.invalid('lines');
    END IF;

    IF EXISTS (SELECT 1 FROM app.product_variants pv JOIN app.products pr ON pr.company_id = c AND pr.id = pv.product_id
         WHERE pv.company_id = c AND pv.id = v AND (pr.track_lot OR pr.track_serial)) THEN
      RAISE EXCEPTION 'tracked variants are counted by lot or unit' USING ERRCODE = 'QDSTA', DETAIL = 'TRACKED_COUNT_UNSUPPORTED';
    END IF;

    SELECT * INTO cl FROM app.count_lines t WHERE t.company_id = c AND t.session_id = cs.id AND t.variant_id = v;
    IF cl.variant_id IS NULL THEN
      IF cs.scope = 'warehouse' THEN
        INSERT INTO app.count_lines (company_id, session_id, variant_id, snapshot_qty, snapshot_seq) VALUES (c, cs.id, v, 0, 0) RETURNING * INTO cl;
      ELSE
        PERFORM app_private.invalid('lines');
      END IF;
    END IF;

    IF cs.policy = 'live' THEN
      SELECT coalesce(sb.on_hand, 0), coalesce(sb.seq, 0) INTO exp_q, c_seq
      FROM (SELECT 1) d LEFT JOIN app.stock_balances sb ON sb.company_id = c AND sb.warehouse_id = cs.warehouse_id AND sb.variant_id = v;
    ELSE
      exp_q := cl.snapshot_qty;
      c_seq := cl.snapshot_seq;
    END IF;

    UPDATE app.count_lines t SET counted_qty = q, expected_qty = exp_q, counted_seq = c_seq, counted_by = app.user_id(), counted_at = now(), delta = q - exp_q
    WHERE t.company_id = c AND t.session_id = cs.id AND t.variant_id = v;
  END LOOP;

  UPDATE app.count_sessions s SET version = s.version + 1 WHERE s.company_id = c AND s.id = cs.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'count_recorded', cs.id);
  RETURN app_private.res('count', cs.id, cs.version + 1);
END $$;

-- V3/V4/V10: اعتماد الجرد — الحجوزات المحررة تُقفل قبل L2 (ترتيب أقفال أوامر الحجز نفسه: الحجز ثم المخزن)،
-- والفروق تُطبق بمستند واحد على دفعات ≤500 سطر بأرقام سطور صريحة، والصنف المتتبع يُرفض.
CREATE OR REPLACE FUNCTION app_private.do_counts_approve(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  cs app.count_sessions;
  acts uuid[];
  rel jsonb := coalesce(p -> 'release', '[]'::jsonb);
  costs jsonb := coalesce(p -> 'costs', '[]'::jsonb);
  rids uuid[] := '{}';
  rid uuid;
  r app.reservations;
  cids uuid[];
  adj jsonb := '[]';
  cl record;
  uc numeric;
  n integer := 0;
  i integer;
  d uuid;
BEGIN
  SELECT * INTO cs FROM app.count_sessions s WHERE s.company_id = c AND s.id = (p ->> 'session')::uuid FOR UPDATE;
  IF cs.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT ARRAY(SELECT DISTINCT pr.activity_id FROM app.count_lines t
    JOIN app.product_variants pv ON pv.company_id = c AND pv.id = t.variant_id
    JOIN app.products pr ON pr.company_id = c AND pr.id = pv.product_id
    WHERE t.company_id = c AND t.session_id = cs.id AND t.counted_qty IS NOT NULL AND pr.activity_id IS NOT NULL ORDER BY 1) INTO acts;
  PERFORM app_private.require('audit.approve', NULL, cs.warehouse_id, NULL, acts);
  IF cs.status <> 'open' THEN
    RAISE EXCEPTION 'count session is %', cs.status USING ERRCODE = 'QDSTA', DETAIL = 'INVALID_STATUS';
  END IF;
  PERFORM app_private.sod_check_document('audit.approve', 'audit.count', cs.started_by, p ->> 'reason');
  IF EXISTS (SELECT 1 FROM app.count_lines t JOIN app.product_variants pv ON pv.company_id = c AND pv.id = t.variant_id
       JOIN app.products pr ON pr.company_id = c AND pr.id = pv.product_id
       WHERE t.company_id = c AND t.session_id = cs.id AND t.counted_qty IS NOT NULL AND t.delta <> 0 AND (pr.track_lot OR pr.track_serial)) THEN
    RAISE EXCEPTION 'tracked variants are counted by lot or unit' USING ERRCODE = 'QDSTA', DETAIL = 'TRACKED_COUNT_UNSUPPORTED';
  END IF;

  -- الحجوزات المطلوب تحريرها: تُقفل بترتيب المعرّف قبل L2
  IF jsonb_typeof(rel) = 'array' AND jsonb_array_length(rel) > 0 THEN
    SELECT array_agg(DISTINCT e.v::uuid ORDER BY e.v::uuid) INTO rids FROM jsonb_array_elements_text(rel) e(v);
    FOREACH rid IN ARRAY rids LOOP
      SELECT * INTO r FROM app.reservations x WHERE x.company_id = c AND x.id = rid AND x.warehouse_id = cs.warehouse_id FOR UPDATE;
      IF r.id IS NULL THEN
        RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
      END IF;
      IF r.hold_status NOT IN ('held', 'confirmed') THEN
        RAISE EXCEPTION 'reservation is %', r.hold_status USING ERRCODE = 'QDSTA';
      END IF;
    END LOOP;
  END IF;

  -- L2 حصري على المخزن
  PERFORM pg_advisory_xact_lock(hashtextextended('stock:' || c::text || ':' || cs.warehouse_id::text, 0));

  -- أرصدة السطور المعدودة ومتغيرات claims الحجوزات بالترتيب
  INSERT INTO app.stock_balances (company_id, warehouse_id, variant_id)
  SELECT c, cs.warehouse_id, t.variant_id FROM app.count_lines t
  WHERE t.company_id = c AND t.session_id = cs.id AND t.counted_qty IS NOT NULL AND t.delta <> 0 ORDER BY t.variant_id
  ON CONFLICT DO NOTHING;
  PERFORM 1 FROM app.stock_balances sb
  WHERE sb.company_id = c AND sb.warehouse_id = cs.warehouse_id
    AND (sb.variant_id IN (SELECT t.variant_id FROM app.count_lines t WHERE t.company_id = c AND t.session_id = cs.id AND t.counted_qty IS NOT NULL)
      OR sb.variant_id IN (SELECT s.variant_id FROM app.stock_claims s WHERE s.company_id = c AND s.reservation_id = ANY (rids) AND s.warehouse_id = cs.warehouse_id AND s.open > 0))
  ORDER BY sb.variant_id FOR UPDATE;

  FOREACH rid IN ARRAY rids LOOP
    SELECT coalesce(array_agg(s.id ORDER BY s.id), '{}') INTO cids FROM app.stock_claims s
    WHERE s.company_id = c AND s.reservation_id = rid AND s.warehouse_id = cs.warehouse_id AND s.open > 0;
    PERFORM app_private.claims_close(c, cids);
    UPDATE app.reservations x SET hold_status = 'released', confirm_by = NULL, overdue_at = NULL, closed_at = now(), version = x.version + 1
    WHERE x.company_id = c AND x.id = rid;
    PERFORM app_private.reservation_event(c, rid, 'released', app.user_id(), 'count');
  END LOOP;

  FOR cl IN SELECT t.variant_id, t.delta FROM app.count_lines t
    WHERE t.company_id = c AND t.session_id = cs.id AND t.counted_qty IS NOT NULL AND t.delta <> 0 ORDER BY t.variant_id LOOP
    n := n + 1;
    uc := NULL;
    IF cl.delta > 0 AND jsonb_typeof(costs) = 'array' THEN
      SELECT (e ->> 'unit_cost')::numeric INTO uc FROM jsonb_array_elements(costs) e WHERE (e ->> 'variant')::uuid = cl.variant_id LIMIT 1;
    END IF;
    adj := adj || jsonb_build_object('warehouse', cs.warehouse_id, 'variant', cl.variant_id, 'qty', cl.delta, 'line', n,
      'value', CASE WHEN uc IS NOT NULL THEN round(cl.delta * uc, 3) END);
  END LOOP;
  IF n > 32767 THEN
    PERFORM app_private.invalid('lines');
  END IF;

  IF n > 0 THEN
    d := app_private.new_id();
    i := 0;
    WHILE i < n LOOP
      PERFORM app_private.stock_apply(d, 'count_adjust', false,
        (SELECT jsonb_agg(x.e ORDER BY x.o) FROM jsonb_array_elements(adj) WITH ORDINALITY x (e, o) WHERE x.o > i AND x.o <= i + 500));
      i := i + 500;
    END LOOP;
    PERFORM app_private.stock_document(d, 'count_adjust', cs.branch_id, p_op, NULL);
  END IF;

  DELETE FROM app.warehouse_freezes f WHERE f.company_id = c AND f.warehouse_id = cs.warehouse_id AND f.count_session_id = cs.id;

  UPDATE app.count_sessions s SET status = 'approved', approved_by = app.user_id(), approved_at = now(), document_id = d, version = s.version + 1
  WHERE s.company_id = c AND s.id = cs.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'count_approved', cs.id);
  RETURN app_private.res('count', cs.id, cs.version + 1);
END $$;


-- V5: تحويل صنف بسيريال يحتاج اختيار القطع، وهو غير مبني: يُرفض عند الإنشاء بدل تحويل معتمد لا يُرسل.
CREATE OR REPLACE FUNCTION app_private.do_transfers_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  fw uuid := (p ->> 'from')::uuid;
  tw uuid := (p ->> 'to')::uuid;
  trw uuid := (p ->> 'transit')::uuid;
  w_from app.warehouses;
  w_to app.warehouses;
  w_tr app.warehouses;
  tr_cnt integer;
  v_id uuid := app_private.new_id();
  l jsonb := '[]';
  x jsonb;
  i integer := 0;
  y integer := app_private.company_year();
BEGIN
  IF jsonb_typeof(p -> 'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'lines') = 0 OR jsonb_array_length(p -> 'lines') > 500 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR x IN SELECT jsonb_array_elements(p -> 'lines') LOOP
    i := i + 1;
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - '{variant,qty}'::text[]) <> '{}'::jsonb OR jsonb_typeof(x -> 'variant') IS DISTINCT FROM 'string' THEN
      PERFORM app_private.invalid('lines');
    END IF;
    l := l || jsonb_build_object('line', i, 'variant', x ->> 'variant', 'qty', app_private.qty_arg(x -> 'qty', false));
  END LOOP;
  IF (SELECT count(DISTINCT e ->> 'variant') FROM jsonb_array_elements(l) e) <> i THEN
    PERFORM app_private.invalid('lines');
  END IF;

  PERFORM app_private.require_stock('transfers.create', fw, l);

  SELECT * INTO w_from FROM app.warehouses w WHERE w.company_id = c AND w.id = fw;
  SELECT * INTO w_to FROM app.warehouses w WHERE w.company_id = c AND w.id = tw;
  IF w_from.id IS NULL OR w_to.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF fw = tw OR w_from.kind = 'transit' OR w_to.kind = 'transit' THEN
    PERFORM app_private.invalid('to');
  END IF;
  IF w_from.status <> 'active' OR w_to.status <> 'active' THEN
    RAISE EXCEPTION 'inactive warehouse' USING ERRCODE = 'QDSTA';
  END IF;

  IF trw IS NOT NULL THEN
    SELECT * INTO w_tr FROM app.warehouses w WHERE w.company_id = c AND w.id = trw;
    IF w_tr.id IS NULL THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
    END IF;
    IF w_tr.kind <> 'transit' OR trw IN (fw, tw) THEN
      PERFORM app_private.invalid('transit');
    END IF;
    IF w_tr.status <> 'active' THEN
      RAISE EXCEPTION 'inactive warehouse' USING ERRCODE = 'QDSTA';
    END IF;
  ELSE
    SELECT count(*), min(w.id::text)::uuid INTO tr_cnt, trw
    FROM app.warehouses w WHERE w.company_id = c AND w.home_branch_id = w_from.home_branch_id AND w.kind = 'transit' AND w.status = 'active';
    IF tr_cnt <> 1 OR trw IS NULL THEN
      PERFORM app_private.invalid('transit');
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(l) e (variant uuid) LEFT JOIN app.product_variants v ON v.company_id = c AND v.id = e.variant WHERE v.id IS NULL) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(l) e (variant uuid) JOIN app.product_variants v ON v.company_id = c AND v.id = e.variant
       JOIN app.products pr ON pr.company_id = c AND pr.id = v.product_id WHERE pr.kind = 'service') THEN
    PERFORM app_private.invalid('lines');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(l) e (variant uuid) JOIN app.product_variants v ON v.company_id = c AND v.id = e.variant
       JOIN app.products pr ON pr.company_id = c AND pr.id = v.product_id WHERE pr.track_serial) THEN
    RAISE EXCEPTION 'serial transfers need unit selection' USING ERRCODE = 'QDSTA', DETAIL = 'SERIAL_TRANSFER_UNSUPPORTED';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(l) e (variant uuid) JOIN app.product_variants v ON v.company_id = c AND v.id = e.variant
       JOIN app.products pr ON pr.company_id = c AND pr.id = v.product_id WHERE v.status <> 'active' OR pr.status <> 'active') THEN
    RAISE EXCEPTION 'inactive variant' USING ERRCODE = 'QDSTA';
  END IF;

  INSERT INTO app.stock_transfers (company_id, id, from_warehouse_id, to_warehouse_id, transit_warehouse_id, branch_id, year, no, status, note, created_by)
  VALUES (c, v_id, fw, tw, trw, w_from.home_branch_id, y, app_private.next_document_no(w_from.home_branch_id, 'transfer', y), 'draft', nullif(btrim(p ->> 'note'), ''), app.user_id());
  INSERT INTO app.stock_transfer_lines (company_id, transfer_id, line_no, variant_id, qty)
  SELECT c, v_id, e.line, e.variant, e.qty FROM jsonb_to_recordset(l) e (line smallint, variant uuid, qty numeric);

  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_transfer_created', v_id);
  RETURN app_private.res('transfer', v_id, 1);
END $$;

CREATE OR REPLACE FUNCTION app_private.do_stock_requests_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  IF k = 'ship_here' AND EXISTS (SELECT 1 FROM jsonb_to_recordset(l) e (variant uuid) JOIN app.product_variants v ON v.company_id = c AND v.id = e.variant
       JOIN app.products pr ON pr.company_id = c AND pr.id = v.product_id WHERE pr.track_serial) THEN
    RAISE EXCEPTION 'serial transfers need unit selection' USING ERRCODE = 'QDSTA', DETAIL = 'SERIAL_TRANSFER_UNSUPPORTED';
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

-- V9: إلغاء التحويل المرتبط بطلب شحن يحرر الطلب أيضاً.
CREATE OR REPLACE FUNCTION app_private.do_transfers_cancel(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  tr app.stock_transfers;
  acts uuid[];
  l jsonb;
  why text := nullif(btrim(p ->> 'reason'), '');
  rq uuid;
  sr app.stock_requests;
BEGIN
  IF why IS NULL OR char_length(why) < 3 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  -- الطلب المرتبط يُقفل قبل التحويل (الترتيب نفسه في stock_requests.cancel)
  SELECT x.request_id INTO rq FROM app.stock_transfers x WHERE x.company_id = c AND x.id = (p ->> 'transfer')::uuid;
  IF rq IS NOT NULL THEN
    SELECT * INTO sr FROM app.stock_requests x WHERE x.company_id = c AND x.id = rq FOR UPDATE;
  END IF;
  SELECT * INTO tr FROM app.stock_transfers x WHERE x.company_id = c AND x.id = (p ->> 'transfer')::uuid FOR UPDATE;
  IF tr.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('warehouse', tr.from_warehouse_id, 'variant', tl.variant_id))
  INTO l FROM app.stock_transfer_lines tl WHERE tl.company_id = c AND tl.transfer_id = tr.id;
  acts := app_private.variant_activities(l);
  IF NOT (app_private.can('transfers.create', NULL, tr.from_warehouse_id, NULL, acts)
       OR app_private.can('transfers.approve', NULL, tr.from_warehouse_id, NULL, acts)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF tr.status = 'dispatched' THEN
    RAISE EXCEPTION 'transfer already dispatched' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_DISPATCHED';
  END IF;
  IF tr.status NOT IN ('draft', 'approved') THEN
    RAISE EXCEPTION 'transfer is %', tr.status USING ERRCODE = 'QDSTA', DETAIL = 'INVALID_STATUS';
  END IF;
  IF tr.status = 'approved' THEN
    PERFORM app_private.lock_stock(c, l);
    PERFORM app_private.claims_close(c, ARRAY(SELECT s.id FROM app.stock_claims s WHERE s.company_id = c AND s.transfer_id = tr.id AND s.open > 0));
  END IF;
  UPDATE app.stock_transfers x SET status = 'cancelled', cancelled_by = app.user_id(), cancelled_at = now(), cancel_reason = why, version = x.version + 1
  WHERE x.company_id = c AND x.id = tr.id;
  IF sr.id IS NOT NULL AND sr.status = 'shipped' THEN
    UPDATE app.stock_requests x SET status = 'released', note = why, version = x.version + 1 WHERE x.company_id = c AND x.id = sr.id;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_transfer_cancelled', tr.id);
  RETURN app_private.res('transfer', tr.id, tr.version + 1);
END $$;

-- V7: swap_lot — الأرصدة تُقفل قبل الـclaim (ترتيب الأقفال)، والتبديل يغلق الـclaim ويفتح غيره بالدفعة المطلوبة
-- (كما يفعل reallocate)، فالعودة إلى دفعة سابقة لا تصطدم بثبات qty في claim_lots.
CREATE OR REPLACE FUNCTION app_private.do_reservations_swap_lot(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.reservations := app_private.guard_reservation((p ->> 'reservation')::uuid, 'reservations.handover');
  ln smallint := (p ->> 'line')::smallint;
  target_lot uuid := (p ->> 'lot')::uuid;
  sc app.stock_claims;
  lt app.lots;
  pr record;
  today date := app_private.company_today(c);
  lb_new app.lot_balances;
  own numeric;
  q numeric;
  nc uuid := app_private.new_id();
BEGIN
  IF r.hold_status NOT IN ('held', 'confirmed') THEN
    RAISE EXCEPTION 'reservation is %', r.hold_status USING ERRCODE = 'QDSTA';
  END IF;
  SELECT * INTO sc FROM app.stock_claims s WHERE s.company_id = c AND s.reservation_id = r.id AND s.line_no = ln AND s.open > 0;
  IF sc.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO lt FROM app.lots x WHERE x.company_id = c AND x.id = target_lot AND x.variant_id = sc.variant_id;
  IF lt.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  SELECT p0.min_shelf_days INTO pr FROM app.product_variants pv JOIN app.products p0 ON p0.company_id = pv.company_id AND p0.id = pv.product_id
  WHERE pv.company_id = c AND pv.id = sc.variant_id;
  IF lt.status <> 'ok' OR (lt.expiry_date IS NOT NULL AND lt.expiry_date < today + pr.min_shelf_days) THEN
    RAISE EXCEPTION 'target lot unsellable' USING ERRCODE = 'QDSTA', DETAIL = 'LOT_UNSELLABLE';
  END IF;

  PERFORM app_private.lock_stock(c, jsonb_build_array(jsonb_build_object('warehouse', sc.warehouse_id, 'variant', sc.variant_id)));
  PERFORM 1 FROM app.lot_balances lb WHERE lb.company_id = c AND lb.warehouse_id = sc.warehouse_id AND lb.variant_id = sc.variant_id
  ORDER BY lb.lot_id FOR UPDATE;
  SELECT * INTO sc FROM app.stock_claims s WHERE s.company_id = c AND s.id = sc.id FOR UPDATE;
  IF sc.open <= 0 THEN
    RAISE EXCEPTION 'claim closed' USING ERRCODE = 'QDSTA';
  END IF;
  q := sc.open;
  SELECT coalesce(sum(x.open), 0) INTO own FROM app.claim_lots x WHERE x.company_id = c AND x.claim_id = sc.id AND x.lot_id = target_lot;
  SELECT * INTO lb_new FROM app.lot_balances lb WHERE lb.company_id = c AND lb.warehouse_id = sc.warehouse_id AND lb.variant_id = sc.variant_id AND lb.lot_id = target_lot;
  IF lb_new.lot_id IS NULL OR lb_new.on_hand - lb_new.reserved + own < q THEN
    RAISE EXCEPTION 'target lot not available' USING ERRCODE = 'QDSTA', DETAIL = 'NOT_AVAILABLE';
  END IF;

  PERFORM app_private.claims_close(c, ARRAY[sc.id]);
  INSERT INTO app.stock_claims (company_id, id, warehouse_id, variant_id, kind, qty, reservation_id, line_no)
  VALUES (c, nc, sc.warehouse_id, sc.variant_id, 'reservation', q, sc.reservation_id, sc.line_no);
  UPDATE app.stock_balances s SET reserved = s.reserved + q WHERE s.company_id = c AND s.warehouse_id = sc.warehouse_id AND s.variant_id = sc.variant_id;
  INSERT INTO app.claim_lots (company_id, claim_id, lot_id, qty) VALUES (c, nc, target_lot, q);
  UPDATE app.lot_balances lb SET reserved = lb.reserved + q
  WHERE lb.company_id = c AND lb.warehouse_id = sc.warehouse_id AND lb.variant_id = sc.variant_id AND lb.lot_id = target_lot;

  PERFORM app_private.record_company_event(c, app.user_id(), 'reservation_lot_swapped', r.id);
  RETURN app_private.res('reservation', r.id, r.version);
END $$;

-- V6: تفعيل التتبع — السيريال مبني الآن (§5 من الخطة): قطع بعدد الرصيد لكل (مخزن، متغير)، ومجموع تكلفتها = القيمة لـ specific.
-- قبل هذا كان تفعيل السيريال لصنف له رصيد يمر بلا قطع، فيبقى الرصيد غير قابل للبيع ويخالف ثابت العدد.
CREATE OR REPLACE FUNCTION app_private.do_catalog_enable_tracking(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  pid uuid := (p ->> 'product')::uuid;
  pr app.products;
  t_lot boolean;
  t_exp boolean;
  t_ser boolean;
  t_val text;
  t_min smallint;
  new_lot boolean;
  new_ser boolean;
  w_ids uuid[];
  w uuid;
  k bigint;
  wh_obj jsonb;
  ln_obj jsonb;
  le jsonb;
  se jsonb;
  vid uuid;
  lid uuid;
  lno text;
  lexp date;
  lq numeric;
  lsum numeric;
  bal record;
  seen text[] := '{}';
  provided_pairs integer := 0;
  needed_pairs integer := 0;
  v_sn text;
  v_im1 text;
  v_im2 text;
  uc numeric;
  ssum numeric;
  su uuid;
  ev uuid;
BEGIN
  SELECT * INTO pr FROM app.products x WHERE x.company_id = c AND x.id = pid FOR UPDATE;
  IF pr.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  PERFORM app_private.require('catalog.manage', NULL, NULL, NULL, app_private.activity_list(pr.activity_id));
  IF pr.kind = 'service' THEN PERFORM app_private.invalid('product'); END IF;

  t_lot := coalesce((p ->> 'track_lot')::boolean, pr.track_lot);
  t_exp := coalesce((p ->> 'track_expiry')::boolean, pr.track_expiry);
  t_ser := coalesce((p ->> 'track_serial')::boolean, pr.track_serial);
  t_val := coalesce(p ->> 'valuation', pr.valuation);
  t_min := coalesce((p ->> 'min_shelf_days')::smallint, pr.min_shelf_days);
  IF (t_exp AND NOT t_lot) OR (t_val = 'specific' AND NOT t_ser) THEN
    PERFORM app_private.invalid('track_lot');
  END IF;
  new_lot := t_lot AND NOT pr.track_lot;
  new_ser := t_ser AND NOT pr.track_serial;

  SELECT coalesce(array_agg(DISTINCT sb.warehouse_id ORDER BY sb.warehouse_id), '{}') INTO w_ids
  FROM app.stock_balances sb JOIN app.product_variants pv ON pv.company_id = sb.company_id AND pv.id = sb.variant_id
  WHERE sb.company_id = c AND pv.product_id = pid AND sb.on_hand > 0;

  FOREACH w IN ARRAY w_ids LOOP
    PERFORM app_private.require('inventory.adjust', NULL, w, NULL, app_private.activity_list(pr.activity_id));
  END LOOP;

  FOR k IN SELECT DISTINCT hashtextextended('stock:' || c::text || ':' || x::text, 0) FROM unnest(w_ids) x ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(k);
  END LOOP;

  PERFORM 1 FROM app.stock_balances sb JOIN app.product_variants pv ON pv.company_id = sb.company_id AND pv.id = sb.variant_id
  WHERE sb.company_id = c AND pv.product_id = pid ORDER BY sb.warehouse_id, sb.variant_id FOR UPDATE OF sb;

  IF EXISTS (SELECT 1 FROM app.stock_claims sc JOIN app.product_variants pv ON pv.company_id = sc.company_id AND pv.id = sc.variant_id
       WHERE sc.company_id = c AND pv.product_id = pid AND sc.open > 0) THEN
    RAISE EXCEPTION 'open claims exist for product' USING ERRCODE = 'QDSTA', DETAIL = 'OPEN_CLAIMS';
  END IF;

  SELECT count(*) INTO needed_pairs FROM app.stock_balances sb JOIN app.product_variants pv ON pv.company_id = sb.company_id AND pv.id = sb.variant_id
  WHERE sb.company_id = c AND pv.product_id = pid AND sb.on_hand > 0;

  PERFORM set_config('app.enabling_tracking', '1', true);
  UPDATE app.products x SET track_lot = t_lot, track_expiry = t_exp, track_serial = t_ser, valuation = t_val, min_shelf_days = t_min, version = x.version + 1
  WHERE x.company_id = c AND x.id = pid;
  PERFORM set_config('app.enabling_tracking', '', true);

  IF new_lot OR new_ser THEN
    FOR wh_obj IN SELECT jsonb_array_elements(coalesce(p -> 'warehouses', '[]'::jsonb)) LOOP
      w := (wh_obj ->> 'warehouse')::uuid;
      FOR ln_obj IN SELECT jsonb_array_elements(coalesce(wh_obj -> 'lines', '[]'::jsonb)) LOOP
        vid := (ln_obj ->> 'variant')::uuid;
        IF (w::text || ':' || vid::text) = ANY (seen) THEN
          PERFORM app_private.invalid('warehouses');
        END IF;
        seen := seen || (w::text || ':' || vid::text);
        SELECT sb.on_hand, sb.value INTO bal FROM app.stock_balances sb JOIN app.product_variants pv ON pv.company_id = sb.company_id AND pv.id = sb.variant_id
        WHERE sb.company_id = c AND sb.warehouse_id = w AND sb.variant_id = vid AND pv.product_id = pid;
        IF bal.on_hand IS NULL OR bal.on_hand = 0 THEN
          RAISE EXCEPTION 'count mismatch' USING ERRCODE = 'QDSTA', DETAIL = 'COUNT_MISMATCH';
        END IF;
        provided_pairs := provided_pairs + 1;

        IF new_lot THEN
          lsum := 0;
          FOR le IN SELECT jsonb_array_elements(coalesce(ln_obj -> 'lots', '[]'::jsonb)) LOOP
            lq := app_private.qty_arg(le -> 'qty', false);
            lsum := lsum + lq;
            lno := app_private.norm_lot_no(le ->> 'lot_no');
            lexp := CASE WHEN le ? 'expiry' AND nullif(le ->> 'expiry', '') IS NOT NULL THEN (le ->> 'expiry')::date END;
            IF lno IS NULL THEN PERFORM app_private.invalid('warehouses'); END IF;
            IF t_exp AND lexp IS NULL THEN PERFORM app_private.invalid('expiry'); END IF;
            SELECT lt.id INTO lid FROM app.lots lt WHERE lt.company_id = c AND lt.variant_id = vid AND lt.lot_no = lno;
            IF lid IS NULL THEN
              lid := app_private.new_id();
              INSERT INTO app.lots (company_id, id, variant_id, lot_no, expiry_date) VALUES (c, lid, vid, lno, lexp);
            END IF;
            INSERT INTO app.lot_balances (company_id, warehouse_id, variant_id, lot_id, on_hand) VALUES (c, w, vid, lid, lq)
            ON CONFLICT (company_id, warehouse_id, variant_id, lot_id) DO UPDATE SET on_hand = app.lot_balances.on_hand + EXCLUDED.on_hand;
          END LOOP;
          IF lsum <> bal.on_hand THEN
            RAISE EXCEPTION 'count mismatch' USING ERRCODE = 'QDSTA', DETAIL = 'COUNT_MISMATCH';
          END IF;
        ELSIF ln_obj ? 'lots' THEN
          PERFORM app_private.invalid('warehouses');
        END IF;

        IF new_ser THEN
          IF bal.on_hand <> floor(bal.on_hand) OR jsonb_typeof(ln_obj -> 'serials') IS DISTINCT FROM 'array'
             OR jsonb_array_length(ln_obj -> 'serials') <> bal.on_hand THEN
            RAISE EXCEPTION 'count mismatch' USING ERRCODE = 'QDSTA', DETAIL = 'COUNT_MISMATCH';
          END IF;
          ssum := 0;
          FOR se IN SELECT jsonb_array_elements(ln_obj -> 'serials') LOOP
            IF jsonb_typeof(se) <> 'object' THEN PERFORM app_private.invalid('serials'); END IF;
            v_sn := CASE WHEN nullif(btrim(se ->> 'sn'), '') IS NOT NULL THEN app_private.norm_serial(se ->> 'sn') END;
            v_im1 := CASE WHEN nullif(btrim(se ->> 'imei1'), '') IS NOT NULL THEN app_private.norm_serial(se ->> 'imei1') END;
            v_im2 := CASE WHEN nullif(btrim(se ->> 'imei2'), '') IS NOT NULL THEN app_private.norm_serial(se ->> 'imei2') END;
            IF v_sn IS NULL AND v_im1 IS NULL AND v_im2 IS NULL THEN
              PERFORM app_private.invalid('serials');
            END IF;
            IF (v_im1 IS NOT NULL AND NOT app_private.imei_ok(v_im1)) OR (v_im2 IS NOT NULL AND NOT app_private.imei_ok(v_im2)) THEN
              IF coalesce((se ->> 'imei_override')::boolean, false) AND char_length(btrim(coalesce(se ->> 'reason', ''))) >= 3 THEN
                PERFORM app_private.require('stock.lot_override', NULL, w);
              ELSE
                PERFORM app_private.invalid('imei');
              END IF;
            END IF;
            uc := app_private.money_arg(se -> 'unit_cost', 'unit_cost');
            IF t_val = 'specific' THEN
              IF uc IS NULL THEN PERFORM app_private.invalid('unit_cost'); END IF;
              ssum := ssum + uc;
            END IF;
            su := app_private.new_id();
            INSERT INTO app.serial_units (company_id, id, variant_id, warehouse_id, disposition, unit_cost)
            VALUES (c, su, vid, w, 'stock', CASE WHEN t_val = 'specific' THEN uc END);
            IF v_sn IS NOT NULL THEN INSERT INTO app.serial_identifiers (company_id, unit_id, kind, value) VALUES (c, su, 'sn', v_sn); END IF;
            IF v_im1 IS NOT NULL THEN INSERT INTO app.serial_identifiers (company_id, unit_id, kind, value) VALUES (c, su, 'imei1', v_im1); END IF;
            IF v_im2 IS NOT NULL THEN INSERT INTO app.serial_identifiers (company_id, unit_id, kind, value) VALUES (c, su, 'imei2', v_im2); END IF;
          END LOOP;
          IF t_val = 'specific' AND ssum <> bal.value THEN
            PERFORM app_private.invalid('unit_cost');
          END IF;
        ELSIF ln_obj ? 'serials' THEN
          PERFORM app_private.invalid('warehouses');
        END IF;
      END LOOP;
    END LOOP;
    IF provided_pairs <> needed_pairs THEN
      RAISE EXCEPTION 'count mismatch' USING ERRCODE = 'QDSTA', DETAIL = 'COUNT_MISMATCH';
    END IF;
  END IF;

  PERFORM app_private.record_company_event(c, app.user_id(), 'product_tracking_enabled', pid);
  ev := current_setting('app.op_event', true)::uuid;
  INSERT INTO app.audit_changes (company_id, event_id, field, old_value, new_value)
  VALUES (c, ev, 'tracking', jsonb_build_object('track_lot', pr.track_lot, 'track_expiry', pr.track_expiry, 'track_serial', pr.track_serial),
    jsonb_build_object('track_lot', t_lot, 'track_expiry', t_exp, 'track_serial', t_ser, 'warehouses', coalesce(p -> 'warehouses', '[]'::jsonb)));
  RETURN app_private.res('product', pid, pr.version + 1);
END $$;

-- V8: تاريخ GS1 (YYMMDD) غير موجود في التقويم ⇒ 422 لا 500.
CREATE FUNCTION app_private.gs1_date(p text) RETURNS date
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d date;
BEGIN
  BEGIN
    d := make_date(2000 + substr(p, 1, 2)::integer, substr(p, 3, 2)::integer, substr(p, 5, 2)::integer);
  EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_parameter_value OR invalid_text_representation THEN
    d := NULL;
  END;
  IF d IS NULL THEN
    PERFORM app_private.invalid('gs1');
  END IF;
  RETURN d;
END $$;

CREATE OR REPLACE FUNCTION app_private.gs1_parse(p text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  s text := btrim(coalesce(p, ''));
  gs text := chr(29);
  res jsonb := '{}'::jsonb;
  m text[];
  pos integer := 1;
  len integer;
  ai text;
  val text;
  nx integer;
BEGIN
  IF s = '' THEN PERFORM app_private.invalid('gs1'); END IF;
  IF left(s, 1) = '(' THEN
    FOR m IN SELECT regexp_matches(s, '\(([0-9]{2})\)([^(]+)', 'g') LOOP
      ai := m[1]; val := m[2];
      IF ai = '01' THEN res := res || jsonb_build_object('gtin', val);
      ELSIF ai = '10' THEN res := res || jsonb_build_object('lot_no', val);
      ELSIF ai = '17' THEN
        IF val !~ '^[0-9]{6}$' THEN PERFORM app_private.invalid('gs1'); END IF;
        res := res || jsonb_build_object('expiry', app_private.gs1_date(val));
      ELSIF ai = '21' THEN res := res || jsonb_build_object('sn', val);
      END IF;
    END LOOP;
  ELSE
    len := char_length(s);
    WHILE pos <= len LOOP
      IF substr(s, pos, 1) = gs THEN pos := pos + 1; CONTINUE; END IF;
      ai := substr(s, pos, 2);
      pos := pos + 2;
      IF ai = '01' THEN
        res := res || jsonb_build_object('gtin', substr(s, pos, 14));
        pos := pos + 14;
      ELSIF ai = '17' THEN
        val := substr(s, pos, 6);
        IF val !~ '^[0-9]{6}$' THEN PERFORM app_private.invalid('gs1'); END IF;
        res := res || jsonb_build_object('expiry', app_private.gs1_date(val));
        pos := pos + 6;
      ELSIF ai IN ('10', '21') THEN
        nx := strpos(substr(s, pos), gs);
        IF nx = 0 THEN val := substr(s, pos); pos := len + 1;
        ELSE val := substr(s, pos, nx - 1); pos := pos + nx; END IF;
        res := res || jsonb_build_object(CASE ai WHEN '10' THEN 'lot_no' ELSE 'sn' END, val);
      ELSE
        PERFORM app_private.invalid('gs1');
      END IF;
    END LOOP;
  END IF;
  IF res = '{}'::jsonb THEN PERFORM app_private.invalid('gs1'); END IF;
  RETURN res;
END $$;
