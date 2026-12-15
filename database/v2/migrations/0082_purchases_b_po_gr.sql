-- R6-4 الجزء ب (B1–B4): أوامر الشراء (PO)، الاستلام (GR)، وزر «من استلام» مع المطابقة الثلاثية وتوزيع فروق السعر والصرف (§11).
SET LOCAL ROLE qayd_owner;

-- 1. أوامر الشراء (B1): مسودة بلا رقم، ثم اعتماد يجمّد السطور ويعطي الرقم، ثم إغلاق بسبب أو تلقائياً عند تمام الاستلام. لا قيد ولا مخزون.
CREATE TABLE app.purchase_orders (
  company_id      uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id              uuid NOT NULL,
  status          text NOT NULL CHECK (status IN ('draft', 'approved', 'closed')),
  branch_id       uuid NOT NULL,
  warehouse_id    uuid NOT NULL,
  supplier_id     uuid,
  doc_date        date NOT NULL,
  expected_date   date,
  currency        text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  rate_basis      text CHECK (rate_basis IN ('official', 'market', 'actual')),
  rate            numeric(20,10) CHECK (rate > 0),
  rate_reference  text CHECK (rate_reference IS NULL OR char_length(rate_reference) <= 120),
  note            text CHECK (note IS NULL OR char_length(note) <= 1000),
  body            jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(body) = 'object' AND pg_column_size(body) <= 262144),
  total_tx        numeric(18,3),
  year            smallint,
  no              bigint,
  approved_by     uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  approved_at     timestamptz,
  closed_by       uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  closed_at       timestamptz,
  close_reason    text CHECK (close_reason IS NULL OR char_length(close_reason) <= 300),
  created_by      uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  updated_by      uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version         integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK ((status = 'draft') = (no IS NULL)),
  CHECK (status = 'draft' OR (supplier_id IS NOT NULL AND total_tx > 0 AND year IS NOT NULL AND approved_at IS NOT NULL)),
  CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, supplier_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX purchase_orders_number_key ON app.purchase_orders (company_id, branch_id, year, no) WHERE no IS NOT NULL;
CREATE INDEX purchase_orders_list_idx ON app.purchase_orders (company_id, id DESC);
CREATE INDEX purchase_orders_branch_idx ON app.purchase_orders (company_id, branch_id);
CREATE INDEX purchase_orders_warehouse_idx ON app.purchase_orders (company_id, warehouse_id);
CREATE INDEX purchase_orders_supplier_idx ON app.purchase_orders (company_id, supplier_id) WHERE supplier_id IS NOT NULL;
CREATE INDEX purchase_orders_approved_by_idx ON app.purchase_orders (approved_by);
CREATE INDEX purchase_orders_closed_by_idx ON app.purchase_orders (closed_by);
CREATE INDEX purchase_orders_created_by_idx ON app.purchase_orders (created_by);
CREATE INDEX purchase_orders_updated_by_idx ON app.purchase_orders (updated_by);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.purchase_orders FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.purchase_orders FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'created_by', 'created_at');
ALTER TABLE app.purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.purchase_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.purchase_orders FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

CREATE TABLE app.purchase_order_lines (
  company_id   uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  order_id     uuid NOT NULL,
  line_no      smallint NOT NULL CHECK (line_no BETWEEN 1 AND 500),
  variant_id   uuid NOT NULL,
  unit_id      uuid,
  factor       numeric(14,3) NOT NULL CHECK (factor > 0),
  qty          numeric(18,3) NOT NULL CHECK (qty > 0),
  received_qty numeric(18,3) NOT NULL DEFAULT 0 CHECK (received_qty >= 0 AND received_qty <= qty),
  price        numeric(18,3) NOT NULL CHECK (price > 0),
  discount     numeric(18,3) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  net_tx       numeric(18,3) NOT NULL CHECK (net_tx >= 0),
  note         text CHECK (note IS NULL OR char_length(note) <= 200),
  PRIMARY KEY (company_id, order_id, line_no),
  FOREIGN KEY (company_id, order_id) REFERENCES app.purchase_orders (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, unit_id) REFERENCES app.variant_units (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX purchase_order_lines_variant_idx ON app.purchase_order_lines (company_id, variant_id);
CREATE INDEX purchase_order_lines_unit_idx ON app.purchase_order_lines (company_id, unit_id) WHERE unit_id IS NOT NULL;
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.purchase_order_lines FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(
  'company_id', 'order_id', 'line_no', 'variant_id', 'unit_id', 'factor', 'qty', 'price', 'discount', 'net_tx', 'note');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.purchase_order_lines FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.purchase_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.purchase_order_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.purchase_order_lines FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- 2. أذون الاستلام (B2): مسودة ثم ترحيل يُدخل المخزون بقيد م مخزون / د grni. يُعكس برمز التحقق ما لم يُفوتر منه شيء.
CREATE TABLE app.purchase_receipts (
  company_id                 uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id                         uuid NOT NULL,
  status                     text NOT NULL CHECK (status IN ('draft', 'posted', 'reversed')),
  branch_id                  uuid NOT NULL,
  warehouse_id               uuid NOT NULL,
  supplier_id                uuid,
  order_id                   uuid,
  doc_date                   date NOT NULL,
  currency                   text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  rate_basis                 text CHECK (rate_basis IN ('official', 'market', 'actual')),
  rate                       numeric(20,10) CHECK (rate > 0),
  rate_reference             text CHECK (rate_reference IS NULL OR char_length(rate_reference) <= 120),
  note                       text CHECK (note IS NULL OR char_length(note) <= 1000),
  body                       jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(body) = 'object' AND pg_column_size(body) <= 262144),
  total_tx                   numeric(18,3),
  total_base                 numeric(18,3),
  year                       smallint,
  no                         bigint,
  stock_document_id          uuid,
  reversal_stock_document_id uuid,
  posted_by                  uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  posted_at                  timestamptz,
  reversed_by                uuid REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  reversed_at                timestamptz,
  reversal_reason            text CHECK (reversal_reason IS NULL OR char_length(reversal_reason) <= 300),
  created_by                 uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  updated_by                 uuid NOT NULL REFERENCES app.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  version                    integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK ((status = 'draft') = (no IS NULL)),
  CHECK (status = 'draft' OR (supplier_id IS NOT NULL AND rate IS NOT NULL AND total_tx > 0 AND total_base IS NOT NULL AND year IS NOT NULL AND stock_document_id IS NOT NULL AND posted_at IS NOT NULL)),
  CHECK ((status = 'reversed') = (reversed_at IS NOT NULL)),
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, supplier_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, order_id) REFERENCES app.purchase_orders (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, stock_document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, reversal_stock_document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX purchase_receipts_number_key ON app.purchase_receipts (company_id, branch_id, year, no) WHERE no IS NOT NULL;
CREATE INDEX purchase_receipts_list_idx ON app.purchase_receipts (company_id, id DESC);
CREATE INDEX purchase_receipts_branch_idx ON app.purchase_receipts (company_id, branch_id);
CREATE INDEX purchase_receipts_warehouse_idx ON app.purchase_receipts (company_id, warehouse_id);
CREATE INDEX purchase_receipts_supplier_idx ON app.purchase_receipts (company_id, supplier_id) WHERE supplier_id IS NOT NULL;
CREATE INDEX purchase_receipts_order_idx ON app.purchase_receipts (company_id, order_id) WHERE order_id IS NOT NULL;
CREATE INDEX purchase_receipts_stock_idx ON app.purchase_receipts (company_id, stock_document_id) WHERE stock_document_id IS NOT NULL;
CREATE INDEX purchase_receipts_rstock_idx ON app.purchase_receipts (company_id, reversal_stock_document_id) WHERE reversal_stock_document_id IS NOT NULL;
CREATE INDEX purchase_receipts_posted_by_idx ON app.purchase_receipts (posted_by);
CREATE INDEX purchase_receipts_reversed_by_idx ON app.purchase_receipts (reversed_by);
CREATE INDEX purchase_receipts_created_by_idx ON app.purchase_receipts (created_by);
CREATE INDEX purchase_receipts_updated_by_idx ON app.purchase_receipts (updated_by);
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.purchase_receipts FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.purchase_receipts FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'created_by', 'created_at');
ALTER TABLE app.purchase_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.purchase_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.purchase_receipts FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

CREATE TABLE app.purchase_receipt_lines (
  company_id    uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  receipt_id    uuid NOT NULL,
  line_no       smallint NOT NULL CHECK (line_no BETWEEN 1 AND 500),
  order_line_no smallint,
  variant_id    uuid NOT NULL,
  unit_id       uuid,
  factor        numeric(14,3) NOT NULL CHECK (factor > 0),
  qty           numeric(18,3) NOT NULL CHECK (qty > 0),
  invoiced_qty  numeric(18,3) NOT NULL DEFAULT 0 CHECK (invoiced_qty >= 0 AND invoiced_qty <= qty),
  price         numeric(18,3) NOT NULL CHECK (price > 0),
  value_base    numeric(18,3) NOT NULL CHECK (value_base >= 0),
  note          text CHECK (note IS NULL OR char_length(note) <= 200),
  PRIMARY KEY (company_id, receipt_id, line_no),
  FOREIGN KEY (company_id, receipt_id) REFERENCES app.purchase_receipts (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, unit_id) REFERENCES app.variant_units (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX purchase_receipt_lines_variant_idx ON app.purchase_receipt_lines (company_id, variant_id);
CREATE INDEX purchase_receipt_lines_unit_idx ON app.purchase_receipt_lines (company_id, unit_id) WHERE unit_id IS NOT NULL;
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.purchase_receipt_lines FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity(
  'company_id', 'receipt_id', 'line_no', 'order_line_no', 'variant_id', 'unit_id', 'factor', 'qty', 'price', 'value_base', 'note');
CREATE TRIGGER t40_keep BEFORE DELETE ON app.purchase_receipt_lines FOR EACH ROW EXECUTE FUNCTION app_private.forbid_delete();
ALTER TABLE app.purchase_receipt_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.purchase_receipt_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.purchase_receipt_lines FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

-- 3. ربط سطر فاتورة الشراء بسطر الاستلام (B3–B4) وفصل مستند تعديل تكلفة الفروق ---------------------
ALTER TABLE app.purchase_invoices NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.purchase_invoices DROP CONSTRAINT purchase_invoices_check1;
ALTER TABLE app.purchase_invoices ADD CONSTRAINT purchase_invoices_check1
  CHECK (status = 'draft' OR (supplier_id IS NOT NULL AND rate IS NOT NULL AND total_tx > 0 AND goods_base IS NOT NULL AND year IS NOT NULL AND posted_at IS NOT NULL));
ALTER TABLE app.purchase_invoices
  ADD COLUMN variance_stock_document_id uuid,
  ADD COLUMN reversal_variance_stock_document_id uuid,
  ADD CONSTRAINT purchase_invoices_vstock_fkey FOREIGN KEY (company_id, variance_stock_document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT purchase_invoices_rvstock_fkey FOREIGN KEY (company_id, reversal_variance_stock_document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX purchase_invoices_vstock_idx ON app.purchase_invoices (company_id, variance_stock_document_id) WHERE variance_stock_document_id IS NOT NULL;
CREATE INDEX purchase_invoices_rvstock_idx ON app.purchase_invoices (company_id, reversal_variance_stock_document_id) WHERE reversal_variance_stock_document_id IS NOT NULL;
ALTER TABLE app.purchase_invoices FORCE ROW LEVEL SECURITY;

ALTER TABLE app.purchase_invoice_lines NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.purchase_invoice_lines
  ADD COLUMN receipt_id uuid,
  ADD COLUMN receipt_line_no smallint,
  ADD COLUMN price_deviation_pct numeric(9,3),
  ADD COLUMN match_override_reason text CHECK (match_override_reason IS NULL OR char_length(match_override_reason) <= 300),
  ADD CHECK ((receipt_id IS NULL) = (receipt_line_no IS NULL)),
  ADD CONSTRAINT purchase_invoice_lines_receipt_fkey FOREIGN KEY (company_id, receipt_id, receipt_line_no)
    REFERENCES app.purchase_receipt_lines (company_id, receipt_id, line_no) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX purchase_invoice_lines_receipt_idx ON app.purchase_invoice_lines (company_id, receipt_id, receipt_line_no) WHERE receipt_id IS NOT NULL;
ALTER TABLE app.purchase_invoice_lines FORCE ROW LEVEL SECURITY;

-- 4. حراس وأدوات أوامر الشراء والاستلام -------------------------------------------------------------
CREATE FUNCTION app_private.guard_po(p_id text, p_version jsonb) RETURNS app.purchase_orders
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.purchase_orders;
BEGIN
  BEGIN
    SELECT * INTO d FROM app.purchase_orders x WHERE x.company_id = app.company_id() AND x.id = p_id::uuid FOR UPDATE;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('order');
  END;
  IF d.id IS NULL OR NOT app_private.can('inventory.receive', NULL, d.warehouse_id) THEN
    PERFORM app_private.require_any('inventory.receive');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_version IS NOT NULL AND (jsonb_typeof(p_version) IS DISTINCT FROM 'number' OR (p_version::text)::numeric <> d.version) THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  RETURN d;
END $$;

CREATE FUNCTION app_private.guard_gr(p_id text, p_version jsonb) RETURNS app.purchase_receipts
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.purchase_receipts;
BEGIN
  BEGIN
    SELECT * INTO d FROM app.purchase_receipts x WHERE x.company_id = app.company_id() AND x.id = p_id::uuid FOR UPDATE;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('receipt');
  END;
  IF d.id IS NULL OR NOT app_private.can('inventory.receive', NULL, d.warehouse_id) THEN
    PERFORM app_private.require_any('inventory.receive');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_version IS NOT NULL AND (jsonb_typeof(p_version) IS DISTINCT FROM 'number' OR (p_version::text)::numeric <> d.version) THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  RETURN d;
END $$;

CREATE FUNCTION app_private.po_lines_parse(p jsonb, p_complete boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  x jsonb;
  res jsonb := '[]';
  i integer := 0;
  q numeric;
  pr numeric;
  dc numeric;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'array' OR jsonb_array_length(p) > 500 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR x IN SELECT jsonb_array_elements(p) LOOP
    i := i + 1;
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - '{variant,unit,qty,price,discount,note}'::text[]) <> '{}'::jsonb
       OR jsonb_typeof(x -> 'variant') IS DISTINCT FROM 'string'
       OR (x ? 'note' AND x -> 'note' <> 'null'::jsonb AND (jsonb_typeof(x -> 'note') <> 'string' OR char_length(x ->> 'note') > 200)) THEN
      PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
    END IF;
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM app.product_variants v JOIN app.products p2 ON p2.company_id = v.company_id AND p2.id = v.product_id
                     WHERE v.company_id = c AND v.id = (x ->> 'variant')::uuid AND p2.kind <> 'service')
         OR (x ->> 'unit' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.variant_units u WHERE u.company_id = c AND u.variant_id = (x ->> 'variant')::uuid AND u.id = (x ->> 'unit')::uuid)) THEN
        PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
      END IF;
    EXCEPTION WHEN invalid_text_representation THEN
      PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
    END;
    q := CASE WHEN x -> 'qty' IS NULL OR x -> 'qty' = 'null'::jsonb THEN NULL ELSE app_private.qty_arg(x -> 'qty', false) END;
    pr := app_private.money_arg(x -> 'price', 'lines');
    dc := coalesce(app_private.money_arg(x -> 'discount', 'lines'), 0);
    IF p_complete AND (q IS NULL OR pr IS NULL OR pr <= 0) THEN
      PERFORM app_private.invalid_why('lines', 'LINE_INCOMPLETE', i);
    END IF;
    IF q IS NOT NULL AND pr IS NOT NULL AND dc > round(q * pr, 3) THEN
      PERFORM app_private.invalid_why('lines', 'DISCOUNT_EXCEEDS', i);
    END IF;
    res := res || jsonb_build_array(jsonb_build_object('variant', (x ->> 'variant')::uuid, 'unit', (x ->> 'unit')::uuid,
      'qty', q, 'price', pr, 'discount', dc, 'note', nullif(btrim(coalesce(x ->> 'note', '')), '')));
  END LOOP;
  RETURN res;
END $$;

-- 5. أوامر أمر الشراء (po.save / po.delete / po.approve / po.close) ---------------------------------
CREATE FUNCTION app_private.do_po_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_orders;
  v_id uuid;
  v_branch uuid;
  v_wh uuid;
  v_sup uuid;
  v_date date;
  v_exp date;
  v_cur text;
  v_base text;
  v_basis text;
  v_rate numeric(20,10);
  v_ref text;
  v_note text;
  v_lines jsonb;
  v_ver integer;
BEGIN
  BEGIN
    v_branch := (p ->> 'branch')::uuid;
    v_wh := (p ->> 'warehouse')::uuid;
    v_sup := (p ->> 'supplier')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('branch');
  END;
  IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = v_branch AND b.status = 'active') THEN
    PERFORM app_private.invalid('branch');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND w.id = v_wh AND w.status = 'active') THEN
    PERFORM app_private.invalid('warehouse');
  END IF;
  PERFORM app_private.require('inventory.receive', v_branch, v_wh);
  IF v_sup IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.party_roles r WHERE r.company_id = c AND r.party_id = v_sup AND r.role = 'supplier' AND r.status = 'active') THEN
    PERFORM app_private.invalid('supplier');
  END IF;
  v_date := app_private.date_arg(p ->> 'date', 'date');
  IF p ? 'expected_date' AND p ->> 'expected_date' IS NOT NULL THEN
    v_exp := app_private.date_arg(p ->> 'expected_date', 'expected_date');
  END IF;
  SELECT x.base_currency INTO v_base FROM app.companies x WHERE x.id = c;
  v_cur := coalesce(p ->> 'currency', v_base);
  IF v_cur !~ '^[A-Z]{3}$' THEN PERFORM app_private.invalid('currency'); END IF;
  v_basis := CASE WHEN v_cur = v_base THEN NULL ELSE coalesce(p ->> 'rate_basis', 'market') END;
  IF v_basis IS NOT NULL AND v_basis NOT IN ('official', 'market', 'actual') THEN PERFORM app_private.invalid('rate_basis'); END IF;
  IF v_basis = 'actual' AND p ? 'rate' AND p -> 'rate' <> 'null'::jsonb THEN
    v_rate := round((p ->> 'rate')::numeric, 10);
    IF v_rate <= 0 THEN PERFORM app_private.invalid('rate'); END IF;
  END IF;
  v_ref := nullif(btrim(coalesce(p ->> 'rate_reference', '')), '');
  v_note := nullif(btrim(coalesce(p ->> 'note', '')), '');
  v_lines := app_private.po_lines_parse(coalesce(p -> 'lines', '[]'::jsonb), false);

  IF p ? 'order' AND p ->> 'order' IS NOT NULL THEN
    d := app_private.guard_po(p ->> 'order', p -> 'version');
    IF d.status <> 'draft' THEN
      RAISE EXCEPTION 'order is %', d.status USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_APPROVED';
    END IF;
    UPDATE app.purchase_orders x SET branch_id = v_branch, warehouse_id = v_wh, supplier_id = v_sup, doc_date = v_date,
      expected_date = v_exp, currency = v_cur, rate_basis = v_basis, rate = v_rate, rate_reference = v_ref, note = v_note,
      body = jsonb_build_object('lines', v_lines), updated_by = app.user_id()
    WHERE x.company_id = c AND x.id = d.id RETURNING x.id, x.version INTO v_id, v_ver;
  ELSE
    v_id := app_private.new_id();
    INSERT INTO app.purchase_orders (company_id, id, status, branch_id, warehouse_id, supplier_id, doc_date, expected_date,
      currency, rate_basis, rate, rate_reference, note, body, created_by, updated_by)
    VALUES (c, v_id, 'draft', v_branch, v_wh, v_sup, v_date, v_exp, v_cur, v_basis, v_rate, v_ref, v_note,
      jsonb_build_object('lines', v_lines), app.user_id(), app.user_id())
    RETURNING version INTO v_ver;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_order_saved', v_id);
  RETURN app_private.res('purchase_order', v_id, v_ver);
