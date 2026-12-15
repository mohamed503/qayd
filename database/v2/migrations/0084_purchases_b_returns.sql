-- R6-4 الجزء ب (مرتجع المشتريات B11، وتحديث قراءة وعكس فاتورة الشراء بالروابط الحقيقية):
-- المرتجع مرتبط بفاتورة مرحّلة، كميته ≤ المتبقي (RETURN_EXCEEDS)، بسعر وصرف الفاتورة المجمَّدين والضريبة النسبية،
-- إشعار مدين مخصص تلقائياً لبند الفاتورة المفتوح، إخراج مخزون بالتكلفة الفعلية، والفرق إلى purchase_variance،
-- ولا يحجز supplier_no، مع عكس برمز التحقق.
SET LOCAL ROLE qayd_owner;

-- 1. جداول مرتجع المشتريات -------------------------------------------------------------------------
CREATE TABLE app.purchase_returns (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id uuid NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'reversed')),
  invoice_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  supplier_id uuid NOT NULL,
  doc_date date NOT NULL,
  currency text NOT NULL,
  rate numeric(18,8) NOT NULL CHECK (rate > 0),
  reason text,
  note text,
  body jsonb NOT NULL DEFAULT '{}'::jsonb,
  goods_tx numeric(14,3),
  tax_tx numeric(14,3),
  total_tx numeric(14,3),
  goods_base numeric(14,3),
  total_base numeric(14,3),
  stock_cost_base numeric(14,3),
  variance_base numeric(14,3),
  year smallint,
  no bigint,
  stock_document_id uuid,
  reversal_stock_document_id uuid,
  posted_by uuid,
  posted_at timestamptz,
  reversed_by uuid,
  reversed_at timestamptz,
  reversal_reason text,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, invoice_id) REFERENCES app.purchase_invoices (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, supplier_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, stock_document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, reversal_stock_document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((status = 'draft' AND no IS NULL AND total_tx IS NULL) OR (status <> 'draft' AND no IS NOT NULL AND total_tx IS NOT NULL)),
  CHECK (status <> 'reversed' OR (reversed_at IS NOT NULL AND reversal_reason IS NOT NULL AND reversal_stock_document_id IS NOT NULL))
);
CREATE UNIQUE INDEX purchase_returns_no ON app.purchase_returns (company_id, branch_id, year, no) WHERE no IS NOT NULL;
CREATE INDEX purchase_returns_list ON app.purchase_returns (company_id, id DESC);
CREATE INDEX purchase_returns_inv ON app.purchase_returns (company_id, invoice_id);
ALTER TABLE app.purchase_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.purchase_returns FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.purchase_returns FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.purchase_returns FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.purchase_returns FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'created_by', 'created_at');

CREATE TABLE app.purchase_return_lines (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  return_id uuid NOT NULL,
  line_no smallint NOT NULL CHECK (line_no > 0),
  invoice_id uuid NOT NULL,
  invoice_line_no smallint NOT NULL,
  variant_id uuid NOT NULL,
  unit_id uuid,
  factor numeric(12,4) NOT NULL DEFAULT 1 CHECK (factor > 0),
  qty numeric(12,3) NOT NULL CHECK (qty > 0),
  price numeric(14,3) NOT NULL CHECK (price >= 0),
  net_tx numeric(14,3) NOT NULL CHECK (net_tx >= 0),
  tax_tx numeric(14,3) NOT NULL CHECK (tax_tx >= 0),
  value_base numeric(14,3) NOT NULL CHECK (value_base >= 0),
  stock_cost_base numeric(14,3) NOT NULL CHECK (stock_cost_base >= 0),
  warehouse_id uuid NOT NULL,
  note text,
  PRIMARY KEY (company_id, return_id, line_no),
  FOREIGN KEY (company_id, return_id) REFERENCES app.purchase_returns (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, invoice_id, invoice_line_no) REFERENCES app.purchase_invoice_lines (company_id, invoice_id, line_no) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, unit_id) REFERENCES app.variant_units (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, warehouse_id) REFERENCES app.warehouses (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX purchase_return_lines_inv ON app.purchase_return_lines (company_id, invoice_id, invoice_line_no);
ALTER TABLE app.purchase_return_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.purchase_return_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.purchase_return_lines FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));


CREATE INDEX purchase_returns_branch_idx ON app.purchase_returns (company_id, branch_id);
CREATE INDEX purchase_returns_wh_idx ON app.purchase_returns (company_id, warehouse_id);
CREATE INDEX purchase_returns_sup_idx ON app.purchase_returns (company_id, supplier_id);
CREATE INDEX purchase_returns_stock_doc_idx ON app.purchase_returns (company_id, stock_document_id) WHERE stock_document_id IS NOT NULL;
CREATE INDEX purchase_returns_rev_stock_doc_idx ON app.purchase_returns (company_id, reversal_stock_document_id) WHERE reversal_stock_document_id IS NOT NULL;
CREATE INDEX purchase_return_lines_var_idx ON app.purchase_return_lines (company_id, variant_id);
CREATE INDEX purchase_return_lines_unit_idx ON app.purchase_return_lines (company_id, unit_id) WHERE unit_id IS NOT NULL;
CREATE INDEX purchase_return_lines_wh_idx ON app.purchase_return_lines (company_id, warehouse_id);

-- 2. حارس مرتجع المشتريات --------------------------------------------------------------------------
CREATE FUNCTION app_private.guard_purchase_return(p_id text, p_ver jsonb) RETURNS app.purchase_returns
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_id uuid;
  d app.purchase_returns;
BEGIN
  BEGIN
    v_id := p_id::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('return');
  END;
  SELECT * INTO d FROM app.purchase_returns x WHERE x.company_id = c AND x.id = v_id FOR UPDATE;
  IF d.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require('inventory.receive', NULL, d.warehouse_id);
  IF p_ver IS DISTINCT FROM to_jsonb(d.version) THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  RETURN d;
END $$;

