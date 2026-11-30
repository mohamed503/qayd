-- ==============================================================================
-- Migration 016: محرك المتغيرات الاحترافي Pro + التصنيفات الهرمية (حتى 3 طبقات)
-- (STEP 65 — لا يمس أي ترحيل سابق 001–015)
-- - جداول: product_categories, product_attributes, product_variants, variant_stock_movements
-- - توسعة غير كاسرة على products و order_items
-- - عزل كامل للمستأجرين عبر RLS ((SELECT auth.uid())) + فهارس Tier S
-- - دالة حفظ ذرية محصورة بـ service_role فقط مع pg_advisory_xact_lock
-- ==============================================================================

-- 1. جدول التصنيفات الهرمية (حتى 3 طبقات اختيارية: رئيسي -> فرعي -> نوع)
CREATE TABLE IF NOT EXISTS public.product_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  parent_id UUID REFERENCES public.product_categories(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL DEFAULT '',
  depth INTEGER NOT NULL DEFAULT 1 CHECK (depth BETWEEN 1 AND 3),
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_product_categories_project_parent
  ON public.product_categories (project_id, parent_id, sort_order);

-- ربط غير كاسر على products مع بقاء category النصي للتوافق العكسي
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS category_id UUID REFERENCES public.product_categories(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_products_project_category_id
  ON public.products (project_id, category_id)
  WHERE category_id IS NOT NULL;

-- 2. جدول خصائص المنتج (اللون، المقاس، الخامة، الموديل...)
CREATE TABLE IF NOT EXISTS public.product_attributes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  values_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_product_attributes_project_product
  ON public.product_attributes (project_id, product_id, sort_order);

-- 3. جدول تركيبات ومتغيرات المنتج (SKU + Barcode + سعر وتكلفة ومخزون مستقل)
CREATE TABLE IF NOT EXISTS public.product_variants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  sku TEXT NOT NULL DEFAULT '',
  barcode TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL,
  attributes_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  price_lyd NUMERIC(12,3) NOT NULL CHECK (price_lyd >= 0),
  cost_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (cost_lyd >= 0),
  stock_qty NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
  min_stock NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
  image_url TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_variants_project_sku
  ON public.product_variants (project_id, lower(sku))
  WHERE sku <> '';

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_variants_project_barcode
  ON public.product_variants (project_id, lower(barcode))
  WHERE barcode <> '';

CREATE INDEX IF NOT EXISTS idx_product_variants_project_product
  ON public.product_variants (project_id, product_id, is_active);

-- 4. دفتر حركات مخزون المتغيرات (منفصل عن inventory_movements لحماية BOM والترحيلات السابقة)
CREATE TABLE IF NOT EXISTS public.variant_stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  variant_id UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE CASCADE,
  movement_type TEXT NOT NULL CHECK (movement_type IN ('purchase_in', 'order_out', 'return_in', 'cancel_restore', 'adjustment')),
  qty_delta NUMERIC(12,3) NOT NULL,
  unit_cost_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  reference_type TEXT NOT NULL DEFAULT '',
  reference_id UUID,
  idempotency_key TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_variant_movements_project_idem
  ON public.variant_stock_movements (project_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';

CREATE INDEX IF NOT EXISTS idx_variant_movements_project_variant
  ON public.variant_stock_movements (project_id, variant_id, created_at DESC);

-- 5. توسعة غير كاسرة على order_items لتثبيت لقطة المتغير لحظة البيع
ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS variant_id UUID REFERENCES public.product_variants(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS variant_sku TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS variant_label TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS variant_attributes_json JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_order_items_project_variant
  ON public.order_items (project_id, variant_id)
  WHERE variant_id IS NOT NULL;

-- 6. تفعيل RLS وعزل المستأجرين عبر (SELECT auth.uid()) على جميع الجداول الأربعة الجديدة
ALTER TABLE public.product_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_attributes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.variant_stock_movements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS product_categories_tenant_policy ON public.product_categories;
CREATE POLICY product_categories_tenant_policy ON public.product_categories
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = project_id
        AND (p.owner_id = (SELECT auth.uid())
          OR EXISTS (SELECT 1 FROM public.project_members pm WHERE pm.project_id = p.id AND pm.user_id = (SELECT auth.uid())))
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = project_id
        AND (p.owner_id = (SELECT auth.uid())
          OR EXISTS (SELECT 1 FROM public.project_members pm WHERE pm.project_id = p.id AND pm.user_id = (SELECT auth.uid())))
    )
  );

DROP POLICY IF EXISTS product_attributes_tenant_policy ON public.product_attributes;
CREATE POLICY product_attributes_tenant_policy ON public.product_attributes
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = project_id
        AND (p.owner_id = (SELECT auth.uid())
          OR EXISTS (SELECT 1 FROM public.project_members pm WHERE pm.project_id = p.id AND pm.user_id = (SELECT auth.uid())))
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = project_id
        AND (p.owner_id = (SELECT auth.uid())
          OR EXISTS (SELECT 1 FROM public.project_members pm WHERE pm.project_id = p.id AND pm.user_id = (SELECT auth.uid())))
    )
  );

