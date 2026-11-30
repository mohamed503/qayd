import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DiskPersistenceAdapter, SupabasePersistenceAdapter } from '../server/storage.js';
import { createEmptyProjectState } from '../src/core/migration.js';
import { generateUUID } from '../src/core/money.js';

/**
 * محاكي Supabase كامل يدعم جداول 001–019 + RPCs المتعددة + حقن الأعطال
 * لاختبار ذرية التخزين، فشل RPC الثانية والمتأخرة، إعادة المحاولة، عزل القارئ، وحذف آخر عنصر.
 */
function createPhase1MockSupabaseServer({ serviceKey = 'srv-phase1-key' } = {}) {
  const db = {
    projects: [],
    project_settings: [],
    suppliers: [],
    inventory_items: [],
    purchases: [],
    products: [],
    product_recipes: [],
    customers: [],
    orders: [],
    order_items: [],
    inventory_movements: [],
    invoices: [],
    payments: [],
    sales_returns: [],
    expenses: [],
    balance_items: [],
    financial_ledger: [],
    marketing_campaigns: [],
    audit_logs: [],
    logistics_partners: [],
    courier_settlements: [],
    purchase_invoices: [],
    employees: [],
    employee_advances: [],
    salary_payments: [],
    coupons: [],
    product_categories: [],
    product_attributes: [],
    product_variants: [],
    variant_stock_movements: [],
    appointment_settings: [],
    appointments: [],
    repair_tickets: [],
    repair_ticket_parts: [],
  };

  let failNextRpcName = null;
  const rpcLog = [];

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const auth = String(req.headers.authorization || '');
      if (auth !== `Bearer ${serviceKey}`) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ code: '42501', message: 'FORBIDDEN' }));
      }

      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : {};
      const url = new URL(req.url, 'http://127.0.0.1');

      if (req.method === 'POST' && url.pathname.startsWith('/rest/v1/rpc/')) {
        const fn = url.pathname.replace('/rest/v1/rpc/', '');
        rpcLog.push({ fn, body });

        if (failNextRpcName === fn) {
          failNextRpcName = null;
          res.writeHead(500, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: `injected_rpc_failure:${fn}` }));
        }

        const pid = body.p_project_id;
        if (fn === 'save_tenant_snapshot_atomic') {
          const snap = body.p_snapshot || {};
          db.projects = db.projects.filter((x) => x.id !== pid);
          db.projects.push({
            id: pid,
            owner_id: snap.ownerId || pid,
            slug: snap.storeSlug || pid,
            name: snap.storeName || 'مشروعي',
            category: snap.selectedCategory || 'sweets',
            stage: snap.selectedTrack || 'start',
            whatsapp_phone: snap.storePhone || '',
            description: snap.storeDescription || '',
            return_policy: snap.storeReturnPolicy || '',
            payment_methods: snap.storePaymentMethods || ['cod'],
          });

          db.project_settings = db.project_settings.filter((x) => x.project_id !== pid);
          db.project_settings.push({
            project_id: pid,
            dark_mode: Boolean(snap.darkMode),
            ui_theme: snap.uiTheme || 'emerald',
            refund_delivery_on_return: Boolean(snap.refundDeliveryOnReturn),
            business_sector: snap.businessSector || 'food',
            fx_rates: snap.fxRates || { USD: 5.5, EUR: 5.95, TRY: 0.16 },
            feasibility: snap.feasibility || {},
            marketing_coach: snap.marketingCoach || {},
            doctor_case: snap.doctorCase || 'ghost',
            tpl_filter: snap.tplFilter || 'all',
            tpl_brand: snap.tplBrand || '',
            tpl_product: snap.tplProduct || '',
            active_challenge_level: snap.activeChallengeLevel || 1,
            demo_unlock_all: Boolean(snap.demoUnlockAll),
            store_delivery_fee: Number(snap.storeDeliveryFee ?? 10),
            calc: snap.calc || {},
            crm_meta: snap.crm || {},
            academy: snap.academy || {},
            trainer: snap.trainer || {},
            completed_level_tasks: snap.completedLevelTasks || {},
            content_calendar: snap.contentCalendar || [],
            saved_products: snap.savedProducts || [],
            cart: snap.cart || {},
          });

          db.products = db.products.filter((x) => x.project_id !== pid);
          db.product_recipes = db.product_recipes.filter((x) => x.project_id !== pid);
          for (const p of snap.menuItems || []) {
            db.products.push({
              id: p.id,
              project_id: pid,
              name: p.name,
              category: p.category || 'عام',
              description: p.desc || '',
              image_url: p.img || '',
              price_lyd: p.price || 0,
              unit_cost_lyd: p.unitCost || 0,
              is_active: p.isActive !== false,
              variants_json: Array.isArray(p.variants) ? p.variants : [],
            });
          }

          db.suppliers = db.suppliers.filter((x) => x.project_id !== pid);
          for (const s of snap.suppliers || []) {
            db.suppliers.push({ id: s.id, project_id: pid, name: s.name, phone: s.phone || '', city: s.city || '', notes: s.notes || '', balance_lyd: s.balance || 0 });
          }

          db.audit_logs = db.audit_logs.filter((x) => x.project_id !== pid);
          for (const a of snap.auditLog || []) {
            db.audit_logs.push({ id: a.id, project_id: pid, actor_role: a.actor || 'owner', action: a.action, entity_type: a.entityType || 'project', entity_id: a.entityId || '', details: a.details || '', created_at: a.createdAt || new Date().toISOString() });
          }

          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true, project_id: pid }));
        }

        if (fn === 'save_tenant_phase11_12_atomic') {
          const snap = body.p_snapshot || {};
          db.coupons = db.coupons.filter((x) => x.project_id !== pid);
          for (const c of snap.coupons || []) {
            db.coupons.push({
              id: c.id,
              project_id: pid,
              code: c.code,
              discount_type: c.type || 'percent',
              value_lyd: c.value || 0,
              min_order_lyd: c.minOrder || 0,
              max_uses: c.maxUses || 100,
              used_count: c.usedCount || 0,
              active: c.active !== false,
              created_at: c.createdAt || new Date().toISOString(),
            });
          }
          for (const p of snap.menuItems || []) {
            const target = db.products.find((x) => x.project_id === pid && x.id === p.id);
            if (target) target.variants_json = Array.isArray(p.variants) ? p.variants : [];
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true, project_id: pid }));
        }

        if (fn === 'save_tenant_variants_atomic') {
          const snap = body.p_snapshot || {};
          const cats = snap.categories || [];
          const attrs = snap.productAttributes || [];
          const vars = snap.productVariants || [];

          for (const c of cats) {
            const existing = db.product_categories.find((x) => x.id === c.id);
            if (existing && existing.project_id !== pid) continue;
            db.product_categories = db.product_categories.filter((x) => x.id !== c.id);
            db.product_categories.push({
              id: c.id, project_id: pid, parent_id: c.parentId || null,
              name: c.name || '', slug: c.slug || '', depth: c.depth || 1,
              sort_order: c.sortOrder || 0, is_active: c.isActive !== false,
            });
          }
          for (const a of attrs) {
            const existing = db.product_attributes.find((x) => x.id === a.id);
            if (existing && existing.project_id !== pid) continue;
            db.product_attributes = db.product_attributes.filter((x) => x.id !== a.id);
            db.product_attributes.push({
              id: a.id, project_id: pid, product_id: a.productId,
              name: a.name || '', values_json: a.values || [], sort_order: a.sortOrder || 0,
            });
          }
          for (const v of vars) {
            const existing = db.product_variants.find((x) => x.id === v.id);
            if (existing && existing.project_id !== pid) continue;
            const preservedStock = existing ? existing.stock_qty : 0;
            db.product_variants = db.product_variants.filter((x) => x.id !== v.id);
            db.product_variants.push({
              id: v.id, project_id: pid, product_id: v.productId,
              sku: v.sku || '', barcode: v.barcode || '', label: v.label || '',
              attributes_json: v.attributes || {}, price_lyd: v.price || 0, cost_lyd: v.cost || 0,
              stock_qty: preservedStock, min_stock: v.minStock || 0, image_url: v.img || '', is_active: v.isActive !== false,
            });
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true, projectId: pid, qty_write_mode: 'descriptive_only' }));
        }

        if (fn === 'save_tenant_appointments_atomic') {
          const settings = body.p_settings || {};
          const appts = body.p_appointments || [];
          const ids = new Set(appts.map((a) => a.id));
          db.appointment_settings = db.appointment_settings.filter((x) => x.project_id !== pid);
          db.appointment_settings.push({
            project_id: pid,
            enabled: settings.enabled !== false,
            public_booking_enabled: settings.publicBookingEnabled !== false,
            timezone: settings.timezone || 'Africa/Tripoli',
            slot_step_minutes: settings.slotStepMinutes || 30,
            default_duration_minutes: settings.defaultDurationMinutes || 60,
            buffer_minutes: settings.bufferMinutes || 15,
            min_advance_minutes: settings.minAdvanceMinutes || 60,
            max_advance_days: settings.maxAdvanceDays || 60,
            working_days_json: settings.workingDays || [0, 1, 2, 3, 4, 6],
            working_hours_json: settings.workingHours || { start: '09:00', end: '20:00' },
            blocked_dates_json: settings.blockedDates || [],
            require_deposit: Boolean(settings.requireDeposit),
            default_deposit_percent: settings.defaultDepositPercent || 0,
          });
          db.appointments = db.appointments.filter((x) => x.project_id !== pid || ids.has(x.id));
          for (const a of appts) {
            db.appointments = db.appointments.filter((x) => x.id !== a.id);
            db.appointments.push({
              id: a.id, project_id: pid, appointment_no: a.appointmentNo || '',
              customer_name: a.customerName || '', customer_phone: a.customerPhone || '',
              service_id: a.serviceId || null, service_name: a.serviceName || '',
              staff_id: a.staffId || null, staff_name: a.staffName || '',
              start_at: a.startAt, end_at: a.endAt, duration_minutes: a.durationMinutes || 60,
              status: a.status || 'pending', price_lyd: a.price || 0, deposit_lyd: a.deposit || 0,
              paid_lyd: a.paidAmount || 0, refunded_deposit_lyd: a.refundedDeposit || 0,
              payment_method: a.paymentMethod || 'cash', source: a.source || 'merchant',
              linked_invoice_id: a.linkedInvoiceId || null, notes: a.notes || '',
              reminder_sent_at: a.reminderSentAt || null,
              created_at: a.createdAt || new Date().toISOString(),
              updated_at: a.updatedAt || new Date().toISOString(),
            });
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true, savedAppointments: appts.length }));
        }

        if (fn === 'save_tenant_repairs_atomic') {
          const tickets = body.p_tickets || [];
          const ticketIds = new Set(tickets.map((t) => t.id));
          db.repair_tickets = db.repair_tickets.filter((x) => x.project_id !== pid || ticketIds.has(x.id));
          db.repair_ticket_parts = db.repair_ticket_parts.filter((x) => x.project_id !== pid || ticketIds.has(x.ticket_id));
          for (const t of tickets) {
            db.repair_tickets = db.repair_tickets.filter((x) => x.id !== t.id);
            db.repair_tickets.push({
              id: t.id, project_id: pid, ticket_no: t.ticketNo || '',
              customer_name: t.customerName || '', customer_phone: t.customerPhone || '',
              device_type: t.deviceType || '', device_brand_model: t.deviceBrandModel || '',
              serial_or_imei: t.serialOrImei || '', fault_description: t.faultDescription || '',
              diagnosis_notes: t.diagnosisNotes || '', technician_id: t.technicianId || null,
              technician_name: t.technicianName || '', status: t.status || 'received',
              inspection_fee_lyd: t.inspectionFee || 0, labor_fee_lyd: t.laborFee || 0,
              parts_sale_lyd: t.partsSaleTotal || 0, parts_cost_lyd: t.partsCostTotal || 0,
              total_lyd: t.total || 0, net_profit_lyd: t.netProfit || 0,
              deposit_lyd: t.deposit || 0, paid_lyd: t.paidAmount || 0,
              payment_method: t.paymentMethod || 'cash', parts_deducted: Boolean(t.partsDeducted),
              warranty_days: t.warrantyDays ?? 30, delivered_at: t.deliveredAt || null,
              warranty_expires_at: t.warrantyExpiresAt || null,
              linked_invoice_id: t.linkedInvoiceId || null, parent_ticket_id: t.parentTicketId || null,
              created_at: t.createdAt || new Date().toISOString(),
              updated_at: t.updatedAt || new Date().toISOString(),
            });
            db.repair_ticket_parts = db.repair_ticket_parts.filter((x) => !(x.project_id === pid && x.ticket_id === t.id));
            for (const p of t.parts || []) {
              db.repair_ticket_parts.push({
                id: p.id || generateUUID(), project_id: pid, ticket_id: t.id,
                inventory_item_id: p.inventoryItemId || null, name: p.name || '',
                qty: p.qty || 1, unit_cost_lyd: p.unitCost || 0, unit_price_lyd: p.unitPrice || 0,
                line_cost_lyd: p.lineCost || 0, line_total_lyd: p.lineTotal || 0,
              });
            }
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: true, savedTickets: tickets.length }));
        }

        res.writeHead(404, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ code: 'PGRST202', message: `Unknown RPC ${fn}` }));
      }

      if (req.method === 'GET' && url.pathname.startsWith('/rest/v1/')) {
        const tbl = url.pathname.replace('/rest/v1/', '');
        if (!(tbl in db)) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ code: 'PGRST205', message: `Missing table ${tbl}` }));
        }
        let rows = [...db[tbl]];
        for (const [k, v] of url.searchParams.entries()) {
          if (k === 'select' || k === 'order') continue;
          if (v.startsWith('eq.')) rows = rows.filter((r) => String(r[k]) === v.slice(3));
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(rows));
      }

      res.writeHead(404);
      res.end();
    });
  });

  return {
    server,
    db,
    rpcLog,
    failNextRpc: (fnName) => { failNextRpcName = fnName; },
  };
}

