-- R6-2 الجزء ب (R6-02B-PLAN B1، B2): قطع التحويل (V5) وسجل القطعة بلا «فقد» مؤقت، ومسودات فاتورة المناقلة
-- وطلب الفرع متعدد السطور، وقراءات الفاتورة.
SET LOCAL ROLE qayd_owner;

-- B1: القطعة في الطريق ------------------------------------------------------------------------------
-- «moving» حالة داخل الأمر فقط: الخروج يكتبها والدخول يشترطها، والحارس يرفض بقاءها عند الالتزام.
ALTER TABLE app.serial_units DROP CONSTRAINT serial_units_disposition_check;
ALTER TABLE app.serial_units ADD CONSTRAINT serial_units_disposition_check CHECK (disposition IN ('stock', 'sold', 'lost', 'scrapped', 'supplier', 'moving'));

-- يعمل عند الالتزام خارج دالة الأمر، فيقرأ بصلاحية مالكه (كحارس 0024 للمتغيرات).
CREATE FUNCTION app_private.check_serial_moving() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.serial_units u WHERE u.company_id = NEW.company_id AND u.id = NEW.id AND u.disposition = 'moving') THEN
    RAISE EXCEPTION 'serial unit left in transit state' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER z95_moving AFTER INSERT OR UPDATE ON app.serial_units DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.disposition = 'moving') EXECUTE FUNCTION app_private.check_serial_moving();

