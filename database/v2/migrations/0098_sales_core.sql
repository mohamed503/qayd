-- R6-6 البيع (1/4): فاتورة البيع وسطورها وأرجل دفعها، والمندوب بالتاريخ، وخزينة البطاقة لنقطة البيع،
-- ومدة السداد، وإعدادات الإيصال، وأحداث الدرج، والصلاحيات، وموضوع الإيصال في outbox (R6-06-PLAN P1، P6–P8، P16–P20، P30، P31).
SET LOCAL ROLE qayd_owner;
-- نوع المستند: «invoice» (SI، فاتورة مبيعات) محجوز منذ 0056 لهذه المرحلة، فيُستعمل كما هو.

-- 1. مدة السداد على دور الزبون (O3: الافتراض من الإعدادات حين تكون فارغة) وخزينة البطاقة لنقطة البيع (P7) -------------
ALTER TABLE app.party_roles ADD COLUMN payment_terms_days smallint CHECK (payment_terms_days IS NULL OR (role = 'customer' AND payment_terms_days >= 0 AND payment_terms_days <= 365)); -- بلا BETWEEN: يبقى نصه نفسه بعد النسخ والاستعادة
ALTER TABLE app.pos_registers ADD COLUMN terminal_treasury_id uuid;
ALTER TABLE app.pos_registers ADD CONSTRAINT pos_registers_terminal_fkey FOREIGN KEY (company_id, terminal_treasury_id)
  REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX pos_registers_terminal_idx ON app.pos_registers (company_id, terminal_treasury_id) WHERE terminal_treasury_id IS NOT NULL;

-- خزينة البطاقة: من نوع terminal، فعّالة، في فرع نقطة البيع.
CREATE FUNCTION app_private.guard_pos_terminal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NEW.terminal_treasury_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.treasuries t WHERE t.company_id = NEW.company_id AND t.id = NEW.terminal_treasury_id
       AND t.kind = 'terminal' AND t.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'terminal treasury' USING ERRCODE = 'QDSTA', DETAIL = 'TERMINAL_INVALID';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t30_terminal BEFORE INSERT OR UPDATE OF terminal_treasury_id, branch_id ON app.pos_registers FOR EACH ROW EXECUTE FUNCTION app_private.guard_pos_terminal();

-- 2. إعدادات البيع في pos_settings (P31) ---------------------------------------------------------------------------
ALTER TABLE app.pos_settings ADD COLUMN default_payment_terms_days smallint NOT NULL DEFAULT 30 CHECK (default_payment_terms_days BETWEEN 0 AND 365);
ALTER TABLE app.pos_settings ADD COLUMN receipt_footer text CHECK (receipt_footer = btrim(receipt_footer) AND char_length(receipt_footer) BETWEEN 1 AND 200);
ALTER TABLE app.pos_settings ADD COLUMN print_on_checkout boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION app_private.pos_settings_of(p_company uuid) RETURNS app.pos_settings
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE s app.pos_settings;
BEGIN
  SELECT * INTO s FROM app.pos_settings x WHERE x.company_id = p_company;
  IF s.company_id IS NULL THEN
    s := ROW(p_company, 100, 5, 100, 50, NULL, 'nearest', false, '21', '22', 5, 5, 1000, 'compact', true, 1, now(), now(), 30, NULL, true)::app.pos_settings;
    s.version := 0; -- لم يُحفظ بعد
  END IF;
  RETURN s;
END $$;

