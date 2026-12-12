-- R6-1 T7: صفحة «إعدادات الترقيم» (عرض فقط، حسب النموذج الموافَق عليه qayd-r6-1/numbering-settings.html).
-- list_numbering: عروض مستويات كل كيان في الشركة وأنواع المستندات باختصاراتها، في قائمة واحدة لأعضاء الشركة.
-- list_branches تُرجع اختصار الفرع doc_prefix (آخر عمود) لأمثلة أرقام المستندات.
SET LOCAL ROLE qayd_owner;

CREATE FUNCTION app.list_numbering(p_after uuid) RETURNS TABLE (kind text, key text, level smallint, width smallint, prefix text, name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
BEGIN
  PERFORM app_private.require_member(); -- p_after لشكل القائمة فقط: الصفوف قليلة وثابتة (كيانات × مستويات + أنواع المستندات)
  RETURN QUERY
    SELECT 'scheme'::text, s.entity, s.level, s.width, NULL::text, NULL::text FROM app.numbering_schemes s WHERE s.company_id = app.company_id()
    UNION ALL
    SELECT 'document'::text, d.doc_type, NULL::smallint, NULL::smallint, d.prefix, d.name FROM app.document_types d
    ORDER BY 1 DESC, 2, 3
    LIMIT 100;
END $$;
GRANT EXECUTE ON FUNCTION app.list_numbering(uuid) TO qayd_app;

DROP FUNCTION app.list_branches(uuid);
CREATE FUNCTION app.list_branches(p_after uuid) RETURNS TABLE (id uuid, code text, name text, status text, is_default boolean, version integer, doc_prefix text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, pg_temp AS $$
DECLARE
  v_company uuid := app.company_id();
  v_scope uuid[];
BEGIN
  PERFORM app_private.require_any('branches.view');
  IF app_private.scope_is_all('branches.view') THEN
    RETURN QUERY SELECT b.id, b.code, b.name, b.status, b.is_default, b.version, b.doc_prefix FROM app.branches b
    WHERE b.company_id = v_company AND (p_after IS NULL OR b.id > p_after) ORDER BY b.id LIMIT 101;
  ELSE
    v_scope := app_private.scope_branches('branches.view');
    RETURN QUERY SELECT b.id, b.code, b.name, b.status, b.is_default, b.version, b.doc_prefix FROM app.branches b
    WHERE b.company_id = v_company AND b.id = ANY (v_scope) AND (p_after IS NULL OR b.id > p_after) ORDER BY b.id LIMIT 101;
  END IF;
END $$;
GRANT EXECUTE ON FUNCTION app.list_branches(uuid) TO qayd_app;
