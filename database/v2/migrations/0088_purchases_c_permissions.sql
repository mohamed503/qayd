-- R6-4 الجزء ج (C10): فصل مفاتيح المشتريات عن inventory.receive، ودور «مسؤول مشتريات»، وقراءات تُفتح بالمفاتيح الوظيفية.
-- procurement.order (فرع) أوامر الشراء · procurement.receive (مخزن) أذون الاستلام · procurement.invoice (فرع) الفواتير
-- procurement.landed_cost (فرع) التكاليف الإضافية · procurement.return_draft (مخزن) مسودة المرتجع · procurement.return القائم: ترحيله وعكسه.
-- inventory.receive يبقى لاستلام المخزون خارج المشتريات (المناقلات). المعالجات والقراءات أدناه نسخ آخر تعريف مع تبديل المفتاح وحده.
SET LOCAL ROLE qayd_owner;

-- 1. المفاتيح الخمسة (بالنشاط، كتابة، عادية) ---------------------------------------------------------
ALTER TABLE app.permissions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE app.roles NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.permissions (key, finest_scope, by_activity, kind, risk, owner_only, when_read_only, when_suspended) VALUES
  ('procurement.order', 'branch', true, 'write', 'normal', false, false, false),
  ('procurement.receive', 'warehouse', true, 'write', 'normal', false, false, false),
  ('procurement.invoice', 'branch', true, 'write', 'normal', false, false, false),
  ('procurement.landed_cost', 'branch', true, 'write', 'normal', false, false, false),
  ('procurement.return_draft', 'warehouse', true, 'write', 'normal', false, false, false);

-- 2. الدور الجديد: مسؤول مشتريات (دورة الشراء كلها دون الدفع والإعدادات) ---------------------------------
INSERT INTO app.roles (id, key, name) VALUES ('00000000-0000-7000-9000-000000000009', 'purchasing_officer', 'مسؤول مشتريات');

-- 3. القوالب: المالك الكل · مدير الشركة ومدير الفرع الدورة كلها · المحاسب الفاتورة والتكاليف ومسودة المرتجع
-- · أمين المخزن الاستلام ومسودة المرتجع (تثبيت المالك) · مسؤول المشتريات الدورة والموردون
INSERT INTO app.role_permissions (role_id, permission_key)
SELECT r.id::uuid, k FROM (VALUES
  ('00000000-0000-7000-9000-000000000001', '{procurement.order,procurement.receive,procurement.invoice,procurement.landed_cost,procurement.return_draft}'::text[]),
  ('00000000-0000-7000-9000-000000000002', '{procurement.order,procurement.receive,procurement.invoice,procurement.landed_cost,procurement.return_draft}'),
  ('00000000-0000-7000-9000-000000000003', '{procurement.order,procurement.receive,procurement.invoice,procurement.landed_cost,procurement.return,procurement.return_draft}'),
  ('00000000-0000-7000-9000-000000000004', '{procurement.invoice,procurement.landed_cost,procurement.return_draft}'),
  ('00000000-0000-7000-9000-000000000006', '{procurement.receive,procurement.return_draft}'),
  ('00000000-0000-7000-9000-000000000009', '{catalog.view,inventory.view,branches.view,stock.availability_others,procurement.view,procurement.order,procurement.receive,procurement.invoice,procurement.landed_cost,procurement.return,procurement.return_draft,procurement.manage_suppliers}')
) AS r (id, keys), unnest(r.keys) k;
ALTER TABLE app.roles FORCE ROW LEVEL SECURITY;
ALTER TABLE app.role_permissions FORCE ROW LEVEL SECURITY;
ALTER TABLE app.permissions FORCE ROW LEVEL SECURITY;

-- 4. صلاحية كل أمر ----------------------------------------------------------------------------
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
UPDATE app.command_types SET permission = CASE
    WHEN type LIKE 'po.%' THEN 'procurement.order'
    WHEN type LIKE 'gr.%' THEN 'procurement.receive'
    WHEN type LIKE 'purchases.%' THEN 'procurement.invoice'
    WHEN type LIKE 'lc.%' THEN 'procurement.landed_cost'
    WHEN type IN ('purchase_returns.save', 'purchase_returns.delete') THEN 'procurement.return_draft'
    ELSE 'procurement.return' END
