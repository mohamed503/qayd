-- R6-6 البيع (4/4): القراءات. فواتير المبيعات وتفاصيلها وطباعتها، والإيصال لجهاز البيع، وسعر سطر المكتب عند تغيير الزبون أو التاريخ،
-- وقائمة الزبائن (من parties، O1) وبطاقة الزبون بالأعمار، وبحث الكاشير، وتقرير Z بأرقام البيع الحقيقية (R6-06-PLAN P20–P23، P25–P27).
SET LOCAL ROLE qayd_owner;

-- أسماء الأعضاء (الكاشير، فاتح الوردية، معتمدها) من member_names: المالك لا يقرأ جدول المستخدمين.

-- 1. الفاتورة كاملة (للتفاصيل والطباعة A4 و80mm): المسودة سطورها من جسمها بسعر اليوم للمعاينة، والمرحّلة من جداولها.
CREATE FUNCTION app_private.sales_invoice_json(i app.sales_invoices) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_lines jsonb;
  v_pay jsonb;
  e jsonb;
  k integer := 0;
  pz record;
  v_price numeric;
  v_src text;
  v_d numeric;
BEGIN
  IF i.status = 'posted' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('line', l.line_no, 'variant', l.variant_id, 'name', pr.name, 'label', v.label, 'sku', v.sku, 'unit', l.unit,
      'factor', l.factor, 'qty', l.qty, 'price', l.price, 'source', l.source, 'discount', l.discount_pct, 'gross', l.gross, 'net', l.net, 'stock', l.stock) ORDER BY l.line_no), '[]')
    INTO v_lines FROM app.sales_invoice_lines l
    JOIN app.product_variants v ON v.company_id = l.company_id AND v.id = l.variant_id
    JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
    WHERE l.company_id = i.company_id AND l.invoice_id = i.id;
    SELECT coalesce(jsonb_agg(jsonb_build_object('method', p.method, 'amount', p.amount, 'treasury', p.treasury_id, 'treasuryName', t.name) ORDER BY p.method), '[]')
    INTO v_pay FROM app.sales_invoice_payments p LEFT JOIN app.treasuries t ON t.company_id = p.company_id AND t.id = p.treasury_id
    WHERE p.company_id = i.company_id AND p.invoice_id = i.id;
  ELSE
    v_lines := '[]';
    FOR e IN SELECT x FROM jsonb_array_elements(coalesce(i.body -> 'lines', '[]')) x LOOP
      k := k + 1;
      SELECT * INTO pz FROM app_private.resolve_price_core((e ->> 'variant')::uuid, e ->> 'unit', i.customer_id, i.branch_id, i.doc_date);
      v_price := coalesce((e ->> 'price')::numeric, pz.price);
      v_src := CASE WHEN e ? 'price' AND (e ->> 'price')::numeric IS DISTINCT FROM pz.price THEN 'manual' ELSE pz.source END;
      v_d := coalesce((e ->> 'discount')::numeric, 0);
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('line', k, 'variant', e ->> 'variant',
        'name', (SELECT pr.name FROM app.product_variants v JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id WHERE v.company_id = i.company_id AND v.id = (e ->> 'variant')::uuid),
        'label', (SELECT v.label FROM app.product_variants v WHERE v.company_id = i.company_id AND v.id = (e ->> 'variant')::uuid),
        'unit', coalesce(pz.unit, e ->> 'unit'), 'factor', pz.factor, 'qty', (e ->> 'qty')::numeric, 'price', v_price, 'manualPrice', e -> 'price', 'source', v_src,
        'discount', v_d, 'net', CASE WHEN v_price IS NOT NULL THEN round((e ->> 'qty')::numeric * v_price * (1 - v_d / 100), 3) END, 'serials', e -> 'serials'));
    END LOOP;
    v_pay := '[]';
  END IF;
  RETURN jsonb_build_object(
    'id', i.id, 'status', i.status, 'channel', i.channel, 'version', i.version,
    'number', CASE WHEN i.no IS NOT NULL THEN app_private.document_number(i.branch_id, 'invoice', i.year, i.no) END,
    'date', i.doc_date, 'dueDate', i.due_date, 'branch', i.branch_id, 'branchName', (SELECT b.name FROM app.branches b WHERE b.company_id = i.company_id AND b.id = i.branch_id),
    'warehouse', i.warehouse_id, 'register', i.register_id, 'registerName', (SELECT r.name FROM app.pos_registers r WHERE r.company_id = i.company_id AND r.id = i.register_id),
    'shift', i.shift_id, 'customer', i.customer_id, 'customerName', (SELECT p.name FROM app.parties p WHERE p.company_id = i.company_id AND p.id = i.customer_id),
    'customerPhone', (SELECT p.phone FROM app.parties p WHERE p.company_id = i.company_id AND p.id = i.customer_id),
    'rep', i.sales_rep_id, 'repName', (SELECT p.name FROM app.parties p WHERE p.company_id = i.company_id AND p.id = i.sales_rep_id),
    'marketer', i.marketer_id, 'marketerName', (SELECT p.name FROM app.parties p WHERE p.company_id = i.company_id AND p.id = i.marketer_id),
    'reservation', i.reservation_id, 'note', i.note, 'discountPct', i.discount_pct,
    'subtotal', i.subtotal, 'discount', i.discount, 'tax', i.tax, 'total', i.total, 'cash', i.cash, 'card', i.card, 'credit', i.credit,
    'rounding', i.rounding, 'tendered', i.tendered, 'change', i.change_due, 'reprints', i.reprints, 'entry', i.entry_id, 'stockDocument', i.stock_document_id,
    'pay', CASE WHEN i.status = 'draft' THEN i.body -> 'pay' END, 'repManual', coalesce((i.body ->> 'rep_manual')::boolean, false),
    'cashier', (SELECT n.display_name FROM app.company_memberships m, app_private.member_names(m.company_id, ARRAY[m.id]) n WHERE m.company_id = i.company_id AND m.user_id = i.posted_by), 'postedAt', i.posted_at,
    'lines', v_lines, 'payments', v_pay,
    'store', jsonb_build_object('name', (SELECT c.name FROM app.companies c WHERE c.id = i.company_id),
      'footer', (SELECT s.receipt_footer FROM app.pos_settings s WHERE s.company_id = i.company_id), 'currency', (SELECT c.base_currency FROM app.companies c WHERE c.id = i.company_id)));
