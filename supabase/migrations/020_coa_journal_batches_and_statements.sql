-- ==============================================================================
-- Migration 020 (v2.7): COA with System Account Mapping + Seed + Validation,
--                       Journal Batches (Header+Line Guard & Concurrency),
--                       Supplier Returns (3-col FK) & Advances
-- Proposed Reference SQL (NOT EXECUTED) — Design-level Idempotent
-- ==============================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS public.chart_of_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  code TEXT NOT NULL CHECK (code ~ '^[0-9]{4,8}$'),
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL DEFAULT '',
  account_type TEXT NOT NULL CHECK (account_type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
  parent_code TEXT,
  system_role TEXT CHECK (system_role IS NULL OR system_role IN (
    'cash_main','bank_main','ar_customers','courier_clearing','inventory_asset',
    'ap_suppliers','sales_revenue','inventory_overage','cogs_expense','inventory_shrinkage'
  )),
  is_posting BOOLEAN NOT NULL DEFAULT TRUE,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_coa_project_code UNIQUE (project_id, code),
  CONSTRAINT chk_coa_not_self_parent CHECK (parent_code IS NULL OR parent_code <> code),
  CONSTRAINT fk_coa_parent_same_project FOREIGN KEY (project_id, parent_code)
    REFERENCES public.chart_of_accounts(project_id, code) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_coa_project_system_role
  ON public.chart_of_accounts (project_id, system_role)
  WHERE system_role IS NOT NULL;

CREATE OR REPLACE FUNCTION public.coa_prevent_cycle_and_corruption()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_curr TEXT; v_depth INTEGER := 0;
BEGIN
  IF NEW.parent_code IS NULL THEN RETURN NEW; END IF;
  v_curr := NEW.parent_code;
  WHILE v_curr IS NOT NULL LOOP
    IF v_curr = NEW.code THEN RAISE EXCEPTION 'COA_CYCLE_DETECTED'; END IF;
    v_depth := v_depth + 1;
    IF v_depth > 32 THEN RAISE EXCEPTION 'COA_MAX_DEPTH_EXCEEDED'; END IF;
    SELECT parent_code INTO v_curr FROM public.chart_of_accounts WHERE project_id = NEW.project_id AND code = v_curr;
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.coa_prevent_cycle_and_corruption() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_coa_prevent_cycle ON public.chart_of_accounts;
CREATE TRIGGER trg_coa_prevent_cycle BEFORE INSERT OR UPDATE OF parent_code, code ON public.chart_of_accounts
  FOR EACH ROW EXECUTE FUNCTION public.coa_prevent_cycle_and_corruption();

-- دالة بذر حسابات النظام القياسية (Fail-Loud: لا تستخدم ON CONFLICT DO NOTHING الصامت؛ تنجح موثقة بـ 10 حسابات أو تفشل بخطأ واضح)
CREATE OR REPLACE FUNCTION public._seed_default_coa_internal(p_project_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_req RECORD;
  v_existing RECORD;
  v_code_holder RECORD;
  v_ready_count INTEGER := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.projects WHERE id = p_project_id) THEN
    RAISE EXCEPTION 'PROJECT_NOT_FOUND: %', p_project_id;
  END IF;

  FOR v_req IN SELECT * FROM (VALUES
    ('1110','الصندوق الرئيسي','Main Cash','asset','cash_main'),
    ('1120','الحساب البنكي','Main Bank','asset','bank_main'),
    ('1130','ذمم العملاء','Accounts Receivable','asset','ar_customers'),
    ('1140','تسوية شركات التوصيل','Courier Clearing','asset','courier_clearing'),
    ('1200','أصل المخزون','Inventory Asset','asset','inventory_asset'),
    ('2110','ذمم الموردين','Accounts Payable','liability','ap_suppliers'),
    ('4100','إيرادات المبيعات','Sales Revenue','revenue','sales_revenue'),
    ('4210','فائض الجرد المخزني','Inventory Overage','revenue','inventory_overage'),
    ('5110','تكلفة البضاعة المباعة','Cost of Goods Sold','expense','cogs_expense'),
    ('5120','عجز وتلف الجرد','Inventory Shrinkage','expense','inventory_shrinkage')
  ) AS s(code, name_ar, name_en, account_type, system_role)
  LOOP
    SELECT code, account_type, is_active, is_posting INTO v_existing
      FROM public.chart_of_accounts
     WHERE project_id = p_project_id AND system_role = v_req.system_role
     LIMIT 1;

    IF FOUND THEN
      IF v_existing.account_type <> v_req.account_type OR v_existing.is_active IS DISTINCT FROM TRUE OR v_existing.is_posting IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION 'COA_SEED_CONFLICT_EXISTING_ROLE: project=% role=% code=% type=% active=% posting=%',
          p_project_id, v_req.system_role, v_existing.code, v_existing.account_type, v_existing.is_active, v_existing.is_posting;
      END IF;
    ELSE
      SELECT id, system_role INTO v_code_holder
        FROM public.chart_of_accounts
       WHERE project_id = p_project_id AND code = v_req.code
       LIMIT 1;
      IF FOUND THEN
        RAISE EXCEPTION 'COA_SEED_CONFLICT_CODE_TAKEN: project=% code=% already exists (system_role=%) and blocks required role=%',
          p_project_id, v_req.code, COALESCE(v_code_holder.system_role, 'NULL'), v_req.system_role;
      END IF;
      INSERT INTO public.chart_of_accounts (project_id, code, name_ar, name_en, account_type, system_role, is_posting, is_system, is_active)
      VALUES (p_project_id, v_req.code, v_req.name_ar, v_req.name_en, v_req.account_type, v_req.system_role, TRUE, TRUE, TRUE);
    END IF;
  END LOOP;

  SELECT COUNT(*) INTO v_ready_count
    FROM public.chart_of_accounts
   WHERE project_id = p_project_id
     AND system_role IN ('cash_main','bank_main','ar_customers','courier_clearing','inventory_asset','ap_suppliers','sales_revenue','inventory_overage','cogs_expense','inventory_shrinkage')
     AND is_active = TRUE AND is_posting = TRUE;

  IF v_ready_count <> 10 THEN
    RAISE EXCEPTION 'COA_SEED_INCOMPLETE: project=% expected=10 got=%', p_project_id, v_ready_count;
  END IF;

  RETURN jsonb_build_object('ok', TRUE, 'project_id', p_project_id, 'verified_system_accounts', v_ready_count);
END;
$$;
REVOKE ALL ON FUNCTION public._seed_default_coa_internal(UUID) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.seed_default_coa_for_project(p_project_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  -- الوصول محصور بـ GRANT EXECUTE إلى service_role فقط؛ لا توجد دالة assertion خارجية غير معرّفة.
  RETURN public._seed_default_coa_internal(p_project_id);
END;
$$;
REVOKE ALL ON FUNCTION public.seed_default_coa_for_project(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.seed_default_coa_for_project(UUID) TO service_role;

-- بذر المشاريع القائمة بصرامة (أي تعارض في مشروع قائم يُوقف الترحيل فوراً برسالة دقيقة بدلاً من تجاهله)
DO $$
DECLARE v_pid UUID;
BEGIN
  FOR v_pid IN SELECT id FROM public.projects ORDER BY id ASC LOOP
    PERFORM public._seed_default_coa_internal(v_pid);
  END LOOP;
END $$;

-- دالة التحقق وجلب كود الحساب النظامي قبل أي قيد (تمنع القيد الجزئي عند نقص أو تعطيل الحساب)
CREATE OR REPLACE FUNCTION public._resolve_system_coa_account(
  p_project_id UUID,
  p_system_role TEXT,
  p_expected_type TEXT
)
RETURNS TEXT LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_acc RECORD;
BEGIN
  SELECT code, account_type, is_active, is_posting INTO v_acc
    FROM public.chart_of_accounts
   WHERE project_id = p_project_id AND system_role = p_system_role
   LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'COA_SYSTEM_ACCOUNT_MISSING: role=%', p_system_role; END IF;
  IF v_acc.is_active IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'COA_ACCOUNT_INACTIVE: role=% code=%', p_system_role, v_acc.code; END IF;
  IF v_acc.is_posting IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'COA_ACCOUNT_NON_POSTING: role=% code=%', p_system_role, v_acc.code; END IF;
  IF v_acc.account_type <> p_expected_type THEN RAISE EXCEPTION 'COA_ACCOUNT_TYPE_MISMATCH: role=% expected=% got=%', p_system_role, p_expected_type, v_acc.account_type; END IF;
  RETURN v_acc.code;
END;
$$;
REVOKE ALL ON FUNCTION public._resolve_system_coa_account(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._resolve_system_coa_account(UUID, TEXT, TEXT) TO service_role;

CREATE TABLE IF NOT EXISTS public.journal_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  entry_no TEXT NOT NULL DEFAULT '',
  entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
  source_type TEXT NOT NULL,
  source_id UUID,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'void')),
  reversal_of_batch_id UUID,
  reversed_by_batch_id UUID,
  idempotency_key TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  posted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_journal_batches_project_id_id UNIQUE (project_id, id),
  CONSTRAINT chk_jb_no_self_reversal CHECK (reversal_of_batch_id IS NULL OR reversal_of_batch_id <> id),
  CONSTRAINT fk_jb_reversal_parent FOREIGN KEY (project_id, reversal_of_batch_id) REFERENCES public.journal_batches(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_jb_reversed_by FOREIGN KEY (project_id, reversed_by_batch_id) REFERENCES public.journal_batches(project_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_jb_project_idem ON public.journal_batches (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';
CREATE UNIQUE INDEX IF NOT EXISTS uq_jb_single_reversal ON public.journal_batches (project_id, reversal_of_batch_id) WHERE reversal_of_batch_id IS NOT NULL;

-- قفل الصلاحيات الفعلية على journal_batches: لا UPDATE ولا DELETE لـ PUBLIC/anon/authenticated/service_role!
-- وINSERT مسموح لـ service_role فقط على الأعمدة غير الحالتية (دون status/posted_at/reversed_by_batch_id) فتبدأ كل دفعة draft حتماً
REVOKE ALL ON public.journal_batches FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.journal_batches TO authenticated, service_role;
GRANT INSERT (project_id, entry_no, entry_date, source_type, source_id, description, reversal_of_batch_id, idempotency_key, created_by)
  ON public.journal_batches TO service_role;

CREATE OR REPLACE FUNCTION public.guard_journal_batch_header()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.posted_at IS NOT NULL OR NEW.reversed_by_batch_id IS NOT NULL THEN
      RAISE EXCEPTION 'JOURNAL_BATCH_MUST_START_DRAFT';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('posted', 'void') THEN RAISE EXCEPTION 'JOURNAL_BATCH_IMMUTABLE_DELETE'; END IF;
    RETURN OLD;
  END IF;
  IF NEW.project_id IS DISTINCT FROM OLD.project_id THEN RAISE EXCEPTION 'JOURNAL_BATCH_PROJECT_IMMUTABLE'; END IF;
  IF OLD.status = 'void' THEN RAISE EXCEPTION 'JOURNAL_BATCH_VOID_IMMUTABLE'; END IF;
  IF OLD.status = 'draft' AND NEW.status = 'posted' THEN
    -- الانتقال draft -> posted محجوب بـ REVOKE UPDATE عن service_role وauthenticated؛ ولا يمر إلا من RPC مملوكة لمالك الجدول مع posted_at إلزامي
    IF NEW.posted_at IS NULL THEN RAISE EXCEPTION 'JOURNAL_BATCH_POSTED_AT_REQUIRED'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'void' THEN
    RAISE EXCEPTION 'JOURNAL_BATCH_DRAFT_CANNOT_VOID_DIRECTLY';
  END IF;
  IF OLD.status = 'posted' THEN
    IF NEW.status = 'void' AND NEW.reversed_by_batch_id IS NOT NULL AND OLD.reversed_by_batch_id IS NULL
       AND EXISTS (SELECT 1 FROM public.journal_batches r WHERE r.project_id = OLD.project_id AND r.id = NEW.reversed_by_batch_id AND r.reversal_of_batch_id = OLD.id AND r.status = 'posted')
       AND NEW.entry_date = OLD.entry_date AND NEW.source_type = OLD.source_type AND NEW.source_id IS NOT DISTINCT FROM OLD.source_id
    THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'JOURNAL_BATCH_POSTED_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.guard_journal_batch_header() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_guard_journal_batch_header ON public.journal_batches;
CREATE TRIGGER trg_guard_journal_batch_header BEFORE INSERT OR UPDATE OR DELETE ON public.journal_batches
  FOR EACH ROW EXECUTE FUNCTION public.guard_journal_batch_header();

ALTER TABLE public.financial_ledger
  ADD COLUMN IF NOT EXISTS journal_batch_id UUID,
  ADD COLUMN IF NOT EXISTS account_code TEXT,
  ADD COLUMN IF NOT EXISTS debit_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (debit_lyd >= 0),
  ADD COLUMN IF NOT EXISTS credit_lyd NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (credit_lyd >= 0);
-- financial_posting_status خاص بجلسة الجرد inventory_audit_sessions وليس بصف دفتر الأستاذ العام.
-- لا تضف عمود حالة عام إلى financial_ledger؛ حالة الترحيل المحاسبي الفعلية هي journal_batches.status.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_ledger_single_side_when_batched') THEN
    ALTER TABLE public.financial_ledger ADD CONSTRAINT chk_ledger_single_side_when_batched CHECK (
      journal_batch_id IS NULL OR (account_code IS NOT NULL AND ((debit_lyd > 0 AND credit_lyd = 0) OR (credit_lyd > 0 AND debit_lyd = 0)))
    );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_ledger_journal_batch') THEN
    ALTER TABLE public.financial_ledger ADD CONSTRAINT fk_ledger_journal_batch FOREIGN KEY (project_id, journal_batch_id) REFERENCES public.journal_batches(project_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_ledger_coa_account') THEN
    ALTER TABLE public.financial_ledger ADD CONSTRAINT fk_ledger_coa_account FOREIGN KEY (project_id, account_code) REFERENCES public.chart_of_accounts(project_id, code) ON DELETE RESTRICT;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.guard_posted_journal_immutable()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_status TEXT; v_is_posting BOOLEAN; v_is_active BOOLEAN;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.journal_batch_id IS NOT NULL THEN
    SELECT status INTO v_status FROM public.journal_batches WHERE project_id = OLD.project_id AND id = OLD.journal_batch_id FOR KEY SHARE;
    IF v_status IN ('posted', 'void') THEN RAISE EXCEPTION 'JOURNAL_LINE_IMMUTABLE'; END IF;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.journal_batch_id IS NOT NULL THEN
    SELECT status INTO v_status FROM public.journal_batches WHERE project_id = NEW.project_id AND id = NEW.journal_batch_id FOR KEY SHARE;
    IF v_status IN ('posted', 'void') THEN RAISE EXCEPTION 'JOURNAL_LINE_IMMUTABLE'; END IF;
    SELECT is_posting, is_active INTO v_is_posting, v_is_active FROM public.chart_of_accounts WHERE project_id = NEW.project_id AND code = NEW.account_code;
    IF v_is_posting IS DISTINCT FROM TRUE OR v_is_active IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'COA_NON_POSTING_OR_INACTIVE'; END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
REVOKE ALL ON FUNCTION public.guard_posted_journal_immutable() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_guard_posted_journal_immutable ON public.financial_ledger;
CREATE TRIGGER trg_guard_posted_journal_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.financial_ledger
  FOR EACH ROW EXECUTE FUNCTION public.guard_posted_journal_immutable();

CREATE OR REPLACE FUNCTION public.check_single_journal_batch_balanced(p_project_id UUID, p_batch_id UUID)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_status TEXT; v_dr NUMERIC(14,3); v_cr NUMERIC(14,3); v_cnt INTEGER;
BEGIN
  IF p_batch_id IS NULL THEN RETURN; END IF;
  SELECT status INTO v_status FROM public.journal_batches WHERE project_id = p_project_id AND id = p_batch_id;
  IF v_status IS NULL OR v_status <> 'posted' THEN RETURN; END IF;
  SELECT COALESCE(SUM(debit_lyd),0), COALESCE(SUM(credit_lyd),0), COUNT(*) INTO v_dr, v_cr, v_cnt
    FROM public.financial_ledger WHERE project_id = p_project_id AND journal_batch_id = p_batch_id;
  IF v_cnt < 2 OR v_dr <= 0 OR v_dr <> v_cr THEN RAISE EXCEPTION 'JOURNAL_BATCH_UNBALANCED'; END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.check_single_journal_batch_balanced(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.assert_journal_batch_balanced()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_TABLE_NAME = 'journal_batches' THEN
    PERFORM public.check_single_journal_batch_balanced(NEW.project_id, NEW.id);
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN PERFORM public.check_single_journal_batch_balanced(OLD.project_id, OLD.journal_batch_id);
  ELSIF TG_OP = 'INSERT' THEN PERFORM public.check_single_journal_batch_balanced(NEW.project_id, NEW.journal_batch_id);
  ELSE
    IF OLD.journal_batch_id IS NOT NULL THEN PERFORM public.check_single_journal_batch_balanced(OLD.project_id, OLD.journal_batch_id); END IF;
    IF NEW.journal_batch_id IS NOT NULL AND (NEW.journal_batch_id IS DISTINCT FROM OLD.journal_batch_id OR NEW.project_id IS DISTINCT FROM OLD.project_id) THEN
      PERFORM public.check_single_journal_batch_balanced(NEW.project_id, NEW.journal_batch_id);
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
REVOKE ALL ON FUNCTION public.assert_journal_batch_balanced() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_assert_jb_balanced_lines ON public.financial_ledger;
CREATE CONSTRAINT TRIGGER trg_assert_jb_balanced_lines AFTER INSERT OR UPDATE OR DELETE ON public.financial_ledger
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.assert_journal_batch_balanced();
DROP TRIGGER IF EXISTS trg_assert_jb_balanced_hdr ON public.journal_batches;
CREATE CONSTRAINT TRIGGER trg_assert_jb_balanced_hdr AFTER INSERT OR UPDATE OF status ON public.journal_batches
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.assert_journal_batch_balanced();

CREATE OR REPLACE FUNCTION public.post_journal_batch_atomic(p_project_id UUID, p_batch_id UUID, p_actor_user_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_batch RECORD;
BEGIN
  -- الوصول محصور بـ GRANT EXECUTE إلى service_role فقط؛ لا توجد دالة assertion خارجية غير معرّفة.
  IF NOT public._has_project_permission_for_user(p_project_id, 'journal.post', p_actor_user_id) THEN
    RAISE EXCEPTION 'FORBIDDEN_JOURNAL_POST';
  END IF;
  SELECT * INTO v_batch FROM public.journal_batches WHERE project_id = p_project_id AND id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'JOURNAL_BATCH_NOT_FOUND'; END IF;
  IF v_batch.status <> 'draft' THEN RAISE EXCEPTION 'JOURNAL_BATCH_NOT_DRAFT'; END IF;
  UPDATE public.journal_batches SET status = 'posted', posted_at = NOW() WHERE project_id = p_project_id AND id = p_batch_id;
  PERFORM public.check_single_journal_batch_balanced(p_project_id, p_batch_id);
  RETURN jsonb_build_object('ok', TRUE, 'batch_id', p_batch_id, 'status', 'posted');
END;
$$;
REVOKE ALL ON FUNCTION public.post_journal_batch_atomic(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.post_journal_batch_atomic(UUID, UUID, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.reverse_journal_batch_atomic(p_project_id UUID, p_batch_id UUID, p_actor_user_id UUID, p_reason TEXT)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_orig RECORD; v_rev_id UUID;
BEGIN
  -- الوصول محصور بـ GRANT EXECUTE إلى service_role فقط؛ لا توجد دالة assertion خارجية غير معرّفة.
  IF NOT public._has_project_permission_for_user(p_project_id, 'journal.reverse', p_actor_user_id) THEN
    RAISE EXCEPTION 'FORBIDDEN_JOURNAL_REVERSE';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN RAISE EXCEPTION 'REVERSAL_REASON_REQUIRED'; END IF;
  SELECT * INTO v_orig FROM public.journal_batches WHERE project_id = p_project_id AND id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'JOURNAL_BATCH_NOT_FOUND'; END IF;
  IF v_orig.status <> 'posted' THEN RAISE EXCEPTION 'JOURNAL_BATCH_NOT_POSTED'; END IF;
  IF v_orig.reversed_by_batch_id IS NOT NULL THEN RAISE EXCEPTION 'JOURNAL_BATCH_ALREADY_REVERSED'; END IF;

  INSERT INTO public.journal_batches (project_id, entry_date, source_type, source_id, description, status, reversal_of_batch_id, idempotency_key, created_by)
  VALUES (p_project_id, CURRENT_DATE, 'journal_reversal', v_orig.id, 'قيد عكسي: '||p_reason, 'draft', v_orig.id, 'rev:'||v_orig.id::text, p_actor_user_id)
  RETURNING id INTO v_rev_id;

  INSERT INTO public.financial_ledger (project_id, entry_type, category, title, amount_lyd, direction, reference_type, reference_id, entry_date, journal_batch_id, account_code, debit_lyd, credit_lyd)
  SELECT project_id, entry_type, category, 'عكس: '||title, amount_lyd, CASE WHEN direction='in' THEN 'out' ELSE 'in' END,
         'journal_reversal', v_orig.id, CURRENT_DATE, v_rev_id, account_code, credit_lyd, debit_lyd
    FROM public.financial_ledger WHERE project_id = p_project_id AND journal_batch_id = v_orig.id;

  UPDATE public.journal_batches SET status = 'posted', posted_at = NOW() WHERE project_id = p_project_id AND id = v_rev_id;
  -- يتحقق guard_journal_batch_header من وجود الدفعة العكسية المرحّلة فعلياً في قاعدة البيانات دون الاعتماد على GUC
  UPDATE public.journal_batches SET status = 'void', reversed_by_batch_id = v_rev_id WHERE project_id = p_project_id AND id = v_orig.id;
  RETURN jsonb_build_object('ok', TRUE, 'original_batch_id', v_orig.id, 'reversal_batch_id', v_rev_id);
END;
$$;
REVOKE ALL ON FUNCTION public.reverse_journal_batch_atomic(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reverse_journal_batch_atomic(UUID, UUID, UUID, TEXT) TO service_role;

CREATE TABLE IF NOT EXISTS public.supplier_returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL,
  purchase_invoice_id UUID,
  total_lyd NUMERIC(14,3) NOT NULL CHECK (total_lyd > 0),
  settlement_method TEXT NOT NULL CHECK (settlement_method IN ('ap_credit','cash_refund','bank_refund')),
  reason TEXT NOT NULL DEFAULT '',
  items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  journal_batch_id UUID,
  idempotency_key TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_sup_ret_supplier FOREIGN KEY (project_id, supplier_id) REFERENCES public.suppliers(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_sup_ret_invoice_same_supplier FOREIGN KEY (project_id, supplier_id, purchase_invoice_id) REFERENCES public.purchase_invoices(project_id, supplier_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_sup_ret_jb FOREIGN KEY (project_id, journal_batch_id) REFERENCES public.journal_batches(project_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sup_ret_proj_idem ON public.supplier_returns (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';

CREATE TABLE IF NOT EXISTS public.supplier_advances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  supplier_id UUID NOT NULL,
  amount_lyd NUMERIC(14,3) NOT NULL CHECK (amount_lyd > 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash','bank')),
  note TEXT NOT NULL DEFAULT '',
  journal_batch_id UUID,
  idempotency_key TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fk_sup_adv_supplier FOREIGN KEY (project_id, supplier_id) REFERENCES public.suppliers(project_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_sup_adv_jb FOREIGN KEY (project_id, journal_batch_id) REFERENCES public.journal_batches(project_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sup_adv_proj_idem ON public.supplier_advances (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';

ALTER TABLE public.chart_of_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_advances ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chart_of_accounts, public.supplier_returns, public.supplier_advances FROM PUBLIC, anon;

DROP POLICY IF EXISTS coa_select ON public.chart_of_accounts;
DROP POLICY IF EXISTS coa_insert ON public.chart_of_accounts;
DROP POLICY IF EXISTS coa_update ON public.chart_of_accounts;
DROP POLICY IF EXISTS coa_delete_deny ON public.chart_of_accounts;
CREATE POLICY coa_select ON public.chart_of_accounts FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'reports.finance'));
CREATE POLICY coa_insert ON public.chart_of_accounts FOR INSERT TO authenticated WITH CHECK (public.has_project_permission(project_id, 'coa.manage'));
CREATE POLICY coa_update ON public.chart_of_accounts FOR UPDATE TO authenticated USING (public.has_project_permission(project_id, 'coa.manage')) WITH CHECK (public.has_project_permission(project_id, 'coa.manage'));
CREATE POLICY coa_delete_deny ON public.chart_of_accounts FOR DELETE TO authenticated USING (FALSE);

DROP POLICY IF EXISTS jb_select ON public.journal_batches;
DROP POLICY IF EXISTS jb_insert_deny ON public.journal_batches;
DROP POLICY IF EXISTS jb_update_deny ON public.journal_batches;
DROP POLICY IF EXISTS jb_delete_deny ON public.journal_batches;
CREATE POLICY jb_select ON public.journal_batches FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'reports.finance'));
CREATE POLICY jb_insert_deny ON public.journal_batches FOR INSERT TO authenticated WITH CHECK (FALSE);
CREATE POLICY jb_update_deny ON public.journal_batches FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);
CREATE POLICY jb_delete_deny ON public.journal_batches FOR DELETE TO authenticated USING (FALSE);

DROP POLICY IF EXISTS sup_ret_select ON public.supplier_returns;
DROP POLICY IF EXISTS sup_ret_insert_deny ON public.supplier_returns;
DROP POLICY IF EXISTS sup_ret_update_deny ON public.supplier_returns;
DROP POLICY IF EXISTS sup_ret_delete_deny ON public.supplier_returns;
CREATE POLICY sup_ret_select ON public.supplier_returns FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'procurement.view'));
CREATE POLICY sup_ret_insert_deny ON public.supplier_returns FOR INSERT TO authenticated WITH CHECK (FALSE);
CREATE POLICY sup_ret_update_deny ON public.supplier_returns FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);
CREATE POLICY sup_ret_delete_deny ON public.supplier_returns FOR DELETE TO authenticated USING (FALSE);

DROP POLICY IF EXISTS sup_adv_select ON public.supplier_advances;
DROP POLICY IF EXISTS sup_adv_insert_deny ON public.supplier_advances;
DROP POLICY IF EXISTS sup_adv_update_deny ON public.supplier_advances;
DROP POLICY IF EXISTS sup_adv_delete_deny ON public.supplier_advances;
CREATE POLICY sup_adv_select ON public.supplier_advances FOR SELECT TO authenticated USING (public.has_project_permission(project_id, 'procurement.view'));
CREATE POLICY sup_adv_insert_deny ON public.supplier_advances FOR INSERT TO authenticated WITH CHECK (FALSE);
CREATE POLICY sup_adv_update_deny ON public.supplier_advances FOR UPDATE TO authenticated USING (FALSE) WITH CHECK (FALSE);
CREATE POLICY sup_adv_delete_deny ON public.supplier_advances FOR DELETE TO authenticated USING (FALSE);

COMMIT;
