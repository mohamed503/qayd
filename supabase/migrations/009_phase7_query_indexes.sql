-- ============================================================================
-- Migration 009: Phase 7 / STEP 25 — Query-Matched Indexes (Speed Engineer Tier S)
-- الهدف: تغطية استعلامين فعليين في server/storage.js بفهارس مطابقة للفلترة والترتيب
--       دون تعديل الترحيلات القديمة (001–008) ودون إنشاء فهارس مكررة.
-- ملاحظة تحقق (INSPECT):
--   - project_members.project_id مغطّى مسبقاً بقيد UNIQUE (project_id, user_id) في 001_initial_schema.sql:35
--   - invoices.order_id مغطّى مسبقاً بقيد UNIQUE على العمود في 001_initial_schema.sql:211
--   لذا لم ننشئ فهارس مكررة عليهما التزاماً بمعيار speed-engineer.
-- ============================================================================

-- 1. يغطي استعلام server/storage.js:381:
--    products?project_id=eq.<pid>&order=created_at.desc,id.desc
--    (الفهرس السابق idx_products_project_active يضع is_active في المنتصف فلا يخدم هذا الترتيب مباشرة)
CREATE INDEX IF NOT EXISTS idx_products_project_created_id
  ON public.products (project_id, created_at DESC, id DESC);

-- 2. يغطي استعلام server/storage.js:280 لسجل تدقيق المشرف العام:
--    audit_logs?project_id=is.null&order=created_at.desc,id.desc
CREATE INDEX IF NOT EXISTS idx_audit_logs_admin_null_project
  ON public.audit_logs (created_at DESC, id DESC)
  WHERE project_id IS NULL;
