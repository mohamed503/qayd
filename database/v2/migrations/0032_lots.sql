-- الدفعات وتواريخ الصلاحية ومجموعات البدائل وقوالب التتبع (R2-02 §5.1–§5.2، R4-05A).
SET LOCAL ROLE qayd_owner;

-- تطبيع رقم الدفعة: قص، أرقام لاتينية، حروف كبيرة، وبلا محارف تحكم.
CREATE FUNCTION app_private.norm_lot_no(p text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE WHEN char_length(v) BETWEEN 1 AND 64 AND v !~ '[\x00-\x1F\x7F]' THEN v END
  FROM (SELECT upper(btrim(translate(p, '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'))) AS v) x
$$;

-- تاريخ اليوم المحلي بتوقيت الشركة (لا UTC): الصلاحية تنتهي عند منتصف الليل بتوقيت الشركة بلا مهمة ليلية.
CREATE FUNCTION app_private.company_today(p_company uuid) RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT (now() AT TIME ZONE c.timezone)::date FROM app.companies c WHERE c.id = p_company
$$;

-- أعلام التتبع والتقييم على المنتج: كلها اختيارية وافتراضيها بلا تتبع.
ALTER TABLE app.products
  ADD COLUMN track_lot boolean NOT NULL DEFAULT false,
  ADD COLUMN track_expiry boolean NOT NULL DEFAULT false,
  ADD COLUMN track_serial boolean NOT NULL DEFAULT false,
  ADD COLUMN valuation text NOT NULL DEFAULT 'wac' CHECK (valuation IN ('wac', 'specific')),
  ADD COLUMN condition text NOT NULL DEFAULT 'new' CHECK (condition IN ('new', 'used', 'refurbished')),
  ADD COLUMN min_shelf_days smallint NOT NULL DEFAULT 0 CHECK (min_shelf_days BETWEEN 0 AND 3650),
  ADD CONSTRAINT products_tracking_check CHECK (
    (NOT track_expiry OR track_lot)
    AND (valuation <> 'specific' OR track_serial)
    AND (kind <> 'service' OR (NOT track_lot AND NOT track_expiry AND NOT track_serial)));

-- valuation وcondition لا يتغيران بعد أي حركة للمنتج؛ وأعلام التتبع لا تتغير إلا بـ catalog.enable_tracking.
CREATE FUNCTION app_private.guard_product_tracking() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF (NEW.valuation, NEW.condition) IS DISTINCT FROM (OLD.valuation, OLD.condition)
     AND EXISTS (SELECT 1 FROM app.product_variants v JOIN app.stock_movements m ON m.company_id = v.company_id AND m.variant_id = v.id
       WHERE v.company_id = NEW.company_id AND v.product_id = NEW.id) THEN
    RAISE EXCEPTION 'valuation or condition immutable after movement' USING ERRCODE = 'QDSTA', DETAIL = 'IMMUTABLE_AFTER_MOVEMENT';
  END IF;
  IF (NEW.track_lot, NEW.track_expiry, NEW.track_serial) IS DISTINCT FROM (OLD.track_lot, OLD.track_expiry, OLD.track_serial) THEN
    IF (OLD.track_lot AND NOT NEW.track_lot) OR (OLD.track_expiry AND NOT NEW.track_expiry) OR (OLD.track_serial AND NOT NEW.track_serial) THEN
      RAISE EXCEPTION 'tracking cannot be disabled' USING ERRCODE = 'QDSTA', DETAIL = 'TRACKING_IMMUTABLE';
    END IF;
    IF current_setting('app.enabling_tracking', true) IS DISTINCT FROM '1' THEN
      RAISE EXCEPTION 'use catalog.enable_tracking' USING ERRCODE = 'QDSTA', DETAIL = 'TRACKING_IMMUTABLE';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t25_tracking_guard BEFORE UPDATE ON app.products FOR EACH ROW EXECUTE FUNCTION app_private.guard_product_tracking();

-- الدفعات: رقم مطبّع فريد للمتغير؛ الصلاحية لا تتغير إلا بـ lots.correct_expiry.
CREATE TABLE app.lots (
  company_id      uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id              uuid NOT NULL,
  variant_id      uuid NOT NULL,
  lot_no          text NOT NULL CHECK (lot_no = app_private.norm_lot_no(lot_no)),
  expiry_date     date,
  manufactured_on date,
  status          text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'blocked', 'recalled')),
  status_reason   text CHECK (char_length(status_reason) BETWEEN 3 AND 300),
  version         integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, variant_id, lot_no),
  CHECK ((status <> 'ok') = (status_reason IS NOT NULL)),
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX lots_variant_idx ON app.lots (company_id, variant_id, id);
CREATE INDEX lots_expiry_idx ON app.lots (company_id, expiry_date, id) WHERE expiry_date IS NOT NULL;

