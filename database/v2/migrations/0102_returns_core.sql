-- R6-7 المرتجع والاستبدال والفحص (1/4): مستند مرتجع البيع وسطوره وأرجل رده، وسياسة المهلة، وسجل الفحص،
-- وقابلية الإرجاع على الفئة والصنف وسطر الفاتورة، ومخزن الفحص التلقائي لكل فرع، ورجل «رصيد الزبون» على الفاتورة،
-- والمفاتيح والسياسات الجديدة (R6-07-PLAN R1، R10، R13، R14، R16، R21، R23، R24؛ وضوابط المالك 2 و3).
SET LOCAL ROLE qayd_owner;

-- 1. نوع المستند: مرتجع مبيعات SR بعدّاد لكل فرع وسنة (R1) -----------------------------------------------------
ALTER TABLE app.document_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.document_types (doc_type, prefix, name) VALUES ('sales_return', 'SR', 'مرتجع مبيعات');
ALTER TABLE app.document_types FORCE ROW LEVEL SECURITY;

-- 2. قابلية الإرجاع (R13 + ضابط المالك 3): الفئة افتراضها نعم، والصنف يرث (NULL) أو يستثني نفسه (true/false).
--    الحكم النهائي = علم الصنف إن حُدِّد، وإلا «لا» إن كانت فئته أو أي فئة فوقها «لا»، وإلا «نعم».
--    ويُنسخ إلى سطر الفاتورة لحظة البيع، والفواتير السابقة «نعم» (افتراض العمود).
ALTER TABLE app.categories ADD COLUMN returnable boolean NOT NULL DEFAULT true;
ALTER TABLE app.products ADD COLUMN returnable boolean;
ALTER TABLE app.sales_invoice_lines ADD COLUMN returnable boolean NOT NULL DEFAULT true;

