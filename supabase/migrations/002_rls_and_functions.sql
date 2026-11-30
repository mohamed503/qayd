-- ==============================================================================
-- مشروعي من بيتي — Migration 002: Row Level Security (RLS) & Server RPCs
-- يضمن عزلاً تاماً بين بيانات كل مستخدم، ويمنع أي وصول غير مصرح به للوحة الإدارة
-- ==============================================================================

-- دالة مساعدة للتحقق من ملكية أو عضوية المستخدم في المشروع
CREATE OR REPLACE FUNCTION public.is_project_member(p_project_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.projects p
    WHERE p.id = p_project_id AND p.owner_id = auth.uid()
  ) OR EXISTS (
    SELECT 1 FROM public.project_members pm
    WHERE pm.project_id = p_project_id AND pm.user_id = auth.uid()
  );
$$;

-- دالة التحقق من صلاحية مدير المنصة (على الخادم فقط)
CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.platform_admins pa
    WHERE pa.user_id = auth.uid()
  );
$$;

-- دالة التحقق من صلاحية اشتراك المشروع على الخادم
CREATE OR REPLACE FUNCTION public.has_active_subscription(p_project_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.subscriptions s
    WHERE s.project_id = p_project_id
      AND s.status = 'active'
      AND s.expires_at > NOW()
  );
$$;

-- تفعيل RLS على جميع الجداول
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscription_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_recipes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- سياسات جدول المشاريع (كل مستخدم يرى ويدير مشروعه فقط)
CREATE POLICY "projects_select_own" ON public.projects
  FOR SELECT USING (owner_id = auth.uid() OR public.is_project_member(id) OR public.is_platform_admin());

CREATE POLICY "projects_insert_own" ON public.projects
  FOR INSERT WITH CHECK (owner_id = auth.uid());

CREATE POLICY "projects_update_own" ON public.projects
  FOR UPDATE USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());

CREATE POLICY "projects_delete_own" ON public.projects
  FOR DELETE USING (owner_id = auth.uid());

-- سياسة المتجر العام (قراءة عامة محدودة فقط لبيانات المتجر والمنتجات النشطة عبر Slug)
CREATE POLICY "products_public_storefront_read" ON public.products
  FOR SELECT USING (is_active = TRUE);

-- سياسات عزل جميع جداول الأعمال حسب project_id
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'suppliers', 'inventory_items', 'products', 'product_recipes',
    'customers', 'orders', 'order_items', 'inventory_movements',
    'invoices', 'payments', 'financial_ledger', 'marketing_campaigns'
  ]
  LOOP
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (public.is_project_member(project_id)) WITH CHECK (public.is_project_member(project_id));',
      tbl || '_tenant_isolation', tbl
    );
  END LOOP;
END $$;

-- سياسات الاشتراكات: المستخدم يقرأ اشتراك مشروعه فقط، ولا يعدّله؛ التعديل لمديري المنصة فقط
CREATE POLICY "subscriptions_read_own" ON public.subscriptions
  FOR SELECT USING (public.is_project_member(project_id) OR public.is_platform_admin());

CREATE POLICY "subscriptions_admin_write" ON public.subscriptions
  FOR ALL USING (public.is_platform_admin()) WITH CHECK (public.is_platform_admin());

CREATE POLICY "sub_payments_admin_only" ON public.subscription_payments
  FOR ALL USING (public.is_platform_admin()) WITH CHECK (public.is_platform_admin());

-- سياسات جدول مديري المنصة
CREATE POLICY "platform_admins_self_read" ON public.platform_admins
  FOR SELECT USING (user_id = auth.uid() OR public.is_platform_admin());

-- سياسات سجل التدقيق (قراءة فقط لمالك المشروع أو المدير، وإضافة بدون حذف/تعديل)
CREATE POLICY "audit_logs_read" ON public.audit_logs
  FOR SELECT USING (public.is_project_member(project_id) OR public.is_platform_admin());

CREATE POLICY "audit_logs_insert" ON public.audit_logs
  FOR INSERT WITH CHECK (public.is_project_member(project_id) OR public.is_platform_admin());