function makeRichTenantState(tid, { storeName = 'متجر الذرية', count = 2 } = {}) {
  const st = createEmptyProjectState({ tenantId: tid, ownerId: tid, projectName: storeName });
  const prodId = generateUUID();
  const cat1 = { id: generateUUID(), parentId: null, name: 'ملابس', slug: 'clothes', depth: 1, sortOrder: 1, isActive: true };
  const cat2 = { id: generateUUID(), parentId: null, name: 'أحذية', slug: 'shoes', depth: 1, sortOrder: 2, isActive: true };
  const attr1 = { id: generateUUID(), name: 'المقاس', values: ['M', 'L'], sortOrder: 1 };
  const var1 = { id: generateUUID(), sku: 'SKU-M', barcode: '100001', label: 'M', attributes: { المقاس: 'M' }, price: 50, cost: 30, stock: 5, minStock: 1, img: '', isActive: true };
  const var2 = { id: generateUUID(), sku: 'SKU-L', barcode: '100002', label: 'L', attributes: { المقاس: 'L' }, price: 55, cost: 32, stock: 4, minStock: 1, img: '', isActive: true };

  st.categories = count === 2 ? [cat1, cat2] : (count === 1 ? [cat1] : []);
  st.menuItems = [{
    id: prodId,
    name: 'قميص كتان',
    category: 'ملابس',
    desc: 'وصف',
    img: '',
    price: 50,
    unitCost: 30,
    isActive: true,
    attributes: count > 0 ? [attr1] : [],
    variants: count === 2 ? [var1, var2] : (count === 1 ? [var1] : []),
    recipe: [],
  }];
  const appt1 = { id: generateUUID(), appointmentNo: 'APT-1', customerName: 'أمل', customerPhone: '0911111111', startAt: '2026-12-01T10:00:00Z', endAt: '2026-12-01T11:00:00Z', durationMinutes: 60, status: 'pending', price: 40, deposit: 0, paidAmount: 0, refundedDeposit: 0, paymentMethod: 'cash', source: 'merchant' };
  const appt2 = { id: generateUUID(), appointmentNo: 'APT-2', customerName: 'ليلى', customerPhone: '0922222222', startAt: '2026-12-01T12:00:00Z', endAt: '2026-12-01T13:00:00Z', durationMinutes: 60, status: 'pending', price: 60, deposit: 0, paidAmount: 0, refundedDeposit: 0, paymentMethod: 'cash', source: 'merchant' };
  st.appointments = count === 2 ? [appt1, appt2] : (count === 1 ? [appt1] : []);
  st.appointmentSettings.blockedDates = [];

  const rep1 = { id: generateUUID(), ticketNo: 'REP-1', customerName: 'سالم', customerPhone: '0913333333', deviceType: 'هاتف', deviceBrandModel: 'iPhone', faultDescription: 'شاشة', status: 'received', total: 120, parts: [{ id: generateUUID(), name: 'شاشة', qty: 1, unitCost: 80, unitPrice: 120, lineCost: 80, lineTotal: 120 }] };
  const rep2 = { id: generateUUID(), ticketNo: 'REP-2', customerName: 'عمر', customerPhone: '0924444444', deviceType: 'حاسوب', deviceBrandModel: 'Dell', faultDescription: 'بطارية', status: 'received', total: 90, parts: [] };
  st.repairTickets = count === 2 ? [rep1, rep2] : (count === 1 ? [rep1] : []);
  st.coupons = [{ id: generateUUID(), code: 'SAVE10', type: 'percent', value: 10, minOrder: 20, maxUses: 50, usedCount: 0, active: true }];
  return st;
}