END $$;

CREATE FUNCTION app_private.sales_can_view(p_branch uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT app_private.can('sales.view', p_branch) OR app_private.can('sales.create', p_branch) OR app_private.can('sales.post', p_branch)
$$;

CREATE FUNCTION app.list_sales_invoices(p_q text, p_status text, p_channel text, p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, status text, channel text, number text, doc_date date, due_date date, customer_id uuid, customer_name text, total numeric,
  cash numeric, card numeric, credit numeric, branch_id uuid, register_name text, created_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{sales.view,sales.create,sales.post}') THEN
    PERFORM app_private.require_any('sales.view');
  END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('draft', 'posted') THEN
    PERFORM app_private.invalid('status');
  END IF;
  IF p_channel IS NOT NULL AND p_channel NOT IN ('pos', 'office') THEN
    PERFORM app_private.invalid('channel');
  END IF;
  RETURN QUERY SELECT x.id, x.status, x.channel, CASE WHEN x.no IS NOT NULL THEN app_private.document_number(x.branch_id, 'invoice', x.year, x.no) END,
    x.doc_date, x.due_date, x.customer_id, pt.name, x.total, x.cash, x.card, x.credit, x.branch_id, rg.name, x.created_at, x.version
  FROM app.sales_invoices x
  LEFT JOIN app.parties pt ON pt.company_id = x.company_id AND pt.id = x.customer_id
  LEFT JOIN app.pos_registers rg ON rg.company_id = x.company_id AND rg.id = x.register_id
  WHERE x.company_id = c AND (p_after IS NULL OR x.id < p_after) AND (p_status IS NULL OR x.status = p_status) AND (p_channel IS NULL OR x.channel = p_channel)
    AND (p_from IS NULL OR x.doc_date >= p_from) AND (p_to IS NULL OR x.doc_date <= p_to)
    AND (p_q IS NULL OR app_private.q_match(p_q, CASE WHEN x.no IS NOT NULL THEN app_private.document_number(x.branch_id, 'invoice', x.year, x.no) END, pt.name, pt.phone, x.note))
    AND app_private.sales_can_view(x.branch_id)
  ORDER BY x.id DESC LIMIT 101;
END $$;

-- قراءة واحدة بعمودين (المعرّف والوثيقة) كي يعيدها القارئ العام كما هي؛ لا صف ⇒ 404.
CREATE FUNCTION app.read_sales_invoice(p_invoice uuid) RETURNS TABLE (id uuid, invoice jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE i app.sales_invoices;
BEGIN
  SELECT * INTO i FROM app.sales_invoices x WHERE x.company_id = app.company_id() AND x.id = p_invoice;
  IF i.id IS NULL OR NOT app_private.sales_can_view(i.branch_id) THEN
    IF NOT app_private.has_any_scope('{sales.view,sales.create,sales.post}') THEN
      PERFORM app_private.require_any('sales.view');
    END IF;
    RETURN;
  END IF;
  id := i.id;
  invoice := app_private.sales_invoice_json(i);
  RETURN NEXT;
END $$;

-- سعر سطر المكتب: يُطلب من جديد عند تغيير الزبون أو التاريخ أو الوحدة (ملاحظة النموذج 4).
CREATE FUNCTION app.read_sales_price(p_variant uuid, p_unit text, p_customer uuid, p_branch uuid, p_date date)
RETURNS TABLE (price numeric, source text, unit text, factor numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_any('sales.create');
  IF p_branch IS NULL OR p_variant IS NULL THEN -- لا فرع أو لا صنف ⇒ لا سعر (404)
    RETURN;
  END IF;
  PERFORM app_private.require('sales.create', p_branch);
  RETURN QUERY SELECT k.price, k.source, k.unit, k.factor
  FROM app_private.resolve_price_core(p_variant, p_unit, p_customer, p_branch, coalesce(p_date, app_private.company_today(app.company_id()))) k;
END $$;

-- 2. الزبائن (O1: قائمة واحدة من parties بدور الزبون) وبطاقة الزبون: الرصيد والحد والمدة والمندوب والأعمار وآخر الفواتير.
CREATE FUNCTION app_private.party_receivable(p_party uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce(sum(pb.balance), 0) FROM app.party_balances pb JOIN app.accounts a ON a.company_id = pb.company_id AND a.id = pb.account_id
  WHERE pb.company_id = app.company_id() AND pb.party_id = p_party AND a.control_kind = 'receivable'
    AND pb.currency = (SELECT x.base_currency FROM app.companies x WHERE x.id = app.company_id())
$$;

CREATE FUNCTION app.list_sales_customers(p_q text, p_after uuid)
RETURNS TABLE (id uuid, name text, phone text, status text, credit_limit numeric, payment_terms_days smallint, balance numeric, rep_name text, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{sales.view,sales.create,customers.view,customers.manage}') THEN
    PERFORM app_private.require_any('sales.view');
  END IF;
  RETURN QUERY SELECT p.id, p.name, p.phone, r.status, r.credit_limit, r.payment_terms_days, app_private.party_receivable(p.id),
    (SELECT e.name FROM app.parties e WHERE e.company_id = c AND e.id = app_private.rep_on(p.id, app_private.company_today(c))), r.version
  FROM app.parties p JOIN app.party_roles r ON r.company_id = p.company_id AND r.party_id = p.id AND r.role = 'customer'
  WHERE p.company_id = c AND (p_after IS NULL OR p.id < p_after) AND (p_q IS NULL OR app_private.q_match(p_q, p.name, p.phone))
  ORDER BY p.id DESC LIMIT 101;
END $$;

CREATE FUNCTION app.read_sales_customer(p_party uuid) RETURNS TABLE (id uuid, customer jsonb)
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
    'balance', app_private.party_receivable(p.id), 'version', r.version,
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

-- 3. جهاز البيع: بحث الزبون بالاسم أو الهاتف، والإيصال لفاتورة نقطة البيع نفسها.
CREATE FUNCTION app.pos_find_customers(p_q text, p_register uuid DEFAULT NULL)
RETURNS TABLE (id uuid, name text, phone text, credit_limit numeric, balance numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE r app.pos_registers := app_private.pos_read_register(p_register);
BEGIN
  PERFORM app_private.require_any('pos.sell'); -- والقرار بالنطاق في pos_read_register
  IF p_q IS NULL OR char_length(btrim(p_q)) < 2 THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT p.id, p.name, p.phone, x.credit_limit, app_private.party_receivable(p.id)
  FROM app.parties p JOIN app.party_roles x ON x.company_id = p.company_id AND x.party_id = p.id AND x.role = 'customer' AND x.status = 'active'
  WHERE p.company_id = r.company_id AND app_private.q_match(p_q, p.name, p.phone)
  ORDER BY p.name LIMIT 20;
END $$;

CREATE FUNCTION app.pos_receipt(p_invoice uuid, p_register uuid DEFAULT NULL) RETURNS TABLE (id uuid, receipt jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.pos_registers := app_private.pos_read_register(p_register);
  i app.sales_invoices;
BEGIN
  PERFORM app_private.require_any('pos.sell'); -- والقرار بالنطاق في pos_read_register
  SELECT * INTO i FROM app.sales_invoices x WHERE x.company_id = r.company_id AND x.id = p_invoice AND x.register_id = r.id AND x.status = 'posted';
  IF i.id IS NOT NULL THEN -- فاتورة نقطة أخرى أو غير مرحّلة ⇒ لا صف (404)
    RETURN QUERY SELECT i.id, app_private.sales_invoice_json(i);
  END IF;
END $$;

-- 4. تقرير Z بأرقام البيع الحقيقية (ملاحظة النموذج 2): مبيعات النقد والبطاقة والآجل، وفرق التقريب الفعلي، وفتح الدرج وإعادة الطباعة.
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
    'cashSales', z.cash, 'cashReturns', 0, 'cardSales', z.card, 'creditSales', z.credit, 'sales', z.total, 'invoices', z.n, 'rounding', z.rounding,
    'discounts', z.discount, 'drawerOpens', (SELECT count(*) FROM app.pos_events e WHERE e.company_id = s.company_id AND e.shift_id = s.id AND e.kind = 'drawer_open'),
    'reprints', (SELECT count(*) FROM app.pos_events e WHERE e.company_id = s.company_id AND e.shift_id = s.id AND e.kind = 'reprint'),
    'expected', CASE WHEN s.status <> 'open' THEN s.expected WHEN p_supervisor THEN app_private.pos_drawer_book(s.treasury_id) END,
    'counted', s.closed_count, 'difference', s.close_difference, 'countedAt', s.counted_at, 'closedAt', s.closed_at,
    'approvedBy', CASE WHEN s.approved_by IS NOT NULL THEN jsonb_build_object('id', s.approved_by, 'name', (SELECT n.display_name FROM app.company_memberships m, app_private.member_names(m.company_id, ARRAY[m.id]) n WHERE m.company_id = s.company_id AND m.user_id = s.approved_by)) END)
  FROM (SELECT coalesce(sum(i.cash), 0) AS cash, coalesce(sum(i.card), 0) AS card, coalesce(sum(i.credit), 0) AS credit, coalesce(sum(i.total), 0) AS total,
      count(*) AS n, coalesce(sum(i.rounding), 0) AS rounding, coalesce(sum(i.discount), 0) AS discount
    FROM app.sales_invoices i WHERE i.company_id = s.company_id AND i.shift_id = s.id AND i.status = 'posted') z
$$;

GRANT EXECUTE ON FUNCTION app.list_sales_invoices(text, text, text, date, date, uuid), app.read_sales_invoice(uuid), app.read_sales_price(uuid, text, uuid, uuid, date),
  app.list_sales_customers(text, uuid), app.read_sales_customer(uuid), app.pos_find_customers(text, uuid), app.pos_receipt(uuid, uuid) TO qayd_app;

-- 5. دالتان من R6-5 بالتوقيع والصلاحيات نفسها (CREATE OR REPLACE، والترحيلان المدمجان 0095 و0096 كما هما):
--    كانتا تقرآن app.users المحجوب بـRLS عن المالك، فتختفي طلبات الموافقة من قائمة المشرف ويعود اسم كاشير الوردية السابقة فارغاً.
--    الاسم الآن من member_names، والربط LEFT حتى لا يختفي الطلب لو تعذّر الاسم.
CREATE OR REPLACE FUNCTION app.list_pos_approval_requests(p_after uuid)
RETURNS TABLE (id uuid, register_id uuid, register text, action text, value numeric, requested_by text, requested_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  PERFORM app_private.require_any('pos.approve');
  RETURN QUERY SELECT t.id, t.register_id, r.name, t.action, t.value, nm.display_name, t.requested_at
  FROM app.pos_approval_tokens t
  JOIN app.pos_registers r ON r.company_id = t.company_id AND r.id = t.register_id
  LEFT JOIN LATERAL (SELECT n.display_name FROM app.company_memberships m, app_private.member_names(m.company_id, ARRAY[m.id]) n
    WHERE m.company_id = t.company_id AND m.user_id = t.requested_by) nm ON true
  WHERE t.company_id = c AND t.code_hash IS NULL AND t.requested_at > now() - interval '10 minutes' AND t.requested_by <> app.user_id()
    AND app_private.can('pos.approve', r.branch_id, NULL, r.id) AND (p_after IS NULL OR t.id > p_after)
  ORDER BY t.id LIMIT 101;
END $$;
GRANT EXECUTE ON FUNCTION app.list_pos_approval_requests(uuid) TO qayd_app;

CREATE OR REPLACE FUNCTION app.pos_drawer_status(p_register uuid DEFAULT NULL)
RETURNS TABLE (register jsonb, drawer jsonb, shift jsonb, previous jsonb, supervisor boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_op uuid := app_private.operator_register();
  v_reg uuid := coalesce(p_register, v_op);
  r app.pos_registers;
  d app.treasuries;
  s app.pos_shifts;
  prev app.pos_shifts;
BEGIN
  IF NOT app_private.can('pos.shift.close_any') THEN
    PERFORM app_private.require_any('pos.sell');
  END IF;
  IF v_op IS NOT NULL AND v_reg <> v_op THEN
    RAISE EXCEPTION 'operator scope' USING ERRCODE = 'QDOPS';
  END IF;
  -- بلا نقطة بيع (جلسة الشركة بلا معامل): لا صف، فيرد المسار «غير موجود» بدل خطأ تحقق في قراءة
  IF v_reg IS NULL THEN
    RETURN;
  END IF;
  r := app_private.pos_register_row(v_reg);
  supervisor := app_private.can('pos.shift.close_any', r.branch_id, NULL, r.id);
  IF NOT supervisor THEN
    PERFORM app_private.require('pos.sell', r.branch_id, NULL, r.id);
  END IF;
  SELECT * INTO d FROM app.treasuries x WHERE x.company_id = r.company_id AND x.register_id = r.id AND x.kind = 'drawer' AND x.status = 'active';
  SELECT * INTO s FROM app.pos_shifts x WHERE x.company_id = r.company_id AND x.register_id = r.id AND x.status <> 'closed';
  prev := app_private.pos_last_closed(r.id);
  register := jsonb_build_object('id', r.id, 'code', r.code, 'name', r.name, 'branch', r.branch_id, 'warehouse', r.default_warehouse_id);
  drawer := CASE WHEN d.id IS NOT NULL THEN jsonb_build_object('id', d.id, 'name', d.name, 'currency', d.currency,
    'book', CASE WHEN s.id IS NULL OR supervisor THEN app_private.pos_drawer_book(d.id) END) END;
  shift := CASE WHEN s.id IS NOT NULL THEN app_private.pos_shift_json(s, supervisor) END;
  previous := CASE WHEN prev.id IS NOT NULL THEN jsonb_build_object('id', prev.id,
    'number', app_private.document_number(prev.branch_id, 'pos_shift', prev.year, prev.no),
    'cashier', (SELECT n.display_name FROM app.company_memberships m, app_private.member_names(m.company_id, ARRAY[m.id]) n WHERE m.company_id = prev.company_id AND m.user_id = prev.opened_by), 'counted', prev.closed_count, 'closedAt', prev.closed_at) END;
  RETURN NEXT;
END $$;
GRANT EXECUTE ON FUNCTION app.pos_drawer_status(uuid) TO qayd_app;
