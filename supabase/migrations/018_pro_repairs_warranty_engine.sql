-- ============================================================================
-- Migration 018: محرك الصيانة والضمان الاحترافي Pro (Pro Repairs & Warranty)
-- ============================================================================
-- النطاق:
--   1. جدول تذاكر الصيانة والضمان (public.repair_tickets)
--   2. جدول قطع الغيار المستخدمة في كل تذكرة (public.repair_ticket_parts)
--   3. فهارس Tier S للبحث بالحالة والسيريال/IMEI ورقم التذكرة
--   4. سياسات عزل RLS باستخدام InitPlan: (SELECT auth.uid())
--   5. دالة الحفظ الذري save_tenant_repairs_atomic (service_role فقط + advisory lock)
-- لا يمس أي ملف Migration سابق (001–017).
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.repair_tickets (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  ticket_no TEXT NOT NULL DEFAULT '',
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL DEFAULT '',
  device_type TEXT NOT NULL DEFAULT '',
  device_brand_model TEXT NOT NULL DEFAULT '',
  serial_or_imei TEXT NOT NULL DEFAULT '',
  fault_description TEXT NOT NULL DEFAULT '',
  diagnosis_notes TEXT NOT NULL DEFAULT '',
  technician_id UUID NULL,
  technician_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'received'
    CHECK (status IN ('received', 'diagnosing', 'awaiting_approval', 'repairing', 'ready', 'delivered', 'cancelled', 'warranty_return')),
  inspection_fee_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (inspection_fee_lyd >= 0),
  labor_fee_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (labor_fee_lyd >= 0),
  parts_sale_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (parts_sale_lyd >= 0),
  parts_cost_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (parts_cost_lyd >= 0),
  total_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (total_lyd >= 0),
  net_profit_lyd NUMERIC(12,3) NOT NULL DEFAULT 0,
  deposit_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (deposit_lyd >= 0),
  paid_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (paid_lyd >= 0),
  payment_method TEXT NOT NULL DEFAULT 'cash',
  parts_deducted BOOLEAN NOT NULL DEFAULT false,
  warranty_days INTEGER NOT NULL DEFAULT 30 CHECK (warranty_days BETWEEN 0 AND 1095),
  delivered_at TIMESTAMPTZ NULL,
  warranty_expires_at TIMESTAMPTZ NULL,
  linked_invoice_id UUID NULL,
  parent_ticket_id UUID NULL REFERENCES public.repair_tickets(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.repair_ticket_parts (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  ticket_id UUID NOT NULL REFERENCES public.repair_tickets(id) ON DELETE CASCADE,
  inventory_item_id UUID NULL,
  name TEXT NOT NULL,
  qty NUMERIC(12,3) NOT NULL CHECK (qty > 0),
  unit_cost_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (unit_cost_lyd >= 0),
  unit_price_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (unit_price_lyd >= 0),
  line_cost_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (line_cost_lyd >= 0),
  line_total_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (line_total_lyd >= 0)
);

-- فهارس Tier S خفيفة وموجهة للبحث بالحالة والسيريال/IMEI ورقم التذكرة
CREATE INDEX IF NOT EXISTS idx_repair_tickets_project_status
  ON public.repair_tickets (project_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_repair_tickets_project_serial
  ON public.repair_tickets (project_id, lower(serial_or_imei))
  WHERE serial_or_imei <> '';

CREATE INDEX IF NOT EXISTS idx_repair_tickets_project_ticket_no
  ON public.repair_tickets (project_id, lower(ticket_no));

CREATE INDEX IF NOT EXISTS idx_repair_parts_ticket
  ON public.repair_ticket_parts (project_id, ticket_id);

-- تفعيل RLS الصارم على الجدولين (InitPlan: (SELECT auth.uid()))
ALTER TABLE public.repair_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repair_ticket_parts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS repair_tickets_tenant_isolation ON public.repair_tickets;
CREATE POLICY repair_tickets_tenant_isolation ON public.repair_tickets
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = repair_tickets.project_id
        AND p.owner_id = (SELECT auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = repair_tickets.project_id
        AND p.owner_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS repair_ticket_parts_tenant_isolation ON public.repair_ticket_parts;
CREATE POLICY repair_ticket_parts_tenant_isolation ON public.repair_ticket_parts
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = repair_ticket_parts.project_id
        AND p.owner_id = (SELECT auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = repair_ticket_parts.project_id
        AND p.owner_id = (SELECT auth.uid())
    )
  );

-- دالة الحفظ الذري لمحرك الصيانة والضمان (service_role فقط + قفل معاملاتي + عزل المستأجرين)
CREATE OR REPLACE FUNCTION public.save_tenant_repairs_atomic(
  p_project_id UUID,
  p_tickets JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_t JSONB;
  v_p JSONB;
  v_ticket_ids UUID[] := ARRAY[]::UUID[];
  v_saved INTEGER := 0;
BEGIN
  IF p_project_id IS NULL THEN
    RAISE EXCEPTION 'TENANT_ISOLATION_VIOLATION: project_id is required';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.projects WHERE id = p_project_id) THEN
    RAISE EXCEPTION 'TENANT_ISOLATION_VIOLATION: project not found';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('repairs:' || p_project_id::text));

  IF p_tickets IS NOT NULL AND jsonb_typeof(p_tickets) = 'array' THEN
    FOR v_t IN SELECT * FROM jsonb_array_elements(p_tickets) LOOP
      IF (v_t->>'projectId') IS NOT NULL AND (v_t->>'projectId')::uuid <> p_project_id THEN
        RAISE EXCEPTION 'TENANT_ISOLATION_VIOLATION: repair ticket belongs to another project';
      END IF;

      v_ticket_ids := array_append(v_ticket_ids, (v_t->>'id')::uuid);

      INSERT INTO public.repair_tickets (
        id, project_id, ticket_no, customer_name, customer_phone,
        device_type, device_brand_model, serial_or_imei,
        fault_description, diagnosis_notes, technician_id, technician_name,
        status, inspection_fee_lyd, labor_fee_lyd, parts_sale_lyd, parts_cost_lyd,
        total_lyd, net_profit_lyd, deposit_lyd, paid_lyd, payment_method,
        parts_deducted, warranty_days, delivered_at, warranty_expires_at,
        linked_invoice_id, parent_ticket_id, created_at, updated_at
      ) VALUES (
        (v_t->>'id')::uuid,
        p_project_id,
        COALESCE(v_t->>'ticketNo', ''),
        COALESCE(v_t->>'customerName', 'عميل'),
        COALESCE(v_t->>'customerPhone', ''),
        COALESCE(v_t->>'deviceType', ''),
        COALESCE(v_t->>'deviceBrandModel', ''),
        COALESCE(v_t->>'serialOrImei', ''),
        COALESCE(v_t->>'faultDescription', ''),
        COALESCE(v_t->>'diagnosisNotes', ''),
        NULLIF(v_t->>'technicianId', '')::uuid,
        COALESCE(v_t->>'technicianName', ''),
        COALESCE(NULLIF(v_t->>'status', ''), 'received'),
        GREATEST(0, COALESCE((v_t->>'inspectionFee')::numeric, 0)),
        GREATEST(0, COALESCE((v_t->>'laborFee')::numeric, 0)),
        GREATEST(0, COALESCE((v_t->>'partsSaleTotal')::numeric, 0)),
        GREATEST(0, COALESCE((v_t->>'partsCostTotal')::numeric, 0)),
        GREATEST(0, COALESCE((v_t->>'total')::numeric, 0)),
        COALESCE((v_t->>'netProfit')::numeric, 0),
        GREATEST(0, COALESCE((v_t->>'deposit')::numeric, 0)),
        GREATEST(0, COALESCE((v_t->>'paidAmount')::numeric, 0)),
        COALESCE(NULLIF(v_t->>'paymentMethod', ''), 'cash'),
        COALESCE((v_t->>'partsDeducted')::boolean, false),
        LEAST(1095, GREATEST(0, COALESCE((v_t->>'warrantyDays')::integer, 30))),
        NULLIF(v_t->>'deliveredAt', '')::timestamptz,
        NULLIF(v_t->>'warrantyExpiresAt', '')::timestamptz,
        NULLIF(v_t->>'linkedInvoiceId', '')::uuid,
        NULLIF(v_t->>'parentTicketId', '')::uuid,
        COALESCE(NULLIF(v_t->>'createdAt', '')::timestamptz, now()),
        COALESCE(NULLIF(v_t->>'updatedAt', '')::timestamptz, now())
      )
      ON CONFLICT (id) DO UPDATE SET
        ticket_no = EXCLUDED.ticket_no,
        customer_name = EXCLUDED.customer_name,
        customer_phone = EXCLUDED.customer_phone,
        device_type = EXCLUDED.device_type,
        device_brand_model = EXCLUDED.device_brand_model,
        serial_or_imei = EXCLUDED.serial_or_imei,
        fault_description = EXCLUDED.fault_description,
        diagnosis_notes = EXCLUDED.diagnosis_notes,
        technician_id = EXCLUDED.technician_id,
        technician_name = EXCLUDED.technician_name,
        status = EXCLUDED.status,
        inspection_fee_lyd = EXCLUDED.inspection_fee_lyd,
        labor_fee_lyd = EXCLUDED.labor_fee_lyd,
        parts_sale_lyd = EXCLUDED.parts_sale_lyd,
        parts_cost_lyd = EXCLUDED.parts_cost_lyd,
        total_lyd = EXCLUDED.total_lyd,
        net_profit_lyd = EXCLUDED.net_profit_lyd,
        deposit_lyd = EXCLUDED.deposit_lyd,
        paid_lyd = EXCLUDED.paid_lyd,
        payment_method = EXCLUDED.payment_method,
        parts_deducted = EXCLUDED.parts_deducted,
        warranty_days = EXCLUDED.warranty_days,
        delivered_at = EXCLUDED.delivered_at,
        warranty_expires_at = EXCLUDED.warranty_expires_at,
        linked_invoice_id = EXCLUDED.linked_invoice_id,
        parent_ticket_id = EXCLUDED.parent_ticket_id,
        updated_at = now()
      WHERE public.repair_tickets.project_id = p_project_id;

      DELETE FROM public.repair_ticket_parts
      WHERE project_id = p_project_id AND ticket_id = (v_t->>'id')::uuid;

      IF jsonb_typeof(v_t->'parts') = 'array' THEN
        FOR v_p IN SELECT * FROM jsonb_array_elements(v_t->'parts') LOOP
          INSERT INTO public.repair_ticket_parts (
            id, project_id, ticket_id, inventory_item_id, name,
            qty, unit_cost_lyd, unit_price_lyd, line_cost_lyd, line_total_lyd
          ) VALUES (
            COALESCE(NULLIF(v_p->>'id', '')::uuid, gen_random_uuid()),
            p_project_id,
            (v_t->>'id')::uuid,
            NULLIF(v_p->>'inventoryItemId', '')::uuid,
            COALESCE(v_p->>'name', 'قطعة غيار'),
            GREATEST(0.001, COALESCE((v_p->>'qty')::numeric, 1)),
            GREATEST(0, COALESCE((v_p->>'unitCost')::numeric, 0)),
            GREATEST(0, COALESCE((v_p->>'unitPrice')::numeric, 0)),
            GREATEST(0, COALESCE((v_p->>'lineCost')::numeric, 0)),
            GREATEST(0, COALESCE((v_p->>'lineTotal')::numeric, 0))
          );
        END LOOP;
      END IF;

      v_saved := v_saved + 1;
    END LOOP;

    DELETE FROM public.repair_tickets
    WHERE project_id = p_project_id
      AND NOT (id = ANY(v_ticket_ids));
  END IF;

  RETURN jsonb_build_object('ok', true, 'savedTickets', v_saved);
END;
$$;

REVOKE ALL ON FUNCTION public.save_tenant_repairs_atomic(UUID, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_tenant_repairs_atomic(UUID, JSONB) TO service_role;
