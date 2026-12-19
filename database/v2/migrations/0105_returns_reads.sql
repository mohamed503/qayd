-- R6-7 المرتجع (4/4): القراءات. الفاتورة للمرتجع (السطور والمتبقي والمهلة وعلم الإرجاع والذمة المفتوحة)، وقائمة المرتجعات
-- وتفصيلها وطباعتها (80mm وA4)، وإيصال المرتجع لجهاز البيع، وما في مخزن الفحص، ورصيد الزبون الدائن، والسياسة وقابلية الإرجاع،
-- وبنود Z الجديدة (R6-07-PLAN R25–R27).
SET LOCAL ROLE qayd_owner;

-- 1. الفاتورة للمرتجع: بالمعرّف أو برقمها المقروء (B01-SI-2026-000012، كما يقرؤه الماسح من الإيصال).
CREATE FUNCTION app_private.find_invoice(p_q text) RETURNS app.sales_invoices
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  i app.sales_invoices;
  v text := upper(btrim(coalesce(p_q, '')));
BEGIN
  IF v ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT * INTO i FROM app.sales_invoices x WHERE x.company_id = app.company_id() AND x.id = lower(v)::uuid AND x.status = 'posted';
  ELSIF v ~ '^[A-Z][A-Z0-9]{1,4}-SI-[0-9]{4}-[0-9]{1,12}$' THEN
    SELECT x.* INTO i FROM app.sales_invoices x JOIN app.branches b ON b.company_id = x.company_id AND b.id = x.branch_id
    WHERE x.company_id = app.company_id() AND b.doc_prefix = split_part(v, '-', 1) AND x.year = split_part(v, '-', 3)::smallint
      AND x.no = split_part(v, '-', 4)::bigint AND x.status = 'posted';
  END IF;
  RETURN i;
END $$;

-- p_return_days: مهلة المرتجع أو الاستبدال. لكل سطر: المباع والمردود والمتبقي (بوحدة السطر وبالأساسية)، وعلمه، والقطع المباعة غير المردودة.
CREATE FUNCTION app_private.return_invoice_json(i app.sales_invoices) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT jsonb_build_object(
    'id', i.id, 'number', app_private.document_number(i.branch_id, 'invoice', i.year, i.no), 'date', i.doc_date, 'channel', i.channel,
    'branch', i.branch_id, 'branchName', (SELECT b.name FROM app.branches b WHERE b.company_id = i.company_id AND b.id = i.branch_id),
    'customer', i.customer_id, 'customerName', (SELECT p.name FROM app.parties p WHERE p.company_id = i.company_id AND p.id = i.customer_id),
    'total', i.total, 'cash', i.cash, 'card', i.card, 'credit', i.credit, 'storeCredit', i.store_credit, 'discount', i.discount, 'discountPct', i.discount_pct,
    'ageDays', app_private.company_today(i.company_id) - i.doc_date, 'returnDays', (app_private.return_policy()).return_days,
    'exchangeDays', (app_private.return_policy()).exchange_days,
    'returnedTotal', (SELECT coalesce(sum(r.total), 0) FROM app.sales_returns r WHERE r.company_id = i.company_id AND r.invoice_id = i.id AND r.status = 'posted'),
    'openCredit', (SELECT coalesce(sum(o.open), 0) FROM app.open_items o WHERE o.company_id = i.company_id AND o.source_type = 'sales_invoice' AND o.source_id = i.id
      AND o.side = 'debit' AND o.open > 0),
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('line', l.line_no, 'variant', l.variant_id, 'name', pr.name, 'label', v.label, 'unit', l.unit,
        'factor', l.factor, 'qty', l.qty, 'price', l.price, 'discount', l.discount_pct, 'net', l.net, 'returnable', l.returnable,
        'tracking', CASE WHEN pr.track_serial THEN 'serial' WHEN pr.track_lot THEN 'lot' END,
        'returnedBase', app_private.returned_base(i.id, l.line_no), 'remaining', (l.base_qty - app_private.returned_base(i.id, l.line_no)) / l.factor,
        'serials', CASE WHEN pr.track_serial THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('unit', u.id, 'code',
            (SELECT si.value FROM app.serial_identifiers si WHERE si.company_id = u.company_id AND si.unit_id = u.id ORDER BY si.kind LIMIT 1)) ORDER BY u.id), '[]')
          FROM app.serial_units u WHERE u.company_id = i.company_id AND l.stock -> 'serials' ? u.id::text AND u.disposition = 'sold'
            AND u.variant_id = l.variant_id
            AND NOT EXISTS (SELECT 1 FROM app.sales_return_lines rl JOIN app.sales_returns r ON r.company_id = rl.company_id AND r.id = rl.return_id
              WHERE rl.company_id = i.company_id AND rl.invoice_id = i.id AND r.status = 'posted' AND rl.stock -> 'serials' ? u.id::text)) END
      ) ORDER BY l.line_no), '[]')
      FROM app.sales_invoice_lines l JOIN app.product_variants v ON v.company_id = l.company_id AND v.id = l.variant_id
      JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
      WHERE l.company_id = i.company_id AND l.invoice_id = i.id))
