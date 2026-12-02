-- المحجوز والحجوزات (R2-02 §6، RESERVATIONS-SPEC، R4-03): كل محجوز مطالبة (claim) على صف الرصيد، والمتاح = الموجود − المحجوز.
-- التسليم والمال والتواصل والشحن (R6)، وclaims التحويل (R4-4) وحصص الأجهزة (R9): لا عمود بلا مستعمل.
SET LOCAL ROLE qayd_owner;

-- هاتف واحد بشكل واحد: أرقام لاتينية، بلا فواصل، و00 ← +. غير ذلك NULL (يُرفض).
CREATE FUNCTION app_private.norm_phone(p text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE WHEN v ~ '^\+?[0-9]{7,15}$' THEN v END
  FROM (SELECT regexp_replace(regexp_replace(translate(btrim(p), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '[\s().-]', '', 'g'), '^00', '+') AS v) x
$$;

-- G1: الطرف الواحد (R2-04 A10)؛ R5 يضيف أدواره المحاسبية وأرصدته فوق المعرّف نفسه.
CREATE TABLE app.parties (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('person', 'organization')),
  name       text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id)
);

CREATE TABLE app.customers (
  company_id        uuid NOT NULL,
  party_id          uuid NOT NULL,
  phone             text NOT NULL CHECK (phone = app_private.norm_phone(phone)),
  phone_verified_at timestamptz,
  version           integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, party_id),
  FOREIGN KEY (company_id, party_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX customers_phone_key ON app.customers (company_id, phone);

-- فروع خدمت الزبون: نطاق رؤيته لصاحب صلاحية فرع (R2-01).
CREATE TABLE app.customer_branches (
  company_id  uuid NOT NULL,
  customer_id uuid NOT NULL,
  branch_id   uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, customer_id, branch_id),
  FOREIGN KEY (company_id, customer_id) REFERENCES app.customers (company_id, party_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX customer_branches_branch_idx ON app.customer_branches (company_id, branch_id, customer_id);

-- سياسة بإصدار (Q7، SPEC §10): الحجز يشير إلى إصداره ولا يتغير. بلا إصدار = القيم الافتراضية المعتمدة.
CREATE TABLE app.reservation_policies (
  company_id          uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id                  uuid NOT NULL,
  version             integer NOT NULL CHECK (version > 0),
  hold_hours          smallint NOT NULL CHECK (hold_hours BETWEEN 1 AND 720),
  auto_release        boolean NOT NULL,
  unverified_open_max smallint NOT NULL CHECK (unverified_open_max BETWEEN 0 AND 50),
  cart_minutes        smallint NOT NULL CHECK (cart_minutes BETWEEN 1 AND 1440),
  created_by          uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, version)
);

-- المسار الأول من أربعة (SPEC §3): الحجز. التسليم والمال والتواصل مع R6.
CREATE TABLE app.reservations (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id           uuid NOT NULL,
  branch_id    uuid NOT NULL,
  year         smallint NOT NULL CHECK (year BETWEEN 2000 AND 2199),
  no           bigint NOT NULL CHECK (no > 0),
  warehouse_id uuid NOT NULL,
  customer_id  uuid NOT NULL,
  source       text NOT NULL CHECK (source IN ('phone', 'whatsapp', 'facebook', 'walk_in', 'storefront', 'other')),
  policy_id    uuid,
  hold_status  text NOT NULL CHECK (hold_status IN ('held', 'confirmed', 'waitlisted', 'released', 'expired')),
  confirm_by   timestamptz,
  overdue_at   timestamptz,
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  closed_at    timestamptz,
  version      integer NOT NULL DEFAULT 1 CHECK (version > 0),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, branch_id, year, no),
  FOREIGN KEY (company_id, branch_id, warehouse_id) REFERENCES app.branch_warehouses (company_id, branch_id, warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, customer_id) REFERENCES app.customers (company_id, party_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, policy_id) REFERENCES app.reservation_policies (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((hold_status IN ('released', 'expired')) = (closed_at IS NOT NULL)),
  CHECK ((hold_status = 'held') = (confirm_by IS NOT NULL))
);
CREATE INDEX reservations_branch_idx ON app.reservations (company_id, branch_id, warehouse_id, id);
CREATE INDEX reservations_customer_idx ON app.reservations (company_id, customer_id, id);
CREATE INDEX reservations_policy_idx ON app.reservations (company_id, policy_id);
-- طابور المهلة للعامل: المحجوز غير المنبَّه بعد
CREATE INDEX reservations_due_idx ON app.reservations (confirm_by, company_id, id) WHERE hold_status = 'held' AND overdue_at IS NULL;
CREATE INDEX reservations_open_idx ON app.reservations (company_id, hold_status, confirm_by, id) WHERE hold_status IN ('held', 'confirmed', 'waitlisted');

-- السطر: المطلوب ولقطة السعر. الرأس يُدرج آخر المعاملة (رقمه آخر قفل)، فمفتاحه مؤجل.
CREATE TABLE app.reservation_lines (
  company_id     uuid NOT NULL,
  reservation_id uuid NOT NULL,
  line_no        smallint NOT NULL CHECK (line_no > 0),
  variant_id     uuid NOT NULL,
  qty            numeric(14,3) NOT NULL CHECK (qty > 0),
  unit_price     numeric(14,3) CHECK (unit_price >= 0),
  PRIMARY KEY (company_id, reservation_id, line_no),
  UNIQUE (company_id, reservation_id, variant_id),
  FOREIGN KEY (company_id, reservation_id) REFERENCES app.reservations (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX reservation_lines_variant_idx ON app.reservation_lines (company_id, variant_id);

CREATE TABLE app.reservation_events (
  company_id     uuid NOT NULL,
  id             uuid NOT NULL,
  reservation_id uuid NOT NULL,
  type           text NOT NULL CHECK (type IN ('reserved', 'waitlisted', 'confirmed', 'extended', 'released', 'expired', 'overdue', 'reallocated')),
  actor_id       uuid,
  reason         text CHECK (char_length(reason) BETWEEN 1 AND 300),
  at             timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, reservation_id) REFERENCES app.reservations (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX reservation_events_reservation_idx ON app.reservation_events (company_id, reservation_id, id);

-- السلة: claim لكل متغير هو سطرها (لا جدول سطور ثانٍ). يفتحها باب المتجر العام لاحقاً.
CREATE TABLE app.carts (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id           uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX carts_warehouse_idx ON app.carts (company_id, warehouse_id);

-- S3: المحجوز كله هنا، ومصدر واحد. open مشتق؛ consumed يكتبه البيع (R6)، وreleased التحرير والانتهاء.
CREATE TABLE app.stock_claims (
  company_id     uuid NOT NULL,
  id             uuid NOT NULL,
  warehouse_id   uuid NOT NULL,
  variant_id     uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('reservation', 'cart')),
  qty            numeric(14,3) NOT NULL CHECK (qty > 0),
  consumed       numeric(14,3) NOT NULL DEFAULT 0,
  released       numeric(14,3) NOT NULL DEFAULT 0,
  open           numeric(14,3) NOT NULL GENERATED ALWAYS AS (qty - consumed - released) STORED,
  reservation_id uuid,
  line_no        smallint,
  cart_id        uuid,
  expires_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK (consumed >= 0 AND released >= 0 AND consumed + released <= qty),
  CHECK (num_nonnulls(reservation_id, cart_id) = 1 AND (reservation_id IS NULL) = (line_no IS NULL)),
  CHECK ((kind = 'reservation') = (reservation_id IS NOT NULL) AND (kind = 'cart') = (expires_at IS NOT NULL)),
  FOREIGN KEY (company_id, warehouse_id, variant_id) REFERENCES app.stock_balances (company_id, warehouse_id, variant_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, reservation_id, line_no) REFERENCES app.reservation_lines (company_id, reservation_id, line_no) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (company_id, cart_id) REFERENCES app.carts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX stock_claims_balance_idx ON app.stock_claims (company_id, warehouse_id, variant_id);
CREATE UNIQUE INDEX stock_claims_line_key ON app.stock_claims (company_id, reservation_id, line_no) WHERE open > 0;
CREATE INDEX stock_claims_reservation_idx ON app.stock_claims (company_id, reservation_id, line_no);
CREATE INDEX stock_claims_cart_idx ON app.stock_claims (company_id, cart_id);
CREATE INDEX stock_claims_cart_expiry_idx ON app.stock_claims (expires_at) WHERE open > 0 AND kind = 'cart';

ALTER TABLE app.stock_balances ADD COLUMN reserved numeric(14,3) NOT NULL DEFAULT 0;
ALTER TABLE app.stock_balances ADD CONSTRAINT stock_balances_reserved_check CHECK (reserved >= 0 AND reserved <= on_hand);

-- claim لا يتبدل مصدره ولا يرجع: المحرر والمستهلك يزيدان فقط.
CREATE FUNCTION app_private.guard_stock_claim() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NEW.released < OLD.released OR NEW.consumed < OLD.consumed THEN
    RAISE EXCEPTION 'claim quantities only grow' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- الرصيد يولد صفراً (والمحجوز معه)، ولا يتغير موجوده إلا بحركته.
CREATE OR REPLACE FUNCTION app_private.guard_stock_balance() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.on_hand <> 0 OR NEW.value <> 0 OR NEW.seq <> 0 OR NEW.reserved <> 0 OR NEW.held_at IS NOT NULL THEN
      RAISE EXCEPTION 'stock balance starts empty' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.on_hand, NEW.value, NEW.seq) IS DISTINCT FROM (OLD.on_hand, OLD.value, OLD.seq)
     AND (NEW.seq <> OLD.seq + 1 OR NOT EXISTS (SELECT 1 FROM app.stock_movements m
       WHERE m.company_id = NEW.company_id AND m.warehouse_id = NEW.warehouse_id AND m.variant_id = NEW.variant_id
         AND m.seq = NEW.seq AND m.on_hand_after = NEW.on_hand AND m.value_after = NEW.value)) THEN
    RAISE EXCEPTION 'stock balance changes only with its movement' USING ERRCODE = '23514';
  END IF;
  IF OLD.held_at IS NOT NULL AND NEW.held_at IS DISTINCT FROM OLD.held_at THEN
    RAISE EXCEPTION 'stock hold is released by a count' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.parties FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.parties FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'kind', 'created_at');
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.customers FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.customers FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'party_id', 'created_at');
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.reservations FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'branch_id', 'year', 'no', 'customer_id', 'source', 'policy_id', 'created_by', 'created_at');
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.stock_claims FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'warehouse_id', 'variant_id', 'kind', 'qty', 'reservation_id', 'line_no', 'cart_id', 'expires_at', 'created_at');
CREATE TRIGGER t30_grow BEFORE UPDATE ON app.stock_claims FOR EACH ROW EXECUTE FUNCTION app_private.guard_stock_claim();
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['reservation_policies','reservation_lines','reservation_events','customer_branches'] LOOP
    EXECUTE format('CREATE TRIGGER t40_keep BEFORE UPDATE OR DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['parties','customers','reservations','carts','stock_claims'] LOOP
    EXECUTE format('CREATE TRIGGER t40_keep BEFORE DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete()', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['parties','customers','customer_branches','reservation_policies','reservations','reservation_lines','reservation_events','carts','stock_claims'] LOOP
    EXECUTE format('CREATE TRIGGER t41_keep BEFORE TRUNCATE ON app.%I FOR EACH STATEMENT EXECUTE FUNCTION app_private.forbid_delete()', t);
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- سياسة إصدار بعينه؛ وبلا إصدار (حجز قبل أي سياسة) القيم الافتراضية المعتمدة: 24 ساعة، بلا تحرير تلقائي، حجزان لغير الموثق، سلة 15 دقيقة.
-- الحجز القائم يُقرأ بإصداره هو لا بالأحدث (Q7، §12-30).
CREATE FUNCTION app_private.policy_of(p_company uuid, p_id uuid, OUT id uuid, OUT hold_hours integer, OUT auto_release boolean, OUT unverified_open_max integer, OUT cart_minutes integer)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  SELECT x.id, x.hold_hours, x.auto_release, x.unverified_open_max, x.cart_minutes INTO id, hold_hours, auto_release, unverified_open_max, cart_minutes
  FROM app.reservation_policies x WHERE x.company_id = p_company AND x.id = p_id;
  IF id IS NULL THEN
    SELECT NULL, 24, false, 2, 15 INTO id, hold_hours, auto_release, unverified_open_max, cart_minutes;
  END IF;
END $$;

-- السياسة النافذة لما يُنشأ الآن: آخر إصدار للشركة.
CREATE FUNCTION app_private.current_policy(p_company uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT x.id FROM app.reservation_policies x WHERE x.company_id = p_company ORDER BY x.version DESC LIMIT 1
$$;

-- L2 مشترك لكل مخزن بترتيب المفتاح، ثم الأرصدة FOR UPDATE بترتيب (مخزن، متغير). الصف الناقص يُنشأ صفراً. p: [{warehouse, variant}].
-- p_create = false للعامل: أرصدة claims موجودة دائماً، ولا إدراج له.
CREATE FUNCTION app_private.lock_stock(p_company uuid, p jsonb, p_create boolean DEFAULT true) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE k bigint;
BEGIN
  FOR k IN SELECT DISTINCT hashtextextended('stock:' || p_company::text || ':' || x.warehouse::text, 0) FROM jsonb_to_recordset(p) x (warehouse uuid) ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock_shared(k);
  END LOOP;
  IF p_create THEN
    INSERT INTO app.stock_balances (company_id, warehouse_id, variant_id)
    SELECT DISTINCT p_company, x.warehouse, x.variant FROM jsonb_to_recordset(p) x (warehouse uuid, variant uuid) ORDER BY 2, 3
    ON CONFLICT DO NOTHING;
  END IF;
  PERFORM 1 FROM app.stock_balances s
  WHERE s.company_id = p_company AND (s.warehouse_id, s.variant_id) IN (SELECT x.warehouse, x.variant FROM jsonb_to_recordset(p) x (warehouse uuid, variant uuid))
  ORDER BY s.warehouse_id, s.variant_id FOR UPDATE;
END $$;

-- يحرر المفتوح من claims (أرصدتها مقفلة قبله): claims بترتيب المعرّف، والمحجوز ينقص بالمجموع نفسه.
CREATE FUNCTION app_private.claims_close(p_company uuid, p_ids uuid[]) RETURNS numeric
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE r record;
  n numeric := 0;
BEGIN
  FOR r IN SELECT s.id, s.warehouse_id, s.variant_id, s.open FROM app.stock_claims s
    WHERE s.company_id = p_company AND s.id = ANY (p_ids) AND s.open > 0 ORDER BY s.id FOR UPDATE LOOP
    UPDATE app.stock_claims s SET released = s.released + r.open WHERE s.company_id = p_company AND s.id = r.id;
    UPDATE app.stock_balances b SET reserved = b.reserved - r.open
    WHERE b.company_id = p_company AND b.warehouse_id = r.warehouse_id AND b.variant_id = r.variant_id;
    n := n + r.open;
  END LOOP;
  RETURN n;
END $$;

-- يحجز السطور كلها أو لا شيء. الأرصدة مقفلة قبله (lock_stock). سلة منتهية للمتغير تُحرَّر عند النقص ثم يُعاد الفحص.
-- p: [{warehouse, variant, qty, line?}]. p_must: النقص 409، وإلا false بلا أثر.
CREATE FUNCTION app_private.claims_add(p_company uuid, p_kind text, p_reservation uuid, p_cart uuid, p_expires timestamptz, p jsonb, p_must boolean) RETURNS boolean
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
  INSERT INTO app.stock_claims (company_id, id, warehouse_id, variant_id, kind, qty, reservation_id, line_no, cart_id, expires_at)
  SELECT p_company, app_private.new_id(), x.warehouse, x.variant, p_kind, x.qty, p_reservation, x.line, p_cart, p_expires
  FROM jsonb_to_recordset(p) x (warehouse uuid, variant uuid, qty numeric, line smallint) ORDER BY x.warehouse, x.variant;
  UPDATE app.stock_balances s SET reserved = s.reserved + x.qty
  FROM jsonb_to_recordset(p) x (warehouse uuid, variant uuid, qty numeric)
  WHERE s.company_id = p_company AND s.warehouse_id = x.warehouse AND s.variant_id = x.variant;
  RETURN true;
END $$;

-- السلة (بلا باب الآن): تحجز متغيراتها لدقائق السياسة كلها أو لا شيء، وتحرر. يستدعيها باب المتجر العام بعد فحصه.
CREATE FUNCTION app_private.cart_hold(p_cart uuid, p_warehouse uuid, p_lines jsonb) RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  e timestamptz;
  l jsonb := (SELECT jsonb_agg(jsonb_build_object('warehouse', p_warehouse, 'variant', x ->> 'variant', 'qty', (x ->> 'qty')::numeric)) FROM jsonb_array_elements(p_lines) x);
BEGIN
  INSERT INTO app.carts AS t (company_id, id, warehouse_id, expires_at)
  VALUES (c, p_cart, p_warehouse, now() + make_interval(mins => (SELECT x.cart_minutes FROM app_private.policy_of(c, app_private.current_policy(c)) x)))
  ON CONFLICT (company_id, id) DO NOTHING;
  SELECT t.expires_at INTO e FROM app.carts t WHERE t.company_id = c AND t.id = p_cart AND t.warehouse_id = p_warehouse;
  IF e IS NULL OR e <= now() THEN
    RAISE EXCEPTION 'cart expired' USING ERRCODE = 'QDSTA', DETAIL = 'CART_EXPIRED';
  END IF;
  PERFORM app_private.lock_stock(c, l);
  RETURN app_private.claims_add(c, 'cart', NULL, p_cart, e, l, false);
END $$;

CREATE FUNCTION app_private.cart_release(p_cart uuid) RETURNS numeric
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.lock_stock(c, (SELECT coalesce(jsonb_agg(jsonb_build_object('warehouse', s.warehouse_id, 'variant', s.variant_id)), '[]')
    FROM app.stock_claims s WHERE s.company_id = c AND s.cart_id = p_cart AND s.open > 0));
  RETURN app_private.claims_close(c, ARRAY(SELECT s.id FROM app.stock_claims s WHERE s.company_id = c AND s.cart_id = p_cart AND s.open > 0));
END $$;

-- stock_apply نفسها، وزاد: الصادر لا ينزل تحت المحجوز.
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
BEGIN
  SELECT t.direction INTO dir FROM app.stock_movement_types t WHERE t.key = p_type;
  IF dir IS NULL OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) = 0 OR jsonb_array_length(p_lines) > 500 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  IF p_reversal THEN
    dir := CASE dir WHEN 'in' THEN 'out' WHEN 'out' THEN 'in' ELSE dir END;
  END IF;
  -- السطر: متغير مرة واحدة في المخزن، كمية بإشارة النوع، وقيمة بإشارة الكمية
  IF EXISTS (SELECT 1 FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid, qty numeric, value numeric)
       WHERE x.warehouse IS NULL OR x.variant IS NULL OR x.qty IS NULL OR x.qty = 0 OR round(x.qty, 3) <> x.qty
         OR (dir = 'in' AND x.qty < 0) OR (dir = 'out' AND x.qty > 0) OR sign(x.value) = -sign(x.qty))
     OR (SELECT count(DISTINCT (x.warehouse, x.variant)) FROM jsonb_to_recordset(p_lines) x (warehouse uuid, variant uuid)) <> jsonb_array_length(p_lines) THEN
    PERFORM app_private.invalid('lines');
  END IF;

  FOR k IN SELECT DISTINCT hashtextextended('stock:' || c::text || ':' || x.warehouse::text, 0) FROM jsonb_to_recordset(p_lines) x (warehouse uuid) ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock_shared(k);
  END LOOP;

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

  FOR l IN SELECT (e.x ->> 'warehouse')::uuid AS warehouse, (e.x ->> 'variant')::uuid AS variant, (e.x ->> 'qty')::numeric AS qty, (e.x ->> 'value')::numeric AS value, e.ord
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
    VALUES (c, l.warehouse, l.variant, b.seq + 1, p_document, l.ord, q, v, b.on_hand + q, b.value + v);
    UPDATE app.stock_balances s SET on_hand = b.on_hand + q, value = b.value + v, seq = b.seq + 1
    WHERE s.company_id = c AND s.warehouse_id = l.warehouse AND s.variant_id = l.variant;
    res := res || jsonb_build_object('line', l.ord, 'warehouse', l.warehouse, 'variant', l.variant, 'qty', q, 'value', v, 'seq', b.seq + 1);
  END LOOP;
  RETURN res;
END $$;

-- الفحص يضيف: المحجوز = مجموع المفتوح من claims.
CREATE POLICY ops_read ON app.stock_claims FOR SELECT TO qayd_ops USING (true);
GRANT SELECT ON app.stock_claims TO qayd_ops;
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
  -- عبارة واحدة = لقطة واحدة؛ والمحجوز = مجموع claims المفتوحة: الرصيد وحركاته متسقان، فلا إنذار كاذب من كتابة متزامنة
  WITH s AS (
    SELECT * FROM app.stock_balances x
    WHERE (x.company_id, x.warehouse_id, x.variant_id) > (coalesce((p_cursor ->> 'c')::uuid, z), coalesce((p_cursor ->> 'w')::uuid, z), coalesce((p_cursor ->> 'v')::uuid, z))
    ORDER BY x.company_id, x.warehouse_id, x.variant_id LIMIT 2000
  ), chk AS (
    SELECT s.company_id, s.warehouse_id, s.variant_id, s.on_hand, s.value, s.seq, coalesce(m.q, 0) AS l_on_hand, coalesce(m.v, 0) AS l_value, coalesce(m.n, 0) AS l_seq,
      s.held_at IS NULL AND NOT (s.seq = coalesce(m.n, 0) AND s.seq = coalesce(m.mx, 0) AND s.on_hand = coalesce(m.q, 0) AND s.value = coalesce(m.v, 0)
        AND s.on_hand = coalesce(t.on_hand_after, 0) AND s.value = coalesce(t.value_after, 0) AND s.reserved = coalesce(r.open, 0)) AS bad
    FROM s
    LEFT JOIN LATERAL (SELECT count(*) AS n, max(y.seq) AS mx, sum(y.qty_delta) AS q, sum(y.value_delta) AS v FROM app.stock_movements y
      WHERE y.company_id = s.company_id AND y.warehouse_id = s.warehouse_id AND y.variant_id = s.variant_id) m ON true
    LEFT JOIN LATERAL (SELECT y.on_hand_after, y.value_after FROM app.stock_movements y
      WHERE y.company_id = s.company_id AND y.warehouse_id = s.warehouse_id AND y.variant_id = s.variant_id ORDER BY y.seq DESC LIMIT 1) t ON true
    LEFT JOIN LATERAL (SELECT sum(y.open) AS open FROM app.stock_claims y
      WHERE y.company_id = s.company_id AND y.warehouse_id = s.warehouse_id AND y.variant_id = s.variant_id AND y.open > 0) r ON true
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
