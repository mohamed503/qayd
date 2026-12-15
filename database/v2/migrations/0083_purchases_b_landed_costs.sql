-- R6-4 الجزء ب (التكاليف الإضافية على المشتريات، B5–B10): أنواع التكاليف (IAS 2)، سند التكاليف متعدد الفواتير،
-- 5 طرق توزيع (value/qty/weight/volume/manual)، توزيع المتبقي على المخازن الحالية (Q11) والمباع على COGS،
-- إغلاق حساب landed_cost_clearing إلى 0، والعكس برمز التحقق (STOCK_CHANGED_SINCE).
SET LOCAL ROLE qayd_owner;

-- 1. جدول أنواع التكاليف الإضافية لكل شركة (B6) -----------------------------------------------------
CREATE TABLE app.landed_cost_types (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  code text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{1,29}$'),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  capitalizable boolean NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, code)
);
ALTER TABLE app.landed_cost_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.landed_cost_types FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.landed_cost_types FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

CREATE FUNCTION app_private.ensure_landed_cost_types(p_company uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.landed_cost_types x WHERE x.company_id = p_company LIMIT 1) THEN
    RETURN;
  END IF;
  INSERT INTO app.landed_cost_types (company_id, code, name, capitalizable) VALUES
    (p_company, 'customs',  'جمارك ورسوم جمركية', true),
    (p_company, 'freight',  'شحن ونقل',            true),
    (p_company, 'clearing', 'تخليص جمركي',         true),
    (p_company, 'handling', 'مناولة وتفريغ',       true),
    (p_company, 'storage',  'تخزين بعد الوصول',    false),
    (p_company, 'bankfee',  'عمولات بنكية ومصرفية', false),
    (p_company, 'admin',    'مصاريف إدارية عامة',  false)
  ON CONFLICT (company_id, code) DO NOTHING;
END $$;

-- بذور الشركات القائمة
INSERT INTO app.landed_cost_types (company_id, code, name, capitalizable)
SELECT co.id, t.code, t.name, t.cap
FROM app.companies co
CROSS JOIN (VALUES
  ('customs',  'جمارك ورسوم جمركية', true),
  ('freight',  'شحن ونقل',            true),
  ('clearing', 'تخليص جمركي',         true),
  ('handling', 'مناولة وتفريغ',       true),
  ('storage',  'تخزين بعد الوصول',    false),
  ('bankfee',  'عمولات بنكية ومصرفية', false),
  ('admin',    'مصاريف إدارية عامة',  false)
) AS t (code, name, cap)
ON CONFLICT (company_id, code) DO NOTHING;

-- 2. جداول سندات التكاليف الإضافية ------------------------------------------------------------------
CREATE TABLE app.landed_costs (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  id uuid NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'reversed')),
  branch_id uuid NOT NULL,
  doc_date date NOT NULL,
  note text,
  body jsonb NOT NULL DEFAULT '{}'::jsonb,
  total_base numeric(14,3),
  inventory_base numeric(14,3),
  cogs_base numeric(14,3),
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
  FOREIGN KEY (company_id, branch_id) REFERENCES app.branches (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, stock_document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, reversal_stock_document_id) REFERENCES app.stock_documents (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((status = 'draft' AND no IS NULL AND total_base IS NULL) OR (status <> 'draft' AND no IS NOT NULL AND total_base IS NOT NULL)),
  CHECK (status <> 'reversed' OR (reversed_at IS NOT NULL AND reversal_reason IS NOT NULL))
);
CREATE UNIQUE INDEX landed_costs_no ON app.landed_costs (company_id, branch_id, year, no) WHERE no IS NOT NULL;
CREATE INDEX landed_costs_list ON app.landed_costs (company_id, id DESC);
CREATE INDEX landed_costs_date ON app.landed_costs (company_id, doc_date DESC, id DESC);
ALTER TABLE app.landed_costs ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.landed_costs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.landed_costs FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));
CREATE TRIGGER t10_touch BEFORE INSERT OR UPDATE ON app.landed_costs FOR EACH ROW EXECUTE FUNCTION app_private.touch_row();
CREATE TRIGGER t20_identity BEFORE UPDATE ON app.landed_costs FOR EACH ROW EXECUTE FUNCTION app_private.guard_identity('company_id', 'id', 'created_by', 'created_at');

CREATE TABLE app.landed_cost_invoices (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  landed_cost_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  PRIMARY KEY (company_id, landed_cost_id, invoice_id),
  FOREIGN KEY (company_id, landed_cost_id) REFERENCES app.landed_costs (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, invoice_id) REFERENCES app.purchase_invoices (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX landed_cost_invoices_inv ON app.landed_cost_invoices (company_id, invoice_id);
ALTER TABLE app.landed_cost_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.landed_cost_invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.landed_cost_invoices FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

CREATE TABLE app.landed_cost_lines (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  landed_cost_id uuid NOT NULL,
  line_no smallint NOT NULL CHECK (line_no > 0),
  cost_type text NOT NULL,
  party_id uuid,
  settlement text NOT NULL CHECK (settlement IN ('credit', 'cash')),
  treasury_id uuid,
  payment_id uuid,
  currency text NOT NULL,
  rate_basis text CHECK (rate_basis IS NULL OR rate_basis IN ('official', 'market', 'actual')),
  rate numeric(18,8) NOT NULL CHECK (rate > 0),
  amount_tx numeric(14,3) NOT NULL CHECK (amount_tx > 0),
  amount_base numeric(14,3) NOT NULL CHECK (amount_base > 0),
  method text NOT NULL CHECK (method IN ('value', 'qty', 'weight', 'volume', 'manual')),
  note text,
  PRIMARY KEY (company_id, landed_cost_id, line_no),
  FOREIGN KEY (company_id, landed_cost_id) REFERENCES app.landed_costs (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, cost_type) REFERENCES app.landed_cost_types (company_id, code) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, party_id) REFERENCES app.parties (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, treasury_id) REFERENCES app.treasuries (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, payment_id) REFERENCES app.payments (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK ((settlement = 'credit' AND party_id IS NOT NULL AND treasury_id IS NULL) OR (settlement = 'cash' AND treasury_id IS NOT NULL))
);
ALTER TABLE app.landed_cost_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.landed_cost_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.landed_cost_lines FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));

