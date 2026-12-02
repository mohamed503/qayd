-- أوامر التحويل بين المخازن والجرد وقراءاتها (R4-04).
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('transfers.create', 1, 'company', 'do_transfers_create', 'transfers.create', 'payload', 'normal', false, false, false, 500, '{from,to,transit,lines,note}', true, NULL, NULL, '{}'),
  ('transfers.approve', 1, 'company', 'do_transfers_approve', 'transfers.approve', 'entity', 'normal', false, false, false, 1, '{transfer,reason}', true, NULL, NULL, '{}'),
  ('transfers.dispatch', 1, 'company', 'do_transfers_dispatch', 'transfers.create', 'entity', 'normal', false, false, false, 1, '{transfer}', true, NULL, NULL, '{}'),
  ('transfers.receive', 1, 'company', 'do_transfers_receive', 'inventory.receive', 'entity', 'normal', false, false, false, 500, '{transfer,lines,final,reason}', true, NULL, NULL, '{}'),
  ('transfers.cancel', 1, 'company', 'do_transfers_cancel', 'transfers.create', 'entity', 'normal', true, false, false, 1, '{transfer,reason}', true, NULL, NULL, '{}'),
  ('counts.start', 1, 'company', 'do_counts_start', 'audit.count', 'payload', 'normal', false, false, false, 500, '{warehouse,policy,scope,variants}', true, NULL, NULL, '{}'),
  ('counts.record', 1, 'company', 'do_counts_record', 'audit.count', 'entity', 'normal', false, false, false, 500, '{session,lines}', true, NULL, NULL, '{}'),
  ('counts.approve', 1, 'company', 'do_counts_approve', 'audit.approve', 'entity', 'normal', false, false, false, 500, '{session,release,uncounted,costs,reason}', true, NULL, NULL, '{}'),
  ('counts.cancel', 1, 'company', 'do_counts_cancel', 'audit.count', 'entity', 'normal', true, false, false, 1, '{session,reason}', true, NULL, NULL, '{}');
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
    WHEN p_action LIKE 'stock\_transfer\_%' THEN 'transfer'
    WHEN p_action LIKE 'stock\_%' THEN 'stock_document'
    WHEN p_action LIKE 'count\_%' THEN 'count'
    WHEN p_action LIKE 'customer\_%' THEN 'customer'
    WHEN p_action = 'reservation_policy_set' THEN 'reservation_policy'
    WHEN p_action LIKE 'reservation\_%' THEN 'reservation'
    ELSE 'membership' END
$$;