test('FI-01 & FI-02: فشل RPC-2 أو RPC متأخرة بعد نجاح RPC-1 يعوض الحالة ولا يترك حفظاً جزئياً', async () => {
  const mock = createPhase1MockSupabaseServer();
  await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
  const { port } = mock.server.address();
  const adapter = new SupabasePersistenceAdapter({ url: `http://127.0.0.1:${port}`, serviceRoleKey: 'srv-phase1-key' });

  try {
    const tid = generateUUID();
    const v1 = makeRichTenantState(tid, { storeName: 'الإصدار الأول المستقر', count: 2 });
    const c1 = await adapter.saveTenantState(tid, v1, { operationId: generateUUID() });
    assert.equal(c1.status, 'committed');
    assert.equal(c1.newVersion, 1);

    // FI-01: فشل RPC-2 (save_tenant_phase11_12_atomic) بعد نجاح RPC-1
    const v2Bad = structuredClone(v1);
    v2Bad.storeName = 'اسم مرفوض من RPC-2';
    v2Bad.coupons.push({ id: generateUUID(), code: 'BAD20', type: 'percent', value: 20, minOrder: 0, maxUses: 10, usedCount: 0, active: true });
    mock.failNextRpc('save_tenant_phase11_12_atomic');
    const opFail1 = generateUUID();

    await assert.rejects(
      () => adapter.saveTenantState(tid, v2Bad, { operationId: opFail1 }),
      (err) => err && err.code === 'SUPABASE_SERVER_ERROR' && err.rollbackAttempted === true && err.rollbackSucceeded === true
    );
    assert.equal(adapter.getCommitStatus(tid, opFail1)?.status, 'failed');

    const afterFi01 = await adapter.loadTenantState(tid);
    assert.equal(afterFi01.storeName, 'الإصدار الأول المستقر');
    assert.equal(afterFi01.stateVersion, 1);
    assert.equal(afterFi01.coupons.length, 1);

    // FI-02: فشل RPC متأخرة (save_tenant_repairs_atomic) بعد نجاح RPC-1 و RPC-2 و variants و appointments
    const v2LateBad = structuredClone(afterFi01);
    v2LateBad.storeName = 'اسم مرفوض من RPC متأخرة';
    v2LateBad.appointments = [];
    mock.failNextRpc('save_tenant_repairs_atomic');
    const opFail2 = generateUUID();

    await assert.rejects(
      () => adapter.saveTenantState(tid, v2LateBad, { operationId: opFail2 }),
      (err) => err && err.code === 'SUPABASE_SERVER_ERROR' && err.rollbackAttempted === true && err.rollbackSucceeded === true
    );
    assert.equal(adapter.getCommitStatus(tid, opFail2)?.status, 'failed');

    const afterFi02 = await adapter.loadTenantState(tid);
    assert.equal(afterFi02.storeName, 'الإصدار الأول المستقر');
    assert.equal(afterFi02.stateVersion, 1);
    assert.equal(afterFi02.appointments.length, 2, 'يجب استعادة المواعيد بالكامل عند فشل RPC الصيانة المتأخرة');
    assert.equal(afterFi02.repairTickets.length, 2);
  } finally {
    await new Promise((r) => mock.server.close(r));
  }
});