CREATE OR REPLACE FUNCTION app_private.do_pos_set_settings(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s app.pos_settings := app_private.pos_settings_of(c);
  v_ver integer;
BEGIN
  PERFORM app_private.require('pos.settings.manage');
  IF p ? 'discount_max_pct' THEN s.discount_max_pct := app_private.pos_pct(p -> 'discount_max_pct', 'discount_max_pct'); END IF;
  IF p ? 'cash_difference_max' THEN s.cash_difference_max := app_private.parse_amount(p -> 'cash_difference_max', 'cash_difference_max'); END IF;
  IF p ? 'approve_cash_difference_max' THEN s.approve_cash_difference_max := app_private.parse_amount(p -> 'approve_cash_difference_max', 'approve_cash_difference_max'); END IF;
  IF p ? 'approve_discount_max_pct' THEN s.approve_discount_max_pct := app_private.pos_pct(p -> 'approve_discount_max_pct', 'approve_discount_max_pct'); END IF;
  IF p ? 'rounding_step' THEN
    s.rounding_step := CASE WHEN jsonb_typeof(p -> 'rounding_step') = 'null' THEN NULL ELSE app_private.parse_amount(p -> 'rounding_step', 'rounding_step') END;
    IF s.rounding_step IS NOT NULL AND s.rounding_step NOT IN (0.050, 0.100, 0.250, 0.500, 1.000) THEN
      PERFORM app_private.invalid('rounding_step');
    END IF;
  END IF;
  s.rounding_mode := coalesce(p ->> 'rounding_mode', s.rounding_mode);
  s.scale_enabled := coalesce((p ->> 'scale_enabled')::boolean, s.scale_enabled);
  s.scale_weight_prefix := coalesce(p ->> 'scale_weight_prefix', s.scale_weight_prefix);
  s.scale_price_prefix := coalesce(p ->> 'scale_price_prefix', s.scale_price_prefix);
  s.scale_plu_digits := coalesce((p ->> 'scale_plu_digits')::smallint, s.scale_plu_digits);
  s.scale_value_digits := 10 - s.scale_plu_digits;
  s.scale_divisor := coalesce((p ->> 'scale_divisor')::integer, s.scale_divisor);
  s.product_view := coalesce(p ->> 'product_view', s.product_view);
  s.scan_sound := coalesce((p ->> 'scan_sound')::boolean, s.scan_sound);
  s.default_payment_terms_days := coalesce((p ->> 'default_payment_terms_days')::smallint, s.default_payment_terms_days);
  IF p ? 'receipt_footer' THEN s.receipt_footer := nullif(btrim(coalesce(p ->> 'receipt_footer', '')), ''); END IF;
  s.print_on_checkout := coalesce((p ->> 'print_on_checkout')::boolean, s.print_on_checkout);
  INSERT INTO app.pos_settings AS x (company_id, discount_max_pct, cash_difference_max, approve_cash_difference_max, approve_discount_max_pct, rounding_step, rounding_mode,
    scale_enabled, scale_weight_prefix, scale_price_prefix, scale_plu_digits, scale_value_digits, scale_divisor, product_view, scan_sound,
    default_payment_terms_days, receipt_footer, print_on_checkout)
  VALUES (c, s.discount_max_pct, s.cash_difference_max, s.approve_cash_difference_max, s.approve_discount_max_pct, s.rounding_step, s.rounding_mode,
    s.scale_enabled, s.scale_weight_prefix, s.scale_price_prefix, s.scale_plu_digits, s.scale_value_digits, s.scale_divisor, s.product_view, s.scan_sound,
    s.default_payment_terms_days, s.receipt_footer, s.print_on_checkout)
  ON CONFLICT (company_id) DO UPDATE SET discount_max_pct = EXCLUDED.discount_max_pct, cash_difference_max = EXCLUDED.cash_difference_max,
    approve_cash_difference_max = EXCLUDED.approve_cash_difference_max, approve_discount_max_pct = EXCLUDED.approve_discount_max_pct,
    rounding_step = EXCLUDED.rounding_step, rounding_mode = EXCLUDED.rounding_mode, scale_enabled = EXCLUDED.scale_enabled,
    scale_weight_prefix = EXCLUDED.scale_weight_prefix, scale_price_prefix = EXCLUDED.scale_price_prefix, scale_plu_digits = EXCLUDED.scale_plu_digits,
    scale_value_digits = EXCLUDED.scale_value_digits, scale_divisor = EXCLUDED.scale_divisor, product_view = EXCLUDED.product_view,
    scan_sound = EXCLUDED.scan_sound, default_payment_terms_days = EXCLUDED.default_payment_terms_days, receipt_footer = EXCLUDED.receipt_footer,
    print_on_checkout = EXCLUDED.print_on_checkout, version = x.version + 1
  RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'pos_settings_set', c);
  RETURN app_private.res('pos_settings', c, v_ver);
