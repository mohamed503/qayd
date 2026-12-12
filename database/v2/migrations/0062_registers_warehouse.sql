-- R6-1 T7: صفحة الفروع تعرض مخزن كل نقطة بيع، فـ /registers يُرجع warehouse_id (المخزن الافتراضي) آخر عمود.
-- نفس جسم 0058 بلا تغيير في الصلاحيات أو النطاق.
SET LOCAL ROLE qayd_owner;
DROP FUNCTION app.list_registers(uuid);
CREATE FUNCTION app.list_registers(p_after uuid) RETURNS TABLE (id uuid, code text, name text, branch_id uuid, status text, version integer, warehouse_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  x record;
  v_company uuid := app.company_id();
  v_view text;
  v_manage text;
  v_regs uuid[] := '{}';
  v_branches uuid[] := '{}';
BEGIN
  SELECT * INTO x FROM app_private.current_ctx();
  SELECT s.reason INTO v_view FROM app_private.scope_of(x.company, x.usr, x.session, 'pos.view', NULL) s;
  SELECT s.reason INTO v_manage FROM app_private.scope_of(x.company, x.usr, x.session, 'registers.manage', NULL) s;
  IF v_manage IS NOT NULL OR x.company IS NULL THEN
    PERFORM app_private.require_any('pos.view');
  END IF;
  IF (v_view IS NULL AND app_private.scope_is_all('pos.view')) OR (v_manage IS NULL AND app_private.scope_is_all('registers.manage')) THEN
    RETURN QUERY SELECT r.id, r.code, r.name, r.branch_id, r.status, r.version, r.default_warehouse_id FROM app.pos_registers r
    WHERE r.company_id = v_company AND (p_after IS NULL OR r.id > p_after) ORDER BY r.id LIMIT 101;
  ELSE
    IF v_view IS NULL THEN v_regs := app_private.scope_registers('pos.view'); END IF;
    IF v_manage IS NULL THEN v_branches := app_private.scope_branches('registers.manage'); END IF;
    RETURN QUERY SELECT r.id, r.code, r.name, r.branch_id, r.status, r.version, r.default_warehouse_id FROM app.pos_registers r
    WHERE r.company_id = v_company AND (r.id = ANY (v_regs) OR r.branch_id = ANY (v_branches)) AND (p_after IS NULL OR r.id > p_after) ORDER BY r.id LIMIT 101;
  END IF;
END $$;
GRANT EXECUTE ON FUNCTION app.list_registers(uuid) TO qayd_app;