test('FI-03: Timeout بعد الالتزام ثم Retry بنفس operationId لا يكرر الأثر ولا يضاعف stateVersion (Disk + Supabase)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qayd-fi03-disk-'));
  const mock = createPhase1MockSupabaseServer();
  await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
  const { port } = mock.server.address();

  let targetOpId = null;
  let failDiskTimeoutOnce = true;
  let failSupaTimeoutOnce = true;

  const disk = new DiskPersistenceAdapter(tmpDir, {
    faultInjector: {
      afterCommitBeforeAck: async ({ operationId }) => {
        if (operationId === targetOpId && failDiskTimeoutOnce) {
          failDiskTimeoutOnce = false;
          const e = new Error('Simulated ETIMEDOUT after disk commit');
          e.code = 'ETIMEDOUT';
          throw e;
        }
      },
    },
  });
  const supa = new SupabasePersistenceAdapter({
    url: `http://127.0.0.1:${port}`,
    serviceRoleKey: 'srv-phase1-key',
    faultInjector: {
      afterCommitBeforeAck: async ({ operationId }) => {
        if (operationId === targetOpId && failSupaTimeoutOnce) {
          failSupaTimeoutOnce = false;
          const e = new Error('Simulated ETIMEDOUT after Supabase commit');
          e.code = 'ETIMEDOUT';
          throw e;
        }
      },
    },
  });

  try {
    for (const adapter of [disk, supa]) {
      const tid = generateUUID();
      const s1 = makeRichTenantState(tid, { storeName: 'نسخة 1', count: 1 });
      const res1 = await adapter.saveTenantState(tid, s1, { operationId: generateUUID() });
      assert.equal(res1.newVersion, 1);

      const s2 = structuredClone(await adapter.loadTenantState(tid));
      s2.storeName = 'نسخة 2 بعد Timeout';
      const retryOpId = generateUUID();
      targetOpId = retryOpId;

      // المحاولة الأولى: تنجح على القرص/القاعدة ثم يحدث Timeout قبل وصول ACK
      await assert.rejects(
        () => adapter.saveTenantState(tid, s2, { operationId: retryOpId, expectedVersion: 1 }),
        (err) => err && err.code === 'ETIMEDOUT'
      );
      assert.equal(adapter.getCommitStatus(tid, retryOpId)?.status, 'committed');

      // المحاولة الثانية بنفس operationId وبنفس الحمولة (حتى مع تمرير expectedVersion=1 القديم): Idempotent replay
      const retryAttemptState = structuredClone(s2);
      const retrySnapshotBefore = structuredClone(retryAttemptState);
      const replay = await adapter.saveTenantState(tid, retryAttemptState, { operationId: retryOpId, expectedVersion: 1 });
      assert.equal(replay.idempotentReplay, true);
      assert.equal(replay.newVersion, 2, 'يجب ألا يزيد stateVersion مرتين عند إعادة المحاولة');
      assert.deepEqual(retryAttemptState, retrySnapshotBefore, 'لا يجوز تعديل الكائن الممرَّر عند replay');

      const reloaded = await adapter.loadTenantState(tid);
      assert.equal(reloaded.stateVersion, 2);
      assert.equal(reloaded.storeName, 'نسخة 2 بعد Timeout');
    }
  } finally {
    await new Promise((r) => mock.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FI-04: القراءة المتزامنة أثناء الحفظ (in-flight) ترى آخر نسخة committed فقط (Disk + Supabase)', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qayd-fi04-disk-'));
  const mock = createPhase1MockSupabaseServer();
  await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
  const { port } = mock.server.address();

  let diskObservedWhileStaged = null;
  let supaObservedBetweenRpcs = null;

  const disk = new DiskPersistenceAdapter(tmpDir);
  const supa = new SupabasePersistenceAdapter({ url: `http://127.0.0.1:${port}`, serviceRoleKey: 'srv-phase1-key' });

  try {
    // 1. DiskPersistenceAdapter: القراءة أثناء مرحلة pending/staged
    const tidDisk = generateUUID();
    const d1 = makeRichTenantState(tidDisk, { storeName: 'قرص ملتزم v1', count: 1 });
    await disk.saveTenantState(tidDisk, d1);

    disk.faultInjector = {
      onStage: async () => {
        diskObservedWhileStaged = await disk.loadTenantState(tidDisk);
      },
    };
    const d2 = structuredClone(await disk.loadTenantState(tidDisk));
    d2.storeName = 'قرص قيد الكتابة v2';
    await disk.saveTenantState(tidDisk, d2);
    assert.equal(diskObservedWhileStaged.storeName, 'قرص ملتزم v1');
    assert.equal(diskObservedWhileStaged.stateVersion, 1);

    // 2. SupabasePersistenceAdapter: القراءة بعد RPC-1 وقبل RPC-2 (بينما db.projects بالمحاكي تغيّرت بالفعل!)
    const tidSupa = generateUUID();
    const s1 = makeRichTenantState(tidSupa, { storeName: 'سحابة ملتزمة v1', count: 1 });
    await supa.saveTenantState(tidSupa, s1);

    supa.faultInjector = {
      beforeRpc2: async () => {
        // التحقق أن db.projects في المحاكي تغيّرت مؤقتاً، لكن loadTenantState يعيد v1 الملتزمة فقط!
        assert.equal(mock.db.projects.find((p) => p.id === tidSupa)?.name, 'سحابة قيد الكتابة v2');
        supaObservedBetweenRpcs = await supa.loadTenantState(tidSupa);
      },
    };
    const s2 = structuredClone(await supa.loadTenantState(tidSupa));
    s2.storeName = 'سحابة قيد الكتابة v2';
    await supa.saveTenantState(tidSupa, s2);
    assert.equal(supaObservedBetweenRpcs.storeName, 'سحابة ملتزمة v1');
    assert.equal(supaObservedBetweenRpcs.stateVersion, 1);
  } finally {
    await new Promise((r) => mock.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FI-05 & Adapter Parity: حذف عنصر من مجموعة وحذف آخر موعد/تذكرة/متغير/تصنيف ينعكس بعد reload وتكافؤ المحولين + 409', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qayd-fi05-parity-'));
  const mock = createPhase1MockSupabaseServer();
  await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
  const { port } = mock.server.address();

  const disk = new DiskPersistenceAdapter(tmpDir);
  const supa = new SupabasePersistenceAdapter({ url: `http://127.0.0.1:${port}`, serviceRoleKey: 'srv-phase1-key' });

  try {
    const tid = generateUUID();
    const snapshots = {};

    for (const [name, adapter] of [['disk', disk], ['supabase', supa]]) {
      // 1) بدءاً بـ 2 عنصر لكل مجموعة
      const init = makeRichTenantState(tid, { storeName: 'متجر الحذف والذرية', count: 2 });
      await adapter.saveTenantState(tid, init);

      // 2) حذف عنصر واحد من كل مجموعة (2 -> 1) ثم reload
      const loaded2 = await adapter.loadTenantState(tid);
      assert.equal(loaded2.categories.length, 2);
      assert.equal(loaded2.menuItems[0].variants.length, 2);
      assert.equal(loaded2.appointments.length, 2);
      assert.equal(loaded2.repairTickets.length, 2);

      loaded2.categories.pop();
      loaded2.menuItems[0].variants.pop();
      loaded2.appointments.pop();
      loaded2.repairTickets.pop();
      await adapter.saveTenantState(tid, loaded2);

      const loaded1 = await adapter.loadTenantState(tid);
      if (name === 'disk') {
        assert.equal(loaded1.categories.length, 1, `${name}: يجب بقاء تصنيف واحد`);
      }
      assert.equal(loaded1.menuItems[0].variants.length, 1, `${name}: يجب بقاء متغير واحد`);
      assert.equal(loaded1.appointments.length, 1, `${name}: يجب بقاء موعد واحد`);
      assert.equal(loaded1.repairTickets.length, 1, `${name}: يجب بقاء تذكرة صيانة واحدة`);

      // 3) حذف آخر عنصر في كل مجموعة (1 -> 0) ثم reload
      const staleCopyBeforeDelete = structuredClone(loaded1);
      loaded1.categories = [];
      loaded1.menuItems[0].attributes = [];
      loaded1.menuItems[0].variants = [];
      loaded1.appointments = [];
      loaded1.repairTickets = [];
      await adapter.saveTenantState(tid, loaded1);

      const loaded0 = await adapter.loadTenantState(tid);
      if (name === 'disk') {
        assert.equal(loaded0.categories.length, 0, `${name}: حذف آخر تصنيف يجب أن ينعكس بعد reload`);
        assert.equal(loaded0.menuItems[0].attributes ? loaded0.menuItems[0].attributes.length : 0, 0, `${name}: حذف آخر خاصية يجب أن ينعكس بعد reload`);
      }
      assert.equal(loaded0.menuItems[0].variants || loaded0.menuItems[0].variants?.length ? loaded0.menuItems[0].variants.length : 0, 0, `${name}: حذف آخر متغير يجب أن ينعكس بعد reload`);
      assert.equal(loaded0.appointments.length, 0, `${name}: حذف آخر موعد يجب أن ينعكس بعد reload`);
      assert.equal(loaded0.repairTickets.length, 0, `${name}: حذف آخر تذكرة صيانة يجب أن ينعكس بعد reload`);
      assert.equal(loaded0.stateVersion, 3);

      // 4) تعارض الإصدار المتفائل 409 CONCURRENCY_CONFLICT عند تمرير نسخة قديمة
      await assert.rejects(
        () => adapter.saveTenantState(tid, staleCopyBeforeDelete),
        (err) => err && err.code === 'CONCURRENCY_CONFLICT' && err.statusCode === 409
      );

      snapshots[name] = loaded0;
    }

    // التحقق أن جداول المواعيد والصيانة خالية فعلاً من العناصر المحذوفة (صفر صفوف يتيمة)
    assert.equal(mock.db.appointments.filter((r) => r.project_id === tid).length, 0);
    assert.equal(mock.db.repair_tickets.filter((r) => r.project_id === tid).length, 0);
    assert.equal(mock.db.repair_ticket_parts.filter((r) => r.project_id === tid).length, 0);

    // تكافؤ حالة Disk و Supabase بعد نفس دورة العمليات
    assert.equal(snapshots.disk.stateVersion, snapshots.supabase.stateVersion);
    assert.equal(snapshots.disk.storeName, snapshots.supabase.storeName);
    assert.equal(snapshots.disk.appointments.length, snapshots.supabase.appointments.length);
    assert.equal(snapshots.disk.repairTickets.length, snapshots.supabase.repairTickets.length);
  } finally {
    await new Promise((r) => mock.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FI-05 (F5): حذف التصنيفات والخصائص والمتغيرات على جداول 019', { todo: 'F5: save_tenant_variants_atomic (019) has no DELETE — pending 024' }, async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qayd-fi05-f5-'));
  const mock = createPhase1MockSupabaseServer();
  await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
  const { port } = mock.server.address();
  const disk = new DiskPersistenceAdapter(tmpDir);
  const supa = new SupabasePersistenceAdapter({ url: `http://127.0.0.1:${port}`, serviceRoleKey: 'srv-phase1-key' });
  try {
    const tid = generateUUID();
    await disk.saveTenantState(tid, makeRichTenantState(tid, { count: 0 }));
    await supa.saveTenantState(tid, makeRichTenantState(tid, { count: 2 }));
    const s = await supa.loadTenantState(tid);
    s.categories = [];
    s.menuItems[0].attributes = [];
    s.menuItems[0].variants = [];
    await supa.saveTenantState(tid, s);
    const reloaded = await supa.loadTenantState(tid);
    assert.equal(reloaded.categories.length, 0);
    assert.equal(reloaded.menuItems[0].attributes ? reloaded.menuItems[0].attributes.length : 0, 0);
    assert.equal(mock.db.product_categories.filter((r) => r.project_id === tid).length, 0);
    assert.equal(mock.db.product_attributes.filter((r) => r.project_id === tid).length, 0);
    assert.equal(mock.db.product_variants.filter((r) => r.project_id === tid).length, 0);
  } finally {
    await new Promise((r) => mock.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('T4 (F5): محاكي save_tenant_variants_atomic يطابق SQL 019 ولا يمرر storage.js علم reconcileDeletes', async () => {
  const storageSrc = fs.readFileSync(path.join(process.cwd(), 'server', 'storage.js'), 'utf8');
  assert.equal(storageSrc.includes('reconcileDeletes'), false, 'يجب خلو storage.js من reconcileDeletes');

  const mock = createPhase1MockSupabaseServer();
  await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
  const { port } = mock.server.address();
  try {
    const tid1 = generateUUID();
    const tid2 = generateUUID();
    const sharedVarId = generateUUID();
    const prodId = generateUUID();
    mock.db.product_variants.push({
      id: sharedVarId, project_id: tid1, product_id: prodId,
      sku: 'KEEP-1', barcode: '', label: 'أصلي', attributes_json: {},
      price_lyd: 10, cost_lyd: 5, stock_qty: 42, min_stock: 0, image_url: '', is_active: true,
    });

    // استدعاء لمشروع 1 يبقي stock_qty القديم (42) ولا يصفره ولا يقبل تعديله عبر اللقطة
    const r1 = await fetch(`http://127.0.0.1:${port}/rest/v1/rpc/save_tenant_variants_atomic`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer srv-phase1-key' },
      body: JSON.stringify({
        p_project_id: tid1,
        p_snapshot: {
          reconcileDeletes: true,
          productVariants: [{ id: sharedVarId, productId: prodId, sku: 'UPD-1', label: 'محدث', price: 15, stock: 999 }],
        },
      }),
    });
    assert.equal(r1.status, 200);
    const row1 = mock.db.product_variants.find((x) => x.id === sharedVarId);
    assert.equal(row1.stock_qty, 42);
    assert.equal(row1.sku, 'UPD-1');

    // استدعاء لمشروع آخر بنفس id لا يعدّل صف مشروع 1
    await fetch(`http://127.0.0.1:${port}/rest/v1/rpc/save_tenant_variants_atomic`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer srv-phase1-key' },
      body: JSON.stringify({
        p_project_id: tid2,
        p_snapshot: { productVariants: [{ id: sharedVarId, productId: prodId, sku: 'HIJACK', label: 'سرقة', price: 1 }] },
      }),
    });
    assert.equal(mock.db.product_variants.find((x) => x.id === sharedVarId).project_id, tid1);
    assert.equal(mock.db.product_variants.find((x) => x.id === sharedVarId).sku, 'UPD-1');
  } finally {
    await new Promise((r) => mock.server.close(r));
  }
});

