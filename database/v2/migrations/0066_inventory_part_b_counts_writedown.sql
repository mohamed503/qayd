-- R6-2 الجزء ب (R6-02B-PLAN B3، B4): جرد الدفعات والقطع (V4)، والتخفيض بتحقق ثنائي في كل مرة.
SET LOCAL ROLE qayd_owner;

-- B3: الصنف المتتبع يُجرد بالتجميد فقط، بسطر لكل دفعة أو بمسح قطعه -----------------------------------
ALTER TABLE app.count_lines ADD COLUMN counted_lots jsonb, ADD COLUMN counted_units jsonb;
ALTER TABLE app.count_lines ADD CONSTRAINT count_lines_tracked_check CHECK (counted_lots IS NULL OR counted_units IS NULL);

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
    -- المقارنة الحية لا تعرف أي دفعة أو قطعة تحركت أثناء العد
    IF pol = 'live' AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(vars) e(v) JOIN app.product_variants pv ON pv.company_id = c AND pv.id = e.v::uuid
         JOIN app.products pr ON pr.company_id = c AND pr.id = pv.product_id WHERE pr.track_lot OR pr.track_serial) THEN
      RAISE EXCEPTION 'tracked variants are counted under freeze' USING ERRCODE = 'QDSTA', DETAIL = 'TRACKED_COUNT_NEEDS_FREEZE';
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

-- دفعات السطر المعدودة: {lot|lot_no, expiry, qty≥0} بلا تكرار؛ الدفعة الجديدة برقمها (وصلاحيتها إن لزمت).
CREATE FUNCTION app_private.count_lots(c uuid, p_variant uuid, p_expiry boolean, p_lots jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  le jsonb;
  lt app.lots;
  lno text;
  lexp date;
  q numeric;
  res jsonb := '[]';
BEGIN
  IF jsonb_typeof(p_lots) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lots) > 200 THEN
    PERFORM app_private.invalid('lots');
  END IF;
  FOR le IN SELECT jsonb_array_elements(p_lots) LOOP
    IF jsonb_typeof(le) IS DISTINCT FROM 'object' OR (le - '{lot,lot_no,expiry,qty}'::text[]) <> '{}'::jsonb OR jsonb_typeof(le -> 'qty') IS DISTINCT FROM 'number'
       OR (le ? 'lot') = (le ? 'lot_no') THEN
      PERFORM app_private.invalid('lots');
    END IF;
    q := (le ->> 'qty')::numeric;
    IF q < 0 OR q > 99999999999.999 OR round(q, 3) <> q THEN
      PERFORM app_private.invalid('lots');
    END IF;
    lexp := CASE WHEN nullif(le ->> 'expiry', '') IS NOT NULL THEN (le ->> 'expiry')::date END;
    lt := NULL;
    IF le ? 'lot' THEN
      SELECT * INTO lt FROM app.lots x WHERE x.company_id = c AND x.id = (le ->> 'lot')::uuid AND x.variant_id = p_variant;
      IF lt.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
    ELSE
      lno := app_private.norm_lot_no(le ->> 'lot_no');
      SELECT * INTO lt FROM app.lots x WHERE x.company_id = c AND x.variant_id = p_variant AND x.lot_no = lno;
    END IF;
    IF lt.id IS NOT NULL THEN
      IF lexp IS NOT NULL AND lt.expiry_date IS DISTINCT FROM lexp THEN PERFORM app_private.invalid('expiry'); END IF;
      res := res || jsonb_build_object('lot', lt.id, 'lot_no', lt.lot_no, 'expiry', lt.expiry_date, 'qty', q);
    ELSE
      IF p_expiry AND lexp IS NULL THEN PERFORM app_private.invalid('expiry'); END IF;
      res := res || jsonb_build_object('lot', NULL, 'lot_no', lno, 'expiry', lexp, 'qty', q);
    END IF;
  END LOOP;
  IF (SELECT count(DISTINCT e ->> 'lot_no') FROM jsonb_array_elements(res) e) <> jsonb_array_length(res) THEN
    PERFORM app_private.invalid('lots');
  END IF;
  RETURN res;
END $$;