CREATE TABLE app.landed_cost_allocations (
  company_id uuid NOT NULL REFERENCES app.companies (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  landed_cost_id uuid NOT NULL,
  cost_line_no smallint NOT NULL,
  invoice_id uuid NOT NULL,
  invoice_line_no smallint NOT NULL,
  variant_id uuid NOT NULL,
  total_base numeric(14,3) NOT NULL CHECK (total_base >= 0),
  inventory_base numeric(14,3) NOT NULL CHECK (inventory_base >= 0),
  cogs_base numeric(14,3) NOT NULL CHECK (cogs_base >= 0),
  PRIMARY KEY (company_id, landed_cost_id, cost_line_no, invoice_id, invoice_line_no),
  FOREIGN KEY (company_id, landed_cost_id, cost_line_no) REFERENCES app.landed_cost_lines (company_id, landed_cost_id, line_no) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, invoice_id, invoice_line_no) REFERENCES app.purchase_invoice_lines (company_id, invoice_id, line_no) ON DELETE RESTRICT ON UPDATE RESTRICT,
  FOREIGN KEY (company_id, variant_id) REFERENCES app.product_variants (company_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (total_base = inventory_base + cogs_base)
);
CREATE INDEX landed_cost_alloc_inv ON app.landed_cost_allocations (company_id, invoice_id, invoice_line_no);
ALTER TABLE app.landed_cost_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.landed_cost_allocations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app.landed_cost_allocations FOR ALL TO qayd_app, qayd_owner USING (company_id = (SELECT app.company_id())) WITH CHECK (company_id = (SELECT app.company_id()));


CREATE INDEX landed_costs_branch_idx ON app.landed_costs (company_id, branch_id);
CREATE INDEX landed_costs_stock_doc_idx ON app.landed_costs (company_id, stock_document_id) WHERE stock_document_id IS NOT NULL;
CREATE INDEX landed_costs_rev_stock_doc_idx ON app.landed_costs (company_id, reversal_stock_document_id) WHERE reversal_stock_document_id IS NOT NULL;
CREATE INDEX landed_cost_lines_type_idx ON app.landed_cost_lines (company_id, cost_type);
CREATE INDEX landed_cost_lines_party_idx ON app.landed_cost_lines (company_id, party_id) WHERE party_id IS NOT NULL;
CREATE INDEX landed_cost_lines_treasury_idx ON app.landed_cost_lines (company_id, treasury_id) WHERE treasury_id IS NOT NULL;
CREATE INDEX landed_cost_lines_payment_idx ON app.landed_cost_lines (company_id, payment_id) WHERE payment_id IS NOT NULL;
CREATE INDEX landed_cost_alloc_var_idx ON app.landed_cost_allocations (company_id, variant_id);

-- 3. حارس سند التكاليف ------------------------------------------------------------------------------
CREATE FUNCTION app_private.guard_lc(p_id text, p_ver jsonb) RETURNS app.landed_costs
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_id uuid;
  d app.landed_costs;
BEGIN
  BEGIN
    v_id := p_id::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('landed_cost');
  END;
  SELECT * INTO d FROM app.landed_costs x WHERE x.company_id = c AND x.id = v_id FOR UPDATE;
  IF d.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require_any('inventory.receive');
  IF p_ver IS DISTINCT FROM to_jsonb(d.version) THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  RETURN d;
END $$;

-- 4. حفظ مسودة سند التكاليف (lc.save) --------------------------------------------------------------
CREATE FUNCTION app_private.do_lc_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.landed_costs;
  v_id uuid;
  v_branch uuid;
  v_date date;
  v_note text := nullif(btrim(coalesce(p ->> 'note', '')), '');
  v_invs jsonb := coalesce(p -> 'invoices', '[]'::jsonb);
  v_lines jsonb := coalesce(p -> 'lines', '[]'::jsonb);
  v_clean_invs jsonb := '[]'::jsonb;
  v_clean_lines jsonb := '[]'::jsonb;
  v_seen uuid[] := '{}';
  v_inv_id uuid;
  x jsonb;
  m jsonb;
  v_party uuid;
  v_treas uuid;
  v_cur text;
  v_settle text;
  v_method text;
  v_basis text;
  v_rate numeric;
  v_amt numeric(14,3);
  v_ver integer;
BEGIN
  PERFORM app_private.require_any('inventory.receive');
  PERFORM app_private.ensure_landed_cost_types(c);

  IF p ? 'landed_cost' AND p ->> 'landed_cost' IS NOT NULL THEN
    d := app_private.guard_lc(p ->> 'landed_cost', p -> 'version');
    IF d.status <> 'draft' THEN
      RAISE EXCEPTION 'landed cost is %', d.status USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
    END IF;
    v_id := d.id;
  ELSE
    v_id := app_private.new_id();
  END IF;

  BEGIN
    v_branch := (p ->> 'branch')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('branch');
  END;
  IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = v_branch AND b.status = 'active') THEN
    PERFORM app_private.invalid('branch');
  END IF;
  v_date := app_private.date_arg(p ->> 'date', 'date');
  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN
    PERFORM app_private.invalid('note');
  END IF;

  IF jsonb_typeof(v_invs) <> 'array' OR jsonb_array_length(v_invs) > 50 THEN
    PERFORM app_private.invalid('invoices');
  END IF;
  FOR x IN SELECT jsonb_array_elements(v_invs) LOOP
    IF jsonb_typeof(x) <> 'string' THEN
      PERFORM app_private.invalid('invoices');
    END IF;
    BEGIN
      v_inv_id := (x #>> '{}')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      PERFORM app_private.invalid('invoices');
    END;
    IF v_inv_id = ANY (v_seen) THEN
      CONTINUE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.purchase_invoices pi WHERE pi.company_id = c AND pi.id = v_inv_id AND pi.status = 'posted') THEN
      PERFORM app_private.invalid('invoices');
    END IF;
    v_seen := v_seen || v_inv_id;
    v_clean_invs := v_clean_invs || to_jsonb(v_inv_id::text);
  END LOOP;

  IF jsonb_typeof(v_lines) <> 'array' OR jsonb_array_length(v_lines) > 100 THEN
    PERFORM app_private.invalid('lines');
  END IF;
  FOR x IN SELECT jsonb_array_elements(v_lines) LOOP
    IF jsonb_typeof(x) <> 'object'
       OR (x - '{cost_type,party,settlement,treasury,currency,rate_basis,rate,amount,method,manual,note}'::text[]) <> '{}'::jsonb THEN
      PERFORM app_private.invalid('lines');
    END IF;
    IF nullif(btrim(coalesce(x ->> 'cost_type', '')), '') IS NULL
       OR NOT EXISTS (SELECT 1 FROM app.landed_cost_types t WHERE t.company_id = c AND t.code = x ->> 'cost_type' AND t.active) THEN
      PERFORM app_private.invalid('lines');
    END IF;
    v_settle := coalesce(x ->> 'settlement', 'credit');
    IF v_settle NOT IN ('credit', 'cash') THEN
      PERFORM app_private.invalid('lines');
    END IF;
    v_method := coalesce(x ->> 'method', 'value');
    IF v_method NOT IN ('value', 'qty', 'weight', 'volume', 'manual') THEN
      PERFORM app_private.invalid('lines');
    END IF;
    v_cur := upper(btrim(coalesce(x ->> 'currency', '')));
    IF v_cur !~ '^[A-Z]{3}$' THEN
      PERFORM app_private.invalid('lines');
    END IF;
    v_basis := nullif(btrim(coalesce(x ->> 'rate_basis', '')), '');
    IF v_basis IS NOT NULL AND v_basis NOT IN ('official', 'market', 'actual') THEN
      PERFORM app_private.invalid('lines');
    END IF;
    v_rate := NULL;
    IF x ? 'rate' AND x -> 'rate' <> 'null'::jsonb THEN
      IF jsonb_typeof(x -> 'rate') <> 'number' OR (x ->> 'rate')::numeric <= 0 THEN
        PERFORM app_private.invalid('lines');
      END IF;
      v_rate := (x ->> 'rate')::numeric;
    END IF;
    v_amt := app_private.money_arg(x -> 'amount', 'lines');
    IF v_amt IS NULL OR v_amt <= 0 THEN
      PERFORM app_private.invalid('lines');
    END IF;
    v_party := NULL;
    IF x ? 'party' AND x -> 'party' <> 'null'::jsonb AND nullif(btrim(coalesce(x ->> 'party', '')), '') IS NOT NULL THEN
      BEGIN
        v_party := (x ->> 'party')::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        PERFORM app_private.invalid('lines');
      END;
      IF NOT EXISTS (SELECT 1 FROM app.party_roles pr WHERE pr.company_id = c AND pr.party_id = v_party AND pr.role = 'supplier' AND pr.status = 'active') THEN
        PERFORM app_private.invalid('lines');
      END IF;
    END IF;
    v_treas := NULL;
    IF x ? 'treasury' AND x -> 'treasury' <> 'null'::jsonb AND nullif(btrim(coalesce(x ->> 'treasury', '')), '') IS NOT NULL THEN
      BEGIN
        v_treas := (x ->> 'treasury')::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        PERFORM app_private.invalid('lines');
      END;
      IF NOT EXISTS (SELECT 1 FROM app.treasuries t WHERE t.company_id = c AND t.id = v_treas AND t.status = 'active') THEN
        PERFORM app_private.invalid('lines');
      END IF;
    END IF;
    IF x ? 'manual' AND x -> 'manual' <> 'null'::jsonb THEN
      IF jsonb_typeof(x -> 'manual') <> 'array' THEN
        PERFORM app_private.invalid('lines');
      END IF;
      FOR m IN SELECT jsonb_array_elements(x -> 'manual') LOOP
        IF jsonb_typeof(m) <> 'object' OR (m - '{invoice,line_no,amount}'::text[]) <> '{}'::jsonb THEN
          PERFORM app_private.invalid('lines');
        END IF;
      END LOOP;
    END IF;
    v_clean_lines := v_clean_lines || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'cost_type', x ->> 'cost_type', 'party', v_party, 'settlement', v_settle, 'treasury', v_treas,
      'currency', v_cur, 'rate_basis', v_basis, 'rate', v_rate, 'amount', v_amt, 'method', v_method,
      'manual', x -> 'manual', 'note', nullif(btrim(coalesce(x ->> 'note', '')), '')
    )));
  END LOOP;

  IF d.id IS NULL THEN
    INSERT INTO app.landed_costs (company_id, id, branch_id, doc_date, note, body, created_by, updated_by)
    VALUES (c, v_id, v_branch, v_date, v_note, jsonb_build_object('invoices', v_clean_invs, 'lines', v_clean_lines), app.user_id(), app.user_id())
    RETURNING version INTO v_ver;
  ELSE
    UPDATE app.landed_costs x SET branch_id = v_branch, doc_date = v_date, note = v_note,
      body = jsonb_build_object('invoices', v_clean_invs, 'lines', v_clean_lines), updated_by = app.user_id()
    WHERE x.company_id = c AND x.id = v_id RETURNING x.version INTO v_ver;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'landed_cost_saved', v_id);
  RETURN app_private.res('landed_cost', v_id, v_ver);
