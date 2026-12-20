-- R6-8 الطلبات والعربون والتوصيل (5/5): القراءات وبنود الإقفال. لوحة الطلبات بأعداد المراحل، بطاقة الطلب، طباعة كشف التسليم،
-- أرصدة المناديب وكشف كل منهم (المسلَّم وغير المورَّد والبضاعة معه)، تقرير العربون المفتوح، المدن والسياسة، ومطابقات الهاتف للدمج،
-- وبنود الإقفال: العربون = حسابه (D6)، أرصدة أطراف العهدة = حساباتها وكل طرف مندوب (D11)، ومخازن المندوبين = شحناتهم الخارجة.
SET LOCAL ROLE qayd_owner;

-- 1. مساعدات --------------------------------------------------------------------------------------------------------
CREATE FUNCTION app_private.orders_can_view(p_branch uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT app_private.can('reservations.view', p_branch) OR app_private.can('orders.view', p_branch) OR app_private.can('shipments.deliver', p_branch)
    OR app_private.can('shipments.dispatch', p_branch)
$$;

-- رصيد حساب حدث (الطرف الدائن في قاعدة القالب الفعّالة)، بلا اسم دور في المنطق: الحساب من دور سطر الحدث
-- حسابات دور جانب الحدث في كل إصدارات القوالب، وكل حساب رُبط بالدور (لا قالب الملف الحالي وحده): تغيير القالب لا يُخفي رصيداً قائماً
CREATE FUNCTION app_private.event_side_accounts(p_company uuid, p_event text, p_side text) RETURNS SETOF uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT DISTINCT d.account_id FROM app.account_determination d
  WHERE d.company_id = p_company AND d.account_id IS NOT NULL
    AND d.role IN (SELECT t.role FROM app.template_rule_lines t WHERE t.event_key = p_event AND t.side = p_side)
$$;

CREATE FUNCTION app_private.event_side_balance(p_event text, p_side text, p_line integer) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce(sum(l.amount), 0) FROM app.journal_lines l
  WHERE l.company_id = app.company_id() AND l.book = 'main' AND l.account_id IN (SELECT app_private.event_side_accounts(app.company_id(), p_event, p_side))
$$;

CREATE FUNCTION app_private.order_total(r app.reservations) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT app_private.order_gross(r.id) - r.order_discount + CASE WHEN r.fulfillment = 'courier' THEN r.delivery_fee - r.store_fee_share ELSE 0 END
$$;

-- 2. لوحة الطلبات (D23): بالبحث والمرحلة والمندوب والفرع، وأعداد المراحل -----------------------------------------------
CREATE FUNCTION app.list_orders(p_q text, p_stage text, p_courier uuid, p_branch uuid, p_after uuid)
RETURNS TABLE (id uuid, number text, stage text, hold_status text, close_reason text, fulfillment text, source text, branch_id uuid, customer_id uuid,
  customer_name text, phone text, city text, area text, courier_id uuid, courier_name text, total numeric, deposit_balance numeric, shipments integer,
  attempts integer, return_due_at timestamptz, overdue boolean, confirm_by timestamptz, created_at timestamptz, stage_at timestamptz, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  pol record;
BEGIN
  IF NOT app_private.has_any_scope('{reservations.view,orders.view,shipments.deliver,shipments.dispatch}') THEN
    PERFORM app_private.require_any('reservations.view');
  END IF;
  IF p_stage IS NOT NULL AND p_stage NOT IN ('pending', 'reserved', 'packing', 'out', 'returning', 'closed') THEN
    PERFORM app_private.invalid('stage');
  END IF;
  SELECT * INTO pol FROM app_private.order_policy();
  RETURN QUERY SELECT r.id, app_private.document_number(r.branch_id, 'reservation', r.year, r.no), r.stage, r.hold_status, r.close_reason, r.fulfillment, r.source,
    r.branch_id, r.customer_id, pt.name, cu.phone, ct.name, r.area, r.courier_id, cp.name, app_private.order_total(r), r.deposit_balance,
    (SELECT count(*)::integer FROM app.shipments s WHERE s.company_id = c AND s.reservation_id = r.id AND s.result IS DISTINCT FROM 'cancelled'),
    (SELECT coalesce(sum(s.attempts), 0)::integer FROM app.shipments s WHERE s.company_id = c AND s.reservation_id = r.id),
    (SELECT min(s.return_due_at) FROM app.shipments s WHERE s.company_id = c AND s.reservation_id = r.id AND s.status = 'returning'),
    r.overdue_at IS NOT NULL OR EXISTS (SELECT 1 FROM app.shipments s WHERE s.company_id = c AND s.reservation_id = r.id AND s.status = 'returning' AND s.return_due_at < now())
      OR EXISTS (SELECT 1 FROM app.shipments s WHERE s.company_id = c AND s.reservation_id = r.id AND s.status = 'out' AND s.attempts >= pol.max_attempts),
    r.confirm_by, r.created_at, r.stage_at, r.version
  FROM app.reservations r
  JOIN app.parties pt ON pt.company_id = r.company_id AND pt.id = r.customer_id
  LEFT JOIN app.customers cu ON cu.company_id = r.company_id AND cu.party_id = r.customer_id
  LEFT JOIN app.cities ct ON ct.id = r.city_id
  LEFT JOIN app.parties cp ON cp.company_id = r.company_id AND cp.id = r.courier_id
  WHERE r.company_id = c AND (p_after IS NULL OR r.id < p_after) AND (p_stage IS NULL OR r.stage = p_stage)
    AND (p_courier IS NULL OR r.courier_id = p_courier) AND (p_branch IS NULL OR r.branch_id = p_branch)
    AND (p_q IS NULL OR app_private.q_match(p_q, app_private.document_number(r.branch_id, 'reservation', r.year, r.no), pt.name, cu.phone, r.phone2, r.area, ct.name))
    AND app_private.orders_can_view(r.branch_id)
  ORDER BY r.id DESC LIMIT 101;
END $$;

CREATE FUNCTION app.order_counts(p_branch uuid) RETURNS TABLE (id text, count integer, deposits numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{reservations.view,orders.view,shipments.deliver,shipments.dispatch}') THEN
    PERFORM app_private.require_any('reservations.view');
  END IF;
  RETURN QUERY SELECT st.s, count(r.id)::integer, coalesce(sum(r.deposit_balance), 0)
  FROM unnest(ARRAY['pending', 'reserved', 'packing', 'out', 'returning', 'closed']) st (s)
  LEFT JOIN app.reservations r ON r.company_id = c AND r.stage = st.s AND (p_branch IS NULL OR r.branch_id = p_branch) AND app_private.orders_can_view(r.branch_id)
    AND (st.s <> 'closed' OR r.stage_at > now() - interval '30 days')
  GROUP BY st.s ORDER BY array_position(ARRAY['pending', 'reserved', 'packing', 'out', 'returning', 'closed'], st.s);
END $$;

-- 3. بطاقة الطلب: السطور بالمشحون، العربون وحركاته، الشحنات بسطورها ومحاولاتها، الفواتير، والخط الزمني -------------------
CREATE FUNCTION app.read_order(p_order uuid) RETURNS TABLE (id uuid, sales_order jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  r app.reservations;
BEGIN
  SELECT * INTO r FROM app.reservations x WHERE x.company_id = c AND x.id = p_order;
  IF r.id IS NULL OR NOT app_private.orders_can_view(r.branch_id) THEN
    IF NOT app_private.has_any_scope('{reservations.view,orders.view,shipments.deliver,shipments.dispatch}') THEN
      PERFORM app_private.require_any('reservations.view');
    END IF;
    RETURN;
  END IF;
  RETURN QUERY SELECT r.id, jsonb_build_object(
    'id', r.id, 'number', app_private.document_number(r.branch_id, 'reservation', r.year, r.no), 'stage', r.stage, 'holdStatus', r.hold_status,
    'closeReason', r.close_reason, 'stageAt', r.stage_at, 'source', r.source, 'fulfillment', r.fulfillment, 'branch', r.branch_id, 'warehouse', r.warehouse_id,
    'branchName', (SELECT b.name FROM app.branches b WHERE b.company_id = c AND b.id = r.branch_id),
    'customer', r.customer_id, 'customerName', (SELECT p.name FROM app.parties p WHERE p.company_id = c AND p.id = r.customer_id),
    'phone', (SELECT x.phone FROM app.customers x WHERE x.company_id = c AND x.party_id = r.customer_id), 'phone2', r.phone2,
    'city', r.city_id, 'cityName', (SELECT ct.name FROM app.cities ct WHERE ct.id = r.city_id), 'area', r.area, 'street', r.street, 'landmark', r.landmark,
    'discount', r.order_discount, 'fee', r.delivery_fee, 'feePayer', r.fee_payer, 'storeShare', r.store_fee_share, 'allowOpen', r.allow_open_package, 'note', r.note,
    'courier', r.courier_id, 'courierName', (SELECT p.name FROM app.parties p WHERE p.company_id = c AND p.id = r.courier_id),
    'marketer', r.marketer_id, 'gross', app_private.order_gross(r.id), 'total', app_private.order_total(r), 'depositBalance', r.deposit_balance,
    'confirmBy', r.confirm_by, 'createdAt', r.created_at, 'version', r.version,
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('line', l.line_no, 'variant', l.variant_id, 'name', pr.name, 'label', v.label, 'qty', l.qty,
        'price', l.unit_price, 'unshipped', app_private.order_line_unshipped(r.id, l.line_no),
        'held', (SELECT coalesce(sum(s.open), 0) FROM app.stock_claims s WHERE s.company_id = c AND s.reservation_id = r.id AND s.line_no = l.line_no),
        'tracking', CASE WHEN pr.track_serial THEN 'serial' WHEN pr.track_lot THEN 'lot' END) ORDER BY l.line_no), '[]')
      FROM app.reservation_lines l JOIN app.product_variants v ON v.company_id = l.company_id AND v.id = l.variant_id
      JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id WHERE l.company_id = c AND l.reservation_id = r.id),
    'deposits', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'amount', d.amount, 'method', d.method,
        'number', CASE WHEN d.no IS NOT NULL THEN app_private.document_number(d.branch_id, 'order_deposit', d.year, d.no) END,
        'treasuryName', (SELECT t.name FROM app.treasuries t WHERE t.company_id = c AND t.id = d.treasury_id), 'reason', d.reason, 'at', d.created_at) ORDER BY d.created_at, d.id), '[]')
      FROM app.order_deposits d WHERE d.company_id = c AND d.reservation_id = r.id),
    'shipments', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'number', app_private.document_number(s.branch_id, 'shipment', s.year, s.no),
        'type', s.shipment_type, 'status', s.status, 'result', s.result, 'courier', s.courier_id, 'cod', s.cod_amount, 'declared', s.declared_value,
        'fee', s.delivery_fee, 'storeFee', s.store_fee, 'allowOpen', s.allow_open_package, 'attempts', s.attempts, 'returnDueAt', s.return_due_at, 'quarantine', s.quarantine_id,
        'waybill', s.waybill_no, 'invoice', s.invoice_id,
        'invoiceNumber', (SELECT app_private.document_number(i.branch_id, 'invoice', i.year, i.no) FROM app.sales_invoices i WHERE i.company_id = c AND i.id = s.invoice_id),
        'manifestNumber', (SELECT app_private.document_number(m.branch_id, 'courier_manifest', m.year, m.no) FROM app.courier_manifests m WHERE m.company_id = c AND m.id = s.manifest_id),
        'manifest', s.manifest_id,
        'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('line', l.line_no, 'orderLine', l.order_line_no, 'variant', l.variant_id, 'qty', l.qty,
            'packed', l.packed, 'delivered', l.delivered, 'received', l.received, 'lost', l.lost, 'withCourier', l.packed - l.delivered - l.received - l.lost,
            'inspected', (SELECT coalesce(sum(i.base_qty), 0) FROM app.return_inspections i WHERE i.company_id = c AND i.shipment_id = s.id AND i.shipment_line_no = l.line_no),
            'name', (SELECT pp.name FROM app.product_variants pv JOIN app.products pp ON pp.company_id = pv.company_id AND pp.id = pv.product_id
              WHERE pv.company_id = c AND pv.id = l.variant_id),
            'price', l.unit_price, 'cost', l.cost) ORDER BY l.line_no), '[]') FROM app.shipment_lines l WHERE l.company_id = c AND l.shipment_id = s.id),
        'attemptsLog', (SELECT coalesce(jsonb_agg(jsonb_build_object('result', a.result, 'note', a.note, 'at', a.at) ORDER BY a.at), '[]')
          FROM app.delivery_attempts a WHERE a.company_id = c AND a.shipment_id = s.id)) ORDER BY s.created_at, s.id), '[]')
      FROM app.shipments s WHERE s.company_id = c AND s.reservation_id = r.id),
    'invoices', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'number', app_private.document_number(i.branch_id, 'invoice', i.year, i.no),
        'total', i.total, 'deposit', i.deposit, 'cod', i.cod, 'fee', i.delivery_fee, 'channel', i.channel) ORDER BY i.posted_at), '[]')
      FROM app.sales_invoices i WHERE i.company_id = c AND i.reservation_id = r.id AND i.status = 'posted'),
    'events', (SELECT coalesce(jsonb_agg(jsonb_build_object('type', e.type, 'at', e.at, 'reason', e.reason) ORDER BY e.at, e.id), '[]')
      FROM app.reservation_events e WHERE e.company_id = c AND e.reservation_id = r.id));
