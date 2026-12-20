-- R6-8 الطلبات والعربون والتوصيل (1/5): الطلب على الحجز القائم (D1، D2)، المدن (D4)، ملف المندوب ومخزن طريقه (D9، D12)
-- مع استبعاد مخازن المندوبين من مخزن طريق الفرع (ضابط المالك C1)، سند العربون (D5)، الشحنة وسطورها ومحاولاتها وكشف التسليم
-- (D13، D15، D16)، دمج الزبون (D3)، سياسة المهلة والمحاولات (O7)، وأنواع المستندات والصلاحيات وفصل المهام (D23–D25).
SET LOCAL ROLE qayd_owner;

-- 1. أنواع المستندات: سند عربون DP، شحنة DL (SH محجوز لوردية نقطة البيع)، كشف تسليم CM -----------------------------
ALTER TABLE app.document_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.document_types (doc_type, prefix, name) VALUES
  ('order_deposit', 'DP', 'سند عربون'), ('shipment', 'DL', 'شحنة توصيل'), ('courier_manifest', 'CM', 'كشف تسليم');
ALTER TABLE app.document_types FORCE ROW LEVEL SECURITY;

-- 2. المدن الليبية (D4): جدول منصة للقراءة، لا تعدّله الشركة -------------------------------------------------------------
CREATE TABLE app.cities (
  id      smallint PRIMARY KEY CHECK (id > 0),
  name    text NOT NULL UNIQUE CHECK (char_length(name) BETWEEN 1 AND 60),
  name_en text NOT NULL UNIQUE CHECK (char_length(name_en) BETWEEN 1 AND 60),
  region  text NOT NULL CHECK (region IN ('west', 'east', 'south', 'center'))
);
INSERT INTO app.cities (id, name, name_en, region) VALUES
  (1, 'طرابلس', 'Tripoli', 'west'), (2, 'بنغازي', 'Benghazi', 'east'), (3, 'مصراتة', 'Misrata', 'west'), (4, 'الزاوية', 'Zawiya', 'west'),
  (5, 'زليتن', 'Zliten', 'west'), (6, 'الخمس', 'Khoms', 'west'), (7, 'غريان', 'Gharyan', 'west'), (8, 'صبراتة', 'Sabratha', 'west'),
  (9, 'صرمان', 'Surman', 'west'), (10, 'زوارة', 'Zuwara', 'west'), (11, 'الزنتان', 'Zintan', 'west'), (12, 'يفرن', 'Yafran', 'west'),
  (13, 'نالوت', 'Nalut', 'west'), (14, 'غدامس', 'Ghadames', 'west'), (15, 'ترهونة', 'Tarhuna', 'west'), (16, 'بني وليد', 'Bani Walid', 'west'),
  (17, 'العجيلات', 'Ajaylat', 'west'), (18, 'جنزور', 'Janzour', 'west'), (19, 'تاجوراء', 'Tajura', 'west'), (20, 'القره بوللي', 'Garabulli', 'west'),
  (21, 'مسلاتة', 'Msallata', 'west'), (22, 'سرت', 'Sirte', 'center'), (23, 'الجفرة', 'Jufra', 'center'), (24, 'هون', 'Hun', 'center'),
  (25, 'ودان', 'Waddan', 'center'), (26, 'البريقة', 'Brega', 'center'), (27, 'راس لانوف', 'Ras Lanuf', 'center'), (28, 'اجدابيا', 'Ajdabiya', 'east'),
  (29, 'البيضاء', 'Bayda', 'east'), (30, 'المرج', 'Marj', 'east'), (31, 'درنة', 'Derna', 'east'), (32, 'طبرق', 'Tobruk', 'east'),
  (33, 'شحات', 'Shahhat', 'east'), (34, 'القبة', 'Al Qubbah', 'east'), (35, 'الأبيار', 'Abyar', 'east'), (36, 'توكرة', 'Tocra', 'east'),
  (37, 'جالو', 'Jalu', 'east'), (38, 'الكفرة', 'Kufra', 'south'), (39, 'سبها', 'Sabha', 'south'), (40, 'أوباري', 'Ubari', 'south'),
  (41, 'مرزق', 'Murzuq', 'south'), (42, 'غات', 'Ghat', 'south'), (43, 'براك الشاطئ', 'Brak', 'south');
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.cities FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.cities FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.cities ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.cities FORCE ROW LEVEL SECURITY;
CREATE POLICY catalog_read ON app.cities FOR SELECT TO qayd_owner USING (true);

-- 3. ملف المندوب (D9، D12): طرف بدور courier، شركة توصيل أو مندوب خاص (موظف: الدوران على الطرف نفسه، D10).
--    delivery_principal: من يحدد سعر التوصيل مع الزبون (A-4): الشركة أصيلة ⇒ رسمها ليس إيراداً لنا؛ المحل أصيل ⇒ إيراد توصيل.
--    transit_warehouse_id: مخزن «في الطريق» خاص به في فرعه، يُنشأ مع الملف. fulfillment_mode/quarantine_3pl_id: محجوزان لـR6-8B.
CREATE TABLE app.courier_profiles (
  company_id           uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  party_id             uuid NOT NULL,
  kind                 text NOT NULL CHECK (kind IN ('company', 'private')),
  delivery_principal   text NOT NULL CHECK (delivery_principal IN ('courier', 'store')),
  fulfillment_mode     text NOT NULL DEFAULT 'self' CHECK (fulfillment_mode IN ('self', '3pl')),
  default_fee          numeric(18,3) NOT NULL DEFAULT 0 CHECK (default_fee >= 0),
  refusal_fee          numeric(18,3) NOT NULL DEFAULT 0 CHECK (refusal_fee >= 0),
  liable_for_loss      boolean NOT NULL DEFAULT false,
  branch_id            uuid NOT NULL,
  transit_warehouse_id uuid NOT NULL,
  quarantine_3pl_id    uuid,
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_by           uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version              integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, party_id),
  UNIQUE (company_id, transit_warehouse_id),
  FOREIGN KEY (company_id, party_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, transit_warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, quarantine_3pl_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (fulfillment_mode = 'self' OR quarantine_3pl_id IS NOT NULL)
);
CREATE INDEX courier_profiles_branch_idx ON app.courier_profiles (company_id, branch_id);
CREATE INDEX courier_profiles_q3pl_idx ON app.courier_profiles (company_id, quarantine_3pl_id) WHERE quarantine_3pl_id IS NOT NULL;
CREATE INDEX courier_profiles_created_by_idx ON app.courier_profiles (created_by);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.courier_profiles FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.courier_profiles FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'party_id', 'branch_id', 'transit_warehouse_id', 'created_by', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.courier_profiles FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