END $$;

-- 5. حذف مسودة سند التكاليف (lc.delete) ------------------------------------------------------------
CREATE FUNCTION app_private.do_lc_delete(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.landed_costs;
BEGIN
  d := app_private.guard_lc(p ->> 'landed_cost', p -> 'version');
  IF d.status <> 'draft' THEN
    RAISE EXCEPTION 'landed cost is %', d.status USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
  END IF;
  DELETE FROM app.landed_costs x WHERE x.company_id = c AND x.id = d.id;
  PERFORM app_private.record_company_event(c, app.user_id(), 'landed_cost_deleted', d.id);
  RETURN app_private.res('landed_cost', d.id, d.version);
END $$;

-- 6. ترحيل سند التكاليف الإضافية (lc.post، B5–B10، Q11) --------------------------------------------
CREATE FUNCTION app_private.do_lc_post(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.landed_costs;
  pol app.fx_rate_policies;
  v_base_cur text;
  v_at text;
  v_reason text := nullif(btrim(coalesce(p ->> 'reason', '')), '');
  v_invs jsonb;
  v_lines jsonb;
  v_inv_ids uuid[] := '{}';
  v_inv_id uuid;
  v_year integer;
  v_no bigint;
  v_desc text;
  v_doc uuid := app_private.new_id();
  v_total_base numeric(14,3) := 0;
  v_total_inv numeric(14,3) := 0;
  v_total_cogs numeric(14,3) := 0;
  x jsonb;
  ct app.landed_cost_types;
  v_settle text;
  v_party uuid;
  v_treas uuid;
  v_t app.treasuries;
  v_cur text;
  v_basis text;
  v_rate numeric(18,8);
  v_rate_type text;
  v_ref numeric(18,8);
  v_dev numeric;
  v_amt_tx numeric(14,3);
  v_amt_base numeric(14,3);
  v_method text;
  v_line_no integer := 0;
  v_entry uuid;
  v_item uuid;
  v_pay jsonb;
  v_pay_id uuid;
  -- أهداف التوزيع (سطور الفواتير المرتبطة)
  v_targets jsonb := '[]'::jsonb;
  v_n_tgt integer;
  v_weights numeric[];
  v_w_sum numeric;
  v_shares numeric[];
  v_rem numeric(14,3);
  t_rec record;
  i integer;
  m jsonb;
  v_m_sum numeric(14,3);
  v_found boolean;
  -- Q11: توزيع المتبقي على المخازن الحالية والمباع على COGS
  v_var_totals jsonb := '{}'::jsonb;
  v_var_rem_ratio jsonb := '{}'::jsonb;
  v_on_hand numeric;
  v_ratio numeric;
  v_inv_share numeric(14,3);
  v_cogs_share numeric(14,3);
  v_wh_acc jsonb := '{}'::jsonb;
  v_wh_shares numeric[];
  v_wh_list jsonb;
  v_wh_n integer;
  v_wh_sum numeric;
  v_wh_rem numeric(14,3);
  v_key text;
  v_adj_lines jsonb := '[]'::jsonb;
  v_ser_list jsonb;
  v_ser_n integer;
  v_ser_base numeric(14,3);
  v_ser_rem numeric(14,3);
  v_ser_arr jsonb;
  w record;
  v_inv jsonb;
  v_has_adj boolean := false;
  v_ver integer;
BEGIN
  d := app_private.guard_lc(p ->> 'landed_cost', p -> 'version');
  IF d.status <> 'draft' THEN
    RAISE EXCEPTION 'landed cost is %', d.status USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
  END IF;
  IF v_reason IS NOT NULL AND char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  PERFORM app_private.ensure_landed_cost_types(c);

  v_invs := coalesce(d.body -> 'invoices', '[]'::jsonb);
  v_lines := coalesce(d.body -> 'lines', '[]'::jsonb);
  IF jsonb_typeof(v_invs) <> 'array' OR jsonb_array_length(v_invs) = 0 THEN
    PERFORM app_private.invalid('invoices');
  END IF;
  IF jsonb_typeof(v_lines) <> 'array' OR jsonb_array_length(v_lines) = 0 THEN
    PERFORM app_private.invalid('lines');
  END IF;

  -- فحص الفواتير المرتبطة وقفلها
  FOR x IN SELECT jsonb_array_elements(v_invs) LOOP
    v_inv_id := (x #>> '{}')::uuid;
    IF NOT EXISTS (SELECT 1 FROM app.purchase_invoices pi WHERE pi.company_id = c AND pi.id = v_inv_id AND pi.status = 'posted') THEN
      PERFORM app_private.invalid('invoices');
    END IF;
    v_inv_ids := v_inv_ids || v_inv_id;
  END LOOP;

  -- جمع سطور الفواتير المستهدفة مع وزن وحجم المتغير
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'invoice_id', l.invoice_id, 'line_no', l.line_no, 'variant_id', l.variant_id,
    'value_base', l.value_base, 'qty_base', (l.qty + l.bonus_qty) * l.factor,
    'weight_kg', v.weight_kg, 'volume_m3', v.volume_m3,
    'track_serial_specific', (pr.track_serial AND pr.valuation = 'specific')
  ) ORDER BY l.invoice_id, l.line_no), '[]'::jsonb)
  INTO v_targets
  FROM app.purchase_invoice_lines l
  JOIN app.product_variants v ON v.company_id = l.company_id AND v.id = l.variant_id
  JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
  WHERE l.company_id = c AND l.invoice_id = ANY (v_inv_ids);

  v_n_tgt := jsonb_array_length(v_targets);
  IF v_n_tgt = 0 THEN
    PERFORM app_private.invalid('invoices');
  END IF;

  -- حساب نسبة المتبقي في المخزون لكل متغير (Q11: مجموع الرصيد الحالي في كل المخازن مقسوماً على الكمية المشتراة في السند، بحد أقصى 1)
  FOR t_rec IN
    SELECT (e ->> 'variant_id')::uuid AS variant_id, sum((e ->> 'qty_base')::numeric) AS total_qty
    FROM jsonb_array_elements(v_targets) e GROUP BY 1
  LOOP
    SELECT coalesce(sum(sb.on_hand), 0) INTO v_on_hand
    FROM app.stock_balances sb WHERE sb.company_id = c AND sb.variant_id = t_rec.variant_id AND sb.on_hand > 0;
    v_ratio := CASE WHEN t_rec.total_qty <= 0 THEN 0 ELSE least(1::numeric, v_on_hand / t_rec.total_qty) END;
    v_var_rem_ratio := jsonb_set(v_var_rem_ratio, ARRAY[t_rec.variant_id::text], to_jsonb(v_ratio));
  END LOOP;

  SELECT co.base_currency INTO v_base_cur FROM app.companies co WHERE co.id = c;
  SELECT * INTO pol FROM app.fx_rate_policies f WHERE f.company_id = c;
  v_at := app_private.doc_rate_at(d.doc_date);

  -- الترقيم
  v_year := extract(year FROM d.doc_date)::integer;
  v_no := app_private.next_document_no(d.branch_id, 'landed_cost', v_year);
  v_desc := 'سند تكاليف إضافية ' || app_private.document_number(d.branch_id, 'landed_cost', v_year, v_no);

  -- ربط الفواتير
  INSERT INTO app.landed_cost_invoices (company_id, landed_cost_id, invoice_id)
  SELECT c, d.id, unnest(v_inv_ids);

  -- معالجة كل بند تكلفة: فحص IAS 2، السعر، القيد الأول (landed_cost_in)، والتوزيع
  FOR x IN SELECT jsonb_array_elements(v_lines) LOOP
    v_line_no := v_line_no + 1;
    SELECT * INTO ct FROM app.landed_cost_types t WHERE t.company_id = c AND t.code = x ->> 'cost_type' AND t.active;
    IF ct.code IS NULL THEN
      PERFORM app_private.invalid('lines');
    END IF;
    IF NOT ct.capitalizable THEN
      RAISE EXCEPTION 'landed cost type % is not capitalizable under IAS 2', ct.code USING ERRCODE = 'QDSTA', DETAIL = 'LC_NOT_CAPITALIZABLE';
    END IF;

    v_settle := coalesce(x ->> 'settlement', 'credit');
    v_party := CASE WHEN x ? 'party' AND x ->> 'party' IS NOT NULL THEN (x ->> 'party')::uuid END;
    v_treas := CASE WHEN x ? 'treasury' AND x ->> 'treasury' IS NOT NULL THEN (x ->> 'treasury')::uuid END;
    v_cur := upper(x ->> 'currency');
    v_basis := nullif(x ->> 'rate_basis', '');
    v_method := coalesce(x ->> 'method', 'value');
    v_amt_tx := (x ->> 'amount')::numeric(14,3);
    v_pay_id := NULL;

    -- B5: الآجل يلزمه مورد مسجل؛ النقدي جهته اختيارية ويلزمه خزينة بنفس العملة والفرع
    IF v_settle = 'credit' THEN
      IF v_party IS NULL OR v_treas IS NOT NULL THEN
        PERFORM app_private.invalid('lines');
      END IF;
      IF NOT EXISTS (SELECT 1 FROM app.party_roles pr WHERE pr.company_id = c AND pr.party_id = v_party AND pr.role = 'supplier' AND pr.status = 'active') THEN
        PERFORM app_private.invalid('lines');
      END IF;
    ELSE
      IF v_treas IS NULL THEN
        PERFORM app_private.invalid('lines');
      END IF;
      SELECT * INTO v_t FROM app.treasuries t WHERE t.company_id = c AND t.id = v_treas AND t.status = 'active';
      IF v_t.id IS NULL OR v_t.branch_id <> d.branch_id OR v_t.currency <> v_cur THEN
        PERFORM app_private.invalid_why('lines', 'CURRENCY_MISMATCH', v_line_no);
      END IF;
      IF v_party IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.party_roles pr WHERE pr.company_id = c AND pr.party_id = v_party AND pr.role = 'supplier' AND pr.status = 'active') THEN
        PERFORM app_private.invalid('lines');
      END IF;
    END IF;

    -- سعر الصرف
    v_rate_type := NULL;
    IF v_cur = v_base_cur THEN
      v_rate := 1;
    ELSE
      IF coalesce(v_basis, pol.rate_type) IN ('official', 'market') THEN
        v_rate_type := coalesce(v_basis, pol.rate_type);
        v_rate := (app_private.fx_rate_of(c, v_cur, v_at, v_rate_type)).rate;
      ELSE
        v_rate := (x ->> 'rate')::numeric;
        IF v_rate IS NULL OR v_rate <= 0 THEN
          PERFORM app_private.invalid('lines');
        END IF;
        BEGIN
          v_ref := (app_private.fx_rate_of(c, v_cur, v_at, 'market')).rate;
          v_rate_type := 'market';
        EXCEPTION WHEN SQLSTATE 'QDSTA' THEN
          v_ref := (app_private.fx_rate_of(c, v_cur, v_at, pol.rate_type)).rate;
          v_rate_type := pol.rate_type;
        END;
        v_dev := round(abs(v_rate - v_ref) / v_ref * 100, 3);
        IF v_dev > pol.max_deviation_pct THEN
          IF v_reason IS NULL OR char_length(v_reason) < 3 THEN
            RAISE EXCEPTION 'actual rate deviates % pct', v_dev USING ERRCODE = 'QDSTA', DETAIL = 'FX_RATE_DEVIATION';
          END IF;
          PERFORM app_private.require_second_factor();
        END IF;
      END IF;
    END IF;

    v_amt_base := round(v_amt_tx * v_rate, 3);
    IF v_amt_base <= 0 THEN
      PERFORM app_private.invalid('lines');
    END IF;
    v_total_base := v_total_base + v_amt_base;

    -- قيد إثبات التكلفة في الحساب الوسيط (landed_cost_in)
    IF v_settle = 'credit' OR v_party IS NOT NULL THEN
      v_entry := app_private.ledger_post(p_op, 'landed_cost_in', 'landed_cost', d.id, d.doc_date, d.branch_id,
        jsonb_build_object('amount', v_amt_tx), jsonb_build_object('settlement', 'credit'),
        app_private.subledger_context(NULL, NULL, v_party) || jsonb_build_object('currency', v_cur, 'description', v_desc || ' · ' || ct.name)
        || CASE WHEN v_cur <> v_base_cur THEN jsonb_strip_nulls(jsonb_build_object('rate', v_rate, 'rate_type', v_rate_type)) ELSE '{}' END);
      IF v_settle = 'cash' THEN
        SELECT o.id INTO v_item FROM app.open_items o WHERE o.company_id = c AND o.entry_id = v_entry AND o.party_id = v_party AND o.side = 'credit' ORDER BY o.line_no LIMIT 1;
        v_pay := app_private.payment(p_op, jsonb_build_object('party', v_party, 'branch', d.branch_id, 'date', d.doc_date::text,
          'splits', jsonb_build_array(jsonb_build_object('treasury', v_treas, 'amount', v_amt_tx, 'channel', 'cash')),
          'allocations', jsonb_build_array(jsonb_build_object('item', v_item, 'amount', v_amt_tx)),
          'reason', coalesce(v_reason, v_desc),
          '_fx', CASE WHEN v_cur <> v_base_cur THEN jsonb_strip_nulls(jsonb_build_object('rate', v_rate, 'rate_type', v_rate_type)) ELSE '{}' END),
          'disburse');
        IF v_pay ->> 'type' IS DISTINCT FROM 'payment' THEN
          RAISE EXCEPTION 'cash payment needs approval' USING ERRCODE = 'QDSTA', DETAIL = 'PAYMENT_APPROVAL_REQUIRED';
        END IF;
        v_pay_id := (v_pay ->> 'id')::uuid;
      END IF;
    ELSE
      -- نقدي بلا جهة (B5): مباشرة من الخزينة إلى landed_cost_clearing
      PERFORM app_private.require('payments.disburse', d.branch_id);
      PERFORM app_private.ledger_post(p_op, 'landed_cost_in', 'landed_cost', d.id, d.doc_date, d.branch_id,
        jsonb_build_object('amount', v_amt_tx), jsonb_build_object('settlement', 'cash'),
        app_private.subledger_context(v_treas, NULL, NULL) || jsonb_build_object('currency', v_cur, 'description', v_desc || ' · ' || ct.name)
        || CASE WHEN v_cur <> v_base_cur THEN jsonb_strip_nulls(jsonb_build_object('rate', v_rate, 'rate_type', v_rate_type)) ELSE '{}' END);
    END IF;

    INSERT INTO app.landed_cost_lines (company_id, landed_cost_id, line_no, cost_type, party_id, settlement, treasury_id, payment_id,
      currency, rate_basis, rate, amount_tx, amount_base, method, note)
    VALUES (c, d.id, v_line_no, ct.code, v_party, v_settle, v_treas, v_pay_id, v_cur, v_basis, v_rate, v_amt_tx, v_amt_base, v_method, x ->> 'note');

    -- حساب نصيب كل سطر فاتورة حسب طريقة التوزيع
    v_shares := array_fill(0::numeric, ARRAY[v_n_tgt]);
    IF v_method = 'manual' THEN
      IF jsonb_typeof(x -> 'manual') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'manual allocation required' USING ERRCODE = 'QDSTA', DETAIL = 'MANUAL_SUM_MISMATCH';
      END IF;
      v_m_sum := 0;
      FOR m IN SELECT jsonb_array_elements(x -> 'manual') LOOP
        v_found := false;
        FOR i IN 1 .. v_n_tgt LOOP
          IF ((v_targets -> (i - 1)) ->> 'invoice_id') = (m ->> 'invoice')
             AND (((v_targets -> (i - 1)) ->> 'line_no')::int) = ((m ->> 'line_no')::int) THEN
            v_shares[i] := v_shares[i] + app_private.money_arg(m -> 'amount', 'lines');
            v_m_sum := v_m_sum + app_private.money_arg(m -> 'amount', 'lines');
            v_found := true;
            EXIT;
          END IF;
        END LOOP;
        IF NOT v_found THEN
          PERFORM app_private.invalid('lines');
        END IF;
      END LOOP;
      IF v_m_sum <> v_amt_base THEN
        RAISE EXCEPTION 'manual allocation sum % <> line base %', v_m_sum, v_amt_base USING ERRCODE = 'QDSTA', DETAIL = 'MANUAL_SUM_MISMATCH';
      END IF;
    ELSE
      v_weights := array_fill(0::numeric, ARRAY[v_n_tgt]);
      v_w_sum := 0;
      FOR i IN 1 .. v_n_tgt LOOP
        IF v_method = 'value' THEN
          v_weights[i] := ((v_targets -> (i - 1)) ->> 'value_base')::numeric;
        ELSIF v_method = 'qty' THEN
          v_weights[i] := ((v_targets -> (i - 1)) ->> 'qty_base')::numeric;
        ELSIF v_method = 'weight' THEN
          IF (v_targets -> (i - 1)) -> 'weight_kg' = 'null'::jsonb OR (v_targets -> (i - 1)) ->> 'weight_kg' IS NULL THEN
            RAISE EXCEPTION 'variant missing weight_kg' USING ERRCODE = 'QDSTA', DETAIL = 'MEASURE_MISSING';
          END IF;
          v_weights[i] := ((v_targets -> (i - 1)) ->> 'qty_base')::numeric * ((v_targets -> (i - 1)) ->> 'weight_kg')::numeric;
        ELSIF v_method = 'volume' THEN
          IF (v_targets -> (i - 1)) -> 'volume_m3' = 'null'::jsonb OR (v_targets -> (i - 1)) ->> 'volume_m3' IS NULL THEN
            RAISE EXCEPTION 'variant missing volume_m3' USING ERRCODE = 'QDSTA', DETAIL = 'MEASURE_MISSING';
          END IF;
          v_weights[i] := ((v_targets -> (i - 1)) ->> 'qty_base')::numeric * ((v_targets -> (i - 1)) ->> 'volume_m3')::numeric;
        END IF;
        v_w_sum := v_w_sum + v_weights[i];
      END LOOP;
      IF v_w_sum <= 0 THEN
        PERFORM app_private.invalid('lines');
      END IF;
      v_rem := v_amt_base;
      FOR i IN 1 .. v_n_tgt LOOP
        v_shares[i] := trunc(v_amt_base * v_weights[i] / v_w_sum, 3);
        v_rem := v_rem - v_shares[i];
      END LOOP;
      FOR i IN SELECT o.n FROM (SELECT g.n, (v_amt_base * v_weights[g.n] / v_w_sum) AS sh FROM generate_series(1, v_n_tgt) g (n)) o
               ORDER BY o.sh - trunc(o.sh, 3) DESC, o.n LOOP
        EXIT WHEN v_rem <= 0;
        v_shares[i] := v_shares[i] + 0.001;
        v_rem := v_rem - 0.001;
      END LOOP;
    END IF;

    -- تقسيم نصيب كل سطر فاتورة بين المخزون المتبقي وتكلفة المبيعات (COGS)
    FOR i IN 1 .. v_n_tgt LOOP
      v_ratio := (v_var_rem_ratio ->> ((v_targets -> (i - 1)) ->> 'variant_id'))::numeric;
      v_inv_share := round(v_shares[i] * v_ratio, 3);
      v_cogs_share := v_shares[i] - v_inv_share;
      v_total_inv := v_total_inv + v_inv_share;
      v_total_cogs := v_total_cogs + v_cogs_share;

      INSERT INTO app.landed_cost_allocations (company_id, landed_cost_id, cost_line_no, invoice_id, invoice_line_no, variant_id,
        total_base, inventory_base, cogs_base)
      VALUES (c, d.id, v_line_no, ((v_targets -> (i - 1)) ->> 'invoice_id')::uuid, ((v_targets -> (i - 1)) ->> 'line_no')::smallint,
        ((v_targets -> (i - 1)) ->> 'variant_id')::uuid, v_shares[i], v_inv_share, v_cogs_share);

      -- تجميع نصيب المخزون لكل متغير لتوزيعه على المخازن الحالية (Q11)
      IF v_inv_share > 0 THEN
        v_key := (v_targets -> (i - 1)) ->> 'variant_id';
        v_var_totals := jsonb_set(v_var_totals, ARRAY[v_key],
          to_jsonb(coalesce((v_var_totals ->> v_key)::numeric, 0) + v_inv_share));
      END IF;
    END LOOP;
  END LOOP;

  -- توزيع نصيب المخزون لكل متغير على المخازن الحالية التي تحوي رصيداً (Q11)
  FOR t_rec IN SELECT e.key::uuid AS variant_id, (e.value #>> '{}')::numeric(14,3) AS inv_amt FROM jsonb_each(v_var_totals) e ORDER BY 1 LOOP
    SELECT coalesce(jsonb_agg(jsonb_build_object('warehouse', sb.warehouse_id, 'on_hand', sb.on_hand) ORDER BY sb.warehouse_id), '[]'::jsonb)
    INTO v_wh_list
    FROM app.stock_balances sb WHERE sb.company_id = c AND sb.variant_id = t_rec.variant_id AND sb.on_hand > 0;

    v_wh_n := jsonb_array_length(v_wh_list);
    IF v_wh_n = 0 THEN
      -- لم يبقَ رصيد وقت الترحيل -> يذهب إلى COGS
      v_total_inv := v_total_inv - t_rec.inv_amt;
      v_total_cogs := v_total_cogs + t_rec.inv_amt;
      CONTINUE;
    END IF;
    SELECT sum((e ->> 'on_hand')::numeric) INTO v_wh_sum FROM jsonb_array_elements(v_wh_list) e;
    v_wh_shares := array_fill(0::numeric, ARRAY[v_wh_n]);
    v_wh_rem := t_rec.inv_amt;
    FOR i IN 1 .. v_wh_n LOOP
      v_wh_shares[i] := trunc(t_rec.inv_amt * ((v_wh_list -> (i - 1)) ->> 'on_hand')::numeric / v_wh_sum, 3);
      v_wh_rem := v_wh_rem - v_wh_shares[i];
    END LOOP;
    FOR i IN SELECT o.n FROM (SELECT g.n, (t_rec.inv_amt * ((v_wh_list -> (g.n - 1)) ->> 'on_hand')::numeric / v_wh_sum) AS sh
               FROM generate_series(1, v_wh_n) g (n)) o ORDER BY o.sh - trunc(o.sh, 3) DESC, o.n LOOP
      EXIT WHEN v_wh_rem <= 0;
      v_wh_shares[i] := v_wh_shares[i] + 0.001;
      v_wh_rem := v_wh_rem - 0.001;
    END LOOP;

    FOR i IN 1 .. v_wh_n LOOP
      IF v_wh_shares[i] <= 0 THEN CONTINUE; END IF;
      -- تحديث تكلفة السيريال المحدد إن وُجد
      v_ser_arr := NULL;
      IF EXISTS (SELECT 1 FROM app.product_variants v JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
                 WHERE v.company_id = c AND v.id = t_rec.variant_id AND pr.track_serial AND pr.valuation = 'specific') THEN
        SELECT coalesce(jsonb_agg(su.id ORDER BY su.id), '[]'::jsonb) INTO v_ser_list
        FROM app.serial_units su
        WHERE su.company_id = c AND su.variant_id = t_rec.variant_id
          AND su.warehouse_id = ((v_wh_list -> (i - 1)) ->> 'warehouse')::uuid AND su.disposition = 'stock';
        v_ser_n := jsonb_array_length(v_ser_list);
        IF v_ser_n > 0 THEN
          v_ser_base := trunc(v_wh_shares[i] / v_ser_n, 3);
          v_ser_rem := v_wh_shares[i] - v_ser_base * v_ser_n;
          v_ser_arr := '[]'::jsonb;
          FOR w IN SELECT g.n, (v_ser_list ->> (g.n - 1))::uuid AS uid FROM generate_series(1, v_ser_n) g (n) LOOP
            v_ser_arr := v_ser_arr || jsonb_build_array(jsonb_build_object('unit', w.uid,
              'delta', v_ser_base + CASE WHEN v_ser_rem >= 0.001 THEN 0.001 ELSE 0 END));
            IF v_ser_rem >= 0.001 THEN v_ser_rem := v_ser_rem - 0.001; END IF;
          END LOOP;
        END IF;
      END IF;
      v_adj_lines := v_adj_lines || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'warehouse', ((v_wh_list -> (i - 1)) ->> 'warehouse')::uuid,
        'variant', t_rec.variant_id,
        'value', v_wh_shares[i],
        'serials', v_ser_arr
      )));
    END LOOP;
  END LOOP;

  -- تطبيق cost_adjust وترحيل قيود landed_cost_alloc
  IF jsonb_array_length(v_adj_lines) > 0 THEN
    v_has_adj := true;
    FOR w IN SELECT DISTINCT (e ->> 'warehouse')::uuid AS wh FROM jsonb_array_elements(v_adj_lines) e ORDER BY 1 LOOP
      PERFORM app_private.require('inventory.receive', NULL, w.wh);
    END LOOP;
    PERFORM app_private.stock_cost_adjust(v_doc, v_adj_lines, false);
    PERFORM app_private.stock_document(v_doc, 'cost_adjust', d.branch_id, p_op, NULL);
    FOR w IN SELECT (e ->> 'warehouse')::uuid AS wh, sum((e ->> 'value')::numeric) AS v
             FROM jsonb_array_elements(v_adj_lines) e GROUP BY 1 HAVING sum((e ->> 'value')::numeric) > 0 ORDER BY 1 LOOP
      SELECT jsonb_object_agg(r.key, w.wh) INTO v_inv FROM app.posting_roles r WHERE r.control_kind = 'inventory';
      PERFORM app_private.ledger_post(p_op, 'landed_cost_alloc', 'landed_cost', d.id, d.doc_date, d.branch_id,
        jsonb_build_object('amount', w.v), jsonb_build_object('target', 'inventory'),
        jsonb_build_object('warehouses', v_inv, 'description', v_desc));
    END LOOP;
  END IF;

  IF v_total_cogs > 0 THEN
    PERFORM app_private.ledger_post(p_op, 'landed_cost_alloc', 'landed_cost', d.id, d.doc_date, d.branch_id,
      jsonb_build_object('amount', v_total_cogs), jsonb_build_object('target', 'cogs'),
      jsonb_build_object('description', v_desc));
  END IF;

  UPDATE app.landed_costs x SET status = 'posted', total_base = v_total_base, inventory_base = v_total_inv, cogs_base = v_total_cogs,
    year = v_year, no = v_no, stock_document_id = CASE WHEN v_has_adj THEN v_doc END,
    posted_by = app.user_id(), posted_at = now(), updated_by = app.user_id()
  WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'landed_cost_posted', d.id);
  RETURN app_private.res('landed_cost', d.id, v_ver);
