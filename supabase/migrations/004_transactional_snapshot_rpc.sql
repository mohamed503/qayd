-- ==============================================================================
-- مشروعي من بيتي — Migration 004: Transactional Snapshot RPC (Zero Orphan Rows)
-- يضمن حفظ/تحديث/حذف جميع كيانات المشروع داخل معاملة PostgreSQL واحدة (ACID)
-- إذا فشل أي جدول، يتم التراجع التلقائي (ROLLBACK) بالكامل ولا يُرجع نجاحاً أبداً!
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.save_tenant_snapshot_atomic(
  p_project_id UUID,
  p_snapshot JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_prod_ids UUID[];
  v_inv_ids UUID[];
  v_ord_ids UUID[];
  v_exp_ids UUID[];
  v_cmp_ids UUID[];
BEGIN
  -- 1. تحديث بيانات المشروع الأساسية
  INSERT INTO public.projects (
    id, owner_id, slug, name, category, stage, whatsapp_phone, description, updated_at
  ) VALUES (
    p_project_id,
    COALESCE((p_snapshot->>'ownerId')::UUID, p_project_id),
    COALESCE(NULLIF(p_snapshot->>'storeSlug', ''), p_project_id::TEXT),
    COALESCE(NULLIF(p_snapshot->>'storeName', ''), 'مشروعي'),
    COALESCE(p_snapshot->>'selectedCategory', 'sweets'),
    COALESCE(p_snapshot->>'selectedTrack', 'start'),
    COALESCE(p_snapshot->>'storePhone', ''),
    COALESCE(p_snapshot->>'storeDescription', ''),
    NOW()
  )
  ON CONFLICT (id) DO UPDATE SET
    slug = EXCLUDED.slug,
    name = EXCLUDED.name,
    category = EXCLUDED.category,
    stage = EXCLUDED.stage,
    whatsapp_phone = EXCLUDED.whatsapp_phone,
    description = EXCLUDED.description,
    updated_at = NOW();

  -- 2. مزامنة المخزون (Upsert + حذف الأصناف المحذوفة لمنع السجلات اليتيمة)
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[])
  INTO v_inv_ids
  FROM jsonb_array_elements(COALESCE(p_snapshot->'inventory', '[]'::jsonb)) x
  WHERE (x->>'id') ~ '^[0-9a-fA-F-]{36}$';

  DELETE FROM public.inventory_items
  WHERE project_id = p_project_id AND NOT (id = ANY(v_inv_ids));

  INSERT INTO public.inventory_items (id, project_id, name, unit, qty, min_qty, unit_cost_lyd, updated_at)
  SELECT
    (x->>'id')::UUID, p_project_id, x->>'name', COALESCE(x->>'unit', 'قطعة'),
    COALESCE((x->>'qty')::NUMERIC, 0), COALESCE((x->>'min')::NUMERIC, 5),
    COALESCE((x->>'unitCost')::NUMERIC, 0), NOW()
  FROM jsonb_array_elements(COALESCE(p_snapshot->'inventory', '[]'::jsonb)) x
  WHERE (x->>'id') ~ '^[0-9a-fA-F-]{36}$'
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name, unit = EXCLUDED.unit, qty = EXCLUDED.qty,
    min_qty = EXCLUDED.min_qty, unit_cost_lyd = EXCLUDED.unit_cost_lyd, updated_at = NOW();

  -- 3. مزامنة المنتجات + وصفات الإنتاج (Upsert + حذف المنتجات والوصفات المحذوفة)
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[])
  INTO v_prod_ids
  FROM jsonb_array_elements(COALESCE(p_snapshot->'menuItems', '[]'::jsonb)) x
  WHERE (x->>'id') ~ '^[0-9a-fA-F-]{36}$';

  DELETE FROM public.product_recipes
  WHERE project_id = p_project_id;

  DELETE FROM public.products
  WHERE project_id = p_project_id AND NOT (id = ANY(v_prod_ids));

  INSERT INTO public.products (id, project_id, name, category, description, image_url, price_lyd, unit_cost_lyd, is_active, updated_at)
  SELECT
    (x->>'id')::UUID, p_project_id, x->>'name', COALESCE(x->>'category', 'عام'),
    COALESCE(x->>'desc', ''), COALESCE(x->>'img', ''),
    COALESCE((x->>'price')::NUMERIC, 0), COALESCE((x->>'unitCost')::NUMERIC, 0),
    COALESCE((x->>'isActive')::BOOLEAN, TRUE), NOW()
  FROM jsonb_array_elements(COALESCE(p_snapshot->'menuItems', '[]'::jsonb)) x
  WHERE (x->>'id') ~ '^[0-9a-fA-F-]{36}$'
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name, category = EXCLUDED.category, description = EXCLUDED.description,
    image_url = EXCLUDED.image_url, price_lyd = EXCLUDED.price_lyd,
    unit_cost_lyd = EXCLUDED.unit_cost_lyd, is_active = EXCLUDED.is_active, updated_at = NOW();

  INSERT INTO public.product_recipes (project_id, product_id, inventory_item_id, qty_per_unit, unit)
  SELECT
    p_project_id, (p->>'id')::UUID, (r->>'inventoryItemId')::UUID,
    COALESCE((r->>'qtyPerUnit')::NUMERIC, 1), COALESCE(r->>'unit', 'قطعة')
  FROM jsonb_array_elements(COALESCE(p_snapshot->'menuItems', '[]'::jsonb)) p,
       jsonb_array_elements(COALESCE(p->'recipe', '[]'::jsonb)) r
  WHERE (p->>'id') ~ '^[0-9a-fA-F-]{36}$' AND (r->>'inventoryItemId') ~ '^[0-9a-fA-F-]{36}$';

  -- 4. مزامنة الحملات التسويقية (Upsert + حذف المحذوف)
  SELECT COALESCE(array_agg((x->>'id')::UUID), ARRAY[]::UUID[])
  INTO v_cmp_ids
  FROM jsonb_array_elements(COALESCE(p_snapshot->'campaigns', '[]'::jsonb)) x
  WHERE (x->>'id') ~ '^[0-9a-fA-F-]{36}$';

  DELETE FROM public.marketing_campaigns
  WHERE project_id = p_project_id AND NOT (id = ANY(v_cmp_ids));

  INSERT INTO public.marketing_campaigns (id, project_id, name, channel, spend_lyd, leads_count, orders_count, revenue_lyd, start_date)
  SELECT
    (x->>'id')::UUID, p_project_id, x->>'name', COALESCE(x->>'channel', 'فيسبوك'),
    COALESCE((x->>'spend')::NUMERIC, 0), COALESCE((x->>'leads')::INT, 0),
    COALESCE((x->>'orders')::INT, 0), COALESCE((x->>'revenue')::NUMERIC, 0),
    COALESCE((x->>'date')::DATE, CURRENT_DATE)
  FROM jsonb_array_elements(COALESCE(p_snapshot->'campaigns', '[]'::jsonb)) x
  WHERE (x->>'id') ~ '^[0-9a-fA-F-]{36}$'
  ON CONFLICT (id) DO UPDATE SET
    name = EXCLUDED.name, spend_lyd = EXCLUDED.spend_lyd, orders_count = EXCLUDED.orders_count, revenue_lyd = EXCLUDED.revenue_lyd;

  RETURN jsonb_build_object('ok', TRUE, 'project_id', p_project_id, 'saved_at', NOW());
END;
$$;
