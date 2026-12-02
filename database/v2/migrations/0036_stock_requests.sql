-- التوفر في الفروع الأخرى وطلبات الصنف بين الفروع (R2-02B، R4-06).
SET LOCAL ROLE qayd_owner;

-- إعدادات مشاركة التوفر لكل فرع: الصف الغائب = القيم الافتراضية المعتمدة.
CREATE TABLE app.branch_availability_settings (
  company_id        uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  branch_id         uuid NOT NULL,
  shares            boolean NOT NULL DEFAULT true,
  low_max           smallint NOT NULL DEFAULT 2 CHECK (low_max BETWEEN 0 AND 20),
  answer_minutes    smallint NOT NULL DEFAULT 120 CHECK (answer_minutes BETWEEN 5 AND 1440),
  hold_pickup_hours smallint NOT NULL DEFAULT 24 CHECK (hold_pickup_hours BETWEEN 1 AND 720),
  hold_ship_hours   smallint NOT NULL DEFAULT 48 CHECK (hold_ship_hours BETWEEN 1 AND 720),
  version           integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, branch_id),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.branch_availability_settings FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.branch_availability_settings FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'branch_id', 'created_at');

-- طلبات الصنف من فرع آخر (R2-02B §4).
CREATE TABLE app.stock_requests (
  company_id            uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id                    uuid NOT NULL,
  kind                  text NOT NULL CHECK (kind IN ('pickup_there', 'ship_here')),
  requester_branch_id   uuid NOT NULL,
  requester_register_id uuid NOT NULL,
  supplier_branch_id    uuid NOT NULL,
  supplier_warehouse_id uuid NOT NULL,
  status                text NOT NULL CHECK (status IN ('requested', 'held', 'rejected', 'cancelled', 'expired', 'released', 'shipped', 'fulfilled')),
  requested_by          uuid NOT NULL,
  responded_by          uuid,
  customer_id           uuid,
  reason_code           text CHECK (reason_code IN ('sold', 'damaged', 'reserved', 'other')),
  note                  text CHECK (char_length(note) BETWEEN 1 AND 300),
  requested_at          timestamptz NOT NULL DEFAULT now(),
  answer_by             timestamptz NOT NULL,
  hold_until            timestamptz,
  transfer_id           uuid,
  year                  smallint NOT NULL CHECK (year BETWEEN 2000 AND 2199),
  no                    bigint NOT NULL CHECK (no > 0),
  version               integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, requester_branch_id, year, no),
  CHECK (requester_branch_id <> supplier_branch_id),
  CHECK (reason_code IS DISTINCT FROM 'other' OR char_length(btrim(coalesce(note, ''))) >= 3),
  FOREIGN KEY (company_id, requester_branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, requester_register_id) REFERENCES app.pos_registers (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, supplier_branch_id, supplier_warehouse_id) REFERENCES app.branch_warehouses (company_id, branch_id, warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, customer_id) REFERENCES app.customers (company_id, party_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, transfer_id) REFERENCES app.stock_transfers (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX stock_requests_req_branch_idx ON app.stock_requests (company_id, requester_branch_id, id);
CREATE INDEX stock_requests_req_reg_idx ON app.stock_requests (company_id, requester_register_id, status);
CREATE INDEX stock_requests_sup_bw_idx ON app.stock_requests (company_id, supplier_branch_id, supplier_warehouse_id, id);
CREATE INDEX stock_requests_customer_idx ON app.stock_requests (company_id, customer_id);
CREATE INDEX stock_requests_transfer_idx ON app.stock_requests (company_id, transfer_id);
CREATE UNIQUE INDEX stock_requests_transfer_key ON app.stock_requests (company_id, transfer_id) WHERE transfer_id IS NOT NULL;
CREATE INDEX stock_requests_incoming_idx ON app.stock_requests (company_id, supplier_branch_id, status, id) WHERE status IN ('requested', 'held');
CREATE INDEX stock_requests_answer_due_idx ON app.stock_requests (answer_by, company_id, id) WHERE status = 'requested';
CREATE INDEX stock_requests_hold_due_idx ON app.stock_requests (hold_until, company_id, id) WHERE status = 'held';

CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.stock_requests FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.stock_requests FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(
  'company_id', 'id', 'kind', 'requester_branch_id', 'requester_register_id', 'supplier_branch_id', 'supplier_warehouse_id', 'requested_by', 'customer_id', 'requested_at', 'year', 'no', 'created_at');

-- سطور الطلب: حتى 20 سطراً.
CREATE TABLE app.stock_request_lines (
  company_id           uuid NOT NULL,
  request_id           uuid NOT NULL,
  line_no              smallint NOT NULL CHECK (line_no BETWEEN 1 AND 20),
  variant_id           uuid NOT NULL,
  qty                  numeric(14,3) NOT NULL CHECK (qty > 0),
  accepted_qty         numeric(14,3) CHECK (accepted_qty >= 0 AND accepted_qty <= qty),
  suggested_variant_id uuid,
  PRIMARY KEY (company_id, request_id, line_no),
  UNIQUE (company_id, request_id, variant_id),
  FOREIGN KEY (company_id, request_id) REFERENCES app.stock_requests (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, suggested_variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX stock_request_lines_variant_idx ON app.stock_request_lines (company_id, variant_id);
CREATE INDEX stock_request_lines_suggested_idx ON app.stock_request_lines (company_id, suggested_variant_id);
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.stock_request_lines FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'request_id', 'line_no', 'variant_id', 'qty');

-- ربط التحويل بالطلب في الاتجاهين لحسم الإلغاء المتزامن.
ALTER TABLE app.stock_transfers
  ADD COLUMN request_id uuid,
  ADD CONSTRAINT stock_transfers_request_fkey FOREIGN KEY (company_id, request_id) REFERENCES app.stock_requests (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED;
CREATE UNIQUE INDEX stock_transfers_request_key ON app.stock_transfers (company_id, request_id) WHERE request_id IS NOT NULL;
CREATE INDEX stock_transfers_request_idx ON app.stock_transfers (company_id, request_id);

-- توسعة stock_claims لنوع الطلب (request) مع سماح expires_at = hold_until.
ALTER TABLE app.stock_claims
  ADD COLUMN request_id uuid,
  ADD COLUMN request_line smallint,
  ADD CONSTRAINT stock_claims_request_fkey FOREIGN KEY (company_id, request_id, request_line)
    REFERENCES app.stock_request_lines (company_id, request_id, line_no) ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  DROP CONSTRAINT stock_claims_kind_check,
  DROP CONSTRAINT stock_claims_check1,
  DROP CONSTRAINT stock_claims_check2,
  ADD CONSTRAINT stock_claims_kind_check CHECK (kind IN ('reservation', 'cart', 'transfer', 'request')),
  ADD CONSTRAINT stock_claims_check1 CHECK (
    num_nonnulls(reservation_id, cart_id, transfer_id, request_id) = 1
    AND (reservation_id IS NULL) = (line_no IS NULL)
    AND (transfer_id IS NULL) = (transfer_line IS NULL)
    AND (request_id IS NULL) = (request_line IS NULL)),
  ADD CONSTRAINT stock_claims_check2 CHECK (
    (kind = 'reservation') = (reservation_id IS NOT NULL)
    AND (kind = 'cart') = (cart_id IS NOT NULL)
    AND (kind = 'transfer') = (transfer_id IS NOT NULL)
    AND (kind = 'request') = (request_id IS NOT NULL)
    AND (kind <> 'cart' OR expires_at IS NOT NULL)
    AND (kind NOT IN ('reservation', 'transfer') OR expires_at IS NULL));

CREATE UNIQUE INDEX stock_claims_request_key ON app.stock_claims (company_id, request_id, request_line) WHERE open > 0;
CREATE INDEX stock_claims_request_idx ON app.stock_claims (company_id, request_id, request_line);

DROP TRIGGER t20_identity ON app.stock_claims;
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.stock_claims FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(
  'company_id', 'id', 'warehouse_id', 'variant_id', 'kind', 'qty', 'reservation_id', 'line_no', 'cart_id', 'transfer_id', 'transfer_line', 'request_id', 'request_line', 'expires_at', 'created_at');

-- الحراس والـ RLS للجداول الجديدة.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['branch_availability_settings','stock_requests','stock_request_lines'] LOOP
    EXECUTE format('CREATE TRIGGER t40_keep BEFORE DELETE ON app.%I FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete()', t);
    EXECUTE format('CREATE TRIGGER t41_keep BEFORE TRUNCATE ON app.%I FOR EACH STATEMENT EXECUTE FUNCTION app_private.forbid_delete()', t);
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- تحديث claims_add بالتوقيع نفسه ليدعم kind='request' (يحمل p_reservation معرّف الطلب وx.line رقم سطره).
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
    INSERT INTO app.stock_claims (company_id, id, warehouse_id, variant_id, kind, qty, reservation_id, line_no, cart_id, transfer_id, transfer_line, request_id, request_line, expires_at)
    VALUES (p_company, cid, l.warehouse, l.variant, p_kind, l.qty,
      CASE WHEN p_kind = 'reservation' THEN p_reservation END,
      CASE WHEN p_kind = 'reservation' THEN l.line END,
      p_cart,
      CASE WHEN p_kind = 'transfer' THEN p_reservation END,
      CASE WHEN p_kind = 'transfer' THEN l.line END,
      CASE WHEN p_kind = 'request' THEN p_reservation END,
      CASE WHEN p_kind = 'request' THEN l.line END,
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

-- السماح بالشرطة السفلية قبل النقطة في kind بجدول jobs لمهمة stock_requests.expire.
ALTER TABLE app.jobs DROP CONSTRAINT jobs_kind_check, ADD CONSTRAINT jobs_kind_check CHECK (kind ~ '^[a-z_]+\.[a-z_]{2,40}$');
ALTER TABLE app.command_types DROP CONSTRAINT command_types_type_check, ADD CONSTRAINT command_types_type_check CHECK (type ~ '^[a-z_]+\.[a-z_]{2,40}$');