END $$;

CREATE FUNCTION app_private.do_po_delete(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.purchase_orders := app_private.guard_po(p ->> 'order', p -> 'version');
BEGIN
  IF d.status <> 'draft' THEN
    RAISE EXCEPTION 'order is %', d.status USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_APPROVED';
  END IF;
  DELETE FROM app.purchase_orders x WHERE x.company_id = app.company_id() AND x.id = d.id;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'purchase_order_deleted', d.id);
  RETURN app_private.res('purchase_order', d.id);
END $$;

CREATE FUNCTION app_private.do_po_approve(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_orders := app_private.guard_po(p ->> 'order', p -> 'version');
  v_lines jsonb;
  v_total numeric(18,3) := 0;
  v_base text;
  v_year integer;
  v_no bigint;
  v_ver integer;
  x jsonb;
BEGIN
  IF d.status <> 'draft' THEN
    RAISE EXCEPTION 'order is %', d.status USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_APPROVED';
  END IF;
  IF d.supplier_id IS NULL THEN
    PERFORM app_private.invalid('supplier');
  END IF;
  SELECT base_currency INTO v_base FROM app.companies WHERE id = c;
  IF d.currency <> v_base AND d.rate_basis = 'actual' AND (d.rate IS NULL OR d.rate <= 0) THEN
    PERFORM app_private.invalid('rate');
  END IF;
  v_lines := app_private.po_lines_parse(coalesce(d.body -> 'lines', '[]'::jsonb), true);
  IF jsonb_array_length(v_lines) = 0 THEN
    PERFORM app_private.invalid_why('lines', 'NO_LINES', NULL);
  END IF;
  FOR x IN SELECT jsonb_array_elements(v_lines) LOOP
    v_total := v_total + round((x ->> 'qty')::numeric * (x ->> 'price')::numeric, 3) - (x ->> 'discount')::numeric;
  END LOOP;
  IF v_total <= 0 THEN
    PERFORM app_private.invalid_why('lines', 'ZERO_TOTAL', NULL);
  END IF;
  v_year := extract(year FROM d.doc_date)::integer;
  v_no := app_private.next_document_no(d.branch_id, 'purchase_order', v_year);

  INSERT INTO app.purchase_order_lines (company_id, order_id, line_no, variant_id, unit_id, factor, qty, price, discount, net_tx, note)
  SELECT c, d.id, g.n, (e ->> 'variant')::uuid, (e ->> 'unit')::uuid,
    coalesce((SELECT u.factor FROM app.variant_units u WHERE u.company_id = c AND u.id = (e ->> 'unit')::uuid), 1),
    (e ->> 'qty')::numeric, (e ->> 'price')::numeric, (e ->> 'discount')::numeric,
    round((e ->> 'qty')::numeric * (e ->> 'price')::numeric, 3) - (e ->> 'discount')::numeric, e ->> 'note'
  FROM generate_series(1, jsonb_array_length(v_lines)) g (n) CROSS JOIN LATERAL (SELECT v_lines -> (g.n - 1) AS e) z;

  UPDATE app.purchase_orders x SET status = 'approved', total_tx = v_total, year = v_year, no = v_no,
    approved_by = app.user_id(), approved_at = now(), updated_by = app.user_id()
  WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_order_approved', d.id);
  RETURN app_private.res('purchase_order', d.id, v_ver);
END $$;

CREATE FUNCTION app_private.do_po_close(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_orders := app_private.guard_po(p ->> 'order', p -> 'version');
  v_reason text := btrim(coalesce(p ->> 'reason', ''));
  v_ver integer;
BEGIN
  IF d.status <> 'approved' THEN
    RAISE EXCEPTION 'order is %', d.status USING ERRCODE = 'QDSTA', DETAIL = CASE d.status WHEN 'closed' THEN 'ALREADY_CLOSED' ELSE 'NOT_APPROVED' END;
  END IF;
  IF char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  UPDATE app.purchase_orders x SET status = 'closed', closed_by = app.user_id(), closed_at = now(), close_reason = v_reason, updated_by = app.user_id()
  WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_order_closed', d.id);
  RETURN app_private.res('purchase_order', d.id, v_ver);
END $$;

-- 6. أوامر الاستلام (gr.save / gr.delete / gr.post / gr.reverse) ------------------------------------
CREATE FUNCTION app_private.gr_lines_parse(p jsonb, p_order uuid, p_complete boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  x jsonb;
  res jsonb := '[]';
  i integer := 0;
  q numeric;
  pr numeric;
  oln smallint;
  ol app.purchase_order_lines;
  lots jsonb;
  ser jsonb;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'array' OR jsonb_array_length(p) > 500 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR x IN SELECT jsonb_array_elements(p) LOOP
    i := i + 1;
    IF jsonb_typeof(x) IS DISTINCT FROM 'object' OR (x - '{order_line,variant,unit,qty,price,note,lots,serials}'::text[]) <> '{}'::jsonb
       OR jsonb_typeof(x -> 'variant') IS DISTINCT FROM 'string'
       OR jsonb_typeof(coalesce(x -> 'lots', '[]')) <> 'array' OR jsonb_typeof(coalesce(x -> 'serials', '[]')) <> 'array'
       OR jsonb_array_length(coalesce(x -> 'serials', '[]')) > 1000 OR jsonb_array_length(coalesce(x -> 'lots', '[]')) > 200
       OR (x ? 'note' AND x -> 'note' <> 'null'::jsonb AND (jsonb_typeof(x -> 'note') <> 'string' OR char_length(x ->> 'note') > 200)) THEN
      PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
    END IF;
    oln := CASE WHEN x -> 'order_line' IS NULL OR x -> 'order_line' = 'null'::jsonb THEN NULL ELSE (x ->> 'order_line')::smallint END;
    IF p_order IS NOT NULL THEN
      IF oln IS NULL THEN PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i); END IF;
      SELECT * INTO ol FROM app.purchase_order_lines l WHERE l.company_id = c AND l.order_id = p_order AND l.line_no = oln;
      IF ol.order_id IS NULL OR ol.variant_id <> (x ->> 'variant')::uuid THEN
        PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
      END IF;
      pr := round(ol.net_tx / ol.qty, 3);
    ELSE
      IF oln IS NOT NULL THEN PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i); END IF;
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM app.product_variants v JOIN app.products p2 ON p2.company_id = v.company_id AND p2.id = v.product_id
                       WHERE v.company_id = c AND v.id = (x ->> 'variant')::uuid AND p2.kind <> 'service')
           OR (x ->> 'unit' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.variant_units u WHERE u.company_id = c AND u.variant_id = (x ->> 'variant')::uuid AND u.id = (x ->> 'unit')::uuid)) THEN
          PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
        END IF;
      EXCEPTION WHEN invalid_text_representation THEN
        PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
      END;
      pr := app_private.money_arg(x -> 'price', 'lines');
    END IF;
    q := CASE WHEN x -> 'qty' IS NULL OR x -> 'qty' = 'null'::jsonb THEN NULL ELSE app_private.qty_arg(x -> 'qty', false) END;
    IF p_complete AND (q IS NULL OR pr IS NULL OR pr <= 0) THEN
      PERFORM app_private.invalid_why('lines', 'LINE_INCOMPLETE', i);
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('lot_no', btrim(e ->> 'lot_no'), 'expiry', (e ->> 'expiry')::date, 'qty', app_private.qty_arg(e -> 'qty', false))), '[]')
    INTO lots FROM jsonb_array_elements(coalesce(x -> 'lots', '[]')) e;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(lots) e WHERE nullif(e ->> 'lot_no', '') IS NULL OR char_length(e ->> 'lot_no') > 64) THEN
      PERFORM app_private.invalid_why('lots', 'LINE_INVALID', i);
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(x -> 'serials', '[]')) e WHERE jsonb_typeof(e) <> 'string' OR btrim(e #>> '{}') = '' OR char_length(e #>> '{}') > 64) THEN
      PERFORM app_private.invalid_why('serials', 'LINE_INVALID', i);
    END IF;
    SELECT coalesce(jsonb_agg(btrim(e #>> '{}')), '[]') INTO ser FROM jsonb_array_elements(coalesce(x -> 'serials', '[]')) e;
    res := res || jsonb_build_array(jsonb_build_object('order_line', oln, 'variant', (x ->> 'variant')::uuid,
      'unit', CASE WHEN p_order IS NOT NULL THEN ol.unit_id ELSE (x ->> 'unit')::uuid END,
      'qty', q, 'price', pr, 'note', nullif(btrim(coalesce(x ->> 'note', '')), ''), 'lots', lots, 'serials', ser));
  END LOOP;
  RETURN res;
END $$;

CREATE FUNCTION app_private.do_gr_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_receipts;
  o app.purchase_orders;
  v_id uuid;
  v_branch uuid;
  v_wh uuid;
  v_sup uuid;
  v_order uuid;
  v_date date;
  v_cur text;
  v_base text;
  v_basis text;
  v_rate numeric(20,10);
  v_ref text;
  v_note text;
  v_lines jsonb;
  v_ver integer;
BEGIN
  BEGIN
    v_branch := (p ->> 'branch')::uuid;
    v_wh := (p ->> 'warehouse')::uuid;
    v_sup := (p ->> 'supplier')::uuid;
    v_order := (p ->> 'order')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('branch');
  END;
  IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = v_branch AND b.status = 'active') THEN
    PERFORM app_private.invalid('branch');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND w.id = v_wh AND w.status = 'active') THEN
    PERFORM app_private.invalid('warehouse');
  END IF;
  PERFORM app_private.require('inventory.receive', v_branch, v_wh);
  SELECT base_currency INTO v_base FROM app.companies WHERE id = c;
  IF v_order IS NOT NULL THEN
    SELECT * INTO o FROM app.purchase_orders x WHERE x.company_id = c AND x.id = v_order;
    IF o.id IS NULL OR o.status <> 'approved' THEN
      RAISE EXCEPTION 'order not approved' USING ERRCODE = 'QDSTA', DETAIL = 'ORDER_NOT_APPROVED';
    END IF;
    v_sup := o.supplier_id;
    v_cur := o.currency;
    v_basis := o.rate_basis;
    v_rate := o.rate;
    v_ref := o.rate_reference;
  ELSE
    IF v_sup IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.party_roles r WHERE r.company_id = c AND r.party_id = v_sup AND r.role = 'supplier' AND r.status = 'active') THEN
      PERFORM app_private.invalid('supplier');
    END IF;
    v_cur := coalesce(p ->> 'currency', v_base);
    IF v_cur !~ '^[A-Z]{3}$' THEN PERFORM app_private.invalid('currency'); END IF;
    v_basis := CASE WHEN v_cur = v_base THEN NULL ELSE coalesce(p ->> 'rate_basis', 'market') END;
    IF v_basis IS NOT NULL AND v_basis NOT IN ('official', 'market', 'actual') THEN PERFORM app_private.invalid('rate_basis'); END IF;
    IF v_basis = 'actual' AND p ? 'rate' AND p -> 'rate' <> 'null'::jsonb THEN
      v_rate := round((p ->> 'rate')::numeric, 10);
      IF v_rate <= 0 THEN PERFORM app_private.invalid('rate'); END IF;
    END IF;
    v_ref := nullif(btrim(coalesce(p ->> 'rate_reference', '')), '');
  END IF;
  v_date := app_private.date_arg(p ->> 'date', 'date');
  v_note := nullif(btrim(coalesce(p ->> 'note', '')), '');
  v_lines := app_private.gr_lines_parse(coalesce(p -> 'lines', '[]'::jsonb), v_order, false);

  IF p ? 'receipt' AND p ->> 'receipt' IS NOT NULL THEN
    d := app_private.guard_gr(p ->> 'receipt', p -> 'version');
    IF d.status <> 'draft' THEN
      RAISE EXCEPTION 'receipt is %', d.status USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
    END IF;
    UPDATE app.purchase_receipts x SET branch_id = v_branch, warehouse_id = v_wh, supplier_id = v_sup, order_id = v_order,
      doc_date = v_date, currency = v_cur, rate_basis = v_basis, rate = v_rate, rate_reference = v_ref, note = v_note,
      body = jsonb_build_object('lines', v_lines), updated_by = app.user_id()
    WHERE x.company_id = c AND x.id = d.id RETURNING x.id, x.version INTO v_id, v_ver;
  ELSE
    v_id := app_private.new_id();
    INSERT INTO app.purchase_receipts (company_id, id, status, branch_id, warehouse_id, supplier_id, order_id, doc_date,
      currency, rate_basis, rate, rate_reference, note, body, created_by, updated_by)
    VALUES (c, v_id, 'draft', v_branch, v_wh, v_sup, v_order, v_date, v_cur, v_basis, v_rate, v_ref, v_note,
      jsonb_build_object('lines', v_lines), app.user_id(), app.user_id())
    RETURNING version INTO v_ver;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_receipt_saved', v_id);
  RETURN app_private.res('purchase_receipt', v_id, v_ver);
END $$;

CREATE FUNCTION app_private.do_gr_delete(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.purchase_receipts := app_private.guard_gr(p ->> 'receipt', p -> 'version');
BEGIN
  IF d.status <> 'draft' THEN
    RAISE EXCEPTION 'receipt is %', d.status USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
  END IF;
  DELETE FROM app.purchase_receipts x WHERE x.company_id = app.company_id() AND x.id = d.id;
  PERFORM app_private.record_company_event(app.company_id(), app.user_id(), 'purchase_receipt_deleted', d.id);
  RETURN app_private.res('purchase_receipt', d.id);
END $$;

CREATE FUNCTION app_private.do_gr_post(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_receipts := app_private.guard_gr(p ->> 'receipt', p -> 'version');
  o app.purchase_orders;
  v_lines jsonb;
  v_base text;
  v_at timestamptz;
  v_rate numeric(20,10) := 1;
  v_tot_tx numeric(18,3) := 0;
  v_tot_base numeric(18,3) := 0;
  v_vals numeric[];
  v_n integer;
  i integer;
  x jsonb;
  ol app.purchase_order_lines;
  v_qsum numeric;
  f numeric;
  bq numeric;
  spec boolean;
  acc jsonb := '{}'::jsonb;
  cur jsonb;
  lots jsonb;
  lot jsonb;
  ser jsonb;
  l jsonb := '[]'::jsonb;
  v_key text;
  v_doc uuid := app_private.new_id();
  v_inv jsonb;
  v_year integer;
  v_no bigint;
  v_desc text;
  v_ver integer;
BEGIN
  IF d.status <> 'draft' THEN
    RAISE EXCEPTION 'receipt is %', d.status USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
  END IF;
  IF d.supplier_id IS NULL THEN PERFORM app_private.invalid('supplier'); END IF;
  IF d.doc_date > app_private.op_date(p_op) THEN PERFORM app_private.invalid_why('date', 'FUTURE_DATE', NULL); END IF;
  IF d.order_id IS NOT NULL THEN
    SELECT * INTO o FROM app.purchase_orders y WHERE y.company_id = c AND y.id = d.order_id FOR UPDATE;
    IF o.id IS NULL OR o.status <> 'approved' THEN
      RAISE EXCEPTION 'order not approved' USING ERRCODE = 'QDSTA', DETAIL = 'ORDER_NOT_APPROVED';
    END IF;
  END IF;
  v_lines := app_private.gr_lines_parse(coalesce(d.body -> 'lines', '[]'::jsonb), d.order_id, true);
  v_n := jsonb_array_length(v_lines);
  IF v_n = 0 THEN PERFORM app_private.invalid_why('lines', 'NO_LINES', NULL); END IF;

  SELECT base_currency INTO v_base FROM app.companies WHERE id = c;
  IF d.currency <> v_base THEN
    v_at := app_private.doc_rate_at(d.doc_date)::timestamptz;
    IF coalesce(d.rate_basis, 'market') = 'actual' THEN
      v_rate := d.rate;
      IF v_rate IS NULL OR v_rate <= 0 THEN PERFORM app_private.invalid('rate'); END IF;
    ELSE
      v_rate := (app_private.fx_rate_of(c, d.currency, v_at, coalesce(d.rate_basis, 'market'))).rate;
    END IF;
  END IF;

  -- فحص باقي أمر الشراء لكل سطر (تجميع لو تكرر نفس order_line في الاستلام)
  IF d.order_id IS NOT NULL THEN
    PERFORM 1 FROM app.purchase_order_lines l2 WHERE l2.company_id = c AND l2.order_id = d.order_id ORDER BY l2.line_no FOR UPDATE;
    FOR ol IN SELECT * FROM app.purchase_order_lines l2 WHERE l2.company_id = c AND l2.order_id = d.order_id ORDER BY l2.line_no LOOP
      SELECT coalesce(sum((e ->> 'qty')::numeric), 0) INTO v_qsum FROM jsonb_array_elements(v_lines) e WHERE (e ->> 'order_line')::smallint = ol.line_no;
      IF v_qsum > ol.qty - ol.received_qty THEN
        RAISE EXCEPTION 'over receipt on order line %', ol.line_no USING ERRCODE = 'QDSTA', DETAIL = 'OVER_RECEIPT';
      END IF;
      IF v_qsum > 0 THEN
        UPDATE app.purchase_order_lines SET received_qty = received_qty + v_qsum
        WHERE company_id = c AND order_id = d.order_id AND line_no = ol.line_no;
      END IF;
    END LOOP;
    -- إغلاق الأمر تلقائياً عند تمام الاستلام
    IF NOT EXISTS (SELECT 1 FROM app.purchase_order_lines l2 WHERE l2.company_id = c AND l2.order_id = d.order_id AND l2.received_qty < l2.qty) THEN
      UPDATE app.purchase_orders SET status = 'closed', closed_by = app.user_id(), closed_at = now(), updated_by = app.user_id()
      WHERE company_id = c AND id = d.order_id;
    END IF;
  END IF;

  v_vals := array_fill(0::numeric, ARRAY[v_n]);
  FOR i IN 1 .. v_n LOOP
    x := v_lines -> (i - 1);
    v_tot_tx := v_tot_tx + round((x ->> 'qty')::numeric * (x ->> 'price')::numeric, 3);
    v_vals[i] := round(round((x ->> 'qty')::numeric * (x ->> 'price')::numeric, 3) * v_rate, 3);
    v_tot_base := v_tot_base + v_vals[i];
  END LOOP;

  -- سطور المخزون
  FOR i IN 1 .. v_n LOOP
    x := v_lines -> (i - 1);
    f := coalesce((SELECT u.factor FROM app.variant_units u WHERE u.company_id = c AND u.id = (x ->> 'unit')::uuid), 1);
    bq := (x ->> 'qty')::numeric * f;
    IF round(bq, 3) <> bq THEN PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i); END IF;
    SELECT pr.track_serial AND pr.valuation = 'specific' INTO spec FROM app.product_variants v JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
    WHERE v.company_id = c AND v.id = (x ->> 'variant')::uuid;
    v_key := d.warehouse_id::text || ':' || (x ->> 'variant');
    cur := coalesce(acc -> v_key, jsonb_build_object('warehouse', d.warehouse_id, 'variant', x ->> 'variant', 'qty', 0, 'value', 0, 'lots', '{}'::jsonb, 'serials', '[]'::jsonb));
    lots := cur -> 'lots';
    FOR lot IN SELECT jsonb_array_elements(x -> 'lots') LOOP
      lots := jsonb_set(lots, ARRAY[app_private.norm_lot_no(lot ->> 'lot_no')], jsonb_build_object('lot_no', lot ->> 'lot_no',
        'expiry', coalesce(lots -> app_private.norm_lot_no(lot ->> 'lot_no') -> 'expiry', lot -> 'expiry'),
        'qty', coalesce((lots -> app_private.norm_lot_no(lot ->> 'lot_no') ->> 'qty')::numeric, 0) + (lot ->> 'qty')::numeric));
    END LOOP;
    SELECT coalesce(jsonb_agg(jsonb_build_object('sn', s #>> '{}') || CASE WHEN spec THEN jsonb_build_object('unit_cost', round(v_vals[i] / bq, 3)) ELSE '{}' END), '[]')
    INTO ser FROM jsonb_array_elements(x -> 'serials') s;
    acc := jsonb_set(acc, ARRAY[v_key], cur || jsonb_build_object('qty', (cur ->> 'qty')::numeric + bq, 'value', (cur ->> 'value')::numeric + v_vals[i],
      'lots', lots, 'serials', (cur -> 'serials') || ser));
  END LOOP;
  FOR v_key, cur IN SELECT e.key, e.value FROM jsonb_each(acc) e ORDER BY e.key LOOP
    l := l || jsonb_build_array(jsonb_build_object('warehouse', cur -> 'warehouse', 'variant', cur -> 'variant', 'qty', cur -> 'qty', 'value', cur -> 'value')
      || CASE WHEN cur -> 'lots' <> '{}'::jsonb THEN jsonb_build_object('lots', (SELECT jsonb_agg(CASE WHEN e.value -> 'expiry' = 'null'::jsonb THEN e.value - 'expiry' ELSE e.value END ORDER BY e.key) FROM jsonb_each(cur -> 'lots') e)) ELSE '{}' END
      || CASE WHEN jsonb_array_length(cur -> 'serials') > 0 THEN jsonb_build_object('serials', cur -> 'serials') ELSE '{}' END);
  END LOOP;
  PERFORM app_private.require_stock('inventory.receive', d.warehouse_id, l);

  v_year := extract(year FROM d.doc_date)::integer;
  v_no := app_private.next_document_no(d.branch_id, 'purchase_receipt', v_year);
  v_desc := 'إذن استلام ' || app_private.document_number(d.branch_id, 'purchase_receipt', v_year, v_no);
  PERFORM app_private.stock_apply(v_doc, 'purchase_receipt', false, l);
  PERFORM app_private.stock_document(v_doc, 'purchase_receipt', d.branch_id, p_op, NULL);
  SELECT jsonb_object_agg(r.key, d.warehouse_id) INTO v_inv FROM app.posting_roles r WHERE r.control_kind = 'inventory';
  IF v_tot_base > 0 THEN
    PERFORM app_private.ledger_post(p_op, 'purchase_receipt', 'purchase_receipt', d.id, d.doc_date, d.branch_id,
      jsonb_build_object('amount', v_tot_base), '{}', jsonb_build_object('warehouses', v_inv, 'description', v_desc));
  END IF;

  INSERT INTO app.purchase_receipt_lines (company_id, receipt_id, line_no, order_line_no, variant_id, unit_id, factor, qty, price, value_base, note)
  SELECT c, d.id, g.n, (e ->> 'order_line')::smallint, (e ->> 'variant')::uuid, (e ->> 'unit')::uuid,
    coalesce((SELECT u.factor FROM app.variant_units u WHERE u.company_id = c AND u.id = (e ->> 'unit')::uuid), 1),
    (e ->> 'qty')::numeric, (e ->> 'price')::numeric, v_vals[g.n], e ->> 'note'
  FROM generate_series(1, v_n) g (n) CROSS JOIN LATERAL (SELECT v_lines -> (g.n - 1) AS e) z;

  UPDATE app.purchase_receipts x SET status = 'posted', rate = v_rate, total_tx = v_tot_tx, total_base = v_tot_base,
    year = v_year, no = v_no, stock_document_id = v_doc, posted_by = app.user_id(), posted_at = now(), updated_by = app.user_id()
  WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_receipt_posted', d.id);
  RETURN app_private.res('purchase_receipt', d.id, v_ver);
END $$;

CREATE FUNCTION app_private.do_gr_reverse_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_receipts;
  v_reason text := btrim(coalesce(p ->> 'reason', ''));
  v_date date;
  e record;
  l jsonb;
  v_doc uuid := app_private.new_id();
  v_ver integer;
BEGIN
  PERFORM app_private.require_second_factor();
  d := app_private.guard_gr(p ->> 'receipt', p -> 'version');
  IF d.status <> 'posted' THEN
    RAISE EXCEPTION 'receipt is %', d.status USING ERRCODE = 'QDSTA', DETAIL = CASE d.status WHEN 'reversed' THEN 'ALREADY_REVERSED' ELSE 'NOT_POSTED' END;
  END IF;
  IF char_length(v_reason) NOT BETWEEN 3 AND 300 THEN PERFORM app_private.invalid('reason'); END IF;
  v_date := CASE WHEN p ? 'date' THEN app_private.date_arg(p ->> 'date', 'date') ELSE app_private.op_date(p_op) END;
  IF v_date < d.doc_date THEN PERFORM app_private.invalid_why('date', 'BEFORE_DOCUMENT', NULL); END IF;
  IF EXISTS (SELECT 1 FROM app.purchase_receipt_lines rl WHERE rl.company_id = c AND rl.receipt_id = d.id AND rl.invoiced_qty > 0) THEN
    RAISE EXCEPTION 'receipt already invoiced' USING ERRCODE = 'QDSTA', DETAIL = 'RECEIPT_INVOICED';
  END IF;

  -- إعادة الكميات المستلمة إلى أمر الشراء وإعادة فتحه إن كان أُغلق تلقائياً
  IF d.order_id IS NOT NULL THEN
    PERFORM 1 FROM app.purchase_orders o WHERE o.company_id = c AND o.id = d.order_id FOR UPDATE;
    UPDATE app.purchase_order_lines ol SET received_qty = ol.received_qty - s.q
    FROM (SELECT rl.order_line_no, sum(rl.qty) AS q FROM app.purchase_receipt_lines rl
          WHERE rl.company_id = c AND rl.receipt_id = d.id AND rl.order_line_no IS NOT NULL GROUP BY 1) s
    WHERE ol.company_id = c AND ol.order_id = d.order_id AND ol.line_no = s.order_line_no;
    UPDATE app.purchase_orders SET status = 'approved', closed_by = NULL, closed_at = NULL, updated_by = app.user_id()
    WHERE company_id = c AND id = d.order_id AND status = 'closed' AND close_reason IS NULL;
  END IF;

  FOR e IN SELECT j.id FROM app.journal_entries j WHERE j.company_id = c AND j.source_type = 'purchase_receipt' AND j.source_id = d.id AND j.kind = 'event'
           ORDER BY j.entry_seq, j.id LOOP
    PERFORM app_private.ledger_reverse(p_op, e.id, v_date, v_reason, 'purchase_receipt', d.id);
  END LOOP;

  SELECT jsonb_agg(jsonb_build_object('warehouse', m.warehouse_id, 'variant', m.variant_id, 'qty', -m.qty_delta, 'value', -m.value_delta)
      || coalesce((SELECT jsonb_build_object('lots', jsonb_agg(jsonb_build_object('lot', ml.lot_id, 'qty', abs(ml.qty_delta)) ORDER BY ml.lot_id))
           FROM app.movement_lots ml WHERE ml.company_id = c AND ml.warehouse_id = m.warehouse_id AND ml.variant_id = m.variant_id AND ml.seq = m.seq HAVING count(*) > 0), '{}'::jsonb)
      || coalesce((SELECT jsonb_build_object('serials', jsonb_agg(CASE WHEN m.qty_delta > 0 THEN to_jsonb(ms.unit_id::text) ELSE jsonb_build_object('unit', ms.unit_id) END ORDER BY ms.unit_id))
           FROM app.movement_serials ms WHERE ms.company_id = c AND ms.warehouse_id = m.warehouse_id AND ms.variant_id = m.variant_id AND ms.seq = m.seq HAVING count(*) > 0), '{}'::jsonb)
    ORDER BY m.line_no)
  INTO l FROM app.stock_movements m WHERE m.company_id = c AND m.document_id = d.stock_document_id;
  PERFORM app_private.require_stock('inventory.receive', d.warehouse_id, l);
  PERFORM app_private.stock_apply(v_doc, 'purchase_receipt', true, l);
  PERFORM app_private.stock_document(v_doc, 'purchase_receipt', d.branch_id, p_op, d.stock_document_id);

  UPDATE app.purchase_receipts x SET status = 'reversed', reversed_by = app.user_id(), reversed_at = now(), reversal_reason = v_reason,
    reversal_stock_document_id = v_doc, updated_by = app.user_id()
  WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_receipt_reversed', d.id);
  RETURN app_private.res('purchase_receipt', d.id, v_ver);
END $$;

-- 7. تحديث سطور وترحيل وعكس فاتورة الشراء لدعم «من استلام» والمطابقة الثلاثية وفروق §11 ----------------
CREATE OR REPLACE FUNCTION app_private.purchase_lines(p jsonb, p_complete boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  x jsonb;
  res jsonb := '[]';
  i integer := 0;
  lots jsonb;
  ser jsonb;
  q numeric;
  pr numeric;
  dc numeric;
  v_rid uuid;
  v_rln smallint;
BEGIN
  IF jsonb_typeof(p) IS DISTINCT FROM 'array' OR jsonb_array_length(p) > 500 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR x IN SELECT jsonb_array_elements(p) LOOP
    i := i + 1;
    IF jsonb_typeof(x) IS DISTINCT FROM 'object'
       OR (x - '{variant,unit,qty,bonus,price,discount,tax,warehouse,note,lots,serials,receipt,receipt_line}'::text[]) <> '{}'::jsonb
       OR jsonb_typeof(x -> 'variant') IS DISTINCT FROM 'string'
       OR jsonb_typeof(coalesce(x -> 'lots', '[]')) <> 'array' OR jsonb_typeof(coalesce(x -> 'serials', '[]')) <> 'array'
       OR jsonb_array_length(coalesce(x -> 'serials', '[]')) > 1000 OR jsonb_array_length(coalesce(x -> 'lots', '[]')) > 200
       OR (x ? 'note' AND x -> 'note' <> 'null'::jsonb AND (jsonb_typeof(x -> 'note') <> 'string' OR char_length(x ->> 'note') > 200)) THEN
      PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
    END IF;
    BEGIN
      v_rid := (x ->> 'receipt')::uuid;
      v_rln := (x ->> 'receipt_line')::smallint;
      IF (v_rid IS NULL) <> (v_rln IS NULL) THEN
        PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM app.product_variants v JOIN app.products pr2 ON pr2.company_id = v.company_id AND pr2.id = v.product_id
                     WHERE v.company_id = c AND v.id = (x ->> 'variant')::uuid AND pr2.kind <> 'service')
         OR (x ->> 'unit' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.variant_units u WHERE u.company_id = c AND u.variant_id = (x ->> 'variant')::uuid AND u.id = (x ->> 'unit')::uuid))
         OR (x ->> 'warehouse' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND w.id = (x ->> 'warehouse')::uuid))
         OR (v_rid IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.purchase_receipt_lines rl WHERE rl.company_id = c AND rl.receipt_id = v_rid AND rl.line_no = v_rln AND rl.variant_id = (x ->> 'variant')::uuid)) THEN
        PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
      END IF;
    EXCEPTION WHEN invalid_text_representation THEN
      PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
    END;
    q := CASE WHEN x -> 'qty' IS NULL OR x -> 'qty' = 'null'::jsonb THEN NULL ELSE app_private.qty_arg(x -> 'qty', false) END;
    pr := app_private.money_arg(x -> 'price', 'lines');
    dc := coalesce(app_private.money_arg(x -> 'discount', 'lines'), 0);
    IF p_complete AND (q IS NULL OR pr IS NULL) THEN
      PERFORM app_private.invalid_why('lines', 'LINE_INCOMPLETE', i);
    END IF;
    IF q IS NOT NULL AND pr IS NOT NULL AND dc > round(q * pr, 3) THEN
      PERFORM app_private.invalid_why('lines', 'DISCOUNT_EXCEEDS', i);
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('lot_no', btrim(e ->> 'lot_no'), 'expiry', (e ->> 'expiry')::date, 'qty', app_private.qty_arg(e -> 'qty', false))), '[]')
    INTO lots FROM jsonb_array_elements(coalesce(x -> 'lots', '[]')) e;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(lots) e WHERE nullif(e ->> 'lot_no', '') IS NULL OR char_length(e ->> 'lot_no') > 64) THEN
      PERFORM app_private.invalid_why('lots', 'LINE_INVALID', i);
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(x -> 'serials', '[]')) e WHERE jsonb_typeof(e) <> 'string' OR btrim(e #>> '{}') = '' OR char_length(e #>> '{}') > 64) THEN
      PERFORM app_private.invalid_why('serials', 'LINE_INVALID', i);
    END IF;
    SELECT coalesce(jsonb_agg(btrim(e #>> '{}')), '[]') INTO ser FROM jsonb_array_elements(coalesce(x -> 'serials', '[]')) e;
    res := res || jsonb_build_array(jsonb_build_object('variant', (x ->> 'variant')::uuid, 'unit', (x ->> 'unit')::uuid, 'qty', q,
      'bonus', coalesce(app_private.money_arg(x -> 'bonus', 'lines'), 0), 'price', pr, 'discount', dc,
      'tax', coalesce(app_private.money_arg(x -> 'tax', 'lines'), 0), 'warehouse', (x ->> 'warehouse')::uuid,
      'note', nullif(btrim(coalesce(x ->> 'note', '')), ''), 'lots', lots, 'serials', ser,
      'receipt', v_rid, 'receipt_line', v_rln));
  END LOOP;
  RETURN res;
END $$;

CREATE OR REPLACE FUNCTION app_private.do_purchase_post(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_invoices;
  v_reason text := nullif(btrim(coalesce(p ->> 'reason', '')), '');
  v_lines jsonb;
  v_adv jsonb;
  v_base_cur text;
  pol app.fx_rate_policies;
  v_at timestamptz;
  v_rate numeric(20,10) := 1;
  v_rate_type text;
  v_ref numeric(20,10);
  v_ref_type text;
  v_dev numeric(9,3);
  v_tol numeric(9,3) := 0;
  v_need_mfa boolean := false;
  v_goods numeric(18,3) := 0;
  v_tax numeric(18,3) := 0;
  v_total numeric(18,3) := 0;
  v_adv_total numeric(18,3) := 0;
  v_portions jsonb := '[]'::jsonb;
  v_left_tax numeric(18,3);
  v_ptax numeric(18,3);
  v_gbase numeric(18,3) := 0;
  v_vals numeric[];
  v_devs numeric[];
  v_rem numeric(18,3);
  v_n integer;
  i integer;
  x jsonb;
  a jsonb;
  it app.open_items;
  pt jsonb;
  v_wh uuid;
  f numeric;
  bq numeric;
  spec boolean;
  acc jsonb := '{}'::jsonb;
  cur jsonb;
  lots jsonb;
  lot jsonb;
  ser jsonb;
  l jsonb := '[]'::jsonb;
  v_key text;
  v_doc uuid;
  v_vdoc uuid;
  v_inv jsonb;
  w record;
  v_terms smallint;
  v_due date;
  v_year integer;
  v_no bigint;
  v_desc text;
  v_entry uuid;
  v_item uuid;
  v_pay jsonb;
  v_ver integer;
  -- B3/B4 المطابقة الثلاثية وفروق §11
  v_gr app.purchase_receipts;
  v_grl app.purchase_receipt_lines;
  v_eff_pr numeric(18,6);
  v_ldev numeric(9,3);
  v_gr_val numeric(18,3);
  v_diff numeric(18,3);
  v_on_hand numeric(18,3);
  v_cur_val numeric(18,3);
  v_rem_q numeric(18,3);
  v_inv_part numeric(18,3);
  v_var_part numeric(18,3);
  v_adj_acc jsonb := '{}'::jsonb;
  v_adj_lines jsonb := '[]'::jsonb;
  v_rl_sums jsonb := '{}'::jsonb;
  v_rl_key text;
BEGIN
  d := app_private.guard_purchase(p ->> 'invoice', p -> 'version');
  IF d.status <> 'draft' THEN
    RAISE EXCEPTION 'invoice is %', d.status USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
  END IF;
  IF d.supplier_id IS NULL THEN PERFORM app_private.invalid('supplier'); END IF;
  IF d.doc_date > app_private.op_date(p_op) THEN PERFORM app_private.invalid_why('date', 'FUTURE_DATE', NULL); END IF;
  IF d.supplier_no IS NULL AND EXISTS (SELECT 1 FROM app.document_ui_settings s WHERE s.company_id = c AND s.doc_kind = 'purchase_invoice'
      AND coalesce((s.settings ->> 'require_supplier_no')::boolean, false)) THEN
    PERFORM app_private.invalid_why('supplier_no', 'SUPPLIER_NO_REQUIRED', NULL);
  END IF;
  SELECT coalesce((s.settings ->> 'match_tolerance_pct')::numeric, 0) INTO v_tol
  FROM app.document_ui_settings s WHERE s.company_id = c AND s.doc_kind = 'purchase_invoice';
  v_tol := coalesce(v_tol, 0);

  v_lines := app_private.purchase_lines(coalesce(d.body -> 'lines', '[]'::jsonb), true);
  IF jsonb_array_length(v_lines) = 0 THEN PERFORM app_private.invalid_why('lines', 'NO_LINES', NULL); END IF;
  v_adv := coalesce(d.body -> 'advances', '[]'::jsonb);

  -- العملة والسعر (D12–D14)
  SELECT base_currency INTO v_base_cur FROM app.companies WHERE id = c;
  IF d.currency <> v_base_cur THEN
    SELECT * INTO pol FROM app.fx_rate_policies y WHERE y.company_id = c AND y.currency = d.currency;
    IF pol.id IS NULL THEN
      RAISE EXCEPTION 'no fx policy for %', d.currency USING ERRCODE = 'QDSTA', DETAIL = 'FX_POLICY_MISSING';
    END IF;
    v_at := app_private.doc_rate_at(d.doc_date)::timestamptz;
    IF coalesce(d.rate_basis, pol.rate_type) IN ('official', 'market') THEN
      v_rate_type := coalesce(d.rate_basis, pol.rate_type);
      v_rate := (app_private.fx_rate_of(c, d.currency, v_at, v_rate_type)).rate;
    ELSE
      v_rate := (d.body ->> 'rate')::numeric;
      IF v_rate IS NULL OR v_rate <= 0 THEN PERFORM app_private.invalid('rate'); END IF;
      BEGIN
        v_ref := (app_private.fx_rate_of(c, d.currency, v_at, 'market')).rate;
        v_ref_type := 'market';
      EXCEPTION WHEN SQLSTATE 'QDSTA' THEN
        v_ref := (app_private.fx_rate_of(c, d.currency, v_at, pol.rate_type)).rate;
        v_ref_type := pol.rate_type;
      END;
      v_rate_type := v_ref_type;
      v_dev := round(abs(v_rate - v_ref) / v_ref * 100, 3);
      IF v_dev > pol.max_deviation_pct THEN
        IF v_reason IS NULL OR char_length(v_reason) < 3 THEN
          RAISE EXCEPTION 'actual rate deviates % pct', v_dev USING ERRCODE = 'QDSTA', DETAIL = 'FX_RATE_DEVIATION';
        END IF;
        v_need_mfa := true;
      END IF;
    END IF;
  END IF;

  -- رقم المورد (D10)
  IF d.supplier_no_key IS NOT NULL THEN
    d.no_year := CASE WHEN coalesce((SELECT s.renumbers_yearly FROM app.supplier_profiles s WHERE s.company_id = c AND s.party_id = d.supplier_id), false)
                      THEN extract(year FROM d.doc_date)::smallint ELSE 0 END;
    PERFORM pg_advisory_xact_lock(hashtextextended(c::text || d.supplier_id::text || d.supplier_no_key || d.no_year::text, 0));
    IF EXISTS (SELECT 1 FROM app.purchase_invoices y WHERE y.company_id = c AND y.supplier_id = d.supplier_id AND y.supplier_no_key = d.supplier_no_key
               AND y.no_year = d.no_year AND y.status = 'posted' AND y.id <> d.id) THEN
      RAISE EXCEPTION 'duplicate supplier invoice' USING ERRCODE = 'QDSTA', DETAIL = 'DUPLICATE_SUPPLIER_INVOICE';
    END IF;
  END IF;

  -- المبالغ بعملة الفاتورة
  FOR x IN SELECT jsonb_array_elements(v_lines) LOOP
    v_goods := v_goods + round((x ->> 'qty')::numeric * (x ->> 'price')::numeric, 3) - (x ->> 'discount')::numeric;
    v_tax := v_tax + (x ->> 'tax')::numeric;
  END LOOP;
  v_total := v_goods + v_tax;
  IF v_total <= 0 THEN PERFORM app_private.invalid_why('lines', 'ZERO_TOTAL', NULL); END IF;

  -- الدفعات المقدمة
  FOR a IN SELECT jsonb_array_elements(v_adv) LOOP
    IF jsonb_typeof(a) <> 'object' OR (a - '{item,amount}'::text[]) <> '{}'::jsonb THEN PERFORM app_private.invalid('advances'); END IF;
    BEGIN
      SELECT * INTO it FROM app.open_items o WHERE o.company_id = c AND o.id = (a ->> 'item')::uuid FOR UPDATE;
    EXCEPTION WHEN invalid_text_representation THEN
      PERFORM app_private.invalid('advances');
    END;
    IF it.id IS NULL OR it.party_id <> d.supplier_id OR it.side <> 'debit' OR it.currency <> d.currency OR it.open_tx <= 0
       OR NOT EXISTS (SELECT 1 FROM app.accounts ac WHERE ac.company_id = c AND ac.id = it.account_id AND ac.control_kind = 'payable') THEN
      PERFORM app_private.invalid('advances');
    END IF;
    f := app_private.money_arg(a -> 'amount', 'advances');
    IF f IS NULL OR f <= 0 OR f > it.open_tx THEN PERFORM app_private.invalid('advances'); END IF;
    v_adv_total := v_adv_total + f;
    v_portions := v_portions || jsonb_build_array(jsonb_build_object('item', it.id, 'rate', it.rate, 'total', f, 'account', it.account_id));
  END LOOP;
  IF v_adv_total > v_total THEN PERFORM app_private.invalid_why('advances', 'ADVANCE_EXCEEDS', NULL); END IF;
  IF v_total - v_adv_total > 0 THEN
    v_portions := v_portions || jsonb_build_array(jsonb_build_object('rate', v_rate, 'total', v_total - v_adv_total));
  END IF;
  v_left_tax := v_tax;
  v_n := jsonb_array_length(v_portions);
  FOR i IN 0 .. v_n - 1 LOOP
    pt := v_portions -> i;
    v_ptax := CASE WHEN i = v_n - 1 THEN v_left_tax ELSE least(v_left_tax, round(v_tax * (pt ->> 'total')::numeric / v_total, 3)) END;
    v_left_tax := v_left_tax - v_ptax;
    pt := pt || jsonb_build_object('tax', v_ptax, 'goods', (pt ->> 'total')::numeric - v_ptax);
    v_portions := jsonb_set(v_portions, ARRAY[i::text], pt);
    v_gbase := v_gbase + round(((pt ->> 'total')::numeric - v_ptax) * (pt ->> 'rate')::numeric, 3);
  END LOOP;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_portions) e WHERE (e ->> 'goods')::numeric < 0) THEN
    PERFORM app_private.invalid_why('advances', 'ADVANCE_EXCEEDS', NULL);
  END IF;

  -- قيمة كل سطر بالأساس (توزيع أساس البضاعة بأكبر باقٍ)
  v_n := jsonb_array_length(v_lines);
  v_vals := array_fill(0::numeric, ARRAY[v_n]);
  v_devs := array_fill(NULL::numeric, ARRAY[v_n]);
  IF v_goods > 0 THEN
    v_rem := v_gbase;
    FOR i IN 1 .. v_n LOOP
      x := v_lines -> (i - 1);
      v_vals[i] := trunc(v_gbase * (round((x ->> 'qty')::numeric * (x ->> 'price')::numeric, 3) - (x ->> 'discount')::numeric) / v_goods, 3);
      v_rem := v_rem - v_vals[i];
    END LOOP;
    FOR i IN SELECT o.n FROM (SELECT g.n, (v_gbase * (round(((v_lines -> (g.n - 1)) ->> 'qty')::numeric * ((v_lines -> (g.n - 1)) ->> 'price')::numeric, 3)
                 - ((v_lines -> (g.n - 1)) ->> 'discount')::numeric) / v_goods) AS share FROM generate_series(1, v_n) g (n)) o
              ORDER BY o.share - trunc(o.share, 3) DESC, o.n LOOP
      EXIT WHEN v_rem <= 0;
      v_vals[i] := v_vals[i] + 0.001;
      v_rem := v_rem - 0.001;
    END LOOP;
  END IF;

  -- المطابقة الثلاثية للسطور المرتبطة باستلام (B3–B4)، وتجميع سطور المخزون للسطور المباشرة فقط
  FOR i IN 1 .. v_n LOOP
    x := v_lines -> (i - 1);
    IF x ->> 'receipt' IS NOT NULL THEN
      SELECT * INTO v_gr FROM app.purchase_receipts r WHERE r.company_id = c AND r.id = (x ->> 'receipt')::uuid FOR UPDATE;
      SELECT * INTO v_grl FROM app.purchase_receipt_lines rl WHERE rl.company_id = c AND rl.receipt_id = v_gr.id AND rl.line_no = (x ->> 'receipt_line')::smallint FOR UPDATE;
      IF v_gr.id IS NULL OR v_gr.status <> 'posted' OR v_gr.supplier_id <> d.supplier_id OR v_gr.currency <> d.currency OR v_grl.receipt_id IS NULL THEN
        PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i);
      END IF;
      v_rl_key := v_gr.id::text || ':' || v_grl.line_no::text;
      v_rl_sums := jsonb_set(v_rl_sums, ARRAY[v_rl_key], to_jsonb(coalesce((v_rl_sums ->> v_rl_key)::numeric, 0) + (x ->> 'qty')::numeric));
      IF (v_rl_sums ->> v_rl_key)::numeric > v_grl.qty - v_grl.invoiced_qty THEN
        RAISE EXCEPTION 'invoice qty exceeds uninvoiced receipt qty' USING ERRCODE = 'QDSTA', DETAIL = 'RECEIPT_QTY_EXCEEDED';
      END IF;
      v_eff_pr := (round((x ->> 'qty')::numeric * (x ->> 'price')::numeric, 3) - (x ->> 'discount')::numeric) / (x ->> 'qty')::numeric;
      v_ldev := CASE WHEN v_grl.price > 0 THEN round(abs(v_eff_pr - v_grl.price) / v_grl.price * 100, 3) ELSE 0 END;
      v_devs[i] := v_ldev;
      IF v_ldev > v_tol THEN
        IF v_reason IS NULL OR char_length(v_reason) < 3 THEN
          RAISE EXCEPTION '3-way match price deviation % pct', v_ldev USING ERRCODE = 'QDSTA', DETAIL = 'MATCH_PRICE_DEVIATION';
        END IF;
        v_need_mfa := true;
      END IF;
    ELSE
      v_wh := coalesce((x ->> 'warehouse')::uuid, d.warehouse_id);
      f := coalesce((SELECT u.factor FROM app.variant_units u WHERE u.company_id = c AND u.id = (x ->> 'unit')::uuid), 1);
      bq := ((x ->> 'qty')::numeric + (x ->> 'bonus')::numeric) * f;
      IF round(bq, 3) <> bq THEN PERFORM app_private.invalid_why('lines', 'LINE_INVALID', i); END IF;
      SELECT pr.track_serial AND pr.valuation = 'specific' INTO spec FROM app.product_variants v JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
      WHERE v.company_id = c AND v.id = (x ->> 'variant')::uuid;
      v_key := v_wh::text || ':' || (x ->> 'variant');
      cur := coalesce(acc -> v_key, jsonb_build_object('warehouse', v_wh, 'variant', x ->> 'variant', 'qty', 0, 'value', 0, 'lots', '{}'::jsonb, 'serials', '[]'::jsonb));
      lots := cur -> 'lots';
      FOR lot IN SELECT jsonb_array_elements(x -> 'lots') LOOP
        lots := jsonb_set(lots, ARRAY[app_private.norm_lot_no(lot ->> 'lot_no')], jsonb_build_object('lot_no', lot ->> 'lot_no',
          'expiry', coalesce(lots -> app_private.norm_lot_no(lot ->> 'lot_no') -> 'expiry', lot -> 'expiry'),
          'qty', coalesce((lots -> app_private.norm_lot_no(lot ->> 'lot_no') ->> 'qty')::numeric, 0) + (lot ->> 'qty')::numeric));
      END LOOP;
      SELECT coalesce(jsonb_agg(jsonb_build_object('sn', s #>> '{}') || CASE WHEN spec THEN jsonb_build_object('unit_cost', round(v_vals[i] / bq, 3)) ELSE '{}' END), '[]')
      INTO ser FROM jsonb_array_elements(x -> 'serials') s;
      acc := jsonb_set(acc, ARRAY[v_key], cur || jsonb_build_object('qty', (cur ->> 'qty')::numeric + bq, 'value', (cur ->> 'value')::numeric + v_vals[i],
        'lots', lots, 'serials', (cur -> 'serials') || ser));
    END IF;
  END LOOP;

  IF v_need_mfa THEN
    PERFORM app_private.require_second_factor();
  END IF;

  -- الرقم والوصف
  v_year := extract(year FROM d.doc_date)::integer;
  v_no := app_private.next_document_no(d.branch_id, 'purchase_invoice', v_year);
  v_desc := 'فاتورة شراء ' || app_private.document_number(d.branch_id, 'purchase_invoice', v_year, v_no)
    || coalesce(' · رقم المورد ' || d.supplier_no, '');

  -- 1) السطور المباشرة: إدخال مخزون + قيد purchase_receipt
  FOR v_key, cur IN SELECT e.key, e.value FROM jsonb_each(acc) e ORDER BY e.key LOOP
    l := l || jsonb_build_array(jsonb_build_object('warehouse', cur -> 'warehouse', 'variant', cur -> 'variant', 'qty', cur -> 'qty', 'value', cur -> 'value')
      || CASE WHEN cur -> 'lots' <> '{}'::jsonb THEN jsonb_build_object('lots', (SELECT jsonb_agg(CASE WHEN e.value -> 'expiry' = 'null'::jsonb THEN e.value - 'expiry' ELSE e.value END ORDER BY e.key) FROM jsonb_each(cur -> 'lots') e)) ELSE '{}' END
      || CASE WHEN jsonb_array_length(cur -> 'serials') > 0 THEN jsonb_build_object('serials', cur -> 'serials') ELSE '{}' END);
  END LOOP;
  IF jsonb_array_length(l) > 0 THEN
    FOR v_wh IN SELECT DISTINCT (e ->> 'warehouse')::uuid FROM jsonb_array_elements(l) e LOOP
      PERFORM app_private.require_stock('inventory.receive', v_wh, (SELECT jsonb_agg(e) FROM jsonb_array_elements(l) e WHERE (e ->> 'warehouse')::uuid = v_wh));
    END LOOP;
    v_doc := app_private.new_id();
    PERFORM app_private.stock_apply(v_doc, 'purchase_receipt', false, l);
    PERFORM app_private.stock_document(v_doc, 'purchase_receipt', d.branch_id, p_op, NULL);
    FOR w IN SELECT (e ->> 'warehouse')::uuid AS wh, sum((e ->> 'value')::numeric) AS v FROM jsonb_array_elements(l) e GROUP BY 1 HAVING sum((e ->> 'value')::numeric) > 0 ORDER BY 1 LOOP
      SELECT jsonb_object_agg(r.key, w.wh) INTO v_inv FROM app.posting_roles r WHERE r.control_kind = 'inventory';
      PERFORM app_private.ledger_post(p_op, 'purchase_receipt', 'purchase_invoice', d.id, d.doc_date, d.branch_id,
        jsonb_build_object('amount', w.v), '{}', jsonb_build_object('warehouses', v_inv, 'description', v_desc));
    END LOOP;
  END IF;

  -- 2) السطور المرتبطة باستلام: تحديث invoiced_qty وتسوية فروق السعر والصرف (§11)
  FOR i IN 1 .. v_n LOOP
    x := v_lines -> (i - 1);
    CONTINUE WHEN x ->> 'receipt' IS NULL;
    SELECT * INTO v_gr FROM app.purchase_receipts r WHERE r.company_id = c AND r.id = (x ->> 'receipt')::uuid;
    SELECT * INTO v_grl FROM app.purchase_receipt_lines rl WHERE rl.company_id = c AND rl.receipt_id = v_gr.id AND rl.line_no = (x ->> 'receipt_line')::smallint;
    UPDATE app.purchase_receipt_lines SET invoiced_qty = invoiced_qty + (x ->> 'qty')::numeric
    WHERE company_id = c AND receipt_id = v_gr.id AND line_no = v_grl.line_no;

    v_gr_val := round(v_grl.value_base * (x ->> 'qty')::numeric / v_grl.qty, 3);
    v_diff := v_vals[i] - v_gr_val;
    IF v_diff <> 0 THEN
      bq := (x ->> 'qty')::numeric * v_grl.factor;
      SELECT coalesce(s.on_hand, 0), coalesce(s.value, 0) INTO v_on_hand, v_cur_val
      FROM app.stock_balances s WHERE s.company_id = c AND s.warehouse_id = v_gr.warehouse_id AND s.variant_id = v_grl.variant_id;
      v_rem_q := least(bq, coalesce(v_on_hand, 0));
      v_inv_part := CASE WHEN bq > 0 THEN round(v_diff * v_rem_q / bq, 3) ELSE 0 END;
      IF v_inv_part < 0 AND abs(v_inv_part) > coalesce(v_cur_val, 0) THEN
        v_inv_part := -coalesce(v_cur_val, 0);
      END IF;
      v_var_part := v_diff - v_inv_part;
      IF v_inv_part <> 0 THEN
        v_key := v_gr.warehouse_id::text || ':' || v_grl.variant_id::text;
        v_adj_acc := jsonb_set(v_adj_acc, ARRAY[v_key], jsonb_build_object('warehouse', v_gr.warehouse_id, 'variant', v_grl.variant_id,
          'value', coalesce((v_adj_acc -> v_key ->> 'value')::numeric, 0) + v_inv_part));
        SELECT jsonb_object_agg(r.key, v_gr.warehouse_id) INTO v_inv FROM app.posting_roles r WHERE r.control_kind = 'inventory';
        PERFORM app_private.ledger_post(p_op, 'purchase_variance', 'purchase_invoice', d.id, d.doc_date, d.branch_id,
          jsonb_build_object('amount', abs(v_inv_part)),
          jsonb_build_object('target', 'inventory', 'direction', CASE WHEN v_inv_part > 0 THEN 'debit' ELSE 'credit' END),
          jsonb_build_object('warehouses', v_inv, 'description', v_desc || ' (فرق مخزون)'));
      END IF;
      IF v_var_part <> 0 THEN
        PERFORM app_private.ledger_post(p_op, 'purchase_variance', 'purchase_invoice', d.id, d.doc_date, d.branch_id,
          jsonb_build_object('amount', abs(v_var_part)),
          jsonb_build_object('target', 'variance', 'direction', CASE WHEN v_var_part > 0 THEN 'debit' ELSE 'credit' END),
          jsonb_build_object('description', v_desc || ' (فرق شراء)'));
      END IF;
    END IF;
  END LOOP;

  SELECT coalesce(jsonb_agg(e.value ORDER BY e.key), '[]'::jsonb) INTO v_adj_lines
  FROM jsonb_each(v_adj_acc) e WHERE (e.value ->> 'value')::numeric <> 0;
  IF jsonb_array_length(v_adj_lines) > 0 THEN
    v_vdoc := app_private.new_id();
    PERFORM app_private.stock_cost_adjust(v_vdoc, v_adj_lines, false);
    PERFORM app_private.stock_document(v_vdoc, 'cost_adjust', d.branch_id, p_op, NULL);
  END IF;

  -- 3) قيد الفاتورة (ذمة المورد) + تخصيص الدفعات المقدمة + السداد النقدي
  SELECT s.payment_terms_days INTO v_terms FROM app.supplier_profiles s WHERE s.company_id = c AND s.party_id = d.supplier_id;
  v_due := coalesce(d.due_date, d.doc_date + coalesce(v_terms, 0));
  FOR pt IN SELECT jsonb_array_elements(v_portions) LOOP
    v_entry := app_private.ledger_post(p_op, 'purchase_invoice', 'purchase_invoice', d.id, d.doc_date, d.branch_id,
      jsonb_build_object('goods', (pt ->> 'goods')::numeric, 'tax', (pt ->> 'tax')::numeric, 'total', (pt ->> 'total')::numeric), '{}',
      app_private.subledger_context(NULL, NULL, d.supplier_id) || jsonb_build_object('currency', d.currency, 'due_date', v_due, 'description', v_desc)
      || CASE WHEN d.currency <> v_base_cur THEN jsonb_strip_nulls(jsonb_build_object('rate', (pt ->> 'rate')::numeric, 'rate_type', v_rate_type)) ELSE '{}' END);
    SELECT o.id INTO v_item FROM app.open_items o WHERE o.company_id = c AND o.entry_id = v_entry AND o.party_id = d.supplier_id AND o.side = 'credit' ORDER BY o.line_no LIMIT 1;
    IF pt ? 'item' THEN
      PERFORM app_private.allocate_items(p_op, (pt ->> 'item')::uuid, v_item, (pt ->> 'total')::numeric, 'payment', NULL, 'advances', d.branch_id);
    ELSIF d.settlement = 'cash' THEN
      IF d.treasury_id IS NULL OR (SELECT t.currency FROM app.treasuries t WHERE t.company_id = c AND t.id = d.treasury_id) <> d.currency THEN
        PERFORM app_private.invalid_why('treasury', 'CURRENCY_MISMATCH', NULL);
      END IF;
      v_pay := app_private.payment(p_op, jsonb_build_object('party', d.supplier_id, 'branch', d.branch_id, 'date', d.doc_date::text,
        'splits', jsonb_build_array(jsonb_build_object('treasury', d.treasury_id, 'amount', (pt ->> 'total')::numeric, 'channel', 'cash')),
        'allocations', jsonb_build_array(jsonb_build_object('item', v_item, 'amount', (pt ->> 'total')::numeric)),
        'reason', coalesce(v_reason, v_desc),
        '_fx', CASE WHEN d.currency <> v_base_cur THEN jsonb_strip_nulls(jsonb_build_object('rate', (pt ->> 'rate')::numeric, 'rate_type', v_rate_type)) ELSE '{}' END),
        'disburse');
      IF v_pay ->> 'type' IS DISTINCT FROM 'payment' THEN
        RAISE EXCEPTION 'cash payment needs approval' USING ERRCODE = 'QDSTA', DETAIL = 'PAYMENT_APPROVAL_REQUIRED';
      END IF;
      d.payment_id := (v_pay ->> 'id')::uuid;
    END IF;
  END LOOP;

  INSERT INTO app.purchase_invoice_lines (company_id, invoice_id, line_no, variant_id, unit_id, factor, qty, bonus_qty, price, discount, tax, net_tx, value_base, warehouse_id, note, receipt_id, receipt_line_no, price_deviation_pct, match_override_reason)
  SELECT c, d.id, g.n, (e ->> 'variant')::uuid, (e ->> 'unit')::uuid,
    coalesce((SELECT u.factor FROM app.variant_units u WHERE u.company_id = c AND u.id = (e ->> 'unit')::uuid), 1),
    (e ->> 'qty')::numeric, (e ->> 'bonus')::numeric, (e ->> 'price')::numeric, (e ->> 'discount')::numeric, (e ->> 'tax')::numeric,
    round((e ->> 'qty')::numeric * (e ->> 'price')::numeric, 3) - (e ->> 'discount')::numeric, v_vals[g.n],
    coalesce((e ->> 'warehouse')::uuid, d.warehouse_id), e ->> 'note',
    (e ->> 'receipt')::uuid, (e ->> 'receipt_line')::smallint, v_devs[g.n],
    CASE WHEN v_devs[g.n] IS NOT NULL AND v_devs[g.n] > v_tol THEN v_reason END
  FROM generate_series(1, v_n) g (n) CROSS JOIN LATERAL (SELECT v_lines -> (g.n - 1) AS e) z;

  UPDATE app.purchase_invoices y SET status = 'posted', rate = v_rate, ref_rate = v_ref, ref_rate_type = v_ref_type, deviation_pct = v_dev,
    no_year = d.no_year, goods_tx = v_goods, tax_tx = v_tax, total_tx = v_total, goods_base = v_gbase,
    total_base = v_gbase + (SELECT coalesce(sum(round((e ->> 'tax')::numeric * (e ->> 'rate')::numeric, 3)), 0) FROM jsonb_array_elements(v_portions) e),
    advance_tx = v_adv_total, due_date = v_due, year = v_year, no = v_no, stock_document_id = v_doc, variance_stock_document_id = v_vdoc,
    payment_id = d.payment_id, posted_by = app.user_id(), posted_at = now(), post_reason = v_reason, updated_by = app.user_id()
  WHERE y.company_id = c AND y.id = d.id RETURNING y.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_invoice_posted', d.id);
  RETURN app_private.res('purchase_invoice', d.id, v_ver);
END $$;

CREATE OR REPLACE FUNCTION app_private.do_purchase_reverse(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_invoices;
  v_reason text := btrim(coalesce(p ->> 'reason', ''));
  v_date date;
  v_items uuid[];
  e record;
  l jsonb;
  vl jsonb;
  w uuid;
  v_doc uuid;
  v_vdoc uuid;
  v_ver integer;
BEGIN
  d := app_private.guard_purchase(p ->> 'invoice', p -> 'version');
  IF d.status <> 'posted' THEN
    RAISE EXCEPTION 'invoice is %', d.status USING ERRCODE = 'QDSTA', DETAIL = CASE d.status WHEN 'reversed' THEN 'ALREADY_REVERSED' ELSE 'NOT_POSTED' END;
  END IF;
  IF char_length(v_reason) NOT BETWEEN 3 AND 300 THEN PERFORM app_private.invalid('reason'); END IF;
  v_date := CASE WHEN p ? 'date' THEN app_private.date_arg(p ->> 'date', 'date') ELSE app_private.op_date(p_op) END;
  IF v_date < d.doc_date THEN PERFORM app_private.invalid_why('date', 'BEFORE_DOCUMENT', NULL); END IF;

  -- فك تخصيص البنود وعكس القيود
  SELECT array_agg(o.id) INTO v_items FROM app.open_items o JOIN app.journal_entries j ON j.company_id = o.company_id AND j.id = o.entry_id
  WHERE o.company_id = c AND j.source_type = 'purchase_invoice' AND j.source_id = d.id AND j.kind = 'event';
  PERFORM app_private.unreconcile(p_op, coalesce(v_items, '{}'), v_date, v_reason);
  FOR e IN SELECT j.id FROM app.journal_entries j WHERE j.company_id = c AND j.source_type = 'purchase_invoice' AND j.source_id = d.id AND j.kind = 'event'
           ORDER BY j.entry_seq, j.id LOOP
    PERFORM app_private.ledger_reverse(p_op, e.id, v_date, v_reason, 'purchase_invoice', d.id);
  END LOOP;

  -- إعادة invoiced_qty إلى سطور الاستلام
  UPDATE app.purchase_receipt_lines rl SET invoiced_qty = rl.invoiced_qty - s.q
  FROM (SELECT il.receipt_id, il.receipt_line_no, sum(il.qty) AS q FROM app.purchase_invoice_lines il
        WHERE il.company_id = c AND il.invoice_id = d.id AND il.receipt_id IS NOT NULL GROUP BY 1, 2) s
  WHERE rl.company_id = c AND rl.receipt_id = s.receipt_id AND rl.line_no = s.receipt_line_no;

  -- عكس مستند المخزون المباشر إن وُجد
  IF d.stock_document_id IS NOT NULL THEN
    v_doc := app_private.new_id();
    SELECT jsonb_agg(jsonb_build_object('warehouse', m.warehouse_id, 'variant', m.variant_id, 'qty', -m.qty_delta, 'value', -m.value_delta)
        || coalesce((SELECT jsonb_build_object('lots', jsonb_agg(jsonb_build_object('lot', ml.lot_id, 'qty', abs(ml.qty_delta)) ORDER BY ml.lot_id))
             FROM app.movement_lots ml WHERE ml.company_id = c AND ml.warehouse_id = m.warehouse_id AND ml.variant_id = m.variant_id AND ml.seq = m.seq HAVING count(*) > 0), '{}'::jsonb)
        || coalesce((SELECT jsonb_build_object('serials', jsonb_agg(CASE WHEN m.qty_delta > 0 THEN to_jsonb(ms.unit_id::text) ELSE jsonb_build_object('unit', ms.unit_id) END ORDER BY ms.unit_id))
             FROM app.movement_serials ms WHERE ms.company_id = c AND ms.warehouse_id = m.warehouse_id AND ms.variant_id = m.variant_id AND ms.seq = m.seq HAVING count(*) > 0), '{}'::jsonb)
      ORDER BY m.line_no)
    INTO l FROM app.stock_movements m WHERE m.company_id = c AND m.document_id = d.stock_document_id;
    FOR w IN SELECT DISTINCT (x ->> 'warehouse')::uuid FROM jsonb_array_elements(l) x LOOP
      PERFORM app_private.require_stock('inventory.receive', w, (SELECT jsonb_agg(x) FROM jsonb_array_elements(l) x WHERE (x ->> 'warehouse')::uuid = w));
    END LOOP;
    PERFORM app_private.stock_apply(v_doc, 'purchase_receipt', true, l);
    PERFORM app_private.stock_document(v_doc, 'purchase_receipt', d.branch_id, p_op, d.stock_document_id);
  END IF;

  -- عكس مستند تعديل تكلفة الفروق إن وُجد
  IF d.variance_stock_document_id IS NOT NULL THEN
    v_vdoc := app_private.new_id();
    SELECT jsonb_agg(jsonb_build_object('warehouse', m.warehouse_id, 'variant', m.variant_id, 'value', -m.value_delta) ORDER BY m.line_no)
    INTO vl FROM app.stock_movements m WHERE m.company_id = c AND m.document_id = d.variance_stock_document_id;
    PERFORM app_private.stock_cost_adjust(v_vdoc, vl, true);
    PERFORM app_private.stock_document(v_vdoc, 'cost_adjust', d.branch_id, p_op, d.variance_stock_document_id);
  END IF;

  UPDATE app.purchase_invoices y SET status = 'reversed', reversed_by = app.user_id(), reversed_at = now(), reversal_reason = v_reason,
    reversal_stock_document_id = v_doc, reversal_variance_stock_document_id = v_vdoc, updated_by = app.user_id()
  WHERE y.company_id = c AND y.id = d.id RETURNING y.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_invoice_reversed', d.id);
  RETURN app_private.res('purchase_invoice', d.id, v_ver);
END $$;

-- 8. تسجيل أوامر PO و GR -------------------------------------------------------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('po.save', 1, 'company', 'do_po_save', 'inventory.receive', 'payload', 'normal', false, false, false, 500,
   '{order,version,branch,warehouse,supplier,date,expected_date,currency,rate_basis,rate,rate_reference,note,lines}', true, NULL, NULL, '{}'),
  ('po.delete', 1, 'company', 'do_po_delete', 'inventory.receive', 'entity', 'normal', false, false, false, 1, '{order,version}', true, NULL, NULL, '{}'),
  ('po.approve', 1, 'company', 'do_po_approve', 'inventory.receive', 'entity', 'normal', false, false, false, 500, '{order,version}', true, NULL, NULL, '{}'),
  ('po.close', 1, 'company', 'do_po_close', 'inventory.receive', 'entity', 'normal', true, false, false, 1, '{order,version,reason}', true, NULL, NULL, '{}'),
  ('gr.save', 1, 'company', 'do_gr_save', 'inventory.receive', 'payload', 'normal', false, false, false, 500,
   '{receipt,version,branch,warehouse,supplier,order,date,currency,rate_basis,rate,rate_reference,note,lines}', true, NULL, NULL, '{}'),
  ('gr.delete', 1, 'company', 'do_gr_delete', 'inventory.receive', 'entity', 'normal', false, false, false, 1, '{receipt,version}', true, NULL, NULL, '{}'),
  ('gr.post', 1, 'company', 'do_gr_post', 'inventory.receive', 'entity', 'high', false, false, false, 500, '{receipt,version}', true, NULL, NULL, '{}'),
  ('gr.reverse', 1, 'company', 'do_gr_reverse_mfa', 'inventory.receive', 'entity', 'high', true, false, false, 500, '{receipt,version,reason,date}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- 9. قراءات أوامر الشراء والاستلام والسطور غير المفوترة ----------------------------------------------
CREATE FUNCTION app.list_purchase_orders(p_q text, p_status text, p_after uuid)
RETURNS TABLE (id uuid, status text, number text, doc_date date, expected_date date, supplier_id uuid, supplier_name text,
  currency text, total_tx numeric, ordered_qty numeric, received_qty numeric, warehouse_id uuid, branch_id uuid, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.receive');
  IF p_status IS NOT NULL AND p_status NOT IN ('draft', 'approved', 'closed') THEN PERFORM app_private.invalid('status'); END IF;
  RETURN QUERY SELECT x.id, x.status, CASE WHEN x.no IS NOT NULL THEN app_private.document_number(x.branch_id, 'purchase_order', x.year, x.no) END,
    x.doc_date, x.expected_date, x.supplier_id, pt.name, x.currency,
    coalesce(x.total_tx, (SELECT sum(round(coalesce((e ->> 'qty')::numeric, 0) * coalesce((e ->> 'price')::numeric, 0), 3) - coalesce((e ->> 'discount')::numeric, 0)) FROM jsonb_array_elements(coalesce(x.body -> 'lines', '[]')) e)),
    CASE WHEN x.status = 'draft' THEN (SELECT coalesce(sum(coalesce((e ->> 'qty')::numeric, 0)), 0) FROM jsonb_array_elements(coalesce(x.body -> 'lines', '[]')) e)
         ELSE (SELECT coalesce(sum(l.qty), 0) FROM app.purchase_order_lines l WHERE l.company_id = c AND l.order_id = x.id) END,
    CASE WHEN x.status = 'draft' THEN 0::numeric ELSE (SELECT coalesce(sum(l.received_qty), 0) FROM app.purchase_order_lines l WHERE l.company_id = c AND l.order_id = x.id) END,
    x.warehouse_id, x.branch_id, x.created_at, x.version
  FROM app.purchase_orders x
  LEFT JOIN app.parties pt ON pt.company_id = x.company_id AND pt.id = x.supplier_id
  WHERE x.company_id = c AND (p_after IS NULL OR x.id < p_after) AND (p_status IS NULL OR x.status = p_status)
    AND (p_q IS NULL OR app_private.q_match(p_q, CASE WHEN x.no IS NOT NULL THEN app_private.document_number(x.branch_id, 'purchase_order', x.year, x.no) END, pt.name, x.note))
    AND app_private.can('inventory.receive', NULL, x.warehouse_id)
  ORDER BY x.id DESC LIMIT 101;
END $$;

CREATE FUNCTION app.read_purchase_order(p_order uuid)
RETURNS TABLE (id uuid, status text, number text, branch_id uuid, warehouse_id uuid, supplier_id uuid, supplier_name text,
  doc_date date, expected_date date, currency text, rate_basis text, rate numeric, rate_reference text, note text,
  lines jsonb, total_tx numeric, links jsonb, prev_id uuid, next_id uuid, approved_at timestamptz, closed_at timestamptz,
  close_reason text, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_orders;
BEGIN
  PERFORM app_private.require_any('inventory.receive');
  SELECT * INTO d FROM app.purchase_orders x WHERE x.company_id = c AND x.id = p_order;
  IF d.id IS NULL OR NOT app_private.can('inventory.receive', NULL, d.warehouse_id) THEN RETURN; END IF;
  RETURN QUERY SELECT d.id, d.status, CASE WHEN d.no IS NOT NULL THEN app_private.document_number(d.branch_id, 'purchase_order', d.year, d.no) END,
    d.branch_id, d.warehouse_id, d.supplier_id, (SELECT pt.name FROM app.parties pt WHERE pt.company_id = c AND pt.id = d.supplier_id),
    d.doc_date, d.expected_date, d.currency, d.rate_basis, d.rate, d.rate_reference, d.note,
    CASE WHEN d.status = 'draft' THEN
      (SELECT coalesce(jsonb_agg(e || jsonb_build_object('product_name', pr.name, 'label', v.label, 'unit_name', u.unit, 'factor', coalesce(u.factor, 1), 'base_unit', pr.base_unit) ORDER BY g.n), '[]')
       FROM jsonb_array_elements(coalesce(d.body -> 'lines', '[]')) WITH ORDINALITY AS g (e, n)
       LEFT JOIN app.product_variants v ON v.company_id = c AND v.id = (g.e ->> 'variant')::uuid
       LEFT JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
       LEFT JOIN app.variant_units u ON u.company_id = c AND u.id = (g.e ->> 'unit')::uuid)
    ELSE
      (SELECT coalesce(jsonb_agg(jsonb_build_object('line_no', l.line_no, 'variant', l.variant_id, 'unit', l.unit_id, 'factor', l.factor,
         'qty', l.qty, 'received_qty', l.received_qty, 'remaining_qty', CASE WHEN d.status = 'closed' THEN 0 ELSE l.qty - l.received_qty END,
         'price', l.price, 'discount', l.discount, 'net', l.net_tx, 'note', l.note,
         'product_name', pr.name, 'label', v.label, 'unit_name', u.unit, 'base_unit', pr.base_unit,
         'track_lot', pr.track_lot, 'track_serial', pr.track_serial) ORDER BY l.line_no), '[]')
       FROM app.purchase_order_lines l
       JOIN app.product_variants v ON v.company_id = l.company_id AND v.id = l.variant_id
       JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
       LEFT JOIN app.variant_units u ON u.company_id = l.company_id AND u.id = l.unit_id
       WHERE l.company_id = c AND l.order_id = d.id)
    END,
    d.total_tx,
    jsonb_build_object(
      'receipts', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'status', g.status, 'number', CASE WHEN g.no IS NOT NULL THEN app_private.document_number(g.branch_id, 'purchase_receipt', g.year, g.no) END) ORDER BY g.id DESC), '[]')
                   FROM app.purchase_receipts g WHERE g.company_id = c AND g.order_id = d.id),
      'invoices', (SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('id', iv.id, 'number', app_private.document_number(iv.branch_id, 'purchase_invoice', iv.year, iv.no))), '[]')
                   FROM app.purchase_invoice_lines il JOIN app.purchase_receipts g ON g.company_id = il.company_id AND g.id = il.receipt_id
                   JOIN app.purchase_invoices iv ON iv.company_id = il.company_id AND iv.id = il.invoice_id
                   WHERE il.company_id = c AND g.order_id = d.id)),
    (SELECT x.id FROM app.purchase_orders x WHERE x.company_id = c AND x.id > d.id AND app_private.can('inventory.receive', NULL, x.warehouse_id) ORDER BY x.id LIMIT 1),
    (SELECT x.id FROM app.purchase_orders x WHERE x.company_id = c AND x.id < d.id AND app_private.can('inventory.receive', NULL, x.warehouse_id) ORDER BY x.id DESC LIMIT 1),
    d.approved_at, d.closed_at, d.close_reason, d.created_at, d.version;