-- القطع الممسوحة: المجهول يُرفض، والموجودة في مخزن آخر تُرفض مع مكانها، والمباعة أو الفاقدة تُقبل (تعود عند الاعتماد).
CREATE FUNCTION app_private.count_units(c uuid, p_variant uuid, p_warehouse uuid, p_units jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  se text;
  su uuid;
  u app.serial_units;
  ids uuid[] := '{}';
  res jsonb := '[]';
BEGIN
  IF jsonb_typeof(p_units) IS DISTINCT FROM 'array' OR jsonb_array_length(p_units) > 1000 THEN
    PERFORM app_private.invalid('units');
  END IF;
  FOR se IN SELECT jsonb_array_elements_text(p_units) LOOP
    su := NULL;
    IF se ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT x.id INTO su FROM app.serial_units x WHERE x.company_id = c AND x.id = se::uuid;
    END IF;
    IF su IS NULL THEN
      SELECT si.unit_id INTO su FROM app.serial_identifiers si WHERE si.company_id = c AND si.value = app_private.norm_serial(se);
    END IF;
    IF su IS NULL THEN
      RAISE EXCEPTION 'unknown serial' USING ERRCODE = 'QDSTA', DETAIL = 'SERIAL_UNKNOWN:' || left(se, 64);
    END IF;
    IF su = ANY (ids) THEN PERFORM app_private.invalid('units'); END IF;
    SELECT * INTO u FROM app.serial_units x WHERE x.company_id = c AND x.id = su;
    IF u.variant_id <> p_variant THEN PERFORM app_private.invalid('units'); END IF;
    IF u.disposition IN ('stock', 'moving') AND u.warehouse_id IS DISTINCT FROM p_warehouse THEN
      RAISE EXCEPTION 'serial is in another warehouse' USING ERRCODE = 'QDSTA', DETAIL = 'SERIAL_ELSEWHERE:' || coalesce(u.warehouse_id::text, 'transit') || ':' || left(se, 64);
    END IF;
    ids := array_append(ids, su);
    res := res || jsonb_build_object('unit', su, 'code', se);
  END LOOP;
  RETURN (SELECT coalesce(jsonb_agg(e ORDER BY e ->> 'unit'), '[]') FROM jsonb_array_elements(res) e);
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
  pr record;
  c_lots jsonb;
  c_units jsonb;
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
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - '{variant,qty,lots,units}'::text[]) <> '{}'::jsonb
       OR jsonb_typeof(x -> 'variant') IS DISTINCT FROM 'string'
       OR ((x ? 'qty')::int + (x ? 'lots')::int + (x ? 'units')::int) <> 1 THEN
      PERFORM app_private.invalid('lines');
    END IF;
    v := (x ->> 'variant')::uuid;
    SELECT p2.kind, p2.track_lot, p2.track_serial, p2.track_expiry INTO pr FROM app.product_variants pv
    JOIN app.products p2 ON p2.company_id = c AND p2.id = pv.product_id WHERE pv.company_id = c AND pv.id = v;
    IF pr.kind IS NULL THEN
      RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
    END IF;
    IF pr.kind = 'service' THEN
      PERFORM app_private.invalid('lines');
    END IF;
    c_lots := NULL;
    c_units := NULL;
    IF pr.track_lot OR pr.track_serial THEN
      IF cs.policy <> 'freeze' THEN
        RAISE EXCEPTION 'tracked variants are counted under freeze' USING ERRCODE = 'QDSTA', DETAIL = 'TRACKED_COUNT_NEEDS_FREEZE';
      END IF;
      IF pr.track_serial THEN
        IF NOT x ? 'units' THEN PERFORM app_private.invalid('units'); END IF;
        c_units := app_private.count_units(c, v, cs.warehouse_id, x -> 'units');
        q := jsonb_array_length(c_units);
      ELSE
        IF NOT x ? 'lots' THEN PERFORM app_private.invalid('lots'); END IF;
        c_lots := app_private.count_lots(c, v, pr.track_expiry, x -> 'lots');
        q := coalesce((SELECT sum((e ->> 'qty')::numeric) FROM jsonb_array_elements(c_lots) e), 0);
      END IF;
    ELSE
      IF jsonb_typeof(x -> 'qty') IS DISTINCT FROM 'number' THEN
        PERFORM app_private.invalid('lines');
      END IF;
      q := (x ->> 'qty')::numeric;
      IF q < 0 OR q > 99999999999.999 OR round(q, 3) <> q THEN
        PERFORM app_private.invalid('lines');
      END IF;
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

    UPDATE app.count_lines t SET counted_qty = q, expected_qty = exp_q, counted_seq = c_seq, counted_by = app.user_id(), counted_at = now(), delta = q - exp_q,
      counted_lots = c_lots, counted_units = c_units
    WHERE t.company_id = c AND t.session_id = cs.id AND t.variant_id = v;
  END LOOP;

  UPDATE app.count_sessions s SET version = s.version + 1 WHERE s.company_id = c AND s.id = cs.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'count_recorded', cs.id);
  RETURN app_private.res('count', cs.id, cs.version + 1);