END $$;

-- 7. عكس سند التكاليف الإضافية برمز التحقق (lc.reverse، B10) ----------------------------------------
CREATE FUNCTION app_private.do_lc_reverse(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.landed_costs;
  v_reason text := btrim(coalesce(p ->> 'reason', ''));
  v_date date;
  v_items uuid[];
  e record;
  l jsonb;
  w uuid;
  v_doc uuid := app_private.new_id();
  v_ver integer;
BEGIN
  d := app_private.guard_lc(p ->> 'landed_cost', p -> 'version');
  IF d.status <> 'posted' THEN
    RAISE EXCEPTION 'landed cost is %', d.status USING ERRCODE = 'QDSTA', DETAIL = CASE d.status WHEN 'reversed' THEN 'ALREADY_REVERSED' ELSE 'NOT_POSTED' END;
  END IF;
  IF char_length(v_reason) NOT BETWEEN 3 AND 300 THEN
    PERFORM app_private.invalid('reason');
  END IF;
  v_date := CASE WHEN p ? 'date' THEN app_private.date_arg(p ->> 'date', 'date') ELSE app_private.op_date(p_op) END;
  IF v_date < d.doc_date THEN
    PERFORM app_private.invalid_why('date', 'BEFORE_DOCUMENT', NULL);
  END IF;

  -- فك تخصيص أي بنود مفتوحة وعكس كل قيود السند
  SELECT array_agg(o.id) INTO v_items FROM app.open_items o JOIN app.journal_entries j ON j.company_id = o.company_id AND j.id = o.entry_id
  WHERE o.company_id = c AND j.source_type = 'landed_cost' AND j.source_id = d.id AND j.kind = 'event';
  PERFORM app_private.unreconcile(p_op, coalesce(v_items, '{}'), v_date, v_reason);

  FOR e IN SELECT j.id FROM app.journal_entries j WHERE j.company_id = c AND j.source_type = 'landed_cost' AND j.source_id = d.id AND j.kind = 'event'
           ORDER BY j.entry_seq, j.id LOOP
    PERFORM app_private.ledger_reverse(p_op, e.id, v_date, v_reason, 'landed_cost', d.id);
  END LOOP;

  -- عكس حركات cost_adjust (يرفض بـ STOCK_CHANGED_SINCE إذا انخفضت قيمة المخزون عن مبلغ العكس)
  IF d.stock_document_id IS NOT NULL THEN
    SELECT jsonb_agg(jsonb_build_object('warehouse', m.warehouse_id, 'variant', m.variant_id, 'value', -m.value_delta) ORDER BY m.line_no)
    INTO l FROM app.stock_movements m WHERE m.company_id = c AND m.document_id = d.stock_document_id;
    IF l IS NOT NULL AND jsonb_array_length(l) > 0 THEN
      FOR w IN SELECT DISTINCT (x ->> 'warehouse')::uuid FROM jsonb_array_elements(l) x LOOP
        PERFORM app_private.require('inventory.receive', NULL, w);
      END LOOP;
      PERFORM app_private.stock_cost_adjust(v_doc, l, true);
      PERFORM app_private.stock_document(v_doc, 'cost_adjust', d.branch_id, p_op, d.stock_document_id);
    ELSE
      v_doc := NULL;
    END IF;
  ELSE
    v_doc := NULL;
  END IF;

  UPDATE app.landed_costs x SET status = 'reversed', reversed_by = app.user_id(), reversed_at = now(), reversal_reason = v_reason,
    reversal_stock_document_id = v_doc, updated_by = app.user_id()
  WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'landed_cost_reversed', d.id);
  RETURN app_private.res('landed_cost', d.id, v_ver);