-- 3. حفظ مسودة مرتجع المشتريات (purchase_returns.save) ----------------------------------------------
CREATE FUNCTION app_private.do_purchase_return_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_returns;
  inv app.purchase_invoices;
  v_id uuid;
  v_inv_id uuid;
  v_wh uuid;
  v_date date;
  v_reason text := nullif(btrim(coalesce(p ->> 'reason', '')), '');
  v_note text := nullif(btrim(coalesce(p ->> 'note', '')), '');
  v_lines jsonb := coalesce(p -> 'lines', '[]'::jsonb);
  v_clean jsonb := '[]'::jsonb;
  x jsonb;
  il app.purchase_invoice_lines;
  v_lno smallint;
  v_qty numeric(12,3);
  v_lwh uuid;
  v_ver integer;
BEGIN
  IF p ? 'return' AND p ->> 'return' IS NOT NULL THEN
    d := app_private.guard_purchase_return(p ->> 'return', p -> 'version');
    IF d.status <> 'draft' THEN
      RAISE EXCEPTION 'return is %', d.status USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
    END IF;
    v_id := d.id;
  ELSE
    v_id := app_private.new_id();
  END IF;

  BEGIN
    v_inv_id := (p ->> 'invoice')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('invoice');
  END;
  SELECT * INTO inv FROM app.purchase_invoices pi WHERE pi.company_id = c AND pi.id = v_inv_id AND pi.status = 'posted';
  IF inv.id IS NULL THEN
    PERFORM app_private.invalid('invoice');
  END IF;

  IF p ? 'warehouse' AND p ->> 'warehouse' IS NOT NULL THEN
    BEGIN
      v_wh := (p ->> 'warehouse')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      PERFORM app_private.invalid('warehouse');
    END;
  ELSE
    v_wh := inv.warehouse_id;
  END IF;
  PERFORM app_private.require('inventory.receive', NULL, v_wh);
  IF NOT EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND w.id = v_wh AND w.status = 'active') THEN
    PERFORM app_private.invalid('warehouse');
  END IF;

  v_date := app_private.date_arg(p ->> 'date', 'date');
  IF v_date < inv.doc_date THEN
    PERFORM app_private.invalid_why('date', 'BEFORE_DOCUMENT', NULL);
  END IF;
  IF v_reason IS NOT NULL AND char_length(v_reason) > 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN
    PERFORM app_private.invalid('note');
  END IF;

  IF jsonb_typeof(v_lines) <> 'array' OR jsonb_array_length(v_lines) > 500 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR x IN SELECT jsonb_array_elements(v_lines) LOOP
    IF jsonb_typeof(x) <> 'object'
       OR (x - '{invoice_line_no,qty,warehouse,lots,serials,note}'::text[]) <> '{}'::jsonb THEN
      PERFORM app_private.invalid('lines');
    END IF;
    IF jsonb_typeof(x -> 'invoice_line_no') <> 'number' THEN
      PERFORM app_private.invalid('lines');
    END IF;
    v_lno := (x ->> 'invoice_line_no')::smallint;
    SELECT * INTO il FROM app.purchase_invoice_lines l WHERE l.company_id = c AND l.invoice_id = inv.id AND l.line_no = v_lno;
    IF il.line_no IS NULL THEN
      PERFORM app_private.invalid('lines');
    END IF;
    v_qty := app_private.money_arg(x -> 'qty', 'lines');
    IF v_qty IS NULL OR v_qty <= 0 THEN
      PERFORM app_private.invalid('lines');
    END IF;
    v_lwh := v_wh;
    IF x ? 'warehouse' AND x -> 'warehouse' <> 'null'::jsonb AND nullif(x ->> 'warehouse', '') IS NOT NULL THEN
      BEGIN
        v_lwh := (x ->> 'warehouse')::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        PERFORM app_private.invalid('lines');
      END;
      IF NOT EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND w.id = v_lwh AND w.status = 'active') THEN
        PERFORM app_private.invalid('lines');
      END IF;
    END IF;
    v_clean := v_clean || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'invoice_line_no', v_lno, 'qty', v_qty, 'warehouse', v_lwh,
      'lots', x -> 'lots', 'serials', x -> 'serials',
      'note', nullif(btrim(coalesce(x ->> 'note', '')), '')
    )));
  END LOOP;

  IF d.id IS NULL THEN
    INSERT INTO app.purchase_returns (company_id, id, invoice_id, branch_id, warehouse_id, supplier_id, doc_date, currency, rate, reason, note, body, created_by, updated_by)
    VALUES (c, v_id, inv.id, inv.branch_id, v_wh, inv.supplier_id, v_date, inv.currency, inv.rate, v_reason, v_note,
      jsonb_build_object('lines', v_clean), app.user_id(), app.user_id())
    RETURNING version INTO v_ver;
  ELSE
    UPDATE app.purchase_returns x SET invoice_id = inv.id, branch_id = inv.branch_id, warehouse_id = v_wh, supplier_id = inv.supplier_id,
      doc_date = v_date, currency = inv.currency, rate = inv.rate, reason = v_reason, note = v_note,
      body = jsonb_build_object('lines', v_clean), updated_by = app.user_id()
    WHERE x.company_id = c AND x.id = v_id RETURNING x.version INTO v_ver;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_return_saved', v_id);
  RETURN app_private.res('purchase_return', v_id, v_ver);
END $$;