END $$;

-- الاعتماد: الصنف المتتبع المعدود يُطبَّق ولو كان صافيه صفراً (قد تختلف دفعاته أو قطعه).
-- الخارج أولاً (دفعات نقصت، قطع غير ممسوحة ⇒ «فاقد») ثم الداخل (دفعات زادت أو جديدة، قطع وُجدت ⇒ «مخزون»)، بمستند واحد.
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
  outs jsonb := '[]';
  ins jsonb := '[]';
  cl record;
  uc numeric;
  n integer := 0;
  i integer;
  d uuid;
  exp_ids uuid[];
  cnt_ids uuid[];
  miss uuid[];
  found uuid[];
  su uuid;
  u app.serial_units;
  lo jsonb;
  li jsonb;
  qo numeric;
  qi numeric;
  base jsonb;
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
  -- متتبع عُدّ بكمية مجردة (قبل 0066) أو في جرد حي: لا يُعرف أي دفعة أو قطعة
  IF EXISTS (SELECT 1 FROM app.count_lines t JOIN app.product_variants pv ON pv.company_id = c AND pv.id = t.variant_id
       JOIN app.products pr ON pr.company_id = c AND pr.id = pv.product_id
       WHERE t.company_id = c AND t.session_id = cs.id AND t.counted_qty IS NOT NULL AND (pr.track_lot OR pr.track_serial)
         AND (cs.policy <> 'freeze' OR (t.counted_lots IS NULL AND t.counted_units IS NULL))) THEN
    RAISE EXCEPTION 'tracked variants are counted under freeze' USING ERRCODE = 'QDSTA', DETAIL = 'TRACKED_COUNT_NEEDS_FREEZE';
  END IF;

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

  PERFORM pg_advisory_xact_lock(hashtextextended('stock:' || c::text || ':' || cs.warehouse_id::text, 0));

  INSERT INTO app.stock_balances (company_id, warehouse_id, variant_id)
  SELECT c, cs.warehouse_id, t.variant_id FROM app.count_lines t
  WHERE t.company_id = c AND t.session_id = cs.id AND t.counted_qty IS NOT NULL AND (t.delta <> 0 OR t.counted_lots IS NOT NULL OR t.counted_units IS NOT NULL)
  ORDER BY t.variant_id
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

  FOR cl IN SELECT t.variant_id, t.delta, t.counted_lots, t.counted_units, pr.track_lot, pr.track_serial FROM app.count_lines t
    JOIN app.product_variants pv ON pv.company_id = c AND pv.id = t.variant_id
    JOIN app.products pr ON pr.company_id = c AND pr.id = pv.product_id
    WHERE t.company_id = c AND t.session_id = cs.id AND t.counted_qty IS NOT NULL
      AND (t.delta <> 0 OR t.counted_lots IS NOT NULL OR t.counted_units IS NOT NULL) ORDER BY t.variant_id LOOP
    uc := NULL;
    IF jsonb_typeof(costs) = 'array' THEN
      SELECT (e ->> 'unit_cost')::numeric INTO uc FROM jsonb_array_elements(costs) e WHERE (e ->> 'variant')::uuid = cl.variant_id LIMIT 1;
    END IF;
    base := jsonb_build_object('warehouse', cs.warehouse_id, 'variant', cl.variant_id);
    IF cl.counted_units IS NOT NULL THEN
      SELECT coalesce(array_agg(x.id ORDER BY x.id), '{}') INTO exp_ids FROM app.serial_units x
      WHERE x.company_id = c AND x.warehouse_id = cs.warehouse_id AND x.variant_id = cl.variant_id AND x.disposition = 'stock';
      SELECT coalesce(array_agg((e ->> 'unit')::uuid ORDER BY (e ->> 'unit')::uuid), '{}') INTO cnt_ids FROM jsonb_array_elements(cl.counted_units) e;
      miss := ARRAY(SELECT x FROM unnest(exp_ids) x EXCEPT SELECT y FROM unnest(cnt_ids) y ORDER BY 1);
      found := ARRAY(SELECT y FROM unnest(cnt_ids) y EXCEPT SELECT x FROM unnest(exp_ids) x ORDER BY 1);
      -- ما وُجد قد يكون تغير بعد المسح: لا يعود إلى المخزن ما صار في مخزن آخر
      FOREACH su IN ARRAY found LOOP
        SELECT * INTO u FROM app.serial_units x WHERE x.company_id = c AND x.id = su FOR UPDATE;
        IF u.disposition IN ('stock', 'moving') THEN
          RAISE EXCEPTION 'serial is in another warehouse' USING ERRCODE = 'QDSTA',
            DETAIL = 'SERIAL_ELSEWHERE:' || coalesce(u.warehouse_id::text, 'transit') || ':' || coalesce((SELECT e ->> 'code' FROM jsonb_array_elements(cl.counted_units) e WHERE (e ->> 'unit')::uuid = su), su::text);
        END IF;
      END LOOP;
      IF cl.track_lot AND EXISTS (SELECT 1 FROM app.serial_units x WHERE x.company_id = c AND x.id = ANY (miss || found) AND x.lot_id IS NULL) THEN
        PERFORM app_private.invalid('units');
      END IF;
      IF cardinality(miss) > 0 THEN
        n := n + 1;
        outs := outs || (base || jsonb_build_object('qty', -cardinality(miss), 'line', n,
          'serials', (SELECT jsonb_agg(jsonb_build_object('unit', x) ORDER BY x) FROM unnest(miss) x))
          || CASE WHEN cl.track_lot THEN jsonb_build_object('lots', (SELECT jsonb_agg(jsonb_build_object('lot', g.lot_id, 'qty', g.k) ORDER BY g.lot_id)
            FROM (SELECT x.lot_id, count(*) AS k FROM app.serial_units x WHERE x.company_id = c AND x.id = ANY (miss) GROUP BY x.lot_id) g)) ELSE '{}' END);
      END IF;
      IF cardinality(found) > 0 THEN
        n := n + 1;
        ins := ins || (base || jsonb_build_object('qty', cardinality(found), 'line', n,
          'serials', (SELECT jsonb_agg(jsonb_build_object('unit', x) ORDER BY x) FROM unnest(found) x))
          || CASE WHEN uc IS NOT NULL THEN jsonb_build_object('value', round(cardinality(found) * uc, 3)) ELSE '{}' END
          || CASE WHEN cl.track_lot THEN jsonb_build_object('lots', (SELECT jsonb_agg(jsonb_build_object('lot', g.lot_id, 'qty', g.k) ORDER BY g.lot_id)
            FROM (SELECT x.lot_id, count(*) AS k FROM app.serial_units x WHERE x.company_id = c AND x.id = ANY (found) GROUP BY x.lot_id) g)) ELSE '{}' END);
      END IF;
    ELSIF cl.counted_lots IS NOT NULL THEN
      -- فرق كل دفعة: المعدود ناقص رصيدها الآن (المخزن مجمّد فهو رصيد اللقطة)
      SELECT coalesce(jsonb_agg(jsonb_build_object('lot', z.lot_id, 'qty', -z.diff) ORDER BY z.lot_id) FILTER (WHERE z.diff < 0), '[]'),
             coalesce(jsonb_agg(CASE WHEN z.lot_id IS NOT NULL THEN jsonb_build_object('lot', z.lot_id, 'qty', z.diff)
               ELSE jsonb_strip_nulls(jsonb_build_object('lot_no', z.lot_no, 'expiry', z.expiry, 'qty', z.diff)) END ORDER BY z.lot_no) FILTER (WHERE z.diff > 0), '[]'),
             coalesce(sum(-z.diff) FILTER (WHERE z.diff < 0), 0), coalesce(sum(z.diff) FILTER (WHERE z.diff > 0), 0)
      INTO lo, li, qo, qi
      FROM (
        SELECT coalesce(k.lot_id, b.lot_id) AS lot_id, k.lot_no, k.expiry, coalesce(k.qty, 0) - coalesce(b.on_hand, 0) AS diff
        FROM (SELECT coalesce((e ->> 'lot')::uuid, lt.id) AS lot_id, e ->> 'lot_no' AS lot_no, e ->> 'expiry' AS expiry, (e ->> 'qty')::numeric AS qty
              FROM jsonb_array_elements(cl.counted_lots) e
              LEFT JOIN app.lots lt ON lt.company_id = c AND lt.variant_id = cl.variant_id AND lt.lot_no = e ->> 'lot_no') k
        FULL JOIN (SELECT x.lot_id, x.on_hand FROM app.lot_balances x
              WHERE x.company_id = c AND x.warehouse_id = cs.warehouse_id AND x.variant_id = cl.variant_id AND x.on_hand > 0) b ON b.lot_id = k.lot_id
      ) z;
      IF qo > 0 THEN
        n := n + 1;
        outs := outs || (base || jsonb_build_object('qty', -qo, 'line', n, 'lots', lo));
      END IF;
      IF qi > 0 THEN
        n := n + 1;
        ins := ins || (base || jsonb_build_object('qty', qi, 'line', n, 'lots', li)
          || CASE WHEN uc IS NOT NULL THEN jsonb_build_object('value', round(qi * uc, 3)) ELSE '{}' END);
      END IF;
    ELSE
      n := n + 1;
      IF cl.delta < 0 THEN
        outs := outs || (base || jsonb_build_object('qty', cl.delta, 'line', n));
      ELSE
        ins := ins || (base || jsonb_build_object('qty', cl.delta, 'line', n,
          'value', CASE WHEN uc IS NOT NULL THEN round(cl.delta * uc, 3) END));
      END IF;
    END IF;
  END LOOP;
  IF n > 32767 THEN
    PERFORM app_private.invalid('lines');
  END IF;

  IF n > 0 THEN
    d := app_private.new_id();
    i := 0;
    WHILE i < jsonb_array_length(outs) LOOP
      PERFORM app_private.stock_apply(d, 'count_adjust', false,
        (SELECT jsonb_agg(x.e ORDER BY x.o) FROM jsonb_array_elements(outs) WITH ORDINALITY x (e, o) WHERE x.o > i AND x.o <= i + 500));
      i := i + 500;
    END LOOP;
    i := 0;
    WHILE i < jsonb_array_length(ins) LOOP
      PERFORM app_private.stock_apply(d, 'count_adjust', false,
        (SELECT jsonb_agg(x.e ORDER BY x.o) FROM jsonb_array_elements(ins) WITH ORDINALITY x (e, o) WHERE x.o > i AND x.o <= i + 500));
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

