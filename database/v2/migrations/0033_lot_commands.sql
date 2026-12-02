-- أوامر الدفعات وتفعيل التتبع والبدائل وقراءاتها (R4-05A).
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
UPDATE app.command_types SET payload_keys = '{kind,name,category,activity,unit,price,options,variants,tracking}' WHERE type = 'catalog.create_product';
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('lots.block', 1, 'company', 'do_lots_block', 'inventory.adjust', 'company', 'normal', true, false, false, 1, '{lot,reason}', true, NULL, NULL, '{}'),
  ('lots.recall', 1, 'company', 'do_lots_recall', 'inventory.adjust', 'company', 'normal', true, false, false, 1, '{lot,reason}', true, NULL, NULL, '{}'),
  ('lots.correct_expiry', 1, 'company', 'do_lots_correct_expiry', 'inventory.adjust', 'company', 'normal', true, false, false, 1, '{lot,expiry,reason}', true, NULL, NULL, '{}'),
  ('reservations.swap_lot', 1, 'company', 'do_reservations_swap_lot', 'reservations.handover', 'entity', 'normal', false, false, false, 1, '{reservation,line,lot}', true, NULL, NULL, '{}'),
  ('catalog.enable_tracking', 1, 'company', 'do_catalog_enable_tracking', 'catalog.manage', 'entity', 'normal', false, false, false, 500, '{product,track_lot,track_expiry,track_serial,valuation,min_shelf_days,warehouses}', true, NULL, NULL, '{}'),
  ('substitutions.create_group', 1, 'company', 'do_substitutions_create_group', 'catalog.manage', 'company', 'normal', false, false, false, 1, '{name}', true, NULL, NULL, '{}'),
  ('substitutions.add', 1, 'company', 'do_substitutions_add', 'catalog.manage', 'entity', 'normal', false, false, false, 1, '{group,product}', true, NULL, NULL, '{}'),
  ('substitutions.remove', 1, 'company', 'do_substitutions_remove', 'catalog.manage', 'entity', 'normal', false, false, false, 1, '{group,product}', true, NULL, NULL, '{}');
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
    WHEN p_action LIKE 'lot\_%' THEN 'lot'
    WHEN p_action LIKE 'substitution\_%' THEN 'substitution_group'
    WHEN p_action LIKE 'customer\_%' THEN 'customer'
    WHEN p_action = 'reservation_policy_set' THEN 'reservation_policy'
    WHEN p_action LIKE 'reservation\_%' THEN 'reservation'
    ELSE 'membership' END
$$;

-- تحديث stock_lines لتمرير lots اختيارياً في أوامر الدفتر (open/adjust/dispose).
CREATE OR REPLACE FUNCTION app_private.stock_lines(p_warehouse uuid, p jsonb, p_mode text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  x jsonb;
  q numeric;
  cost numeric;
  res jsonb := '[]';
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'array' OR jsonb_array_length(p) = 0 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR x IN SELECT jsonb_array_elements(p) LOOP
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - CASE p_mode WHEN 'dispose' THEN '{variant,qty,lots}'::text[] ELSE '{variant,qty,cost,lots}'::text[] END) <> '{}'::jsonb
       OR jsonb_typeof(x -> 'variant') IS DISTINCT FROM 'string' THEN
      PERFORM app_private.invalid('lines');
    END IF;
    q := app_private.qty_arg(x -> 'qty', p_mode = 'adjust');
    cost := app_private.money_arg(x -> 'cost', 'lines');
    IF (p_mode = 'open' AND cost IS NULL) OR (p_mode = 'adjust' AND q < 0 AND cost IS NOT NULL) THEN
      PERFORM app_private.invalid('lines');
    END IF;
    res := res || (jsonb_build_object('warehouse', p_warehouse, 'variant', x ->> 'variant', 'qty', CASE p_mode WHEN 'dispose' THEN -q ELSE q END,
      'value', round(q * cost, 3)) || CASE WHEN x ? 'lots' THEN jsonb_build_object('lots', x -> 'lots') ELSE '{}' END);
  END LOOP;
  RETURN res;
END $$;

