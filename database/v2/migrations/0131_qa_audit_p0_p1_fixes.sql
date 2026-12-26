-- الترحيل 0131: إصلاحات التدقيق الشامل (P0: نقل تعيين صورة الصنف إلى غلاف الأوامر لإلزام P27/P34 + تحسين أداء app.list_items)
SET LOCAL ROLE qayd_owner;

-- 1. معالج داخلي آمن لتعيين أو إزالة صورة الصنف عبر app.run_command (بدل دالة VOLATILE مباشرة لـ qayd_app)
CREATE OR REPLACE FUNCTION app_private.do_set_product_image(p_op uuid, p jsonb, p_expected integer)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  v_product uuid := (p ->> 'product')::uuid;
  v_image_url text := p ->> 'image_url';
  v_old text;
  v_version integer;
BEGIN
  PERFORM app_private.require_any('catalog.manage');
  IF v_image_url IS NOT NULL AND v_image_url !~ ('^/api/v2/media/products/' || c::text || '/' || v_product::text || '-[0-9a-f]{16}\.webp$') THEN
    PERFORM app_private.invalid('image');
  END IF;

  SELECT pr.image_url, pr.version INTO v_old, v_version
  FROM app.products pr
  WHERE pr.company_id = c AND pr.id = v_product
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE app.products pr
  SET image_url = v_image_url, updated_at = now()
  WHERE pr.company_id = c AND pr.id = v_product;

  PERFORM app_private.record_company_event(c, app.user_id(), 'product_updated', v_product);

  RETURN jsonb_build_object(
    'type', 'product',
    'id', v_product,
    'version', v_version,
    'image_url', v_image_url,
    'previous_image_url', v_old
  );
END $$;

-- 2. تسجيل الأمر في app.command_types مع التدقيق التلقائي
ALTER TABLE app.command_types NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.command_types (
  type, version, scope, handler, permission, scope_source, risk,
  requires_reason, needs_version, locks_company, max_lines, payload_keys,
  audited, audit_kind, audit_key, audit_fields, operator_ok
) VALUES (
  'catalog.set_product_image', 1, 'company', 'do_set_product_image', 'catalog.manage', 'company', 'normal',
  false, false, false, 1, '{product,image_url}',
  true, NULL, NULL, '{}', false
) ON CONFLICT (type, version) DO NOTHING;
ALTER TABLE app.command_types FORCE ROW LEVEL SECURITY;

-- 3. إزالة دالة الكتابة المباشرة التي خالفت P27 وP34
DROP FUNCTION IF EXISTS app.set_product_image(uuid, text);

-- 4. تحسين أداء app.list_items بتأجيل الاستعلامات الفرعية (variants وbarcode) لما بعد LIMIT 101
CREATE OR REPLACE FUNCTION app.list_items(p_q text, p_tracking text, p_category text, p_brand text, p_warehouse uuid, p_stock text, p_le integer, p_after uuid)
RETURNS TABLE (id uuid, code text, name text, kind text, category_id uuid, category text, category_code text, brand_id uuid, brand text,
  base_unit text, price numeric, status text, tracking text, variants integer, barcode text, on_hand numeric, version integer, image_url text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  q text := nullif(lower(btrim(p_q)), '');
  qc text := app_private.norm_code(nullif(btrim(p_q), ''));
BEGIN
  PERFORM app_private.require_any('catalog.view');
  IF p_warehouse IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.warehouses w WHERE w.company_id = c AND w.id = p_warehouse AND app_private.can('inventory.view', NULL, w.id)) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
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
      AND (p_stock IS NULL OR (p_stock = 'in' AND oh.qty > 0) OR (p_stock = 'out' AND oh.qty = 0) OR (p_stock = 'le' AND oh.qty <= coalesce(p_le, 0)))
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
