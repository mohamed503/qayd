-- ============================================================================
-- Migration 017: محرك المواعيد والخدمات الاحترافي Pro (Pro Appointments Engine)
-- ============================================================================
-- النطاق:
--   1. جدول إعدادات المواعيد وساعات العمل (public.appointment_settings)
--   2. جدول المواعيد (public.appointments) بقيود سلامة مالية وزمنية صارمة
--   3. فهارس Tier S (فهارس مركّبة وجزئية خفيفة دون تضخم)
--   4. سياسات عزل RLS باستخدام InitPlan: (SELECT auth.uid())
--   5. دالة الحفظ الذري save_tenant_appointments_atomic (service_role فقط + advisory lock)
-- لا يمس أي ملف Migration سابق (001–016).
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.appointment_settings (
  project_id UUID PRIMARY KEY REFERENCES public.projects(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT true,
  public_booking_enabled BOOLEAN NOT NULL DEFAULT true,
  timezone TEXT NOT NULL DEFAULT 'Africa/Tripoli',
  slot_step_minutes INTEGER NOT NULL DEFAULT 30 CHECK (slot_step_minutes BETWEEN 5 AND 240),
  default_duration_minutes INTEGER NOT NULL DEFAULT 60 CHECK (default_duration_minutes BETWEEN 5 AND 1440),
  buffer_minutes INTEGER NOT NULL DEFAULT 15 CHECK (buffer_minutes BETWEEN 0 AND 240),
  min_advance_minutes INTEGER NOT NULL DEFAULT 60 CHECK (min_advance_minutes BETWEEN 0 AND 43200),
  max_advance_days INTEGER NOT NULL DEFAULT 60 CHECK (max_advance_days BETWEEN 1 AND 365),
  working_days_json JSONB NOT NULL DEFAULT '[0,1,2,3,4,6]'::jsonb,
  working_hours_json JSONB NOT NULL DEFAULT '{"start":"09:00","end":"20:00"}'::jsonb,
  blocked_dates_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  require_deposit BOOLEAN NOT NULL DEFAULT false,
  default_deposit_percent NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (default_deposit_percent BETWEEN 0 AND 100),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.appointments (
  id UUID PRIMARY KEY,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  appointment_no TEXT NOT NULL DEFAULT '',
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL DEFAULT '',
  service_id UUID NULL,
  service_name TEXT NOT NULL DEFAULT '',
  staff_id UUID NULL,
  staff_name TEXT NOT NULL DEFAULT '',
  start_at TIMESTAMPTZ NOT NULL,
  end_at TIMESTAMPTZ NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 60 CHECK (duration_minutes BETWEEN 5 AND 1440),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'confirmed', 'in_progress', 'completed', 'cancelled', 'no_show')),
  price_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (price_lyd >= 0),
  deposit_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (deposit_lyd >= 0 AND deposit_lyd <= price_lyd),
  paid_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (paid_lyd >= 0),
  refunded_deposit_lyd NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (refunded_deposit_lyd >= 0),
  payment_method TEXT NOT NULL DEFAULT 'cash',
  source TEXT NOT NULL DEFAULT 'merchant' CHECK (source IN ('merchant', 'storefront')),
  linked_invoice_id UUID NULL,
  notes TEXT NOT NULL DEFAULT '',
  reminder_sent_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_at > start_at)
);

-- فهارس Tier S خفيفة وموجهة للاستعلامات اليومية وفحص التضارب
CREATE INDEX IF NOT EXISTS idx_appointments_project_start
  ON public.appointments (project_id, start_at);

CREATE INDEX IF NOT EXISTS idx_appointments_project_staff_window
  ON public.appointments (project_id, staff_id, start_at, end_at)
  WHERE status IN ('pending', 'confirmed', 'in_progress');

CREATE INDEX IF NOT EXISTS idx_appointments_project_status
  ON public.appointments (project_id, status);

