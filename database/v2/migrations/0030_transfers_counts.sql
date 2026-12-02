-- التحويل بين المخازن والجرد والتجميد (R2-02 §5 و§7، DEC-05، R4-04).
SET LOCAL ROLE qayd_owner;

-- أنواع حركة التحويل: مستند واحد لكل خطوة (إرسال/استلام) بحركتين متعاكستين.
ALTER TABLE app.stock_movement_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.stock_movement_types (key, name, direction, manual) VALUES
  ('transfer_dispatch', 'إرسال تحويل', 'both', false),
  ('transfer_receive', 'استلام تحويل', 'both', false);
ALTER TABLE app.stock_movement_types FORCE ROW LEVEL SECURITY;

-- رأس التحويل: يُدرج عند الإنشاء (draft) برقمه من فرع المصدر.
CREATE TABLE app.stock_transfers (
  company_id           uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id                   uuid NOT NULL,
  from_warehouse_id    uuid NOT NULL,
  to_warehouse_id      uuid NOT NULL,
  transit_warehouse_id uuid NOT NULL,
  branch_id            uuid NOT NULL,
  year                 smallint NOT NULL CHECK (year BETWEEN 2000 AND 2199),
  no                   bigint NOT NULL CHECK (no > 0),
  status               text NOT NULL CHECK (status IN ('draft', 'approved', 'dispatched', 'received', 'cancelled')),
  note                 text CHECK (char_length(note) BETWEEN 1 AND 300),
  created_by           uuid NOT NULL,
  approved_by          uuid,
  approved_at          timestamptz,
  dispatched_by        uuid,
  dispatched_at        timestamptz,
  received_by          uuid,
  received_at          timestamptz,
  cancelled_by         uuid,
  cancelled_at         timestamptz,
  cancel_reason        text CHECK (char_length(cancel_reason) BETWEEN 3 AND 300),
  version              integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, branch_id, year, no),
  CHECK (from_warehouse_id <> to_warehouse_id AND from_warehouse_id <> transit_warehouse_id AND to_warehouse_id <> transit_warehouse_id),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL)),
  FOREIGN KEY (company_id, from_warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, to_warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, transit_warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX stock_transfers_from_idx ON app.stock_transfers (company_id, from_warehouse_id, id);
CREATE INDEX stock_transfers_to_idx ON app.stock_transfers (company_id, to_warehouse_id, id);
CREATE INDEX stock_transfers_transit_idx ON app.stock_transfers (company_id, transit_warehouse_id, id);
CREATE INDEX stock_transfers_status_idx ON app.stock_transfers (company_id, status, id);

-- سطور التحويل: متغير مرة واحدة في التحويل؛ لا إرسال جزئي؛ قيمة الإرسال لقطة يُستلم منها ويُفقد منها.
CREATE TABLE app.stock_transfer_lines (
  company_id       uuid NOT NULL,
  transfer_id      uuid NOT NULL,
  line_no          smallint NOT NULL CHECK (line_no > 0),
  variant_id       uuid NOT NULL,
  qty              numeric(14,3) NOT NULL CHECK (qty > 0),
  dispatched_qty   numeric(14,3) NOT NULL DEFAULT 0,
  received_qty     numeric(14,3) NOT NULL DEFAULT 0,
  lost_qty         numeric(14,3) NOT NULL DEFAULT 0,
  dispatched_value numeric(14,3) NOT NULL DEFAULT 0 CHECK (dispatched_value >= 0),
  settled_value    numeric(14,3) NOT NULL DEFAULT 0 CHECK (settled_value >= 0),
  lost_reason      text CHECK (char_length(lost_reason) BETWEEN 3 AND 300),
  PRIMARY KEY (company_id, transfer_id, line_no),
  UNIQUE (company_id, transfer_id, variant_id),
  CHECK (dispatched_qty IN (0, qty)),
  CHECK (received_qty >= 0 AND lost_qty >= 0 AND received_qty + lost_qty <= dispatched_qty),
  CHECK (settled_value <= dispatched_value),
  CHECK ((lost_qty > 0) = (lost_reason IS NOT NULL)),
  FOREIGN KEY (company_id, transfer_id) REFERENCES app.stock_transfers (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX stock_transfer_lines_variant_idx ON app.stock_transfer_lines (company_id, variant_id);

-- جلسات الجرد: جلسة مفتوحة واحدة لكل مخزن، والسياسة والنطاق لا يتغيران بعد البدء.
CREATE TABLE app.count_sessions (
  company_id    uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id            uuid NOT NULL,
  warehouse_id  uuid NOT NULL,
  branch_id     uuid NOT NULL,
  year          smallint NOT NULL CHECK (year BETWEEN 2000 AND 2199),
  no            bigint NOT NULL CHECK (no > 0),
  policy        text NOT NULL CHECK (policy IN ('freeze', 'live')),
  scope         text NOT NULL CHECK (scope IN ('warehouse', 'lines')),
  status        text NOT NULL CHECK (status IN ('open', 'approved', 'cancelled')),
  started_by    uuid NOT NULL,
  approved_by   uuid,
  approved_at   timestamptz,
  cancelled_by  uuid,
  cancelled_at  timestamptz,
  cancel_reason text CHECK (char_length(cancel_reason) BETWEEN 3 AND 300),
  document_id   uuid,
  version       integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, branch_id, year, no),
  CHECK ((status = 'approved') = (approved_at IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL)),
  FOREIGN KEY (company_id, warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED
);
CREATE UNIQUE INDEX count_sessions_one_open ON app.count_sessions (company_id, warehouse_id) WHERE status = 'open';
CREATE INDEX count_sessions_warehouse_idx ON app.count_sessions (company_id, warehouse_id, id);
CREATE INDEX count_sessions_document_idx ON app.count_sessions (company_id, document_id);

-- سطور الجرد: اللقطة ثابتة، والمعدود والمتوقع والفرق تُكتب عند العدّ.
CREATE TABLE app.count_lines (
  company_id   uuid NOT NULL,
  session_id   uuid NOT NULL,
  variant_id   uuid NOT NULL,
  snapshot_qty numeric(14,3) NOT NULL CHECK (snapshot_qty >= 0),
  snapshot_seq bigint NOT NULL CHECK (snapshot_seq >= 0),
  counted_qty  numeric(14,3) CHECK (counted_qty >= 0),
  expected_qty numeric(14,3) CHECK (expected_qty >= 0),
  counted_seq  bigint CHECK (counted_seq >= 0),
  counted_by   uuid,
  counted_at   timestamptz,
  delta        numeric(14,3),
  PRIMARY KEY (company_id, session_id, variant_id),
  FOREIGN KEY (company_id, session_id) REFERENCES app.count_sessions (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX count_lines_variant_idx ON app.count_lines (company_id, variant_id);

-- تجميد المخزن: صف واحد لكل مخزن، يُحذف عند الاعتماد أو الإلغاء (الجدول الوحيد بلا forbid_delete).
CREATE TABLE app.warehouse_freezes (
  company_id       uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  warehouse_id     uuid NOT NULL,
  count_session_id uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, warehouse_id),
  FOREIGN KEY (company_id, warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, count_session_id) REFERENCES app.count_sessions (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX warehouse_freezes_session_idx ON app.warehouse_freezes (company_id, count_session_id);

-- توسعة stock_claims لنوع التحويل.
ALTER TABLE app.stock_claims
  ADD COLUMN transfer_id uuid,
  ADD COLUMN transfer_line smallint,
  ADD CONSTRAINT stock_claims_transfer_fkey FOREIGN KEY (company_id, transfer_id, transfer_line)
    REFERENCES app.stock_transfer_lines (company_id, transfer_id, line_no) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  DROP CONSTRAINT stock_claims_kind_check,
  DROP CONSTRAINT stock_claims_check1,
  DROP CONSTRAINT stock_claims_check2,
  ADD CONSTRAINT stock_claims_kind_check CHECK (kind IN ('reservation', 'cart', 'transfer')),
  ADD CONSTRAINT stock_claims_check1 CHECK (num_nonnulls(reservation_id, cart_id, transfer_id) = 1 AND (reservation_id IS NULL) = (line_no IS NULL) AND (transfer_id IS NULL) = (transfer_line IS NULL)),
  ADD CONSTRAINT stock_claims_check2 CHECK ((kind = 'reservation') = (reservation_id IS NOT NULL) AND (kind = 'cart') = (cart_id IS NOT NULL) AND (kind = 'transfer') = (transfer_id IS NOT NULL) AND (kind = 'cart') = (expires_at IS NOT NULL));

CREATE UNIQUE INDEX stock_claims_transfer_key ON app.stock_claims (company_id, transfer_id, transfer_line) WHERE open > 0;
CREATE INDEX stock_claims_transfer_idx ON app.stock_claims (company_id, transfer_id, transfer_line);

DROP TRIGGER t20_identity ON app.stock_claims;
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.stock_claims FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(
  'company_id', 'id', 'warehouse_id', 'variant_id', 'kind', 'qty', 'reservation_id', 'line_no', 'cart_id', 'transfer_id', 'transfer_line', 'expires_at', 'created_at');

-- الحراس والـ RLS للجداول الجديدة.
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.stock_transfers FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.stock_transfers FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(
  'company_id', 'id', 'from_warehouse_id', 'to_warehouse_id', 'transit_warehouse_id', 'branch_id', 'year', 'no', 'created_by', 'created_at');
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.stock_transfer_lines FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(
  'company_id', 'transfer_id', 'line_no', 'variant_id', 'qty');
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.count_sessions FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.count_sessions FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(
  'company_id', 'id', 'warehouse_id', 'branch_id', 'year', 'no', 'policy', 'scope', 'started_by', 'created_at');
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.count_lines FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(
  'company_id', 'session_id', 'variant_id', 'snapshot_qty', 'snapshot_seq');
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.warehouse_freezes FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(
  'company_id', 'warehouse_id', 'count_session_id', 'created_at');

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_transfers','stock_transfer_lines','count_sessions','count_lines'] LOOP
    EXECUTE format('CREATE TRIGGER t40_keep BEFORE DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['stock_transfers','stock_transfer_lines','count_sessions','count_lines','warehouse_freezes'] LOOP
    EXECUTE format('CREATE TRIGGER t41_keep BEFORE TRUNCATE ON app.%I FOR EACH STATEMENT EXECUTE FUNCTION app_private.forbid_delete()', t);
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- استهلاك claims المفتوحة (للإرسال): بترتيب المعرّف، ويزيد consumed وينقص المحجوز.
CREATE FUNCTION app_private.claims_consume(p_company uuid, p_ids uuid[]) RETURNS numeric
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE r record;
  n numeric := 0;
BEGIN
  FOR r IN SELECT s.id, s.warehouse_id, s.variant_id, s.open FROM app.stock_claims s
    WHERE s.company_id = p_company AND s.id = ANY (p_ids) AND s.open > 0 ORDER BY s.id FOR UPDATE LOOP
    UPDATE app.stock_claims s SET consumed = s.consumed + r.open WHERE s.company_id = p_company AND s.id = r.id;
    UPDATE app.stock_balances b SET reserved = b.reserved - r.open
    WHERE b.company_id = p_company AND b.warehouse_id = r.warehouse_id AND b.variant_id = r.variant_id;
    n := n + r.open;
  END LOOP;
  RETURN n;
END $$;

-- claims_add بالتوقيع نفسه: عند kind='transfer' يحمل p_reservation معرّف التحويل وline رقم سطره.
CREATE OR REPLACE FUNCTION app_private.claims_add(p_company uuid, p_kind text, p_reservation uuid, p_cart uuid, p_expires timestamptz, p jsonb, p_must boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  l record;
  b record;
BEGIN
  FOR l IN SELECT x.warehouse, x.variant, x.qty FROM jsonb_to_recordset(p) x (warehouse uuid, variant uuid, qty numeric) ORDER BY 1, 2 LOOP
    SELECT s.on_hand, s.reserved, s.held_at INTO b FROM app.stock_balances s WHERE s.company_id = p_company AND s.warehouse_id = l.warehouse AND s.variant_id = l.variant;
    IF b.held_at IS NOT NULL THEN
      RAISE EXCEPTION 'stock balance held by integrity check' USING ERRCODE = 'QDSTA', DETAIL = 'STOCK_HELD';
    END IF;
    IF b.on_hand - b.reserved < l.qty THEN
      PERFORM app_private.claims_close(p_company, ARRAY(SELECT s.id FROM app.stock_claims s
        WHERE s.company_id = p_company AND s.warehouse_id = l.warehouse AND s.variant_id = l.variant AND s.open > 0 AND s.kind = 'cart' AND s.expires_at <= now()));
      SELECT s.on_hand, s.reserved INTO b FROM app.stock_balances s WHERE s.company_id = p_company AND s.warehouse_id = l.warehouse AND s.variant_id = l.variant;
      IF b.on_hand - b.reserved < l.qty THEN
        IF p_must THEN
          RAISE EXCEPTION 'not available' USING ERRCODE = 'QDSTA', DETAIL = 'NOT_AVAILABLE';
        END IF;
        RETURN false;
      END IF;
    END IF;
  END LOOP;
  INSERT INTO app.stock_claims (company_id, id, warehouse_id, variant_id, kind, qty, reservation_id, line_no, cart_id, transfer_id, transfer_line, expires_at)
  SELECT p_company, app_private.new_id(), x.warehouse, x.variant, p_kind, x.qty,
    CASE WHEN p_kind = 'reservation' THEN p_reservation END,
    CASE WHEN p_kind = 'reservation' THEN x.line END,
    p_cart,
    CASE WHEN p_kind = 'transfer' THEN p_reservation END,
    CASE WHEN p_kind = 'transfer' THEN x.line END,
    p_expires
  FROM jsonb_to_recordset(p) x (warehouse uuid, variant uuid, qty numeric, line smallint) ORDER BY x.warehouse, x.variant;
  UPDATE app.stock_balances s SET reserved = s.reserved + x.qty
  FROM jsonb_to_recordset(p) x (warehouse uuid, variant uuid, qty numeric)
  WHERE s.company_id = p_company AND s.warehouse_id = x.warehouse AND s.variant_id = x.variant;
  RETURN true;
END $$;

-- stock_apply بالتوقيع نفسه: يضيف رقم السطر الصريح وفحص التجميد بعد L2 (مع استثناء count_adjust).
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
  -- السطر: متغير مرة واحدة في المخزن، كمية بإشارة النوع، وقيمة بإشارة الكمية
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid, qty numeric, value numeric)
       WHERE x.warehouse IS NULL OR x.variant IS NULL OR x.qty IS NULL OR x.qty = 0 OR round(x.qty, 3) <> x.qty
         OR (dir = 'in' AND x.qty < 0) OR (dir = 'out' AND x.qty > 0) OR sign(x.value) = -sign(x.qty))
     OR (SELECT count(DISTINCT (x.warehouse, x.variant)) FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid)) <> n_lines THEN
    PERFORM app_private.invalid('lines');
  END IF;

  FOR k IN SELECT DISTINCT hashtextextended('stock:' || c::text || ':' || x.warehouse::text, 0) FROM jsonb_to_recordset(p_lines) x (warehouse uuid) ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock_shared(k);
  END LOOP;

  -- فحص التجميد بعد L2 (الاستثناء الوحيد: count_adjust الذي يكتبه اعتماد الجرد نفسه)
  IF p_type <> 'count_adjust' AND EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid)
    JOIN app.warehouse_freezes f ON f.company_id = c AND f.warehouse_id = x.warehouse
    JOIN app.count_sessions cs ON cs.company_id = c AND cs.id = f.count_session_id
    WHERE cs.scope = 'warehouse'
       OR EXISTS (SELECT 1 FROM app.count_lines cl WHERE cl.company_id = c AND cl.session_id = cs.id AND cl.variant_id = x.variant)
  ) THEN
    RAISE EXCEPTION 'warehouse frozen by stock count' USING ERRCODE = 'QDSTA', DETAIL = 'WAREHOUSE_FROZEN';
  END IF;

  -- مخزن نشط ومتغير لمنتج ذي مخزون؛ الوارد لا يدخل متغيراً معطلاً إلا عكساً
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
      CASE WHEN has_line THEN (e.x ->> 'line')::smallint ELSE e.ord::smallint END AS line_no
    FROM jsonb_array_elements(p_lines) WITH ORDINALITY e (x, ord) ORDER BY 1, 2 LOOP
    SELECT s.on_hand, s.value, s.seq, s.held_at, s.reserved INTO b FROM app.stock_balances s
    WHERE s.company_id = c AND s.warehouse_id = l.warehouse AND s.variant_id = l.variant;
    IF b.held_at IS NOT NULL THEN
      RAISE EXCEPTION 'stock balance held by integrity check' USING ERRCODE = 'QDSTA', DETAIL = 'STOCK_HELD';
    END IF;
    q := l.qty;
    IF q < 0 AND -q > b.on_hand THEN
      RAISE EXCEPTION 'insufficient stock' USING ERRCODE = 'QDSTA', DETAIL = 'INSUFFICIENT_STOCK';
    END IF;
    -- الموجود لا ينزل تحت المحجوز (R2-02 §5): يُحل بتحرير الحجز أو نقله أولاً
    IF q < 0 AND b.on_hand + q < b.reserved THEN
      RAISE EXCEPTION 'below reserved' USING ERRCODE = 'QDSTA', DETAIL = 'BELOW_RESERVED';
    END IF;
    IF l.value IS NOT NULL THEN
      v := l.value;
    ELSIF b.on_hand > 0 THEN
      v := round(b.value * q / b.on_hand, 3); -- المتوسط المرجّح للمخزن، صادراً أو وارداً
    ELSE
      SELECT r.cost INTO ref FROM app.variant_reference_costs r WHERE r.company_id = c AND r.variant_id = l.variant ORDER BY r.set_at DESC, r.id DESC LIMIT 1;
      IF ref IS NULL THEN
        PERFORM app_private.invalid('cost');
      END IF;
      v := round(ref * q, 3);
    END IF;
    IF b.on_hand + q = 0 THEN
      v := -b.value; -- آخر قطعة تأخذ الباقي: لا قيمة بلا كمية
    END IF;
    IF b.value + v < 0 THEN
      RAISE EXCEPTION 'stock value below zero' USING ERRCODE = 'QDSTA', DETAIL = 'VALUE_BELOW_ZERO';
    END IF;
    INSERT INTO app.stock_movements (company_id, warehouse_id, variant_id, seq, document_id, line_no, qty_delta, value_delta, on_hand_after, value_after)
    VALUES (c, l.warehouse, l.variant, b.seq + 1, p_document, l.line_no, q, v, b.on_hand + q, b.value + v);
    UPDATE app.stock_balances s SET on_hand = b.on_hand + q, value = b.value + v, seq = b.seq + 1
    WHERE s.company_id = c AND s.warehouse_id = l.warehouse AND s.variant_id = l.variant;
    res := res || jsonb_build_object('line', l.line_no, 'warehouse', l.warehouse, 'variant', l.variant, 'qty', q, 'value', v, 'seq', b.seq + 1);
  END LOOP;
  RETURN res;
END $$;

-- فحص الثوابت: يضيف ثابت العبور (رصيد مخزن العبور = Σ dispatched − received − lost للتحويلات المرسلة إليه).
CREATE POLICY ops_read ON app.stock_transfers FOR SELECT TO qayd_ops USING (true);
CREATE POLICY ops_read ON app.stock_transfer_lines FOR SELECT TO qayd_ops USING (true);
GRANT SELECT ON app.stock_transfers, app.stock_transfer_lines TO qayd_ops;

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
        AND (tr.cnt = 0 OR s.on_hand = tr.in_transit)) AS bad
    FROM s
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