-- 4. C1: مخزن طريق الفرع العام يستبعد مخازن المندوبين عدّاً واختياراً، وبقية السلوك كنسخة 0069 ------------------------
CREATE OR REPLACE FUNCTION app_private.branch_transit(c uuid, b uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  n integer;
  w uuid;
BEGIN
  SELECT count(*), min(x.id::text)::uuid INTO n, w
  FROM app.warehouses x WHERE x.company_id = c AND x.home_branch_id = b AND x.kind = 'transit' AND x.status = 'active'
    AND NOT EXISTS (SELECT 1 FROM app.courier_profiles cp WHERE cp.company_id = x.company_id AND cp.transit_warehouse_id = x.id);
  IF n = 0 THEN
    -- قفل الفرع ثم إعادة العدّ: طلبان متزامنان لا يُنشئان مخزنين
    PERFORM 1 FROM app.branches x WHERE x.company_id = c AND x.id = b FOR UPDATE;
    SELECT count(*), min(x.id::text)::uuid INTO n, w
    FROM app.warehouses x WHERE x.company_id = c AND x.home_branch_id = b AND x.kind = 'transit' AND x.status = 'active'
      AND NOT EXISTS (SELECT 1 FROM app.courier_profiles cp WHERE cp.company_id = x.company_id AND cp.transit_warehouse_id = x.id);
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

-- مخزن طريق المندوب: نوع transit في فرع الملف، ولا يُختار مخزن طريق لمناقلة (لأنه مستبعد أعلاه)
CREATE FUNCTION app_private.guard_courier_profile() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = NEW.company_id AND w.id = NEW.transit_warehouse_id
       AND w.kind = 'transit' AND w.home_branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'courier transit warehouse must be a transit warehouse of its branch' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.party_roles r WHERE r.company_id = NEW.company_id AND r.party_id = NEW.party_id AND r.role = 'courier') THEN
    RAISE EXCEPTION 'courier profile needs the courier role' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t05_check BEFORE INSERT OR UPDATE ON app.courier_profiles FOR EACH ROW EXECUTE FUNCTION app_private.guard_courier_profile();

-- 5. الدمج (D3): الطرف المدموج يُعلَّم ولا يُحذف ---------------------------------------------------------------------------
ALTER TABLE app.parties ADD COLUMN merged_into uuid;
ALTER TABLE app.parties ADD COLUMN merged_at timestamptz;
ALTER TABLE app.parties ADD CONSTRAINT parties_merged_into_fkey FOREIGN KEY (company_id, merged_into) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE app.parties ADD CONSTRAINT parties_merged_check CHECK ((merged_into IS NULL) = (merged_at IS NULL) AND merged_into IS DISTINCT FROM id);
CREATE INDEX parties_merged_into_idx ON app.parties (company_id, merged_into) WHERE merged_into IS NOT NULL;
-- زبون الطلب ثابت إلا بالدمج (D3): يتغير فقط إلى الطرف الذي دُمج فيه زبونه القديم
DROP TRIGGER t20_identity ON app.reservations;
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.reservations FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'branch_id', 'year', 'no', 'source', 'policy_id', 'created_by', 'created_at');
CREATE FUNCTION app_private.guard_order_customer() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NEW.customer_id IS DISTINCT FROM OLD.customer_id AND NOT EXISTS (SELECT 1 FROM app.parties p WHERE p.company_id = OLD.company_id AND p.id = OLD.customer_id
      AND p.merged_into = NEW.customer_id) THEN
    RAISE EXCEPTION 'column reservations.customer_id is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t21_order_customer BEFORE UPDATE OF customer_id ON app.reservations FOR EACH ROW EXECUTE FUNCTION app_private.guard_order_customer();