-- قطع سطر التحويل: مختارة قبل الإرسال، ثم مرسلة، ثم مستلمة أو مفقودة. القطعة لا تكون في تحويلين مفتوحين.
CREATE TABLE app.stock_transfer_units (
  company_id  uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  transfer_id uuid NOT NULL,
  line_no     smallint NOT NULL,
  unit_id     uuid NOT NULL,
  state       text NOT NULL CHECK (state IN ('picked', 'sent', 'received', 'lost')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, transfer_id, unit_id),
  FOREIGN KEY (company_id, transfer_id, line_no) REFERENCES app.stock_transfer_lines (company_id, transfer_id, line_no) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (company_id, unit_id) REFERENCES app.serial_units (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX stock_transfer_units_open_key ON app.stock_transfer_units (company_id, unit_id) WHERE state IN ('picked', 'sent');
CREATE INDEX stock_transfer_units_line_idx ON app.stock_transfer_units (company_id, transfer_id, line_no);
CREATE INDEX stock_transfer_units_unit_idx ON app.stock_transfer_units (company_id, unit_id);

-- الحالة تتقدم فقط، والحذف للمختارة وحدها (إعادة الاختيار والإلغاء).
CREATE FUNCTION app_private.guard_transfer_unit() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.state <> 'picked' THEN RAISE EXCEPTION 'transfer unit is %', OLD.state USING ERRCODE = '23514'; END IF;
    RETURN OLD;
  END IF;
  IF (NEW.company_id, NEW.transfer_id, NEW.line_no, NEW.unit_id) IS DISTINCT FROM (OLD.company_id, OLD.transfer_id, OLD.line_no, OLD.unit_id)
     OR NOT ((OLD.state = 'picked' AND NEW.state = 'sent') OR (OLD.state = 'sent' AND NEW.state IN ('received', 'lost'))) THEN
    RAISE EXCEPTION 'transfer unit % -> %', OLD.state, NEW.state USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t20_guard BEFORE UPDATE OR DELETE ON app.stock_transfer_units FOR EACH ROW EXECUTE FUNCTION app_private.guard_transfer_unit();
CREATE TRIGGER t41_keep BEFORE TRUNCATE ON app.stock_transfer_units FOR EACH STATEMENT EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.stock_transfer_units ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.stock_transfer_units FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.stock_transfer_units FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- اختيار قطع سطر: يستبدل المختارة. كل قطعة من متغير السطر، في مخزن المصدر، غير محجوزة، وليست في تحويل مفتوح آخر.
-- المعرّف: رقم القطعة (uuid) أو أحد معرّفاتها (SN/IMEI). العدد لا يزيد على كمية السطر (الإرسال يشترط التساوي).
CREATE FUNCTION app_private.transfer_pick(p_transfer uuid, p_line smallint, p_units jsonb) RETURNS integer
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  tr app.stock_transfers;
  tl app.stock_transfer_lines;
  ser boolean;
  se text;
  su uuid;
  ids uuid[] := '{}';
  u app.serial_units;
BEGIN
  SELECT * INTO tr FROM app.stock_transfers x WHERE x.company_id = c AND x.id = p_transfer;
  SELECT * INTO tl FROM app.stock_transfer_lines x WHERE x.company_id = c AND x.transfer_id = p_transfer AND x.line_no = p_line;
  IF tl.line_no IS NULL THEN PERFORM app_private.invalid('line'); END IF;
  SELECT pr.track_serial INTO ser FROM app.product_variants v JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
  WHERE v.company_id = c AND v.id = tl.variant_id;
  IF NOT ser OR jsonb_typeof(p_units) IS DISTINCT FROM 'array' OR jsonb_array_length(p_units) > tl.qty THEN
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
    IF su IS NULL OR su = ANY (ids) THEN PERFORM app_private.invalid('units'); END IF;
    ids := array_append(ids, su);
  END LOOP;
  DELETE FROM app.stock_transfer_units x WHERE x.company_id = c AND x.transfer_id = p_transfer AND x.line_no = p_line;
  FOREACH su IN ARRAY (SELECT coalesce(array_agg(x ORDER BY x), '{}') FROM unnest(ids) x) LOOP
    SELECT * INTO u FROM app.serial_units x WHERE x.company_id = c AND x.id = su FOR UPDATE;
    IF u.variant_id <> tl.variant_id THEN PERFORM app_private.invalid('units'); END IF;
    IF u.disposition <> 'stock' OR u.warehouse_id <> tr.from_warehouse_id THEN
      RAISE EXCEPTION 'serial not in stock' USING ERRCODE = 'QDSTA', DETAIL = 'SERIAL_NOT_IN_STOCK';
    END IF;
    IF EXISTS (SELECT 1 FROM app.claim_serials cs WHERE cs.company_id = c AND cs.unit_id = su AND cs.open) THEN
      RAISE EXCEPTION 'serial reserved' USING ERRCODE = 'QDSTA', DETAIL = 'BELOW_RESERVED';
    END IF;
    IF EXISTS (SELECT 1 FROM app.stock_transfer_units x WHERE x.company_id = c AND x.unit_id = su AND x.state IN ('picked', 'sent')) THEN
      RAISE EXCEPTION 'serial in another transfer' USING ERRCODE = 'QDSTA', DETAIL = 'SERIAL_IN_TRANSFER';
    END IF;
    INSERT INTO app.stock_transfer_units (company_id, transfer_id, line_no, unit_id, state) VALUES (c, p_transfer, p_line, su, 'picked');
  END LOOP;
  RETURN cardinality(ids);
END $$;

-- قطع الاستلام: المرسلة لهذا السطر. بلا units تُؤخذ كلها إن كانت الكمية تساوي الباقي، وإلا تُسمّى.
CREATE FUNCTION app_private.transfer_take_units(c uuid, p_transfer uuid, p_line smallint, p_qty numeric, p_units jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  sent uuid[];
  ids uuid[] := '{}';
  se text;
  su uuid;
BEGIN
  SELECT coalesce(array_agg(x.unit_id ORDER BY x.unit_id), '{}') INTO sent FROM app.stock_transfer_units x
  WHERE x.company_id = c AND x.transfer_id = p_transfer AND x.line_no = p_line AND x.state = 'sent';
  IF NOT EXISTS (SELECT 1 FROM app.stock_transfer_units x WHERE x.company_id = c AND x.transfer_id = p_transfer AND x.line_no = p_line) THEN
    IF p_units IS NOT NULL AND p_units <> 'null'::jsonb THEN PERFORM app_private.invalid('units'); END IF;
    RETURN NULL;
  END IF;
  IF p_units IS NULL OR p_units = 'null'::jsonb THEN
    IF p_qty <> cardinality(sent) THEN PERFORM app_private.invalid('units'); END IF;
    ids := sent;
  ELSE
    IF jsonb_typeof(p_units) <> 'array' OR jsonb_array_length(p_units) <> p_qty THEN PERFORM app_private.invalid('units'); END IF;
    FOR se IN SELECT jsonb_array_elements_text(p_units) LOOP
      su := NULL;
      IF se ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND se::uuid = ANY (sent) THEN
        su := se::uuid;
      ELSE
        SELECT si.unit_id INTO su FROM app.serial_identifiers si WHERE si.company_id = c AND si.value = app_private.norm_serial(se) AND si.unit_id = ANY (sent);
      END IF;
      IF su IS NULL OR su = ANY (ids) THEN PERFORM app_private.invalid('units'); END IF;
      ids := array_append(ids, su);
    END LOOP;
  END IF;
  UPDATE app.stock_transfer_units x SET state = 'received' WHERE x.company_id = c AND x.transfer_id = p_transfer AND x.unit_id = ANY (ids);
  RETURN (SELECT jsonb_agg(jsonb_build_object('unit', x) ORDER BY x) FROM unnest(ids) x);
END $$;

-- إلغاء التحويل يحرر قطعه المختارة.
CREATE FUNCTION app_private.on_transfer_cancel() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  DELETE FROM app.stock_transfer_units x WHERE x.company_id = NEW.company_id AND x.transfer_id = NEW.id AND x.state = 'picked';
  RETURN NULL;
END $$;
CREATE TRIGGER t60_units AFTER UPDATE OF status ON app.stock_transfers FOR EACH ROW
  WHEN (NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled') EXECUTE FUNCTION app_private.on_transfer_cancel();

-- دفتر المخزون: نسخة 0038 مع «moving» في التحويل (موضعان معلّمان بـ V5).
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
            -- V5: دخول التحويل لا يقبل إلا قطعة خرجت في الأمر نفسه (moving)
            IF p_type IN ('transfer_dispatch', 'transfer_receive') AND NOT p_reversal AND su_row.disposition <> 'moving' THEN
              PERFORM app_private.invalid('serials');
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
        -- V5: القطعة في التحويل «moving» لا «lost»، ولا تبقى كذلك بعد الالتزام (z95_moving)
        disp := CASE WHEN p_type IN ('transfer_dispatch', 'transfer_receive') AND NOT p_reversal THEN 'moving'
          ELSE CASE p_type WHEN 'sale' THEN 'sold' WHEN 'loss' THEN 'lost' WHEN 'damage' THEN 'scrapped' WHEN 'purchase_return' THEN 'supplier' ELSE 'lost' END END;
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

-- V5: الإرسال يشترط القطع كاملة ويمررها، وتصير «sent» (نسخة 0033).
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
      || CASE WHEN EXISTS (SELECT 1 FROM app.stock_transfer_units su WHERE su.company_id = c AND su.transfer_id = tr.id AND su.line_no = tl.line_no)
        THEN jsonb_build_object('serials', (SELECT jsonb_agg(jsonb_build_object('unit', su.unit_id) ORDER BY su.unit_id)
          FROM app.stock_transfer_units su WHERE su.company_id = c AND su.transfer_id = tr.id AND su.line_no = tl.line_no)) ELSE '{}' END
      ORDER BY tl.line_no)
  INTO n, out_lines FROM app.stock_transfer_lines tl WHERE tl.company_id = c AND tl.transfer_id = tr.id;
  PERFORM app_private.require_stock('transfers.create', tr.from_warehouse_id, out_lines);
  IF tr.status <> 'approved' THEN
    RAISE EXCEPTION 'transfer is %', tr.status USING ERRCODE = 'QDSTA', DETAIL = 'INVALID_STATUS';
  END IF;
  -- V5: سطر السيريال لا يُرسل إلا بقطعه كاملة (transfers.pick أو units عند الإنشاء)
  IF EXISTS (SELECT 1 FROM app.stock_transfer_lines tl
       JOIN app.product_variants v ON v.company_id = tl.company_id AND v.id = tl.variant_id
       JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
       WHERE tl.company_id = c AND tl.transfer_id = tr.id AND pr.track_serial
         AND tl.qty <> (SELECT count(*) FROM app.stock_transfer_units su WHERE su.company_id = c AND su.transfer_id = tr.id AND su.line_no = tl.line_no)) THEN
    RAISE EXCEPTION 'serial units missing' USING ERRCODE = 'QDSTA', DETAIL = 'SERIAL_UNITS_MISSING';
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
    || CASE WHEN EXISTS (SELECT 1 FROM app.stock_transfer_units su WHERE su.company_id = c AND su.transfer_id = tr.id AND su.line_no = tl.line_no)
        THEN jsonb_build_object('serials', (SELECT jsonb_agg(jsonb_build_object('unit', su.unit_id) ORDER BY su.unit_id)
          FROM app.stock_transfer_units su WHERE su.company_id = c AND su.transfer_id = tr.id AND su.line_no = tl.line_no)) ELSE '{}' END
    ORDER BY tl.line_no)
  INTO in_lines FROM app.stock_transfer_lines tl WHERE tl.company_id = c AND tl.transfer_id = tr.id;
  PERFORM app_private.stock_apply(d, 'transfer_dispatch', false, in_lines);
  UPDATE app.stock_transfer_units su SET state = 'sent' WHERE su.company_id = c AND su.transfer_id = tr.id AND su.state = 'picked';

  PERFORM app_private.stock_document(d, 'transfer_dispatch', tr.branch_id, p_op, NULL);
  UPDATE app.stock_transfers x SET status = 'dispatched', dispatched_by = app.user_id(), dispatched_at = now(), version = x.version + 1
  WHERE x.company_id = c AND x.id = tr.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_transfer_dispatched', tr.id);
  RETURN app_private.res('transfer', tr.id, tr.version + 1);
END $$;

-- V5: الاستلام يقبل units لسطر السيريال، والإقفال يسجل الباقي فاقداً بعينه (نسخة 0037).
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
  ser jsonb;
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
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - '{line,qty,units}'::text[]) <> '{}'::jsonb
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
      ser := app_private.transfer_take_units(c, tr.id, ln, rq, x -> 'units');
      rec_cnt := rec_cnt + 1;
      rec_out := rec_out || (jsonb_build_object('warehouse', tr.transit_warehouse_id, 'variant', tl.variant_id, 'qty', -rq, 'value', -rec_v, 'line', rec_cnt)
        || CASE WHEN alloc_lots IS NOT NULL THEN jsonb_build_object('lots', alloc_lots) ELSE '{}' END
        || CASE WHEN ser IS NOT NULL THEN jsonb_build_object('serials', ser) ELSE '{}' END);
      rec_in := rec_in || (jsonb_build_object('warehouse', tr.to_warehouse_id, 'variant', tl.variant_id, 'qty', rq, 'value', rec_v, 'line', rec_cnt)
        || CASE WHEN alloc_lots IS NOT NULL THEN jsonb_build_object('lots', alloc_lots) ELSE '{}' END
        || CASE WHEN ser IS NOT NULL THEN jsonb_build_object('serials', ser) ELSE '{}' END);
      UPDATE app.stock_transfer_lines t SET received_qty = t.received_qty + rq, settled_value = t.settled_value + rec_v, dispatched_lots = new_dl
      WHERE t.company_id = c AND t.transfer_id = tr.id AND t.line_no = ln;
    ELSIF x ? 'units' THEN
      PERFORM app_private.invalid('units');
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
        -- V5: القطع التي لم تصل تُسجل فاقداً بعينها
        WITH g AS (UPDATE app.stock_transfer_units su SET state = 'lost'
          WHERE su.company_id = c AND su.transfer_id = tr.id AND su.line_no = tl.line_no AND su.state = 'sent' RETURNING su.unit_id)
        SELECT jsonb_agg(jsonb_build_object('unit', g.unit_id) ORDER BY g.unit_id) INTO ser FROM g;
        loss_lines := loss_lines || (jsonb_build_object('warehouse', tr.transit_warehouse_id, 'variant', tl.variant_id, 'qty', -rem_q, 'value', -rem_v)
          || CASE WHEN alloc_lots IS NOT NULL THEN jsonb_build_object('lots', alloc_lots) ELSE '{}' END
          || CASE WHEN ser IS NOT NULL THEN jsonb_build_object('serials', ser) ELSE '{}' END);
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

-- V5: الإنشاء يقبل units لكل سطر، ولا رفض للسيريال (نسخة 0038).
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
  -- V5: قطع السيريال تُختار عند الإنشاء أو لاحقاً بـ transfers.pick
  FOR x IN SELECT e FROM jsonb_array_elements(l) e WHERE e -> 'units' <> 'null'::jsonb LOOP
    PERFORM app_private.transfer_pick(v_id, (x ->> 'line')::smallint, x -> 'units');
  END LOOP;

  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_transfer_created', v_id);
  RETURN app_private.res('transfer', v_id, 1);
END $$;

-- V5: طلب الشحن بسيريال مقبول؛ القطع تُختار على التحويل الناتج (نسخة 0038).
-- B2: حتى 200 بند، والطالب نقطة بيع (register) أو فرع (branch) من شاشة المخزون، واحد منهما فقط.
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
  VALUES (c, v_id, k, req_b, reg_id, sup_b, sup_w, 'requested', app.user_id(), cu, nullif(btrim(p ->> 'note'), ''),
    now() + make_interval(mins => st.answer_minutes), y, app_private.next_document_no(req_b, 'stock_request', y));
  INSERT INTO app.stock_request_lines (company_id, request_id, line_no, variant_id, qty)
  SELECT c, v_id, e.line, e.variant, e.qty FROM jsonb_to_recordset(l) e (line smallint, variant uuid, qty numeric);

  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_request_created', v_id);
  RETURN app_private.res('stock_request', v_id, 1);
END $$;

-- B2: طلب الفرع من شاشة المخزون بلا نقطة بيع. الطالب عندها هو الفرع نفسه (صلاحية الإنشاء على الفرع).
ALTER TABLE app.stock_requests ALTER COLUMN requester_register_id DROP NOT NULL;
ALTER TABLE app.stock_request_lines DROP CONSTRAINT stock_request_lines_line_no_check;
ALTER TABLE app.stock_request_lines ADD CONSTRAINT stock_request_lines_line_no_check CHECK (line_no BETWEEN 1 AND 200);
CREATE INDEX stock_requests_req_branch_open_idx ON app.stock_requests (company_id, requester_branch_id, status) WHERE requester_register_id IS NULL;

CREATE FUNCTION app_private.requester_can(sr app.stock_requests, p_acts uuid[] DEFAULT NULL) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT app_private.can('stock_requests.create', CASE WHEN sr.requester_register_id IS NULL THEN sr.requester_branch_id END, NULL, sr.requester_register_id, p_acts)
$$;

-- نسخ 0037 بفحص الطالب عبر requester_can (نقطة البيع أو الفرع) بدل نقطة البيع وحدها.
CREATE OR REPLACE FUNCTION app_private.do_stock_requests_cancel(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  PERFORM app_private.require('stock_requests.create', CASE WHEN sr.requester_register_id IS NULL THEN sr.requester_branch_id END, NULL, sr.requester_register_id, app_private.variant_activities(l));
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

CREATE OR REPLACE FUNCTION app_private.do_stock_requests_release(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
       OR app_private.requester_can(sr, acts)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF sr.status <> 'held' THEN RAISE EXCEPTION 'request is %', sr.status USING ERRCODE = 'QDSTA'; END IF;
  PERFORM app_private.lock_stock(c, l);
  PERFORM app_private.claims_close(c, ARRAY(SELECT s.id FROM app.stock_claims s WHERE s.company_id = c AND s.request_id = sr.id AND s.open > 0));
  UPDATE app.stock_requests x SET status = 'released', note = why, version = x.version + 1 WHERE x.company_id = c AND x.id = sr.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_request_released', sr.id);
  RETURN app_private.res('stock_request', sr.id, sr.version + 1);
END $$;

CREATE OR REPLACE FUNCTION app.list_stock_requests(p_box text, p_after uuid)
RETURNS TABLE (id uuid, year smallint, no bigint, kind text, status text, requester_branch_id uuid, supplier_branch_id uuid, answer_by timestamptz, hold_until timestamptz, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT (app_private.can('stock_requests.create') OR app_private.can('stock_requests.respond')
       OR EXISTS (SELECT 1 FROM app.pos_registers r WHERE r.company_id = c AND app_private.can('stock_requests.create', NULL, NULL, r.id))
       OR EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND app_private.can('stock_requests.create', b.id))
       OR EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND app_private.can('stock_requests.respond', NULL, w.id))) THEN
    PERFORM app_private.require_any('stock_requests.create');
  END IF;
  RETURN QUERY SELECT sr.id, sr.year, sr.no, sr.kind, sr.status, sr.requester_branch_id, sr.supplier_branch_id, sr.answer_by, sr.hold_until, sr.created_at, sr.version
  FROM app.stock_requests sr
  WHERE sr.company_id = c
    AND (p_after IS NULL OR sr.id > p_after)
    AND ((p_box = 'incoming' AND app_private.can('stock_requests.respond', NULL, sr.supplier_warehouse_id))
      OR (p_box = 'outgoing' AND app_private.requester_can(sr))
      OR (p_box IS NULL AND (app_private.can('stock_requests.respond', NULL, sr.supplier_warehouse_id) OR app_private.requester_can(sr))))
  ORDER BY sr.id LIMIT 101;
END $$;

CREATE OR REPLACE FUNCTION app.read_stock_request(p_request uuid)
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
       OR EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND app_private.can('stock_requests.create', b.id))
       OR EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND app_private.can('stock_requests.respond', NULL, w.id))) THEN
    PERFORM app_private.require_any('stock_requests.create');
  END IF;
  SELECT * INTO sr FROM app.stock_requests x WHERE x.company_id = c AND x.id = p_request;
  IF sr.id IS NULL THEN RETURN; END IF;
  is_req := app_private.requester_can(sr);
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