-- 4. حذف مسودة مرتجع المشتريات (purchase_returns.delete) --------------------------------------------
CREATE FUNCTION app_private.do_purchase_return_delete(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_returns;
BEGIN
  d := app_private.guard_purchase_return(p ->> 'return', p -> 'version');
  IF d.status <> 'draft' THEN
    RAISE EXCEPTION 'return is %', d.status USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
  END IF;
  DELETE FROM app.purchase_returns x WHERE x.company_id = c AND x.id = d.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_return_deleted', d.id);
  RETURN app_private.res('purchase_return', d.id, d.version);
END $$;

-- 5. ترحيل مرتجع المشتريات (purchase_returns.post، B11) ---------------------------------------------
CREATE FUNCTION app_private.do_purchase_return_post(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_returns;
  inv app.purchase_invoices;
  v_base_cur text;
  v_lines jsonb;
  v_n integer;
  v_reason text := nullif(btrim(coalesce(p ->> 'reason', '')), '');
  x jsonb;
  il app.purchase_invoice_lines;
  v_lno smallint;
  v_qty numeric(12,3);
  v_prev_ret numeric(12,3);
  v_sum_ret jsonb := '{}'::jsonb;
  v_lwh uuid;
  v_bq numeric;
  v_orig_qty numeric;
  v_line_net numeric(14,3);
  v_line_tax numeric(14,3);
  v_line_val numeric(14,3);
  v_goods_tx numeric(14,3) := 0;
  v_tax_tx numeric(14,3) := 0;
  v_total_tx numeric(14,3) := 0;
  v_goods_base numeric(14,3) := 0;
  v_total_base numeric(14,3) := 0;
  v_stock_cost numeric(14,3) := 0;
  v_var_base numeric(14,3) := 0;
  v_key text;
  cur jsonb;
  acc jsonb := '{}'::jsonb;
  l jsonb := '[]'::jsonb;
  v_doc uuid := app_private.new_id();
  v_year integer;
  v_no bigint;
  v_desc text;
  v_entry uuid;
  v_dr_item uuid;
  v_cr_item record;
  v_left numeric(14,3);
  v_take numeric(14,3);
  w record;
  v_inv jsonb;
  v_m_cost numeric(14,3);
  v_var_qty numeric;
  v_line_cost numeric(14,3);
  i integer;
  v_ver integer;
BEGIN
  d := app_private.guard_purchase_return(p ->> 'return', p -> 'version');
  IF d.status <> 'draft' THEN
    RAISE EXCEPTION 'return is %', d.status USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
  END IF;
  SELECT * INTO inv FROM app.purchase_invoices pi WHERE pi.company_id = c AND pi.id = d.invoice_id FOR UPDATE;
  IF inv.id IS NULL OR inv.status <> 'posted' THEN
    PERFORM app_private.invalid('invoice');
  END IF;
  IF d.doc_date < inv.doc_date THEN
    PERFORM app_private.invalid_why('date', 'BEFORE_DOCUMENT', NULL);
  END IF;
  v_lines := coalesce(d.body -> 'lines', '[]'::jsonb);
  IF jsonb_typeof(v_lines) <> 'array' OR jsonb_array_length(v_lines) = 0 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  v_n := jsonb_array_length(v_lines);

  -- قفل متزامن وفحص المتبقي القابل للإرجاع لكل سطر فاتورة (RETURN_EXCEEDS)
  FOR i IN 1 .. v_n LOOP
    x := v_lines -> (i - 1);
    v_lno := (x ->> 'invoice_line_no')::smallint;
    v_qty := (x ->> 'qty')::numeric(12,3);
    v_sum_ret := jsonb_set(v_sum_ret, ARRAY[v_lno::text], to_jsonb(coalesce((v_sum_ret ->> v_lno::text)::numeric, 0) + v_qty));
  END LOOP;
  FOR w IN SELECT e.key::smallint AS lno, (e.value #>> '{}')::numeric AS want_qty FROM jsonb_each(v_sum_ret) e LOOP
    SELECT * INTO il FROM app.purchase_invoice_lines pl WHERE pl.company_id = c AND pl.invoice_id = inv.id AND pl.line_no = w.lno;
    IF il.line_no IS NULL THEN
      PERFORM app_private.invalid('lines');
    END IF;
    SELECT coalesce(sum(rl.qty), 0) INTO v_prev_ret
    FROM app.purchase_return_lines rl
    JOIN app.purchase_returns pr ON pr.company_id = rl.company_id AND pr.id = rl.return_id
    WHERE rl.company_id = c AND rl.invoice_id = inv.id AND rl.invoice_line_no = w.lno AND pr.status = 'posted';
    IF v_prev_ret + w.want_qty > il.qty + il.bonus_qty THEN
      RAISE EXCEPTION 'return qty exceeds remaining invoice qty' USING ERRCODE = 'QDSTA', DETAIL = 'RETURN_EXCEEDS';
    END IF;
  END LOOP;

  -- تجميع حركات الخروج للمخزون (الكمية سالبة في stock_apply لحركة purchase_return)
  FOR i IN 1 .. v_n LOOP
    x := v_lines -> (i - 1);
    v_lno := (x ->> 'invoice_line_no')::smallint;
    v_qty := (x ->> 'qty')::numeric(12,3);
    SELECT * INTO il FROM app.purchase_invoice_lines pl WHERE pl.company_id = c AND pl.invoice_id = inv.id AND pl.line_no = v_lno;
    v_lwh := coalesce((x ->> 'warehouse')::uuid, d.warehouse_id);
    v_bq := v_qty * il.factor;
    v_orig_qty := il.qty + il.bonus_qty;
    v_line_net := round(il.net_tx * v_qty / v_orig_qty, 3);
    v_line_tax := round(il.tax * v_qty / v_orig_qty, 3);
    v_line_val := round(il.value_base * v_qty / v_orig_qty, 3);
    v_goods_tx := v_goods_tx + v_line_net;
    v_tax_tx := v_tax_tx + v_line_tax;
    v_goods_base := v_goods_base + v_line_val;

    v_key := v_lwh::text || ':' || il.variant_id::text;
    cur := coalesce(acc -> v_key, jsonb_build_object('warehouse', v_lwh, 'variant', il.variant_id, 'qty', 0, 'lots', '[]'::jsonb, 'serials', '[]'::jsonb));
    acc := jsonb_set(acc, ARRAY[v_key], cur || jsonb_build_object(
      'qty', (cur ->> 'qty')::numeric - v_bq,
      'lots', (cur -> 'lots') || coalesce(x -> 'lots', '[]'::jsonb),
      'serials', (cur -> 'serials') || coalesce(x -> 'serials', '[]'::jsonb)
    ));
  END LOOP;

  v_total_tx := v_goods_tx + v_tax_tx;
  IF v_total_tx <= 0 THEN
    PERFORM app_private.invalid_why('lines', 'ZERO_TOTAL', NULL);
  END IF;
  v_total_base := v_goods_base + round(v_tax_tx * inv.rate, 3);

  FOR v_key, cur IN SELECT e.key, e.value FROM jsonb_each(acc) e ORDER BY e.key LOOP
    l := l || jsonb_build_array(jsonb_build_object('warehouse', cur -> 'warehouse', 'variant', cur -> 'variant', 'qty', cur -> 'qty')
      || CASE WHEN jsonb_array_length(cur -> 'lots') > 0 THEN jsonb_build_object('lots', cur -> 'lots') ELSE '{}' END
      || CASE WHEN jsonb_array_length(cur -> 'serials') > 0 THEN jsonb_build_object('serials', cur -> 'serials') ELSE '{}' END);
  END LOOP;

  FOR w IN SELECT DISTINCT (e ->> 'warehouse')::uuid AS wh FROM jsonb_array_elements(l) e LOOP
    PERFORM app_private.require('inventory.receive', NULL, w.wh);
  END LOOP;

  SELECT co.base_currency INTO v_base_cur FROM app.companies co WHERE co.id = c;
  v_year := extract(year FROM d.doc_date)::integer;
  v_no := app_private.next_document_no(d.branch_id, 'purchase_return', v_year);
  v_desc := 'مرتجع مشتريات ' || app_private.document_number(d.branch_id, 'purchase_return', v_year, v_no);

  -- 1) إخراج المخزون بالتكلفة الفعلية
  PERFORM app_private.stock_apply(v_doc, 'purchase_return', false, l);
  PERFORM app_private.stock_document(v_doc, 'purchase_return', d.branch_id, p_op, NULL);

  -- 2) قيد إخراج المخزون (D grni / C inventory) لكل مخزن بالتكلفة الفعلية المخرجة
  FOR w IN SELECT m.warehouse_id AS wh, sum(abs(m.value_delta)) AS v
           FROM app.stock_movements m WHERE m.company_id = c AND m.document_id = v_doc GROUP BY 1 HAVING sum(abs(m.value_delta)) > 0 ORDER BY 1 LOOP
    v_stock_cost := v_stock_cost + w.v;
    SELECT jsonb_object_agg(r.key, w.wh) INTO v_inv FROM app.posting_roles r WHERE r.control_kind = 'inventory';
    PERFORM app_private.ledger_post(p_op, 'purchase_return_stock', 'purchase_return', d.id, d.doc_date, d.branch_id,
      jsonb_build_object('amount', w.v), '{}', jsonb_build_object('warehouses', v_inv, 'description', v_desc));
  END LOOP;

  -- 3) قيد الإشعار المدين للمورد بسعر الفاتورة المجمَّد (D payables / C grni + C tax_recoverable)
  v_entry := app_private.ledger_post(p_op, 'purchase_return_credit', 'purchase_return', d.id, d.doc_date, d.branch_id,
    jsonb_build_object('goods', v_goods_tx, 'tax', v_tax_tx, 'total', v_total_tx), '{}',
    app_private.subledger_context(NULL, NULL, inv.supplier_id) || jsonb_build_object('currency', inv.currency, 'description', v_desc)
    || CASE WHEN inv.currency <> v_base_cur THEN jsonb_strip_nulls(jsonb_build_object('rate', inv.rate, 'rate_type', coalesce(inv.ref_rate_type, inv.rate_basis))) ELSE '{}' END);

  -- التخصيص التلقائي لبند الإشعار المدين على بنود الفاتورة المفتوحة (إن وُجدت)، والباقي رصيد مدين
  SELECT o.id INTO v_dr_item FROM app.open_items o WHERE o.company_id = c AND o.entry_id = v_entry AND o.party_id = inv.supplier_id AND o.side = 'debit' ORDER BY o.line_no LIMIT 1;
  IF v_dr_item IS NOT NULL THEN
    v_left := v_total_tx;
    FOR v_cr_item IN
      SELECT o.id, o.open_tx FROM app.open_items o
      JOIN app.journal_entries j ON j.company_id = o.company_id AND j.id = o.entry_id
      WHERE o.company_id = c AND j.source_type = 'purchase_invoice' AND j.source_id = inv.id AND j.kind = 'event'
        AND o.party_id = inv.supplier_id AND o.side = 'credit' AND o.open_tx > 0 AND o.currency = inv.currency
      ORDER BY o.id FOR UPDATE OF o
    LOOP
      EXIT WHEN v_left <= 0;
      v_take := least(v_left, v_cr_item.open_tx);
      PERFORM app_private.allocate_items(p_op, v_dr_item, v_cr_item.id, v_take, 'payment', NULL, 'return', d.branch_id);
      v_left := v_left - v_take;
    END LOOP;
  END IF;

  -- 4) قيد فرق التكلفة بين قيمة المرتجع بسعر الفاتورة (v_goods_base) وتكلفة الإخراج الفعلية (v_stock_cost) إلى purchase_variance
  -- لاحظ: grni دائن بـ v_goods_base (من purchase_return_credit) ومدين بـ v_stock_cost (من purchase_return_stock).
  -- لإغلاق grni إلى 0:
  --   إذا v_goods_base > v_stock_cost: نزيد مدين grni بـ (v_goods_base - v_stock_cost) ودائن purchase_variance (direction = 'credit')
  --   إذا v_stock_cost > v_goods_base: نزيد دائن grni بـ (v_stock_cost - v_goods_base) ومدين purchase_variance (direction = 'debit')
  v_var_base := v_stock_cost - v_goods_base;
  IF v_var_base > 0 THEN
    PERFORM app_private.ledger_post(p_op, 'purchase_variance', 'purchase_return', d.id, d.doc_date, d.branch_id,
      jsonb_build_object('amount', v_var_base), jsonb_build_object('target', 'variance', 'direction', 'debit'),
      jsonb_build_object('description', v_desc || ' · فرق تكلفة مرتجع'));
  ELSIF v_var_base < 0 THEN
    PERFORM app_private.ledger_post(p_op, 'purchase_variance', 'purchase_return', d.id, d.doc_date, d.branch_id,
      jsonb_build_object('amount', abs(v_var_base)), jsonb_build_object('target', 'variance', 'direction', 'credit'),
      jsonb_build_object('description', v_desc || ' · فرق تكلفة مرتجع'));
  END IF;

  -- تسجيل سطور المرتجع
  FOR i IN 1 .. v_n LOOP
    x := v_lines -> (i - 1);
    v_lno := (x ->> 'invoice_line_no')::smallint;
    v_qty := (x ->> 'qty')::numeric(12,3);
    SELECT * INTO il FROM app.purchase_invoice_lines pl WHERE pl.company_id = c AND pl.invoice_id = inv.id AND pl.line_no = v_lno;
    v_lwh := coalesce((x ->> 'warehouse')::uuid, d.warehouse_id);
    v_orig_qty := il.qty + il.bonus_qty;
    v_line_net := round(il.net_tx * v_qty / v_orig_qty, 3);
    v_line_tax := round(il.tax * v_qty / v_orig_qty, 3);
    v_line_val := round(il.value_base * v_qty / v_orig_qty, 3);
    SELECT abs(m.value_delta), abs(m.qty_delta) INTO v_m_cost, v_var_qty
    FROM app.stock_movements m WHERE m.company_id = c AND m.document_id = v_doc AND m.warehouse_id = v_lwh AND m.variant_id = il.variant_id LIMIT 1;
    v_line_cost := CASE WHEN coalesce(v_var_qty, 0) > 0 THEN round(v_m_cost * (v_qty * il.factor) / v_var_qty, 3) ELSE 0 END;

    INSERT INTO app.purchase_return_lines (company_id, return_id, line_no, invoice_id, invoice_line_no, variant_id, unit_id, factor,
      qty, price, net_tx, tax_tx, value_base, stock_cost_base, warehouse_id, note)
    VALUES (c, d.id, i, inv.id, v_lno, il.variant_id, il.unit_id, il.factor,
      v_qty, il.price, v_line_net, v_line_tax, v_line_val, v_line_cost, v_lwh, x ->> 'note');
  END LOOP;

  UPDATE app.purchase_returns x SET status = 'posted', goods_tx = v_goods_tx, tax_tx = v_tax_tx, total_tx = v_total_tx,
    goods_base = v_goods_base, total_base = v_total_base, stock_cost_base = v_stock_cost, variance_base = v_var_base,
    year = v_year, no = v_no, stock_document_id = v_doc, reason = coalesce(v_reason, x.reason),
    posted_by = app.user_id(), posted_at = now(), updated_by = app.user_id()
  WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_return_posted', d.id);
  RETURN app_private.res('purchase_return', d.id, v_ver);