END $$;

CREATE FUNCTION app_private.do_lc_reverse_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_second_factor();
  RETURN app_private.do_lc_reverse(p_op, p, p_expected);
END $$;

-- 8. تسجيل الأوامر ---------------------------------------------------------------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (type, version, scope, handler, permission, scope_source, risk, requires_reason, needs_version, locks_company, max_lines, payload_keys, audited, audit_kind, audit_key, audit_fields) VALUES
  ('lc.save',    1, 'company', 'do_lc_save',        'inventory.receive', 'company', 'normal', false, false, false, 100,
   '{landed_cost,version,branch,date,note,invoices,lines}', true, NULL, NULL, '{}'),
  ('lc.delete',  1, 'company', 'do_lc_delete',      'inventory.receive', 'entity',  'normal', false, false, false, 1,
   '{landed_cost,version}', true, NULL, NULL, '{}'),
  ('lc.post',    1, 'company', 'do_lc_post',        'inventory.receive', 'entity',  'high',   false, false, false, 100,
   '{landed_cost,version,reason}', true, NULL, NULL, '{}'),
  ('lc.reverse', 1, 'company', 'do_lc_reverse_mfa', 'inventory.receive', 'entity',  'high',   true,  false, false, 100,
   '{landed_cost,version,reason,date}', true, NULL, NULL, '{}');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- 9. القراءات --------------------------------------------------------------------------------------