-- 6. الطلب = الحجز موسَّعاً (D1، D2): المرحلة للوحة، والمحرك يبقى على hold_status --------------------------------------
--    pending بانتظار التأكيد (held/waitlisted)، reserved محجوز (confirmed)، packing تجهيز، out مع المندوب، returning راجع، closed مغلق.
ALTER TABLE app.reservations
  ADD COLUMN stage text NOT NULL DEFAULT 'pending' CHECK (stage IN ('pending', 'reserved', 'packing', 'out', 'returning', 'closed')),
  ADD COLUMN close_reason text CHECK (close_reason IN ('delivered', 'picked_up', 'cancelled', 'returned')),
  ADD COLUMN stage_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN fulfillment text NOT NULL DEFAULT 'pickup' CHECK (fulfillment IN ('pickup', 'courier')),
  ADD COLUMN city_id smallint REFERENCES app.cities (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN area text CHECK (area = btrim(area) AND char_length(area) BETWEEN 1 AND 120),
  ADD COLUMN street text CHECK (street = btrim(street) AND char_length(street) BETWEEN 1 AND 200),
  ADD COLUMN landmark text CHECK (landmark = btrim(landmark) AND char_length(landmark) BETWEEN 1 AND 200),
  ADD COLUMN phone2 text CHECK (phone2 = app_private.norm_phone(phone2)),
  ADD COLUMN order_discount numeric(18,3) NOT NULL DEFAULT 0 CHECK (order_discount >= 0),
  ADD COLUMN delivery_fee numeric(18,3) NOT NULL DEFAULT 0 CHECK (delivery_fee >= 0),
  ADD COLUMN fee_payer text NOT NULL DEFAULT 'customer' CHECK (fee_payer IN ('customer', 'store', 'split')),
  ADD COLUMN store_fee_share numeric(18,3) NOT NULL DEFAULT 0 CHECK (store_fee_share >= 0),
  ADD COLUMN deposit_balance numeric(18,3) NOT NULL DEFAULT 0 CHECK (deposit_balance >= 0),
  ADD COLUMN courier_id uuid,
  ADD COLUMN marketer_id uuid,
  ADD COLUMN allow_open_package boolean NOT NULL DEFAULT false,
  ADD COLUMN note text CHECK (note = btrim(note) AND char_length(note) BETWEEN 1 AND 500);
ALTER TABLE app.reservations NO FORCE ROW LEVEL SECURITY;
UPDATE app.reservations SET stage = CASE WHEN hold_status IN ('released', 'expired', 'fulfilled') THEN 'closed' WHEN hold_status = 'confirmed' THEN 'reserved' ELSE 'pending' END,
  close_reason = CASE hold_status WHEN 'fulfilled' THEN 'picked_up' WHEN 'released' THEN 'cancelled' WHEN 'expired' THEN 'cancelled' END;
ALTER TABLE app.reservations FORCE ROW LEVEL SECURITY;
-- قيد phone2 يستدعي norm_phone، والعامل (qayd_ops) يحدّث الطلب عند انتهاء المهلة
GRANT EXECUTE ON FUNCTION app_private.norm_phone(text), app_private.e164(text) TO qayd_ops;
ALTER TABLE app.reservations
  ADD CONSTRAINT reservations_courier_fkey FOREIGN KEY (company_id, courier_id) REFERENCES app.courier_profiles (company_id, party_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT reservations_marketer_fkey FOREIGN KEY (company_id, marketer_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT reservations_stage_close_check CHECK ((stage = 'closed') = (close_reason IS NOT NULL)),
  ADD CONSTRAINT reservations_stage_hold_check CHECK ((stage = 'closed') = (hold_status IN ('released', 'expired', 'fulfilled'))),
  ADD CONSTRAINT reservations_stage_work_check CHECK (stage NOT IN ('reserved', 'packing', 'out', 'returning') OR hold_status = 'confirmed'),
  ADD CONSTRAINT reservations_pickup_check CHECK (fulfillment = 'courier' OR (delivery_fee = 0 AND courier_id IS NULL AND store_fee_share = 0)),
  ADD CONSTRAINT reservations_split_check CHECK ((fee_payer = 'split') = (store_fee_share > 0) AND store_fee_share <= delivery_fee);
CREATE INDEX reservations_stage_idx ON app.reservations (company_id, stage, id DESC);
CREATE INDEX reservations_courier_idx ON app.reservations (company_id, courier_id) WHERE courier_id IS NOT NULL;
CREATE INDEX reservations_marketer_idx ON app.reservations (company_id, marketer_id) WHERE marketer_id IS NOT NULL;
CREATE INDEX reservations_city_idx ON app.reservations (city_id) WHERE city_id IS NOT NULL;

-- المرحلة تتبع المحرك: التأكيد ⇒ محجوز؛ التحرير والانتهاء ⇒ مغلق ملغى؛ التسليم من المحل ⇒ مغلق مستلَم.
-- لا يُغلق طلب وعليه عربون (D8)، ولا يُحرَّر أو يُنقل طلب دخل التجهيز.
CREATE FUNCTION app_private.sync_order_stage() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NEW.hold_status = 'confirmed' AND OLD.hold_status IS DISTINCT FROM 'confirmed' AND NEW.stage = 'pending' THEN
    NEW.stage := 'reserved';
    NEW.stage_at := now();
  END IF;
  IF NEW.hold_status IN ('released', 'expired', 'fulfilled') AND OLD.hold_status NOT IN ('released', 'expired', 'fulfilled') AND NEW.stage <> 'closed' THEN
    IF NEW.stage IN ('packing', 'out', 'returning') THEN
      RAISE EXCEPTION 'order is being delivered' USING ERRCODE = 'QDSTA', DETAIL = 'ORDER_IN_PROGRESS';
    END IF;
    NEW.stage := 'closed';
    NEW.close_reason := CASE NEW.hold_status WHEN 'fulfilled' THEN 'picked_up' ELSE 'cancelled' END;
    NEW.stage_at := now();
  END IF;
  IF NEW.warehouse_id <> OLD.warehouse_id AND OLD.stage NOT IN ('pending', 'reserved') THEN
    RAISE EXCEPTION 'order is being delivered' USING ERRCODE = 'QDSTA', DETAIL = 'ORDER_IN_PROGRESS';
  END IF;
  IF NEW.stage = 'closed' AND OLD.stage <> 'closed' AND NEW.deposit_balance > 0 THEN
    RAISE EXCEPTION 'order has an open deposit' USING ERRCODE = 'QDSTA', DETAIL = 'DEPOSIT_OPEN';
  END IF;
  IF OLD.stage = 'closed' AND (NEW.stage <> 'closed' OR NEW.deposit_balance <> OLD.deposit_balance) THEN
    RAISE EXCEPTION 'order closed' USING ERRCODE = 'QDSTA', DETAIL = 'ORDER_CLOSED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t30_stage BEFORE UPDATE ON app.reservations FOR EACH ROW EXECUTE FUNCTION app_private.sync_order_stage();

-- أحداث الخط الزمني للطلب
DO $$
DECLARE k text;
BEGIN
  FOR k IN SELECT c.conname FROM pg_constraint c WHERE c.conrelid = 'app.reservation_events'::regclass AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%reallocated%' LOOP
    EXECUTE format('ALTER TABLE app.reservation_events DROP CONSTRAINT %I', k);
  END LOOP;
END $$;
ALTER TABLE app.reservation_events ADD CONSTRAINT reservation_events_type_check
  CHECK (type IN ('reserved', 'waitlisted', 'confirmed', 'extended', 'released', 'expired', 'overdue', 'reallocated', 'fulfilled',
    'order_updated', 'deposit_received', 'deposit_refunded', 'deposit_forfeited', 'deposit_to_credit', 'packing', 'packed', 'dispatched',
    'attempt', 'delivered', 'partial', 'returning', 'return_received', 'lost', 'closed', 'merged'));

-- 7. سياسة الطلبات (O7): مهلة «راجع في الطريق» بالأيام وعدد المحاولات قبل التنبيه. غيابها = 3 و3 ---------------------------
CREATE TABLE app.order_policies (
  company_id      uuid NOT NULL PRIMARY KEY REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  return_due_days smallint NOT NULL DEFAULT 3 CHECK (return_due_days BETWEEN 1 AND 60),
  max_attempts    smallint NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  version         integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.order_policies FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.order_policies FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.order_policies FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

CREATE FUNCTION app_private.order_policy(OUT return_due_days smallint, OUT max_attempts smallint, OUT version integer)
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce(max(p.return_due_days), 3)::smallint, coalesce(max(p.max_attempts), 3)::smallint, coalesce(max(p.version), 0)
  FROM app.order_policies p WHERE p.company_id = app.company_id()
$$;

-- 8. سند العربون (D5–D8): حركة لكل صف، إدراج فقط. received/refunded بخزينة (درج الوردية من الكاشير)، forfeited مصادرة بسبب،
--    applied استعمال في فاتورة التسليم (بلا رقم، قيدها قيد الفاتورة)، to_credit تحويل الزائد رصيداً للزبون (C3).
--    group_id: حركتا أمر واحد (مصادرة جزئية مع رد الباقي).
CREATE TABLE app.order_deposits (
  company_id     uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id             uuid NOT NULL,
  reservation_id uuid NOT NULL,
  branch_id      uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('received', 'refunded', 'forfeited', 'applied', 'to_credit')),
  year           smallint CHECK (year BETWEEN 2000 AND 2199),
  no             bigint CHECK (no > 0),
  amount         numeric(18,3) NOT NULL CHECK (amount > 0),
  method         text CHECK (method IN ('cash', 'card')),
  treasury_id    uuid,
  register_id    uuid,
  shift_id       uuid,
  invoice_id     uuid,
  entry_id       uuid NOT NULL,
  group_id       uuid NOT NULL,
  reason         text CHECK (reason = btrim(reason) AND char_length(reason) BETWEEN 3 AND 300),
  created_by     uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  operation_id   uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, reservation_id) REFERENCES app.reservations (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, register_id) REFERENCES app.pos_registers (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, shift_id) REFERENCES app.pos_shifts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, invoice_id) REFERENCES app.sales_invoices (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((kind IN ('received', 'refunded')) = (method IS NOT NULL AND treasury_id IS NOT NULL)),
  CHECK ((kind = 'applied') = (invoice_id IS NOT NULL)),
  CHECK ((kind = 'applied') = (no IS NULL) AND (no IS NULL) = (year IS NULL)),
  CHECK (kind <> 'forfeited' OR reason IS NOT NULL),
  CHECK ((register_id IS NULL) = (shift_id IS NULL))
);
CREATE UNIQUE INDEX order_deposits_number_key ON app.order_deposits (company_id, branch_id, year, no) WHERE no IS NOT NULL;
CREATE INDEX order_deposits_reservation_idx ON app.order_deposits (company_id, reservation_id, created_at);
CREATE INDEX order_deposits_list_idx ON app.order_deposits (company_id, id DESC);
CREATE INDEX order_deposits_branch_idx ON app.order_deposits (company_id, branch_id);
CREATE INDEX order_deposits_treasury_idx ON app.order_deposits (company_id, treasury_id) WHERE treasury_id IS NOT NULL;
CREATE INDEX order_deposits_register_idx ON app.order_deposits (company_id, register_id) WHERE register_id IS NOT NULL;
CREATE INDEX order_deposits_shift_idx ON app.order_deposits (company_id, shift_id) WHERE shift_id IS NOT NULL;
CREATE INDEX order_deposits_invoice_idx ON app.order_deposits (company_id, invoice_id) WHERE invoice_id IS NOT NULL;
CREATE INDEX order_deposits_entry_idx ON app.order_deposits (company_id, entry_id);
CREATE INDEX order_deposits_created_by_idx ON app.order_deposits (created_by);
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.order_deposits FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.order_deposits FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

-- 9. كشف التسليم (D15): مندوب واحد وشحنات مجهّزة، ينقلها كلها إلى مخزن طريقه في معاملة واحدة. الشحنة تشير إليه (manifest_id).
CREATE TABLE app.courier_manifests (
  company_id        uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id                uuid NOT NULL,
  branch_id         uuid NOT NULL,
  year              smallint NOT NULL CHECK (year BETWEEN 2000 AND 2199),
  no                bigint NOT NULL CHECK (no > 0),
  courier_id        uuid NOT NULL,
  shipments         integer NOT NULL CHECK (shipments > 0),
  cod_total         numeric(18,3) NOT NULL DEFAULT 0 CHECK (cod_total >= 0),
  declared_total    numeric(18,3) NOT NULL DEFAULT 0 CHECK (declared_total >= 0),
  cost_total        numeric(18,3) NOT NULL DEFAULT 0 CHECK (cost_total >= 0),
  stock_document_id uuid NOT NULL,
  reprints          integer NOT NULL DEFAULT 0 CHECK (reprints >= 0),
  created_by        uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  operation_id      uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, branch_id, year, no),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, courier_id) REFERENCES app.courier_profiles (company_id, party_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, stock_document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX courier_manifests_courier_idx ON app.courier_manifests (company_id, courier_id, id DESC);
CREATE INDEX courier_manifests_stock_idx ON app.courier_manifests (company_id, stock_document_id);
CREATE INDEX courier_manifests_created_by_idx ON app.courier_manifests (created_by);
CREATE FUNCTION app_private.guard_courier_manifest() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF (to_jsonb(NEW) - 'reprints') IS DISTINCT FROM (to_jsonb(OLD) - 'reprints') OR NEW.reprints < OLD.reprints THEN
    RAISE EXCEPTION 'manifest is sealed' USING ERRCODE = 'QDSTA', DETAIL = 'MANIFEST_SEALED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t30_sealed BEFORE UPDATE ON app.courier_manifests FOR EACH ROW EXECUTE FUNCTION app_private.guard_courier_manifest();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.courier_manifests FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

-- 10. الشحنة (D13): خروج من الطلب. أعمدة 3PL من الآن (shipment_type، fulfillment_mode، operator_party_id، external_ref،
--     waybill_no، carrier_data). المال: cod_amount ما يُحصَّل من الزبون، declared_value القيمة المصرَّح بها، delivery_fee رسم
--     التوصيل على الزبون، store_fee ما يتحمله المحل لشركة التوصيل (D19). الحالة: created ← packed ← out ← (returning) ← closed.
CREATE TABLE app.shipments (
  company_id           uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id                   uuid NOT NULL,
  reservation_id       uuid NOT NULL,
  branch_id            uuid NOT NULL,
  year                 smallint NOT NULL CHECK (year BETWEEN 2000 AND 2199),
  no                   bigint NOT NULL CHECK (no > 0),
  shipment_type        text NOT NULL DEFAULT 'delivery' CHECK (shipment_type IN ('delivery', 'exchange', 'pickup_return', 'collect_only')),
  fulfillment_mode     text NOT NULL DEFAULT 'self' CHECK (fulfillment_mode IN ('self', '3pl')),
  operator_party_id    uuid,
  courier_id           uuid NOT NULL,
  status               text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'packed', 'out', 'returning', 'closed')),
  result               text CHECK (result IN ('delivered', 'partial', 'refused', 'lost', 'cancelled')),
  warehouse_id         uuid NOT NULL,
  transit_warehouse_id uuid NOT NULL,
  quarantine_id        uuid,
  manifest_id          uuid,
  cod_amount           numeric(18,3) NOT NULL DEFAULT 0 CHECK (cod_amount >= 0),
  declared_value       numeric(18,3) NOT NULL DEFAULT 0 CHECK (declared_value >= 0),
  delivery_fee         numeric(18,3) NOT NULL DEFAULT 0 CHECK (delivery_fee >= 0),
  store_fee            numeric(18,3) NOT NULL DEFAULT 0 CHECK (store_fee >= 0),
  allow_open_package   boolean NOT NULL DEFAULT false,
  external_ref         text CHECK (char_length(external_ref) BETWEEN 1 AND 80),
  waybill_no           text CHECK (char_length(waybill_no) BETWEEN 1 AND 80),
  carrier_data         jsonb CHECK (carrier_data IS NULL OR jsonb_typeof(carrier_data) = 'object'),
  return_due_at        timestamptz,
  attempts             smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  invoice_id           uuid,
  return_id            uuid,
  fee_entry_id         uuid,
  loss_entry_id        uuid,
  return_document_id   uuid,
  delivered_at         timestamptz,
  created_by           uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version              integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, branch_id, year, no),
  FOREIGN KEY (company_id, reservation_id) REFERENCES app.reservations (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id, warehouse_id) REFERENCES app.branch_warehouses (company_id, branch_id, warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, courier_id) REFERENCES app.courier_profiles (company_id, party_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, operator_party_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, transit_warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, quarantine_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, manifest_id) REFERENCES app.courier_manifests (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, invoice_id) REFERENCES app.sales_invoices (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, return_id) REFERENCES app.sales_returns (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, fee_entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, loss_entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, return_document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((status = 'closed') = (result IS NOT NULL)),
  CHECK (status IN ('created', 'packed') OR manifest_id IS NOT NULL OR result = 'cancelled'),
  CHECK (fulfillment_mode = 'self' OR operator_party_id IS NOT NULL)
);
CREATE INDEX shipments_reservation_idx ON app.shipments (company_id, reservation_id);
CREATE INDEX shipments_list_idx ON app.shipments (company_id, id DESC);
CREATE INDEX shipments_branch_idx ON app.shipments (company_id, branch_id, warehouse_id);
CREATE INDEX shipments_courier_idx ON app.shipments (company_id, courier_id, status);
CREATE INDEX shipments_operator_idx ON app.shipments (company_id, operator_party_id) WHERE operator_party_id IS NOT NULL;
CREATE INDEX shipments_transit_idx ON app.shipments (company_id, transit_warehouse_id);
CREATE INDEX shipments_quarantine_idx ON app.shipments (company_id, quarantine_id) WHERE quarantine_id IS NOT NULL;
CREATE INDEX shipments_manifest_idx ON app.shipments (company_id, manifest_id) WHERE manifest_id IS NOT NULL;
CREATE UNIQUE INDEX shipments_invoice_key ON app.shipments (company_id, invoice_id) WHERE invoice_id IS NOT NULL;
CREATE INDEX shipments_return_idx ON app.shipments (company_id, return_id) WHERE return_id IS NOT NULL;
CREATE INDEX shipments_fee_entry_idx ON app.shipments (company_id, fee_entry_id) WHERE fee_entry_id IS NOT NULL;
CREATE INDEX shipments_loss_entry_idx ON app.shipments (company_id, loss_entry_id) WHERE loss_entry_id IS NOT NULL;
CREATE INDEX shipments_return_doc_idx ON app.shipments (company_id, return_document_id) WHERE return_document_id IS NOT NULL;
CREATE INDEX shipments_created_by_idx ON app.shipments (created_by);
CREATE INDEX shipments_due_idx ON app.shipments (company_id, return_due_at) WHERE status = 'returning';
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.shipments FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.shipments FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'reservation_id', 'branch_id', 'year', 'no', 'courier_id', 'warehouse_id', 'transit_warehouse_id', 'created_by', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.shipments FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
-- المغلقة مختومة
CREATE FUNCTION app_private.guard_shipment() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF OLD.status = 'closed' AND (to_jsonb(NEW) - '{version,updated_at,return_id,return_document_id,status}'::text[])
       IS DISTINCT FROM (to_jsonb(OLD) - '{version,updated_at,return_id,return_document_id,status}'::text[]) THEN
    RAISE EXCEPTION 'shipment is closed' USING ERRCODE = 'QDSTA', DETAIL = 'SHIPMENT_CLOSED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t30_sealed BEFORE UPDATE ON app.shipments FOR EACH ROW EXECUTE FUNCTION app_private.guard_shipment();