-- القراءة: المعدود من الدفعات والقطع لمن يعدّ، والمتوقع منها لمن يعتمد فقط (الجرد أعمى).
DROP FUNCTION app.read_count(uuid, uuid);
CREATE FUNCTION app.read_count(p_count uuid, p_after uuid)
RETURNS TABLE (id uuid, session_id uuid, warehouse_id uuid, policy text, scope text, status text, document_id uuid,
  snapshot_qty numeric, snapshot_seq bigint, counted_qty numeric, expected_qty numeric, counted_seq bigint, delta numeric, counted_by uuid, counted_at timestamptz,
  counted_lots jsonb, counted_units jsonb, expected_lots jsonb, expected_units jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  cs app.count_sessions;
  can_see_exp boolean;
BEGIN
  IF NOT (app_private.can('audit.count') OR app_private.can('audit.approve')
       OR EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND (app_private.can('audit.count', NULL, w.id) OR app_private.can('audit.approve', NULL, w.id)))) THEN
    PERFORM app_private.require_any('audit.count');
  END IF;
  SELECT * INTO cs FROM app.count_sessions s WHERE s.company_id = c AND s.id = p_count;
  IF cs.id IS NULL OR NOT (app_private.can('audit.count', NULL, cs.warehouse_id) OR app_private.can('audit.approve', NULL, cs.warehouse_id)) THEN
    RETURN;
  END IF;
  can_see_exp := app_private.can('audit.approve', NULL, cs.warehouse_id);
  RETURN QUERY SELECT l.variant_id, cs.id, cs.warehouse_id, cs.policy, cs.scope, cs.status, cs.document_id,
    CASE WHEN can_see_exp THEN l.snapshot_qty END,
    CASE WHEN can_see_exp THEN l.snapshot_seq END,
    l.counted_qty,
    CASE WHEN can_see_exp THEN l.expected_qty END,
    CASE WHEN can_see_exp THEN l.counted_seq END,
    CASE WHEN can_see_exp THEN l.delta END,
    l.counted_by, l.counted_at, l.counted_lots, l.counted_units,
    CASE WHEN can_see_exp AND cs.status = 'open' AND pr.track_lot AND NOT pr.track_serial THEN
      (SELECT coalesce(jsonb_agg(jsonb_build_object('lot', x.lot_id, 'lot_no', lt.lot_no, 'expiry', lt.expiry_date, 'qty', x.on_hand) ORDER BY lt.expiry_date NULLS LAST, x.lot_id), '[]')
       FROM app.lot_balances x JOIN app.lots lt ON lt.company_id = c AND lt.id = x.lot_id
       WHERE x.company_id = c AND x.warehouse_id = cs.warehouse_id AND x.variant_id = l.variant_id AND x.on_hand > 0) END,
    CASE WHEN can_see_exp AND cs.status = 'open' AND pr.track_serial THEN
      (SELECT coalesce(jsonb_agg(jsonb_build_object('unit', x.id, 'code', (SELECT min(si.value) FROM app.serial_identifiers si WHERE si.company_id = c AND si.unit_id = x.id)) ORDER BY x.id), '[]')
       FROM app.serial_units x WHERE x.company_id = c AND x.warehouse_id = cs.warehouse_id AND x.variant_id = l.variant_id AND x.disposition = 'stock') END
  FROM app.count_lines l
  JOIN app.product_variants pv ON pv.company_id = c AND pv.id = l.variant_id
  JOIN app.products pr ON pr.company_id = c AND pr.id = pv.product_id
  WHERE l.company_id = c AND l.session_id = cs.id AND (p_after IS NULL OR l.variant_id > p_after)
  ORDER BY l.variant_id LIMIT 501;