CREATE FUNCTION app.list_landed_cost_types(p_after uuid)
RETURNS TABLE (code text, name text, capitalizable boolean, active boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.receive');
  IF EXISTS (SELECT 1 FROM app.landed_cost_types x WHERE x.company_id = c LIMIT 1) THEN
    RETURN QUERY SELECT x.code, x.name, x.capitalizable, x.active FROM app.landed_cost_types x WHERE x.company_id = c ORDER BY x.capitalizable DESC, x.code;
  ELSE
    RETURN QUERY SELECT t.code, t.name, t.cap, true FROM (VALUES
      ('customs',  'جمارك ورسوم جمركية', true),
      ('freight',  'شحن ونقل',            true),
      ('clearing', 'تخليص جمركي',         true),
      ('handling', 'مناولة وتفريغ',       true),
      ('storage',  'تخزين بعد الوصول',    false),
      ('bankfee',  'عمولات بنكية ومصرفية', false),
      ('admin',    'مصاريف إدارية عامة',  false)
    ) AS t (code, name, cap) ORDER BY t.cap DESC, t.code;
  END IF;
END $$;

CREATE FUNCTION app.list_landed_costs(p_q text, p_status text, p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, status text, number text, doc_date date, branch_id uuid, total_base numeric, inventory_base numeric, cogs_base numeric,
  invoice_count integer, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('inventory.receive');
  IF p_status IS NOT NULL AND p_status NOT IN ('draft', 'posted', 'reversed') THEN
    PERFORM app_private.invalid('status');
  END IF;
  RETURN QUERY SELECT x.id, x.status, CASE WHEN x.no IS NOT NULL THEN app_private.document_number(x.branch_id, 'landed_cost', x.year, x.no) END,
    x.doc_date, x.branch_id, x.total_base, x.inventory_base, x.cogs_base,
    CASE WHEN x.status = 'draft' THEN coalesce(jsonb_array_length(x.body -> 'invoices'), 0)
         ELSE (SELECT count(*)::int FROM app.landed_cost_invoices i WHERE i.company_id = c AND i.landed_cost_id = x.id) END,
    x.created_at, x.version
  FROM app.landed_costs x
  WHERE x.company_id = c AND (p_after IS NULL OR x.id < p_after) AND (p_status IS NULL OR x.status = p_status)
    AND (p_from IS NULL OR x.doc_date >= p_from) AND (p_to IS NULL OR x.doc_date <= p_to)
    AND (p_q IS NULL OR app_private.q_match(p_q, CASE WHEN x.no IS NOT NULL THEN app_private.document_number(x.branch_id, 'landed_cost', x.year, x.no) END, x.note))
  ORDER BY x.id DESC LIMIT 101;
END $$;

CREATE FUNCTION app.read_landed_cost(p_lc uuid)
RETURNS TABLE (id uuid, status text, number text, branch_id uuid, doc_date date, note text,
  invoices jsonb, lines jsonb, allocations jsonb, total_base numeric, inventory_base numeric, cogs_base numeric,
  links jsonb, prev_id uuid, next_id uuid, posted_at timestamptz, reversed_at timestamptz, reversal_reason text,
  created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.landed_costs;
BEGIN
  PERFORM app_private.require_any('inventory.receive');
  SELECT * INTO d FROM app.landed_costs x WHERE x.company_id = c AND x.id = p_lc;
  IF d.id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT d.id, d.status, CASE WHEN d.no IS NOT NULL THEN app_private.document_number(d.branch_id, 'landed_cost', d.year, d.no) END,
    d.branch_id, d.doc_date, d.note,
    CASE WHEN d.status = 'draft' THEN
      (SELECT coalesce(jsonb_agg(jsonb_build_object('id', pi.id, 'number', app_private.document_number(pi.branch_id, 'purchase_invoice', pi.year, pi.no),
         'supplier_name', pt.name, 'doc_date', pi.doc_date, 'currency', pi.currency, 'total_tx', pi.total_tx, 'goods_base', pi.goods_base) ORDER BY pi.id), '[]')
       FROM jsonb_array_elements_text(coalesce(d.body -> 'invoices', '[]')) AS j (inv_id)
       JOIN app.purchase_invoices pi ON pi.company_id = c AND pi.id = j.inv_id::uuid
       LEFT JOIN app.parties pt ON pt.company_id = c AND pt.id = pi.supplier_id)
    ELSE
      (SELECT coalesce(jsonb_agg(jsonb_build_object('id', pi.id, 'number', app_private.document_number(pi.branch_id, 'purchase_invoice', pi.year, pi.no),
         'supplier_name', pt.name, 'doc_date', pi.doc_date, 'currency', pi.currency, 'total_tx', pi.total_tx, 'goods_base', pi.goods_base) ORDER BY pi.id), '[]')
       FROM app.landed_cost_invoices lci
       JOIN app.purchase_invoices pi ON pi.company_id = c AND pi.id = lci.invoice_id
       LEFT JOIN app.parties pt ON pt.company_id = c AND pt.id = pi.supplier_id
       WHERE lci.company_id = c AND lci.landed_cost_id = d.id)
    END,
    CASE WHEN d.status = 'draft' THEN coalesce(d.body -> 'lines', '[]'::jsonb)
    ELSE
      (SELECT coalesce(jsonb_agg(jsonb_build_object('line_no', l.line_no, 'cost_type', l.cost_type, 'cost_type_name', ct.name,
         'party', l.party_id, 'party_name', pt.name, 'settlement', l.settlement, 'treasury', l.treasury_id, 'payment', l.payment_id,
         'currency', l.currency, 'rate_basis', l.rate_basis, 'rate', l.rate, 'amount', l.amount_tx, 'amount_base', l.amount_base,
         'method', l.method, 'note', l.note) ORDER BY l.line_no), '[]')
       FROM app.landed_cost_lines l
       JOIN app.landed_cost_types ct ON ct.company_id = c AND ct.code = l.cost_type
       LEFT JOIN app.parties pt ON pt.company_id = c AND pt.id = l.party_id
       WHERE l.company_id = c AND l.landed_cost_id = d.id)
    END,
    CASE WHEN d.status = 'draft' THEN '[]'::jsonb
    ELSE
      (SELECT coalesce(jsonb_agg(jsonb_build_object('cost_line_no', a.cost_line_no, 'invoice_id', a.invoice_id,
         'invoice_number', app_private.document_number(pi.branch_id, 'purchase_invoice', pi.year, pi.no),
         'invoice_line_no', a.invoice_line_no, 'variant_id', a.variant_id, 'product_name', pr.name, 'label', v.label,
         'total_base', a.total_base, 'inventory_base', a.inventory_base, 'cogs_base', a.cogs_base)
         ORDER BY a.cost_line_no, a.invoice_id, a.invoice_line_no), '[]')
       FROM app.landed_cost_allocations a
       JOIN app.purchase_invoices pi ON pi.company_id = c AND pi.id = a.invoice_id
       JOIN app.product_variants v ON v.company_id = c AND v.id = a.variant_id
       JOIN app.products pr ON pr.company_id = c AND pr.id = v.product_id
       WHERE a.company_id = c AND a.landed_cost_id = d.id)
    END,
    d.total_base, d.inventory_base, d.cogs_base,
    jsonb_build_object(
      'entries', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', j.id, 'kind', j.kind, 'event', j.event_key) ORDER BY j.entry_seq), '[]')
                  FROM app.journal_entries j WHERE j.company_id = c AND j.source_type = 'landed_cost' AND j.source_id = d.id),
      'stock_document', d.stock_document_id, 'reversal_stock_document', d.reversal_stock_document_id),
    (SELECT x.id FROM app.landed_costs x WHERE x.company_id = c AND x.id > d.id ORDER BY x.id LIMIT 1),
    (SELECT x.id FROM app.landed_costs x WHERE x.company_id = c AND x.id < d.id ORDER BY x.id DESC LIMIT 1),
    d.posted_at, d.reversed_at, d.reversal_reason, d.created_at, d.version;
END $$;

GRANT EXECUTE ON FUNCTION app.list_landed_cost_types(uuid), app.list_landed_costs(text, text, date, date, uuid), app.read_landed_cost(uuid) TO qayd_app;
