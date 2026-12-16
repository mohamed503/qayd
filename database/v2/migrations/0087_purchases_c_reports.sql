-- R6-4 الجزء ج (C11): تقارير المشتريات الستة. قراءة فقط، بالعملة الأساسية المجمَّدة في كل مستند. تُفتح بـ procurement.view
-- أو reports.finance، والصفوف مقصورة على الفروع التي يغطيها أحد المفتاحين. الصفحة 100 صف (+1 للتالي) بمؤشر معرّف.
SET LOCAL ROLE qayd_owner;

-- فروع القارئ (أحد المفتاحين) مع فلتر فرع اختياري
CREATE FUNCTION app_private.purchase_report_branches(p_branch uuid) RETURNS uuid[]
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  k constant text[] := '{procurement.view,reports.finance}';
  v uuid[];
BEGIN
  IF NOT app_private.has_any_scope(k) THEN
    PERFORM app_private.require_any('procurement.view');
  END IF;
  SELECT coalesce(array_agg(b.id), '{}') INTO v FROM app.branches b
  WHERE b.company_id = app.company_id() AND (p_branch IS NULL OR b.id = p_branch) AND app_private.can_any(k, b.id, NULL);
  RETURN v;
END $$;

-- 1. حسب المورد: فواتير مرحّلة ومرتجعات مرحّلة في المدة، والصافي
CREATE FUNCTION app.report_purchases_by_supplier(p_from date, p_to date, p_branch uuid, p_after uuid)
RETURNS TABLE (id uuid, supplier_name text, invoices integer, goods_base numeric, total_base numeric,
  returns integer, returns_base numeric, net_base numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  br uuid[] := app_private.purchase_report_branches(p_branch);
BEGIN
  PERFORM app_private.require_member(); -- القرار في purchase_report_branches (has_any_scope ثم require_any)
  RETURN QUERY
  WITH i AS (
    SELECT x.supplier_id AS s, count(*)::integer AS n, sum(x.goods_base) AS g, sum(x.total_base) AS t FROM app.purchase_invoices x
    WHERE x.company_id = c AND x.status = 'posted' AND x.branch_id = ANY (br)
      AND (p_from IS NULL OR x.doc_date >= p_from) AND (p_to IS NULL OR x.doc_date <= p_to) GROUP BY x.supplier_id
  ), r AS (
    SELECT x.supplier_id AS s, count(*)::integer AS n, sum(x.total_base) AS t FROM app.purchase_returns x
    WHERE x.company_id = c AND x.status = 'posted' AND x.branch_id = ANY (br)
      AND (p_from IS NULL OR x.doc_date >= p_from) AND (p_to IS NULL OR x.doc_date <= p_to) GROUP BY x.supplier_id
  )
  SELECT coalesce(i.s, r.s), pt.name, coalesce(i.n, 0), coalesce(i.g, 0), coalesce(i.t, 0), coalesce(r.n, 0), coalesce(r.t, 0),
    coalesce(i.t, 0) - coalesce(r.t, 0)
  FROM i FULL JOIN r ON r.s = i.s
  LEFT JOIN app.parties pt ON pt.company_id = c AND pt.id = coalesce(i.s, r.s)
  WHERE p_after IS NULL OR coalesce(i.s, r.s) > p_after
  ORDER BY coalesce(i.s, r.s) LIMIT 101;
END $$;

-- 2. حسب الصنف: الكمية بالوحدة الأساسية (المجانية منفصلة) والقيمة المحمَّلة على المخزون ومتوسط تكلفة القطعة
CREATE FUNCTION app.report_purchases_by_item(p_from date, p_to date, p_branch uuid, p_supplier uuid, p_after uuid)
RETURNS TABLE (id uuid, name text, label text, sku text, invoices integer, qty_base numeric, bonus_base numeric,
  value_base numeric, unit_cost numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  br uuid[] := app_private.purchase_report_branches(p_branch);
BEGIN
  PERFORM app_private.require_member(); -- القرار في purchase_report_branches (has_any_scope ثم require_any)
  RETURN QUERY
  WITH a AS (
    SELECT l.variant_id AS v, count(DISTINCT l.invoice_id)::integer AS n, sum(l.qty * l.factor) AS q, sum(l.bonus_qty * l.factor) AS b,
      sum(l.value_base) AS val
    FROM app.purchase_invoice_lines l JOIN app.purchase_invoices x ON x.company_id = l.company_id AND x.id = l.invoice_id
    WHERE l.company_id = c AND x.status = 'posted' AND x.branch_id = ANY (br) AND (p_supplier IS NULL OR x.supplier_id = p_supplier)
      AND (p_from IS NULL OR x.doc_date >= p_from) AND (p_to IS NULL OR x.doc_date <= p_to)
      AND (p_after IS NULL OR l.variant_id > p_after)
    GROUP BY l.variant_id
  )
  SELECT a.v, p.name, pv.label, pv.sku, a.n, a.q, a.b, a.val, round(a.val / nullif(a.q + a.b, 0), 6)
  FROM a JOIN app.product_variants pv ON pv.company_id = c AND pv.id = a.v JOIN app.products p ON p.company_id = c AND p.id = pv.product_id
  ORDER BY a.v LIMIT 101;
END $$;

-- معرّف السطر id = md5(المستند:رقم السطر) لأن المسار يرقّم بعمود id (router.js) وللسطور لا معرّف؛ ثابت ومرتّب.
-- 3. مستلَم غير مفوتر بأعماره: القيمة المفتوحة = قيمة الاستلام بنسبة الكمية غير المفوترة. مجموعها = رصيد grni
CREATE FUNCTION app.report_grni_ageing(p_branch uuid, p_supplier uuid, p_after uuid)
RETURNS TABLE (id uuid, receipt_id uuid, receipt_number text, doc_date date, supplier_id uuid, supplier_name text, line_no smallint,
  variant_id uuid, name text, label text, open_qty numeric, open_base numeric, age_days integer, bucket text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  br uuid[] := app_private.purchase_report_branches(p_branch);
  v_today date := (SELECT (now() AT TIME ZONE x.timezone)::date FROM app.companies x WHERE x.id = c);
BEGIN
  PERFORM app_private.require_member(); -- القرار في purchase_report_branches (has_any_scope ثم require_any)
  RETURN QUERY
  SELECT md5(g.id::text || ':' || l.line_no)::uuid, g.id, app_private.document_number(g.branch_id, 'purchase_receipt', g.year, g.no), g.doc_date, g.supplier_id, pt.name, l.line_no,
    l.variant_id, p.name, pv.label, l.qty - l.invoiced_qty, round(l.value_base * (l.qty - l.invoiced_qty) / l.qty, 3),
    v_today - g.doc_date,
    CASE WHEN v_today - g.doc_date <= 30 THEN '0-30' WHEN v_today - g.doc_date <= 60 THEN '31-60'
         WHEN v_today - g.doc_date <= 90 THEN '61-90' ELSE '90+' END
  FROM app.purchase_receipts g
  JOIN app.purchase_receipt_lines l ON l.company_id = g.company_id AND l.receipt_id = g.id
  JOIN app.product_variants pv ON pv.company_id = c AND pv.id = l.variant_id
  JOIN app.products p ON p.company_id = c AND p.id = pv.product_id
  LEFT JOIN app.parties pt ON pt.company_id = c AND pt.id = g.supplier_id
  WHERE g.company_id = c AND g.status = 'posted' AND l.qty > l.invoiced_qty AND g.branch_id = ANY (br)
    AND (p_supplier IS NULL OR g.supplier_id = p_supplier) AND (p_after IS NULL OR md5(g.id::text || ':' || l.line_no)::uuid > p_after)
  ORDER BY 1 LIMIT 101;
END $$;

-- 4. أوامر شراء معتمدة بكميات متبقية
CREATE FUNCTION app.report_open_purchase_orders(p_branch uuid, p_supplier uuid, p_after uuid)
RETURNS TABLE (id uuid, order_id uuid, order_number text, doc_date date, expected_date date, supplier_id uuid, supplier_name text, currency text,
  line_no smallint, variant_id uuid, name text, label text, qty numeric, received_qty numeric, remaining_qty numeric, remaining_tx numeric, late boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  br uuid[] := app_private.purchase_report_branches(p_branch);
  v_today date := (SELECT (now() AT TIME ZONE x.timezone)::date FROM app.companies x WHERE x.id = c);
BEGIN
  PERFORM app_private.require_member(); -- القرار في purchase_report_branches (has_any_scope ثم require_any)
  RETURN QUERY
  SELECT md5(o.id::text || ':' || l.line_no)::uuid, o.id, app_private.document_number(o.branch_id, 'purchase_order', o.year, o.no), o.doc_date, o.expected_date, o.supplier_id, pt.name,
    o.currency, l.line_no, l.variant_id, p.name, pv.label, l.qty, l.received_qty, l.qty - l.received_qty,
    round(l.net_tx * (l.qty - l.received_qty) / l.qty, 3), coalesce(o.expected_date < v_today, false)
  FROM app.purchase_orders o
  JOIN app.purchase_order_lines l ON l.company_id = o.company_id AND l.order_id = o.id
  JOIN app.product_variants pv ON pv.company_id = c AND pv.id = l.variant_id
  JOIN app.products p ON p.company_id = c AND p.id = pv.product_id
  LEFT JOIN app.parties pt ON pt.company_id = c AND pt.id = o.supplier_id
  WHERE o.company_id = c AND o.status = 'approved' AND l.qty > l.received_qty AND o.branch_id = ANY (br)
    AND (p_supplier IS NULL OR o.supplier_id = p_supplier) AND (p_after IS NULL OR md5(o.id::text || ':' || l.line_no)::uuid > p_after)
  ORDER BY 1 LIMIT 101;
END $$;

-- 5. فروق السعر والصرف: حركة حسابات purchase_variance في المدة مجمّعة بالمستند المصدر. المجموع = حركة الحساب
CREATE FUNCTION app.report_purchase_variances(p_from date, p_to date, p_branch uuid, p_after uuid)
RETURNS TABLE (id uuid, source_type text, document_number text, entry_date date, amount numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  br uuid[] := app_private.purchase_report_branches(p_branch);
BEGIN
  PERFORM app_private.require_member(); -- القرار في purchase_report_branches (has_any_scope ثم require_any)
  RETURN QUERY
  WITH m AS (
    SELECT coalesce(e.source_id, e.id) AS sid, coalesce(e.source_type, 'other') AS st, min(l.entry_date) AS d, sum(l.amount) AS amt
    FROM app.journal_lines l JOIN app.journal_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
    WHERE l.company_id = c AND l.book = 'main' AND l.branch_id = ANY (br)
      AND l.account_id IN (SELECT d.account_id FROM app.account_determination d WHERE d.company_id = c AND d.role = 'purchase_variance' AND d.account_id IS NOT NULL)
      AND (p_from IS NULL OR l.entry_date >= p_from) AND (p_to IS NULL OR l.entry_date <= p_to)
    GROUP BY 1, 2
  )
  SELECT m.sid, m.st,
    CASE m.st WHEN 'purchase_invoice' THEN (SELECT app_private.document_number(x.branch_id, 'purchase_invoice', x.year, x.no) FROM app.purchase_invoices x WHERE x.company_id = c AND x.id = m.sid)
              WHEN 'purchase_return' THEN (SELECT app_private.document_number(x.branch_id, 'purchase_return', x.year, x.no) FROM app.purchase_returns x WHERE x.company_id = c AND x.id = m.sid) END,
    m.d, m.amt
  FROM m WHERE m.amt <> 0 AND (p_after IS NULL OR m.sid > p_after)
  ORDER BY m.sid LIMIT 101;
END $$;

-- 6. التكاليف الإضافية المرحّلة بمبالغ التوزيع المجمَّدة (مخزون / تكلفة مبيعات)
CREATE FUNCTION app.report_landed_costs(p_from date, p_to date, p_branch uuid, p_after uuid)
RETURNS TABLE (id uuid, document_number text, doc_date date, total_base numeric, inventory_base numeric, cogs_base numeric,
  invoices integer, lines integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  br uuid[] := app_private.purchase_report_branches(p_branch);
BEGIN
  PERFORM app_private.require_member(); -- القرار في purchase_report_branches (has_any_scope ثم require_any)
  RETURN QUERY
  SELECT x.id, app_private.document_number(x.branch_id, 'landed_cost', x.year, x.no), x.doc_date,
    coalesce(sum(a.total_base), 0), coalesce(sum(a.inventory_base), 0), coalesce(sum(a.cogs_base), 0),
    count(DISTINCT a.invoice_id)::integer, count(a.*)::integer
  FROM app.landed_costs x
  LEFT JOIN app.landed_cost_allocations a ON a.company_id = x.company_id AND a.landed_cost_id = x.id
  WHERE x.company_id = c AND x.status = 'posted' AND x.branch_id = ANY (br)
    AND (p_from IS NULL OR x.doc_date >= p_from) AND (p_to IS NULL OR x.doc_date <= p_to) AND (p_after IS NULL OR x.id > p_after)
  GROUP BY x.company_id, x.id ORDER BY x.id LIMIT 101;
END $$;

GRANT EXECUTE ON FUNCTION app.report_purchases_by_supplier(date, date, uuid, uuid), app.report_purchases_by_item(date, date, uuid, uuid, uuid),
  app.report_grni_ageing(uuid, uuid, uuid), app.report_open_purchase_orders(uuid, uuid, uuid),
  app.report_purchase_variances(date, date, uuid, uuid), app.report_landed_costs(date, date, uuid, uuid) TO qayd_app;
