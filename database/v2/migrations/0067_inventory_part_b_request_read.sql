-- R6-2 الجزء ب (الواجهة): قراءتان تعرضان اسم الصنف ورقمه ووحدته لتعرضها الواجهة كفاتورة.
-- 1) قراءة الطلب من فرع تعرض اسم الصنف ورقمه ووحدته في كل سطر (variant_card)، لتعرضها الواجهة كفاتورة.
--    نسخة 0065 نفسها، والفرق الوحيد دمج بطاقة الصنف في السطر. لا تغيير في الصلاحيات ولا في الأعمدة.
SET LOCAL ROLE qayd_owner;

-- 2) قراءة الجرد: نسخة 0066 مع عمود أخير item (بطاقة الصنف). الكمية المتوقعة تبقى مخفية عن العادّ كما هي.
CREATE OR REPLACE FUNCTION app.read_stock_request(p_request uuid)
RETURNS TABLE (id uuid, year smallint, no bigint, kind text, status text, requester_branch_id uuid, supplier_branch_id uuid,
  customer_name text, customer_phone text, reason_code text, note text, answer_by timestamptz, hold_until timestamptz, transfer_id uuid, version integer, lines jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  sr app.stock_requests;
  is_req boolean;
  is_sup boolean;
  full_cu boolean;
BEGIN
  IF NOT (app_private.can('stock_requests.create') OR app_private.can('stock_requests.respond')
       OR EXISTS (SELECT 1 FROM app.pos_registers r WHERE r.company_id = c AND app_private.can('stock_requests.create', NULL, NULL, r.id))
       OR EXISTS (SELECT 1 FROM app.branches b WHERE b.company_id = c AND app_private.can('stock_requests.create', b.id))
       OR EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND app_private.can('stock_requests.respond', NULL, w.id))) THEN
    PERFORM app_private.require_any('stock_requests.create');
  END IF;
  SELECT * INTO sr FROM app.stock_requests x WHERE x.company_id = c AND x.id = p_request;
  IF sr.id IS NULL THEN RETURN; END IF;
  is_req := app_private.requester_can(sr);
  is_sup := app_private.can('stock_requests.respond', NULL, sr.supplier_warehouse_id);
  IF NOT (is_req OR is_sup) THEN RETURN; END IF;
  full_cu := is_req OR sr.status IN ('held', 'shipped', 'fulfilled', 'released');
  RETURN QUERY SELECT sr.id, sr.year, sr.no, sr.kind, sr.status, sr.requester_branch_id, sr.supplier_branch_id,
    CASE WHEN p.id IS NULL THEN NULL WHEN full_cu THEN p.name ELSE split_part(p.name, ' ', 1) END,
    CASE WHEN cu.party_id IS NULL THEN NULL WHEN full_cu THEN cu.phone ELSE repeat('*', greatest(0, char_length(cu.phone) - 2)) || right(cu.phone, 2) END,
    sr.reason_code, sr.note, sr.answer_by, sr.hold_until, sr.transfer_id, sr.version,
    (SELECT jsonb_agg(jsonb_build_object('line', l.line_no, 'variant', l.variant_id, 'qty', l.qty, 'acceptedQty', l.accepted_qty, 'suggestedVariant', l.suggested_variant_id) || app_private.variant_card(l.variant_id, NULL) ORDER BY l.line_no)
     FROM app.stock_request_lines l WHERE l.company_id = c AND l.request_id = sr.id)
  FROM (SELECT 1) d
  LEFT JOIN app.customers cu ON cu.company_id = c AND cu.party_id = sr.customer_id
  LEFT JOIN app.parties p ON p.company_id = c AND p.id = cu.party_id;
END $$;


-- 2) قراءة الجرد مع بطاقة الصنف.
DROP FUNCTION app.read_count(uuid, uuid);
CREATE FUNCTION app.read_count(p_count uuid, p_after uuid)
RETURNS TABLE (id uuid, session_id uuid, warehouse_id uuid, policy text, scope text, status text, document_id uuid,
  snapshot_qty numeric, snapshot_seq bigint, counted_qty numeric, expected_qty numeric, counted_seq bigint, delta numeric, counted_by uuid, counted_at timestamptz,
  counted_lots jsonb, counted_units jsonb, expected_lots jsonb, expected_units jsonb, item jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  cs app.count_sessions;
  can_see_exp boolean;
BEGIN
  IF NOT (app_private.can('audit.count') OR app_private.can('audit.approve')
       OR EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND (app_private.can('audit.count', NULL, w.id) OR app_private.can('audit.approve', NULL, w.id)))) THEN
    PERFORM app_private.require_any('audit.count');
  END IF;
  SELECT * INTO cs FROM app.count_sessions s WHERE s.company_id = c AND s.id = p_count;
  IF cs.id IS NULL OR NOT (app_private.can('audit.count', NULL, cs.warehouse_id) OR app_private.can('audit.approve', NULL, cs.warehouse_id)) THEN
    RETURN;
  END IF;
  can_see_exp := app_private.can('audit.approve', NULL, cs.warehouse_id);
  RETURN QUERY SELECT l.variant_id, cs.id, cs.warehouse_id, cs.policy, cs.scope, cs.status, cs.document_id,
    CASE WHEN can_see_exp THEN l.snapshot_qty END,
    CASE WHEN can_see_exp THEN l.snapshot_seq END,
    l.counted_qty,
    CASE WHEN can_see_exp THEN l.expected_qty END,
    CASE WHEN can_see_exp THEN l.counted_seq END,
    CASE WHEN can_see_exp THEN l.delta END,
    l.counted_by, l.counted_at, l.counted_lots, l.counted_units,
    CASE WHEN can_see_exp AND cs.status = 'open' AND pr.track_lot AND NOT pr.track_serial THEN
      (SELECT coalesce(jsonb_agg(jsonb_build_object('lot', x.lot_id, 'lot_no', lt.lot_no, 'expiry', lt.expiry_date, 'qty', x.on_hand) ORDER BY lt.expiry_date NULLS LAST, x.lot_id), '[]')
       FROM app.lot_balances x JOIN app.lots lt ON lt.company_id = c AND lt.id = x.lot_id
       WHERE x.company_id = c AND x.warehouse_id = cs.warehouse_id AND x.variant_id = l.variant_id AND x.on_hand > 0) END,
    CASE WHEN can_see_exp AND cs.status = 'open' AND pr.track_serial THEN
      (SELECT coalesce(jsonb_agg(jsonb_build_object('unit', x.id, 'code', (SELECT min(si.value) FROM app.serial_identifiers si WHERE si.company_id = c AND si.unit_id = x.id)) ORDER BY x.id), '[]')
       FROM app.serial_units x WHERE x.company_id = c AND x.warehouse_id = cs.warehouse_id AND x.variant_id = l.variant_id AND x.disposition = 'stock') END,
    app_private.variant_card(l.variant_id, NULL)
  FROM app.count_lines l
  JOIN app.product_variants pv ON pv.company_id = c AND pv.id = l.variant_id
  JOIN app.products pr ON pr.company_id = c AND pr.id = pv.product_id
  WHERE l.company_id = c AND l.session_id = cs.id AND (p_after IS NULL OR l.variant_id > p_after)
  ORDER BY l.variant_id LIMIT 501;
END $$;
GRANT EXECUTE ON FUNCTION app.read_count(uuid, uuid) TO qayd_app;
