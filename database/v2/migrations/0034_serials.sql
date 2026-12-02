-- السيريال وIMEI والتكلفة المحددة للقطعة وGS1 (R2-02 §5.1، R4-05B).
SET LOCAL ROLE qayd_owner;

-- تطبيع السيريال/IMEI: قص، أرقام لاتينية، حروف كبيرة، وبلا مسافات أو شرطات.
CREATE FUNCTION app_private.norm_serial(p text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE WHEN char_length(v) BETWEEN 1 AND 64 AND v !~ '[\x00-\x1F\x7F]' THEN v END
  FROM (SELECT upper(regexp_replace(btrim(translate(p, '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789')), '[\s-]+', '', 'g')) AS v) x
$$;

-- فحص IMEI: 15 رقماً ومجموع Luhn يقبل القسمة على 10.
CREATE FUNCTION app_private.imei_ok(p text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v text := app_private.norm_serial(p);
  i integer;
  d integer;
  s integer := 0;
BEGIN
  IF v IS NULL OR v !~ '^[0-9]{15}$' THEN
    RETURN false;
  END IF;
  FOR i IN 1 .. 15 LOOP
    d := substr(v, i, 1)::integer;
    IF i % 2 = 0 THEN
      d := d * 2;
      IF d > 9 THEN d := d - 9; END IF;
    END IF;
    s := s + d;
  END LOOP;
  RETURN (s % 10) = 0;
END $$;

-- تحليل GS1-128 / DataMatrix: AI 01 (GTIN-14)، 17 (YYMMDD)، 10 (دفعة)، 21 (سيريال) بأقواس أو بفاصل GS (\x1d).
CREATE FUNCTION app_private.gs1_parse(p text) RETURNS jsonb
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
        res := res || jsonb_build_object('expiry', ('20' || substr(val, 1, 2) || '-' || substr(val, 3, 2) || '-' || substr(val, 5, 2))::date);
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
        res := res || jsonb_build_object('expiry', ('20' || substr(val, 1, 2) || '-' || substr(val, 3, 2) || '-' || substr(val, 5, 2))::date);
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

-- وحدات السيريال/IMEI: عددها في المخزن = on_hand (بـ constraint trigger مؤجل).
CREATE TABLE app.serial_units (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id           uuid NOT NULL,
  variant_id   uuid NOT NULL,
  lot_id       uuid,
  warehouse_id uuid,
  disposition  text NOT NULL CHECK (disposition IN ('stock', 'sold', 'lost', 'scrapped', 'supplier')),
  unit_cost    numeric(14,3) CHECK (unit_cost >= 0),
  version      integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK ((warehouse_id IS NOT NULL) = (disposition = 'stock')),
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, lot_id) REFERENCES app.lots (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX serial_units_variant_idx ON app.serial_units (company_id, variant_id, id);
CREATE INDEX serial_units_lot_idx ON app.serial_units (company_id, lot_id);
CREATE INDEX serial_units_warehouse_idx ON app.serial_units (company_id, warehouse_id, variant_id, id);
CREATE INDEX serial_units_in_stock_idx ON app.serial_units (company_id, warehouse_id, variant_id, id) WHERE disposition = 'stock';

CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.serial_units FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.serial_units FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'variant_id', 'created_at');

-- معرّفات القطعة (sn / imei1 / imei2): كل قيمة فريدة على مستوى الشركة.
CREATE TABLE app.serial_identifiers (
  company_id uuid NOT NULL,
  unit_id    uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('sn', 'imei1', 'imei2')),
  value      text NOT NULL CHECK (value = app_private.norm_serial(value)),
  PRIMARY KEY (company_id, unit_id, kind),
  UNIQUE (company_id, value),
  FOREIGN KEY (company_id, unit_id) REFERENCES app.serial_units (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.serial_identifiers FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'unit_id', 'kind', 'value');

-- سجل حركات القطعة: إدراج فقط.
CREATE TABLE app.movement_serials (
  company_id   uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  variant_id   uuid NOT NULL,
  seq          bigint NOT NULL,
  unit_id      uuid NOT NULL,
  PRIMARY KEY (company_id, warehouse_id, variant_id, seq, unit_id),
  FOREIGN KEY (company_id, warehouse_id, variant_id, seq) REFERENCES app.stock_movements (company_id, warehouse_id, variant_id, seq) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, unit_id) REFERENCES app.serial_units (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX movement_serials_unit_idx ON app.movement_serials (company_id, unit_id, warehouse_id, variant_id, seq);

-- حجز القطعة: القطعة في claim مفتوح واحد فقط (عمود open مع فهرس جزئي فريد).
CREATE TABLE app.claim_serials (
  company_id uuid NOT NULL,
  claim_id   uuid NOT NULL,
  unit_id    uuid NOT NULL,
  open       boolean NOT NULL DEFAULT true,
  PRIMARY KEY (company_id, claim_id, unit_id),
  FOREIGN KEY (company_id, claim_id) REFERENCES app.stock_claims (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, unit_id) REFERENCES app.serial_units (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX claim_serials_one_open ON app.claim_serials (company_id, unit_id) WHERE open;
CREATE INDEX claim_serials_unit_idx ON app.claim_serials (company_id, unit_id, claim_id);
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.claim_serials FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'claim_id', 'unit_id');

-- الحراس والـ RLS لجداول السيريال.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['serial_units','claim_serials'] LOOP
    EXECUTE format('CREATE TRIGGER t40_keep BEFORE DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['serial_identifiers','movement_serials'] LOOP
    EXECUTE format('CREATE TRIGGER t40_keep BEFORE UPDATE OR DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['serial_units','serial_identifiers','movement_serials','claim_serials'] LOOP
    EXECUTE format('CREATE TRIGGER t41_keep BEFORE TRUNCATE ON app.%I FOR EACH STATEMENT EXECUTE FUNCTION app_private.forbid_delete()', t);
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- تحديث الثابت المؤجل عند COMMIT ليفحص track_lot وtrack_serial معاً.
CREATE OR REPLACE FUNCTION app_private.check_stock_tracking() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := NEW.company_id;
  w uuid := NEW.warehouse_id;
  v uuid := NEW.variant_id;
  pr record;
  sb record;
  lb record;
  scnt bigint;
BEGIN
  SELECT p.track_lot, p.track_serial INTO pr FROM app.product_variants pv JOIN app.products p ON p.company_id = pv.company_id AND p.id = pv.product_id
  WHERE pv.company_id = c AND pv.id = v;
  IF NOT coalesce(pr.track_lot, false) AND NOT coalesce(pr.track_serial, false) THEN
    RETURN NULL;
  END IF;
  IF w IS NULL THEN
    -- للقطعة الخارجة من المخزن (OLD.warehouse_id)
    IF TG_TABLE_NAME = 'serial_units' AND TG_OP = 'UPDATE' AND OLD.warehouse_id IS NOT NULL THEN
      w := OLD.warehouse_id;
    ELSE
      RETURN NULL;
    END IF;
  END IF;
  SELECT s.on_hand, s.reserved INTO sb FROM app.stock_balances s WHERE s.company_id = c AND s.warehouse_id = w AND s.variant_id = v;
  IF pr.track_lot THEN
    SELECT coalesce(sum(b.on_hand), 0) AS on_hand, coalesce(sum(b.reserved), 0) AS reserved INTO lb
    FROM app.lot_balances b WHERE b.company_id = c AND b.warehouse_id = w AND b.variant_id = v;
    IF sb.on_hand IS DISTINCT FROM lb.on_hand OR sb.reserved IS DISTINCT FROM lb.reserved THEN
      RAISE EXCEPTION 'lot balances (%) do not match stock balance (%)', lb, sb USING ERRCODE = '23514';
    END IF;
  END IF;
  IF pr.track_serial THEN
    SELECT count(*) INTO scnt FROM app.serial_units u WHERE u.company_id = c AND u.warehouse_id = w AND u.variant_id = v AND u.disposition = 'stock';
    IF coalesce(sb.on_hand, 0) <> scnt THEN
      RAISE EXCEPTION 'serial units count (%) does not match stock balance (%)', scnt, sb.on_hand USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER z90_tracking AFTER INSERT OR UPDATE ON app.serial_units DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.check_stock_tracking();

-- تحديث claims_close وclaims_consume لإغلاق claim_serials.
CREATE OR REPLACE FUNCTION app_private.claims_close(p_company uuid, p_ids uuid[]) RETURNS numeric
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r record;
  cl record;
  n numeric := 0;
BEGIN
  FOR r IN SELECT s.id, s.warehouse_id, s.variant_id, s.open FROM app.stock_claims s
    WHERE s.company_id = p_company AND s.id = ANY (p_ids) AND s.open > 0 ORDER BY s.id FOR UPDATE LOOP
    UPDATE app.stock_claims s SET released = s.released + r.open WHERE s.company_id = p_company AND s.id = r.id;
    UPDATE app.stock_balances b SET reserved = b.reserved - r.open
    WHERE b.company_id = p_company AND b.warehouse_id = r.warehouse_id AND b.variant_id = r.variant_id;
    FOR cl IN SELECT x.lot_id, x.open FROM app.claim_lots x
      WHERE x.company_id = p_company AND x.claim_id = r.id AND x.open > 0 ORDER BY x.lot_id FOR UPDATE LOOP
      UPDATE app.claim_lots x SET released = x.released + cl.open WHERE x.company_id = p_company AND x.claim_id = r.id AND x.lot_id = cl.lot_id;
      UPDATE app.lot_balances lb SET reserved = lb.reserved - cl.open
      WHERE lb.company_id = p_company AND lb.warehouse_id = r.warehouse_id AND lb.variant_id = r.variant_id AND lb.lot_id = cl.lot_id;
    END LOOP;
    UPDATE app.claim_serials cs SET open = false WHERE cs.company_id = p_company AND cs.claim_id = r.id AND cs.open;
    n := n + r.open;
  END LOOP;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION app_private.claims_consume(p_company uuid, p_ids uuid[]) RETURNS numeric
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r record;
  cl record;
  n numeric := 0;
BEGIN
  FOR r IN SELECT s.id, s.warehouse_id, s.variant_id, s.open FROM app.stock_claims s
    WHERE s.company_id = p_company AND s.id = ANY (p_ids) AND s.open > 0 ORDER BY s.id FOR UPDATE LOOP
    UPDATE app.stock_claims s SET consumed = s.consumed + r.open WHERE s.company_id = p_company AND s.id = r.id;
    UPDATE app.stock_balances b SET reserved = b.reserved - r.open
    WHERE b.company_id = p_company AND b.warehouse_id = r.warehouse_id AND b.variant_id = r.variant_id;
    FOR cl IN SELECT x.lot_id, x.open FROM app.claim_lots x
      WHERE x.company_id = p_company AND x.claim_id = r.id AND x.open > 0 ORDER BY x.lot_id FOR UPDATE LOOP
      UPDATE app.claim_lots x SET consumed = x.consumed + cl.open WHERE x.company_id = p_company AND x.claim_id = r.id AND x.lot_id = cl.lot_id;
      UPDATE app.lot_balances lb SET reserved = lb.reserved - cl.open
      WHERE lb.company_id = p_company AND lb.warehouse_id = r.warehouse_id AND lb.variant_id = r.variant_id AND lb.lot_id = cl.lot_id;
    END LOOP;
    UPDATE app.claim_serials cs SET open = false WHERE cs.company_id = p_company AND cs.claim_id = r.id AND cs.open;
    n := n + r.open;
  END LOOP;
  RETURN n;
END $$;

-- تحديث stock_apply بالتوقيع نفسه: يضيف مسار track_serial وspecific وIMEI Luhn.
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
               AND p_type NOT IN ('damage', 'loss', 'adjustment', 'count_adjust', 'purchase_return', 'transfer_dispatch', 'transfer_receive') THEN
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

-- صلاحيات qayd_ops لفحص ثابت عدد القطع وإغلاق claim_serials.
CREATE POLICY ops_read ON app.serial_units FOR SELECT TO qayd_ops USING (true);
CREATE POLICY ops_read ON app.claim_serials FOR SELECT TO qayd_ops USING (true);
CREATE POLICY ops_update ON app.claim_serials FOR UPDATE TO qayd_ops USING (true) WITH CHECK (true);
GRANT SELECT ON app.serial_units, app.claim_serials TO qayd_ops;
GRANT UPDATE (open) ON app.claim_serials TO qayd_ops;

SET LOCAL ROLE qayd_ops;
CREATE OR REPLACE FUNCTION app.worker_check_stock(p_cursor jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  z uuid := '00000000-0000-0000-0000-000000000000';
  n integer;
  lc uuid;
  lw uuid;
  lv uuid;
BEGIN
  WITH s AS (
    SELECT * FROM app.stock_balances x
    WHERE (x.company_id, x.warehouse_id, x.variant_id) > (coalesce((p_cursor ->> 'c')::uuid, z), coalesce((p_cursor ->> 'w')::uuid, z), coalesce((p_cursor ->> 'v')::uuid, z))
    ORDER BY x.company_id, x.warehouse_id, x.variant_id LIMIT 2000
  ), chk AS (
    SELECT s.company_id, s.warehouse_id, s.variant_id, s.on_hand, s.value, s.seq, coalesce(m.q, 0) AS l_on_hand, coalesce(m.v, 0) AS l_value, coalesce(m.n, 0) AS l_seq,
      s.held_at IS NULL AND NOT (s.seq = coalesce(m.n, 0) AND s.seq = coalesce(m.mx, 0) AND s.on_hand = coalesce(m.q, 0) AND s.value = coalesce(m.v, 0)
        AND s.on_hand = coalesce(t.on_hand_after, 0) AND s.value = coalesce(t.value_after, 0) AND s.reserved = coalesce(r.open, 0)
        AND (tr.cnt = 0 OR s.on_hand = tr.in_transit)
        AND (NOT p.track_lot OR (s.on_hand = coalesce(lb.on_hand, 0) AND s.reserved = coalesce(lb.reserved, 0)))
        AND (NOT p.track_serial OR s.on_hand = coalesce(su.cnt, 0))) AS bad
    FROM s
    JOIN app.product_variants pv ON pv.company_id = s.company_id AND pv.id = s.variant_id
    JOIN app.products p ON p.company_id = pv.company_id AND p.id = pv.product_id
    LEFT JOIN LATERAL (SELECT count(*) AS n, max(y.seq) AS mx, sum(y.qty_delta) AS q, sum(y.value_delta) AS v FROM app.stock_movements y
      WHERE y.company_id = s.company_id AND y.warehouse_id = s.warehouse_id AND y.variant_id = s.variant_id) m ON true
    LEFT JOIN LATERAL (SELECT y.on_hand_after, y.value_after FROM app.stock_movements y
      WHERE y.company_id = s.company_id AND y.warehouse_id = s.warehouse_id AND y.variant_id = s.variant_id ORDER BY y.seq DESC LIMIT 1) t ON true
    LEFT JOIN LATERAL (SELECT sum(y.open) AS open FROM app.stock_claims y
      WHERE y.company_id = s.company_id AND y.warehouse_id = s.warehouse_id AND y.variant_id = s.variant_id AND y.open > 0) r ON true
    LEFT JOIN LATERAL (
      SELECT count(*) AS cnt, coalesce(sum(tl.dispatched_qty - tl.received_qty - tl.lost_qty) FILTER (WHERE tr0.status = 'dispatched'), 0) AS in_transit
      FROM app.stock_transfers tr0
      LEFT JOIN app.stock_transfer_lines tl ON tl.company_id = tr0.company_id AND tl.transfer_id = tr0.id AND tl.variant_id = s.variant_id
      WHERE tr0.company_id = s.company_id AND tr0.transit_warehouse_id = s.warehouse_id
    ) tr ON true
    LEFT JOIN LATERAL (
      SELECT sum(y.on_hand) AS on_hand, sum(y.reserved) AS reserved FROM app.lot_balances y
      WHERE y.company_id = s.company_id AND y.warehouse_id = s.warehouse_id AND y.variant_id = s.variant_id
    ) lb ON true
    LEFT JOIN LATERAL (
      SELECT count(*) AS cnt FROM app.serial_units u
      WHERE u.company_id = s.company_id AND u.warehouse_id = s.warehouse_id AND u.variant_id = s.variant_id AND u.disposition = 'stock'
    ) su ON true
  ), issues AS (
    INSERT INTO app.stock_issues (company_id, id, warehouse_id, variant_id, on_hand, value, seq, ledger_on_hand, ledger_value, ledger_seq)
    SELECT x.company_id, app_private.new_id(), x.warehouse_id, x.variant_id, x.on_hand, x.value, x.seq, x.l_on_hand, x.l_value, x.l_seq FROM chk x WHERE x.bad
  ), held AS (
    UPDATE app.stock_balances b SET held_at = clock_timestamp() FROM chk x
    WHERE x.bad AND b.company_id = x.company_id AND b.warehouse_id = x.warehouse_id AND b.variant_id = x.variant_id AND b.held_at IS NULL
  )
  SELECT (SELECT count(*) FROM chk), l.company_id, l.warehouse_id, l.variant_id INTO n, lc, lw, lv
  FROM (SELECT * FROM chk ORDER BY 1 DESC, 2 DESC, 3 DESC LIMIT 1) l;
  RETURN CASE WHEN n >= 2000 THEN jsonb_build_object('c', lc, 'w', lw, 'v', lv) END;
END $$;
SET LOCAL ROLE qayd_owner;
