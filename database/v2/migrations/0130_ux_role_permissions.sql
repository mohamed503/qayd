-- الترحيل 0130: إصلاح صلاحيات مسوّي التوصيل (courier_settler) وقراءة الخزائن للتوريد والتسوية (P0 UX).
-- 1. منح قالب مسوّي التوصيل صلاحيات التوريد والتسوية (نطاق branch، متطابق مع قيود الدور).
-- 2. السماح لقارئ/مسوّي التوريد بقراءة قائمة الخزائن لاختيار الخزينة المستلمة، مع إخفاء الرصيد لمن لا يملك صلاحية مالية.
SET LOCAL ROLE qayd_owner;

ALTER TABLE app.role_permissions NO FORCE ROW LEVEL SECURITY;
INSERT INTO app.role_permissions (role_id, permission_key)
SELECT '00000000-0000-7000-9000-000000000008'::uuid, k
FROM unnest(ARRAY['courier.remittance.record', 'courier.remittance.settle', 'courier.remittance.resolve']) AS k
WHERE NOT EXISTS (
  SELECT 1 FROM app.role_permissions x
  WHERE x.role_id = '00000000-0000-7000-9000-000000000008'::uuid AND x.permission_key = k
);
ALTER TABLE app.role_permissions FORCE ROW LEVEL SECURITY;

-- قائمة الخزائن تُقرأ أيضاً بصلاحيات التوريد والتسوية لاختيار الخزينة المستلمة في #/sales/remittances؛
-- الرصيد (balance) يُحسب ويُعاد فقط لمن يملك صلاحية مالية (reports.finance / treasury.count / bank.reconcile).
CREATE OR REPLACE FUNCTION app.list_treasuries(p_after uuid)
RETURNS TABLE (id uuid, kind text, name text, branch_id uuid, register_id uuid, account_id uuid, currency text, status text, balance numeric(18,3), version integer, code text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  c uuid := app.company_id();
  s record;
BEGIN
  PERFORM app_private.require_member();
  SELECT * INTO s FROM app_private.read_scope('{reports.finance,treasury.count,bank.reconcile,courier.remittance.record,courier.remittance.settle,courier.remittance.resolve,logistics.settle}');
  RETURN QUERY
  SELECT t.id, t.kind, t.name, t.branch_id, t.register_id, t.account_id, t.currency, t.status,
    CASE WHEN app_private.can('reports.finance', t.branch_id)
           OR app_private.can('treasury.count', t.branch_id)
           OR app_private.can('bank.reconcile', t.branch_id)
      THEN (SELECT coalesce(sum(l.amount_tx), 0)::numeric(18,3) FROM app.journal_lines l
            WHERE l.company_id = c AND l.treasury_id = t.id AND l.account_id = t.account_id AND l.currency = t.currency AND l.book = 'main')
      ELSE NULL::numeric(18,3)
    END,
    t.version, t.code
  FROM app.treasuries t
  WHERE t.company_id = c AND (s.is_all OR t.branch_id = ANY (s.branches)) AND (p_after IS NULL OR t.id > p_after)
  ORDER BY t.id
  LIMIT 101;
END $$;