-- سطر الشحنة: المطلوب والمجهّز والمسلَّم والمستلَم راجعاً والمفقود، ولقطة الدفعة والقطعة. returning مشتق: ما زال مع المندوب.
CREATE TABLE app.shipment_lines (
  company_id     uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  shipment_id    uuid NOT NULL,
  line_no        smallint NOT NULL CHECK (line_no > 0),
  reservation_id uuid NOT NULL,
  order_line_no  smallint NOT NULL,
  variant_id     uuid NOT NULL,
  qty            numeric(14,3) NOT NULL CHECK (qty > 0),
  packed         numeric(14,3) NOT NULL DEFAULT 0 CHECK (packed >= 0),
  delivered      numeric(14,3) NOT NULL DEFAULT 0 CHECK (delivered >= 0),
  received       numeric(14,3) NOT NULL DEFAULT 0 CHECK (received >= 0),
  lost           numeric(14,3) NOT NULL DEFAULT 0 CHECK (lost >= 0),
  unit_price     numeric(14,3) NOT NULL CHECK (unit_price >= 0),
  cost           numeric(18,3) NOT NULL DEFAULT 0 CHECK (cost >= 0),
  serials        jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(serials) = 'array'),
  lots           jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(lots) = 'array'),
  PRIMARY KEY (company_id, shipment_id, line_no),
  UNIQUE (company_id, shipment_id, order_line_no),
  CHECK (packed <= qty AND delivered + received + lost <= packed),
  FOREIGN KEY (company_id, shipment_id) REFERENCES app.shipments (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, reservation_id, order_line_no) REFERENCES app.reservation_lines (company_id, reservation_id, line_no) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX shipment_lines_order_idx ON app.shipment_lines (company_id, reservation_id, order_line_no);