CREATE FUNCTION app_private.guard_lot_expiry() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NEW.expiry_date IS DISTINCT FROM OLD.expiry_date AND current_setting('app.correcting_expiry', true) IS DISTINCT FROM '1' THEN
    RAISE EXCEPTION 'expiry_date changes only via lots.correct_expiry' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.lots FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.lots FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'variant_id', 'lot_no', 'created_at');
CREATE TRIGGER t25_expiry BEFORE UPDATE ON app.lots FOR EACH ROW EXECUTE FUNCTION app_private.guard_lot_expiry();

-- أرصدة الدفعات: مجموعها = stock_balances (مفروض بـ constraint trigger مؤجل).
CREATE TABLE app.lot_balances (
  company_id   uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  variant_id   uuid NOT NULL,
  lot_id       uuid NOT NULL,
  on_hand      numeric(14,3) NOT NULL DEFAULT 0,
  reserved     numeric(14,3) NOT NULL DEFAULT 0,
  PRIMARY KEY (company_id, warehouse_id, variant_id, lot_id),
  CHECK (on_hand >= 0 AND reserved >= 0 AND reserved <= on_hand),
  FOREIGN KEY (company_id, warehouse_id, variant_id) REFERENCES app.stock_balances (company_id, warehouse_id, variant_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, lot_id) REFERENCES app.lots (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX lot_balances_lot_idx ON app.lot_balances (company_id, lot_id, warehouse_id, variant_id);

-- تفصيل الدفعات في الحركات: إدراج فقط.
CREATE TABLE app.movement_lots (
  company_id   uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  variant_id   uuid NOT NULL,
  seq          bigint NOT NULL,
  lot_id       uuid NOT NULL,
  qty_delta    numeric(14,3) NOT NULL CHECK (qty_delta <> 0),
  PRIMARY KEY (company_id, warehouse_id, variant_id, seq, lot_id),
  FOREIGN KEY (company_id, warehouse_id, variant_id, seq) REFERENCES app.stock_movements (company_id, warehouse_id, variant_id, seq) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, lot_id) REFERENCES app.lots (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX movement_lots_lot_idx ON app.movement_lots (company_id, lot_id, warehouse_id, variant_id, seq);

-- تفصيل الدفعات في claims.
CREATE TABLE app.claim_lots (
  company_id uuid NOT NULL,
  claim_id   uuid NOT NULL,
  lot_id     uuid NOT NULL,
  qty        numeric(14,3) NOT NULL CHECK (qty > 0),
  consumed   numeric(14,3) NOT NULL DEFAULT 0,
  released   numeric(14,3) NOT NULL DEFAULT 0,
  open       numeric(14,3) NOT NULL GENERATED ALWAYS AS (qty - consumed - released) STORED,
  PRIMARY KEY (company_id, claim_id, lot_id),
  CHECK (consumed >= 0 AND released >= 0 AND consumed + released <= qty),
  FOREIGN KEY (company_id, claim_id) REFERENCES app.stock_claims (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, lot_id) REFERENCES app.lots (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX claim_lots_lot_idx ON app.claim_lots (company_id, lot_id, claim_id);
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.claim_lots FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'claim_id', 'lot_id', 'qty');
CREATE TRIGGER t30_grow BEFORE UPDATE ON app.claim_lots FOR EACH ROW EXECUTE FUNCTION app_private.guard_stock_claim();

-- حفظ لقطة دفعات الإرسال على سطر التحويل ليأخذها الاستلام من العبور بالدفعات نفسها.
ALTER TABLE app.stock_transfer_lines ADD COLUMN dispatched_lots jsonb;

-- مجموعات البدائل (C19): منتج واحد في مجموعة واحدة على الأكثر.
CREATE TABLE app.substitution_groups (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id         uuid NOT NULL,
  name       text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120),
  version    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id)
);
CREATE UNIQUE INDEX substitution_groups_name_key ON app.substitution_groups (company_id, lower(name));
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.substitution_groups FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.substitution_groups FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'created_at');

CREATE TABLE app.substitution_members (
  company_id uuid NOT NULL,
  group_id   uuid NOT NULL,
  product_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, group_id, product_id),
  UNIQUE (company_id, product_id),
  FOREIGN KEY (company_id, group_id) REFERENCES app.substitution_groups (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, product_id) REFERENCES app.products (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.substitution_members FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'group_id', 'product_id', 'created_at');

-- قوالب التتبع (جدول منصة بيانات لا كود): الصيدلية، المستحضرات، الأغذية، الهواتف، الإلكترونيات.
CREATE TABLE app.template_tracking (
  template_key   text NOT NULL,
  version        smallint NOT NULL,
  track_lot      boolean NOT NULL DEFAULT false,
  track_expiry   boolean NOT NULL DEFAULT false,
  track_serial   boolean NOT NULL DEFAULT false,
  valuation      text NOT NULL DEFAULT 'wac' CHECK (valuation IN ('wac', 'specific')),
  min_shelf_days smallint NOT NULL DEFAULT 0 CHECK (min_shelf_days BETWEEN 0 AND 3650),
  PRIMARY KEY (template_key, version),
  CHECK (NOT track_expiry OR track_lot),
  CHECK (valuation <> 'specific' OR track_serial),
  FOREIGN KEY (template_key, version) REFERENCES app.sector_templates (key, version) ON DELETE RESTRICT ON UPDATE RESTRICT
);
ALTER TABLE app.template_tracking ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.template_tracking FORCE ROW LEVEL SECURITY;
CREATE POLICY catalog_read ON app.template_tracking FOR SELECT TO qayd_owner USING (true);

ALTER TABLE app.sector_templates NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_attributes NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_tracking NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.sector_templates (key, version, name) VALUES
  ('pharmacy', 1, 'صيدلية'),
  ('cosmetics', 1, 'مستحضرات'),
  ('food', 1, 'أغذية'),
  ('phones', 1, 'هواتف'),
  ('electronics', 1, 'إلكترونيات');
INSERT INTO app.template_attributes (template_key, version, key, name, position, "values") VALUES
  ('pharmacy', 1, 'strength', 'التركيز', 1, '{}'),
  ('pharmacy', 1, 'dosage_form', 'الشكل', 2, '{أقراص,كبسولات,شراب,مرهم,حقن}'),
  ('pharmacy', 1, 'pack', 'العبوة', 3, '{}'),
  ('cosmetics', 1, 'shade', 'الدرجة', 1, '{}'),
  ('cosmetics', 1, 'volume', 'الحجم', 2, '{}'),
  ('food', 1, 'flavor', 'النكهة', 1, '{}'),
  ('food', 1, 'weight', 'الوزن', 2, '{}'),
  ('phones', 1, 'storage', 'السعة', 1, '{64GB,128GB,256GB,512GB,1TB}'),
  ('phones', 1, 'color', 'اللون', 2, '{أسود,أبيض,أزرق,ذهبي,فضي}'),
  ('phones', 1, 'ram', 'الذاكرة', 3, '{4GB,6GB,8GB,12GB,16GB}'),
  ('electronics', 1, 'model', 'الموديل', 1, '{}'),
  ('electronics', 1, 'color', 'اللون', 2, '{أسود,أبيض,رمادي,فضي}');
INSERT INTO app.template_tracking (template_key, version, track_lot, track_expiry, track_serial, valuation, min_shelf_days) VALUES
  ('pharmacy', 1, true, true, false, 'wac', 30),
  ('cosmetics', 1, true, true, false, 'wac', 0),
  ('food', 1, true, true, false, 'wac', 0),
  ('phones', 1, false, false, true, 'wac', 0),
  ('electronics', 1, false, false, true, 'wac', 0);
ALTER TABLE app.sector_templates FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_attributes FORCE ROW LEVEL SECURITY;
ALTER TABLE app.template_tracking FORCE ROW LEVEL SECURITY;

-- الحراس والـ RLS للجداول الجديدة.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['lots','lot_balances','claim_lots','substitution_groups'] LOOP
    EXECUTE format('CREATE TRIGGER t40_keep BEFORE DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete()', t);
  END LOOP;
  CREATE TRIGGER t40_keep BEFORE UPDATE OR DELETE ON app.movement_lots FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
  FOREACH t IN ARRAY ARRAY['lots','lot_balances','movement_lots','claim_lots','substitution_groups','substitution_members'] LOOP
    EXECUTE format('CREATE TRIGGER t41_keep BEFORE TRUNCATE ON app.%I FOR EACH STATEMENT EXECUTE FUNCTION app_private.forbid_delete()', t);
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- الثابت الحاكم عند COMMIT: مجموع الدفعات = الرصيد (يخرج فوراً للمنتج بلا تتبع).
CREATE FUNCTION app_private.check_stock_tracking() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := NEW.company_id;
  w uuid := NEW.warehouse_id;
  v uuid := NEW.variant_id;
  tl boolean;
  sb record;
  lb record;
BEGIN
  SELECT p.track_lot INTO tl FROM app.product_variants pv JOIN app.products p ON p.company_id = pv.company_id AND p.id = pv.product_id
  WHERE pv.company_id = c AND pv.id = v;
  IF NOT coalesce(tl, false) THEN
    RETURN NULL;
  END IF;
  SELECT s.on_hand, s.reserved INTO sb FROM app.stock_balances s WHERE s.company_id = c AND s.warehouse_id = w AND s.variant_id = v;
  SELECT coalesce(sum(b.on_hand), 0) AS on_hand, coalesce(sum(b.reserved), 0) AS reserved INTO lb
  FROM app.lot_balances b WHERE b.company_id = c AND b.warehouse_id = w AND b.variant_id = v;
  IF sb.on_hand IS DISTINCT FROM lb.on_hand OR sb.reserved IS DISTINCT FROM lb.reserved THEN
    RAISE EXCEPTION 'lot balances (%) do not match stock balance (%)', lb, sb USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER z90_tracking AFTER INSERT OR UPDATE ON app.stock_balances DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.check_stock_tracking();
CREATE CONSTRAINT TRIGGER z90_tracking AFTER INSERT OR UPDATE ON app.lot_balances DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_private.check_stock_tracking();

-- توسيع claims_close وclaims_consume وclaims_add لدعم claim_lots وlot_balances.reserved.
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
    n := n + r.open;
  END LOOP;
  RETURN n;
END $$;

-- claims_add بالتوقيع نفسه: لمتغير track_lot يوزّع FEFO على الدفعات السليمة غير المنتهية (بتوقيت الشركة + min_shelf_days).
CREATE OR REPLACE FUNCTION app_private.claims_add(p_company uuid, p_kind text, p_reservation uuid, p_cart uuid, p_expires timestamptz, p jsonb, p_must boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  l record;
  b record;
  pr record;
  today date;
  cid uuid;
  rem numeric;
  take numeric;
  lb record;
BEGIN
  FOR l IN SELECT x.warehouse, x.variant, x.qty, x.line FROM jsonb_to_recordset(p) x (warehouse uuid, variant uuid, qty numeric, line smallint) ORDER BY 1, 2 LOOP
    SELECT s.on_hand, s.reserved, s.held_at INTO b FROM app.stock_balances s WHERE s.company_id = p_company AND s.warehouse_id = l.warehouse AND s.variant_id = l.variant;
    IF b.held_at IS NOT NULL THEN
      RAISE EXCEPTION 'stock balance held by integrity check' USING ERRCODE = 'QDSTA', DETAIL = 'STOCK_HELD';
    END IF;
    SELECT p0.track_lot, p0.min_shelf_days INTO pr FROM app.product_variants pv JOIN app.products p0 ON p0.company_id = pv.company_id AND p0.id = pv.product_id
    WHERE pv.company_id = p_company AND pv.id = l.variant;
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
    IF pr.track_lot THEN
      today := app_private.company_today(p_company);
      -- قفل أرصدة الدفعات بترتيب lot_id والتحقق من المتاح القابل للبيع
      PERFORM 1 FROM app.lot_balances x WHERE x.company_id = p_company AND x.warehouse_id = l.warehouse AND x.variant_id = l.variant ORDER BY x.lot_id FOR UPDATE;
      IF coalesce((SELECT sum(x.on_hand - x.reserved) FROM app.lot_balances x JOIN app.lots lt ON lt.company_id = x.company_id AND lt.id = x.lot_id
           WHERE x.company_id = p_company AND x.warehouse_id = l.warehouse AND x.variant_id = l.variant
             AND lt.status = 'ok' AND (lt.expiry_date IS NULL OR lt.expiry_date >= today + pr.min_shelf_days)), 0) < l.qty THEN
        PERFORM app_private.claims_close(p_company, ARRAY(SELECT s.id FROM app.stock_claims s
          WHERE s.company_id = p_company AND s.warehouse_id = l.warehouse AND s.variant_id = l.variant AND s.open > 0 AND s.kind = 'cart' AND s.expires_at <= now()));
        IF coalesce((SELECT sum(x.on_hand - x.reserved) FROM app.lot_balances x JOIN app.lots lt ON lt.company_id = x.company_id AND lt.id = x.lot_id
             WHERE x.company_id = p_company AND x.warehouse_id = l.warehouse AND x.variant_id = l.variant
               AND lt.status = 'ok' AND (lt.expiry_date IS NULL OR lt.expiry_date >= today + pr.min_shelf_days)), 0) < l.qty THEN
          IF p_must THEN
            RAISE EXCEPTION 'not available' USING ERRCODE = 'QDSTA', DETAIL = 'NOT_AVAILABLE';
          END IF;
          RETURN false;
        END IF;
      END IF;
    END IF;
  END LOOP;

  FOR l IN SELECT x.warehouse, x.variant, x.qty, x.line FROM jsonb_to_recordset(p) x (warehouse uuid, variant uuid, qty numeric, line smallint) ORDER BY 1, 2 LOOP
    cid := app_private.new_id();
    INSERT INTO app.stock_claims (company_id, id, warehouse_id, variant_id, kind, qty, reservation_id, line_no, cart_id, transfer_id, transfer_line, expires_at)
    VALUES (p_company, cid, l.warehouse, l.variant, p_kind, l.qty,
      CASE WHEN p_kind = 'reservation' THEN p_reservation END,
      CASE WHEN p_kind = 'reservation' THEN l.line END,
      p_cart,
      CASE WHEN p_kind = 'transfer' THEN p_reservation END,
      CASE WHEN p_kind = 'transfer' THEN l.line END,
      p_expires);
    UPDATE app.stock_balances s SET reserved = s.reserved + l.qty
    WHERE s.company_id = p_company AND s.warehouse_id = l.warehouse AND s.variant_id = l.variant;
    SELECT p0.track_lot, p0.min_shelf_days INTO pr FROM app.product_variants pv JOIN app.products p0 ON p0.company_id = pv.company_id AND p0.id = pv.product_id
    WHERE pv.company_id = p_company AND pv.id = l.variant;
    IF pr.track_lot THEN
      today := app_private.company_today(p_company);
      rem := l.qty;
      FOR lb IN SELECT x.lot_id, (x.on_hand - x.reserved) AS avail
        FROM app.lot_balances x JOIN app.lots lt ON lt.company_id = x.company_id AND lt.id = x.lot_id
        WHERE x.company_id = p_company AND x.warehouse_id = l.warehouse AND x.variant_id = l.variant
          AND x.on_hand - x.reserved > 0 AND lt.status = 'ok' AND (lt.expiry_date IS NULL OR lt.expiry_date >= today + pr.min_shelf_days)
        ORDER BY lt.expiry_date ASC NULLS LAST, x.lot_id ASC LOOP
        EXIT WHEN rem <= 0;
        take := least(rem, lb.avail);
        INSERT INTO app.claim_lots (company_id, claim_id, lot_id, qty) VALUES (p_company, cid, lb.lot_id, take);
        UPDATE app.lot_balances x SET reserved = x.reserved + take
        WHERE x.company_id = p_company AND x.warehouse_id = l.warehouse AND x.variant_id = l.variant AND x.lot_id = lb.lot_id;
        rem := rem - take;
      END LOOP;
    END IF;
  END LOOP;
  RETURN true;
END $$;

-- stock_apply بالتوقيع نفسه: يضيف مسار track_lot (وارد/صادر/FEFO/movement_lots)، وبلا أي استعلام إضافي للمتغير غير المتتبع.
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
      e.x -> 'lots' AS lots, p.track_lot, p.track_expiry, p.min_shelf_days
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

    lot_res := NULL;
    IF l.track_lot THEN
      lot_res := '[]'::jsonb;
      IF today IS NULL THEN
        today := app_private.company_today(c);
      END IF;
      IF q > 0 THEN
        -- وارد بدفعات: lots إلزامي ومجموعه = q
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
            IF lot_row.id IS NULL THEN
              RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
            END IF;
            IF lexp IS NOT NULL AND lot_row.expiry_date IS DISTINCT FROM lexp THEN
              PERFORM app_private.invalid('expiry');
            END IF;
          ELSIF lno IS NOT NULL THEN
            SELECT * INTO lot_row FROM app.lots lt WHERE lt.company_id = c AND lt.variant_id = l.variant AND lt.lot_no = lno;
            IF lot_row.id IS NULL THEN
              IF l.track_expiry AND lexp IS NULL THEN
                PERFORM app_private.invalid('expiry');
              END IF;
              lid := app_private.new_id();
              INSERT INTO app.lots (company_id, id, variant_id, lot_no, expiry_date) VALUES (c, lid, l.variant, lno, lexp) RETURNING * INTO lot_row;
            ELSE
              IF lexp IS NOT NULL AND lot_row.expiry_date IS DISTINCT FROM lexp THEN
                PERFORM app_private.invalid('expiry');
              END IF;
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
        IF lsum <> q THEN
          PERFORM app_private.invalid('lots');
        END IF;
      ELSE
        -- صادر: إما بدفعات صريحة أو FEFO تلقائي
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
            IF lot_row.id IS NULL THEN
              RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
            END IF;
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
          IF lsum <> -q THEN
            PERFORM app_private.invalid('lots');
          END IF;
        ELSE
          -- FEFO تلقائي على الدفعات القابلة للبيع (status='ok' وexpiry >= today + min_shelf_days)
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
      || CASE WHEN lot_res IS NOT NULL THEN jsonb_build_object('lots', lot_res) ELSE '{}' END);
  END LOOP;
  RETURN res;
END $$;

-- صلاحيات qayd_ops لفحص ثابت الدفعات وتحرير claims المنتهية لمنتجات الدفعات.
CREATE POLICY ops_read ON app.lot_balances FOR SELECT TO qayd_ops USING (true);
CREATE POLICY ops_update ON app.lot_balances FOR UPDATE TO qayd_ops USING (true) WITH CHECK (true);
CREATE POLICY ops_read ON app.claim_lots FOR SELECT TO qayd_ops USING (true);
CREATE POLICY ops_update ON app.claim_lots FOR UPDATE TO qayd_ops USING (true) WITH CHECK (true);
GRANT SELECT ON app.lot_balances, app.claim_lots TO qayd_ops;
GRANT UPDATE (reserved) ON app.lot_balances TO qayd_ops;
GRANT UPDATE (released) ON app.claim_lots TO qayd_ops;
CREATE POLICY ops_read ON app.product_variants FOR SELECT TO qayd_ops USING (true);
CREATE POLICY ops_read ON app.products FOR SELECT TO qayd_ops USING (true);
GRANT SELECT (company_id, id, product_id) ON app.product_variants TO qayd_ops;
GRANT SELECT (company_id, id, track_lot, track_serial) ON app.products TO qayd_ops;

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
        AND (NOT p.track_lot OR (s.on_hand = coalesce(lb.on_hand, 0) AND s.reserved = coalesce(lb.reserved, 0)))) AS bad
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