END $$;

-- 4. كشف التسليم للطباعة (A4 بتوقيعين): الشحنات والمطلوب تحصيله والقيمة المصرح بها و«يسمح بفتح الطرد»
CREATE FUNCTION app.read_manifest(p_manifest uuid) RETURNS TABLE (id uuid, manifest jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  m app.courier_manifests;
BEGIN
  SELECT * INTO m FROM app.courier_manifests x WHERE x.company_id = c AND x.id = p_manifest;
  IF m.id IS NULL OR NOT app_private.orders_can_view(m.branch_id) THEN
    IF NOT app_private.has_any_scope('{reservations.view,orders.view,shipments.deliver,shipments.dispatch}') THEN
      PERFORM app_private.require_any('shipments.dispatch');
    END IF;
    RETURN;
  END IF;
  RETURN QUERY SELECT m.id, jsonb_build_object('id', m.id, 'number', app_private.document_number(m.branch_id, 'courier_manifest', m.year, m.no),
    'branchName', (SELECT b.name FROM app.branches b WHERE b.company_id = c AND b.id = m.branch_id), 'courier', m.courier_id,
    'courierName', (SELECT p.name FROM app.parties p WHERE p.company_id = c AND p.id = m.courier_id), 'at', m.created_at,
    'shipments', m.shipments, 'codTotal', m.cod_total, 'declaredTotal', m.declared_total, 'reprints', m.reprints,
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('shipment', app_private.document_number(s.branch_id, 'shipment', s.year, s.no),
        'order', app_private.document_number(r.branch_id, 'reservation', r.year, r.no), 'customer', pt.name, 'phone', cu.phone, 'phone2', r.phone2,
        'city', ct.name, 'area', r.area, 'street', r.street, 'landmark', r.landmark, 'cod', s.cod_amount, 'declared', s.declared_value, 'allowOpen', s.allow_open_package,
        'items', (SELECT sum(l.packed) FROM app.shipment_lines l WHERE l.company_id = c AND l.shipment_id = s.id)) ORDER BY s.no), '[]')
      FROM app.shipments s JOIN app.reservations r ON r.company_id = s.company_id AND r.id = s.reservation_id
      JOIN app.parties pt ON pt.company_id = r.company_id AND pt.id = r.customer_id
      LEFT JOIN app.customers cu ON cu.company_id = r.company_id AND cu.party_id = r.customer_id
      LEFT JOIN app.cities ct ON ct.id = r.city_id
      WHERE s.company_id = c AND s.manifest_id = m.id));