$$;

-- للمكتب: صاحب صلاحية المرتجع أو عرض المبيعات في فرع الفاتورة. لا صف ⇒ 404.
CREATE FUNCTION app.read_return_invoice(p_q text) RETURNS TABLE (id uuid, invoice jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE i app.sales_invoices;
BEGIN
  IF NOT app_private.has_any_scope('{sales.return,sales.view}') THEN
    PERFORM app_private.require_any('sales.return');
  END IF;
  i := app_private.find_invoice(p_q);
  IF i.id IS NULL OR NOT (app_private.can('sales.return', i.branch_id) OR app_private.sales_can_view(i.branch_id)) THEN
    RETURN;
  END IF;
  id := i.id;
  invoice := app_private.return_invoice_json(i);
  RETURN NEXT;
END $$;

-- لجهاز البيع: بسياق المشغّل. فاتورة فرع آخر تُقرأ لمن له صلاحية البيع أو المرتجع هناك (O4)؛ وإلا 404.
CREATE FUNCTION app.pos_return_invoice(p_q text, p_register uuid DEFAULT NULL) RETURNS TABLE (id uuid, invoice jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.pos_registers := app_private.pos_read_register(p_register);
  i app.sales_invoices;
BEGIN
  PERFORM app_private.require_any('pos.sell'); -- والقرار بالنطاق في pos_read_register
  i := app_private.find_invoice(p_q);
  IF i.id IS NULL OR (i.branch_id <> r.branch_id AND NOT (app_private.can('sales.return', i.branch_id) OR app_private.can('pos.sell', i.branch_id))) THEN
    RETURN;
  END IF;
  id := i.id;
  invoice := app_private.return_invoice_json(i);
  RETURN NEXT;
END $$;

-- 2. المرتجع كاملاً (للتفاصيل والطباعة 80mm وA4): المسودة سطورها من جسمها كما أُدخلت، والمرحّل من جداوله.
CREATE FUNCTION app_private.sales_return_json(r app.sales_returns) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT jsonb_build_object(
    'id', r.id, 'status', r.status, 'channel', r.channel, 'version', r.version, 'kind', CASE WHEN r.invoice_id IS NULL THEN 'no_invoice' ELSE 'invoice' END,
    'number', CASE WHEN r.no IS NOT NULL THEN app_private.document_number(r.branch_id, 'sales_return', r.year, r.no) END,
    'date', r.doc_date, 'branch', r.branch_id, 'branchName', (SELECT b.name FROM app.branches b WHERE b.company_id = r.company_id AND b.id = r.branch_id),
    'warehouse', r.warehouse_id, 'quarantine', r.quarantine_id, 'register', r.register_id,
    'registerName', (SELECT g.name FROM app.pos_registers g WHERE g.company_id = r.company_id AND g.id = r.register_id), 'shift', r.shift_id,
    'invoice', r.invoice_id, 'invoiceNumber', (SELECT app_private.document_number(i.branch_id, 'invoice', i.year, i.no) FROM app.sales_invoices i
      WHERE i.company_id = r.company_id AND i.id = r.invoice_id AND i.no IS NOT NULL),
    'invoiceDate', (SELECT i.doc_date FROM app.sales_invoices i WHERE i.company_id = r.company_id AND i.id = r.invoice_id),
    'customer', r.customer_id, 'customerName', (SELECT p.name FROM app.parties p WHERE p.company_id = r.company_id AND p.id = r.customer_id),
    'customerPhone', (SELECT p.phone FROM app.parties p WHERE p.company_id = r.company_id AND p.id = r.customer_id),
    'repName', (SELECT p.name FROM app.parties p WHERE p.company_id = r.company_id AND p.id = r.sales_rep_id),
    'exchange', r.exchange_id, 'exchangeInvoice', (SELECT jsonb_build_object('id', i.id, 'number', app_private.document_number(i.branch_id, 'invoice', i.year, i.no), 'total', i.total)
      FROM app.sales_invoices i WHERE i.company_id = r.company_id AND i.exchange_id = r.exchange_id AND r.exchange_id IS NOT NULL),
    'note', r.note, 'late', r.late, 'gross', r.gross, 'discount', r.discount, 'total', r.total, 'cash', r.cash, 'rounding', r.rounding,
    'credit', r.credit, 'storeCredit', r.store_credit, 'cost', r.cost, 'reprints', r.reprints, 'entry', r.entry_id, 'stockDocument', r.stock_document_id,
    'cashier', (SELECT n.display_name FROM app.company_memberships m, app_private.member_names(m.company_id, ARRAY[m.id]) n
      WHERE m.company_id = r.company_id AND m.user_id = r.posted_by), 'postedAt', r.posted_at,
    'refund', CASE WHEN r.status = 'draft' THEN r.body ->> 'refund' END, 'cashTreasury', CASE WHEN r.status = 'draft' THEN r.body ->> 'cash_treasury' END,
    'lines', CASE WHEN r.status = 'posted' THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('line', l.line_no, 'invoiceLine', l.invoice_line_no,
        'variant', l.variant_id, 'name', pr.name, 'label', v.label, 'unit', l.unit, 'qty', l.qty, 'baseQty', l.base_qty, 'price', l.price, 'source', l.price_source,
        'gross', l.gross, 'lineDiscount', l.line_discount, 'invoiceDiscountShare', l.invoice_discount_share, 'net', l.net, 'returnable', l.returnable,
        'inspected', (SELECT coalesce(sum(x.base_qty), 0) FROM app.return_inspections x WHERE x.company_id = l.company_id AND x.return_id = l.return_id AND x.line_no = l.line_no))
        ORDER BY l.line_no), '[]')
      FROM app.sales_return_lines l JOIN app.product_variants v ON v.company_id = l.company_id AND v.id = l.variant_id
      JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id WHERE l.company_id = r.company_id AND l.return_id = r.id)
      ELSE coalesce(r.body -> 'lines', '[]') END,
    'refunds', (SELECT coalesce(jsonb_agg(jsonb_build_object('method', f.method, 'amount', f.amount, 'treasury', f.treasury_id, 'treasuryName', t.name) ORDER BY f.method), '[]')
      FROM app.sales_return_refunds f LEFT JOIN app.treasuries t ON t.company_id = f.company_id AND t.id = f.treasury_id
      WHERE f.company_id = r.company_id AND f.return_id = r.id),
    'store', jsonb_build_object('name', (SELECT c.name FROM app.companies c WHERE c.id = r.company_id),
      'footer', (SELECT s.receipt_footer FROM app.pos_settings s WHERE s.company_id = r.company_id), 'currency', (SELECT c.base_currency FROM app.companies c WHERE c.id = r.company_id)))