-- إنشاء طلب تحويل (draft): لا أثر على المخزون.
CREATE FUNCTION app_private.do_transfers_create(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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

-- اعتماد التحويل: SoD ضد المنشئ، ثم حجز الكميات في المصدر (claims_add kind='transfer').
CREATE FUNCTION app_private.do_transfers_approve(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  tr app.stock_transfers;
  l jsonb;
BEGIN
  SELECT * INTO tr FROM app.stock_transfers x WHERE x.company_id = c AND x.id = (p ->> 'transfer')::uuid FOR UPDATE;
  IF tr.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('warehouse', tr.from_warehouse_id, 'variant', tl.variant_id, 'qty', tl.qty, 'line', tl.line_no) ORDER BY tl.line_no)
  INTO l FROM app.stock_transfer_lines tl WHERE tl.company_id = c AND tl.transfer_id = tr.id;
  PERFORM app_private.require_stock('transfers.approve', tr.from_warehouse_id, l);
  IF tr.status <> 'draft' THEN
    RAISE EXCEPTION 'transfer is %', tr.status USING ERRCODE = 'QDSTA', DETAIL = 'INVALID_STATUS';
  END IF;
  PERFORM app_private.sod_check_document('transfers.approve', 'transfers.create', tr.created_by, p ->> 'reason');

  PERFORM app_private.lock_stock(c, l);
  PERFORM app_private.claims_add(c, 'transfer', tr.id, NULL, NULL, l, true);

  UPDATE app.stock_transfers x SET status = 'approved', approved_by = app.user_id(), approved_at = now(), version = x.version + 1
  WHERE x.company_id = c AND x.id = tr.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_transfer_approved', tr.id);
  RETURN app_private.res('transfer', tr.id, tr.version + 1);
END $$;

-- إرسال التحويل: قفل المصدر والعبور معاً مرة واحدة، استهلاك claims، ومستند transfer_dispatch واحد بمجموع صفري.
CREATE FUNCTION app_private.do_transfers_dispatch(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  tr app.stock_transfers;
  n integer;
  lock_pairs jsonb;
  out_lines jsonb;
  out_res jsonb;
  in_lines jsonb;
  d uuid := app_private.new_id();
BEGIN
  SELECT * INTO tr FROM app.stock_transfers x WHERE x.company_id = c AND x.id = (p ->> 'transfer')::uuid FOR UPDATE;
  IF tr.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT count(*),
    jsonb_agg(jsonb_build_object('warehouse', tr.from_warehouse_id, 'variant', tl.variant_id, 'qty', -tl.qty, 'line', tl.line_no) ORDER BY tl.line_no)
  INTO n, out_lines FROM app.stock_transfer_lines tl WHERE tl.company_id = c AND tl.transfer_id = tr.id;
  PERFORM app_private.require_stock('transfers.create', tr.from_warehouse_id, out_lines);
  IF tr.status <> 'approved' THEN
    RAISE EXCEPTION 'transfer is %', tr.status USING ERRCODE = 'QDSTA', DETAIL = 'INVALID_STATUS';
  END IF;

  -- قفل المصدر والعبور معاً مرة واحدة قبل أي stock_apply لمنع deadlock
  SELECT jsonb_agg(x) INTO lock_pairs FROM (
    SELECT jsonb_build_object('warehouse', tr.from_warehouse_id, 'variant', tl.variant_id) AS x FROM app.stock_transfer_lines tl WHERE tl.company_id = c AND tl.transfer_id = tr.id
    UNION ALL
    SELECT jsonb_build_object('warehouse', tr.transit_warehouse_id, 'variant', tl.variant_id) AS x FROM app.stock_transfer_lines tl WHERE tl.company_id = c AND tl.transfer_id = tr.id
  ) u;
  PERFORM app_private.lock_stock(c, lock_pairs);

  PERFORM app_private.claims_consume(c, ARRAY(SELECT s.id FROM app.stock_claims s WHERE s.company_id = c AND s.transfer_id = tr.id AND s.open > 0));

  out_res := app_private.stock_apply(d, 'transfer_dispatch', false, out_lines);

  UPDATE app.stock_transfer_lines tl
  SET dispatched_qty = tl.qty, dispatched_value = -(r.value)
  FROM jsonb_to_recordset(out_res) r (line smallint, value numeric)
  WHERE tl.company_id = c AND tl.transfer_id = tr.id AND tl.line_no = r.line;

  SELECT jsonb_agg(jsonb_build_object('warehouse', tr.transit_warehouse_id, 'variant', tl.variant_id, 'qty', tl.dispatched_qty, 'value', tl.dispatched_value, 'line', n + tl.line_no) ORDER BY tl.line_no)
  INTO in_lines FROM app.stock_transfer_lines tl WHERE tl.company_id = c AND tl.transfer_id = tr.id;
  PERFORM app_private.stock_apply(d, 'transfer_dispatch', false, in_lines);

  PERFORM app_private.stock_document(d, 'transfer_dispatch', tr.branch_id, p_op, NULL);
  UPDATE app.stock_transfers x SET status = 'dispatched', dispatched_by = app.user_id(), dispatched_at = now(), version = x.version + 1
  WHERE x.company_id = c AND x.id = tr.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_transfer_dispatched', tr.id);
  RETURN app_private.res('transfer', tr.id, tr.version + 1);
END $$;

-- استلام التحويل (جزئي أو نهائي مع فقد): صلاحية الوجهة، والقيمة من لقطة السطر لا من متوسط العبور.
CREATE FUNCTION app_private.do_transfers_receive(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
BEGIN
  SELECT * INTO tr FROM app.stock_transfers x WHERE x.company_id = c AND x.id = (p ->> 'transfer')::uuid FOR UPDATE;
  IF tr.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT jsonb_agg(jsonb_build_object('variant', t.variant_id)) INTO all_lines FROM app.stock_transfer_lines t WHERE t.company_id = c AND t.transfer_id = tr.id;
  PERFORM app_private.require_stock('inventory.receive', tr.to_warehouse_id, all_lines);
  IF tr.status <> 'dispatched' THEN
    RAISE EXCEPTION 'transfer is %', tr.status USING ERRCODE = 'QDSTA', DETAIL = 'INVALID_STATUS';
  END IF;

  IF jsonb_typeof(req_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(req_lines) > 500 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  IF NOT is_final AND jsonb_array_length(req_lines) = 0 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  IF (SELECT count(DISTINCT (e ->> 'line')::integer) FROM jsonb_array_elements(req_lines) e) <> jsonb_array_length(req_lines) THEN
    PERFORM app_private.invalid('lines');
  END IF;

  -- قفل العبور والوجهة معاً مرة واحدة قبل أي stock_apply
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
    IF rq < 0 OR round(rq, 3) <> rq THEN
      PERFORM app_private.invalid('lines');
    END IF;
    SELECT * INTO tl FROM app.stock_transfer_lines t WHERE t.company_id = c AND t.transfer_id = tr.id AND t.line_no = ln;
    IF tl.line_no IS NULL THEN
      PERFORM app_private.invalid('lines');
    END IF;
    rem_q := tl.dispatched_qty - tl.received_qty - tl.lost_qty;
    IF rq > rem_q THEN
      RAISE EXCEPTION 'received exceeds dispatched' USING ERRCODE = 'QDSTA', DETAIL = 'EXCEEDS_DISPATCHED';
    END IF;
    IF rq > 0 THEN
      rem_v := tl.dispatched_value - tl.settled_value;
      rec_v := CASE WHEN rq = rem_q THEN rem_v ELSE least(rem_v, round(tl.dispatched_value * rq / tl.dispatched_qty, 3)) END;
      rec_cnt := rec_cnt + 1;
      rec_out := rec_out || jsonb_build_object('warehouse', tr.transit_warehouse_id, 'variant', tl.variant_id, 'qty', -rq, 'value', -rec_v, 'line', rec_cnt);
      rec_in := rec_in || jsonb_build_object('warehouse', tr.to_warehouse_id, 'variant', tl.variant_id, 'qty', rq, 'value', rec_v, 'line', rec_cnt);
      UPDATE app.stock_transfer_lines t SET received_qty = t.received_qty + rq, settled_value = t.settled_value + rec_v
      WHERE t.company_id = c AND t.transfer_id = tr.id AND t.line_no = ln;
    END IF;
  END LOOP;

  IF NOT is_final AND rec_cnt = 0 THEN
    PERFORM app_private.invalid('lines');
  END IF;

  IF rec_cnt > 0 THEN
    d_rec := app_private.new_id();
    -- ترقيم سطور الوجهة بعد سطور العبور (rec_cnt+1 .. 2*rec_cnt)
    SELECT jsonb_agg(jsonb_set(e, '{line}', to_jsonb((e ->> 'line')::integer + rec_cnt))) INTO rec_in FROM jsonb_array_elements(rec_in) e;
    PERFORM app_private.stock_apply(d_rec, 'transfer_receive', false, rec_out);
    PERFORM app_private.stock_apply(d_rec, 'transfer_receive', false, rec_in);
    PERFORM app_private.stock_document(d_rec, 'transfer_receive', to_branch, p_op, NULL);
  END IF;

  IF is_final THEN
    FOR tl IN SELECT * FROM app.stock_transfer_lines t WHERE t.company_id = c AND t.transfer_id = tr.id ORDER BY t.line_no LOOP
      rem_q := tl.dispatched_qty - tl.received_qty - tl.lost_qty;
      IF rem_q > 0 THEN
        IF why IS NULL OR char_length(why) < 3 THEN
          PERFORM app_private.invalid('reason');
        END IF;
        rem_v := tl.dispatched_value - tl.settled_value;
        loss_lines := loss_lines || jsonb_build_object('warehouse', tr.transit_warehouse_id, 'variant', tl.variant_id, 'qty', -rem_q, 'value', -rem_v);
        UPDATE app.stock_transfer_lines t SET lost_qty = t.lost_qty + rem_q, settled_value = t.dispatched_value, lost_reason = why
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
  ELSE
    UPDATE app.stock_transfers x SET version = x.version + 1 WHERE x.company_id = c AND x.id = tr.id;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_transfer_received', tr.id);
  RETURN app_private.res('transfer', tr.id, tr.version + 1);
END $$;

-- إلغاء التحويل: من draft أو approved فقط بسبب؛ يحرر claims التحويل.
CREATE FUNCTION app_private.do_transfers_cancel(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  tr app.stock_transfers;
  acts uuid[];
  l jsonb;
  why text := nullif(btrim(p ->> 'reason'), '');
BEGIN
  IF why IS NULL OR char_length(why) < 3 THEN
    PERFORM app_private.invalid('reason');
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
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_transfer_cancelled', tr.id);
  RETURN app_private.res('transfer', tr.id, tr.version + 1);
END $$;

-- بدء جلسة جرد: L2 حصري، لقطة، وتجميد إن كانت policy='freeze'.
CREATE FUNCTION app_private.do_counts_start(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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

-- تسجيل العدّ: الحي يقرأ المتوقع لحظة العدّ بلا قفل حصري؛ المجمّد يستعمل اللقطة.
CREATE FUNCTION app_private.do_counts_record(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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

-- اعتماد الجرد: SoD، L2 حصري، تحرير حجوزات هذا المخزن فقط عند الطلب، وتطبيق الفروق بمستند count_adjust واحد.
CREATE FUNCTION app_private.do_counts_approve(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  cs app.count_sessions;
  acts uuid[];
  rel jsonb := coalesce(p -> 'release', '[]'::jsonb);
  costs jsonb := coalesce(p -> 'costs', '[]'::jsonb);
  rid uuid;
  r app.reservations;
  cids uuid[];
  adj jsonb := '[]';
  cl record;
  uc numeric;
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

  -- L2 حصري على المخزن
  PERFORM pg_advisory_xact_lock(hashtextextended('stock:' || c::text || ':' || cs.warehouse_id::text, 0));

  -- أرصدة السطور المعدودة بالترتيب
  INSERT INTO app.stock_balances (company_id, warehouse_id, variant_id)
  SELECT c, cs.warehouse_id, t.variant_id FROM app.count_lines t
  WHERE t.company_id = c AND t.session_id = cs.id AND t.counted_qty IS NOT NULL AND t.delta <> 0 ORDER BY t.variant_id
  ON CONFLICT DO NOTHING;
  PERFORM 1 FROM app.stock_balances sb
  WHERE sb.company_id = c AND sb.warehouse_id = cs.warehouse_id
    AND sb.variant_id IN (SELECT t.variant_id FROM app.count_lines t WHERE t.company_id = c AND t.session_id = cs.id AND t.counted_qty IS NOT NULL)
  ORDER BY sb.variant_id FOR UPDATE;

  -- تحرير حجوزات هذا المخزن فقط ذرياً عند الطلب
  IF jsonb_typeof(rel) = 'array' AND jsonb_array_length(rel) > 0 THEN
    FOR rid IN SELECT DISTINCT e.v::uuid FROM jsonb_array_elements_text(rel) e(v) ORDER BY 1 LOOP
      SELECT * INTO r FROM app.reservations x WHERE x.company_id = c AND x.id = rid AND x.warehouse_id = cs.warehouse_id FOR UPDATE;
      IF r.id IS NULL THEN
        RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
      END IF;
      IF r.hold_status NOT IN ('held', 'confirmed') THEN
        RAISE EXCEPTION 'reservation is %', r.hold_status USING ERRCODE = 'QDSTA';
      END IF;
      SELECT coalesce(array_agg(s.id ORDER BY s.id), '{}') INTO cids FROM app.stock_claims s
      WHERE s.company_id = c AND s.reservation_id = r.id AND s.warehouse_id = cs.warehouse_id AND s.open > 0;
      PERFORM 1 FROM app.stock_balances sb
      WHERE sb.company_id = c AND sb.warehouse_id = cs.warehouse_id
        AND sb.variant_id IN (SELECT s.variant_id FROM app.stock_claims s WHERE s.company_id = c AND s.id = ANY (cids))
      ORDER BY sb.variant_id FOR UPDATE;
      PERFORM app_private.claims_close(c, cids);
      UPDATE app.reservations x SET hold_status = 'released', confirm_by = NULL, overdue_at = NULL, closed_at = now(), version = x.version + 1
      WHERE x.company_id = c AND x.id = r.id;
      PERFORM app_private.reservation_event(c, r.id, 'released', app.user_id(), 'count');
    END LOOP;
  END IF;

  -- بناء سطور فرق الجرد
  FOR cl IN SELECT t.variant_id, t.delta FROM app.count_lines t
    WHERE t.company_id = c AND t.session_id = cs.id AND t.counted_qty IS NOT NULL AND t.delta <> 0 ORDER BY t.variant_id LOOP
    uc := NULL;
    IF cl.delta > 0 AND jsonb_typeof(costs) = 'array' THEN
      SELECT (e ->> 'unit_cost')::numeric INTO uc FROM jsonb_array_elements(costs) e WHERE (e ->> 'variant')::uuid = cl.variant_id LIMIT 1;
    END IF;
    adj := adj || jsonb_build_object('warehouse', cs.warehouse_id, 'variant', cl.variant_id, 'qty', cl.delta,
      'value', CASE WHEN uc IS NOT NULL THEN round(cl.delta * uc, 3) END);
  END LOOP;

  IF jsonb_array_length(adj) > 0 THEN
    d := app_private.new_id();
    PERFORM app_private.stock_apply(d, 'count_adjust', false, adj);
    PERFORM app_private.stock_document(d, 'count_adjust', cs.branch_id, p_op, NULL);
  END IF;

  DELETE FROM app.warehouse_freezes f WHERE f.company_id = c AND f.warehouse_id = cs.warehouse_id AND f.count_session_id = cs.id;

  UPDATE app.count_sessions s SET status = 'approved', approved_by = app.user_id(), approved_at = now(), document_id = d, version = s.version + 1
  WHERE s.company_id = c AND s.id = cs.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'count_approved', cs.id);
  RETURN app_private.res('count', cs.id, cs.version + 1);
END $$;

-- إلغاء جلسة الجرد: من open فقط، يحذف التجميد بلا أثر على المخزون.
CREATE FUNCTION app_private.do_counts_cancel(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  cs app.count_sessions;
  why text := nullif(btrim(p ->> 'reason'), '');
BEGIN
  IF why IS NULL OR char_length(why) < 3 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  SELECT * INTO cs FROM app.count_sessions s WHERE s.company_id = c AND s.id = (p ->> 'session')::uuid FOR UPDATE;
  IF cs.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require('audit.count', NULL, cs.warehouse_id);
  IF cs.status <> 'open' THEN
    RAISE EXCEPTION 'count session is %', cs.status USING ERRCODE = 'QDSTA', DETAIL = 'INVALID_STATUS';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('stock:' || c::text || ':' || cs.warehouse_id::text, 0));
  DELETE FROM app.warehouse_freezes f WHERE f.company_id = c AND f.warehouse_id = cs.warehouse_id AND f.count_session_id = cs.id;
  UPDATE app.count_sessions s SET status = 'cancelled', cancelled_by = app.user_id(), cancelled_at = now(), cancel_reason = why, version = s.version + 1
  WHERE s.company_id = c AND s.id = cs.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'count_cancelled', cs.id);
  RETURN app_private.res('count', cs.id, cs.version + 1);
END $$;

-- القراءات: التحويلات والجرد.
CREATE FUNCTION app.list_transfers(p_warehouse uuid, p_status text, p_after uuid)
RETURNS TABLE (id uuid, branch_id uuid, year smallint, no bigint, from_warehouse_id uuid, to_warehouse_id uuid, transit_warehouse_id uuid, status text, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.view');
  RETURN QUERY SELECT t.id, t.branch_id, t.year, t.no, t.from_warehouse_id, t.to_warehouse_id, t.transit_warehouse_id, t.status, t.created_at, t.version
  FROM app.stock_transfers t
  WHERE t.company_id = c
    AND (p_warehouse IS NULL OR t.from_warehouse_id = p_warehouse OR t.to_warehouse_id = p_warehouse)
    AND (p_status IS NULL OR t.status = p_status)
    AND (p_after IS NULL OR t.id > p_after)
    AND (app_private.can('inventory.view', NULL, t.from_warehouse_id) OR app_private.can('inventory.view', NULL, t.to_warehouse_id))
  ORDER BY t.id LIMIT 101;
END $$;

CREATE FUNCTION app.read_transfer(p_transfer uuid)
RETURNS TABLE (id uuid, branch_id uuid, year smallint, no bigint, from_warehouse_id uuid, to_warehouse_id uuid, transit_warehouse_id uuid, status text, note text,
  created_by uuid, approved_by uuid, dispatched_by uuid, received_by uuid, cancel_reason text, created_at timestamptz, version integer, lines jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.view');
  RETURN QUERY SELECT t.id, t.branch_id, t.year, t.no, t.from_warehouse_id, t.to_warehouse_id, t.transit_warehouse_id, t.status, t.note,
    t.created_by, t.approved_by, t.dispatched_by, t.received_by, t.cancel_reason, t.created_at, t.version,
    (SELECT jsonb_agg(jsonb_build_object('line', l.line_no, 'variant', l.variant_id, 'qty', l.qty, 'dispatched', l.dispatched_qty, 'received', l.received_qty, 'lost', l.lost_qty, 'lostReason', l.lost_reason)
      || CASE WHEN app_private.can('inventory.adjust', NULL, t.from_warehouse_id) OR app_private.can('inventory.adjust', NULL, t.to_warehouse_id)
           THEN jsonb_build_object('dispatchedValue', l.dispatched_value, 'settledValue', l.settled_value) ELSE '{}' END ORDER BY l.line_no)
     FROM app.stock_transfer_lines l WHERE l.company_id = c AND l.transfer_id = t.id)
  FROM app.stock_transfers t
  WHERE t.company_id = c AND t.id = p_transfer
    AND (app_private.can('inventory.view', NULL, t.from_warehouse_id) OR app_private.can('inventory.view', NULL, t.to_warehouse_id));
END $$;

CREATE FUNCTION app.list_counts(p_warehouse uuid, p_after uuid)
RETURNS TABLE (id uuid, branch_id uuid, year smallint, no bigint, warehouse_id uuid, policy text, scope text, status text, document_id uuid, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT (app_private.can('audit.count') OR app_private.can('audit.approve')
       OR EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND (app_private.can('audit.count', NULL, w.id) OR app_private.can('audit.approve', NULL, w.id)))) THEN
    PERFORM app_private.require_any('audit.count');
  END IF;
  RETURN QUERY SELECT s.id, s.branch_id, s.year, s.no, s.warehouse_id, s.policy, s.scope, s.status, s.document_id, s.created_at, s.version
  FROM app.count_sessions s
  WHERE s.company_id = c
    AND (p_warehouse IS NULL OR s.warehouse_id = p_warehouse)
    AND (p_after IS NULL OR s.id > p_after)
    AND (app_private.can('audit.count', NULL, s.warehouse_id) OR app_private.can('audit.approve', NULL, s.warehouse_id))
  ORDER BY s.id LIMIT 101;
END $$;

-- قراءة سطور الجلسة (500 في الصفحة): جرد أعمى — expected_qty وsnapshot_qty وdelta تُرد NULL لمن لا يملك audit.approve.
CREATE FUNCTION app.read_count(p_count uuid, p_after uuid)
RETURNS TABLE (id uuid, session_id uuid, warehouse_id uuid, policy text, scope text, status text, document_id uuid,
  snapshot_qty numeric, snapshot_seq bigint, counted_qty numeric, expected_qty numeric, counted_seq bigint, delta numeric, counted_by uuid, counted_at timestamptz)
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
    l.counted_by, l.counted_at
  FROM app.count_lines l
  WHERE l.company_id = c AND l.session_id = cs.id AND (p_after IS NULL OR l.variant_id > p_after)
  ORDER BY l.variant_id LIMIT 501;
END $$;

GRANT EXECUTE ON FUNCTION app.list_transfers(uuid, text, uuid), app.read_transfer(uuid), app.list_counts(uuid, uuid), app.read_count(uuid, uuid) TO qayd_app;
