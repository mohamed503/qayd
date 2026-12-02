// صلاحية ونطاق كل مسار شركة (R3-03 §8). مسار شركة بلا صف هنا لا يُسجَّل، ومفتاح غير مزروع يوقف الإقلاع.
// الفحص نفسه في دالة القاعدة؛ وP26 يثبت أن المعلن يُفحص فعلاً.
export const MEMBERSHIP = 'membership';

// permissions: أي واحد يكفي. scope: ما يُدخله الاستعلام.
export const COMPANY_READS = {
  '/api/v2/companies/{id}': { permissions: [MEMBERSHIP], scope: 'company', fn: 'app.read_company', page: 1 },
  '/api/v2/companies/{id}/my-permissions': { permissions: [MEMBERSHIP], scope: 'company', fn: 'app.read_my_permissions', page: 1 },
  '/api/v2/companies/{id}/branches': { permissions: ['branches.view'], scope: 'branch', fn: 'app.list_branches', page: 100 },
  '/api/v2/companies/{id}/warehouses': { permissions: ['inventory.view'], scope: 'warehouse', fn: 'app.list_warehouses', page: 100 },
  '/api/v2/companies/{id}/devices': { permissions: ['devices.approve'], scope: 'register', fn: 'app.list_devices', page: 100 },
  '/api/v2/companies/{id}/registers': { permissions: ['pos.view'], scope: 'register', fn: 'app.list_registers', page: 100 },
  '/api/v2/companies/{id}/activities': { permissions: ['catalog.view'], scope: 'any', fn: 'app.list_activities', page: 100 },
  '/api/v2/companies/{id}/members': { permissions: ['members.invite', 'members.suspend'], scope: 'grant', fn: 'app.list_members', page: 100 },
  '/api/v2/companies/{id}/members/{member}/grants': { permissions: ['members.invite', 'members.suspend'], scope: 'grant', fn: 'app.list_member_grants', page: 50, param: 'member' },
  '/api/v2/companies/{id}/roles': { permissions: ['roles.manage'], scope: 'any', fn: 'app.list_roles', page: 100 },
  '/api/v2/companies/{id}/audit': { permissions: ['audit.view'], scope: 'company', fn: 'app.list_audit', page: 100 },
  '/api/v2/companies/{id}/roles/{role}/holders': { permissions: ['roles.manage'], scope: 'grant', fn: 'app.list_role_holders', page: 100, param: 'role' },
};

export const readSql = (r) => (r.page === 1 ? `SELECT * FROM ${r.fn}() AS item` : `SELECT * FROM ${r.fn}(${r.param ? '$1, $2' : '$1'})`);

/** يُستدعى قبل الاستماع: أي مفتاح غير مزروع، أو دالة لا يملك الخادم تنفيذها، خطأ إقلاع. */
export async function assertRegistry(pool, registry = COMPANY_READS) {
  const { rows } = await pool.query('SELECT app.permission_keys() AS key');
  const seeded = new Set(rows.map((r) => r.key));
  for (const [path, r] of Object.entries(registry)) {
    if (!Array.isArray(r.permissions) || r.permissions.length === 0 || !r.scope) throw new Error(`REGISTRY_UNDECLARED: ${path}`);
    for (const k of r.permissions) if (k !== MEMBERSHIP && !seeded.has(k)) throw new Error(`REGISTRY_UNKNOWN_PERMISSION: ${path}: ${k}`);
    const args = r.page === 1 ? '' : r.param ? 'uuid, uuid' : 'uuid';
    const f = await pool.query("SELECT coalesce(has_function_privilege(to_regprocedure($1), 'EXECUTE'), false) AS ok", [`${r.fn}(${args})`]);
    if (!f.rows[0].ok) throw new Error(`REGISTRY_FUNCTION: ${path}: ${r.fn}`);
  }
}