END $$;

CREATE FUNCTION app.list_purchase_receipts(p_q text, p_status text, p_after uuid)
RETURNS TABLE (id uuid, status text, number text, doc_date date, supplier_id uuid, supplier_name text, order_id uuid, order_number text,
  currency text, total_tx numeric, total_base numeric, uninvoiced_qty numeric, warehouse_id uuid, branch_id uuid, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.receive');
  IF p_status IS NOT NULL AND p_status NOT IN ('draft', 'posted', 'reversed') THEN PERFORM app_private.invalid('status'); END IF;
  RETURN QUERY SELECT x.id, x.status, CASE WHEN x.no IS NOT NULL THEN app_private.document_number(x.branch_id, 'purchase_receipt', x.year, x.no) END,
    x.doc_date, x.supplier_id, pt.name, x.order_id,
    CASE WHEN o.no IS NOT NULL THEN app_private.document_number(o.branch_id, 'purchase_order', o.year, o.no) END,
    x.currency, x.total_tx, x.total_base,
    CASE WHEN x.status = 'posted' THEN (SELECT coalesce(sum(l.qty - l.invoiced_qty), 0) FROM app.purchase_receipt_lines l WHERE l.company_id = c AND l.receipt_id = x.id) ELSE 0::numeric END,
    x.warehouse_id, x.branch_id, x.created_at, x.version
  FROM app.purchase_receipts x
  LEFT JOIN app.parties pt ON pt.company_id = x.company_id AND pt.id = x.supplier_id
  LEFT JOIN app.purchase_orders o ON o.company_id = x.company_id AND o.id = x.order_id
  WHERE x.company_id = c AND (p_after IS NULL OR x.id < p_after) AND (p_status IS NULL OR x.status = p_status)
    AND (p_q IS NULL OR app_private.q_match(p_q, CASE WHEN x.no IS NOT NULL THEN app_private.document_number(x.branch_id, 'purchase_receipt', x.year, x.no) END, pt.name, x.note))
    AND app_private.can('inventory.receive', NULL, x.warehouse_id)
  ORDER BY x.id DESC LIMIT 101;
END $$;

CREATE FUNCTION app.read_purchase_receipt(p_receipt uuid)
RETURNS TABLE (id uuid, status text, number text, branch_id uuid, warehouse_id uuid, supplier_id uuid, supplier_name text,
  order_id uuid, order_number text, doc_date date, currency text, rate_basis text, rate numeric, rate_reference text, note text,
  lines jsonb, total_tx numeric, total_base numeric, links jsonb, prev_id uuid, next_id uuid,
  posted_at timestamptz, reversed_at timestamptz, reversal_reason text, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_receipts;
BEGIN
  PERFORM app_private.require_any('inventory.receive');
  SELECT * INTO d FROM app.purchase_receipts x WHERE x.company_id = c AND x.id = p_receipt;
  IF d.id IS NULL OR NOT app_private.can('inventory.receive', NULL, d.warehouse_id) THEN RETURN; END IF;
  RETURN QUERY SELECT d.id, d.status, CASE WHEN d.no IS NOT NULL THEN app_private.document_number(d.branch_id, 'purchase_receipt', d.year, d.no) END,
    d.branch_id, d.warehouse_id, d.supplier_id, (SELECT pt.name FROM app.parties pt WHERE pt.company_id = c AND pt.id = d.supplier_id),
    d.order_id, (SELECT app_private.document_number(o.branch_id, 'purchase_order', o.year, o.no) FROM app.purchase_orders o WHERE o.company_id = c AND o.id = d.order_id AND o.no IS NOT NULL),
    d.doc_date, d.currency, d.rate_basis, d.rate, d.rate_reference, d.note,
    CASE WHEN d.status = 'draft' THEN
      (SELECT coalesce(jsonb_agg(e || jsonb_build_object('product_name', pr.name, 'label', v.label, 'unit_name', u.unit, 'factor', coalesce(u.factor, 1),
         'base_unit', pr.base_unit, 'track_lot', pr.track_lot, 'track_serial', pr.track_serial) ORDER BY g.n), '[]')
       FROM jsonb_array_elements(coalesce(d.body -> 'lines', '[]')) WITH ORDINALITY AS g (e, n)
       LEFT JOIN app.product_variants v ON v.company_id = c AND v.id = (g.e ->> 'variant')::uuid
       LEFT JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
       LEFT JOIN app.variant_units u ON u.company_id = c AND u.id = (g.e ->> 'unit')::uuid)
    ELSE
      (SELECT coalesce(jsonb_agg(jsonb_build_object('line_no', l.line_no, 'order_line_no', l.order_line_no, 'variant', l.variant_id, 'unit', l.unit_id,
         'factor', l.factor, 'qty', l.qty, 'invoiced_qty', l.invoiced_qty, 'uninvoiced_qty', l.qty - l.invoiced_qty,
         'price', l.price, 'value_base', l.value_base, 'note', l.note,
         'product_name', pr.name, 'label', v.label, 'unit_name', u.unit, 'base_unit', pr.base_unit) ORDER BY l.line_no), '[]')
       FROM app.purchase_receipt_lines l
       JOIN app.product_variants v ON v.company_id = l.company_id AND v.id = l.variant_id
       JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
       LEFT JOIN app.variant_units u ON u.company_id = l.company_id AND u.id = l.unit_id
       WHERE l.company_id = c AND l.receipt_id = d.id)
    END,
    d.total_tx, d.total_base,
    jsonb_build_object(
      'entries', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', j.id, 'kind', j.kind, 'event', j.event_key) ORDER BY j.entry_seq), '[]')
                  FROM app.journal_entries j WHERE j.company_id = c AND j.source_type = 'purchase_receipt' AND j.source_id = d.id),
      'invoices', (SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('id', iv.id, 'number', app_private.document_number(iv.branch_id, 'purchase_invoice', iv.year, iv.no))), '[]')
                   FROM app.purchase_invoice_lines il JOIN app.purchase_invoices iv ON iv.company_id = il.company_id AND iv.id = il.invoice_id
                   WHERE il.company_id = c AND il.receipt_id = d.id),
      'stock_document', d.stock_document_id, 'reversal_stock_document', d.reversal_stock_document_id),
    (SELECT x.id FROM app.purchase_receipts x WHERE x.company_id = c AND x.id > d.id AND app_private.can('inventory.receive', NULL, x.warehouse_id) ORDER BY x.id LIMIT 1),
    (SELECT x.id FROM app.purchase_receipts x WHERE x.company_id = c AND x.id < d.id AND app_private.can('inventory.receive', NULL, x.warehouse_id) ORDER BY x.id DESC LIMIT 1),
    d.posted_at, d.reversed_at, d.reversal_reason, d.created_at, d.version;
