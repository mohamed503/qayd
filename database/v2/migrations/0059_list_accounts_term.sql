-- شاشة دليل الحسابات (R6-1 T7): قائمة الحسابات تُرجع المدة (متداول/غير متداول) كي تُعرض شارتها في الشجرة.
-- العمود يُضاف آخراً فلا يتغيّر ترتيب ما قبله؛ تغيير شكل الإرجاع يحتاج DROP ثم CREATE ثم المنح من جديد.
SET LOCAL ROLE qayd_owner;

DROP FUNCTION app.list_accounts(uuid);

CREATE FUNCTION app.list_accounts(p_after uuid)
RETURNS TABLE (id uuid, code text, name text, type text, parent_id uuid, is_posting boolean, control_kind text, currency text, status text, version integer, term text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  IF NOT (app_private.can('coa.manage') OR app_private.can('accounting.rules.manage')) THEN
    PERFORM app_private.require_any('reports.finance');
  END IF;
  RETURN QUERY SELECT x.id, x.code, x.name, x.type, x.parent_id, x.is_posting, x.control_kind, x.currency, x.status, x.version, x.term FROM app.accounts x
  WHERE x.company_id = app.company_id() AND (p_after IS NULL OR x.id > p_after) ORDER BY x.id LIMIT 101;
END $$;

GRANT EXECUTE ON FUNCTION app.list_accounts(uuid) TO qayd_app;