-- تفعيل RLS الصارم على الجدولين (InitPlan: (SELECT auth.uid()))
ALTER TABLE public.appointment_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS appointment_settings_tenant_isolation ON public.appointment_settings;
CREATE POLICY appointment_settings_tenant_isolation ON public.appointment_settings
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = appointment_settings.project_id
        AND p.owner_id = (SELECT auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = appointment_settings.project_id
        AND p.owner_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS appointments_tenant_isolation ON public.appointments;
CREATE POLICY appointments_tenant_isolation ON public.appointments
  FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = appointments.project_id
        AND p.owner_id = (SELECT auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.projects p
      WHERE p.id = appointments.project_id
        AND p.owner_id = (SELECT auth.uid())
    )
  );

-- دالة الحفظ الذري لمحرك المواعيد (service_role فقط + قفل معاملاتي + حارس عزل المستأجرين)
CREATE OR REPLACE FUNCTION public.save_tenant_appointments_atomic(
  p_project_id UUID,
  p_settings JSONB DEFAULT '{}'::jsonb,
  p_appointments JSONB DEFAULT '[]'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item JSONB;
  v_saved_count INTEGER := 0;
  v_ids UUID[] := ARRAY[]::UUID[];
BEGIN
  IF p_project_id IS NULL THEN
    RAISE EXCEPTION 'TENANT_ISOLATION_VIOLATION: project_id is required';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.projects WHERE id = p_project_id) THEN
    RAISE EXCEPTION 'TENANT_ISOLATION_VIOLATION: project not found';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('appointments:' || p_project_id::text));

  IF p_settings IS NOT NULL AND jsonb_typeof(p_settings) = 'object' THEN
    INSERT INTO public.appointment_settings (
      project_id, enabled, public_booking_enabled, timezone,
      slot_step_minutes, default_duration_minutes, buffer_minutes,
      min_advance_minutes, max_advance_days,
      working_days_json, working_hours_json, blocked_dates_json,
      require_deposit, default_deposit_percent, updated_at
    ) VALUES (
      p_project_id,
      COALESCE((p_settings->>'enabled')::boolean, true),
      COALESCE((p_settings->>'publicBookingEnabled')::boolean, true),
      COALESCE(NULLIF(p_settings->>'timezone', ''), 'Africa/Tripoli'),
      LEAST(240, GREATEST(5, COALESCE((p_settings->>'slotStepMinutes')::integer, 30))),
      LEAST(1440, GREATEST(5, COALESCE((p_settings->>'defaultDurationMinutes')::integer, 60))),
      LEAST(240, GREATEST(0, COALESCE((p_settings->>'bufferMinutes')::integer, 15))),
      LEAST(43200, GREATEST(0, COALESCE((p_settings->>'minAdvanceMinutes')::integer, 60))),
      LEAST(365, GREATEST(1, COALESCE((p_settings->>'maxAdvanceDays')::integer, 60))),
      COALESCE(p_settings->'workingDays', '[0,1,2,3,4,6]'::jsonb),
      COALESCE(p_settings->'workingHours', '{"start":"09:00","end":"20:00"}'::jsonb),
      COALESCE(p_settings->'blockedDates', '[]'::jsonb),
      COALESCE((p_settings->>'requireDeposit')::boolean, false),
      LEAST(100, GREATEST(0, COALESCE((p_settings->>'defaultDepositPercent')::numeric, 0))),
      now()
    )
    ON CONFLICT (project_id) DO UPDATE SET
      enabled = EXCLUDED.enabled,
      public_booking_enabled = EXCLUDED.public_booking_enabled,
      timezone = EXCLUDED.timezone,
      slot_step_minutes = EXCLUDED.slot_step_minutes,
      default_duration_minutes = EXCLUDED.default_duration_minutes,
      buffer_minutes = EXCLUDED.buffer_minutes,
      min_advance_minutes = EXCLUDED.min_advance_minutes,
      max_advance_days = EXCLUDED.max_advance_days,
      working_days_json = EXCLUDED.working_days_json,
      working_hours_json = EXCLUDED.working_hours_json,
      blocked_dates_json = EXCLUDED.blocked_dates_json,
      require_deposit = EXCLUDED.require_deposit,
      default_deposit_percent = EXCLUDED.default_deposit_percent,
      updated_at = now();
  END IF;

  IF p_appointments IS NOT NULL AND jsonb_typeof(p_appointments) = 'array' THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_appointments) LOOP
      IF (v_item->>'projectId') IS NOT NULL AND (v_item->>'projectId')::uuid <> p_project_id THEN
        RAISE EXCEPTION 'TENANT_ISOLATION_VIOLATION: appointment belongs to another project';
      END IF;

      v_ids := array_append(v_ids, (v_item->>'id')::uuid);

      INSERT INTO public.appointments (
        id, project_id, appointment_no, customer_name, customer_phone,
        service_id, service_name, staff_id, staff_name,
        start_at, end_at, duration_minutes, status,
        price_lyd, deposit_lyd, paid_lyd, refunded_deposit_lyd,
        payment_method, source, linked_invoice_id, notes,
        reminder_sent_at, created_at, updated_at
      ) VALUES (
        (v_item->>'id')::uuid,
        p_project_id,
        COALESCE(v_item->>'appointmentNo', ''),
        COALESCE(v_item->>'customerName', 'عميل'),
        COALESCE(v_item->>'customerPhone', ''),
        NULLIF(v_item->>'serviceId', '')::uuid,
        COALESCE(v_item->>'serviceName', ''),
        NULLIF(v_item->>'staffId', '')::uuid,
        COALESCE(v_item->>'staffName', ''),
        (v_item->>'startAt')::timestamptz,
        (v_item->>'endAt')::timestamptz,
        LEAST(1440, GREATEST(5, COALESCE((v_item->>'durationMinutes')::integer, 60))),
        COALESCE(NULLIF(v_item->>'status', ''), 'pending'),
        GREATEST(0, COALESCE((v_item->>'price')::numeric, 0)),
        GREATEST(0, COALESCE((v_item->>'deposit')::numeric, 0)),
        GREATEST(0, COALESCE((v_item->>'paidAmount')::numeric, 0)),
        GREATEST(0, COALESCE((v_item->>'refundedDeposit')::numeric, 0)),
        COALESCE(NULLIF(v_item->>'paymentMethod', ''), 'cash'),
        COALESCE(NULLIF(v_item->>'source', ''), 'merchant'),
        NULLIF(v_item->>'linkedInvoiceId', '')::uuid,
        COALESCE(v_item->>'notes', ''),
        NULLIF(v_item->>'reminderSentAt', '')::timestamptz,
        COALESCE(NULLIF(v_item->>'createdAt', '')::timestamptz, now()),
        COALESCE(NULLIF(v_item->>'updatedAt', '')::timestamptz, now())
      )
      ON CONFLICT (id) DO UPDATE SET
        appointment_no = EXCLUDED.appointment_no,
        customer_name = EXCLUDED.customer_name,
        customer_phone = EXCLUDED.customer_phone,
        service_id = EXCLUDED.service_id,
        service_name = EXCLUDED.service_name,
        staff_id = EXCLUDED.staff_id,
        staff_name = EXCLUDED.staff_name,
        start_at = EXCLUDED.start_at,
        end_at = EXCLUDED.end_at,
        duration_minutes = EXCLUDED.duration_minutes,
        status = EXCLUDED.status,
        price_lyd = EXCLUDED.price_lyd,
        deposit_lyd = EXCLUDED.deposit_lyd,
        paid_lyd = EXCLUDED.paid_lyd,
        refunded_deposit_lyd = EXCLUDED.refunded_deposit_lyd,
        payment_method = EXCLUDED.payment_method,
        source = EXCLUDED.source,
        linked_invoice_id = EXCLUDED.linked_invoice_id,
        notes = EXCLUDED.notes,
        reminder_sent_at = EXCLUDED.reminder_sent_at,
        updated_at = now()
      WHERE public.appointments.project_id = p_project_id;

      v_saved_count := v_saved_count + 1;
    END LOOP;

    DELETE FROM public.appointments
    WHERE project_id = p_project_id
      AND NOT (id = ANY(v_ids));
  END IF;

  RETURN jsonb_build_object('ok', true, 'savedAppointments', v_saved_count);
END;
$$;

REVOKE ALL ON FUNCTION public.save_tenant_appointments_atomic(UUID, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_tenant_appointments_atomic(UUID, JSONB, JSONB) TO service_role;