CREATE FUNCTION app_private.variant_returnable(p_variant uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  WITH RECURSIVE pr AS (
    SELECT p.returnable, p.category_id FROM app.product_variants v JOIN app.products p ON p.company_id = v.company_id AND p.id = v.product_id
    WHERE v.company_id = app.company_id() AND v.id = p_variant
  ), up (id, parent_id, returnable, depth) AS (
    SELECT c.id, c.parent_id, c.returnable, 1 FROM app.categories c, pr WHERE c.company_id = app.company_id() AND c.id = pr.category_id
    UNION ALL
    SELECT c.id, c.parent_id, c.returnable, up.depth + 1 FROM app.categories c JOIN up ON c.company_id = app.company_id() AND c.id = up.parent_id WHERE up.depth < 10
  )
  SELECT coalesce((SELECT pr.returnable FROM pr), NOT EXISTS (SELECT 1 FROM up WHERE NOT up.returnable))
$$;

-- 3. رجل «رصيد الزبون» على الفاتورة (R10، O1) والاستبدال (R22) ----------------------------------------------------
ALTER TABLE app.sales_invoices ADD COLUMN store_credit numeric(18,3) NOT NULL DEFAULT 0 CHECK (store_credit >= 0);
ALTER TABLE app.sales_invoices ADD COLUMN exchange_id uuid;
DO $$
DECLARE k text;
BEGIN
  FOR k IN SELECT c.conname FROM pg_constraint c WHERE c.conrelid = 'app.sales_invoices'::regclass AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%rounding%' AND pg_get_constraintdef(c.oid) LIKE '%credit%' LOOP
    EXECUTE format('ALTER TABLE app.sales_invoices DROP CONSTRAINT %I', k);
  END LOOP;
  FOR k IN SELECT c.conname FROM pg_constraint c WHERE c.conrelid = 'app.sales_invoice_payments'::regclass AND c.contype = 'c'
    AND (pg_get_constraintdef(c.oid) LIKE '%method%') LOOP
    EXECUTE format('ALTER TABLE app.sales_invoice_payments DROP CONSTRAINT %I', k);
  END LOOP;
END $$;
ALTER TABLE app.sales_invoices ADD CONSTRAINT sales_invoices_legs_check CHECK (status = 'draft' OR cash - rounding + card + credit + store_credit = total);
ALTER TABLE app.sales_invoices ADD CONSTRAINT sales_invoices_store_credit_customer_check CHECK (store_credit = 0 OR customer_id IS NOT NULL);
ALTER TABLE app.sales_invoice_payments ADD CONSTRAINT sales_invoice_payments_method_check CHECK (method IN ('cash', 'card', 'credit', 'store_credit'));
ALTER TABLE app.sales_invoice_payments ADD CONSTRAINT sales_invoice_payments_treasury_check CHECK ((method IN ('credit', 'store_credit')) = (treasury_id IS NULL));
CREATE UNIQUE INDEX sales_invoices_exchange_key ON app.sales_invoices (company_id, exchange_id) WHERE exchange_id IS NOT NULL;

-- 4. مستند المرتجع (R1): الكاشير والمكتب جدول واحد وتسلسل SR واحد لكل فرع وسنة. الفرع = فرع الاستلام (ضابط المالك 2):
--    منه مخزن الفحص والدرج، فيبقى قيد كل فرع متوازناً بذاته. warehouse_id: المخزن البيعي الذي يعود إليه السليم بعد الفحص.
--    المال: total = المردود الدقيق (بعد الخصمين)؛ cash النقد المدفوع فعلاً بعد التقريب؛ rounding = cash − الجزء النقدي الدقيق؛
--    credit تخفيض ذمة الفاتورة نفسها؛ store_credit رصيد للزبون (بند دائن مفتوح).
CREATE TABLE app.sales_returns (
  company_id        uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id                uuid NOT NULL,
  channel           text NOT NULL CHECK (channel IN ('pos', 'office')),
  status            text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted')),
  branch_id         uuid NOT NULL,
  warehouse_id      uuid NOT NULL,
  quarantine_id     uuid,
  register_id       uuid,
  shift_id          uuid,
  invoice_id        uuid,
  customer_id       uuid,
  sales_rep_id      uuid,
  marketer_id       uuid,
  exchange_id       uuid,
  doc_date          date NOT NULL,
  year              smallint CHECK (year BETWEEN 2000 AND 2199),
  no                bigint CHECK (no > 0),
  body              jsonb,
  note              text CHECK (note = btrim(note) AND char_length(note) BETWEEN 1 AND 500),
  late              boolean NOT NULL DEFAULT false,
  gross             numeric(18,3) NOT NULL DEFAULT 0 CHECK (gross >= 0),
  discount          numeric(18,3) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  total             numeric(18,3) NOT NULL DEFAULT 0 CHECK (total >= 0),
  cash              numeric(18,3) NOT NULL DEFAULT 0 CHECK (cash >= 0),
  rounding          numeric(18,3) NOT NULL DEFAULT 0,
  credit            numeric(18,3) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  store_credit      numeric(18,3) NOT NULL DEFAULT 0 CHECK (store_credit >= 0),
  cost              numeric(18,3) NOT NULL DEFAULT 0 CHECK (cost >= 0),
  reinstate         numeric(18,3) NOT NULL DEFAULT 0 CHECK (reinstate >= 0),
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
  FOREIGN KEY (company_id, quarantine_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, register_id) REFERENCES app.pos_registers (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, shift_id) REFERENCES app.pos_shifts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, invoice_id) REFERENCES app.sales_invoices (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, customer_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, sales_rep_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, marketer_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, stock_document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, entry_id) REFERENCES app.journal_entries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((status = 'draft') = (no IS NULL)),
  CHECK ((status = 'draft') = (body IS NOT NULL)),
  CHECK (status = 'draft' OR (year IS NOT NULL AND entry_id IS NOT NULL AND quarantine_id IS NOT NULL AND posted_by IS NOT NULL AND posted_at IS NOT NULL)),
  CHECK (status = 'draft' OR (cash - rounding + credit + store_credit = total AND total > 0)),
  CHECK ((channel = 'pos') = (register_id IS NOT NULL AND shift_id IS NOT NULL)),
  CHECK (channel = 'office' OR status = 'posted'),
  CHECK (store_credit = 0 OR customer_id IS NOT NULL),
  CHECK (credit = 0 OR invoice_id IS NOT NULL),
  -- المرتجع بلا فاتورة (R11): زبون لازم، والرد رصيد فقط
  CHECK (invoice_id IS NOT NULL OR (customer_id IS NOT NULL AND cash = 0 AND credit = 0)),
  CHECK (exchange_id IS NULL OR channel = 'pos')
);
CREATE UNIQUE INDEX sales_returns_number_key ON app.sales_returns (company_id, branch_id, year, no) WHERE no IS NOT NULL;
CREATE UNIQUE INDEX sales_returns_exchange_key ON app.sales_returns (company_id, exchange_id) WHERE exchange_id IS NOT NULL;
CREATE INDEX sales_returns_list_idx ON app.sales_returns (company_id, id DESC);
CREATE INDEX sales_returns_branch_idx ON app.sales_returns (company_id, branch_id, warehouse_id);
CREATE INDEX sales_returns_quarantine_idx ON app.sales_returns (company_id, quarantine_id) WHERE quarantine_id IS NOT NULL;
CREATE INDEX sales_returns_register_idx ON app.sales_returns (company_id, register_id) WHERE register_id IS NOT NULL;
CREATE INDEX sales_returns_shift_idx ON app.sales_returns (company_id, shift_id) WHERE shift_id IS NOT NULL;
CREATE INDEX sales_returns_invoice_idx ON app.sales_returns (company_id, invoice_id) WHERE invoice_id IS NOT NULL;
CREATE INDEX sales_returns_customer_idx ON app.sales_returns (company_id, customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX sales_returns_rep_idx ON app.sales_returns (company_id, sales_rep_id) WHERE sales_rep_id IS NOT NULL;
CREATE INDEX sales_returns_marketer_idx ON app.sales_returns (company_id, marketer_id) WHERE marketer_id IS NOT NULL;
CREATE INDEX sales_returns_stock_idx ON app.sales_returns (company_id, stock_document_id) WHERE stock_document_id IS NOT NULL;
CREATE INDEX sales_returns_entry_idx ON app.sales_returns (company_id, entry_id) WHERE entry_id IS NOT NULL;
CREATE INDEX sales_returns_posted_by_idx ON app.sales_returns (posted_by);
CREATE INDEX sales_returns_created_by_idx ON app.sales_returns (created_by);
CREATE INDEX sales_returns_updated_by_idx ON app.sales_returns (updated_by);

-- المرحَّل مختوم: لا يتغير منه إلا عدّاد إعادة الطباعة.
CREATE FUNCTION app_private.guard_sales_return() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'posted return' USING ERRCODE = 'QDSTA', DETAIL = 'RETURN_POSTED';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'posted' AND (to_jsonb(NEW) - '{reprints,version,updated_at,updated_by}'::text[]) IS DISTINCT FROM (to_jsonb(OLD) - '{reprints,version,updated_at,updated_by}'::text[]) THEN
    RAISE EXCEPTION 'posted return' USING ERRCODE = 'QDSTA', DETAIL = 'RETURN_POSTED';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.sales_returns FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.sales_returns FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'channel', 'created_by', 'created_at');