END $$;

ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
UPDATE app.command_types SET payload_keys = payload_keys || '{default_payment_terms_days,receipt_footer,print_on_checkout}'::text[] WHERE type = 'pos.set_settings';
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- 3. فاتورة البيع (P1): الكاشير والمكتب جدول واحد وتسلسل SI واحد لكل فرع وسنة (O2). المسودة body بلا رقم؛ المرحَّلة مختومة.
-- المال: total = الإجمالي الدقيق؛ cash النقد المقبوض الصافي بعد التقريب؛ rounding = cash المقرَّب − الجزء النقدي الدقيق.
CREATE TABLE app.sales_invoices (
  company_id        uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id                uuid NOT NULL,
  channel           text NOT NULL CHECK (channel IN ('pos', 'office')),
  status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted')),
  branch_id         uuid NOT NULL,
  warehouse_id      uuid NOT NULL,
  register_id       uuid,
  shift_id          uuid,
  customer_id       uuid,
  sales_rep_id      uuid,
  marketer_id       uuid,
  reservation_id    uuid,
  doc_date          date NOT NULL,
  due_date          date,
  year              smallint CHECK (year BETWEEN 2000 AND 2199),
  no                bigint CHECK (no > 0),
  body              jsonb,
  note              text CHECK (note = btrim(note) AND char_length(note) BETWEEN 1 AND 500),
  discount_pct      numeric(6,3) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  subtotal          numeric(18,3) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  discount          numeric(18,3) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  tax               numeric(18,3) NOT NULL DEFAULT 0 CHECK (tax >= 0),
  total             numeric(18,3) NOT NULL DEFAULT 0 CHECK (total >= 0),
  cash              numeric(18,3) NOT NULL DEFAULT 0 CHECK (cash >= 0),
  card              numeric(18,3) NOT NULL DEFAULT 0 CHECK (card >= 0),
  credit            numeric(18,3) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  rounding          numeric(18,3) NOT NULL DEFAULT 0,
  tendered          numeric(18,3) NOT NULL DEFAULT 0 CHECK (tendered >= 0),
  change_due        numeric(18,3) NOT NULL DEFAULT 0 CHECK (change_due >= 0),
  cost              numeric(18,3) NOT NULL DEFAULT 0 CHECK (cost >= 0),
  writedown_release numeric(18,3) NOT NULL DEFAULT 0 CHECK (writedown_release >= 0),
  stock_document_id uuid,
  entry_id          uuid,
  reprints          integer NOT NULL DEFAULT 0 CHECK (reprints >= 0),
  posted_by         uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  posted_at         timestamptz,
  created_by        uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  updated_by        uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version           integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, branch_id, warehouse_id) REFERENCES app.branch_warehouses (company_id, branch_id, warehouse_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, register_id) REFERENCES app.pos_registers (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, shift_id) REFERENCES app.pos_shifts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, customer_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, sales_rep_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, marketer_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, reservation_id) REFERENCES app.reservations (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, stock_document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((status = 'draft') = (no IS NULL)),
  CHECK ((status = 'draft') = (body IS NOT NULL)),
  CHECK (status = 'draft' OR (year IS NOT NULL AND entry_id IS NOT NULL AND posted_by IS NOT NULL AND posted_at IS NOT NULL)),
  CHECK (status = 'draft' OR cash - rounding + card + credit = total),
  CHECK ((channel = 'pos') = (register_id IS NOT NULL AND shift_id IS NOT NULL)),
  CHECK (channel = 'office' OR status = 'posted'),
  CHECK (credit = 0 OR (customer_id IS NOT NULL AND due_date IS NOT NULL)),
  CHECK (tendered - change_due = cash),
  CHECK (due_date IS NULL OR due_date >= doc_date)
);
CREATE UNIQUE INDEX sales_invoices_number_key ON app.sales_invoices (company_id, branch_id, year, no) WHERE no IS NOT NULL;
CREATE INDEX sales_invoices_list_idx ON app.sales_invoices (company_id, id DESC);
CREATE INDEX sales_invoices_branch_idx ON app.sales_invoices (company_id, branch_id, warehouse_id);
CREATE INDEX sales_invoices_register_idx ON app.sales_invoices (company_id, register_id) WHERE register_id IS NOT NULL;
CREATE INDEX sales_invoices_shift_idx ON app.sales_invoices (company_id, shift_id) WHERE shift_id IS NOT NULL;
CREATE INDEX sales_invoices_customer_idx ON app.sales_invoices (company_id, customer_id, id DESC) WHERE customer_id IS NOT NULL;
CREATE INDEX sales_invoices_rep_idx ON app.sales_invoices (company_id, sales_rep_id) WHERE sales_rep_id IS NOT NULL;
CREATE INDEX sales_invoices_marketer_idx ON app.sales_invoices (company_id, marketer_id) WHERE marketer_id IS NOT NULL;
CREATE UNIQUE INDEX sales_invoices_reservation_key ON app.sales_invoices (company_id, reservation_id) WHERE reservation_id IS NOT NULL;
CREATE INDEX sales_invoices_stock_idx ON app.sales_invoices (company_id, stock_document_id) WHERE stock_document_id IS NOT NULL;
CREATE INDEX sales_invoices_entry_idx ON app.sales_invoices (company_id, entry_id) WHERE entry_id IS NOT NULL;
CREATE INDEX sales_invoices_posted_by_idx ON app.sales_invoices (posted_by);
CREATE INDEX sales_invoices_created_by_idx ON app.sales_invoices (created_by);
CREATE INDEX sales_invoices_updated_by_idx ON app.sales_invoices (updated_by);