DROP POLICY IF EXISTS product_variants_tenant_policy ON public.product_variants;
CREATE POLICY product_variants_tenant_policy ON public.product_variants
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = project_id
        AND (p.owner_id = (SELECT auth.uid())
          OR EXISTS (SELECT 1 FROM public.project_members pm WHERE pm.project_id = p.id AND pm.user_id = (SELECT auth.uid())))
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = project_id
        AND (p.owner_id = (SELECT auth.uid())
          OR EXISTS (SELECT 1 FROM public.project_members pm WHERE pm.project_id = p.id AND pm.user_id = (SELECT auth.uid())))
    )
  );

DROP POLICY IF EXISTS variant_stock_movements_tenant_policy ON public.variant_stock_movements;
CREATE POLICY variant_stock_movements_tenant_policy ON public.variant_stock_movements
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = project_id
        AND (p.owner_id = (SELECT auth.uid())
          OR EXISTS (SELECT 1 FROM public.project_members pm WHERE pm.project_id = p.id AND pm.user_id = (SELECT auth.uid())))
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = project_id
        AND (p.owner_id = (SELECT auth.uid())
          OR EXISTS (SELECT 1 FROM public.project_members pm WHERE pm.project_id = p.id AND pm.user_id = (SELECT auth.uid())))
    )
  );

REVOKE ALL ON public.product_categories FROM anon;
REVOKE ALL ON public.product_attributes FROM anon;
REVOKE ALL ON public.product_variants FROM anon;
REVOKE ALL ON public.variant_stock_movements FROM anon;