WHERE permission = 'inventory.receive' AND (type LIKE 'po.%' OR type LIKE 'gr.%' OR type LIKE 'purchases.%' OR type LIKE 'lc.%' OR type LIKE 'purchase_returns.%');
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF (SELECT count(*) FROM app.command_types WHERE permission LIKE 'procurement.%' AND type ~ '^(po|gr|purchases|lc|purchase_returns)\.') <> 20 THEN
    RAISE EXCEPTION 'R6-4C: expected 20 purchase commands';
  END IF;
END $$;

-- 5. المعالجات والقراءات ------------------------------------------------------------------------
-- app.check_supplier_invoice_no (من 0080): {procurement.invoice}
CREATE OR REPLACE FUNCTION app.check_supplier_invoice_no(p_supplier uuid, p_no text, p_date date, p_invoice uuid)
RETURNS TABLE (duplicate boolean, invoice_id uuid, number text, nearby jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_key text := app_private.norm_supplier_no(p_no);
  v_year smallint := 0;
  hit app.purchase_invoices;
BEGIN
  IF NOT app_private.has_any_scope('{procurement.invoice}') THEN
    PERFORM app_private.require_any('procurement.invoice');
  END IF;
  IF p_supplier IS NULL THEN
    PERFORM app_private.invalid('supplier');
  END IF;
  IF coalesce((SELECT s.renumbers_yearly FROM app.supplier_profiles s WHERE s.company_id = c AND s.party_id = p_supplier), false) AND p_date IS NOT NULL THEN
    v_year := extract(year FROM p_date)::smallint;
  END IF;
  SELECT * INTO hit FROM app.purchase_invoices x WHERE x.company_id = c AND x.supplier_id = p_supplier AND x.supplier_no_key = v_key AND x.no_year = v_year
    AND x.status = 'posted' AND x.id IS DISTINCT FROM p_invoice LIMIT 1;
  RETURN QUERY SELECT hit.id IS NOT NULL, hit.id,
    CASE WHEN hit.id IS NOT NULL THEN app_private.document_number(hit.branch_id, 'purchase_invoice', hit.year, hit.no) END,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'number', app_private.document_number(x.branch_id, 'purchase_invoice', x.year, x.no),
       'date', x.doc_date, 'supplier_no', x.supplier_no, 'total', x.total_tx, 'currency', x.currency) ORDER BY x.doc_date DESC), '[]')
     FROM app.purchase_invoices x WHERE x.company_id = c AND x.supplier_id = p_supplier AND x.status = 'posted' AND x.id IS DISTINCT FROM p_invoice
       AND p_date IS NOT NULL AND x.doc_date BETWEEN p_date - 3 AND p_date + 3);
END $$;