CREATE INDEX shipment_lines_variant_idx ON app.shipment_lines (company_id, variant_id);
-- الكميات تزيد فقط بعد الخروج، والتجهيز يُفك قبله فقط
CREATE FUNCTION app_private.guard_shipment_line() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF (NEW.shipment_id, NEW.line_no, NEW.reservation_id, NEW.order_line_no, NEW.variant_id, NEW.qty, NEW.unit_price)
     IS DISTINCT FROM (OLD.shipment_id, OLD.line_no, OLD.reservation_id, OLD.order_line_no, OLD.variant_id, OLD.qty, OLD.unit_price)
     OR NEW.delivered < OLD.delivered OR NEW.received < OLD.received OR NEW.lost < OLD.lost
     OR (OLD.delivered + OLD.received + OLD.lost > 0 AND (NEW.packed <> OLD.packed OR NEW.cost <> OLD.cost)) THEN
    RAISE EXCEPTION 'shipment line only grows' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t30_grow BEFORE UPDATE ON app.shipment_lines FOR EACH ROW EXECUTE FUNCTION app_private.guard_shipment_line();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.shipment_lines FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

-- محاولات التسليم (D16): لا تمس المال ولا المخزون
CREATE TABLE app.delivery_attempts (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id           uuid NOT NULL,
  shipment_id  uuid NOT NULL,
  result       text NOT NULL CHECK (result IN ('no_answer', 'postponed', 'refused', 'wrong_address', 'delivered', 'partial')),
  note         text CHECK (note = btrim(note) AND char_length(note) BETWEEN 1 AND 300),
  created_by   uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  operation_id uuid NOT NULL,
  at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, shipment_id) REFERENCES app.shipments (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX delivery_attempts_shipment_idx ON app.delivery_attempts (company_id, shipment_id, at);
CREATE INDEX delivery_attempts_created_by_idx ON app.delivery_attempts (created_by);
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.delivery_attempts FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.delivery_attempts FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['courier_profiles', 'order_policies', 'order_deposits', 'courier_manifests', 'shipments', 'shipment_lines', 'delivery_attempts'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- 11. الصلاحيات وفصل المهام (D24) --------------------------------------------------------------------------------------
ALTER TABLE app.permissions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.permissions (key, finest_scope, by_activity, kind, risk, owner_only, when_read_only, when_suspended) VALUES
  ('reservations.take_deposit', 'branch', true, 'write', 'normal', false, false, false),
  ('reservations.forfeit_deposit', 'branch', true, 'write', 'high', false, false, false),
  ('shipments.pack', 'warehouse', false, 'write', 'normal', false, false, false),        -- بنطاق المخزن ليُمنح لأمين المخزن
  ('shipments.dispatch', 'branch', false, 'write', 'normal', false, false, false),
  ('shipments.deliver', 'branch', false, 'write', 'normal', false, false, false),
  ('shipments.receive_return', 'warehouse', false, 'write', 'normal', false, false, false),
  ('shipments.report_loss', 'branch', false, 'write', 'high', false, false, false),
  ('courier.manage', 'company', false, 'write', 'normal', false, false, false),
  ('customers.merge', 'company', false, 'write', 'high', false, false, false);
INSERT INTO app.role_permissions (role_id, permission_key)
SELECT r.id::uuid, k FROM (VALUES
  ('00000000-0000-7000-9000-000000000001', '{reservations.take_deposit,reservations.forfeit_deposit,shipments.pack,shipments.dispatch,shipments.deliver,shipments.receive_return,shipments.report_loss,courier.manage,customers.merge}'::text[]),
  ('00000000-0000-7000-9000-000000000002', '{reservations.take_deposit,reservations.forfeit_deposit,shipments.pack,shipments.dispatch,shipments.deliver,shipments.receive_return,shipments.report_loss,courier.manage,customers.merge}'),
  ('00000000-0000-7000-9000-000000000003', '{reservations.take_deposit,reservations.forfeit_deposit,shipments.pack,shipments.dispatch,shipments.deliver,shipments.receive_return,shipments.report_loss}'),
  ('00000000-0000-7000-9000-000000000004', '{courier.manage,customers.merge}'),
  ('00000000-0000-7000-9000-000000000005', '{reservations.take_deposit}'),
  ('00000000-0000-7000-9000-000000000006', '{shipments.pack,shipments.receive_return}'),
  ('00000000-0000-7000-9000-000000000007', '{reservations.take_deposit,orders.view}')
) AS r (id, keys), unnest(r.keys) k
WHERE NOT EXISTS (SELECT 1 FROM app.role_permissions x WHERE x.role_id = r.id::uuid AND x.permission_key = k);
ALTER TABLE app.role_permissions FORCE ROW LEVEL SECURITY;
ALTER TABLE app.permissions FORCE ROW LEVEL SECURITY;
ALTER TABLE app.sod_rules NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.sod_rules (permission_a, permission_b, level) VALUES
  ('reservations.forfeit_deposit', 'reservations.take_deposit', 'same_document'),
  ('shipments.dispatch', 'shipments.report_loss', 'same_document');
ALTER TABLE app.sod_rules FORCE ROW LEVEL SECURITY;

-- 12. خريطة كيانات التدقيق (نسخة 0102 + أفعال R6-8) --------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.entity_of(p_action text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE
    WHEN p_action LIKE 'order\_deposit\_%' THEN 'order_deposit'
    WHEN p_action LIKE 'shipment\_%' THEN 'shipment'
    WHEN p_action LIKE 'courier\_manifest\_%' THEN 'courier_manifest'
    WHEN p_action LIKE 'courier\_profile\_%' THEN 'courier_profile'
    WHEN p_action = 'order_policy_set' THEN 'order_policy'
    WHEN p_action IN ('sales_return_saved', 'sales_return_deleted', 'sales_return_posted', 'sales_return_reprinted', 'sales_exchanged') THEN 'sales_return'
    WHEN p_action = 'return_inspected' THEN 'return_inspection'
    WHEN p_action = 'return_policy_set' THEN 'return_policy'
    WHEN p_action = 'returnable_set' THEN 'returnable'
    WHEN p_action IN ('sales_invoice_saved', 'sales_invoice_deleted', 'sales_invoice_posted', 'sales_checkout', 'sales_pickup', 'sales_rep_set') THEN 'sales_invoice'
    WHEN p_action IN ('pos_drawer_opened', 'pos_receipt_reprinted') THEN 'pos_event'
    WHEN p_action IN ('rep_assigned', 'rep_ended') THEN 'party_rep_assignment'
    WHEN p_action = 'customer_terms_set' THEN 'party'
    WHEN p_action = 'register_terminal_set' THEN 'register'
    WHEN p_action IN ('member_invited', 'invitation_revoked') THEN 'invitation'
    WHEN p_action IN ('role_granted', 'role_revoked') THEN 'role_grant'
    WHEN p_action LIKE 'role\_%' THEN 'role'
    WHEN p_action LIKE 'exception\_%' THEN 'permission_exception'
    WHEN p_action LIKE 'ownership\_%' THEN 'ownership_offer'
    WHEN p_action LIKE 'group\_%' THEN 'group_grant'
    WHEN p_action LIKE 'transfer\_%' THEN 'company_transfer'
    WHEN p_action LIKE 'sod\_%' OR p_action = 'company_created' THEN 'company'
    WHEN p_action IN ('branch_created', 'warehouse_created', 'register_created') THEN left(p_action, -8)
    WHEN p_action = 'device_code_issued' THEN 'device_enrollment'
    WHEN p_action LIKE 'device\_%' THEN 'device'
    WHEN p_action LIKE 'operator\_%' THEN 'operator_session'
    WHEN p_action LIKE 'attribute\_%' THEN 'attribute_definition'
    WHEN p_action LIKE 'category\_%' THEN 'category'
    WHEN p_action LIKE 'product\_%' THEN 'product'
    WHEN p_action LIKE 'brand\_%' THEN 'brand'
    WHEN p_action IN ('variant_updated', 'variant_measures_set', 'barcode_added', 'barcode_removed', 'unit_added', 'reference_cost_set', 'recipe_set') THEN 'product_variant'
    WHEN p_action = 'template_applied' THEN 'template_application'
    WHEN p_action LIKE 'stock\_request\_%' THEN 'stock_request'
    WHEN p_action LIKE 'stock\_transfer\_%' THEN 'transfer'
    WHEN p_action LIKE 'stock\_writedown\_%' THEN 'stock_writedown'
    WHEN p_action LIKE 'stock\_draft\_%' THEN 'stock_draft'
    WHEN p_action LIKE 'stock\_%' THEN 'stock_document'
    WHEN p_action LIKE 'count\_%' THEN 'count'
    WHEN p_action LIKE 'lot\_%' THEN 'lot'
    WHEN p_action LIKE 'substitution\_%' THEN 'substitution_group'
    WHEN p_action LIKE 'customer\_%' THEN 'customer'
    WHEN p_action = 'reservation_policy_set' THEN 'reservation_policy'
    WHEN p_action LIKE 'reservation\_%' THEN 'reservation'
    WHEN p_action LIKE 'account\_voucher\_%' THEN 'account_voucher'
    WHEN p_action LIKE 'account\_%' THEN 'account'
    WHEN p_action LIKE 'cost\_center\_%' THEN 'cost_center'
    WHEN p_action LIKE 'dimension\_%' THEN 'dimension_definition'
    WHEN p_action LIKE 'accounting\_%' THEN 'accounting_profile'
    WHEN p_action = 'determination_set' THEN 'account_determination'
    WHEN p_action LIKE 'rule\_set\_%' THEN 'posting_rule_set'
    WHEN p_action LIKE 'journal\_draft\_%' THEN 'journal_draft'
    WHEN p_action LIKE 'opening\_draft\_%' THEN 'opening_draft'
    WHEN p_action LIKE 'finance\_draft\_%' THEN 'finance_draft'
    WHEN p_action LIKE 'journal\_%' THEN 'journal_entry'
    WHEN p_action LIKE 'fiscal\_year\_%' THEN 'fiscal_year'
    WHEN p_action = 'branch_locked' THEN 'branch_lock'
    WHEN p_action LIKE 'party\_%' THEN 'party'
    WHEN p_action LIKE 'treasury\_transfer\_%' THEN 'treasury_transfer'
    WHEN p_action LIKE 'treasury\_exchange\_%' THEN 'treasury_exchange'
    WHEN p_action LIKE 'treasury\_%' THEN 'treasury'
    WHEN p_action LIKE 'payment\_%' THEN 'payment'
    WHEN p_action IN ('allocation_recorded', 'allocation_undone') THEN 'allocation'
    WHEN p_action = 'receivable_written_off' THEN 'open_item'
    WHEN p_action = 'credit_allowance_set' THEN 'credit_allowance'
    WHEN p_action = 'fx_feed_settings_set' THEN 'fx_feed_settings'
    WHEN p_action = 'fx_policy_set' THEN 'fx_rate_policy'
    WHEN p_action = 'fx_revalued' THEN 'fx_revaluation'
    WHEN p_action LIKE 'fx\_rate\_%' THEN 'fx_rate'
    WHEN p_action LIKE 'approval\_policy\_%' THEN 'approval_policy'
    WHEN p_action LIKE 'approval\_%' THEN 'approval_request'
    WHEN p_action LIKE 'expense\_%' THEN 'expense'
    WHEN p_action LIKE 'payroll\_%' THEN 'payroll_run'
    WHEN p_action = 'advance_granted' THEN 'employee_advance'
    WHEN p_action = 'advance_repaid' THEN 'advance_repayment'
    WHEN p_action LIKE 'bank\_rec\_%' THEN 'bank_reconciliation'
    WHEN p_action LIKE 'purchase\_order\_%' THEN 'purchase_order'
    WHEN p_action LIKE 'purchase\_receipt\_%' THEN 'purchase_receipt'
    WHEN p_action LIKE 'purchase\_return\_%' THEN 'purchase_return'
    WHEN p_action LIKE 'landed\_cost\_%' THEN 'landed_cost'
    WHEN p_action LIKE 'purchase\_%' THEN 'purchase_invoice'
    WHEN p_action = 'supplier_profile_set' THEN 'supplier_profile'
    WHEN p_action = 'invoice_settings_set' THEN 'document_ui_settings'
    WHEN p_action = 'ui_prefs_saved' THEN 'user_ui_prefs'
    WHEN p_action LIKE 'period\_%' THEN 'period'
    WHEN p_action LIKE 'unit\_name\_%' THEN 'unit_name'
    WHEN p_action LIKE 'item\_field\_%' THEN 'item_field'
    WHEN p_action IN ('pos_shift_opened', 'pos_shift_pending', 'pos_shift_closed', 'pos_opening_reviewed', 'pos_cash_dropped', 'pos_float_received') THEN 'pos_shift'
    WHEN p_action = 'pos_policy_set' THEN 'pos_action_policy'
    WHEN p_action IN ('pos_approval_requested', 'pos_approval_issued') THEN 'pos_approval_token'
    WHEN p_action = 'pos_settings_set' THEN 'pos_settings'
    WHEN p_action = 'pos_quick_groups_set' THEN 'pos_quick_group'
    WHEN p_action = 'scale_plu_set' THEN 'product_variant'
    WHEN p_action IN ('price_list_created', 'price_list_updated', 'price_list_items_set') THEN 'price_list'
    WHEN p_action IN ('price_list_assigned', 'price_list_unassigned') THEN 'price_list_assignment'
    ELSE 'membership' END
$$;