-- 7. دالة حفظ ذرية محصورة بدور service_role فقط مع قفل معاملاتي
CREATE OR REPLACE FUNCTION public.save_tenant_variants_atomic(
  p_project_id UUID,
  p_snapshot JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_cat JSONB;
  v_attr JSONB;
  v_var JSONB;
  v_mov JSONB;
BEGIN
  PERFORM public.assert_service_role_caller('save_tenant_variants_atomic');
  PERFORM pg_advisory_xact_lock(hashtext('variants:' || p_project_id::text));

  -- أ. حفظ التصنيفات الهرمية (بالترتيب حسب العمق 1 ثم 2 ثم 3)
  FOR v_cat IN
    SELECT elem FROM jsonb_array_elements(COALESCE(p_snapshot->'categories', '[]'::jsonb)) AS elem
    ORDER BY COALESCE((elem->>'depth')::int, 1) ASC
  LOOP
    INSERT INTO public.product_categories (
      id, project_id, parent_id, name, slug, depth, sort_order, is_active, updated_at
    ) VALUES (
      (v_cat->>'id')::uuid,
      p_project_id,
      NULLIF(v_cat->>'parentId', '')::uuid,
      COALESCE(v_cat->>'name', 'تصنيف'),
      COALESCE(v_cat->>'slug', ''),
      GREATEST(1, LEAST(3, COALESCE((v_cat->>'depth')::int, 1))),
      COALESCE((v_cat->>'sortOrder')::int, 0),
      COALESCE((v_cat->>'isActive')::boolean, TRUE),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      parent_id = EXCLUDED.parent_id,
      name = EXCLUDED.name,
      slug = EXCLUDED.slug,
      depth = EXCLUDED.depth,
      sort_order = EXCLUDED.sort_order,
      is_active = EXCLUDED.is_active,
      updated_at = NOW()
    WHERE public.product_categories.project_id = p_project_id;
  END LOOP;

  -- ب. حفظ خصائص المنتجات
  FOR v_attr IN
    SELECT elem FROM jsonb_array_elements(COALESCE(p_snapshot->'productAttributes', '[]'::jsonb)) AS elem
  LOOP
    INSERT INTO public.product_attributes (
      id, project_id, product_id, name, values_json, sort_order
    ) VALUES (
      (v_attr->>'id')::uuid,
      p_project_id,
      (v_attr->>'productId')::uuid,
      COALESCE(v_attr->>'name', 'خاصية'),
      COALESCE(v_attr->'values', '[]'::jsonb),
      COALESCE((v_attr->>'sortOrder')::int, 0)
    )
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      values_json = EXCLUDED.values_json,
      sort_order = EXCLUDED.sort_order
    WHERE public.product_attributes.project_id = p_project_id;
  END LOOP;

  -- ج. حفظ متغيرات المنتجات
  FOR v_var IN
    SELECT elem FROM jsonb_array_elements(COALESCE(p_snapshot->'productVariants', '[]'::jsonb)) AS elem
  LOOP
    INSERT INTO public.product_variants (
      id, project_id, product_id, sku, barcode, label, attributes_json,
      price_lyd, cost_lyd, stock_qty, min_stock, image_url, is_active, updated_at
    ) VALUES (
      (v_var->>'id')::uuid,
      p_project_id,
      (v_var->>'productId')::uuid,
      COALESCE(v_var->>'sku', ''),
      COALESCE(v_var->>'barcode', ''),
      COALESCE(v_var->>'label', ''),
      COALESCE(v_var->'attributes', '{}'::jsonb),
      GREATEST(0, COALESCE((v_var->>'price')::numeric, 0)),
      GREATEST(0, COALESCE((v_var->>'cost')::numeric, 0)),
      GREATEST(0, COALESCE((v_var->>'stock')::numeric, 0)),
      GREATEST(0, COALESCE((v_var->>'minStock')::numeric, 0)),
      COALESCE(v_var->>'img', ''),
      COALESCE((v_var->>'isActive')::boolean, TRUE),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      sku = EXCLUDED.sku,
      barcode = EXCLUDED.barcode,
      label = EXCLUDED.label,
      attributes_json = EXCLUDED.attributes_json,
      price_lyd = EXCLUDED.price_lyd,
      cost_lyd = EXCLUDED.cost_lyd,
      stock_qty = EXCLUDED.stock_qty,
      min_stock = EXCLUDED.min_stock,
      image_url = EXCLUDED.image_url,
      is_active = EXCLUDED.is_active,
      updated_at = NOW()
    WHERE public.product_variants.project_id = p_project_id;
  END LOOP;

  -- د. حفظ حركات مخزون المتغيرات (Idempotent)
  FOR v_mov IN
    SELECT elem FROM jsonb_array_elements(COALESCE(p_snapshot->'variantMovements', '[]'::jsonb)) AS elem
  LOOP
    INSERT INTO public.variant_stock_movements (
      id, project_id, variant_id, movement_type, qty_delta, unit_cost_lyd,
      reference_type, reference_id, idempotency_key, note
    ) VALUES (
      (v_mov->>'id')::uuid,
      p_project_id,
      (v_mov->>'variantId')::uuid,
      COALESCE(v_mov->>'type', 'adjustment'),
      COALESCE((v_mov->>'qtyDelta')::numeric, 0),
      GREATEST(0, COALESCE((v_mov->>'unitCost')::numeric, 0)),
      COALESCE(v_mov->>'referenceType', ''),
      NULLIF(v_mov->>'referenceId', '')::uuid,
      NULLIF(v_mov->>'idempotencyKey', ''),
      COALESCE(v_mov->>'note', '')
    )
    ON CONFLICT (id) DO NOTHING;
  END LOOP;

  RETURN jsonb_build_object('ok', TRUE, 'projectId', p_project_id);
END;
$$;

REVOKE ALL ON FUNCTION public.save_tenant_variants_atomic(UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_tenant_variants_atomic(UUID, JSONB) TO service_role;