$$;

CREATE FUNCTION app_private.returns_can_view(p_branch uuid, p_warehouse uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT app_private.can('sales.return', p_branch) OR app_private.sales_can_view(p_branch) OR app_private.can('returns.inspect', p_branch, p_warehouse)
$$;

CREATE FUNCTION app.list_sales_returns(p_q text, p_status text, p_channel text, p_kind text, p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, status text, channel text, kind text, number text, doc_date date, invoice_number text, customer_id uuid, customer_name text,
  total numeric, cash numeric, credit numeric, store_credit numeric, exchange boolean, late boolean, branch_id uuid, register_name text, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{sales.return,sales.view,sales.create,sales.post,returns.inspect}') THEN
    PERFORM app_private.require_any('sales.return');
  END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('draft', 'posted') THEN
    PERFORM app_private.invalid('status');
  END IF;
  IF p_channel IS NOT NULL AND p_channel NOT IN ('pos', 'office') THEN
    PERFORM app_private.invalid('channel');
  END IF;
  IF p_kind IS NOT NULL AND p_kind NOT IN ('invoice', 'no_invoice', 'exchange') THEN
    PERFORM app_private.invalid('kind');
  END IF;
  RETURN QUERY SELECT x.id, x.status, x.channel, CASE WHEN x.invoice_id IS NULL THEN 'no_invoice' ELSE 'invoice' END,
    CASE WHEN x.no IS NOT NULL THEN app_private.document_number(x.branch_id, 'sales_return', x.year, x.no) END, x.doc_date,
    CASE WHEN i.no IS NOT NULL THEN app_private.document_number(i.branch_id, 'invoice', i.year, i.no) END,
    x.customer_id, pt.name, x.total, x.cash, x.credit, x.store_credit, x.exchange_id IS NOT NULL, x.late, x.branch_id, rg.name, x.created_at, x.version
  FROM app.sales_returns x
  LEFT JOIN app.sales_invoices i ON i.company_id = x.company_id AND i.id = x.invoice_id
  LEFT JOIN app.parties pt ON pt.company_id = x.company_id AND pt.id = x.customer_id
  LEFT JOIN app.pos_registers rg ON rg.company_id = x.company_id AND rg.id = x.register_id
  WHERE x.company_id = c AND (p_after IS NULL OR x.id < p_after) AND (p_status IS NULL OR x.status = p_status) AND (p_channel IS NULL OR x.channel = p_channel)
    AND (p_kind IS NULL OR (p_kind = 'invoice' AND x.invoice_id IS NOT NULL) OR (p_kind = 'no_invoice' AND x.invoice_id IS NULL) OR (p_kind = 'exchange' AND x.exchange_id IS NOT NULL))
    AND (p_from IS NULL OR x.doc_date >= p_from) AND (p_to IS NULL OR x.doc_date <= p_to)
    AND (p_q IS NULL OR app_private.q_match(p_q, CASE WHEN x.no IS NOT NULL THEN app_private.document_number(x.branch_id, 'sales_return', x.year, x.no) END,
      CASE WHEN i.no IS NOT NULL THEN app_private.document_number(i.branch_id, 'invoice', i.year, i.no) END, pt.name, pt.phone, x.note))
    AND app_private.returns_can_view(x.branch_id, x.quarantine_id)
  ORDER BY x.id DESC LIMIT 101;
END $$;

CREATE FUNCTION app.read_sales_return(p_return uuid) RETURNS TABLE (id uuid, sales_return jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE r app.sales_returns;
BEGIN
  SELECT * INTO r FROM app.sales_returns x WHERE x.company_id = app.company_id() AND x.id = p_return;
  IF r.id IS NULL OR NOT app_private.returns_can_view(r.branch_id, r.quarantine_id) THEN
    IF NOT app_private.has_any_scope('{sales.return,sales.view,sales.create,sales.post,returns.inspect}') THEN
      PERFORM app_private.require_any('sales.return');
    END IF;
    RETURN;
  END IF;
  id := r.id;
  sales_return := app_private.sales_return_json(r);
  RETURN NEXT;
END $$;

-- إيصال المرتجع لجهاز البيع: مرتجع نقطة البيع نفسها وحده.
CREATE FUNCTION app.pos_return_receipt(p_return uuid, p_register uuid DEFAULT NULL) RETURNS TABLE (id uuid, receipt jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  g app.pos_registers := app_private.pos_read_register(p_register);
  r app.sales_returns;
BEGIN
  PERFORM app_private.require_any('pos.sell');
  SELECT * INTO r FROM app.sales_returns x WHERE x.company_id = g.company_id AND x.id = p_return AND x.register_id = g.id AND x.status = 'posted';
  IF r.id IS NOT NULL THEN
    RETURN QUERY SELECT r.id, app_private.sales_return_json(r);
  END IF;
END $$;

-- 3. ما في مخزن الفحص (R27): لكل سطر مرتجع ما بقي بلا فحص، بالمرتجع والصنف والعمر. لصاحب returns.inspect في الفرع.
CREATE FUNCTION app.list_quarantine(p_branch uuid DEFAULT NULL)
RETURNS TABLE (id text, return_id uuid, return_number text, line_no smallint, doc_date date, age_days integer, branch_id uuid, branch_name text,
  quarantine_id uuid, warehouse_id uuid, variant_id uuid, name text, label text, base_qty numeric, inspected numeric, remaining numeric, unit_cost numeric,
  tracking text, customer_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('returns.inspect');
  RETURN QUERY SELECT r.id::text || ':' || l.line_no::text, r.id, app_private.document_number(r.branch_id, 'sales_return', r.year, r.no), l.line_no, r.doc_date,
    app_private.company_today(c) - r.doc_date, r.branch_id, b.name, r.quarantine_id, r.warehouse_id, l.variant_id, pr.name, v.label, l.base_qty, q.done,
    l.base_qty - q.done, CASE WHEN l.base_qty > 0 THEN round(l.cost / l.base_qty, 3) END,
    CASE WHEN pr.track_serial THEN 'serial' WHEN pr.track_lot THEN 'lot' END, pt.name
  FROM app.sales_returns r
  JOIN app.sales_return_lines l ON l.company_id = r.company_id AND l.return_id = r.id
  JOIN app.product_variants v ON v.company_id = l.company_id AND v.id = l.variant_id
  JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
  JOIN app.branches b ON b.company_id = r.company_id AND b.id = r.branch_id
  LEFT JOIN app.parties pt ON pt.company_id = r.company_id AND pt.id = r.customer_id
  CROSS JOIN LATERAL (SELECT coalesce(sum(x.base_qty), 0) AS done FROM app.return_inspections x
    WHERE x.company_id = l.company_id AND x.return_id = l.return_id AND x.line_no = l.line_no) q
  WHERE r.company_id = c AND r.status = 'posted' AND pr.kind <> 'service' AND l.base_qty > q.done
    AND (p_branch IS NULL OR r.branch_id = p_branch) AND app_private.can('returns.inspect', r.branch_id, r.quarantine_id)
  ORDER BY r.doc_date, r.id, l.line_no LIMIT 500;
END $$;

-- 4. رصيد الزبون الدائن (R10): مجموع بنوده الدائنة المفتوحة على الذمم بعملة الشركة.
CREATE FUNCTION app_private.store_credit_of(p_customer uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce(sum(o.open_tx), 0) FROM app.open_items o JOIN app.accounts a ON a.company_id = o.company_id AND a.id = o.account_id
  WHERE o.company_id = app.company_id() AND o.party_id = p_customer AND o.side = 'credit' AND o.open_tx > 0 AND a.control_kind = 'receivable'
    AND o.currency = (SELECT x.base_currency FROM app.companies x WHERE x.id = app.company_id())
$$;

CREATE FUNCTION app.pos_customer_credit(p_customer uuid, p_register uuid DEFAULT NULL) RETURNS TABLE (id uuid, store_credit numeric, balance numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE r app.pos_registers := app_private.pos_read_register(p_register);
BEGIN
  PERFORM app_private.require_any('pos.sell');
  IF EXISTS (SELECT 1 FROM app.party_roles x WHERE x.company_id = r.company_id AND x.party_id = p_customer AND x.role = 'customer') THEN
    RETURN QUERY SELECT p_customer, app_private.store_credit_of(p_customer), app_private.party_receivable(p_customer);
  END IF;
END $$;

-- 5. السياسة وقابلية الإرجاع (للإعدادات): المهلتان، والفئات بعلمها، والأصناف المستثناة.
CREATE FUNCTION app.read_return_settings() RETURNS TABLE (policy jsonb, categories jsonb, products jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{returns.settings,sales.return,pos.sell}') THEN
    PERFORM app_private.require_any('returns.settings');
  END IF;
  policy := (SELECT jsonb_build_object('returnDays', p.return_days, 'exchangeDays', (SELECT x.exchange_days FROM app.return_policies x WHERE x.company_id = c),
    'version', p.version) FROM app_private.return_policy() p);
  categories := (SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'parent', x.parent_id, 'depth', x.depth, 'returnable', x.returnable)
    ORDER BY x.depth, x.name), '[]') FROM app.categories x WHERE x.company_id = c AND x.status = 'active');
  products := (SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'returnable', x.returnable) ORDER BY x.name), '[]')
    FROM app.products x WHERE x.company_id = c AND x.returnable IS NOT NULL);
  RETURN NEXT;
END $$;

-- 6. بطاقة الزبون برصيده الدائن (نسخة 0101 + storeCredit)
CREATE OR REPLACE FUNCTION app.read_sales_customer(p_party uuid) RETURNS TABLE (id uuid, customer jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  p app.parties;
  r app.party_roles;
  v_today date := app_private.company_today(c);
BEGIN
  IF NOT app_private.has_any_scope('{sales.view,sales.create,customers.view,customers.manage}') THEN
    PERFORM app_private.require_any('sales.view');
  END IF;
  SELECT * INTO p FROM app.parties x WHERE x.company_id = c AND x.id = p_party;
  SELECT * INTO r FROM app.party_roles x WHERE x.company_id = c AND x.party_id = p_party AND x.role = 'customer';
  IF r.party_id IS NULL THEN
    RETURN;
  END IF;
  id := p.id;
  customer := jsonb_build_object('id', p.id, 'name', p.name, 'phone', p.phone, 'status', r.status, 'creditLimit', r.credit_limit,
    'paymentTermsDays', r.payment_terms_days, 'defaultTermsDays', (app_private.pos_settings_of(c)).default_payment_terms_days,
    'balance', app_private.party_receivable(p.id), 'storeCredit', app_private.store_credit_of(p.id), 'version', r.version,
    'aging', (SELECT jsonb_build_object(
        'current', coalesce(sum(o.open) FILTER (WHERE o.due_date IS NULL OR o.due_date >= v_today), 0),
        'd30', coalesce(sum(o.open) FILTER (WHERE v_today - o.due_date BETWEEN 1 AND 30), 0),
        'd60', coalesce(sum(o.open) FILTER (WHERE v_today - o.due_date BETWEEN 31 AND 60), 0),
        'd90', coalesce(sum(o.open) FILTER (WHERE v_today - o.due_date BETWEEN 61 AND 90), 0),
        'over90', coalesce(sum(o.open) FILTER (WHERE v_today - o.due_date > 90), 0))
      FROM app.open_items o JOIN app.accounts a ON a.company_id = o.company_id AND a.id = o.account_id
      WHERE o.company_id = c AND o.party_id = p.id AND o.side = 'debit' AND o.open > 0 AND a.control_kind = 'receivable'),
    'reps', (SELECT coalesce(jsonb_agg(jsonb_build_object('rep', a.rep_id, 'name', e.name, 'from', a.valid_from, 'to', a.valid_to) ORDER BY a.valid_from DESC), '[]')
      FROM app.party_rep_assignments a JOIN app.parties e ON e.company_id = a.company_id AND e.id = a.rep_id WHERE a.company_id = c AND a.customer_id = p.id),
    'invoices', (SELECT coalesce(jsonb_agg(z ORDER BY z ->> 'date' DESC), '[]') FROM (
      SELECT jsonb_build_object('id', x.id, 'number', app_private.document_number(x.branch_id, 'invoice', x.year, x.no), 'date', x.doc_date, 'total', x.total,
        'credit', x.credit, 'dueDate', x.due_date) z
      FROM app.sales_invoices x WHERE x.company_id = c AND x.customer_id = p.id AND x.status = 'posted' AND app_private.sales_can_view(x.branch_id)
      ORDER BY x.doc_date DESC, x.id DESC LIMIT 20) q));
  RETURN NEXT;
END $$;

-- 7. تقرير Z بالمرتجعات (نسخة 0101 + المرتجع النقدي وعدد المرتجعات والاستبدالات ورصيد الزبائن)
CREATE OR REPLACE FUNCTION app_private.pos_shift_json(s app.pos_shifts, p_supervisor boolean) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT jsonb_build_object(
    'id', s.id, 'number', app_private.document_number(s.branch_id, 'pos_shift', s.year, s.no), 'status', s.status, 'version', s.version,
    'register', s.register_id, 'treasury', s.treasury_id,
    'openedBy', jsonb_build_object('id', s.opened_by, 'name', (SELECT n.display_name FROM app.company_memberships m, app_private.member_names(m.company_id, ARRAY[m.id]) n WHERE m.company_id = s.company_id AND m.user_id = s.opened_by)),
    'mine', s.opened_by = app.user_id(), 'openedAt', s.opened_at,
    'openingCount', s.opening_count, 'openingBook', s.opening_book, 'openingDifference', s.opening_difference,
    'previousShift', s.previous_shift_id, 'openingReviewed', s.opening_difference = 0 OR s.opening_reviewed_by IS NOT NULL,
    'drops', (SELECT coalesce(sum(m.amount), 0) FROM app.pos_shift_moves m WHERE m.company_id = s.company_id AND m.shift_id = s.id AND m.kind = 'drop'),
    'floats', (SELECT coalesce(sum(m.amount), 0) FROM app.pos_shift_moves m WHERE m.company_id = s.company_id AND m.shift_id = s.id AND m.kind = 'float'),
    'cashSales', z.cash, 'cashReturns', (SELECT coalesce(sum(r.cash), 0) FROM app.sales_returns r WHERE r.company_id = s.company_id AND r.shift_id = s.id AND r.status = 'posted'),
    'returns', (SELECT count(*) FROM app.sales_returns r WHERE r.company_id = s.company_id AND r.shift_id = s.id AND r.status = 'posted'),
    'returnsTotal', (SELECT coalesce(sum(r.total), 0) FROM app.sales_returns r WHERE r.company_id = s.company_id AND r.shift_id = s.id AND r.status = 'posted'),
    'returnsCredit', (SELECT coalesce(sum(r.store_credit), 0) FROM app.sales_returns r WHERE r.company_id = s.company_id AND r.shift_id = s.id AND r.status = 'posted'),
    'exchanges', (SELECT count(*) FROM app.sales_returns r WHERE r.company_id = s.company_id AND r.shift_id = s.id AND r.status = 'posted' AND r.exchange_id IS NOT NULL),
    'storeCreditSales', z.store_credit, 'cardSales', z.card, 'creditSales', z.credit, 'sales', z.total, 'invoices', z.n, 'rounding', z.rounding,
    'discounts', z.discount, 'drawerOpens', (SELECT count(*) FROM app.pos_events e WHERE e.company_id = s.company_id AND e.shift_id = s.id AND e.kind = 'drawer_open'),
    'reprints', (SELECT count(*) FROM app.pos_events e WHERE e.company_id = s.company_id AND e.shift_id = s.id AND e.kind = 'reprint'),
    'expected', CASE WHEN s.status <> 'open' THEN s.expected WHEN p_supervisor THEN app_private.pos_drawer_book(s.treasury_id) END,
    'counted', s.closed_count, 'difference', s.close_difference, 'countedAt', s.counted_at, 'closedAt', s.closed_at,
    'approvedBy', CASE WHEN s.approved_by IS NOT NULL THEN jsonb_build_object('id', s.approved_by, 'name', (SELECT n.display_name FROM app.company_memberships m, app_private.member_names(m.company_id, ARRAY[m.id]) n WHERE m.company_id = s.company_id AND m.user_id = s.approved_by)) END)
  FROM (SELECT coalesce(sum(i.cash), 0) AS cash, coalesce(sum(i.card), 0) AS card, coalesce(sum(i.credit), 0) AS credit, coalesce(sum(i.store_credit), 0) AS store_credit, coalesce(sum(i.total), 0) AS total,
      count(*) AS n, coalesce(sum(i.rounding), 0) AS rounding, coalesce(sum(i.discount), 0) AS discount
    FROM app.sales_invoices i WHERE i.company_id = s.company_id AND i.shift_id = s.id AND i.status = 'posted') z
$$;

GRANT EXECUTE ON FUNCTION app.read_return_invoice(text), app.pos_return_invoice(text, uuid), app.list_sales_returns(text, text, text, text, date, date, uuid),
  app.read_sales_return(uuid), app.pos_return_receipt(uuid, uuid), app.list_quarantine(uuid), app.pos_customer_credit(uuid, uuid),
  app.read_return_settings() TO qayd_app;
