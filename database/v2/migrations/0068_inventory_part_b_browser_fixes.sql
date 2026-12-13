-- R6-2 الجزء ب: إصلاحان كشفهما الاختبار اليدوي في المتصفح (Chromium).
-- 1) قراءة الجرد: جلسة لمخزن فارغ بلا سطور كانت تُرجع 404 «غير موجود» بعد بدئها مباشرة.
--    الآن الجلسة غير الموجودة أو خارج الصلاحية ترمي P0002 صراحة (404)، والجلسة الموجودة بلا سطور ترجع قائمة فارغة،
--    والمسار لم يعد notFoundOnEmpty. نسخة 0067 نفسها، والفرق الوحيد RAISE بدل RETURN.
-- 2) إنشاء الطلب من فرع: الفرع المورّد الذي لا يشارك التوفر، أو ليس له مخزن بيع نشط، كان يرجع 404 غامضاً.
--    الآن 409 بسبب واضح: BRANCH_NOT_SHARING أو SUPPLIER_NO_WAREHOUSE. نسخة 0065 نفسها، والفرق الوحيد رمزا الخطأ.
SET LOCAL ROLE qayd_owner;

-- 1) قراءة الجرد
CREATE OR REPLACE FUNCTION app.read_count(p_count uuid, p_after uuid)
RETURNS TABLE (id uuid, session_id uuid, warehouse_id uuid, policy text, scope text, status text, document_id uuid,
  snapshot_qty numeric, snapshot_seq bigint, counted_qty numeric, expected_qty numeric, counted_seq bigint, delta numeric, counted_by uuid, counted_at timestamptz,
  counted_lots jsonb, counted_units jsonb, expected_lots jsonb, expected_units jsonb, item jsonb)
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
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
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
       FROM app.serial_units x WHERE x.company_id = c AND x.warehouse_id = cs.warehouse_id AND x.variant_id = l.variant_id AND x.disposition = 'stock') END,
    app_private.variant_card(l.variant_id, NULL)
  FROM app.count_lines l
  JOIN app.product_variants pv ON pv.company_id = c AND pv.id = l.variant_id
  JOIN app.products pr ON pr.company_id = c AND pr.id = pv.product_id
  WHERE l.company_id = c AND l.session_id = cs.id AND (p_after IS NULL OR l.variant_id > p_after)
  ORDER BY l.variant_id LIMIT 501;
END $$;
GRANT EXECUTE ON FUNCTION app.read_count(uuid, uuid) TO qayd_app;

-- 2) إنشاء الطلب من فرع
CREATE OR REPLACE FUNCTION app_private.do_stock_requests_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  reg_id uuid := (p ->> 'register')::uuid;
  br_id uuid := (p ->> 'branch')::uuid;
  req_b uuid;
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
  IF (reg_id IS NULL) = (br_id IS NULL) THEN PERFORM app_private.invalid('register'); END IF;
  IF jsonb_typeof(p -> 'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'lines') = 0 OR jsonb_array_length(p -> 'lines') > 200 THEN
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

  -- قفل صف نقطة البيع (أو الفرع) لحساب حد الـ10 طلبات المفتوحة ذرياً
  IF reg_id IS NOT NULL THEN
    SELECT * INTO reg FROM app.pos_registers r WHERE r.company_id = c AND r.id = reg_id FOR UPDATE;
    IF reg.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
    PERFORM app_private.require('stock_requests.create', NULL, NULL, reg_id, app_private.variant_activities(l));
    req_b := reg.branch_id;
    IF (SELECT count(*) FROM app.stock_requests sr WHERE sr.company_id = c AND sr.requester_register_id = reg_id AND sr.status IN ('requested', 'held')) >= 10 THEN
      RAISE EXCEPTION 'open request limit reached' USING ERRCODE = 'QDSTA', DETAIL = 'REQUEST_LIMIT';
    END IF;
  ELSE
    SELECT b.id INTO req_b FROM app.branches b WHERE b.company_id = c AND b.id = br_id AND b.status = 'active' FOR UPDATE;
    IF req_b IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
    PERFORM app_private.require('stock_requests.create', req_b, NULL, NULL, app_private.variant_activities(l));
    IF (SELECT count(*) FROM app.stock_requests sr WHERE sr.company_id = c AND sr.requester_branch_id = req_b AND sr.requester_register_id IS NULL
         AND sr.status IN ('requested', 'held')) >= 10 THEN
      RAISE EXCEPTION 'open request limit reached' USING ERRCODE = 'QDSTA', DETAIL = 'REQUEST_LIMIT';
    END IF;
  END IF;
  IF req_b = sup_b THEN PERFORM app_private.invalid('supplier_branch'); END IF;

  SELECT * INTO st FROM app_private.avail_settings_of(c, sup_b);
  IF NOT st.shares THEN
    RAISE EXCEPTION 'supplier branch does not share availability' USING ERRCODE = 'QDSTA', DETAIL = 'BRANCH_NOT_SHARING';
  END IF;
  SELECT bw.warehouse_id INTO sup_w FROM app.branch_warehouses bw
  JOIN app.branches br ON br.company_id = bw.company_id AND br.id = bw.branch_id
  JOIN app.warehouses wh ON wh.company_id = bw.company_id AND wh.id = bw.warehouse_id
  WHERE bw.company_id = c AND bw.branch_id = sup_b AND br.status = 'active' AND wh.status = 'active' AND bw.sellable
  ORDER BY bw.priority ASC, bw.warehouse_id ASC LIMIT 1;
  IF sup_w IS NULL THEN RAISE EXCEPTION 'supplier branch has no sellable warehouse' USING ERRCODE = 'QDSTA', DETAIL = 'SUPPLIER_NO_WAREHOUSE'; END IF;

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
  VALUES (c, v_id, k, req_b, reg_id, sup_b, sup_w, 'requested', app.user_id(), cu, nullif(btrim(p ->> 'note'), ''),
    now() + make_interval(mins => st.answer_minutes), y, app_private.next_document_no(req_b, 'stock_request', y));
  INSERT INTO app.stock_request_lines (company_id, request_id, line_no, variant_id, qty)
  SELECT c, v_id, e.line, e.variant, e.qty FROM jsonb_to_recordset(l) e (line smallint, variant uuid, qty numeric);

  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_request_created', v_id);
  RETURN app_private.res('stock_request', v_id, 1);
END $$;
