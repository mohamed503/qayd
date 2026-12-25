-- الترحيل 0126: دمج استعلامات SQL المتكررة (LATERAL بعد LIMIT 101) في list_orders وlist_journal_book وlist_couriers،
-- وتأجيل تسعير pos_catalog لما بعد LIMIT، وإضافة فهارس pg_trgm للبحث النصي متى كان الامتداد مثبّتاً.
-- يحافظ على نفس التواقيع والنتائج والترتيب والصلاحيات تماماً دون أي تغيير سلوكي.
SET LOCAL ROLE qayd_owner;

-- 1. app.list_orders: حصر الصفحة (LIMIT 101) أولاً ثم دمج 5 استعلامات فرعية على app.shipments في LATERAL واحد --------
CREATE OR REPLACE FUNCTION app.list_orders(p_q text, p_stage text, p_courier uuid, p_branch uuid, p_after uuid)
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
  RETURN QUERY
  WITH paged AS (
    SELECT r, pt.name AS customer_name, cu.phone, ct.name AS city, cp.name AS courier_name
    FROM app.reservations r
    JOIN app.parties pt ON pt.company_id = r.company_id AND pt.id = r.customer_id
    LEFT JOIN app.customers cu ON cu.company_id = r.company_id AND cu.party_id = r.customer_id
    LEFT JOIN app.cities ct ON ct.id = r.city_id
    LEFT JOIN app.parties cp ON cp.company_id = r.company_id AND cp.id = r.courier_id
    WHERE r.company_id = c AND (p_after IS NULL OR r.id < p_after) AND (p_stage IS NULL OR r.stage = p_stage)
      AND (p_courier IS NULL OR r.courier_id = p_courier) AND (p_branch IS NULL OR r.branch_id = p_branch)
      AND (p_q IS NULL OR app_private.q_match(p_q, app_private.document_number(r.branch_id, 'reservation', r.year, r.no), pt.name, cu.phone, r.phone2, r.area, ct.name))
      AND app_private.orders_can_view(r.branch_id)
    ORDER BY r.id DESC LIMIT 101
  )
  SELECT (p.r).id, app_private.document_number((p.r).branch_id, 'reservation', (p.r).year, (p.r).no),
    (p.r).stage, (p.r).hold_status, (p.r).close_reason, (p.r).fulfillment, (p.r).source,
    (p.r).branch_id, (p.r).customer_id, p.customer_name, p.phone, p.city, (p.r).area, (p.r).courier_id, p.courier_name,
    app_private.order_total(p.r), (p.r).deposit_balance,
    coalesce(sh.shipments, 0),
    coalesce(sh.attempts, 0),
    sh.return_due_at,
    (p.r).overdue_at IS NOT NULL OR coalesce(sh.ship_overdue, false),
    (p.r).confirm_by, (p.r).created_at, (p.r).stage_at, (p.r).version
  FROM paged p
  LEFT JOIN LATERAL (
    SELECT
      count(*) FILTER (WHERE s.result IS DISTINCT FROM 'cancelled')::integer AS shipments,
      coalesce(sum(s.attempts), 0)::integer AS attempts,
      min(s.return_due_at) FILTER (WHERE s.status = 'returning') AS return_due_at,
      bool_or(
        (s.status = 'returning' AND s.return_due_at < now())
        OR (s.status = 'out' AND s.attempts >= pol.max_attempts)
      ) AS ship_overdue
    FROM app.shipments s
    WHERE s.company_id = c AND s.reservation_id = (p.r).id
  ) sh ON true
  ORDER BY (p.r).id DESC;
END $$;