-- تحديث catalog.create_product ليأخذ tracking الصريح أو من آخر قالب طُبّق على نشاط المنتج (بيانات لا كود).
CREATE OR REPLACE FUNCTION app_private.do_catalog_create_product(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v uuid := app_private.new_id();
  c uuid := app.company_id();
  a uuid := (p ->> 'activity')::uuid;
  tr jsonb := p -> 'tracking';
  tpl record;
  t_lot boolean := false;
  t_exp boolean := false;
  t_ser boolean := false;
  t_val text := 'wac';
  t_cond text := 'new';
  t_min smallint := 0;
  x jsonb;
  i integer := 0;
BEGIN
  PERFORM app_private.require('catalog.manage', NULL, NULL, NULL, app_private.activity_list(a));
  IF jsonb_typeof(p -> 'variants') IS DISTINCT FROM 'array' OR jsonb_array_length(p -> 'variants') = 0
     OR jsonb_typeof(coalesce(p -> 'options', '[]')) <> 'array' OR jsonb_array_length(coalesce(p -> 'options', '[]')) > 10 THEN
    PERFORM app_private.invalid('variants');
  END IF;
  IF tr IS NOT NULL AND jsonb_typeof(tr) = 'object' THEN
    t_lot := coalesce((tr ->> 'track_lot')::boolean, false);
    t_exp := coalesce((tr ->> 'track_expiry')::boolean, false);
    t_ser := coalesce((tr ->> 'track_serial')::boolean, false);
    t_val := coalesce(tr ->> 'valuation', 'wac');
    t_cond := coalesce(tr ->> 'condition', 'new');
    t_min := coalesce((tr ->> 'min_shelf_days')::smallint, 0);
  ELSIF a IS NOT NULL AND p ->> 'kind' <> 'service' THEN
    SELECT tt.track_lot, tt.track_expiry, tt.track_serial, tt.valuation, tt.min_shelf_days INTO tpl
    FROM app.template_applications ta
    JOIN app.template_tracking tt ON tt.template_key = ta.template_key AND tt.version = ta.version
    WHERE ta.company_id = c AND ta.activity_id = a ORDER BY ta.applied_at DESC, ta.id DESC LIMIT 1;
    IF FOUND THEN
      t_lot := tpl.track_lot; t_exp := tpl.track_expiry; t_ser := tpl.track_serial; t_val := tpl.valuation; t_min := tpl.min_shelf_days;
    END IF;
  END IF;
  IF (t_exp AND NOT t_lot) OR (t_val = 'specific' AND NOT t_ser) OR (p ->> 'kind' = 'service' AND (t_lot OR t_exp OR t_ser)) THEN
    PERFORM app_private.invalid('tracking');
  END IF;

  INSERT INTO app.products (company_id, id, kind, name, category_id, activity_id, base_unit, price, track_lot, track_expiry, track_serial, valuation, condition, min_shelf_days)
  VALUES (c, v, p ->> 'kind', p ->> 'name', (p ->> 'category')::uuid, a, p ->> 'unit', app_private.money_arg(p -> 'price', 'price'),
    t_lot, t_exp, t_ser, t_val, t_cond, t_min);
  FOR x IN SELECT jsonb_array_elements(coalesce(p -> 'options', '[]')) LOOP
    i := i + 1;
    INSERT INTO app.product_options (company_id, product_id, definition_id, position) VALUES (c, v, (x #>> '{}')::uuid, i);
  END LOOP;
  FOR x IN SELECT jsonb_array_elements(p -> 'variants') LOOP
    PERFORM app_private.add_variant(v, x);
  END LOOP;
  PERFORM app_private.record_company_event(c, app.user_id(), 'product_created', v);
  RETURN app_private.res('product', v, 1);
END $$;

-- تحديث transfers.dispatch وtransfers.receive لتمرير دفعات claim وحفظها للعبور والاستلام.
CREATE OR REPLACE FUNCTION app_private.do_transfers_dispatch(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
    jsonb_agg(jsonb_build_object('warehouse', tr.from_warehouse_id, 'variant', tl.variant_id, 'qty', -tl.qty, 'line', tl.line_no)
      || coalesce((SELECT jsonb_build_object('lots', jsonb_agg(jsonb_build_object('lot', cl.lot_id, 'qty', cl.open) ORDER BY cl.lot_id))
        FROM app.stock_claims sc JOIN app.claim_lots cl ON cl.company_id = sc.company_id AND cl.claim_id = sc.id
        WHERE sc.company_id = c AND sc.transfer_id = tr.id AND sc.transfer_line = tl.line_no AND cl.open > 0
        HAVING count(*) > 0), '{}'::jsonb)
      ORDER BY tl.line_no)
  INTO n, out_lines FROM app.stock_transfer_lines tl WHERE tl.company_id = c AND tl.transfer_id = tr.id;
  PERFORM app_private.require_stock('transfers.create', tr.from_warehouse_id, out_lines);
  IF tr.status <> 'approved' THEN
    RAISE EXCEPTION 'transfer is %', tr.status USING ERRCODE = 'QDSTA', DETAIL = 'INVALID_STATUS';
  END IF;

  SELECT jsonb_agg(x) INTO lock_pairs FROM (
    SELECT jsonb_build_object('warehouse', tr.from_warehouse_id, 'variant', tl.variant_id) AS x FROM app.stock_transfer_lines tl WHERE tl.company_id = c AND tl.transfer_id = tr.id
    UNION ALL
    SELECT jsonb_build_object('warehouse', tr.transit_warehouse_id, 'variant', tl.variant_id) AS x FROM app.stock_transfer_lines tl WHERE tl.company_id = c AND tl.transfer_id = tr.id
  ) u;
  PERFORM app_private.lock_stock(c, lock_pairs);

  PERFORM app_private.claims_consume(c, ARRAY(SELECT s.id FROM app.stock_claims s WHERE s.company_id = c AND s.transfer_id = tr.id AND s.open > 0));

  out_res := app_private.stock_apply(d, 'transfer_dispatch', false, out_lines);

  UPDATE app.stock_transfer_lines tl
  SET dispatched_qty = tl.qty, dispatched_value = -(r.value),
      dispatched_lots = CASE WHEN r.lots IS NOT NULL THEN (SELECT jsonb_agg(jsonb_build_object('lot', e ->> 'lot', 'qty', (e ->> 'qty')::numeric, 'settled', 0)) FROM jsonb_array_elements(r.lots) e) END
  FROM jsonb_to_recordset(out_res) r (line smallint, value numeric, lots jsonb)
  WHERE tl.company_id = c AND tl.transfer_id = tr.id AND tl.line_no = r.line;

  SELECT jsonb_agg(jsonb_build_object('warehouse', tr.transit_warehouse_id, 'variant', tl.variant_id, 'qty', tl.dispatched_qty, 'value', tl.dispatched_value, 'line', n + tl.line_no)
    || CASE WHEN tl.dispatched_lots IS NOT NULL THEN jsonb_build_object('lots', (SELECT jsonb_agg(jsonb_build_object('lot', e ->> 'lot', 'qty', (e ->> 'qty')::numeric)) FROM jsonb_array_elements(tl.dispatched_lots) e)) ELSE '{}' END
    ORDER BY tl.line_no)
  INTO in_lines FROM app.stock_transfer_lines tl WHERE tl.company_id = c AND tl.transfer_id = tr.id;
  PERFORM app_private.stock_apply(d, 'transfer_dispatch', false, in_lines);

  PERFORM app_private.stock_document(d, 'transfer_dispatch', tr.branch_id, p_op, NULL);
  UPDATE app.stock_transfers x SET status = 'dispatched', dispatched_by = app.user_id(), dispatched_at = now(), version = x.version + 1
  WHERE x.company_id = c AND x.id = tr.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_transfer_dispatched', tr.id);
  RETURN app_private.res('transfer', tr.id, tr.version + 1);
END $$;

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

  IF NOT is_final AND rec_cnt = 0 THEN
    PERFORM app_private.invalid('lines');
  END IF;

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
        IF why IS NULL OR char_length(why) < 3 THEN
          PERFORM app_private.invalid('reason');
        END IF;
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
  ELSE
    UPDATE app.stock_transfers x SET version = x.version + 1 WHERE x.company_id = c AND x.id = tr.id;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_transfer_received', tr.id);
  RETURN app_private.res('transfer', tr.id, tr.version + 1);
END $$;

-- حظر دفعة: ok → blocked.
CREATE FUNCTION app_private.do_lots_block(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  lt app.lots;
  why text := nullif(btrim(p ->> 'reason'), '');
BEGIN
  PERFORM app_private.require('inventory.adjust');
  IF why IS NULL OR char_length(why) < 3 THEN PERFORM app_private.invalid('reason'); END IF;
  SELECT * INTO lt FROM app.lots x WHERE x.company_id = c AND x.id = (p ->> 'lot')::uuid FOR UPDATE;
  IF lt.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  IF lt.status <> 'ok' THEN RAISE EXCEPTION 'lot is %', lt.status USING ERRCODE = 'QDSTA'; END IF;
  UPDATE app.lots x SET status = 'blocked', status_reason = why, version = x.version + 1 WHERE x.company_id = c AND x.id = lt.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'lot_blocked', lt.id);
  RETURN app_private.res('lot', lt.id, lt.version + 1);
END $$;

-- سحب دفعة: ok أو blocked → recalled.
CREATE FUNCTION app_private.do_lots_recall(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  lt app.lots;
  why text := nullif(btrim(p ->> 'reason'), '');
BEGIN
  PERFORM app_private.require('inventory.adjust');
  IF why IS NULL OR char_length(why) < 3 THEN PERFORM app_private.invalid('reason'); END IF;
  SELECT * INTO lt FROM app.lots x WHERE x.company_id = c AND x.id = (p ->> 'lot')::uuid FOR UPDATE;
  IF lt.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  IF lt.status = 'recalled' THEN RAISE EXCEPTION 'lot already recalled' USING ERRCODE = 'QDSTA'; END IF;
  UPDATE app.lots x SET status = 'recalled', status_reason = why, version = x.version + 1 WHERE x.company_id = c AND x.id = lt.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'lot_recalled', lt.id);
  RETURN app_private.res('lot', lt.id, lt.version + 1);
END $$;

-- تصحيح تاريخ الصلاحية بسبب، مع تسجيل القديمة والجديدة في audit_changes.
CREATE FUNCTION app_private.do_lots_correct_expiry(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  lt app.lots;
  new_exp date := (p ->> 'expiry')::date;
  why text := nullif(btrim(p ->> 'reason'), '');
  ev uuid;
BEGIN
  PERFORM app_private.require('inventory.adjust');
  IF why IS NULL OR char_length(why) < 3 THEN PERFORM app_private.invalid('reason'); END IF;
  SELECT * INTO lt FROM app.lots x WHERE x.company_id = c AND x.id = (p ->> 'lot')::uuid FOR UPDATE;
  IF lt.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  PERFORM set_config('app.correcting_expiry', '1', true);
  UPDATE app.lots x SET expiry_date = new_exp, version = x.version + 1 WHERE x.company_id = c AND x.id = lt.id;
  PERFORM set_config('app.correcting_expiry', '', true);
  PERFORM app_private.record_company_event(c, app.user_id(), 'lot_expiry_corrected', lt.id);
  ev := current_setting('app.op_event', true)::uuid;
  INSERT INTO app.audit_changes (company_id, event_id, field, old_value, new_value)
  VALUES (c, ev, 'expiry_date', to_jsonb(lt.expiry_date), to_jsonb(new_exp));
  RETURN app_private.res('lot', lt.id, lt.version + 1);
END $$;

-- تبديل دفعة حجز بأخرى سليمة ذرياً: الرصيد ثم الدفعتان بترتيب lot_id.
CREATE FUNCTION app_private.do_reservations_swap_lot(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  old_cl record;
BEGIN
  IF r.hold_status NOT IN ('held', 'confirmed') THEN
    RAISE EXCEPTION 'reservation is %', r.hold_status USING ERRCODE = 'QDSTA';
  END IF;
  SELECT * INTO sc FROM app.stock_claims s WHERE s.company_id = c AND s.reservation_id = r.id AND s.line_no = ln AND s.open > 0 FOR UPDATE;
  IF sc.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO lt FROM app.lots x WHERE x.company_id = c AND x.id = target_lot AND x.variant_id = sc.variant_id;
  IF lt.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  SELECT p0.min_shelf_days INTO pr FROM app.product_variants pv JOIN app.products p0 ON p0.company_id = pv.company_id AND p0.id = pv.product_id
  WHERE pv.company_id = c AND pv.id = sc.variant_id;
  IF lt.status <> 'ok' OR (lt.expiry_date IS NOT NULL AND lt.expiry_date < today + pr.min_shelf_days) THEN
    RAISE EXCEPTION 'target lot unsellable' USING ERRCODE = 'QDSTA', DETAIL = 'LOT_UNSELLABLE';
  END IF;

  PERFORM app_private.lock_stock(c, jsonb_build_array(jsonb_build_object('warehouse', sc.warehouse_id, 'variant', sc.variant_id)));
  -- قفل الدفعات المعنية بترتيب lot_id
  PERFORM 1 FROM app.lot_balances lb WHERE lb.company_id = c AND lb.warehouse_id = sc.warehouse_id AND lb.variant_id = sc.variant_id
    AND (lb.lot_id = target_lot OR lb.lot_id IN (SELECT x.lot_id FROM app.claim_lots x WHERE x.company_id = c AND x.claim_id = sc.id AND x.open > 0))
  ORDER BY lb.lot_id FOR UPDATE;

  SELECT * INTO lb_new FROM app.lot_balances lb WHERE lb.company_id = c AND lb.warehouse_id = sc.warehouse_id AND lb.variant_id = sc.variant_id AND lb.lot_id = target_lot;
  IF lb_new.lot_id IS NULL OR lb_new.on_hand - lb_new.reserved < sc.open THEN
    RAISE EXCEPTION 'target lot not available' USING ERRCODE = 'QDSTA', DETAIL = 'NOT_AVAILABLE';
  END IF;

  FOR old_cl IN SELECT x.lot_id, x.open FROM app.claim_lots x WHERE x.company_id = c AND x.claim_id = sc.id AND x.open > 0 ORDER BY x.lot_id FOR UPDATE LOOP
    UPDATE app.claim_lots x SET released = x.released + old_cl.open WHERE x.company_id = c AND x.claim_id = sc.id AND x.lot_id = old_cl.lot_id;
    UPDATE app.lot_balances lb SET reserved = lb.reserved - old_cl.open
    WHERE lb.company_id = c AND lb.warehouse_id = sc.warehouse_id AND lb.variant_id = sc.variant_id AND lb.lot_id = old_cl.lot_id;
  END LOOP;

  INSERT INTO app.claim_lots (company_id, claim_id, lot_id, qty) VALUES (c, sc.id, target_lot, sc.open)
  ON CONFLICT (company_id, claim_id, lot_id) DO UPDATE SET qty = app.claim_lots.qty + EXCLUDED.qty;
  UPDATE app.lot_balances lb SET reserved = lb.reserved + sc.open
  WHERE lb.company_id = c AND lb.warehouse_id = sc.warehouse_id AND lb.variant_id = sc.variant_id AND lb.lot_id = target_lot;

  PERFORM app_private.record_company_event(c, app.user_id(), 'reservation_lot_swapped', r.id);
  RETURN app_private.res('reservation', r.id, r.version);
END $$;

-- تفعيل التتبع بجرد كامل (R4-05 §5): L1 المنتج، L2 حصري لكل مخزن فيه رصيد، بلا claims مفتوحة، ومطابقة تامة للرصيد.
CREATE FUNCTION app_private.do_catalog_enable_tracking(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  w_ids uuid[];
  w uuid;
  k bigint;
  wh_obj jsonb;
  ln_obj jsonb;
  le jsonb;
  vid uuid;
  lid uuid;
  lno text;
  lexp date;
  lq numeric;
  lsum numeric;
  bal record;
  provided_pairs integer := 0;
  needed_pairs integer := 0;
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

  -- المخازن التي فيها رصيد للمنتج (نحتاج inventory.adjust على كل منها + L2 حصري)
  SELECT coalesce(array_agg(DISTINCT sb.warehouse_id ORDER BY sb.warehouse_id), '{}') INTO w_ids
  FROM app.stock_balances sb JOIN app.product_variants pv ON pv.company_id = sb.company_id AND pv.id = sb.variant_id
  WHERE sb.company_id = c AND pv.product_id = pid AND sb.on_hand > 0;

  FOREACH w IN ARRAY w_ids LOOP
    PERFORM app_private.require('inventory.adjust', NULL, w, NULL, app_private.activity_list(pr.activity_id));
  END LOOP;

  -- L2 حصري بترتيب مفتاح القفل
  FOR k IN SELECT DISTINCT hashtextextended('stock:' || c::text || ':' || x::text, 0) FROM unnest(w_ids) x ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(k);
  END LOOP;

  -- قفل أرصدة المنتج بالترتيب
  PERFORM 1 FROM app.stock_balances sb JOIN app.product_variants pv ON pv.company_id = sb.company_id AND pv.id = sb.variant_id
  WHERE sb.company_id = c AND pv.product_id = pid ORDER BY sb.warehouse_id, sb.variant_id FOR UPDATE OF sb;

  -- لا claims مفتوحة على أي متغير للمنتج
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

  IF t_lot AND NOT pr.track_lot THEN
    FOR wh_obj IN SELECT jsonb_array_elements(coalesce(p -> 'warehouses', '[]'::jsonb)) LOOP
      w := (wh_obj ->> 'warehouse')::uuid;
      FOR ln_obj IN SELECT jsonb_array_elements(coalesce(wh_obj -> 'lines', '[]'::jsonb)) LOOP
        vid := (ln_obj ->> 'variant')::uuid;
        SELECT sb.on_hand, sb.value INTO bal FROM app.stock_balances sb JOIN app.product_variants pv ON pv.company_id = sb.company_id AND pv.id = sb.variant_id
        WHERE sb.company_id = c AND sb.warehouse_id = w AND sb.variant_id = vid AND pv.product_id = pid;
        IF bal.on_hand IS NULL OR bal.on_hand = 0 THEN
          RAISE EXCEPTION 'count mismatch' USING ERRCODE = 'QDSTA', DETAIL = 'COUNT_MISMATCH';
        END IF;
        provided_pairs := provided_pairs + 1;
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

-- أوامر مجموعات البدائل (C19).
CREATE FUNCTION app_private.do_substitutions_create_group(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  g uuid := app_private.new_id();
BEGIN
  PERFORM app_private.require('catalog.manage');
  INSERT INTO app.substitution_groups (company_id, id, name) VALUES (c, g, btrim(p ->> 'name'));
  PERFORM app_private.record_company_event(c, app.user_id(), 'substitution_group_created', g);
  RETURN app_private.res('substitution_group', g, 1);
END $$;

CREATE FUNCTION app_private.do_substitutions_add(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  g uuid := (p ->> 'group')::uuid;
  pid uuid := (p ->> 'product')::uuid;
  ver integer;
BEGIN
  PERFORM app_private.require('catalog.manage');
  SELECT x.version INTO ver FROM app.substitution_groups x WHERE x.company_id = c AND x.id = g FOR UPDATE;
  IF ver IS NULL OR NOT EXISTS (SELECT 1 FROM app.products pr WHERE pr.company_id = c AND pr.id = pid) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO app.substitution_members (company_id, group_id, product_id) VALUES (c, g, pid);
  UPDATE app.substitution_groups x SET version = x.version + 1 WHERE x.company_id = c AND x.id = g;
  PERFORM app_private.record_company_event(c, app.user_id(), 'substitution_member_added', g);
  RETURN app_private.res('substitution_group', g, ver + 1);
END $$;

CREATE FUNCTION app_private.do_substitutions_remove(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  g uuid := (p ->> 'group')::uuid;
  pid uuid := (p ->> 'product')::uuid;
  ver integer;
BEGIN
  PERFORM app_private.require('catalog.manage');
  SELECT x.version INTO ver FROM app.substitution_groups x WHERE x.company_id = c AND x.id = g FOR UPDATE;
  IF ver IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  DELETE FROM app.substitution_members m WHERE m.company_id = c AND m.group_id = g AND m.product_id = pid;
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  UPDATE app.substitution_groups x SET version = x.version + 1 WHERE x.company_id = c AND x.id = g;
  PERFORM app_private.record_company_event(c, app.user_id(), 'substitution_member_removed', g);
  RETURN app_private.res('substitution_group', g, ver + 1);
END $$;

-- القراءات: الدفعات، وتتبع الدفعة، والدفعات القريبة الانتهاء.
CREATE FUNCTION app.list_lots(p_variant uuid, p_after uuid)
RETURNS TABLE (id uuid, variant_id uuid, lot_no text, expiry_date date, status text, status_reason text, on_hand numeric, reserved numeric, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.view');
  RETURN QUERY SELECT lt.id, lt.variant_id, lt.lot_no, lt.expiry_date, lt.status, lt.status_reason,
    coalesce(b.on_hand, 0), coalesce(b.reserved, 0), lt.version
  FROM app.lots lt
  LEFT JOIN LATERAL (
    SELECT sum(lb.on_hand) AS on_hand, sum(lb.reserved) AS reserved
    FROM app.lot_balances lb WHERE lb.company_id = c AND lb.lot_id = lt.id AND app_private.can('inventory.view', NULL, lb.warehouse_id)
  ) b ON true
  WHERE lt.company_id = c AND (p_variant IS NULL OR lt.variant_id = p_variant) AND (p_after IS NULL OR lt.id > p_after)
  ORDER BY lt.id LIMIT 101;
END $$;

CREATE FUNCTION app.read_lot_trace(p_lot uuid)
RETURNS TABLE (id uuid, variant_id uuid, lot_no text, expiry_date date, status text, status_reason text, balances jsonb, movements jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.view');
  RETURN QUERY SELECT lt.id, lt.variant_id, lt.lot_no, lt.expiry_date, lt.status, lt.status_reason,
    coalesce((SELECT jsonb_agg(jsonb_build_object('warehouse', lb.warehouse_id, 'onHand', lb.on_hand, 'reserved', lb.reserved) ORDER BY lb.warehouse_id)
      FROM app.lot_balances lb WHERE lb.company_id = c AND lb.lot_id = lt.id AND app_private.can('inventory.view', NULL, lb.warehouse_id)), '[]'::jsonb),
    coalesce((SELECT jsonb_agg(jsonb_build_object('warehouse', ml.warehouse_id, 'seq', ml.seq, 'document', sm.document_id, 'type', sd.type, 'qty', ml.qty_delta, 'at', sd.posted_at) ORDER BY ml.warehouse_id, ml.seq)
      FROM app.movement_lots ml
      JOIN app.stock_movements sm ON sm.company_id = ml.company_id AND sm.warehouse_id = ml.warehouse_id AND sm.variant_id = ml.variant_id AND sm.seq = ml.seq
      JOIN app.stock_documents sd ON sd.company_id = sm.company_id AND sd.id = sm.document_id
      WHERE ml.company_id = c AND ml.lot_id = lt.id AND app_private.can('inventory.view', NULL, ml.warehouse_id)), '[]'::jsonb)
  FROM app.lots lt WHERE lt.company_id = c AND lt.id = p_lot;
END $$;

CREATE FUNCTION app.list_lots_expiring(p_days integer, p_after uuid)
RETURNS TABLE (id uuid, variant_id uuid, lot_no text, expiry_date date, status text, on_hand numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d integer := coalesce(p_days, 30);
  cutoff date := app_private.company_today(c) + greatest(0, least(d, 3650));
BEGIN
  PERFORM app_private.require_any('inventory.view');
  RETURN QUERY SELECT lt.id, lt.variant_id, lt.lot_no, lt.expiry_date, lt.status, coalesce(b.on_hand, 0)
  FROM app.lots lt
  LEFT JOIN LATERAL (
    SELECT sum(lb.on_hand) AS on_hand FROM app.lot_balances lb
    WHERE lb.company_id = c AND lb.lot_id = lt.id AND app_private.can('inventory.view', NULL, lb.warehouse_id)
  ) b ON true
  WHERE lt.company_id = c AND lt.expiry_date IS NOT NULL AND lt.expiry_date <= cutoff
    AND coalesce(b.on_hand, 0) > 0 AND (p_after IS NULL OR lt.id > p_after)
  ORDER BY lt.expiry_date, lt.id LIMIT 101;
END $$;

GRANT EXECUTE ON FUNCTION app.list_lots(uuid, uuid), app.read_lot_trace(uuid), app.list_lots_expiring(integer, uuid) TO qayd_app;