END $$;
GRANT EXECUTE ON FUNCTION app.read_count(uuid, uuid) TO qayd_app;

-- B4: التخفيض بتحقق ثنائي في كل مرة: جلسة موثقة بالرمز، وإعادة تحقق خلال 10 دقائق (المسار /auth/reauth).
-- قراءة الجلسة لمالك التفويض فقط، كـ session_fresh (0012).
SET LOCAL ROLE qayd_authz;
CREATE FUNCTION app_private.session_mfa(p_session uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM app.sessions s WHERE s.id = p_session AND s.mfa_at IS NOT NULL)
$$;
GRANT EXECUTE ON FUNCTION app_private.session_mfa(uuid) TO qayd_owner;
SET LOCAL ROLE qayd_owner;

CREATE FUNCTION app_private.require_second_factor() RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NOT app_private.session_mfa(app.session_id()) THEN
    RAISE EXCEPTION 'mfa required' USING ERRCODE = 'QDMFA';
  END IF;
  PERFORM app_private.require_fresh();
END $$;

CREATE FUNCTION app_private.do_stock_writedown_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_second_factor();
  RETURN app_private.do_stock_writedown(p_op, p, p_expected);
END $$;

CREATE FUNCTION app_private.do_stock_writedown_reverse_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_second_factor();
  RETURN app_private.do_stock_writedown_reverse(p_op, p, p_expected);
END $$;


ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE n integer;
BEGIN
  UPDATE app.command_types SET handler = handler || '_mfa' WHERE type IN ('stock.writedown', 'stock.writedown_reverse') AND handler NOT LIKE '%\_mfa';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 2 THEN RAISE EXCEPTION 'writedown handlers not switched (% rows)', n; END IF;
END $$;
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;