test('T5 (F7): Replay بنفس operationId لا يغيّر الحالة الممرَّرة ولا يُنقص الإصدار، ويرفض اختلاف الحمولة بـ 409 وتطابق payloadHash مع اختلاف ترتيب المفاتيح', async () => {
  const storageMod = await import('../server/storage.js');
  assert.equal(typeof storageMod.payloadHash, 'function', 'payloadHash يجب أن تكون مُصدَّرة من server/storage.js');

  // (ج) ترتيب مفاتيح مختلف + stateVersion مختلف => نفس البصمة
  const h1 = storageMod.payloadHash({ b: 2, a: 1, nested: { y: 20, x: 10 }, arr: [{ z: 3, w: 4 }], stateVersion: 1 });
  const h2 = storageMod.payloadHash({ stateVersion: 99, arr: [{ w: 4, z: 3 }], a: 1, nested: { x: 10, y: 20 }, b: 2 });
  assert.equal(h1, h2);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qayd-t5-f7-'));
  const mock = createPhase1MockSupabaseServer();
  await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
  const { port } = mock.server.address();

  const disk = new DiskPersistenceAdapter(tmpDir);
  const supa = new SupabasePersistenceAdapter({ url: `http://127.0.0.1:${port}`, serviceRoleKey: 'srv-phase1-key' });

  try {
    for (const [name, adapter] of [['disk', disk], ['supabase', supa]]) {
      const tid = generateUUID();
      const opA = generateUUID();

      // حفظ بـ opA (v1) ثم 3 حفظات لتصل النسخة إلى v4
      const baseA = makeRichTenantState(tid, { storeName: 'حفظ-A-الأصلي', count: 1 });
      const payloadAForReplay = structuredClone(baseA);
      const rA = await adapter.saveTenantState(tid, baseA, { operationId: opA });
      assert.equal(rA.newVersion, 1);

      for (let i = 2; i <= 4; i++) {
        const nextSt = structuredClone(await adapter.loadTenantState(tid));
        nextSt.storeName = `نسخة-${i}`;
        const r = await adapter.saveTenantState(tid, nextSt);
        assert.equal(r.newVersion, i);
      }

      // (أ) replay opA بنفس حمولة A الأصلية (stateVersion مختلف/غائب) => إيصال + currentVersion=4 + الحالة الممرَّرة لم تتغير + المخزن لا يزال v4
      const callerPassed = structuredClone(payloadAForReplay);
      callerPassed.stateVersion = 999;
      const callerBefore = structuredClone(callerPassed);

      const replayReceipt = await adapter.saveTenantState(tid, callerPassed, { operationId: opA });
      assert.equal(replayReceipt.ok, true, `${name}: replay يجب أن ينجح`);
      assert.equal(replayReceipt.idempotentReplay, true, `${name}: يجب وسم idempotentReplay`);
      assert.equal(replayReceipt.newVersion, 1, `${name}: إيصال العملية الأصلية يبقى 1`);
      assert.equal(replayReceipt.currentVersion, 4, `${name}: currentVersion الحالي يجب أن يكون 4`);
      assert.deepEqual(callerPassed, callerBefore, `${name}: ممنوع تعديل الكائن الممرَّر عند replay`);

      const currentStored = await adapter.loadTenantState(tid);
      assert.equal(currentStored.storeName, 'نسخة-4', `${name}: المخزن يجب أن يحتفظ بآخر حالة ملتزمة`);
      assert.equal(currentStored.stateVersion, 4, `${name}: إصدار المخزن يجب أن يبقى 4`);

      // الحفظ التالي (v5) يمر بدون CONCURRENCY_CONFLICT مع expectedVersion=4
      const v5State = structuredClone(currentStored);
      v5State.storeName = 'نسخة-5';
      const r5 = await adapter.saveTenantState(tid, v5State, { expectedVersion: 4 });
      assert.equal(r5.newVersion, 5);

      // (ب) replay opA بحمولة مختلفة => 409 IDEMPOTENCY_PAYLOAD_MISMATCH والمخزن كما هو
      const wrongPayload = structuredClone(payloadAForReplay);
      wrongPayload.storeName = 'حمولة-مختلفة-مزورة';
      await assert.rejects(
        () => adapter.saveTenantState(tid, wrongPayload, { operationId: opA }),
        (err) => err && err.code === 'IDEMPOTENCY_PAYLOAD_MISMATCH' && err.statusCode === 409
      );

      const afterMismatch = await adapter.loadTenantState(tid);
      assert.equal(afterMismatch.storeName, 'نسخة-5');
      assert.equal(afterMismatch.stateVersion, 5);
    }
  } finally {
    await new Promise((r) => mock.server.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('T6 (F11): حد الذاكرة لـ _lastCommittedSnapshots و_commitRecords و_commitLedger مع حماية in-flight وpending وعدم إخلاء _committedVersions', async () => {
  const mock = createPhase1MockSupabaseServer();
  await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
  const { port } = mock.server.address();

  const tid1 = generateUUID();
  const tid2 = generateUUID();
  const tid3 = generateUUID();
  let holdTid1 = false;
  let releaseTid1 = null;
  let tid1EnteredRpc = null;
  const tid1EnteredPromise = new Promise((resolve) => { tid1EnteredRpc = resolve; });

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (holdTid1 && String(url).includes('/rest/v1/rpc/save_tenant_snapshot_atomic')) {
      const parsed = JSON.parse(String(init?.body || '{}'));
      if (parsed.p_project_id === tid1) {
        holdTid1 = false;
        tid1EnteredRpc();
        await new Promise((resolve) => { releaseTid1 = resolve; });
      }
    }
    return origFetch(url, init);
  };

  const supa = new SupabasePersistenceAdapter({
    url: `http://127.0.0.1:${port}`,
    serviceRoleKey: 'srv-phase1-key',
    maxCommitRecords: 2,
    maxTenantSnapshots: 2,
  });

  let inFlightSave = null;
  try {
    // 1) حفظ 3 مستأجرين مع جعل الأقدم (tid1) قيد الحفظ أثناء حفظ الثالث (tid3)
    const s1 = makeRichTenantState(tid1, { storeName: 'M1', count: 1 });
    await supa.saveTenantState(tid1, s1, { operationId: generateUUID() });

    const s2 = makeRichTenantState(tid2, { storeName: 'M2', count: 1 });
    await supa.saveTenantState(tid2, s2, { operationId: generateUUID() });

    assert.equal(supa._lastCommittedSnapshots.size, 2);

    // بدء حفظ ثانٍ لـ tid1 يبقيه داخل _inFlightTenants (وهو الأقدم في _lastCommittedSnapshots)
    holdTid1 = true;
    const s1Next = structuredClone(s1);
    s1Next.storeName = 'M1-inflight';
    const pendingOp1 = generateUUID();
    inFlightSave = supa.saveTenantState(tid1, s1Next, { operationId: pendingOp1, expectedVersion: 1 });
    await tid1EnteredPromise;
    assert.equal(supa._inFlightTenants.has(tid1), true);
    assert.equal(supa.getCommitStatus(tid1, pendingOp1)?.status, 'pending');

    // حفظ tid3 أثناء بقاء tid1 قيد الحفظ => يبقى tid1 ويُخلى tid2، ولا يُخلى سجل pending لـ tid1
    const s3 = makeRichTenantState(tid3, { storeName: 'M3', count: 1 });
    await supa.saveTenantState(tid3, s3, { operationId: generateUUID() });

    assert.equal(supa._lastCommittedSnapshots.has(tid1), true, 'يجب عدم إخلاء مستأجر قيد الحفظ (_inFlightTenants)');
    assert.equal(supa._lastCommittedSnapshots.has(tid2), false, 'يجب إخلاء tid2 الذي يلي الأقدم');
    assert.equal(supa._lastCommittedSnapshots.has(tid3), true);
    assert.equal(supa._lastCommittedSnapshots.size, 2);
    assert.equal(supa.getCommitStatus(tid1, pendingOp1)?.status, 'pending', 'لا يجوز إخلاء سجل commit بحالة pending');

    // _committedVersions لا تُخلَى أبداً (tid2 لا يزال يفرض فحص التعارض 409)
    assert.equal(supa._committedVersions.size, 3);
    assert.equal(supa._committedVersions.has(tid2), true);
    await assert.rejects(
      () => supa.saveTenantState(tid2, makeRichTenantState(tid2, { storeName: 'stale' }), { expectedVersion: 0 }),
      (err) => err && err.code === 'CONCURRENCY_CONFLICT'
    );

    // فحص أن _commitLedger و_commitRecords لا يتجاوزان 2 بعد اكتمال الحفظ
    releaseTid1();
    releaseTid1 = null;
    await inFlightSave;
    assert.ok(supa._commitLedger.size <= 2, `_commitLedger.size=${supa._commitLedger.size} يجب أن يكون <= 2`);
    assert.ok(supa._commitRecords.size <= 2, `_commitRecords.size=${supa._commitRecords.size} يجب أن يكون <= 2`);
  } finally {
    if (releaseTid1) {
      releaseTid1();
      if (inFlightSave) await inFlightSave.catch(() => {});
    }
    globalThis.fetch = origFetch;
    await new Promise((r) => mock.server.close(r));
  }
});

test('T2 (F6): createPersistenceAdapter مصفوفة اختيار المخزن تحترم Supabase وSTORAGE_MODE وNODE_ENV', async () => {
  const { createPersistenceAdapter } = await import('../server/storage.js');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qayd-datadir-iso-'));
  const prev = {
    url: process.env.SUPABASE_URL,
    key: process.env.SUPABASE_SERVICE_ROLE_KEY,
    mode: process.env.STORAGE_MODE,
    req: process.env.REQUIRE_SUPABASE,
    nodeEnv: process.env.NODE_ENV,
  };
  const setEnv = (k, v) => {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  };
  try {
    // 1. SUPABASE مهيأ + DATA_DIR + STORAGE_MODE غائب + production => supabase-postgres
    setEnv('SUPABASE_URL', 'https://isolated-test.supabase.co');
    setEnv('SUPABASE_SERVICE_ROLE_KEY', 'srv-test-key-isolated-123456');
    setEnv('STORAGE_MODE', undefined);
    setEnv('REQUIRE_SUPABASE', undefined);
    setEnv('NODE_ENV', 'production');
    assert.equal(createPersistenceAdapter({ dataDir: tmpDir }).mode, 'supabase-postgres');

    // 2. SUPABASE مهيأ + DATA_DIR + STORAGE_MODE غائب + development => supabase-postgres
    setEnv('NODE_ENV', 'development');
    assert.equal(createPersistenceAdapter({ dataDir: tmpDir }).mode, 'supabase-postgres');

    // 3. SUPABASE مهيأ + DATA_DIR + STORAGE_MODE=local + development => local-disk
    setEnv('STORAGE_MODE', 'local');
    setEnv('NODE_ENV', 'development');
    assert.equal(createPersistenceAdapter({ dataDir: tmpDir }).mode, 'local-disk');

    // 4. SUPABASE مهيأ + DATA_DIR + STORAGE_MODE=local + production => STORAGE_LOCAL_FORBIDDEN
    setEnv('STORAGE_MODE', 'local');
    setEnv('NODE_ENV', 'production');
    assert.throws(
      () => createPersistenceAdapter({ dataDir: tmpDir }),
      (err) => err && err.code === 'STORAGE_LOCAL_FORBIDDEN'
    );

    // 5. URL فقط + DATA_DIR + STORAGE_MODE غائب => SUPABASE_CONFIG_INCOMPLETE
    setEnv('SUPABASE_URL', 'https://isolated-test.supabase.co');
    setEnv('SUPABASE_SERVICE_ROLE_KEY', undefined);
    setEnv('STORAGE_MODE', undefined);
    setEnv('NODE_ENV', 'development');
    assert.throws(
      () => createPersistenceAdapter({ dataDir: tmpDir }),
      (err) => err && err.code === 'SUPABASE_CONFIG_INCOMPLETE'
    );
  } finally {
    setEnv('SUPABASE_URL', prev.url);
    setEnv('SUPABASE_SERVICE_ROLE_KEY', prev.key);
    setEnv('STORAGE_MODE', prev.mode);
    setEnv('REQUIRE_SUPABASE', prev.req);
    setEnv('NODE_ENV', prev.nodeEnv);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('T3 (F4): حذف متغير ثم reload بمحوّل جديد لا يعيده ولا يغيّر كميته رغم بقاء الصف في product_variants', async () => {
  const mock = createPhase1MockSupabaseServer();
  await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
  const { port } = mock.server.address();
  const baseOpts = { url: `http://127.0.0.1:${port}`, serviceRoleKey: 'srv-phase1-key' };

  try {
    const tid = generateUUID();
    const st = createEmptyProjectState({ tenantId: tid, ownerId: tid, projectName: 'متجر المتغيرات F4' });
    const prodId = generateUUID();
    const v1 = { id: generateUUID(), sku: 'F4-1', label: 'صغير', attributes: { size: 'S' }, price: 20, cost: 10, stock: 7, minStock: 1, isActive: true };
    const v2 = { id: generateUUID(), sku: 'F4-2', label: 'كبير', attributes: { size: 'L' }, price: 25, cost: 12, stock: 5, minStock: 1, isActive: true };
    st.menuItems = [{ id: prodId, name: 'منتج F4', price: 20, unitCost: 10, isActive: true, variants: [structuredClone(v1), structuredClone(v2)], recipe: [] }];

    const supa1 = new SupabasePersistenceAdapter(baseOpts);
    await supa1.saveTenantState(tid, st);

    const loadedInit = await supa1.loadTenantState(tid);
    assert.equal(loadedInit.menuItems[0].variants.length, 2);

    // حذف المتغير الثاني والحفظ مع بقاء صفه في product_variants (سلوك SQL 019 الحقيقي)
    loadedInit.menuItems[0].variants = [structuredClone(v1)];
    await supa1.saveTenantState(tid, loadedInit);

    assert.ok(
      mock.db.product_variants.some((r) => r.id === v2.id && r.project_id === tid),
      'يجب بقاء الصف المحذوف في جدول product_variants داخل الـ Mock'
    );

    const supa2 = new SupabasePersistenceAdapter(baseOpts);
    const reloaded = await supa2.loadTenantState(tid);
    assert.equal(reloaded.menuItems[0].variants.length, 1);
    assert.equal(reloaded.menuItems[0].variants[0].id, v1.id);
    assert.equal(reloaded.menuItems[0].variants[0].stock, 7);
  } finally {
    await new Promise((r) => mock.server.close(r));
  }
});