-- اختيار القطع على تحويل لم يُرسل (من المناقلة أو من شحن طلب فرع).
CREATE FUNCTION app_private.do_transfers_pick(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  tr app.stock_transfers;
BEGIN
  SELECT * INTO tr FROM app.stock_transfers x WHERE x.company_id = c AND x.id = (p ->> 'transfer')::uuid FOR UPDATE;
  IF tr.id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  PERFORM app_private.require_stock('transfers.create', tr.from_warehouse_id,
    (SELECT jsonb_agg(jsonb_build_object('variant', t.variant_id)) FROM app.stock_transfer_lines t WHERE t.company_id = c AND t.transfer_id = tr.id));
  IF tr.status NOT IN ('draft', 'approved') THEN
    RAISE EXCEPTION 'transfer is %', tr.status USING ERRCODE = 'QDSTA', DETAIL = 'INVALID_STATUS';
  END IF;
  IF jsonb_typeof(p -> 'line') IS DISTINCT FROM 'number' THEN PERFORM app_private.invalid('line'); END IF;
  PERFORM app_private.transfer_pick(tr.id, (p ->> 'line')::smallint, coalesce(p -> 'units', '[]'));
  UPDATE app.stock_transfers x SET version = x.version + 1 WHERE x.company_id = c AND x.id = tr.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_transfer_units_picked', tr.id);
  RETURN app_private.res('transfer', tr.id, tr.version + 1);
END $$;

-- B2: مسودات فاتورة المناقلة ----------------------------------------------------------------------------
-- في جدول مسودات المخزون نفسه: warehouse_id = المصدر، وto_warehouse_id = الوجهة. لا رقم حتى الإرسال للاعتماد.
ALTER TABLE app.stock_drafts DROP CONSTRAINT stock_drafts_kind_check;
ALTER TABLE app.stock_drafts ADD CONSTRAINT stock_drafts_kind_check CHECK (kind IN ('opening', 'transfer', 'request'));
ALTER TABLE app.stock_drafts ADD COLUMN to_warehouse_id uuid;
ALTER TABLE app.stock_drafts ADD CONSTRAINT stock_drafts_to_check CHECK ((kind = 'transfer') = (to_warehouse_id IS NOT NULL));
ALTER TABLE app.stock_drafts ADD CONSTRAINT stock_drafts_to_fkey FOREIGN KEY (company_id, to_warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX stock_drafts_to_idx ON app.stock_drafts (company_id, to_warehouse_id) WHERE to_warehouse_id IS NOT NULL;

-- حارس 0063 صار لأول المدة وحده: مسودة مناقلة لا تُعدَّل ولا تُرحَّل بأوامر أول المدة.
CREATE OR REPLACE FUNCTION app_private.guard_draft(p_draft uuid, p_version jsonb) RETURNS app.stock_drafts
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.stock_drafts;
BEGIN
  SELECT * INTO d FROM app.stock_drafts x WHERE x.company_id = app.company_id() AND x.id = p_draft FOR UPDATE;
  IF d.id IS NULL OR d.kind <> 'opening' OR NOT app_private.can('inventory.adjust', NULL, d.warehouse_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF jsonb_typeof(p_version) IS DISTINCT FROM 'number' OR (p_version::text)::numeric <> d.version THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  IF d.status <> 'draft' THEN
    RAISE EXCEPTION 'draft already posted' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
  END IF;
  RETURN d;
END $$;

CREATE FUNCTION app_private.guard_transfer_draft(p_draft uuid, p_version jsonb) RETURNS app.stock_drafts
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.stock_drafts;
BEGIN
  SELECT * INTO d FROM app.stock_drafts x WHERE x.company_id = app.company_id() AND x.id = p_draft FOR UPDATE;
  IF d.id IS NULL OR d.kind <> 'transfer' OR NOT app_private.can('transfers.create', NULL, d.warehouse_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF jsonb_typeof(p_version) IS DISTINCT FROM 'number' OR (p_version::text)::numeric <> d.version THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  RETURN d;
END $$;

-- سطور المناقلة: صنف، ووحدة، وكمية، وقطع (SN/IMEI أو رقم القطعة). شكل أول المدة بلا تكلفة ولا دفعات.
CREATE FUNCTION app_private.transfer_draft_lines(p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF jsonb_typeof(p) = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements(p) e WHERE jsonb_typeof(e) = 'object' AND (e ? 'cost' OR e ? 'lots')) THEN
    PERFORM app_private.invalid('lines');
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(e - '{cost,lots}'::text[] ORDER BY n), '[]') FROM jsonb_array_elements(app_private.opening_lines(p)) WITH ORDINALITY x (e, n));
END $$;

CREATE FUNCTION app_private.do_transfer_draft_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  fw uuid := (p ->> 'from')::uuid;
  tw uuid := (p ->> 'to')::uuid;
  l jsonb := app_private.transfer_draft_lines(coalesce(p -> 'lines', '[]'));
  d app.stock_drafts;
  v_id uuid;
  ver integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.warehouses x WHERE x.company_id = c AND x.id = tw) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require_stock('transfers.create', fw, l);
  IF fw = tw OR EXISTS (SELECT 1 FROM app.warehouses x WHERE x.company_id = c AND x.id IN (fw, tw) AND (x.kind = 'transit' OR x.status <> 'active')) THEN
    PERFORM app_private.invalid('to');
  END IF;
  IF p ->> 'draft' IS NULL THEN
    v_id := app_private.new_id();
    INSERT INTO app.stock_drafts (company_id, id, kind, status, warehouse_id, to_warehouse_id, doc_date, note, lines, created_by, updated_by)
    VALUES (c, v_id, 'transfer', 'draft', fw, tw, (p ->> 'date')::date, nullif(btrim(p ->> 'note'), ''), l, app.user_id(), app.user_id())
    RETURNING version INTO ver;
  ELSE
    d := app_private.guard_transfer_draft((p ->> 'draft')::uuid, p -> 'version');
    v_id := d.id;
    UPDATE app.stock_drafts x SET warehouse_id = fw, to_warehouse_id = tw, doc_date = (p ->> 'date')::date, note = nullif(btrim(p ->> 'note'), ''), lines = l, updated_by = app.user_id()
    WHERE x.company_id = c AND x.id = v_id RETURNING x.version INTO ver;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_draft_saved', v_id);
  RETURN app_private.res('stock_draft', v_id, ver);
END $$;

CREATE FUNCTION app_private.do_transfer_draft_delete(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.stock_drafts;
BEGIN
  d := app_private.guard_transfer_draft((p ->> 'draft')::uuid, p -> 'version');
  DELETE FROM app.stock_drafts x WHERE x.company_id = d.company_id AND x.id = d.id;
  PERFORM app_private.record_company_event(d.company_id, app.user_id(), 'stock_draft_deleted', d.id);
  RETURN app_private.res('stock_draft', d.id);
END $$;

-- الإرسال للاعتماد: الكمية بالأساس = الكمية × معامل الوحدة، وسطور المتغير الواحد تُجمع، ثم transfers.create
-- (الرقم يُعطى الآن)، والمسودة تُحذف. التحويل يعيش بعدها في جدوله، وحدثه stock_transfer_created بمعرّف العملية نفسه.
CREATE FUNCTION app_private.do_transfer_draft_submit(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.stock_drafts;
  l jsonb;
  x jsonb;
  f numeric;
  bq numeric;
  acc jsonb := '{}';
  cur jsonb;
  k text;
  t_lines jsonb := '[]';
  res jsonb;
BEGIN
  d := app_private.guard_transfer_draft((p ->> 'draft')::uuid, p -> 'version');
  l := app_private.transfer_draft_lines(d.lines);
  IF jsonb_array_length(l) = 0 THEN PERFORM app_private.invalid('lines'); END IF;
  FOR x IN SELECT jsonb_array_elements(l) LOOP
    f := coalesce((SELECT u.factor FROM app.variant_units u WHERE u.company_id = c AND u.id = (x ->> 'unit')::uuid), 1);
    bq := (x ->> 'qty')::numeric * f;
    IF round(bq, 3) <> bq THEN PERFORM app_private.invalid('lines'); END IF;
    k := x ->> 'variant';
    cur := coalesce(acc -> k, jsonb_build_object('qty', 0, 'units', '[]'::jsonb));
    acc := jsonb_set(acc, ARRAY[k], jsonb_build_object('qty', (cur ->> 'qty')::numeric + bq, 'units', (cur -> 'units') || (x -> 'serials')));
  END LOOP;
  FOR k, cur IN SELECT e.key, e.value FROM jsonb_each(acc) e ORDER BY e.key LOOP
    t_lines := t_lines || jsonb_build_array(jsonb_build_object('variant', k, 'qty', cur -> 'qty')
      || CASE WHEN jsonb_array_length(cur -> 'units') > 0 THEN jsonb_build_object('units', cur -> 'units') ELSE '{}' END);
  END LOOP;
  res := app_private.do_transfers_create(p_op, jsonb_build_object('from', d.warehouse_id, 'to', d.to_warehouse_id, 'lines', t_lines, 'note', d.note), NULL);
  DELETE FROM app.stock_drafts x WHERE x.company_id = c AND x.id = d.id;
  RETURN res;
END $$;

-- B2: مسودات فاتورة الطلب من فرع. warehouse_id فارغ، والفرع الطالب في branch_id، والرأس (الفرع المطلوب منه،
-- طريقة التسليم، الزبون) في head. لا رقم حتى الإرسال، والإرسال ينشئ الطلب برقمه ويحذف المسودة.
ALTER TABLE app.stock_drafts ALTER COLUMN warehouse_id DROP NOT NULL;
ALTER TABLE app.stock_drafts ADD COLUMN branch_id uuid;
ALTER TABLE app.stock_drafts ADD COLUMN head jsonb;
ALTER TABLE app.stock_drafts ADD CONSTRAINT stock_drafts_request_check CHECK (
  (kind = 'request') = (warehouse_id IS NULL) AND (kind = 'request') = (branch_id IS NOT NULL) AND (kind = 'request') = (head IS NOT NULL));
ALTER TABLE app.stock_drafts ADD CONSTRAINT stock_drafts_branch_fkey FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX stock_drafts_branch_idx ON app.stock_drafts (company_id, branch_id, id) WHERE branch_id IS NOT NULL;

CREATE FUNCTION app_private.guard_request_draft(p_draft uuid, p_version jsonb) RETURNS app.stock_drafts
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.stock_drafts;
BEGIN
  SELECT * INTO d FROM app.stock_drafts x WHERE x.company_id = app.company_id() AND x.id = p_draft FOR UPDATE;
  IF d.id IS NULL OR d.kind <> 'request' OR NOT app_private.can('stock_requests.create', d.branch_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF jsonb_typeof(p_version) IS DISTINCT FROM 'number' OR (p_version::text)::numeric <> d.version THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  RETURN d;
END $$;

-- سطور الطلب: صنف، ووحدة، وكمية فقط (القطع تُختار عند الشحن). حتى 200 سطر كالطلب نفسه.
CREATE FUNCTION app_private.request_draft_lines(p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF jsonb_typeof(p) = 'array' AND (jsonb_array_length(p) > 200
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p) e WHERE jsonb_typeof(e) = 'object' AND e ? 'serials')) THEN
    PERFORM app_private.invalid('lines');
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(e - 'serials' ORDER BY n), '[]') FROM jsonb_array_elements(app_private.transfer_draft_lines(p)) WITH ORDINALITY x (e, n));
END $$;

CREATE FUNCTION app_private.request_draft_head(p jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  sup uuid := (p ->> 'supplier_branch')::uuid;
  cu uuid := (p ->> 'customer')::uuid;
BEGIN
  IF coalesce(p ->> 'kind', '') NOT IN ('pickup_there', 'ship_here') THEN PERFORM app_private.invalid('kind'); END IF;
  IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = sup) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  IF cu IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.customers cx WHERE cx.company_id = c AND cx.party_id = cu) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  RETURN jsonb_build_object('supplier_branch', sup, 'kind', p ->> 'kind', 'customer', cu);