END $$;

-- 5. المناديب وأرصدتهم (D11، Q14): رصيد العهدة والمطالبات لكل طرف من دفتره المساعد، والبضاعة معه بالتكلفة وبالقطع،
--    وسطر المجموع يقارن Σ الأطراف برصيد حسابات العهدة (يجب أن يتطابقا).
CREATE FUNCTION app_private.custody_party_balance(p_party uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce(sum(b.balance), 0) FROM app.party_balances b JOIN app.accounts a ON a.company_id = b.company_id AND a.id = b.account_id
  WHERE b.company_id = app.company_id() AND b.party_id = p_party AND a.control_kind = 'custody'
    AND b.account_id IN (SELECT app_private.event_side_accounts(app.company_id(), 'courier_fee', 'credit'))
$$;
CREATE FUNCTION app_private.claims_party_balance(p_party uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
  SELECT coalesce(sum(b.balance), 0) FROM app.party_balances b
  WHERE b.company_id = app.company_id() AND b.party_id = p_party
    AND b.account_id IN (SELECT app_private.event_side_accounts(app.company_id(), 'courier_loss_claim', 'debit'))
$$;

CREATE FUNCTION app.list_couriers() RETURNS TABLE (id uuid, name text, phone text, code text, kind text, principal text, fee numeric, refusal_fee numeric,
  liable boolean, status text, branch_id uuid, transit_warehouse_id uuid, custody numeric, claims numeric, goods_value numeric, goods_qty numeric,
  shipments_out integer, cod_out numeric, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{logistics.view,courier.manage,shipments.dispatch,shipments.deliver}') THEN
    PERFORM app_private.require_any('logistics.view');
  END IF;
  RETURN QUERY SELECT cp.party_id, p.name, p.phone, p.code, cp.kind, cp.delivery_principal, cp.default_fee, cp.refusal_fee, cp.liable_for_loss, cp.status,
    cp.branch_id, cp.transit_warehouse_id, app_private.custody_party_balance(cp.party_id), app_private.claims_party_balance(cp.party_id),
    (SELECT coalesce(sum(b.value), 0) FROM app.stock_balances b WHERE b.company_id = c AND b.warehouse_id = cp.transit_warehouse_id),
    (SELECT coalesce(sum(b.on_hand), 0) FROM app.stock_balances b WHERE b.company_id = c AND b.warehouse_id = cp.transit_warehouse_id),
    (SELECT count(*)::integer FROM app.shipments s WHERE s.company_id = c AND s.courier_id = cp.party_id AND s.status IN ('out', 'returning')),
    (SELECT coalesce(sum(s.cod_amount), 0) FROM app.shipments s WHERE s.company_id = c AND s.courier_id = cp.party_id AND s.status = 'out'),
    cp.version
  FROM app.courier_profiles cp JOIN app.parties p ON p.company_id = cp.company_id AND p.id = cp.party_id
  WHERE cp.company_id = c ORDER BY p.name, cp.party_id;
END $$;

-- المجموع ومقارنته بالحسابات (سطر «المجموع = حساب العهدة ✓»)
CREATE FUNCTION app.courier_totals() RETURNS TABLE (custody_parties numeric, custody_account numeric, claims_parties numeric, claims_account numeric,
  matches boolean, non_courier_parties integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_cp numeric;
  v_ca numeric;
  v_kp numeric;
  v_ka numeric;
BEGIN
  IF NOT app_private.has_any_scope('{logistics.view,courier.manage,shipments.dispatch,shipments.deliver}') THEN
    PERFORM app_private.require_any('logistics.view');
  END IF;
  SELECT coalesce(sum(app_private.custody_party_balance(x.party_id)), 0), coalesce(sum(app_private.claims_party_balance(x.party_id)), 0) INTO v_cp, v_kp
  FROM (SELECT DISTINCT b.party_id FROM app.party_balances b JOIN app.accounts a ON a.company_id = b.company_id AND a.id = b.account_id
        WHERE b.company_id = c AND a.control_kind = 'custody') x;
  v_ca := app_private.event_side_balance('courier_fee', 'credit', 2);
  v_ka := app_private.event_side_balance('courier_loss_claim', 'debit', 1);
  RETURN QUERY SELECT v_cp, v_ca, v_kp, v_ka, v_cp = v_ca AND v_kp = v_ka,
    (SELECT count(DISTINCT l.party_id)::integer FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
     WHERE l.company_id = c AND a.control_kind = 'custody' AND NOT EXISTS (SELECT 1 FROM app.party_roles r WHERE r.company_id = c AND r.party_id = l.party_id AND r.role = 'courier'));
END $$;

-- كشف المندوب (D11): الشحنات معه، والفواتير المسلَّمة وتحصيلها، والرسوم والفقد، وحركة رصيده (R6-9 يكمل التوريد والمطابقة)
CREATE FUNCTION app.read_courier(p_party uuid) RETURNS TABLE (id uuid, courier jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  cp app.courier_profiles;
BEGIN
  IF NOT app_private.has_any_scope('{logistics.view,courier.manage,shipments.dispatch,shipments.deliver}') THEN
    PERFORM app_private.require_any('logistics.view');
  END IF;
  SELECT * INTO cp FROM app.courier_profiles x WHERE x.company_id = c AND x.party_id = p_party;
  IF cp.party_id IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT cp.party_id, jsonb_build_object('id', cp.party_id, 'name', (SELECT p.name FROM app.parties p WHERE p.company_id = c AND p.id = cp.party_id),
    'kind', cp.kind, 'principal', cp.delivery_principal, 'fee', cp.default_fee, 'refusalFee', cp.refusal_fee, 'liable', cp.liable_for_loss, 'status', cp.status,
    'branch', cp.branch_id, 'version', cp.version, 'custody', app_private.custody_party_balance(cp.party_id), 'claims', app_private.claims_party_balance(cp.party_id),
    'goods', (SELECT coalesce(jsonb_agg(jsonb_build_object('variant', b.variant_id, 'name', pr.name, 'label', v.label, 'qty', b.on_hand, 'value', b.value) ORDER BY pr.name), '[]')
      FROM app.stock_balances b JOIN app.product_variants v ON v.company_id = b.company_id AND v.id = b.variant_id
      JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id
      WHERE b.company_id = c AND b.warehouse_id = cp.transit_warehouse_id AND b.on_hand <> 0),
    'shipments', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'number', app_private.document_number(s.branch_id, 'shipment', s.year, s.no),
        'order', s.reservation_id, 'status', s.status, 'cod', s.cod_amount, 'returnDueAt', s.return_due_at, 'attempts', s.attempts) ORDER BY s.created_at DESC), '[]')
      FROM app.shipments s WHERE s.company_id = c AND s.courier_id = cp.party_id AND s.status IN ('out', 'returning')),
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('date', l.entry_date, 'entry', l.entry_id, 'event', e.event_key, 'amount', l.amount,
        'description', e.description) ORDER BY l.entry_date, l.entry_id), '[]')
      FROM app.journal_lines l JOIN app.journal_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
      JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
      WHERE l.company_id = c AND l.party_id = cp.party_id AND a.control_kind = 'custody' AND l.book = 'main'));