-- المرحَّلة مختومة (O4): لا يتغير منها إلا عدّاد إعادة الطباعة. المندوب يُجمَّد عند الترحيل (P17).
CREATE FUNCTION app_private.guard_sales_invoice() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'posted invoice' USING ERRCODE = 'QDSTA', DETAIL = 'INVOICE_POSTED';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'posted' AND (to_jsonb(NEW) - '{reprints,version,updated_at,updated_by}'::text[]) IS DISTINCT FROM (to_jsonb(OLD) - '{reprints,version,updated_at,updated_by}'::text[]) THEN
    RAISE EXCEPTION 'posted invoice' USING ERRCODE = 'QDSTA', DETAIL = 'INVOICE_POSTED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.sales_invoices FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.sales_invoices FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'channel', 'created_by', 'created_at');
CREATE TRIGGER t30_sealed BEFORE UPDATE OR DELETE ON app.sales_invoices FOR EACH ROW EXECUTE FUNCTION app_private.guard_sales_invoice();

-- السطر يُدرج مع الترحيل وحده (السطر الواحد = متغير بوحدته؛ base_qty بالوحدة الأساسية للمخزون).
CREATE TABLE app.sales_invoice_lines (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  invoice_id   uuid NOT NULL,
  line_no      smallint NOT NULL CHECK (line_no > 0),
  variant_id   uuid NOT NULL,
  unit         text NOT NULL CHECK (char_length(unit) BETWEEN 1 AND 40),
  factor       numeric(18,6) NOT NULL CHECK (factor > 0),
  qty          numeric(14,3) NOT NULL CHECK (qty > 0),
  base_qty     numeric(14,3) NOT NULL CHECK (base_qty > 0),
  price        numeric(18,3) NOT NULL CHECK (price >= 0),
  source       text NOT NULL CHECK (source ~ '^[a-z_]{1,20}$'),
  list_id      uuid,
  discount_pct numeric(6,3) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  gross        numeric(18,3) NOT NULL CHECK (gross >= 0),
  net          numeric(18,3) NOT NULL CHECK (net >= 0 AND net <= gross),
  cost         numeric(18,3) NOT NULL DEFAULT 0 CHECK (cost >= 0),
  stock        jsonb,
  PRIMARY KEY (company_id, invoice_id, line_no),
  FOREIGN KEY (company_id, invoice_id) REFERENCES app.sales_invoices (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, list_id) REFERENCES app.price_lists (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX sales_invoice_lines_variant_idx ON app.sales_invoice_lines (company_id, variant_id);
CREATE INDEX sales_invoice_lines_list_idx ON app.sales_invoice_lines (company_id, list_id) WHERE list_id IS NOT NULL;
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.sales_invoice_lines FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.sales_invoice_lines FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

-- أرجل الدفع (P6): نقد بخزينة الدرج، بطاقة بخزينة terminal، آجل على ذمة الزبون بلا خزينة.
CREATE TABLE app.sales_invoice_payments (
  company_id  uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  invoice_id  uuid NOT NULL,
  method      text NOT NULL CHECK (method IN ('cash', 'card', 'credit')),
  amount      numeric(18,3) NOT NULL CHECK (amount > 0),
  treasury_id uuid,
  PRIMARY KEY (company_id, invoice_id, method),
  CHECK ((method = 'credit') = (treasury_id IS NULL)),
  FOREIGN KEY (company_id, invoice_id) REFERENCES app.sales_invoices (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX sales_invoice_payments_treasury_idx ON app.sales_invoice_payments (company_id, treasury_id) WHERE treasury_id IS NOT NULL;
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.sales_invoice_payments FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.sales_invoice_payments FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

-- 4. مندوب الزبون بالتاريخ (P16، O6): [من، إلى) والنهاية الفارغة مفتوحة. التداخل للزبون نفسه يُرفض بقفل الطرف
-- (بديل قيد الاستبعاد: btree_gist غير متاح في القاعدة؛ رفض صريح بسبب مسمّى REP_OVERLAP بعد قفل صف الزبون).
CREATE TABLE app.party_rep_assignments (
  company_id  uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id          uuid NOT NULL,
  customer_id uuid NOT NULL,
  rep_id      uuid NOT NULL,
  valid_from  date NOT NULL,
  valid_to    date,
  created_by  uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version     integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK (valid_to IS NULL OR valid_to > valid_from),
  CHECK (customer_id <> rep_id),
  FOREIGN KEY (company_id, customer_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, rep_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX party_rep_assignments_customer_idx ON app.party_rep_assignments (company_id, customer_id, valid_from);
CREATE INDEX party_rep_assignments_rep_idx ON app.party_rep_assignments (company_id, rep_id);
CREATE INDEX party_rep_assignments_created_by_idx ON app.party_rep_assignments (created_by);

CREATE FUNCTION app_private.guard_rep_assignment() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM 1 FROM app.parties p WHERE p.company_id = NEW.company_id AND p.id = NEW.customer_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM app.party_rep_assignments a WHERE a.company_id = NEW.company_id AND a.customer_id = NEW.customer_id AND a.id <> NEW.id
       AND a.valid_from < coalesce(NEW.valid_to, 'infinity'::date) AND NEW.valid_from < coalesce(a.valid_to, 'infinity'::date)) THEN
    RAISE EXCEPTION 'rep periods overlap' USING ERRCODE = 'QDSTA', DETAIL = 'REP_OVERLAP';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.party_rep_assignments FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.party_rep_assignments FOR EACH ROW
  EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'customer_id', 'rep_id', 'valid_from', 'created_by', 'created_at');
CREATE TRIGGER t30_overlap BEFORE INSERT OR UPDATE ON app.party_rep_assignments FOR EACH ROW EXECUTE FUNCTION app_private.guard_rep_assignment();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.party_rep_assignments FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

-- مندوب الزبون في تاريخ.
CREATE FUNCTION app_private.rep_on(p_customer uuid, p_date date) RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT a.rep_id FROM app.party_rep_assignments a WHERE a.company_id = app.company_id() AND a.customer_id = p_customer
    AND a.valid_from <= p_date AND (a.valid_to IS NULL OR a.valid_to > p_date) ORDER BY a.valid_from DESC LIMIT 1
$$;

-- 5. أحداث نقطة البيع بلا مال (P18، P19): فتح الدرج بلا بيع وإعادة طباعة الإيصال، تُعدّ في Z.
CREATE TABLE app.pos_events (
  company_id  uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id          uuid NOT NULL,
  shift_id    uuid NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('drawer_open', 'reprint')),
  invoice_id  uuid,
  copy_no     integer CHECK (copy_no >= 2),
  reason      text CHECK (reason = btrim(reason) AND char_length(reason) BETWEEN 1 AND 300),
  approval_id uuid,
  created_by  uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK ((kind = 'reprint') = (invoice_id IS NOT NULL AND copy_no IS NOT NULL)),
  CHECK (kind = 'reprint' OR reason IS NOT NULL),
  FOREIGN KEY (company_id, shift_id) REFERENCES app.pos_shifts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, invoice_id) REFERENCES app.sales_invoices (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, approval_id) REFERENCES app.pos_approval_tokens (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX pos_events_shift_idx ON app.pos_events (company_id, shift_id, kind);
CREATE INDEX pos_events_invoice_idx ON app.pos_events (company_id, invoice_id) WHERE invoice_id IS NOT NULL;
CREATE INDEX pos_events_approval_idx ON app.pos_events (company_id, approval_id) WHERE approval_id IS NOT NULL;
CREATE INDEX pos_events_created_by_idx ON app.pos_events (created_by);
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.pos_events FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.pos_events FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sales_invoices', 'sales_invoice_lines', 'sales_invoice_payments', 'party_rep_assignments', 'pos_events'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- 6. الصلاحيات (P30) ----------------------------------------------------------------------------------------------
ALTER TABLE app.permissions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.permissions (key, finest_scope, by_activity, kind, risk, owner_only, when_read_only, when_suspended) VALUES
  ('sales.view', 'branch', false, 'read', 'normal', false, true, false),
  ('sales.create', 'branch', true, 'write', 'normal', false, false, false),
  ('sales.post', 'branch', true, 'write', 'high', false, false, false),
  ('sales.set_rep', 'branch', true, 'write', 'normal', false, false, false),
  ('sales.credit_override', 'branch', true, 'write', 'high', false, false, false),
  ('parties.assign_rep', 'branch', false, 'write', 'normal', false, false, false); -- الزبون للشركة كلها: يُمنح بالفرع (كقالب مدير الفرع) ويُفحص بأي نطاق
INSERT INTO app.role_permissions (role_id, permission_key)
SELECT r.id::uuid, k FROM (VALUES
  ('00000000-0000-7000-9000-000000000001', '{sales.view,sales.create,sales.post,sales.set_rep,sales.credit_override,parties.assign_rep}'::text[]),
  ('00000000-0000-7000-9000-000000000002', '{sales.view,sales.create,sales.post,sales.set_rep,sales.credit_override,parties.assign_rep}'),
  ('00000000-0000-7000-9000-000000000003', '{sales.view,sales.create,sales.post,sales.set_rep,sales.credit_override,parties.assign_rep}'),
  ('00000000-0000-7000-9000-000000000004', '{sales.view,sales.post}')
) AS r (id, keys), unnest(r.keys) k;
ALTER TABLE app.role_permissions FORCE ROW LEVEL SECURITY;
ALTER TABLE app.permissions FORCE ROW LEVEL SECURITY;

-- 7. الإيصال في outbox بمرجع الفاتورة فقط (P20)؛ لا مرسل في R6-6.
ALTER TABLE app.outbox_topics NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.outbox_topics (topic, on_unknown, max_attempts) VALUES ('sales.receipt', 'review', 1);
ALTER TABLE app.outbox_topics FORCE ROW LEVEL SECURITY;

-- 8. خريطة كيانات التدقيق لأفعال R6-6 ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.entity_of(p_action text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE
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