-- 2. app.list_journal_book: حصر الصفحة (LIMIT 101) أولاً ثم دمج استعلامي app.journal_lines في LATERAL واحد -----------
CREATE OR REPLACE FUNCTION app.list_journal_book(p_kind text, p_from date, p_to date, p_after uuid)
RETURNS TABLE (id uuid, kind text, branch_id uuid, entry_date date, number text, description text, reason text,
  total numeric, lines integer, source_type text, reverses_id uuid, reverses_number text, reversed_by uuid, reversed_by_number text, posted_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_all boolean := false;
  v_branches uuid[];
  v_after_date date;
BEGIN
  IF app_private.can('accounting.rules.manage') THEN
    v_all := true;
  ELSE
    PERFORM app_private.require_any('reports.finance');
    v_all := app_private.scope_is_all('reports.finance');
    IF NOT v_all THEN v_branches := app_private.scope_branches('reports.finance'); END IF;
  END IF;
  IF p_kind IS NOT NULL AND p_kind NOT IN ('manual', 'reversal', 'event', 'reversed') THEN
    PERFORM app_private.invalid('kind');
  END IF;
  IF p_after IS NOT NULL THEN
    SELECT e.entry_date INTO v_after_date FROM app.journal_entries e WHERE e.company_id = c AND e.id = p_after;
    IF v_after_date IS NULL THEN RETURN; END IF;
  END IF;
  RETURN QUERY
  WITH paged AS (
    SELECT e.id, e.kind, e.branch_id, e.entry_date, e.year, e.no, e.description, e.reason,
      e.source_type, e.reverses_id, o.id AS o_id, o.branch_id AS o_branch_id, o.year AS o_year, o.no AS o_no,
      r.id AS r_id, r.branch_id AS r_branch_id, r.year AS r_year, r.no AS r_no, e.posted_at
    FROM app.journal_entries e
    LEFT JOIN app.journal_entries o ON o.company_id = c AND o.id = e.reverses_id
    LEFT JOIN app.journal_entries r ON r.company_id = c AND r.reverses_id = e.id
    WHERE e.company_id = c AND e.book = 'main'
      AND (p_kind IS NULL OR (p_kind = 'reversed' AND r.id IS NOT NULL) OR (p_kind <> 'reversed' AND e.kind = p_kind))
      AND (p_from IS NULL OR e.entry_date >= p_from)
      AND (p_to IS NULL OR e.entry_date <= p_to)
      AND (v_after_date IS NULL OR (e.entry_date, e.id) < (v_after_date, p_after))
      AND (v_all OR e.branch_id = ANY (v_branches))
    ORDER BY e.entry_date DESC, e.id DESC
    LIMIT 101
  )
  SELECT p.id, p.kind, p.branch_id, p.entry_date,
    app_private.document_number(p.branch_id, 'journal', p.year, p.no), p.description, p.reason,
    coalesce(jl.total, 0),
    coalesce(jl.lines, 0),
    p.source_type, p.reverses_id,
    CASE WHEN p.o_id IS NOT NULL THEN app_private.document_number(p.o_branch_id, 'journal', p.o_year, p.o_no) END,
    p.r_id, CASE WHEN p.r_id IS NOT NULL THEN app_private.document_number(p.r_branch_id, 'journal', p.r_year, p.r_no) END,
    p.posted_at
  FROM paged p
  LEFT JOIN LATERAL (
    SELECT
      coalesce(sum(l.amount) FILTER (WHERE l.amount > 0), 0) AS total,
      count(*)::integer AS lines
    FROM app.journal_lines l
    WHERE l.company_id = c AND l.entry_id = p.id
  ) jl ON true
  ORDER BY p.entry_date DESC, p.id DESC;
END $$;

-- 3. app.list_couriers: دمج 6 استعلامات فرعية مترابطة إلى LATERAL واحد للمخزون وLATERAL واحد للشحنات -------------------
CREATE OR REPLACE FUNCTION app.list_couriers() RETURNS TABLE (id uuid, name text, phone text, code text, kind text, principal text, mode text, serials_allowed boolean,
  fee numeric, refusal_fee numeric, liable boolean, status text, branch_id uuid, transit_warehouse_id uuid, storage_warehouse_id uuid, quarantine_3pl_id uuid,
  custody numeric, claims numeric, goods_value numeric, goods_qty numeric, storage_value numeric, storage_qty numeric,
  shipments_out integer, cod_out numeric, version integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE c uuid := app.company_id();
BEGIN
  IF NOT app_private.has_any_scope('{logistics.view,courier.manage,shipments.dispatch,shipments.deliver}') THEN
    PERFORM app_private.require_any('logistics.view');
  END IF;
  RETURN QUERY SELECT cp.party_id, p.name, p.phone, p.code, cp.kind, cp.delivery_principal, cp.fulfillment_mode, cp.serials_allowed,
    cp.default_fee, cp.refusal_fee, cp.liable_for_loss, cp.status, cp.branch_id, cp.transit_warehouse_id, cp.storage_warehouse_id, cp.quarantine_3pl_id,
    app_private.custody_party_balance(cp.party_id), app_private.claims_party_balance(cp.party_id),
    coalesce(sb.goods_value, 0), coalesce(sb.goods_qty, 0),
    coalesce(sb.storage_value, 0), coalesce(sb.storage_qty, 0),
    coalesce(sh.shipments_out, 0), coalesce(sh.cod_out, 0),
    cp.version
  FROM app.courier_profiles cp
  JOIN app.parties p ON p.company_id = cp.company_id AND p.id = cp.party_id
  LEFT JOIN LATERAL (
    SELECT
      coalesce(sum(b.value) FILTER (WHERE b.warehouse_id = cp.transit_warehouse_id), 0) AS goods_value,
      coalesce(sum(b.on_hand) FILTER (WHERE b.warehouse_id = cp.transit_warehouse_id), 0) AS goods_qty,
      coalesce(sum(b.value) FILTER (WHERE cp.storage_warehouse_id IS NOT NULL AND b.warehouse_id = cp.storage_warehouse_id), 0) AS storage_value,
      coalesce(sum(b.on_hand) FILTER (WHERE cp.storage_warehouse_id IS NOT NULL AND b.warehouse_id = cp.storage_warehouse_id), 0) AS storage_qty
    FROM app.stock_balances b
    WHERE b.company_id = c
      AND (b.warehouse_id = cp.transit_warehouse_id OR (cp.storage_warehouse_id IS NOT NULL AND b.warehouse_id = cp.storage_warehouse_id))
  ) sb ON true
  LEFT JOIN LATERAL (
    SELECT
      count(*)::integer AS shipments_out,
      coalesce(sum(s.cod_amount) FILTER (WHERE s.status = 'out'), 0) AS cod_out
    FROM app.shipments s
    WHERE s.company_id = c AND s.courier_id = cp.party_id AND s.status IN ('out', 'returning')
  ) sh ON true
  WHERE cp.company_id = c ORDER BY p.name, cp.party_id;
END $$;

-- 4. app.pos_catalog: تأجيل resolve_price_core والاستعلامات الفرعية لما بعد LIMIT p_limit (200 صف بدلاً من كامل الكتالوج) -
CREATE OR REPLACE FUNCTION app.pos_catalog(p_query text DEFAULT NULL, p_register uuid DEFAULT NULL, p_limit integer DEFAULT 200)
RETURNS TABLE (variant_id uuid, product_id uuid, product_name text, variant_label text, sku text, barcode text, plu text,
  category text, base_unit text, price numeric, source text, units jsonb, on_hand numeric, groups uuid[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  r app.pos_registers := app_private.pos_read_register(p_register);
  c uuid := r.company_id;
  q text := nullif(app_private.norm_value(coalesce(p_query, '')), '');
  v_today date := app_private.company_today(app.company_id());
BEGIN
  PERFORM app_private.require_any('pos.sell'); -- والقرار بالنطاق في pos_read_register
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 500 THEN
    PERFORM app_private.invalid('limit');
  END IF;
  RETURN QUERY
  WITH paged AS (
    SELECT v.id AS variant_id, pr.id AS product_id, pr.name AS product_name, v.label AS variant_label,
      v.sku, v.plu, cat.name AS category, pr.base_unit
    FROM app.product_variants v
    JOIN app.products pr ON pr.company_id = v.company_id AND pr.id = v.product_id AND pr.status = 'active' AND pr.kind <> 'material'
    LEFT JOIN app.categories cat ON cat.company_id = pr.company_id AND cat.id = pr.category_id
    WHERE v.company_id = c AND v.status = 'active'
      AND (q IS NULL OR app_private.norm_value(pr.name) LIKE '%' || q || '%' OR app_private.norm_value(coalesce(v.label, '')) LIKE '%' || q || '%'
        OR v.sku = upper(q) OR v.plu = q OR EXISTS (SELECT 1 FROM app.variant_barcodes b WHERE b.company_id = c AND b.variant_id = v.id AND b.barcode = upper(q)))
    ORDER BY pr.name, v.label NULLS FIRST
    LIMIT p_limit
  )
  SELECT p.variant_id, p.product_id, p.product_name, p.variant_label, p.sku,
    (SELECT min(b.barcode) FROM app.variant_barcodes b WHERE b.company_id = c AND b.variant_id = p.variant_id AND b.unit_id IS NULL),
    p.plu, p.category, p.base_unit, z.price, z.source,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('unit', u.unit, 'factor', u.factor, 'default', u.sell_default) ORDER BY u.factor), '[]')
     FROM app.variant_units u WHERE u.company_id = c AND u.variant_id = p.variant_id AND u.status = 'active' AND u.can_sell),
    coalesce((SELECT sb.on_hand FROM app.stock_balances sb WHERE sb.company_id = c AND sb.warehouse_id = r.default_warehouse_id AND sb.variant_id = p.variant_id), 0)::numeric,
    (SELECT coalesce(array_agg(gi.group_id), '{}') FROM app.pos_quick_group_items gi
     JOIN app.pos_quick_groups g ON g.company_id = gi.company_id AND g.id = gi.group_id AND g.status = 'active'
     WHERE gi.company_id = c AND gi.product_id = p.product_id)
  FROM paged p
  CROSS JOIN LATERAL app_private.resolve_price_core(p.variant_id, NULL, NULL, r.branch_id, v_today) z
  ORDER BY p.product_name, p.variant_label NULLS FIRST;
END $$;

-- 5. فهارس pg_trgm GIN للبحث النصي (LIKE '%q%') على الأصناف والأطراف متى كان pg_trgm مثبّتاً في قاعدة البيانات -------
DO $$
DECLARE
  v_schema text;
BEGIN
  SELECT n.nspname INTO v_schema
  FROM pg_extension e
  JOIN pg_namespace n ON n.oid = e.extnamespace
  WHERE e.extname = 'pg_trgm';
  IF v_schema IS NOT NULL THEN
    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS products_name_trgm_idx ON app.products USING gin (lower(name) %I.gin_trgm_ops)',
      v_schema
    );
    EXECUTE format(
      'CREATE INDEX IF NOT EXISTS parties_name_trgm_idx ON app.parties USING gin (lower(name) %I.gin_trgm_ops)',
      v_schema
    );
  END IF;
END $$;