END $$;

-- 6. العربون المفتوح (D6): الطلبات المفتوحة وعليها عربون، ومجموعها مقابل رصيد حساب العربون
CREATE FUNCTION app.list_open_deposits(p_branch uuid) RETURNS TABLE (id uuid, number text, branch_id uuid, customer_name text, phone text, stage text,
  deposit_balance numeric, total numeric, last_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{reservations.view,orders.view,reports.finance}') THEN
    PERFORM app_private.require_any('reservations.view');
  END IF;
  RETURN QUERY SELECT r.id, app_private.document_number(r.branch_id, 'reservation', r.year, r.no), r.branch_id, pt.name, cu.phone, r.stage, r.deposit_balance,
    app_private.order_total(r), (SELECT max(d.created_at) FROM app.order_deposits d WHERE d.company_id = c AND d.reservation_id = r.id)
  FROM app.reservations r JOIN app.parties pt ON pt.company_id = r.company_id AND pt.id = r.customer_id
  LEFT JOIN app.customers cu ON cu.company_id = r.company_id AND cu.party_id = r.customer_id
  WHERE r.company_id = c AND r.deposit_balance > 0 AND (p_branch IS NULL OR r.branch_id = p_branch)
    AND (app_private.orders_can_view(r.branch_id) OR app_private.can('reports.finance', r.branch_id))
  ORDER BY r.created_at, r.id LIMIT 500;
END $$;

CREATE FUNCTION app.deposit_totals() RETURNS TABLE (orders numeric, account numeric, matches boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_o numeric;
  v_a numeric;
BEGIN
  IF NOT app_private.has_any_scope('{reservations.view,orders.view,reports.finance}') THEN
    PERFORM app_private.require_any('reservations.view');
  END IF;
  SELECT coalesce(sum(r.deposit_balance), 0) INTO v_o FROM app.reservations r WHERE r.company_id = c AND r.stage <> 'closed';
  v_a := -app_private.event_side_balance('deposit_received', 'credit', 2);
  RETURN QUERY SELECT v_o, v_a, v_o = v_a;
END $$;

-- 7. المدن والسياسة ومطابقات الهاتف (حوار الدمج) ----------------------------------------------------------------------
CREATE FUNCTION app.list_cities() RETURNS TABLE (id smallint, name text, name_en text, region text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NOT app_private.has_any_scope('{reservations.view,reservations.create,orders.view}') THEN
    PERFORM app_private.require_any('reservations.view');
  END IF;
  RETURN QUERY SELECT x.id, x.name, x.name_en, x.region FROM app.cities x ORDER BY x.id;
END $$;

CREATE FUNCTION app.read_order_settings() RETURNS TABLE (return_days smallint, attempts smallint, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NOT app_private.has_any_scope('{reservations.view,reservations.create,company.manage}') THEN
    PERFORM app_private.require_any('reservations.view');
  END IF;
  RETURN QUERY SELECT p.return_due_days, p.max_attempts, p.version FROM app_private.order_policy() p;
END $$;

-- الأطراف غير المدموجة بالهاتف نفسه (E.164): الأقدم أولاً، مع ما يمنع دمج كل منها (مستند مرحّل أو رصيد)
CREATE FUNCTION app.order_customer_matches(p_phone text) RETURNS TABLE (id uuid, name text, phone text, code text, is_customer boolean, posted boolean,
  open_orders integer, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  ph text := app_private.norm_phone(p_phone);
BEGIN
  IF NOT app_private.has_any_scope('{reservations.create,customers.view,customers.manage}') THEN
    PERFORM app_private.require_any('reservations.create');
  END IF;
  IF ph IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT p.id, p.name, p.phone, p.code, EXISTS (SELECT 1 FROM app.customers x WHERE x.company_id = c AND x.party_id = p.id),
    EXISTS (SELECT 1 FROM app.journal_lines l WHERE l.company_id = c AND l.party_id = p.id)
      OR EXISTS (SELECT 1 FROM app.sales_invoices s WHERE s.company_id = c AND s.customer_id = p.id AND s.status = 'posted'),
    (SELECT count(*)::integer FROM app.reservations r WHERE r.company_id = c AND r.customer_id = p.id AND r.stage <> 'closed'), p.created_at
  FROM app.parties p WHERE p.company_id = c AND p.merged_into IS NULL
    AND (p.phone = ph OR EXISTS (SELECT 1 FROM app.customers x WHERE x.company_id = c AND x.party_id = p.id AND x.phone = ph))
  ORDER BY p.created_at, p.id LIMIT 20;
END $$;

-- 8. الكاشير: «سند عربون» يجد الطلب برقمه المطبوع (B01-RS-2026-…) في فروع يحق له قبض عربونها
CREATE FUNCTION app.pos_find_order(p_q text, p_register uuid DEFAULT NULL) RETURNS TABLE (id uuid, sales_order jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  g app.pos_registers := app_private.pos_read_register(p_register);
  c uuid := app.company_id();
  v text := upper(btrim(coalesce(p_q, '')));
  r app.reservations;
BEGIN
  PERFORM app_private.require_any('pos.sell'); -- والقرار بالنطاق في pos_read_register
  IF v !~ '^[A-Z][A-Z0-9]{1,4}-RS-[0-9]{4}-[0-9]{1,12}$' THEN
    RETURN;
  END IF;
  SELECT x.* INTO r FROM app.reservations x JOIN app.branches b ON b.company_id = x.company_id AND b.id = x.branch_id
  WHERE x.company_id = c AND b.doc_prefix = split_part(v, '-', 1) AND x.year = split_part(v, '-', 3)::smallint AND x.no = split_part(v, '-', 4)::bigint;
  IF r.id IS NULL OR NOT app_private.can('reservations.take_deposit', r.branch_id) THEN
    RETURN;
  END IF;
  id := r.id;
  sales_order := jsonb_build_object('id', r.id, 'number', app_private.document_number(r.branch_id, 'reservation', r.year, r.no), 'stage', r.stage,
    'branchName', (SELECT b.name FROM app.branches b WHERE b.company_id = c AND b.id = r.branch_id), 'sameBranch', r.branch_id = g.branch_id,
    'customerName', (SELECT p.name FROM app.parties p WHERE p.company_id = c AND p.id = r.customer_id),
    'phone', (SELECT x.phone FROM app.customers x WHERE x.company_id = c AND x.party_id = r.customer_id),
    'total', app_private.order_total(r), 'depositBalance', r.deposit_balance,
    'deposits', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'amount', d.amount, 'method', d.method, 'at', d.created_at,
        'number', CASE WHEN d.no IS NOT NULL THEN app_private.document_number(d.branch_id, 'order_deposit', d.year, d.no) END) ORDER BY d.created_at, d.id), '[]')
      FROM app.order_deposits d WHERE d.company_id = c AND d.reservation_id = r.id));
  RETURN NEXT;
END $$;

GRANT EXECUTE ON FUNCTION app.list_orders(text, text, uuid, uuid, uuid), app.order_counts(uuid), app.read_order(uuid), app.read_manifest(uuid),
  app.list_couriers(), app.courier_totals(), app.read_courier(uuid), app.list_open_deposits(uuid), app.deposit_totals(), app.list_cities(),
  app.read_order_settings(), app.order_customer_matches(text), app.pos_find_order(text, uuid) TO qayd_app;

-- 8. بنود الإقفال (D6، D11، C2): العربون = حسابه، أرصدة أطراف العهدة والمطالبات = حساباتها وكل طرف مندوب، ومخازن المندوبين = شحناتهم.
--    في دالة مساعدة (اشتقاق الحساب من سطر الحدث لا من اسم دور)، والقائمة نسخة 0096 تضيف بنودها الثلاثة.
CREATE FUNCTION app_private.order_close_checks(p_company uuid, OUT deposits_ok boolean, OUT deposits jsonb, OUT custody_ok boolean, OUT custody jsonb,
  OUT transit_ok boolean, OUT transit jsonb)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_o numeric;
  v_a numeric;
  v_bad jsonb;
BEGIN
  SELECT coalesce(sum(r.deposit_balance), 0) INTO v_o FROM app.reservations r WHERE r.company_id = p_company AND r.stage <> 'closed';
  -- الحساب بلا قيود الأرصدة الافتتاحية (عربون منقول من النظام القديم بلا طلبات هنا)
  SELECT coalesce(-sum(l.amount), 0) INTO v_a FROM app.journal_lines l JOIN app.journal_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
  WHERE l.company_id = p_company AND l.book = 'main' AND e.event_key NOT LIKE 'opening\_%' AND l.account_id IN (
    SELECT app_private.event_side_accounts(p_company, 'deposit_received', 'credit'));
  deposits_ok := v_o = v_a;
  deposits := jsonb_build_object('orders', v_o, 'account', v_a);
  -- كل حساب عهدة: Σ أرصدة أطرافه = Σ سطوره، وكل طرف عليه سطر عهدة له دور courier
  SELECT coalesce(jsonb_agg(z), '[]') INTO v_bad FROM (
    SELECT jsonb_build_object('account', a.code, 'parties', coalesce((SELECT sum(b.balance) FROM app.party_balances b WHERE b.company_id = a.company_id AND b.account_id = a.id), 0),
      'lines', coalesce((SELECT sum(l.amount) FROM app.journal_lines l WHERE l.company_id = a.company_id AND l.account_id = a.id AND l.book = 'main'), 0)) z
    FROM app.accounts a WHERE a.company_id = p_company AND a.control_kind = 'custody'
      AND coalesce((SELECT sum(b.balance) FROM app.party_balances b WHERE b.company_id = a.company_id AND b.account_id = a.id), 0)
       <> coalesce((SELECT sum(l.amount) FROM app.journal_lines l WHERE l.company_id = a.company_id AND l.account_id = a.id AND l.book = 'main'), 0)) q;
  custody_ok := v_bad = '[]' AND NOT EXISTS (SELECT 1 FROM app.journal_lines l JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
    WHERE l.company_id = p_company AND a.control_kind = 'custody'
      AND NOT EXISTS (SELECT 1 FROM app.party_roles r WHERE r.company_id = p_company AND r.party_id = l.party_id AND r.role = 'courier'));
  custody := jsonb_build_object('mismatch', v_bad);
  -- مخزن كل مندوب: الكمية = ما خرج معه في شحناته ولم يُسلَّم ولم يُستلم ولم يُفقد
  SELECT coalesce(jsonb_agg(z), '[]') INTO v_bad FROM (
    SELECT jsonb_build_object('courier', cp.party_id, 'variant', x.variant_id, 'stock', x.stock, 'shipments', x.ships) z
    FROM app.courier_profiles cp CROSS JOIN LATERAL (
      SELECT v.variant_id, coalesce((SELECT sum(b.on_hand) FROM app.stock_balances b WHERE b.company_id = p_company AND b.warehouse_id = cp.transit_warehouse_id AND b.variant_id = v.variant_id), 0) AS stock,
        coalesce((SELECT sum(l.packed - l.delivered - l.received - l.lost) FROM app.shipment_lines l JOIN app.shipments s ON s.company_id = l.company_id AND s.id = l.shipment_id
          WHERE l.company_id = p_company AND s.transit_warehouse_id = cp.transit_warehouse_id AND s.status IN ('out', 'returning') AND l.variant_id = v.variant_id), 0) AS ships
      FROM (SELECT b.variant_id FROM app.stock_balances b WHERE b.company_id = p_company AND b.warehouse_id = cp.transit_warehouse_id
            UNION SELECT l.variant_id FROM app.shipment_lines l JOIN app.shipments s ON s.company_id = l.company_id AND s.id = l.shipment_id
            WHERE l.company_id = p_company AND s.transit_warehouse_id = cp.transit_warehouse_id AND s.status IN ('out', 'returning')) v) x
    WHERE cp.company_id = p_company AND x.stock <> x.ships) q;
  transit_ok := v_bad = '[]';
  transit := jsonb_build_object('mismatch', v_bad);
END $$;

-- الفحص الدوري للعامل (worker_ledger_check بدور qayd_ops) يقرأ مصادر البنود الثلاثة: قراءة فقط، كجداول الإقفال في 0050
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['account_determination', 'party_roles', 'courier_profiles', 'shipments', 'shipment_lines', 'template_rule_lines'] LOOP
    EXECUTE format('CREATE POLICY ops_read ON app.%I FOR SELECT TO qayd_ops USING (true)', t);
    EXECUTE format('GRANT SELECT ON app.%I TO qayd_ops', t);
  END LOOP;
END $$;

GRANT EXECUTE ON FUNCTION app_private.order_close_checks(uuid), app_private.event_side_accounts(uuid, text, text) TO qayd_ops;

-- نسخة 0096 + ثلاثة بنود R6-8 في آخرها
CREATE OR REPLACE FUNCTION app_private.close_checklist(p_company uuid, p_period uuid)
RETURNS TABLE (check_item text, check_status text, check_detail jsonb)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_start date;
  v_end date;
  v_cur text;
  v_tz text;
  v_bad jsonb;
  v_num numeric;
  oc record;
BEGIN
  SELECT p.start_date, p.end_date INTO v_start, v_end FROM app.periods p WHERE p.company_id = p_company AND p.id = p_period;
  IF v_start IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT x.base_currency, x.timezone INTO v_cur, v_tz FROM app.companies x WHERE x.id = p_company;

  -- قيد غير متوازن في الفترة (لا يقع؛ القادح المؤجل يمنعه)
  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT e.id FROM app.journal_entries e
    CROSS JOIN LATERAL (SELECT count(*) AS n, coalesce(sum(l.amount), 0) AS s FROM app.journal_lines l WHERE l.company_id = e.company_id AND l.entry_id = e.id) t
    WHERE e.company_id = p_company AND e.entry_date >= v_start AND e.entry_date <= v_end AND (t.n < 2 OR t.s <> 0) LIMIT 20) z;
  check_item := 'unbalanced_entry'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('entries', v_bad);
  RETURN NEXT;

  -- ميزان المراجعة حتى نهاية الفترة
  SELECT coalesce(sum(l.amount), 0) INTO v_num FROM app.journal_lines l WHERE l.company_id = p_company AND l.book = 'main' AND l.entry_date <= v_end;
  check_item := 'trial_balance'; check_status := CASE WHEN v_num = 0 THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('sum', v_num);
  RETURN NEXT;

  -- DEC-09: قيمة كل مخزن = سطور حسابات المخزون بمخزنه
  SELECT coalesce(jsonb_agg(jsonb_build_object('warehouse', z.w, 'stock', z.sv, 'ledger', z.lv)), '[]') INTO v_bad FROM (
    SELECT coalesce(s.w, j.w) AS w, coalesce(s.v, 0) AS sv, coalesce(j.v, 0) AS lv
    FROM (SELECT b.warehouse_id AS w, sum(b.value) AS v FROM app.stock_balances b WHERE b.company_id = p_company GROUP BY 1) s
    FULL JOIN (SELECT l.warehouse_id AS w, sum(l.amount) AS v FROM app.journal_lines l
               JOIN app.accounts a ON a.company_id = l.company_id AND a.id = l.account_id
               WHERE l.company_id = p_company AND l.book = 'main' AND a.control_kind = 'inventory' GROUP BY 1) j ON j.w = s.w
    WHERE coalesce(s.v, 0) <> coalesce(j.v, 0) LIMIT 20) z;
  check_item := 'inventory'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('warehouses', v_bad);
  RETURN NEXT;

  -- رصيد كل خزينة نقد = سطورها على حسابها
  SELECT coalesce(jsonb_agg(jsonb_build_object('treasury_id', z.t, 'balance', z.b, 'ledger', z.l)), '[]') INTO v_bad FROM (
    SELECT b.treasury_id AS t, b.balance AS b, coalesce((SELECT sum(l.amount) FROM app.journal_lines l
        WHERE l.company_id = b.company_id AND l.treasury_id = b.treasury_id AND l.account_id = x.account_id AND l.book = 'main'), 0) AS l
    FROM app.treasury_balances b JOIN app.treasuries x ON x.company_id = b.company_id AND x.id = b.treasury_id
    WHERE b.company_id = p_company) z WHERE z.b <> z.l;
  check_item := 'treasury'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('treasuries', v_bad);
  RETURN NEXT;

  -- رصيد كل طرف = سطوره = صافي بنوده المفتوحة
  SELECT coalesce(jsonb_agg(jsonb_build_object('party', z.p, 'account', z.a, 'balance', z.b, 'ledger', z.l, 'open', z.o)), '[]') INTO v_bad FROM (
    SELECT b.party_id AS p, b.account_id AS a, b.balance AS b,
      coalesce((SELECT sum(l.amount) FROM app.journal_lines l WHERE l.company_id = b.company_id AND l.party_id = b.party_id AND l.account_id = b.account_id AND l.book = 'main'), 0) AS l,
      coalesce((SELECT sum(CASE o.side WHEN 'debit' THEN o.open ELSE -o.open END) FROM app.open_items o
        WHERE o.company_id = b.company_id AND o.party_id = b.party_id AND o.account_id = b.account_id), 0) AS o
    FROM app.party_balances b WHERE b.company_id = p_company) z WHERE z.b <> z.l OR z.b <> z.o;
  check_item := 'party'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('parties', v_bad);
  RETURN NEXT;

  -- مستند مخزون بقيمة بلا قيد (حتى نهاية الفترة)، أو قيد مصدره مستند مخزون غير موجود
  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT d.id FROM app.stock_documents d
    WHERE d.company_id = p_company AND (d.occurred_at AT TIME ZONE v_tz)::date <= v_end
      AND NOT EXISTS (SELECT 1 FROM app.journal_entries e WHERE e.company_id = d.company_id AND e.source_type = 'stock_document' AND e.source_id = d.id)
      AND CASE
        WHEN d.reverses_id IS NOT NULL THEN EXISTS (SELECT 1 FROM app.journal_entries e WHERE e.company_id = d.company_id AND e.source_type = 'stock_document' AND e.source_id = d.reverses_id)
        WHEN EXISTS (SELECT 1 FROM app.stock_posting_rules r WHERE r.stock_type = d.type AND r.direction = 'move') THEN
          EXISTS (SELECT 1 FROM app.stock_movements m WHERE m.company_id = d.company_id AND m.document_id = d.id GROUP BY m.warehouse_id HAVING sum(m.value_delta) <> 0)
        WHEN EXISTS (SELECT 1 FROM app.stock_posting_rules r WHERE r.stock_type = d.type) THEN
          EXISTS (SELECT 1 FROM app.stock_movements m WHERE m.company_id = d.company_id AND m.document_id = d.id AND m.value_delta <> 0)
        ELSE false END
    UNION ALL
    SELECT e.id FROM app.journal_entries e
    WHERE e.company_id = p_company AND e.source_type = 'stock_document'
      AND NOT EXISTS (SELECT 1 FROM app.stock_documents d WHERE d.company_id = e.company_id AND d.id = e.source_id)
    LIMIT 20) z;
  check_item := 'document_entry'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('documents', v_bad);
  RETURN NEXT;

  -- طلب موافقة معلق لعملية تاريخها في الفترة (تاريخ الحمولة، وإلا يوم الطلب). طلب إعادة فتح ليس عملية في الفترة.
  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT r.id FROM app.approval_requests r
    WHERE r.company_id = p_company AND r.status = 'pending' AND r.operation <> 'periods.reopen'
      AND coalesce(app_private.safe_date(r.payload ->> 'date'), (r.created_at AT TIME ZONE v_tz)::date) >= v_start
      AND coalesce(app_private.safe_date(r.payload ->> 'date'), (r.created_at AT TIME ZONE v_tz)::date) <= v_end
    LIMIT 20) z;
  check_item := 'pending_approval'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('requests', v_bad);
  RETURN NEXT;

  -- ورديات POS غير مغلقة فُتحت حتى نهاية الفترة (R6-5)
  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT s.id FROM app.pos_shifts s
    WHERE s.company_id = p_company AND s.status <> 'closed' AND (s.opened_at AT TIME ZONE v_tz)::date <= v_end LIMIT 20) z;
  check_item := 'open_shift'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('shifts', v_bad);
  RETURN NEXT;

  -- تحويل خزائن مرسل لم يُستلم، أُرسل حتى نهاية الفترة
  SELECT coalesce(jsonb_agg(z.id), '[]') INTO v_bad FROM (
    SELECT t.id FROM app.treasury_transfers t
    WHERE t.company_id = p_company AND t.status = 'sent' AND (t.created_at AT TIME ZONE v_tz)::date <= v_end LIMIT 20) z;
  check_item := 'treasury_transit'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('transfers', v_bad);
  RETURN NEXT;

  -- خزينة أو بند نقدي بعملة أجنبية بلا إعادة تقييم بتاريخ نهاية الفترة
  IF NOT EXISTS (SELECT 1 FROM app.fx_revaluations v WHERE v.company_id = p_company AND v.as_of = v_end) THEN
    SELECT coalesce(jsonb_agg(z.cur), '[]') INTO v_bad FROM (
      SELECT DISTINCT q.cur FROM (
        SELECT t.currency AS cur FROM app.treasuries t
        WHERE t.company_id = p_company AND t.currency <> v_cur
          AND EXISTS (SELECT 1 FROM app.journal_lines l WHERE l.company_id = t.company_id AND l.treasury_id = t.id AND l.entry_date <= v_end)
        UNION ALL
        SELECT o.currency FROM app.open_items o
        WHERE o.company_id = p_company AND o.currency <> v_cur AND o.monetary AND o.open > 0) q) z;
  ELSE
    v_bad := '[]';
  END IF;
  check_item := 'revaluation'; check_status := CASE WHEN v_bad = '[]' THEN 'ok' ELSE 'blocked' END; check_detail := jsonb_build_object('currencies', v_bad);
  RETURN NEXT;

  -- معلومة لا مانع: قيمة مخازن العبور
  SELECT coalesce(sum(b.value), 0) INTO v_num FROM app.stock_balances b JOIN app.warehouses w ON w.company_id = b.company_id AND w.id = b.warehouse_id
  WHERE b.company_id = p_company AND w.kind = 'transit';
  check_item := 'stock_in_transit'; check_status := 'ok'; check_detail := jsonb_build_object('value', v_num, 'info', true);
  RETURN NEXT;

  -- R6-8: العربون والعهدة ومخازن المندوبين
  SELECT * INTO oc FROM app_private.order_close_checks(p_company);
  check_item := 'order_deposits'; check_status := CASE WHEN oc.deposits_ok THEN 'ok' ELSE 'blocked' END; check_detail := oc.deposits;
  RETURN NEXT;
  check_item := 'courier_custody'; check_status := CASE WHEN oc.custody_ok THEN 'ok' ELSE 'blocked' END; check_detail := oc.custody;
  RETURN NEXT;
  check_item := 'courier_transit'; check_status := CASE WHEN oc.transit_ok THEN 'ok' ELSE 'blocked' END; check_detail := oc.transit;
  RETURN NEXT;
END $$;

-- 9. أخطاء البيانات وصياغة الإيصال: لا شيء هنا (رسائل الأسباب في server/v2/errors.js).