END $$;

CREATE FUNCTION app_private.do_request_draft_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  br uuid := (p ->> 'branch')::uuid;
  h jsonb := app_private.request_draft_head(p);
  l jsonb := app_private.request_draft_lines(coalesce(p -> 'lines', '[]'));
  d app.stock_drafts;
  v_id uuid;
  ver integer;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = br AND b.status = 'active') THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require('stock_requests.create', br);
  IF br = (h ->> 'supplier_branch')::uuid THEN PERFORM app_private.invalid('supplier_branch'); END IF;
  IF p ->> 'draft' IS NULL THEN
    v_id := app_private.new_id();
    INSERT INTO app.stock_drafts (company_id, id, kind, status, branch_id, head, doc_date, note, lines, created_by, updated_by)
    VALUES (c, v_id, 'request', 'draft', br, h, (p ->> 'date')::date, nullif(btrim(p ->> 'note'), ''), l, app.user_id(), app.user_id())
    RETURNING version INTO ver;
  ELSE
    d := app_private.guard_request_draft((p ->> 'draft')::uuid, p -> 'version');
    v_id := d.id;
    UPDATE app.stock_drafts x SET branch_id = br, head = h, doc_date = (p ->> 'date')::date, note = nullif(btrim(p ->> 'note'), ''), lines = l, updated_by = app.user_id()
    WHERE x.company_id = c AND x.id = v_id RETURNING x.version INTO ver;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'stock_draft_saved', v_id);
  RETURN app_private.res('stock_draft', v_id, ver);