END $$;

-- سطور الاستلامات المرحّلة غير المفوترة لمورد معين (لزر «من استلام» في فاتورة الشراء)
CREATE FUNCTION app.list_open_receipt_lines(p_supplier uuid, p_after uuid)
RETURNS TABLE (receipt_id uuid, receipt_number text, doc_date date, warehouse_id uuid, currency text, rate numeric,
  line_no smallint, variant_id uuid, product_name text, label text, unit_id uuid, unit_name text, factor numeric,
  base_unit text, qty numeric, invoiced_qty numeric, uninvoiced_qty numeric, price numeric, value_base numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.receive');
  RETURN QUERY SELECT g.id, app_private.document_number(g.branch_id, 'purchase_receipt', g.year, g.no), g.doc_date, g.warehouse_id, g.currency, g.rate,
    l.line_no, l.variant_id, pr.name, v.label, l.unit_id, u.unit, l.factor, pr.base_unit,
    l.qty, l.invoiced_qty, l.qty - l.invoiced_qty, l.price, l.value_base
  FROM app.purchase_receipts g
  JOIN app.purchase_receipt_lines l ON l.company_id = g.company_id AND l.receipt_id = g.id
  JOIN app.product_variants v ON v.company_id = l.company_id AND v.id = l.variant_id
  JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
  LEFT JOIN app.variant_units u ON u.company_id = l.company_id AND u.id = l.unit_id
  WHERE g.company_id = c AND g.status = 'posted' AND (p_supplier IS NULL OR g.supplier_id = p_supplier)
    AND l.qty > l.invoiced_qty AND (p_after IS NULL OR g.id < p_after)
    AND app_private.can('inventory.receive', NULL, g.warehouse_id)
  ORDER BY g.id DESC, l.line_no LIMIT 101;
END $$;

GRANT EXECUTE ON FUNCTION app.list_purchase_orders(text, text, uuid), app.read_purchase_order(uuid),
  app.list_purchase_receipts(text, text, uuid), app.read_purchase_receipt(uuid), app.list_open_receipt_lines(uuid, uuid) TO qayd_app;
