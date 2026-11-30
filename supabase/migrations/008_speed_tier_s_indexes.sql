-- ============================================================================
-- Migration 008: Speed Engineer (Tier S) — Missing RLS & Foreign Key Indexes
-- الهدف: إزالة المسح التسلسلي (Seq Scan) على استعلامات loadTenantState وRLS
--       وتغطية المفاتيح الأجنبية غير المفهرسة ببادئة مناسبة دون تعديل 001–007.
-- ملاحظة: العمود project_members.project_id مغطّى مسبقاً بقيد
--         UNIQUE (project_id, user_id) في 001_initial_schema.sql:35
--         لذا لم نُضف فهرساً مكرراً عليه لتجنب كلفة كتابة غير ضرورية.
-- ============================================================================

-- 1. يغطي استعلام server/storage.js:379 (project_id=eq.&order=created_at.desc,id.desc) وسياسة RLS
CREATE INDEX IF NOT EXISTS idx_inventory_items_project_created_id
  ON public.inventory_items (project_id, created_at DESC, id DESC);

-- 2. يغطي استعلام server/storage.js:382 (project_id=eq.) وسياسة RLS على وصفات الإنتاج (BOM)
CREATE INDEX IF NOT EXISTS idx_product_recipes_project
  ON public.product_recipes (project_id);

-- 3. فهرس بادئ للمفتاح الأجنبي subscription_payments.subscription_id (ON DELETE CASCADE)
CREATE INDEX IF NOT EXISTS idx_sub_payments_subscription
  ON public.subscription_payments (subscription_id);

-- 4. فهرس جزئي للمفتاح الأجنبي الاختياري customers.referred_by (ON DELETE SET NULL)
CREATE INDEX IF NOT EXISTS idx_customers_referred_by
  ON public.customers (referred_by)
  WHERE referred_by IS NOT NULL;

-- 5. فهرس جزئي بادئ للمفتاح الأجنبي الاختياري order_items.product_id (ON DELETE SET NULL)
CREATE INDEX IF NOT EXISTS idx_order_items_product_id
  ON public.order_items (product_id)
  WHERE product_id IS NOT NULL;

-- 6. فهرس بادئ للمفتاح الأجنبي inventory_movements.inventory_item_id (ON DELETE CASCADE)
CREATE INDEX IF NOT EXISTS idx_inventory_movements_item
  ON public.inventory_movements (inventory_item_id);
