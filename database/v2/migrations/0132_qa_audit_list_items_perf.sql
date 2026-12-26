-- الترحيل 0132: تحسين أداء app.list_items عند فلترة المخزون (stock=in) والبحث الدقيق بالباركود (P1-03)
SET LOCAL ROLE qayd_owner;

-- 1. فهرس جزئي تغطوي لأرصدة المخزون الموجبة لتسريع فلتر stock=in دون مسح كامل للكتالوج
CREATE INDEX IF NOT EXISTS stock_balances_positive_idx
  ON app.stock_balances (company_id, variant_id, warehouse_id)
  INCLUDE (on_hand)
  WHERE on_hand > 0;

-- 2. تحديث app.list_items لتجنب SubPlan المتكرر على كل صف عند stock=in وتسريع البحث الدقيق بالباركود الرقمي
CREATE OR REPLACE FUNCTION app.list_items(p_q text, p_tracking text, p_category text, p_brand text, p_warehouse uuid, p_stock text, p_le integer, p_after uuid)
RETURNS TABLE (id uuid, code text, name text, kind text, category_id uuid, category text, category_code text, brand_id uuid, brand text,
  base_unit text, price numeric, status text, tracking text, variants integer, barcode text, on_hand numeric, version integer, image_url text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  q text := nullif(lower(btrim(p_q)), '');
  qc text := app_private.norm_code(nullif(btrim(p_q), ''));
  v_exact_barcode boolean := false;
BEGIN
  PERFORM app_private.require_any('catalog.view');
  IF p_warehouse IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND w.id = p_warehouse AND app_private.can('inventory.view', NULL, w.id)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;

  -- مسار سريع للباركود الدقيق: عند تطابق مباشر في variant_barcodes نقتصر على الأصناف المطابقة بالفهرس
  IF qc IS NOT NULL AND qc ~ '^[0-9]{6,32}$' THEN
    SELECT EXISTS (SELECT 1 FROM app.variant_barcodes b WHERE b.company_id = c AND b.barcode = qc) INTO v_exact_barcode;
  END IF;

  IF v_exact_barcode THEN
    RETURN QUERY
    WITH matched_ids AS (
      SELECT DISTINCT v.product_id
      FROM app.variant_barcodes b
      JOIN app.product_variants v ON v.company_id = b.company_id AND v.id = b.variant_id
      WHERE b.company_id = c AND b.barcode = qc
    ),
    paged AS (
      SELECT p.id, p.code, p.name, p.kind, p.category_id, cat.name AS category_name, cat.code AS category_code,
        p.brand_id, br.name AS brand_name, p.base_unit, p.price, p.status, app_private.tracking_of(p) AS tracking_val,
        oh.qty AS on_hand_qty, p.version, p.image_url
      FROM matched_ids m
      JOIN app.products p ON p.company_id = c AND p.id = m.product_id
      LEFT JOIN app.categories cat ON cat.company_id = p.company_id AND cat.id = p.category_id
      LEFT JOIN app.brands br ON br.company_id = p.company_id AND br.id = p.brand_id
      CROSS JOIN LATERAL (SELECT CASE WHEN p.kind <> 'service' THEN (SELECT coalesce(sum(s.on_hand), 0) FROM app.stock_balances s
          JOIN app.product_variants v ON v.company_id = s.company_id AND v.id = s.variant_id
          WHERE s.company_id = c AND v.product_id = p.id AND (p_warehouse IS NULL OR s.warehouse_id = p_warehouse)
            AND app_private.can('inventory.view', NULL, s.warehouse_id, NULL, app_private.activity_list(p.activity_id))) END AS qty) oh
      WHERE (p_after IS NULL OR p.id > p_after)
        AND (p_tracking IS NULL OR app_private.tracking_of(p) = p_tracking)
        AND (p_category IS NULL OR (p_category ~ '^[0-9]{1,20}$' AND cat.code LIKE p_category || '%'))
        AND (p_brand IS NULL OR (p_brand = 'none' AND p.brand_id IS NULL)
          OR (lower(p_brand) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND p.brand_id = CASE WHEN p_brand <> 'none' THEN lower(p_brand)::uuid END))
        AND (p_stock IS NULL OR (p_stock = 'in' AND oh.qty > 0) OR (p_stock = 'out' AND oh.qty = 0) OR (p_stock = 'le' AND oh.qty <= coalesce(p_le, 0)))
      ORDER BY p.id LIMIT 101
    )
    SELECT pg.id, pg.code, pg.name, pg.kind, pg.category_id, pg.category_name, pg.category_code, pg.brand_id, pg.brand_name,
      pg.base_unit, pg.price, pg.status, pg.tracking_val,
      (SELECT count(*)::integer FROM app.product_variants v WHERE v.company_id = c AND v.product_id = pg.id),
      (SELECT b.barcode FROM app.variant_barcodes b JOIN app.product_variants v ON v.company_id = b.company_id AND v.id = b.variant_id
        WHERE b.company_id = c AND v.product_id = pg.id ORDER BY b.unit_id NULLS FIRST, v.id, b.created_at, b.barcode LIMIT 1),
      pg.on_hand_qty, pg.version, pg.image_url
    FROM paged pg
    ORDER BY pg.id;
    RETURN;
  END IF;

  -- مسار سريع لفلتر stock=in: نبدأ من أرصدة المخزون الموجبة المفهرسة بدلاً من فحص كامل الكتالوج
  IF p_stock = 'in' THEN
    RETURN QUERY
    WITH in_stock AS (
      SELECT v.product_id, sum(s.on_hand) AS qty
      FROM app.stock_balances s
      JOIN app.product_variants v ON v.company_id = s.company_id AND v.id = s.variant_id
      JOIN app.products p0 ON p0.company_id = v.company_id AND p0.id = v.product_id
      WHERE s.company_id = c AND s.on_hand > 0 AND p0.kind <> 'service'
        AND (p_warehouse IS NULL OR s.warehouse_id = p_warehouse)
        AND app_private.can('inventory.view', NULL, s.warehouse_id, NULL, app_private.activity_list(p0.activity_id))
      GROUP BY v.product_id
      HAVING sum(s.on_hand) > 0
    ),
    paged AS (
      SELECT p.id, p.code, p.name, p.kind, p.category_id, cat.name AS category_name, cat.code AS category_code,
        p.brand_id, br.name AS brand_name, p.base_unit, p.price, p.status, app_private.tracking_of(p) AS tracking_val,
        ist.qty AS on_hand_qty, p.version, p.image_url
      FROM in_stock ist
      JOIN app.products p ON p.company_id = c AND p.id = ist.product_id
      LEFT JOIN app.categories cat ON cat.company_id = p.company_id AND cat.id = p.category_id
      LEFT JOIN app.brands br ON br.company_id = p.company_id AND br.id = p.brand_id
      WHERE (p_after IS NULL OR p.id > p_after)
        AND (p_tracking IS NULL OR app_private.tracking_of(p) = p_tracking)
        AND (p_category IS NULL OR (p_category ~ '^[0-9]{1,20}$' AND cat.code LIKE p_category || '%'))
        AND (p_brand IS NULL OR (p_brand = 'none' AND p.brand_id IS NULL)
          OR (lower(p_brand) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND p.brand_id = CASE WHEN p_brand <> 'none' THEN lower(p_brand)::uuid END))
        AND (q IS NULL OR lower(p.name) LIKE '%' || q || '%' OR p.code = btrim(p_q)
          OR EXISTS (SELECT 1 FROM app.variant_barcodes b JOIN app.product_variants v ON v.company_id = b.company_id AND v.id = b.variant_id
                     WHERE b.company_id = c AND b.barcode = qc AND v.product_id = p.id)
          OR EXISTS (SELECT 1 FROM app.product_variants v WHERE v.company_id = c AND v.product_id = p.id AND v.sku = qc))
      ORDER BY p.id LIMIT 101
    )
    SELECT pg.id, pg.code, pg.name, pg.kind, pg.category_id, pg.category_name, pg.category_code, pg.brand_id, pg.brand_name,
      pg.base_unit, pg.price, pg.status, pg.tracking_val,
      (SELECT count(*)::integer FROM app.product_variants v WHERE v.company_id = c AND v.product_id = pg.id),
      (SELECT b.barcode FROM app.variant_barcodes b JOIN app.product_variants v ON v.company_id = b.company_id AND v.id = b.variant_id
        WHERE b.company_id = c AND v.product_id = pg.id ORDER BY b.unit_id NULLS FIRST, v.id, b.created_at, b.barcode LIMIT 1),
      pg.on_hand_qty, pg.version, pg.image_url
    FROM paged pg
    ORDER BY pg.id;
    RETURN;
  END IF;

  -- المسار العام
  RETURN QUERY
  WITH paged AS (
    SELECT p.id, p.code, p.name, p.kind, p.category_id, cat.name AS category_name, cat.code AS category_code,
      p.brand_id, br.name AS brand_name, p.base_unit, p.price, p.status, app_private.tracking_of(p) AS tracking_val,
      oh.qty AS on_hand_qty, p.version, p.image_url
    FROM app.products p
    LEFT JOIN app.categories cat ON cat.company_id = p.company_id AND cat.id = p.category_id
    LEFT JOIN app.brands br ON br.company_id = p.company_id AND br.id = p.brand_id
    CROSS JOIN LATERAL (SELECT CASE WHEN p.kind <> 'service' THEN (SELECT coalesce(sum(s.on_hand), 0) FROM app.stock_balances s
        JOIN app.product_variants v ON v.company_id = s.company_id AND v.id = s.variant_id
        WHERE s.company_id = c AND v.product_id = p.id AND (p_warehouse IS NULL OR s.warehouse_id = p_warehouse)
          AND app_private.can('inventory.view', NULL, s.warehouse_id, NULL, app_private.activity_list(p.activity_id))) END AS qty) oh
    WHERE p.company_id = c AND (p_after IS NULL OR p.id > p_after)
      AND (p_tracking IS NULL OR app_private.tracking_of(p) = p_tracking)
      AND (p_category IS NULL OR (p_category ~ '^[0-9]{1,20}$' AND cat.code LIKE p_category || '%'))
      AND (p_brand IS NULL OR (p_brand = 'none' AND p.brand_id IS NULL)
        OR (lower(p_brand) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' AND p.brand_id = CASE WHEN p_brand <> 'none' THEN lower(p_brand)::uuid END))
      AND (p_stock IS NULL OR (p_stock = 'out' AND oh.qty = 0) OR (p_stock = 'le' AND oh.qty <= coalesce(p_le, 0)))
      AND (q IS NULL OR lower(p.name) LIKE '%' || q || '%' OR p.code = btrim(p_q)
        OR EXISTS (SELECT 1 FROM app.variant_barcodes b JOIN app.product_variants v ON v.company_id = b.company_id AND v.id = b.variant_id
                   WHERE b.company_id = c AND b.barcode = qc AND v.product_id = p.id)
        OR EXISTS (SELECT 1 FROM app.product_variants v WHERE v.company_id = c AND v.product_id = p.id AND v.sku = qc))
    ORDER BY p.id LIMIT 101
  )
  SELECT pg.id, pg.code, pg.name, pg.kind, pg.category_id, pg.category_name, pg.category_code, pg.brand_id, pg.brand_name,
    pg.base_unit, pg.price, pg.status, pg.tracking_val,
    (SELECT count(*)::integer FROM app.product_variants v WHERE v.company_id = c AND v.product_id = pg.id),
    (SELECT b.barcode FROM app.variant_barcodes b JOIN app.product_variants v ON v.company_id = b.company_id AND v.id = b.variant_id
      WHERE b.company_id = c AND v.product_id = pg.id ORDER BY b.unit_id NULLS FIRST, v.id, b.created_at, b.barcode LIMIT 1),
    pg.on_hand_qty, pg.version, pg.image_url
  FROM paged pg
  ORDER BY pg.id;
END $$;

RESET ROLE;