END $$;

-- 6. عكس مرتجع المشتريات برمز التحقق (purchase_returns.reverse) -------------------------------------
CREATE FUNCTION app_private.do_purchase_return_reverse(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_returns;
  v_reason text := btrim(coalesce(p ->> 'reason', ''));
  v_date date;
  v_items uuid[];
  e record;
  l jsonb;
  w uuid;
  v_doc uuid := app_private.new_id();
  v_ver integer;
BEGIN
  d := app_private.guard_purchase_return(p ->> 'return', p -> 'version');
  IF d.status <> 'posted' THEN
    RAISE EXCEPTION 'return is %', d.status USING ERRCODE = 'QDSTA', DETAIL = CASE d.status WHEN 'reversed' THEN 'ALREADY_REVERSED' ELSE 'NOT_POSTED' END;
  END IF;
  IF char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  v_date := CASE WHEN p ? 'date' THEN app_private.date_arg(p ->> 'date', 'date') ELSE app_private.op_date(p_op) END;
  IF v_date < d.doc_date THEN
    PERFORM app_private.invalid_why('date', 'BEFORE_DOCUMENT', NULL);
  END IF;

  SELECT array_agg(o.id) INTO v_items FROM app.open_items o JOIN app.journal_entries j ON j.company_id = o.company_id AND j.id = o.entry_id
  WHERE o.company_id = c AND j.source_type = 'purchase_return' AND j.source_id = d.id AND j.kind = 'event';
  PERFORM app_private.unreconcile(p_op, coalesce(v_items, '{}'), v_date, v_reason);

  FOR e IN SELECT j.id FROM app.journal_entries j WHERE j.company_id = c AND j.source_type = 'purchase_return' AND j.source_id = d.id AND j.kind = 'event'
           ORDER BY j.entry_seq, j.id LOOP
    PERFORM app_private.ledger_reverse(p_op, e.id, v_date, v_reason, 'purchase_return', d.id);
  END LOOP;

  SELECT jsonb_agg(jsonb_build_object('warehouse', m.warehouse_id, 'variant', m.variant_id, 'qty', -m.qty_delta, 'value', -m.value_delta)
      || coalesce((SELECT jsonb_build_object('lots', jsonb_agg(jsonb_build_object('lot', ml.lot_id, 'qty', abs(ml.qty_delta)) ORDER BY ml.lot_id))
           FROM app.movement_lots ml WHERE ml.company_id = c AND ml.warehouse_id = m.warehouse_id AND ml.variant_id = m.variant_id AND ml.seq = m.seq HAVING count(*) > 0), '{}'::jsonb)
      || coalesce((SELECT jsonb_build_object('serials', jsonb_agg(jsonb_build_object('unit', ms.unit_id) ORDER BY ms.unit_id))
           FROM app.movement_serials ms WHERE ms.company_id = c AND ms.warehouse_id = m.warehouse_id AND ms.variant_id = m.variant_id AND ms.seq = m.seq HAVING count(*) > 0), '{}'::jsonb)
    ORDER BY m.line_no)
  INTO l FROM app.stock_movements m WHERE m.company_id = c AND m.document_id = d.stock_document_id;

  FOR w IN SELECT DISTINCT (x ->> 'warehouse')::uuid FROM jsonb_array_elements(l) x LOOP
    PERFORM app_private.require('inventory.receive', NULL, w);
  END LOOP;
  PERFORM app_private.stock_apply(v_doc, 'purchase_return', true, l);
  PERFORM app_private.stock_document(v_doc, 'purchase_return', d.branch_id, p_op, d.stock_document_id);

  UPDATE app.purchase_returns x SET status = 'reversed', reversed_by = app.user_id(), reversed_at = now(), reversal_reason = v_reason,
    reversal_stock_document_id = v_doc, updated_by = app.user_id()
  WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_return_reversed', d.id);
  RETURN app_private.res('purchase_return', d.id, v_ver);
END $$;

CREATE FUNCTION app_private.do_purchase_return_reverse_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_second_factor();
  RETURN app_private.do_purchase_return_reverse(p_op, p, p_expected);
END $$;

-- 7. تحديث do_purchase_reverse لمنع عكس فاتورة عليها مرتجع أو سند تكاليف مرحّل -----------------------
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
  w uuid;
  v_doc uuid;
  v_vdoc uuid;
  v_ver integer;
BEGIN
  d := app_private.guard_purchase(p ->> 'invoice', p -> 'version');
  IF d.status <> 'posted' THEN
    RAISE EXCEPTION 'invoice is %', d.status USING ERRCODE = 'QDSTA', DETAIL = CASE d.status WHEN 'reversed' THEN 'ALREADY_REVERSED' ELSE 'NOT_POSTED' END;
  END IF;
  IF EXISTS (SELECT 1 FROM app.purchase_returns pr WHERE pr.company_id = c AND pr.invoice_id = d.id AND pr.status = 'posted') THEN
    RAISE EXCEPTION 'invoice has posted purchase returns' USING ERRCODE = 'QDSTA', DETAIL = 'INVOICE_HAS_RETURNS';
  END IF;
  IF EXISTS (SELECT 1 FROM app.landed_cost_invoices lci JOIN app.landed_costs lc ON lc.company_id = lci.company_id AND lc.id = lci.landed_cost_id
             WHERE lci.company_id = c AND lci.invoice_id = d.id AND lc.status = 'posted') THEN
    RAISE EXCEPTION 'invoice has posted landed costs' USING ERRCODE = 'QDSTA', DETAIL = 'INVOICE_HAS_LANDED_COSTS';
  END IF;
  IF char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  v_date := CASE WHEN p ? 'date' THEN app_private.date_arg(p ->> 'date', 'date') ELSE app_private.op_date(p_op) END;
  IF v_date < d.doc_date THEN
    PERFORM app_private.invalid_why('date', 'BEFORE_DOCUMENT', NULL);
  END IF;

  SELECT array_agg(o.id) INTO v_items FROM app.open_items o JOIN app.journal_entries j ON j.company_id = o.company_id AND j.id = o.entry_id
  WHERE o.company_id = c AND j.source_type = 'purchase_invoice' AND j.source_id = d.id AND j.kind = 'event';
  PERFORM app_private.unreconcile(p_op, coalesce(v_items, '{}'), v_date, v_reason);

  FOR e IN SELECT j.id FROM app.journal_entries j WHERE j.company_id = c AND j.source_type = 'purchase_invoice' AND j.source_id = d.id AND j.kind = 'event'
           ORDER BY j.entry_seq, j.id LOOP
    PERFORM app_private.ledger_reverse(p_op, e.id, v_date, v_reason, 'purchase_invoice', d.id);
  END LOOP;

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

  IF d.variance_stock_document_id IS NOT NULL THEN
    v_vdoc := app_private.new_id();
    SELECT jsonb_agg(jsonb_build_object('warehouse', m.warehouse_id, 'variant', m.variant_id, 'value', -m.value_delta) ORDER BY m.line_no)
    INTO l FROM app.stock_movements m WHERE m.company_id = c AND m.document_id = d.variance_stock_document_id;
    IF l IS NOT NULL AND jsonb_array_length(l) > 0 THEN
      FOR w IN SELECT DISTINCT (x ->> 'warehouse')::uuid FROM jsonb_array_elements(l) x LOOP
        PERFORM app_private.require('inventory.receive', NULL, w);
      END LOOP;
      PERFORM app_private.stock_cost_adjust(v_vdoc, l, true);
      PERFORM app_private.stock_document(v_vdoc, 'cost_adjust', d.branch_id, p_op, d.variance_stock_document_id);
    ELSE
      v_vdoc := NULL;
    END IF;
  END IF;

  UPDATE app.purchase_invoices x SET status = 'reversed', reversed_by = app.user_id(), reversed_at = now(), reversal_reason = v_reason,
    reversal_stock_document_id = v_doc, reversal_variance_stock_document_id = v_vdoc, updated_by = app.user_id()
  WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_invoice_reversed', d.id);
  RETURN app_private.res('purchase_invoice', d.id, v_ver);
END $$;

-- 8. تحديث read_purchase_invoice لإرجاع روابط الاستلام والتكاليف والمرتجعات الحقيقية -----------------
CREATE OR REPLACE FUNCTION app.read_purchase_invoice(p_invoice uuid)
RETURNS TABLE (id uuid, status text, number text, branch_id uuid, warehouse_id uuid, supplier_id uuid, supplier_name text, doc_date date, due_date date,
  currency text, rate_basis text, rate numeric, rate_reference text, ref_rate numeric, ref_rate_type text, deviation_pct numeric, supplier_no text,
  settlement text, treasury_id uuid, note text, advances jsonb, draft_rate numeric, lines jsonb, goods_tx numeric, tax_tx numeric, total_tx numeric,
  goods_base numeric, total_base numeric, advance_tx numeric, links jsonb, prev_id uuid, next_id uuid, posted_at timestamptz, reversed_at timestamptz,
  reversal_reason text, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_invoices;
BEGIN
  PERFORM app_private.require_any('inventory.receive');
  SELECT * INTO d FROM app.purchase_invoices x WHERE x.company_id = c AND x.id = p_invoice;
  IF d.id IS NULL OR NOT app_private.can('inventory.receive', NULL, d.warehouse_id) THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT d.id, d.status, CASE WHEN d.no IS NOT NULL THEN app_private.document_number(d.branch_id, 'purchase_invoice', d.year, d.no) END,
    d.branch_id, d.warehouse_id, d.supplier_id, (SELECT pt.name FROM app.parties pt WHERE pt.company_id = c AND pt.id = d.supplier_id), d.doc_date, d.due_date,
    d.currency, d.rate_basis, d.rate, d.rate_reference, d.ref_rate, d.ref_rate_type, d.deviation_pct, d.supplier_no, d.settlement, d.treasury_id, d.note,
    coalesce(d.body -> 'advances', '[]'), (d.body ->> 'rate')::numeric,
    CASE WHEN d.status = 'draft' THEN
      (SELECT coalesce(jsonb_agg(e || jsonb_build_object('product_name', pr.name, 'label', v.label, 'unit_name', u.unit,
         'factor', coalesce(u.factor, 1), 'base_unit', pr.base_unit, 'track_lot', pr.track_lot, 'track_serial', pr.track_serial) ORDER BY g.n), '[]')
       FROM jsonb_array_elements(coalesce(d.body -> 'lines', '[]')) WITH ORDINALITY AS g (e, n)
       LEFT JOIN app.product_variants v ON v.company_id = c AND v.id = (g.e ->> 'variant')::uuid
       LEFT JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
       LEFT JOIN app.variant_units u ON u.company_id = c AND u.id = (g.e ->> 'unit')::uuid)
    ELSE
      (SELECT coalesce(jsonb_agg(jsonb_build_object('line_no', l.line_no, 'variant', l.variant_id, 'unit', l.unit_id, 'qty', l.qty, 'bonus', l.bonus_qty,
         'price', l.price, 'discount', l.discount, 'tax', l.tax, 'net', l.net_tx, 'value_base', l.value_base, 'warehouse', l.warehouse_id, 'note', l.note,
         'receipt', l.receipt_id, 'receipt_line', l.receipt_line_no, 'price_deviation_pct', l.price_deviation_pct, 'match_override_reason', l.match_override_reason,
         'returned_qty', coalesce((SELECT sum(rl.qty) FROM app.purchase_return_lines rl JOIN app.purchase_returns pr2 ON pr2.company_id = rl.company_id AND pr2.id = rl.return_id
            WHERE rl.company_id = c AND rl.invoice_id = d.id AND rl.invoice_line_no = l.line_no AND pr2.status = 'posted'), 0),
         'product_name', pr.name, 'label', v.label, 'unit_name', u.unit, 'factor', l.factor, 'base_unit', pr.base_unit,
         'track_lot', pr.track_lot, 'track_serial', pr.track_serial) ORDER BY l.line_no), '[]')
       FROM app.purchase_invoice_lines l
       JOIN app.product_variants v ON v.company_id = l.company_id AND v.id = l.variant_id
       JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
       LEFT JOIN app.variant_units u ON u.company_id = l.company_id AND u.id = l.unit_id
       WHERE l.company_id = c AND l.invoice_id = d.id)
    END,
    d.goods_tx, d.tax_tx, d.total_tx, d.goods_base, d.total_base, d.advance_tx,
    jsonb_build_object(
      'entries', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', j.id, 'kind', j.kind, 'event', j.event_key) ORDER BY j.entry_seq), '[]')
                  FROM app.journal_entries j WHERE j.company_id = c AND j.source_type = 'purchase_invoice' AND j.source_id = d.id),
      'payment', d.payment_id,
      'stock_document', d.stock_document_id,
      'reversal_stock_document', d.reversal_stock_document_id,
      'variance_stock_document', d.variance_stock_document_id,
      'receipts', (SELECT coalesce(jsonb_agg(DISTINCT jsonb_build_object('id', gr.id, 'number', app_private.document_number(gr.branch_id, 'purchase_receipt', gr.year, gr.no), 'status', gr.status)), '[]')
                   FROM app.purchase_invoice_lines il JOIN app.purchase_receipts gr ON gr.company_id = il.company_id AND gr.id = il.receipt_id
                   WHERE il.company_id = c AND il.invoice_id = d.id AND il.receipt_id IS NOT NULL),
      'landed_costs', (SELECT count(*)::int FROM app.landed_cost_invoices lci JOIN app.landed_costs lc ON lc.company_id = lci.company_id AND lc.id = lci.landed_cost_id
                       WHERE lci.company_id = c AND lci.invoice_id = d.id AND lc.status <> 'reversed'),
      'landed_cost_list', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', lc.id, 'number', CASE WHEN lc.no IS NOT NULL THEN app_private.document_number(lc.branch_id, 'landed_cost', lc.year, lc.no) END, 'status', lc.status, 'total_base', lc.total_base) ORDER BY lc.id DESC), '[]')
                           FROM app.landed_cost_invoices lci JOIN app.landed_costs lc ON lc.company_id = lci.company_id AND lc.id = lci.landed_cost_id
                           WHERE lci.company_id = c AND lci.invoice_id = d.id),
      'returns', (SELECT count(*)::int FROM app.purchase_returns pr WHERE pr.company_id = c AND pr.invoice_id = d.id AND pr.status <> 'reversed'),
      'return_list', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', pr.id, 'number', CASE WHEN pr.no IS NOT NULL THEN app_private.document_number(pr.branch_id, 'purchase_return', pr.year, pr.no) END, 'status', pr.status, 'total_tx', pr.total_tx) ORDER BY pr.id DESC), '[]')
                      FROM app.purchase_returns pr WHERE pr.company_id = c AND pr.invoice_id = d.id)),
    (SELECT x.id FROM app.purchase_invoices x WHERE x.company_id = c AND x.id > d.id AND app_private.can('inventory.receive', NULL, x.warehouse_id) ORDER BY x.id LIMIT 1),
    (SELECT x.id FROM app.purchase_invoices x WHERE x.company_id = c AND x.id < d.id AND app_private.can('inventory.receive', NULL, x.warehouse_id) ORDER BY x.id DESC LIMIT 1),
    d.posted_at, d.reversed_at, d.reversal_reason, d.created_at, d.version;
