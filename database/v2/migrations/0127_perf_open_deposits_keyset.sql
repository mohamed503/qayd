-- الترحيل 0127: ترقية app.list_open_deposits إلى تصفح بالمؤشر (Keyset Pagination) بصفحة 100 صف
-- بدلاً من قصّ النتائج عند LIMIT 500 بلا مؤشر، مع إضافة فهرس جزئي مطابق لشرط deposit_balance > 0.
SET LOCAL ROLE qayd_owner;

CREATE INDEX IF NOT EXISTS reservations_open_deposits_idx
  ON app.reservations (company_id, created_at, id)
  WHERE deposit_balance > 0;

DROP FUNCTION IF EXISTS app.list_open_deposits(uuid);
CREATE FUNCTION app.list_open_deposits(p_branch uuid DEFAULT NULL, p_after uuid DEFAULT NULL)
RETURNS TABLE (id uuid, number text, branch_id uuid, customer_name text, phone text, stage text,
  deposit_balance numeric, total numeric, last_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_after_at timestamptz;
BEGIN
  IF NOT app_private.has_any_scope('{reservations.view,orders.view,reports.finance}') THEN
    PERFORM app_private.require_any('reservations.view');
  END IF;
  IF p_after IS NOT NULL THEN
    SELECT r.created_at INTO v_after_at
    FROM app.reservations r
    WHERE r.company_id = c AND r.id = p_after;
    IF v_after_at IS NULL THEN RETURN; END IF;
  END IF;
  RETURN QUERY
  WITH paged AS (
    SELECT r, pt.name AS customer_name, cu.phone
    FROM app.reservations r
    JOIN app.parties pt ON pt.company_id = r.company_id AND pt.id = r.customer_id
    LEFT JOIN app.customers cu ON cu.company_id = r.company_id AND cu.party_id = r.customer_id
    WHERE r.company_id = c AND r.deposit_balance > 0
      AND (p_branch IS NULL OR r.branch_id = p_branch)
      AND (v_after_at IS NULL OR (r.created_at, r.id) > (v_after_at, p_after))
      AND (app_private.orders_can_view(r.branch_id) OR app_private.can('reports.finance', r.branch_id))
    ORDER BY r.created_at, r.id
    LIMIT 101
  )
  SELECT (p.r).id, app_private.document_number((p.r).branch_id, 'reservation', (p.r).year, (p.r).no),
    (p.r).branch_id, p.customer_name, p.phone, (p.r).stage, (p.r).deposit_balance,
    app_private.order_total(p.r),
    (SELECT max(d.created_at) FROM app.order_deposits d WHERE d.company_id = c AND d.reservation_id = (p.r).id)
  FROM paged p
  ORDER BY (p.r).created_at, (p.r).id;
END $$;
REVOKE ALL ON FUNCTION app.list_open_deposits(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.list_open_deposits(uuid, uuid) TO qayd_app;
