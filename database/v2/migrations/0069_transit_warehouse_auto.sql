-- R6-2 الجزء ب: مخزن «في الطريق» يُنشأ تلقائياً عند الحاجة (كشفه test:ui2 في Chromium).
-- كانت المناقلة (وشحن الطلب من فرع) ترفض بـ«بيانات غير صحيحة» إن لم يكن لفرع المصدر مخزن طريق نشط،
-- والشركة الجديدة والفرع الجديد لا يُنشآن واحداً، ولا حقل له في الواجهة.
-- الآن: إن لم يوجد مخزن طريق نشط للفرع يُنشأ واحد باسم «في الطريق» تحت قفل صف الفرع (فلا يُنشأ اثنان بالتزامن)،
-- وإن وُجد أكثر من واحد يبقى الرفض (لا اختيار عشوائي). الدالتان نسختا 0065 و0037، والفرق الوحيد سطر الاختيار.
SET LOCAL ROLE qayd_owner;

CREATE FUNCTION app_private.branch_transit(c uuid, b uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  n integer;
  w uuid;
BEGIN
  SELECT count(*), min(x.id::text)::uuid INTO n, w
  FROM app.warehouses x WHERE x.company_id = c AND x.home_branch_id = b AND x.kind = 'transit' AND x.status = 'active';
  IF n = 0 THEN
    -- قفل الفرع ثم إعادة العدّ: طلبان متزامنان لا يُنشئان مخزنين
    PERFORM 1 FROM app.branches x WHERE x.company_id = c AND x.id = b FOR UPDATE;
    SELECT count(*), min(x.id::text)::uuid INTO n, w
    FROM app.warehouses x WHERE x.company_id = c AND x.home_branch_id = b AND x.kind = 'transit' AND x.status = 'active';
    IF n = 0 THEN
      w := app_private.new_id();
      INSERT INTO app.warehouses (id, company_id, home_branch_id, name, kind) VALUES (w, c, b, 'في الطريق', 'transit');
      PERFORM app_private.record_company_event(c, app.user_id(), 'warehouse_created', w);
      RETURN w;
    END IF;
  END IF;
  IF n <> 1 THEN
    PERFORM app_private.invalid('transit');
  END IF;
  RETURN w;
END $$;

-- المناقلة (نسخة 0065)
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
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - '{variant,qty,units}'::text[]) <> '{}'::jsonb OR jsonb_typeof(x -> 'variant') IS DISTINCT FROM 'string' THEN
      PERFORM app_private.invalid('lines');
    END IF;
    l := l || jsonb_build_object('line', i, 'variant', x ->> 'variant', 'qty', app_private.qty_arg(x -> 'qty', false), 'units', coalesce(x -> 'units', 'null'::jsonb));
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
    trw := app_private.branch_transit(c, w_from.home_branch_id);
  END IF;

  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(l) e (variant uuid) LEFT JOIN app.product_variants v ON v.company_id = c AND v.id = e.variant WHERE v.id IS NULL) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(l) e (variant uuid) JOIN app.product_variants v ON v.company_id = c AND v.id = e.variant
       JOIN app.products pr ON pr.company_id = c AND pr.id = v.product_id WHERE pr.kind = 'service') THEN
    PERFORM app_private.invalid('lines');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(l) e (variant uuid) JOIN app.product_variants v ON v.company_id = c AND v.id = e.variant
       JOIN app.products pr ON pr.company_id = c AND pr.id = v.product_id WHERE v.status <> 'active' OR pr.status <> 'active') THEN
    RAISE EXCEPTION 'inactive variant' USING ERRCODE = 'QDSTA';
  END IF;

  INSERT INTO app.stock_transfers (company_id, id, from_warehouse_id, to_warehouse_id, transit_warehouse_id, branch_id, year, no, status, note, created_by)
  VALUES (c, v_id, fw, tw, trw, w_from.home_branch_id, y, app_private.next_document_no(w_from.home_branch_id, 'transfer', y), 'draft', nullif(btrim(p ->> 'note'), ''), app.user_id());
  INSERT INTO app.stock_transfer_lines (company_id, transfer_id, line_no, variant_id, qty)
  SELECT c, v_id, e.line, e.variant, e.qty FROM jsonb_to_recordset(l) e (line smallint, variant uuid, qty numeric);
  -- V5: قطع السيريال تُختار عند الإنشاء أو لاحقاً بـ transfers.pick
  FOR x IN SELECT e FROM jsonb_array_elements(l) e WHERE e -> 'units' <> 'null'::jsonb LOOP
    PERFORM app_private.transfer_pick(v_id, (x ->> 'line')::smallint, x -> 'units');
  END LOOP;

  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_transfer_created', v_id);
  RETURN app_private.res('transfer', v_id, 1);
END $$;

-- شحن الطلب من فرع (نسخة 0037)
CREATE OR REPLACE FUNCTION app_private.do_stock_requests_ship(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
    trw := app_private.branch_transit(c, sr.supplier_branch_id);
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