END $$;

-- 9. تسجيل أوامر المرتجع ----------------------------------------------------------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('purchase_returns.save',    1, 'company', 'do_purchase_return_save',        'inventory.receive', 'payload', 'normal', false, false, false, 500,
   '{return,version,invoice,warehouse,date,reason,note,lines}', true, NULL, NULL, '{}'),
  ('purchase_returns.delete',  1, 'company', 'do_purchase_return_delete',      'inventory.receive', 'entity',  'normal', false, false, false, 1,
   '{return,version}', true, NULL, NULL, '{}'),
  ('purchase_returns.post',    1, 'company', 'do_purchase_return_post',        'inventory.receive', 'entity',  'high',   false, false, false, 500,
   '{return,version,reason}', true, NULL, NULL, '{}'),
  ('purchase_returns.reverse', 1, 'company', 'do_purchase_return_reverse_mfa', 'inventory.receive', 'entity',  'high',   true,  false, false, 500,
   '{return,version,reason,date}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- 10. قراءات مرتجع المشتريات ------------------------------------------------------------------------
CREATE FUNCTION app.list_purchase_returns(p_q text, p_status text, p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, status text, number text, doc_date date, invoice_id uuid, invoice_number text, supplier_id uuid, supplier_name text,
  currency text, total_tx numeric, total_base numeric, warehouse_id uuid, branch_id uuid, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.receive');
  IF p_status IS NOT NULL AND p_status NOT IN ('draft', 'posted', 'reversed') THEN
    PERFORM app_private.invalid('status');
  END IF;
  RETURN QUERY SELECT x.id, x.status, CASE WHEN x.no IS NOT NULL THEN app_private.document_number(x.branch_id, 'purchase_return', x.year, x.no) END,
    x.doc_date, x.invoice_id, app_private.document_number(pi.branch_id, 'purchase_invoice', pi.year, pi.no),
    x.supplier_id, pt.name, x.currency, x.total_tx, x.total_base, x.warehouse_id, x.branch_id, x.created_at, x.version
  FROM app.purchase_returns x
  JOIN app.purchase_invoices pi ON pi.company_id = x.company_id AND pi.id = x.invoice_id
  LEFT JOIN app.parties pt ON pt.company_id = x.company_id AND pt.id = x.supplier_id
  WHERE x.company_id = c AND (p_after IS NULL OR x.id < p_after) AND (p_status IS NULL OR x.status = p_status)
    AND (p_from IS NULL OR x.doc_date >= p_from) AND (p_to IS NULL OR x.doc_date <= p_to)
    AND (p_q IS NULL OR app_private.q_match(p_q, CASE WHEN x.no IS NOT NULL THEN app_private.document_number(x.branch_id, 'purchase_return', x.year, x.no) END,
         app_private.document_number(pi.branch_id, 'purchase_invoice', pi.year, pi.no), pt.name, x.note))
    AND app_private.can('inventory.receive', NULL, x.warehouse_id)
  ORDER BY x.id DESC LIMIT 101;
END $$;

CREATE FUNCTION app.read_purchase_return(p_return uuid)
RETURNS TABLE (id uuid, status text, number text, invoice_id uuid, invoice_number text, branch_id uuid, warehouse_id uuid,
  supplier_id uuid, supplier_name text, doc_date date, currency text, rate numeric, reason text, note text,
  lines jsonb, goods_tx numeric, tax_tx numeric, total_tx numeric, goods_base numeric, total_base numeric,
  stock_cost_base numeric, variance_base numeric, links jsonb, prev_id uuid, next_id uuid,
  posted_at timestamptz, reversed_at timestamptz, reversal_reason text, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_returns;
BEGIN
  PERFORM app_private.require_any('inventory.receive');
  SELECT * INTO d FROM app.purchase_returns x WHERE x.company_id = c AND x.id = p_return;
  IF d.id IS NULL OR NOT app_private.can('inventory.receive', NULL, d.warehouse_id) THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT d.id, d.status, CASE WHEN d.no IS NOT NULL THEN app_private.document_number(d.branch_id, 'purchase_return', d.year, d.no) END,
    d.invoice_id, (SELECT app_private.document_number(pi.branch_id, 'purchase_invoice', pi.year, pi.no) FROM app.purchase_invoices pi WHERE pi.company_id = c AND pi.id = d.invoice_id),
    d.branch_id, d.warehouse_id, d.supplier_id, (SELECT pt.name FROM app.parties pt WHERE pt.company_id = c AND pt.id = d.supplier_id),
    d.doc_date, d.currency, d.rate, d.reason, d.note,
    CASE WHEN d.status = 'draft' THEN
      (SELECT coalesce(jsonb_agg(e || jsonb_build_object('variant', il.variant_id, 'unit', il.unit_id, 'price', il.price, 'factor', il.factor,
         'invoice_qty', il.qty + il.bonus_qty, 'product_name', pr.name, 'label', v.label, 'unit_name', u.unit,
         'base_unit', pr.base_unit, 'track_lot', pr.track_lot, 'track_serial', pr.track_serial) ORDER BY g.n), '[]')
       FROM jsonb_array_elements(coalesce(d.body -> 'lines', '[]')) WITH ORDINALITY AS g (e, n)
       LEFT JOIN app.purchase_invoice_lines il ON il.company_id = c AND il.invoice_id = d.invoice_id AND il.line_no = (g.e ->> 'invoice_line_no')::smallint
       LEFT JOIN app.product_variants v ON v.company_id = c AND v.id = il.variant_id
       LEFT JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
       LEFT JOIN app.variant_units u ON u.company_id = c AND u.id = il.unit_id)
    ELSE
      (SELECT coalesce(jsonb_agg(jsonb_build_object('line_no', l.line_no, 'invoice_line_no', l.invoice_line_no, 'variant', l.variant_id,
         'unit', l.unit_id, 'factor', l.factor, 'qty', l.qty, 'price', l.price, 'net', l.net_tx, 'tax', l.tax_tx,
         'value_base', l.value_base, 'stock_cost_base', l.stock_cost_base, 'warehouse', l.warehouse_id, 'note', l.note,
         'product_name', pr.name, 'label', v.label, 'unit_name', u.unit, 'base_unit', pr.base_unit) ORDER BY l.line_no), '[]')
       FROM app.purchase_return_lines l
       JOIN app.product_variants v ON v.company_id = l.company_id AND v.id = l.variant_id
       JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
       LEFT JOIN app.variant_units u ON u.company_id = l.company_id AND u.id = l.unit_id
       WHERE l.company_id = c AND l.return_id = d.id)
    END,
    d.goods_tx, d.tax_tx, d.total_tx, d.goods_base, d.total_base, d.stock_cost_base, d.variance_base,
    jsonb_build_object(
      'entries', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', j.id, 'kind', j.kind, 'event', j.event_key) ORDER BY j.entry_seq), '[]')
                  FROM app.journal_entries j WHERE j.company_id = c AND j.source_type = 'purchase_return' AND j.source_id = d.id),
      'invoice', d.invoice_id, 'stock_document', d.stock_document_id, 'reversal_stock_document', d.reversal_stock_document_id),
    (SELECT x.id FROM app.purchase_returns x WHERE x.company_id = c AND x.id > d.id AND app_private.can('inventory.receive', NULL, x.warehouse_id) ORDER BY x.id LIMIT 1),
    (SELECT x.id FROM app.purchase_returns x WHERE x.company_id = c AND x.id < d.id AND app_private.can('inventory.receive', NULL, x.warehouse_id) ORDER BY x.id DESC LIMIT 1),
    d.posted_at, d.reversed_at, d.reversal_reason, d.created_at, d.version;
END $$;

GRANT EXECUTE ON FUNCTION app.list_purchase_returns(text, text, date, date, uuid), app.read_purchase_return(uuid) TO qayd_app;