END $$;

CREATE FUNCTION app_private.do_request_draft_delete(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.stock_drafts;
BEGIN
  d := app_private.guard_request_draft((p ->> 'draft')::uuid, p -> 'version');
  DELETE FROM app.stock_drafts x WHERE x.company_id = d.company_id AND x.id = d.id;
  PERFORM app_private.record_company_event(d.company_id, app.user_id(), 'stock_draft_deleted', d.id);
  RETURN app_private.res('stock_draft', d.id);
END $$;

-- الإرسال: الكمية بالأساس، وسطور المتغير الواحد تُجمع، ثم stock_requests.create باسم الفرع (الرقم الآن).
CREATE FUNCTION app_private.do_request_draft_submit(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.stock_drafts;
  x jsonb;
  bq numeric;
  acc jsonb := '{}';
  r_lines jsonb := '[]';
  k text;
  q numeric;
  res jsonb;
BEGIN
  d := app_private.guard_request_draft((p ->> 'draft')::uuid, p -> 'version');
  IF jsonb_array_length(d.lines) = 0 THEN PERFORM app_private.invalid('lines'); END IF;
  FOR x IN SELECT jsonb_array_elements(app_private.request_draft_lines(d.lines)) LOOP
    bq := (x ->> 'qty')::numeric * coalesce((SELECT u.factor FROM app.variant_units u WHERE u.company_id = c AND u.id = (x ->> 'unit')::uuid), 1);
    IF round(bq, 3) <> bq THEN PERFORM app_private.invalid('lines'); END IF;
    acc := jsonb_set(acc, ARRAY[x ->> 'variant'], to_jsonb(coalesce((acc ->> (x ->> 'variant'))::numeric, 0) + bq));
  END LOOP;
  FOR k, q IN SELECT e.key, e.value::text::numeric FROM jsonb_each(acc) e ORDER BY e.key LOOP
    r_lines := r_lines || jsonb_build_array(jsonb_build_object('variant', k, 'qty', q));
  END LOOP;
  res := app_private.do_stock_requests_create(p_op, jsonb_strip_nulls(jsonb_build_object('branch', d.branch_id, 'supplier_branch', d.head -> 'supplier_branch',
    'kind', d.head -> 'kind', 'customer', d.head -> 'customer', 'lines', r_lines, 'note', d.note)), NULL);
  DELETE FROM app.stock_drafts x WHERE x.company_id = c AND x.id = d.id;
  RETURN res;
END $$;

-- قراءات مسودات الطلب: القائمة، والفاتورة بسطورها وبطاقات أصنافها.
CREATE FUNCTION app.list_request_drafts(p_after uuid)
RETURNS TABLE (id uuid, branch_id uuid, branch text, supplier_branch_id uuid, supplier text, kind text, doc_date date, lines integer, note text,
  updated_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('stock_requests.create');
  RETURN QUERY SELECT x.id, x.branch_id, b.name, s.id, s.name, x.head ->> 'kind', x.doc_date, jsonb_array_length(x.lines), x.note, x.updated_at, x.version
  FROM app.stock_drafts x
  JOIN app.branches b ON b.company_id = x.company_id AND b.id = x.branch_id
  JOIN app.branches s ON s.company_id = x.company_id AND s.id = (x.head ->> 'supplier_branch')::uuid
  WHERE x.company_id = c AND x.kind = 'request' AND (p_after IS NULL OR x.id < p_after) AND app_private.can('stock_requests.create', x.branch_id)
  ORDER BY x.id DESC LIMIT 101;
END $$;

CREATE FUNCTION app.read_request_draft(p_draft uuid)
RETURNS TABLE (id uuid, branch_id uuid, branch text, supplier_branch_id uuid, supplier text, kind text, customer_id uuid, doc_date date, note text,
  lines jsonb, updated_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('stock_requests.create');
  RETURN QUERY SELECT x.id, x.branch_id, b.name, s.id, s.name, x.head ->> 'kind', (x.head ->> 'customer')::uuid, x.doc_date, x.note,
    (SELECT coalesce(jsonb_agg(e.v || app_private.variant_card(v.id, (e.v ->> 'unit')::uuid) ORDER BY e.n), '[]')
     FROM jsonb_array_elements(x.lines) WITH ORDINALITY e (v, n)
     JOIN app.product_variants v ON v.company_id = c AND v.id = (e.v ->> 'variant')::uuid),
    x.updated_at, x.version
  FROM app.stock_drafts x
  JOIN app.branches b ON b.company_id = x.company_id AND b.id = x.branch_id
  JOIN app.branches s ON s.company_id = x.company_id AND s.id = (x.head ->> 'supplier_branch')::uuid
  WHERE x.company_id = c AND x.id = p_draft AND x.kind = 'request' AND app_private.can('stock_requests.create', x.branch_id);
END $$;
GRANT EXECUTE ON FUNCTION app.list_request_drafts(uuid), app.read_request_draft(uuid) TO qayd_app;

-- الأوامر -------------------------------------------------------------------------------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('transfers.pick', 1, 'company', 'do_transfers_pick', 'transfers.create', 'payload', 'normal', false, false, false, 500, '{transfer,line,units}', true, NULL, NULL, '{}'),
  ('transfer_drafts.save', 1, 'company', 'do_transfer_draft_save', 'transfers.create', 'payload', 'normal', false, false, false, 500, '{draft,version,from,to,date,note,lines}', true, NULL, NULL, '{}'),
  ('transfer_drafts.delete', 1, 'company', 'do_transfer_draft_delete', 'transfers.create', 'payload', 'normal', false, false, false, 1, '{draft,version}', true, NULL, NULL, '{}'),
  ('transfer_drafts.submit', 1, 'company', 'do_transfer_draft_submit', 'transfers.create', 'payload', 'normal', false, false, false, 500, '{draft,version}', true, NULL, NULL, '{}'),
  ('request_drafts.save', 1, 'company', 'do_request_draft_save', 'stock_requests.create', 'payload', 'normal', false, false, false, 200, '{draft,version,branch,supplier_branch,kind,customer,date,note,lines}', true, NULL, NULL, '{}'),
  ('request_drafts.delete', 1, 'company', 'do_request_draft_delete', 'stock_requests.create', 'payload', 'normal', false, false, false, 1, '{draft,version}', true, NULL, NULL, '{}'),
  ('request_drafts.submit', 1, 'company', 'do_request_draft_submit', 'stock_requests.create', 'payload', 'normal', false, false, false, 200, '{draft,version}', true, NULL, NULL, '{}');
UPDATE app.command_types SET max_lines = 200, payload_keys = '{register,branch,supplier_branch,kind,lines,customer,note}' WHERE type = 'stock_requests.create';
UPDATE app.command_types SET max_lines = 200 WHERE type = 'stock_requests.accept';
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- قراءة أول المدة لا تعرض مسودة مناقلة (نسخة 0063 مع kind).
CREATE OR REPLACE FUNCTION app.read_opening(p_draft uuid)
RETURNS TABLE (id uuid, status text, warehouse_id uuid, warehouse text, doc_date date, note text, number text, document_id uuid, lines jsonb, journal jsonb,
  updated_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.adjust');
  RETURN QUERY SELECT x.id, x.status, w.id, w.name, x.doc_date, x.note,
    CASE WHEN d.id IS NOT NULL THEN app_private.document_number(d.branch_id, 'stock', d.year, d.no) END, x.document_id,
    (SELECT coalesce(jsonb_agg(e.v || jsonb_build_object('product', p.id, 'code', p.code, 'name', p.name, 'label', v.label, 'baseUnit', p.base_unit,
        'unitName', coalesce(u.unit, p.base_unit), 'factor', coalesce(u.factor, 1), 'tracking', app_private.tracking_of(p), 'expiry', p.track_expiry,
        'units', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', uu.id, 'unit', uu.unit, 'factor', uu.factor) ORDER BY uu.factor), '[]') FROM app.variant_units uu WHERE uu.company_id = c AND uu.variant_id = v.id))
        ORDER BY e.n), '[]')
     FROM jsonb_array_elements(x.lines) WITH ORDINALITY e (v, n)
     JOIN app.product_variants v ON v.company_id = c AND v.id = (e.v ->> 'variant')::uuid
     JOIN app.products p ON p.company_id = c AND p.id = v.product_id
     LEFT JOIN app.variant_units u ON u.company_id = c AND u.id = (e.v ->> 'unit')::uuid),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('number', app_private.document_number(je.branch_id, CASE je.book WHEN 'tax' THEN 'journal_tax' ELSE 'journal' END, je.year, je.no),
        'date', je.entry_date, 'lines', (SELECT jsonb_agg(jsonb_build_object('code', a.code, 'account', a.name, 'amount', jl.amount) ORDER BY jl.line_no)
          FROM app.journal_lines jl JOIN app.accounts a ON a.company_id = jl.company_id AND a.id = jl.account_id WHERE jl.company_id = c AND jl.entry_id = je.id))
        ORDER BY je.entry_seq, je.id), '[]')
     FROM app.journal_entries je WHERE je.company_id = c AND je.source_type = 'stock_document' AND je.source_id = x.document_id),
    x.updated_at, x.version
  FROM app.stock_drafts x
  JOIN app.warehouses w ON w.company_id = x.company_id AND w.id = x.warehouse_id
  LEFT JOIN app.stock_documents d ON d.company_id = x.company_id AND d.id = x.document_id
  WHERE x.company_id = c AND x.id = p_draft AND x.kind = 'opening' AND app_private.can('inventory.adjust', NULL, x.warehouse_id);
END $$;

-- قراءات فاتورة المناقلة: المسودات والتحويلات في قائمة واحدة -------------------------------------------
-- الحالة للواجهة: draft مسودة بلا رقم، pending بانتظار الاعتماد (draft في الجدول)، approved، transit، partial، received، cancelled.
CREATE FUNCTION app_private.transfer_ui_status(t app.stock_transfers) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE t.status WHEN 'draft' THEN 'pending' WHEN 'dispatched' THEN
    CASE WHEN EXISTS (SELECT 1 FROM app.stock_transfer_lines l WHERE l.company_id = t.company_id AND l.transfer_id = t.id AND l.received_qty + l.lost_qty > 0)
      THEN 'partial' ELSE 'transit' END
    ELSE t.status END
$$;

CREATE FUNCTION app.list_transfer_docs(p_status text, p_after uuid)
RETURNS TABLE (id uuid, kind text, status text, number text, from_warehouse_id uuid, from_name text, to_warehouse_id uuid, to_name text,
  doc_date date, lines integer, qty numeric, note text, updated_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.view');
  RETURN QUERY SELECT * FROM (
    SELECT x.id, 'draft'::text, 'draft'::text, NULL::text, x.warehouse_id, wf.name, x.to_warehouse_id, wt.name, x.doc_date,
      jsonb_array_length(x.lines), (SELECT sum((e ->> 'qty')::numeric) FROM jsonb_array_elements(x.lines) e), x.note, x.updated_at, x.version
    FROM app.stock_drafts x
    JOIN app.warehouses wf ON wf.company_id = x.company_id AND wf.id = x.warehouse_id
    JOIN app.warehouses wt ON wt.company_id = x.company_id AND wt.id = x.to_warehouse_id
    WHERE x.company_id = c AND x.kind = 'transfer' AND (p_status IS NULL OR p_status = 'draft')
      AND app_private.can('transfers.create', NULL, x.warehouse_id)
    UNION ALL
    SELECT t.id, 'transfer', app_private.transfer_ui_status(t), app_private.document_number(t.branch_id, 'transfer', t.year, t.no),
      t.from_warehouse_id, wf.name, t.to_warehouse_id, wt.name, (t.created_at AT TIME ZONE co.timezone)::date,
      (SELECT count(*)::integer FROM app.stock_transfer_lines l WHERE l.company_id = c AND l.transfer_id = t.id),
      (SELECT sum(l.qty) FROM app.stock_transfer_lines l WHERE l.company_id = c AND l.transfer_id = t.id), t.note, t.updated_at, t.version
    FROM app.stock_transfers t
    JOIN app.companies co ON co.id = t.company_id
    JOIN app.warehouses wf ON wf.company_id = t.company_id AND wf.id = t.from_warehouse_id
    JOIN app.warehouses wt ON wt.company_id = t.company_id AND wt.id = t.to_warehouse_id
    WHERE t.company_id = c AND (p_status IS NULL OR app_private.transfer_ui_status(t) = p_status)
      AND (app_private.can('inventory.view', NULL, t.from_warehouse_id) OR app_private.can('inventory.view', NULL, t.to_warehouse_id))
  ) r (id, kind, status, number, from_warehouse_id, from_name, to_warehouse_id, to_name, doc_date, lines, qty, note, updated_at, version)
  WHERE p_after IS NULL OR r.id < p_after
  ORDER BY r.id DESC LIMIT 101;
END $$;

-- الفاتورة: سطور بأسماء الأصناف ووحداتها وتتبعها، وقطع كل سطر بمعرّفاتها وحالتها، وسجل الخطوات.
CREATE FUNCTION app.read_transfer_doc(p_doc uuid)
RETURNS TABLE (id uuid, kind text, status text, number text, from_warehouse_id uuid, from_name text, to_warehouse_id uuid, to_name text,
  doc_date date, note text, lines jsonb, log jsonb, updated_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.view');
  RETURN QUERY
  SELECT x.id, 'draft'::text, 'draft'::text, NULL::text, x.warehouse_id, wf.name, x.to_warehouse_id, wt.name, x.doc_date, x.note,
    (SELECT coalesce(jsonb_agg(e.v || app_private.variant_card(v.id, (e.v ->> 'unit')::uuid) ORDER BY e.n), '[]')
     FROM jsonb_array_elements(x.lines) WITH ORDINALITY e (v, n)
     JOIN app.product_variants v ON v.company_id = c AND v.id = (e.v ->> 'variant')::uuid),
    jsonb_build_array(jsonb_build_object('action', 'saved', 'at', x.updated_at)), x.updated_at, x.version
  FROM app.stock_drafts x
  JOIN app.warehouses wf ON wf.company_id = x.company_id AND wf.id = x.warehouse_id
  JOIN app.warehouses wt ON wt.company_id = x.company_id AND wt.id = x.to_warehouse_id
  WHERE x.company_id = c AND x.id = p_doc AND x.kind = 'transfer' AND app_private.can('transfers.create', NULL, x.warehouse_id)
  UNION ALL
  SELECT t.id, 'transfer', app_private.transfer_ui_status(t), app_private.document_number(t.branch_id, 'transfer', t.year, t.no),
    t.from_warehouse_id, wf.name, t.to_warehouse_id, wt.name, (t.created_at AT TIME ZONE co.timezone)::date, t.note,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('line', l.line_no, 'variant', l.variant_id, 'qty', l.qty, 'dispatched', l.dispatched_qty,
        'received', l.received_qty, 'lost', l.lost_qty, 'lostReason', l.lost_reason,
        'serials', (SELECT coalesce(jsonb_agg(jsonb_build_object('unit', su.unit_id, 'state', su.state,
            'ids', (SELECT coalesce(jsonb_agg(si.value ORDER BY si.kind), '[]') FROM app.serial_identifiers si WHERE si.company_id = c AND si.unit_id = su.unit_id)) ORDER BY su.unit_id), '[]')
          FROM app.stock_transfer_units su WHERE su.company_id = c AND su.transfer_id = t.id AND su.line_no = l.line_no),
        'lots', l.dispatched_lots) || app_private.variant_card(l.variant_id, NULL) ORDER BY l.line_no), '[]')
     FROM app.stock_transfer_lines l WHERE l.company_id = c AND l.transfer_id = t.id),
    (SELECT jsonb_agg(jsonb_build_object('action', a.k, 'at', a.at) ORDER BY a.at) FROM (VALUES ('created', t.created_at), ('approved', t.approved_at),
       ('dispatched', t.dispatched_at), ('received', t.received_at), ('cancelled', t.cancelled_at)) a (k, at) WHERE a.at IS NOT NULL),
    t.updated_at, t.version
  FROM app.stock_transfers t
  JOIN app.companies co ON co.id = t.company_id
  JOIN app.warehouses wf ON wf.company_id = t.company_id AND wf.id = t.from_warehouse_id
  JOIN app.warehouses wt ON wt.company_id = t.company_id AND wt.id = t.to_warehouse_id
  WHERE t.company_id = c AND t.id = p_doc
    AND (app_private.can('inventory.view', NULL, t.from_warehouse_id) OR app_private.can('inventory.view', NULL, t.to_warehouse_id));
END $$;

-- بطاقة الصنف في سطر فاتورة: الاسم والرقم والوحدة ومعاملها ووحداته وتتبعه.
CREATE FUNCTION app_private.variant_card(p_variant uuid, p_unit uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT jsonb_build_object('product', p.id, 'code', p.code, 'name', p.name, 'label', v.label, 'baseUnit', p.base_unit,
    'unitName', coalesce(u.unit, p.base_unit), 'factor', coalesce(u.factor, 1), 'tracking', app_private.tracking_of(p), 'expiry', p.track_expiry,
    'units', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', uu.id, 'unit', uu.unit, 'factor', uu.factor) ORDER BY uu.factor), '[]') FROM app.variant_units uu WHERE uu.company_id = v.company_id AND uu.variant_id = v.id))
  FROM app.product_variants v
  JOIN app.products p ON p.company_id = v.company_id AND p.id = v.product_id
  LEFT JOIN app.variant_units u ON u.company_id = v.company_id AND u.id = p_unit
  WHERE v.company_id = app.company_id() AND v.id = p_variant
$$;

GRANT EXECUTE ON FUNCTION app.list_transfer_docs(text, uuid), app.read_transfer_doc(uuid) TO qayd_app;