-- app.read_last_purchase_price (من 0080): {procurement.invoice,procurement.order}
CREATE OR REPLACE FUNCTION app.read_last_purchase_price(p_supplier uuid, p_variant uuid)
RETURNS TABLE (price numeric, currency text, unit_id uuid, factor numeric, doc_date date, invoice_id uuid, number text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{procurement.invoice,procurement.order}') THEN
    PERFORM app_private.require_any('procurement.invoice');
  END IF;
  RETURN QUERY SELECT z.price, z.currency, z.unit_id, z.factor, z.doc_date, z.id, z.number FROM (VALUES (1)) AS one (k)
  LEFT JOIN LATERAL (SELECT l.price, x.currency, l.unit_id, l.factor, x.doc_date, x.id, app_private.document_number(x.branch_id, 'purchase_invoice', x.year, x.no) AS number
    FROM app.purchase_invoice_lines l JOIN app.purchase_invoices x ON x.company_id = l.company_id AND x.id = l.invoice_id
    WHERE l.company_id = c AND l.variant_id = p_variant AND x.supplier_id = p_supplier AND x.status = 'posted'
    ORDER BY x.doc_date DESC, x.id DESC, l.line_no LIMIT 1) z ON true;
END $$;

-- app.list_purchase_orders (من 0082): {procurement.view,procurement.order,procurement.receive}
CREATE OR REPLACE FUNCTION app.list_purchase_orders(p_q text, p_status text, p_after uuid)
RETURNS TABLE (id uuid, status text, number text, doc_date date, expected_date date, supplier_id uuid, supplier_name text,
  currency text, total_tx numeric, ordered_qty numeric, received_qty numeric, warehouse_id uuid, branch_id uuid, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{procurement.view,procurement.order,procurement.receive}') THEN
    PERFORM app_private.require_any('procurement.view');
  END IF;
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
    AND app_private.can_any('{procurement.view,procurement.order,procurement.receive}', NULL, x.warehouse_id)
  ORDER BY x.id DESC LIMIT 101;
END $$;

-- app.read_purchase_order (من 0082): {procurement.view,procurement.order,procurement.receive}
CREATE OR REPLACE FUNCTION app.read_purchase_order(p_order uuid)
RETURNS TABLE (id uuid, status text, number text, branch_id uuid, warehouse_id uuid, supplier_id uuid, supplier_name text,
  doc_date date, expected_date date, currency text, rate_basis text, rate numeric, rate_reference text, note text,
  lines jsonb, total_tx numeric, links jsonb, prev_id uuid, next_id uuid, approved_at timestamptz, closed_at timestamptz,
  close_reason text, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_orders;
BEGIN
  IF NOT app_private.has_any_scope('{procurement.view,procurement.order,procurement.receive}') THEN
    PERFORM app_private.require_any('procurement.view');
  END IF;
  SELECT * INTO d FROM app.purchase_orders x WHERE x.company_id = c AND x.id = p_order;
  IF d.id IS NULL OR NOT app_private.can_any('{procurement.view,procurement.order,procurement.receive}', NULL, d.warehouse_id) THEN RETURN; END IF;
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
    (SELECT x.id FROM app.purchase_orders x WHERE x.company_id = c AND x.id > d.id AND app_private.can_any('{procurement.view,procurement.order,procurement.receive}', NULL, x.warehouse_id) ORDER BY x.id LIMIT 1),
    (SELECT x.id FROM app.purchase_orders x WHERE x.company_id = c AND x.id < d.id AND app_private.can_any('{procurement.view,procurement.order,procurement.receive}', NULL, x.warehouse_id) ORDER BY x.id DESC LIMIT 1),
    d.approved_at, d.closed_at, d.close_reason, d.created_at, d.version;
END $$;

-- app.list_purchase_receipts (من 0082): {procurement.view,procurement.receive,procurement.invoice}
CREATE OR REPLACE FUNCTION app.list_purchase_receipts(p_q text, p_status text, p_after uuid)
RETURNS TABLE (id uuid, status text, number text, doc_date date, supplier_id uuid, supplier_name text, order_id uuid, order_number text,
  currency text, total_tx numeric, total_base numeric, uninvoiced_qty numeric, warehouse_id uuid, branch_id uuid, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{procurement.view,procurement.receive,procurement.invoice}') THEN
    PERFORM app_private.require_any('procurement.view');
  END IF;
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
    AND app_private.can_any('{procurement.view,procurement.receive,procurement.invoice}', NULL, x.warehouse_id)
  ORDER BY x.id DESC LIMIT 101;
END $$;

-- app.read_purchase_receipt (من 0082): {procurement.view,procurement.receive,procurement.invoice}
CREATE OR REPLACE FUNCTION app.read_purchase_receipt(p_receipt uuid)
RETURNS TABLE (id uuid, status text, number text, branch_id uuid, warehouse_id uuid, supplier_id uuid, supplier_name text,
  order_id uuid, order_number text, doc_date date, currency text, rate_basis text, rate numeric, rate_reference text, note text,
  lines jsonb, total_tx numeric, total_base numeric, links jsonb, prev_id uuid, next_id uuid,
  posted_at timestamptz, reversed_at timestamptz, reversal_reason text, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_receipts;
BEGIN
  IF NOT app_private.has_any_scope('{procurement.view,procurement.receive,procurement.invoice}') THEN
    PERFORM app_private.require_any('procurement.view');
  END IF;
  SELECT * INTO d FROM app.purchase_receipts x WHERE x.company_id = c AND x.id = p_receipt;
  IF d.id IS NULL OR NOT app_private.can_any('{procurement.view,procurement.receive,procurement.invoice}', NULL, d.warehouse_id) THEN RETURN; END IF;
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
    (SELECT x.id FROM app.purchase_receipts x WHERE x.company_id = c AND x.id > d.id AND app_private.can_any('{procurement.view,procurement.receive,procurement.invoice}', NULL, x.warehouse_id) ORDER BY x.id LIMIT 1),
    (SELECT x.id FROM app.purchase_receipts x WHERE x.company_id = c AND x.id < d.id AND app_private.can_any('{procurement.view,procurement.receive,procurement.invoice}', NULL, x.warehouse_id) ORDER BY x.id DESC LIMIT 1),
    d.posted_at, d.reversed_at, d.reversal_reason, d.created_at, d.version;
END $$;

-- app.list_open_receipt_lines (من 0082): {procurement.view,procurement.receive,procurement.invoice}
CREATE OR REPLACE FUNCTION app.list_open_receipt_lines(p_supplier uuid, p_after uuid)
RETURNS TABLE (receipt_id uuid, receipt_number text, doc_date date, warehouse_id uuid, currency text, rate numeric,
  line_no smallint, variant_id uuid, product_name text, label text, unit_id uuid, unit_name text, factor numeric,
  base_unit text, qty numeric, invoiced_qty numeric, uninvoiced_qty numeric, price numeric, value_base numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{procurement.view,procurement.receive,procurement.invoice}') THEN
    PERFORM app_private.require_any('procurement.view');
  END IF;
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
    AND app_private.can_any('{procurement.view,procurement.receive,procurement.invoice}', NULL, g.warehouse_id)
  ORDER BY g.id DESC, l.line_no LIMIT 101;
END $$;

-- app.list_purchase_invoices (من 0080): {procurement.view,procurement.invoice,procurement.landed_cost,procurement.return,procurement.return_draft}
CREATE OR REPLACE FUNCTION app.list_purchase_invoices(p_q text, p_status text, p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, status text, number text, doc_date date, supplier_id uuid, supplier_name text, supplier_no text, currency text,
  total_tx numeric, total_base numeric, warehouse_id uuid, branch_id uuid, settlement text, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{procurement.view,procurement.invoice,procurement.landed_cost,procurement.return,procurement.return_draft}') THEN
    PERFORM app_private.require_any('procurement.view');
  END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('draft', 'posted', 'reversed') THEN
    PERFORM app_private.invalid('status');
  END IF;
  RETURN QUERY SELECT x.id, x.status, CASE WHEN x.no IS NOT NULL THEN app_private.document_number(x.branch_id, 'purchase_invoice', x.year, x.no) END,
    x.doc_date, x.supplier_id, pt.name, x.supplier_no, x.currency,
    coalesce(x.total_tx, (SELECT sum(app_private.draft_line_net(e)) FROM jsonb_array_elements(x.body -> 'lines') e)),
    x.total_base, x.warehouse_id, x.branch_id, x.settlement, x.created_at, x.version
  FROM app.purchase_invoices x
  LEFT JOIN app.parties pt ON pt.company_id = x.company_id AND pt.id = x.supplier_id
  WHERE x.company_id = c AND (p_after IS NULL OR x.id < p_after) AND (p_status IS NULL OR x.status = p_status)
    AND (p_from IS NULL OR x.doc_date >= p_from) AND (p_to IS NULL OR x.doc_date <= p_to)
    AND (p_q IS NULL OR app_private.q_match(p_q, CASE WHEN x.no IS NOT NULL THEN app_private.document_number(x.branch_id, 'purchase_invoice', x.year, x.no) END,
         pt.name, x.supplier_no, x.supplier_no_key, x.note))
    AND app_private.can_any('{procurement.view,procurement.invoice,procurement.landed_cost,procurement.return,procurement.return_draft}', NULL, x.warehouse_id)
  ORDER BY x.id DESC LIMIT 101;
END $$;

-- app.read_purchase_invoice (من 0084): {procurement.view,procurement.invoice,procurement.landed_cost,procurement.return,procurement.return_draft}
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
  IF NOT app_private.has_any_scope('{procurement.view,procurement.invoice,procurement.landed_cost,procurement.return,procurement.return_draft}') THEN
    PERFORM app_private.require_any('procurement.view');
  END IF;
  SELECT * INTO d FROM app.purchase_invoices x WHERE x.company_id = c AND x.id = p_invoice;
  IF d.id IS NULL OR NOT app_private.can_any('{procurement.view,procurement.invoice,procurement.landed_cost,procurement.return,procurement.return_draft}', NULL, d.warehouse_id) THEN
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
    (SELECT x.id FROM app.purchase_invoices x WHERE x.company_id = c AND x.id > d.id AND app_private.can_any('{procurement.view,procurement.invoice,procurement.landed_cost,procurement.return,procurement.return_draft}', NULL, x.warehouse_id) ORDER BY x.id LIMIT 1),
    (SELECT x.id FROM app.purchase_invoices x WHERE x.company_id = c AND x.id < d.id AND app_private.can_any('{procurement.view,procurement.invoice,procurement.landed_cost,procurement.return,procurement.return_draft}', NULL, x.warehouse_id) ORDER BY x.id DESC LIMIT 1),
    d.posted_at, d.reversed_at, d.reversal_reason, d.created_at, d.version;
END $$;

-- app.list_landed_cost_types (من 0083): {procurement.view,procurement.landed_cost}
CREATE OR REPLACE FUNCTION app.list_landed_cost_types(p_after uuid)
RETURNS TABLE (code text, name text, capitalizable boolean, active boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{procurement.view,procurement.landed_cost}') THEN
    PERFORM app_private.require_any('procurement.view');
  END IF;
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

-- app.list_landed_costs (من 0083): {procurement.view,procurement.landed_cost}
CREATE OR REPLACE FUNCTION app.list_landed_costs(p_q text, p_status text, p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, status text, number text, doc_date date, branch_id uuid, total_base numeric, inventory_base numeric, cogs_base numeric,
  invoice_count integer, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{procurement.view,procurement.landed_cost}') THEN
    PERFORM app_private.require_any('procurement.view');
  END IF;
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

-- app.read_landed_cost (من 0083): {procurement.view,procurement.landed_cost}
CREATE OR REPLACE FUNCTION app.read_landed_cost(p_lc uuid)
RETURNS TABLE (id uuid, status text, number text, branch_id uuid, doc_date date, note text,
  invoices jsonb, lines jsonb, allocations jsonb, total_base numeric, inventory_base numeric, cogs_base numeric,
  links jsonb, prev_id uuid, next_id uuid, posted_at timestamptz, reversed_at timestamptz, reversal_reason text,
  created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.landed_costs;
BEGIN
  IF NOT app_private.has_any_scope('{procurement.view,procurement.landed_cost}') THEN
    PERFORM app_private.require_any('procurement.view');
  END IF;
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

-- app.list_purchase_returns (من 0084): {procurement.view,procurement.return,procurement.return_draft}
CREATE OR REPLACE FUNCTION app.list_purchase_returns(p_q text, p_status text, p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, status text, number text, doc_date date, invoice_id uuid, invoice_number text, supplier_id uuid, supplier_name text,
  currency text, total_tx numeric, total_base numeric, warehouse_id uuid, branch_id uuid, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{procurement.view,procurement.return,procurement.return_draft}') THEN
    PERFORM app_private.require_any('procurement.view');
  END IF;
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
    AND app_private.can_any('{procurement.view,procurement.return,procurement.return_draft}', NULL, x.warehouse_id)
  ORDER BY x.id DESC LIMIT 101;
END $$;

-- app.read_purchase_return (من 0084): {procurement.view,procurement.return,procurement.return_draft}
CREATE OR REPLACE FUNCTION app.read_purchase_return(p_return uuid)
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
  IF NOT app_private.has_any_scope('{procurement.view,procurement.return,procurement.return_draft}') THEN
    PERFORM app_private.require_any('procurement.view');
  END IF;
  SELECT * INTO d FROM app.purchase_returns x WHERE x.company_id = c AND x.id = p_return;
  IF d.id IS NULL OR NOT app_private.can_any('{procurement.view,procurement.return,procurement.return_draft}', NULL, d.warehouse_id) THEN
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
    (SELECT x.id FROM app.purchase_returns x WHERE x.company_id = c AND x.id > d.id AND app_private.can_any('{procurement.view,procurement.return,procurement.return_draft}', NULL, x.warehouse_id) ORDER BY x.id LIMIT 1),
    (SELECT x.id FROM app.purchase_returns x WHERE x.company_id = c AND x.id < d.id AND app_private.can_any('{procurement.view,procurement.return,procurement.return_draft}', NULL, x.warehouse_id) ORDER BY x.id DESC LIMIT 1),
    d.posted_at, d.reversed_at, d.reversal_reason, d.created_at, d.version;
END $$;

-- app_private.do_po_save (من 0082): procurement.order
CREATE OR REPLACE FUNCTION app_private.do_po_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  PERFORM app_private.require('procurement.order', v_branch, v_wh);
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

-- app_private.guard_po (من 0082): procurement.order
CREATE OR REPLACE FUNCTION app_private.guard_po(p_id text, p_version jsonb) RETURNS app.purchase_orders
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.purchase_orders;
BEGIN
  BEGIN
    SELECT * INTO d FROM app.purchase_orders x WHERE x.company_id = app.company_id() AND x.id = p_id::uuid FOR UPDATE;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('order');
  END;
  IF d.id IS NULL OR NOT app_private.can('procurement.order', NULL, d.warehouse_id) THEN
    PERFORM app_private.require_any('procurement.order');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_version IS NOT NULL AND (jsonb_typeof(p_version) IS DISTINCT FROM 'number' OR (p_version::text)::numeric <> d.version) THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  RETURN d;
END $$;

-- app_private.do_gr_save (من 0082): procurement.receive
CREATE OR REPLACE FUNCTION app_private.do_gr_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  PERFORM app_private.require('procurement.receive', NULL, v_wh); -- أمين المخزن بمنحٍ على مخزنه (C10): النطاق مخزن، لا فرع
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

-- app_private.do_gr_post (من 0082): procurement.receive
CREATE OR REPLACE FUNCTION app_private.do_gr_post(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  PERFORM app_private.require_stock('procurement.receive', d.warehouse_id, l);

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

-- app_private.do_gr_reverse_mfa (من 0082): procurement.receive
CREATE OR REPLACE FUNCTION app_private.do_gr_reverse_mfa(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  PERFORM app_private.require_stock('procurement.receive', d.warehouse_id, l);
  PERFORM app_private.stock_apply(v_doc, 'purchase_receipt', true, l);
  PERFORM app_private.stock_document(v_doc, 'purchase_receipt', d.branch_id, p_op, d.stock_document_id);

  UPDATE app.purchase_receipts x SET status = 'reversed', reversed_by = app.user_id(), reversed_at = now(), reversal_reason = v_reason,
    reversal_stock_document_id = v_doc, updated_by = app.user_id()
  WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_receipt_reversed', d.id);
  RETURN app_private.res('purchase_receipt', d.id, v_ver);
END $$;

-- app_private.guard_gr (من 0082): procurement.receive
CREATE OR REPLACE FUNCTION app_private.guard_gr(p_id text, p_version jsonb) RETURNS app.purchase_receipts
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.purchase_receipts;
BEGIN
  BEGIN
    SELECT * INTO d FROM app.purchase_receipts x WHERE x.company_id = app.company_id() AND x.id = p_id::uuid FOR UPDATE;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('receipt');
  END;
  IF d.id IS NULL OR NOT app_private.can('procurement.receive', NULL, d.warehouse_id) THEN
    PERFORM app_private.require_any('procurement.receive');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_version IS NOT NULL AND (jsonb_typeof(p_version) IS DISTINCT FROM 'number' OR (p_version::text)::numeric <> d.version) THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  RETURN d;
END $$;

-- app_private.do_purchase_save (من 0080): procurement.invoice
CREATE OR REPLACE FUNCTION app_private.do_purchase_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  d app.purchase_invoices;
  v_id uuid;
  v_wh uuid;
  v_branch uuid;
  v_sup uuid;
  v_tr uuid;
  v_date date := app_private.date_arg(p ->> 'date', 'date');
  v_due date := CASE WHEN p ->> 'due_date' IS NULL THEN NULL ELSE app_private.date_arg(p ->> 'due_date', 'due_date') END;
  v_cur text := coalesce(p ->> 'currency', (SELECT x.base_currency FROM app.companies x WHERE x.id = c));
  v_basis text := p ->> 'rate_basis';
  v_rate numeric;
  v_lines jsonb := app_private.purchase_lines(coalesce(p -> 'lines', '[]'), false);
  v_body jsonb;
  v_ver integer;
BEGIN
  BEGIN
    v_wh := (p ->> 'warehouse')::uuid;
    v_branch := (p ->> 'branch')::uuid;
    v_sup := (p ->> 'supplier')::uuid;
    v_tr := (p ->> 'treasury')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('invoice');
  END;
  IF NOT EXISTS (SELECT 1 FROM app.warehouses x WHERE x.company_id = c AND x.id = v_wh) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM app_private.require_stock('procurement.invoice', v_wh, v_lines);
  IF NOT EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND b.id = v_branch AND b.status = 'active') THEN
    PERFORM app_private.invalid('branch');
  END IF;
  IF v_sup IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.party_roles r WHERE r.company_id = c AND r.party_id = v_sup AND r.role = 'supplier' AND r.status = 'active') THEN
    PERFORM app_private.invalid('supplier');
  END IF;
  IF v_tr IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.treasuries t WHERE t.company_id = c AND t.id = v_tr) THEN
    PERFORM app_private.invalid('treasury');
  END IF;
  IF v_cur !~ '^[A-Z]{3}$' THEN
    PERFORM app_private.invalid('currency');
  END IF;
  IF p -> 'rate' IS NOT NULL AND jsonb_typeof(p -> 'rate') <> 'null' THEN
    IF jsonb_typeof(p -> 'rate') <> 'number' OR (p ->> 'rate')::numeric <= 0 OR (p ->> 'rate')::numeric >= 10000000000
       OR round((p ->> 'rate')::numeric, 10) <> (p ->> 'rate')::numeric THEN
      PERFORM app_private.invalid('rate');
    END IF;
    v_rate := (p ->> 'rate')::numeric;
  END IF;
  IF v_basis IS NOT NULL AND v_basis NOT IN ('official', 'market', 'actual') THEN
    PERFORM app_private.invalid('rate_basis');
  END IF;
  IF jsonb_typeof(coalesce(p -> 'advances', '[]')) <> 'array' OR jsonb_array_length(coalesce(p -> 'advances', '[]')) > 10 THEN
    PERFORM app_private.invalid('advances');
  END IF;
  v_body := jsonb_build_object('lines', v_lines, 'advances', coalesce(p -> 'advances', '[]'), 'rate', v_rate);
  IF p ->> 'invoice' IS NULL THEN
    v_id := app_private.new_id();
    INSERT INTO app.purchase_invoices (company_id, id, status, branch_id, warehouse_id, supplier_id, doc_date, due_date, currency, rate_basis, rate_reference,
      supplier_no, supplier_no_key, settlement, treasury_id, note, body, created_by, updated_by)
    VALUES (c, v_id, 'draft', v_branch, v_wh, v_sup, v_date, v_due, v_cur, v_basis, nullif(btrim(coalesce(p ->> 'rate_reference', '')), ''),
      nullif(btrim(coalesce(p ->> 'supplier_no', '')), ''), app_private.norm_supplier_no(p ->> 'supplier_no'), coalesce(p ->> 'settlement', 'credit'), v_tr,
      nullif(btrim(coalesce(p ->> 'note', '')), ''), v_body, app.user_id(), app.user_id())
    RETURNING version INTO v_ver;
  ELSE
    d := app_private.guard_purchase(p ->> 'invoice', coalesce(p -> 'version', 'null'::jsonb));
    v_id := d.id;
    IF d.status <> 'draft' THEN
      RAISE EXCEPTION 'already posted' USING ERRCODE = 'QDSTA', DETAIL = 'ALREADY_POSTED';
    END IF;
    UPDATE app.purchase_invoices x SET branch_id = v_branch, warehouse_id = v_wh, supplier_id = v_sup, doc_date = v_date, due_date = v_due, currency = v_cur,
      rate_basis = v_basis, rate_reference = nullif(btrim(coalesce(p ->> 'rate_reference', '')), ''), supplier_no = nullif(btrim(coalesce(p ->> 'supplier_no', '')), ''),
      supplier_no_key = app_private.norm_supplier_no(p ->> 'supplier_no'), settlement = coalesce(p ->> 'settlement', 'credit'), treasury_id = v_tr,
      note = nullif(btrim(coalesce(p ->> 'note', '')), ''), body = v_body, updated_by = app.user_id()
    WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO v_ver;
  END IF;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_draft_saved', v_id);
  RETURN app_private.res('purchase_invoice', v_id, v_ver);
END $$;

-- app_private.do_purchase_post (من 0082): procurement.invoice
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
      PERFORM app_private.require_stock('procurement.invoice', v_wh, (SELECT jsonb_agg(e) FROM jsonb_array_elements(l) e WHERE (e ->> 'warehouse')::uuid = v_wh));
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

-- app_private.do_purchase_reverse (من 0084): procurement.invoice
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
      PERFORM app_private.require_stock('procurement.invoice', w, (SELECT jsonb_agg(x) FROM jsonb_array_elements(l) x WHERE (x ->> 'warehouse')::uuid = w));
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
        PERFORM app_private.require('procurement.invoice', NULL, w);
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

-- app_private.guard_purchase (من 0080): procurement.invoice
CREATE OR REPLACE FUNCTION app_private.guard_purchase(p_id text, p_version jsonb) RETURNS app.purchase_invoices
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE d app.purchase_invoices;
BEGIN
  BEGIN
    SELECT * INTO d FROM app.purchase_invoices x WHERE x.company_id = app.company_id() AND x.id = p_id::uuid FOR UPDATE;
  EXCEPTION WHEN invalid_text_representation THEN
    PERFORM app_private.invalid('invoice');
  END;
  IF d.id IS NULL OR NOT app_private.can('procurement.invoice', NULL, d.warehouse_id) THEN
    PERFORM app_private.require_any('procurement.invoice');
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_version IS NOT NULL AND (jsonb_typeof(p_version) IS DISTINCT FROM 'number' OR (p_version::text)::numeric <> d.version) THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  RETURN d;
END $$;

-- app_private.do_lc_save (من 0083): procurement.landed_cost
CREATE OR REPLACE FUNCTION app_private.do_lc_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  PERFORM app_private.require_any('procurement.landed_cost');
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

-- app_private.do_lc_post (من 0083): procurement.landed_cost
CREATE OR REPLACE FUNCTION app_private.do_lc_post(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
      PERFORM app_private.require('procurement.landed_cost', NULL, w.wh);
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

-- app_private.do_lc_reverse (من 0083): procurement.landed_cost
CREATE OR REPLACE FUNCTION app_private.do_lc_reverse(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
        PERFORM app_private.require('procurement.landed_cost', NULL, w);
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

-- app_private.guard_lc (من 0083): procurement.landed_cost
CREATE OR REPLACE FUNCTION app_private.guard_lc(p_id text, p_ver jsonb) RETURNS app.landed_costs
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
  PERFORM app_private.require_any('procurement.landed_cost');
  IF p_ver IS DISTINCT FROM to_jsonb(d.version) THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  RETURN d;
END $$;

-- app_private.do_purchase_return_save (من 0084): procurement.return_draft
CREATE OR REPLACE FUNCTION app_private.do_purchase_return_save(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
  PERFORM app_private.require('procurement.return_draft', NULL, v_wh);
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

-- app_private.do_purchase_return_post (من 0084): procurement.return
CREATE OR REPLACE FUNCTION app_private.do_purchase_return_post(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
    PERFORM app_private.require('procurement.return', NULL, w.wh);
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

-- app_private.do_purchase_return_reverse (من 0084): procurement.return
CREATE OR REPLACE FUNCTION app_private.do_purchase_return_reverse(p_op uuid, p jsonb, p_expected integer) RETURNS jsonb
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
    PERFORM app_private.require('procurement.return', NULL, w);
  END LOOP;
  PERFORM app_private.stock_apply(v_doc, 'purchase_return', true, l);
  PERFORM app_private.stock_document(v_doc, 'purchase_return', d.branch_id, p_op, d.stock_document_id);

  UPDATE app.purchase_returns x SET status = 'reversed', reversed_by = app.user_id(), reversed_at = now(), reversal_reason = v_reason,
    reversal_stock_document_id = v_doc, updated_by = app.user_id()
  WHERE x.company_id = c AND x.id = d.id RETURNING x.version INTO v_ver;
  PERFORM app_private.record_company_event(c, app.user_id(), 'purchase_return_reversed', d.id);
  RETURN app_private.res('purchase_return', d.id, v_ver);
END $$;

-- app_private.guard_purchase_return (من 0084): {return,return_draft}
CREATE OR REPLACE FUNCTION app_private.guard_purchase_return(p_id text, p_ver jsonb) RETURNS app.purchase_returns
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
  IF NOT app_private.can_any('{procurement.return,procurement.return_draft}', NULL, d.warehouse_id) THEN
    PERFORM app_private.require('procurement.return_draft', NULL, d.warehouse_id);
  END IF;
  IF p_ver IS DISTINCT FROM to_jsonb(d.version) THEN
    RAISE EXCEPTION 'version conflict' USING ERRCODE = 'QDVER', DETAIL = d.version::text;
  END IF;
  RETURN d;
END $$;