CREATE TRIGGER t30_sealed BEFORE UPDATE OR DELETE ON app.sales_returns FOR EACH ROW EXECUTE FUNCTION app_private.guard_sales_return();

-- سطر المرتجع مربوط بسطر الفاتورة (R1) إلا بلا فاتورة؛ يُدرج مع الترحيل وحده. الكمية بوحدة سطر الفاتورة، وbase_qty بالأساسية.
-- line_discount: خصم السطر المردود؛ invoice_discount_share: نصيبه من خصم رأس الفاتورة (R5)؛ net = gross − الخصمان.
CREATE TABLE app.sales_return_lines (
  company_id             uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  return_id              uuid NOT NULL,
  line_no                smallint NOT NULL CHECK (line_no > 0),
  invoice_id             uuid,
  invoice_line_no        smallint,
  variant_id             uuid NOT NULL,
  unit                   text NOT NULL CHECK (char_length(unit) BETWEEN 1 AND 40),
  factor                 numeric(18,6) NOT NULL CHECK (factor > 0),
  qty                    numeric(14,3) NOT NULL CHECK (qty > 0),
  base_qty               numeric(14,3) NOT NULL CHECK (base_qty > 0),
  price                  numeric(18,3) NOT NULL CHECK (price >= 0),
  price_source           text NOT NULL CHECK (price_source ~ '^[a-z0-9_]{1,20}$'), -- min90 (أقل سعر في 90 يوماً) فيه أرقام
  gross                  numeric(18,3) NOT NULL CHECK (gross >= 0),
  line_discount          numeric(18,3) NOT NULL DEFAULT 0 CHECK (line_discount >= 0),
  invoice_discount_share numeric(18,3) NOT NULL DEFAULT 0 CHECK (invoice_discount_share >= 0),
  net                    numeric(18,3) NOT NULL CHECK (net >= 0),
  cost                   numeric(18,3) NOT NULL DEFAULT 0 CHECK (cost >= 0),
  reinstate              numeric(18,3) NOT NULL DEFAULT 0 CHECK (reinstate >= 0),
  returnable             boolean NOT NULL,
  stock                  jsonb,
  PRIMARY KEY (company_id, return_id, line_no),
  CHECK ((invoice_id IS NULL) = (invoice_line_no IS NULL)),
  CHECK (net = gross - line_discount - invoice_discount_share),
  FOREIGN KEY (company_id, return_id) REFERENCES app.sales_returns (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, invoice_id, invoice_line_no) REFERENCES app.sales_invoice_lines (company_id, invoice_id, line_no) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX sales_return_lines_invoice_idx ON app.sales_return_lines (company_id, invoice_id, invoice_line_no) WHERE invoice_id IS NOT NULL;
CREATE INDEX sales_return_lines_variant_idx ON app.sales_return_lines (company_id, variant_id);
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.sales_return_lines FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.sales_return_lines FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

-- أرجل الرد (R8): نقد بخزينة (درج الوردية أو خزينة المكتب)، تخفيض ذمة الفاتورة، رصيد للزبون.
CREATE TABLE app.sales_return_refunds (
  company_id  uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  return_id   uuid NOT NULL,
  method      text NOT NULL CHECK (method IN ('cash', 'credit', 'store_credit')),
  amount      numeric(18,3) NOT NULL CHECK (amount > 0),
  treasury_id uuid,
  PRIMARY KEY (company_id, return_id, method),
  CHECK ((method = 'cash') = (treasury_id IS NOT NULL)),
  FOREIGN KEY (company_id, return_id) REFERENCES app.sales_returns (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX sales_return_refunds_treasury_idx ON app.sales_return_refunds (company_id, treasury_id) WHERE treasury_id IS NOT NULL;
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.sales_return_refunds FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.sales_return_refunds FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

-- 5. سياسة المرتجع لكل شركة (R14): صف واحد؛ غيابه = 14 يوماً، ومهلة الاستبدال الفارغة = مهلة المرتجع.
CREATE TABLE app.return_policies (
  company_id    uuid NOT NULL PRIMARY KEY REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  return_days   smallint NOT NULL DEFAULT 14 CHECK (return_days >= 0 AND return_days <= 365),
  exchange_days smallint CHECK (exchange_days IS NULL OR (exchange_days >= 0 AND exchange_days <= 365)),
  version       integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.return_policies FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.return_policies FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'created_at');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.return_policies FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

CREATE FUNCTION app_private.return_policy(OUT return_days smallint, OUT exchange_days smallint, OUT version integer)
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce(max(p.return_days), 14)::smallint, coalesce(max(p.exchange_days), max(p.return_days), 14)::smallint, coalesce(max(p.version), 0)
  FROM app.return_policies p WHERE p.company_id = app.company_id()
$$;

-- 6. سجل الفحص (R21): قرار بكمية لكل سطر مرتجع، من مخزن الفحص. sound: يعود للمخزن البيعي؛ discounted: تخفيض ثم يعود؛ scrap: هالك.
CREATE TABLE app.return_inspections (
  company_id        uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id                uuid NOT NULL,
  return_id         uuid NOT NULL,
  line_no           smallint NOT NULL,
  base_qty          numeric(14,3) NOT NULL CHECK (base_qty > 0),
  decision          text NOT NULL CHECK (decision IN ('sound', 'discounted', 'scrap')),
  writedown         numeric(18,3) NOT NULL DEFAULT 0 CHECK (writedown >= 0),
  reason            text CHECK (reason = btrim(reason) AND char_length(reason) BETWEEN 3 AND 300),
  warehouse_id      uuid NOT NULL,
  stock_document_id uuid NOT NULL,
  created_by        uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  operation_id      uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK ((decision = 'discounted') = (writedown > 0)),
  CHECK (decision = 'sound' OR reason IS NOT NULL),
  FOREIGN KEY (company_id, return_id, line_no) REFERENCES app.sales_return_lines (company_id, return_id, line_no) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, stock_document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX return_inspections_line_idx ON app.return_inspections (company_id, return_id, line_no);
CREATE INDEX return_inspections_warehouse_idx ON app.return_inspections (company_id, warehouse_id);
CREATE INDEX return_inspections_stock_idx ON app.return_inspections (company_id, stock_document_id);
CREATE INDEX return_inspections_created_by_idx ON app.return_inspections (created_by);
CREATE TRIGGER t40_no_update BEFORE UPDATE ON app.return_inspections FOR EACH ROW EXECUTE FUNCTION app_private.forbid_update();
CREATE TRIGGER t40_keep BEFORE DELETE ON app.return_inspections FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sales_returns', 'sales_return_lines', 'sales_return_refunds', 'return_policies', 'return_inspections'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant ON app.%I FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()))', t);
  END LOOP;
END $$;

-- 7. مخزن الفحص لكل فرع يُنشأ تلقائياً عند الحاجة (R16، كمخزن الطريق في 0069): غير بيعي بنوعه quarantine،
--    فلا يُربط بالفرع للبيع ولا يُحجز منه. قفل صف الفرع يمنع إنشاء اثنين بالتزامن؛ وأكثر من واحد ⇒ رفض.
CREATE FUNCTION app_private.branch_quarantine(c uuid, b uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  n integer;
  w uuid;
BEGIN
  SELECT count(*), min(x.id::text)::uuid INTO n, w
  FROM app.warehouses x WHERE x.company_id = c AND x.home_branch_id = b AND x.kind = 'quarantine' AND x.status = 'active';
  IF n = 0 THEN
    PERFORM 1 FROM app.branches x WHERE x.company_id = c AND x.id = b FOR UPDATE;
    SELECT count(*), min(x.id::text)::uuid INTO n, w
    FROM app.warehouses x WHERE x.company_id = c AND x.home_branch_id = b AND x.kind = 'quarantine' AND x.status = 'active';
    IF n = 0 THEN
      w := app_private.new_id();
      INSERT INTO app.warehouses (id, company_id, home_branch_id, name, kind) VALUES (w, c, b, 'الفحص', 'quarantine');
      PERFORM app_private.record_company_event(c, app.user_id(), 'warehouse_created', w);
      RETURN w;
    END IF;
  END IF;
  IF n <> 1 THEN
    PERFORM app_private.invalid('quarantine');
  END IF;
  RETURN w;
END $$;

-- 8. تخفيض المخزون (R18، R20): عكس تحرير البيع عند المرتجع يزيد صافي التخفيض على مخزن الفحص (return_reinstate)،
--    وخروج السليم من الفحص ينقل نصيبه من الصافي إلى المخزن البيعي صفاً بصف (move_out ثم move_in) بلا أثر في الأستاذ.
ALTER TABLE app.inventory_writedowns DROP CONSTRAINT inventory_writedowns_kind_check;
ALTER TABLE app.inventory_writedowns ADD CONSTRAINT inventory_writedowns_kind_check
  CHECK (kind IN ('writedown', 'reversal', 'sale_release', 'return_reinstate', 'move_out', 'move_in'));

CREATE FUNCTION app_private.writedown_net(p_wh uuid, p_variant uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce(sum(CASE WHEN w.kind IN ('writedown', 'return_reinstate', 'move_in') THEN w.amount ELSE -w.amount END), 0)
  FROM app.inventory_writedowns w WHERE w.company_id = app.company_id() AND w.warehouse_id = p_wh AND w.variant_id = p_variant
$$;

-- 9. التخصيص بنوع «مرتجع» (تخفيض ذمة الفاتورة برجل المرتجع، R8) و«رصيد» (استهلاك رصيد الزبون في البيع، R10) -------
ALTER TABLE app.allocations DROP CONSTRAINT allocations_kind_check;
ALTER TABLE app.allocations ADD CONSTRAINT allocations_kind_check CHECK (kind IN ('payment', 'reversal', 'write_off', 'unreconcile', 'return', 'store_credit'));

-- 10. السياسات الجديدة (R24): return_late، return_non_returnable، refund_card_as_cash (return_without_invoice قائمة منذ 0095).
--     القالب: المدير والمالك مسموح؛ الكاشير يحتاج موافقة للمتأخر ورد البطاقة نقداً وبلا فاتورة، ورفض لغير القابل للإرجاع.
CREATE OR REPLACE FUNCTION app_private.pos_actions() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT '{line_discount,invoice_discount,manual_price,below_cost,void_cart,open_drawer,reprint,close_difference,cash_move,credit_over_limit,return_without_invoice,return_late,return_non_returnable,refund_card_as_cash}'::text[]
$$;

CREATE OR REPLACE FUNCTION app_private.pos_policy_default(p_role_key text, p_action text, OUT mode text, OUT cap numeric)
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE WHEN p_role_key IN ('owner', 'company_manager', 'branch_manager') THEN 'allow'
    WHEN p_role_key = 'cashier' AND p_action IN ('void_cart', 'reprint') THEN 'allow'
    WHEN p_role_key = 'cashier' AND p_action = 'cash_move' THEN 'cap'
    WHEN p_role_key = 'cashier' AND p_action = 'return_non_returnable' THEN 'deny'
    ELSE 'approval' END,
    CASE WHEN p_role_key = 'cashier' AND p_action = 'cash_move' THEN 500.000 END
$$;

-- القيود CHECK على العمودين تستدعي الدالة نفسها؛ إعادة إضافتها تتحقق من الصفوف القائمة بالقائمة الجديدة.
ALTER TABLE app.pos_action_policies DROP CONSTRAINT pos_action_policies_action_check;
ALTER TABLE app.pos_action_policies ADD CONSTRAINT pos_action_policies_action_check CHECK (action = ANY (app_private.pos_actions()));
ALTER TABLE app.pos_approval_tokens DROP CONSTRAINT pos_approval_tokens_action_check;
ALTER TABLE app.pos_approval_tokens ADD CONSTRAINT pos_approval_tokens_action_check CHECK (action = ANY (app_private.pos_actions() || '{opening_difference}'::text[]));

-- 11. الصلاحيات (R23) ------------------------------------------------------------------------------------------
ALTER TABLE app.permissions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.permissions (key, finest_scope, by_activity, kind, risk, owner_only, when_read_only, when_suspended) VALUES
  ('sales.return', 'branch', true, 'write', 'high', false, false, false),
  ('returns.inspect', 'warehouse', false, 'write', 'high', false, false, false), -- بنطاق المخزن (مخزن الفحص) لتُمنح لأمين المخزن
  ('returns.settings', 'company', false, 'write', 'normal', false, false, false);
INSERT INTO app.role_permissions (role_id, permission_key)
SELECT r.id::uuid, k FROM (VALUES
  ('00000000-0000-7000-9000-000000000001', '{sales.return,returns.inspect,returns.settings}'::text[]),
  ('00000000-0000-7000-9000-000000000002', '{sales.return,returns.inspect,returns.settings}'),
  ('00000000-0000-7000-9000-000000000003', '{sales.return,returns.inspect}'), -- returns.settings بنطاق الشركة (صف سياسة واحد لكل شركة) فلا تُمنح لمدير الفرع
  ('00000000-0000-7000-9000-000000000004', '{sales.return}'),
  ('00000000-0000-7000-9000-000000000006', '{returns.inspect}')
) AS r (id, keys), unnest(r.keys) k;
ALTER TABLE app.role_permissions FORCE ROW LEVEL SECURITY;
ALTER TABLE app.permissions FORCE ROW LEVEL SECURITY;

-- 12. خريطة كيانات التدقيق (نسخة 0098 + أفعال R6-7) ---------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_private.entity_of(p_action text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT CASE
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
