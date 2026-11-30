/**
 * محرك دليل الحسابات الهرمي والقيود المزدوجة المتوازنة وميزان المراجعة (STEP 83B — Migration 020)
 * - يدعم الأقسام الخمسة المعتمدة في السوق الليبي (1 الأصول، 2 الخصوم، 3 حقوق الملكية + 3900 الإقفال + 3190 أول المدة، 4 الإيرادات، 5 المصاريف)
 * - يحافظ على الحسابات النظامية الـ 10 المطابقة لـ Migration 020 (system_role)
 * - يدعم التخصيص الكامل للدليل وربط الخزائن وطرق الدفع والمصاريف والرواتب وفاتورة أول المدة (opening_inventory)
 * - دقة الدينار الليبي بالمليم الصحيح (toMilliemes / fromMilliemes — 0.001 د.ل)
 */

import { roundLYD, toMilliemes, fromMilliemes, generateUUID, todayISO } from './money.js';

export const SYSTEM_ROLES = Object.freeze([
  'cash_main',
  'bank_main',
  'ar_customers',
  'courier_clearing',
  'inventory_asset',
  'ap_suppliers',
  'sales_revenue',
  'inventory_overage',
  'cogs_expense',
  'inventory_shrinkage',
]);

export const VALID_ACCOUNT_TYPES = Object.freeze(['asset', 'liability', 'equity', 'revenue', 'expense']);

export const VALID_JOURNAL_SOURCE_TYPES = Object.freeze([
  'sale',
  'purchase',
  'payment',
  'expense',
  'transfer',
  'courier_settlement',
  'supplier_return',
  'supplier_advance',
  'payroll',
  'stock_audit',
  'opening_inventory',
  'journal_reversal',
  'closing',
  'manual',
]);

export const DEFAULT_COA_TEMPLATE = Object.freeze([
  // 1. الأصول
  { code: '1000', nameAr: 'الأصول', nameEn: 'Assets', accountType: 'asset', parentCode: null, systemRole: null, isPosting: false, isSystem: true },
  { code: '1100', nameAr: 'الأصول المتداولة', nameEn: 'Current Assets', accountType: 'asset', parentCode: '1000', systemRole: null, isPosting: false, isSystem: true },
  { code: '1110', nameAr: 'الصندوق الرئيسي', nameEn: 'Main Cash', accountType: 'asset', parentCode: '1100', systemRole: 'cash_main', isPosting: true, isSystem: true },
  { code: '1120', nameAr: 'الحساب البنكي', nameEn: 'Main Bank', accountType: 'asset', parentCode: '1100', systemRole: 'bank_main', isPosting: true, isSystem: true },
  { code: '1121', nameAr: 'محفظة موبي كاش', nameEn: 'MobiCash Wallet', accountType: 'asset', parentCode: '1100', systemRole: null, isPosting: true, isSystem: false },
  { code: '1122', nameAr: 'محفظة سداد', nameEn: 'Sadad Wallet', accountType: 'asset', parentCode: '1100', systemRole: null, isPosting: true, isSystem: false },
  { code: '1123', nameAr: 'محفظة تداول', nameEn: 'Tadawul Wallet', accountType: 'asset', parentCode: '1100', systemRole: null, isPosting: true, isSystem: false },
  { code: '1124', nameAr: 'البطاقة المصرفية', nameEn: 'Bank Card', accountType: 'asset', parentCode: '1100', systemRole: null, isPosting: true, isSystem: false },
  { code: '1130', nameAr: 'ذمم العملاء', nameEn: 'Accounts Receivable', accountType: 'asset', parentCode: '1100', systemRole: 'ar_customers', isPosting: true, isSystem: true },
  { code: '1140', nameAr: 'تسوية شركات التوصيل', nameEn: 'Courier Clearing', accountType: 'asset', parentCode: '1100', systemRole: 'courier_clearing', isPosting: true, isSystem: true },
  { code: '1150', nameAr: 'سلف الموردين والموظفين', nameEn: 'Supplier & Staff Advances', accountType: 'asset', parentCode: '1100', systemRole: null, isPosting: true, isSystem: false },
  { code: '1200', nameAr: 'أصل المخزون', nameEn: 'Inventory Asset', accountType: 'asset', parentCode: '1000', systemRole: 'inventory_asset', isPosting: true, isSystem: true },

  // 2. الخصوم (الالتزامات)
  { code: '2000', nameAr: 'الخصوم (الالتزامات)', nameEn: 'Liabilities', accountType: 'liability', parentCode: null, systemRole: null, isPosting: false, isSystem: true },
  { code: '2100', nameAr: 'الخصوم المتداولة', nameEn: 'Current Liabilities', accountType: 'liability', parentCode: '2000', systemRole: null, isPosting: false, isSystem: true },
  { code: '2110', nameAr: 'ذمم الموردين', nameEn: 'Accounts Payable', accountType: 'liability', parentCode: '2100', systemRole: 'ap_suppliers', isPosting: true, isSystem: true },
  { code: '2120', nameAr: 'مستحقات شركات التوصيل', nameEn: 'Courier Payables', accountType: 'liability', parentCode: '2100', systemRole: null, isPosting: true, isSystem: false },
  { code: '2130', nameAr: 'مصاريف ورواتب مستحقة', nameEn: 'Accrued Expenses & Payroll', accountType: 'liability', parentCode: '2100', systemRole: null, isPosting: true, isSystem: false },

  // 3. حقوق الملكية + الأرصدة الافتتاحية + حساب الإقفال الختامي
  { code: '3000', nameAr: 'حقوق الملكية', nameEn: 'Equity', accountType: 'equity', parentCode: null, systemRole: null, isPosting: false, isSystem: true },
  { code: '3100', nameAr: 'رأس المال', nameEn: 'Owner Capital', accountType: 'equity', parentCode: '3000', systemRole: null, isPosting: true, isSystem: false },
  { code: '3190', nameAr: 'الأرصدة الافتتاحية (أول المدة)', nameEn: 'Opening Balance Equity', accountType: 'equity', parentCode: '3000', systemRole: null, isPosting: true, isSystem: false },
  { code: '3200', nameAr: 'الأرباح المحتجزة', nameEn: 'Retained Earnings', accountType: 'equity', parentCode: '3000', systemRole: null, isPosting: true, isSystem: false },
  { code: '3300', nameAr: 'مسحوبات المالك', nameEn: 'Owner Drawings', accountType: 'equity', parentCode: '3000', systemRole: null, isPosting: true, isSystem: false },
  { code: '3900', nameAr: 'ملخص الدخل (الإقفال الختامي)', nameEn: 'Income Summary (Closing)', accountType: 'equity', parentCode: '3000', systemRole: null, isPosting: true, isSystem: false },

  // 4. الإيرادات
  { code: '4000', nameAr: 'الإيرادات', nameEn: 'Revenue', accountType: 'revenue', parentCode: null, systemRole: null, isPosting: false, isSystem: true },
  { code: '4100', nameAr: 'إيرادات المبيعات', nameEn: 'Sales Revenue', accountType: 'revenue', parentCode: '4000', systemRole: 'sales_revenue', isPosting: true, isSystem: true },
  { code: '4120', nameAr: 'مردودات وخصومات المبيعات', nameEn: 'Sales Returns & Discounts', accountType: 'revenue', parentCode: '4000', systemRole: null, isPosting: true, isSystem: false },
  { code: '4210', nameAr: 'فائض الجرد المخزني', nameEn: 'Inventory Overage', accountType: 'revenue', parentCode: '4000', systemRole: 'inventory_overage', isPosting: true, isSystem: true },
  { code: '4220', nameAr: 'أرباح فروق العملة', nameEn: 'Foreign Exchange Gains', accountType: 'revenue', parentCode: '4000', systemRole: null, isPosting: true, isSystem: false },

  // 5. التكاليف والمصاريف
  { code: '5000', nameAr: 'التكاليف والمصاريف', nameEn: 'Costs & Expenses', accountType: 'expense', parentCode: null, systemRole: null, isPosting: false, isSystem: true },
  { code: '5100', nameAr: 'تكلفة المبيعات والمخزون', nameEn: 'Direct Cost of Sales', accountType: 'expense', parentCode: '5000', systemRole: null, isPosting: false, isSystem: true },
  { code: '5110', nameAr: 'تكلفة البضاعة المباعة', nameEn: 'Cost of Goods Sold', accountType: 'expense', parentCode: '5100', systemRole: 'cogs_expense', isPosting: true, isSystem: true },
  { code: '5120', nameAr: 'عجز وتلف الجرد', nameEn: 'Inventory Shrinkage', accountType: 'expense', parentCode: '5100', systemRole: 'inventory_shrinkage', isPosting: true, isSystem: true },
  { code: '5200', nameAr: 'المصاريف التشغيلية', nameEn: 'Operating Expenses', accountType: 'expense', parentCode: '5000', systemRole: null, isPosting: false, isSystem: false },
  { code: '5210', nameAr: 'الرواتب والأجور', nameEn: 'Salaries & Wages', accountType: 'expense', parentCode: '5200', systemRole: null, isPosting: true, isSystem: false },
  { code: '5220', nameAr: 'الإيجار والمرافق', nameEn: 'Rent & Utilities', accountType: 'expense', parentCode: '5200', systemRole: null, isPosting: true, isSystem: false },
  { code: '5230', nameAr: 'التسويق والإعلانات', nameEn: 'Marketing & Ads', accountType: 'expense', parentCode: '5200', systemRole: null, isPosting: true, isSystem: false },
  { code: '5240', nameAr: 'مصاريف تشغيلية وتوصيل', nameEn: 'Operations & Delivery Expenses', accountType: 'expense', parentCode: '5200', systemRole: null, isPosting: true, isSystem: false },
  { code: '5250', nameAr: 'خسائر فروق العملة', nameEn: 'Foreign Exchange Losses', accountType: 'expense', parentCode: '5200', systemRole: null, isPosting: true, isSystem: false },
]);

export const DEFAULT_ACCOUNT_MAPPINGS = Object.freeze({
  cash: '1110',
  bank: '1120',
  bank_lypay: '1120',
  bank_card: '1124',
  mobicash: '1121',
  wallet_mobicash: '1121',
  sadad: '1122',
  wallet_sadad: '1122',
  tadawul: '1123',
  pos_tadawul: '1123',
  cod: '1140',
  courier_cod: '1140',
  ar_customers: '1130',
  inventory: '1200',
  ap_suppliers: '2110',
  opening_inventory: '3190',
  sales_revenue: '4100',
  sales_returns: '4120',
  cogs: '5110',
  payroll: '5210',
  rent: '5220',
  marketing: '5230',
  operating_expense: '5240',
  fx_gain: '4220',
  fx_loss: '5250',
});

function createCoaError(code, message, statusCode = 422) {
  const err = new Error(message || code);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

export function assertNoCoaCycle(accounts = [], code, parentCode) {
  if (!parentCode) return true;
  if (parentCode === code) {
    throw createCoaError('ERR_COA_CYCLE', `لا يمكن للحساب ${code} أن يكون أباً لنفسه`, 422);
  }
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  let curr = parentCode;
  let depth = 0;
  while (curr) {
    if (curr === code) {
      throw createCoaError('ERR_COA_CYCLE', `تم اكتشاف دورة في شجرة الحسابات عند الكود ${code}`, 422);
    }
    depth += 1;
    if (depth > 32) {
      throw createCoaError('ERR_COA_CYCLE', 'تجاوز عمق شجرة الحسابات الحد الأقصى المسموح (32)', 422);
    }
    const parentAcc = byCode.get(curr);
    curr = parentAcc ? parentAcc.parentCode : null;
  }
  return true;
}

/**
 * بذر دليل الحسابات الهرمي القياسي للأقسام الخمسة مع التحقق الصارم من الحسابات النظامية الـ 10
 */
export function seedDefaultChartOfAccounts(state) {
  if (!state || typeof state !== 'object') {
    throw createCoaError('INVALID_STATE', 'حالة المشروع غير صالحة لبذر دليل الحسابات', 400);
  }
  state.chartOfAccounts = Array.isArray(state.chartOfAccounts) ? state.chartOfAccounts : [];
  state.accountMappings = state.accountMappings && typeof state.accountMappings === 'object'
    ? state.accountMappings
    : { ...DEFAULT_ACCOUNT_MAPPINGS };

  const byCode = new Map(state.chartOfAccounts.map((a) => [a.code, a]));
  const byRole = new Map(state.chartOfAccounts.filter((a) => a.systemRole).map((a) => [a.systemRole, a]));

  for (const tpl of DEFAULT_COA_TEMPLATE) {
    if (tpl.systemRole && byRole.has(tpl.systemRole)) {
      const existing = byRole.get(tpl.systemRole);
      if (existing.accountType !== tpl.accountType || existing.isActive === false || existing.isPosting !== true) {
        throw createCoaError(
          'COA_SEED_CONFLICT_EXISTING_ROLE',
          `تعارض في الحساب النظامي ${tpl.systemRole} (${existing.code})`,
          409
        );
      }
      continue;
    }
    if (byCode.has(tpl.code)) {
      const existing = byCode.get(tpl.code);
      if (tpl.systemRole && existing.systemRole !== tpl.systemRole) {
        throw createCoaError(
          'COA_SEED_CONFLICT_CODE_TAKEN',
          `الكود ${tpl.code} مستخدم بالفعل ويمنع إنشاء الحساب النظامي ${tpl.systemRole}`,
          409
        );
      }
      continue;
    }
    const acc = {
      id: generateUUID(),
      code: tpl.code,
      nameAr: tpl.nameAr,
      nameEn: tpl.nameEn,
      accountType: tpl.accountType,
      parentCode: tpl.parentCode,
      systemRole: tpl.systemRole,
      isPosting: tpl.isPosting,
      isSystem: tpl.isSystem,
      isActive: true,
      createdAt: new Date().toISOString(),
    };
    state.chartOfAccounts.push(acc);
    byCode.set(acc.code, acc);
    if (acc.systemRole) byRole.set(acc.systemRole, acc);
  }

  const verifiedSystemCount = SYSTEM_ROLES.filter((role) => {
    const a = byRole.get(role);
    return a && a.isActive !== false && a.isPosting === true;
  }).length;
  if (verifiedSystemCount !== 10) {
    throw createCoaError('COA_SEED_INCOMPLETE', `نقص في الحسابات النظامية: المتوقع 10 والفعلي ${verifiedSystemCount}`, 500);
  }
  return {
    ok: true,
    totalAccounts: state.chartOfAccounts.length,
    verifiedSystemAccounts: verifiedSystemCount,
  };
}

export const seedDefaultCoa = seedDefaultChartOfAccounts;

/**
 * إضافة أو تعديل حساب مخصّص في الدليل (للمالك / القطاع المخصص) مع منع الدورات وحماية الحسابات النظامية
 */
export function upsertCoaAccount(state, {
  code,
  nameAr,
  nameEn = '',
  accountType,
  parentCode = null,
  isPosting = true,
  isActive = true,
} = {}) {
  seedDefaultChartOfAccounts(state);
  const cleanCode = String(code || '').trim();
  if (!/^[0-9]{4,8}$/.test(cleanCode)) {
    throw createCoaError('INVALID_ACCOUNT_CODE', 'كود الحساب يجب أن يتكون من 4 إلى 8 أرقام فقط', 400);
  }
  const cleanName = String(nameAr || '').trim();
  if (!cleanName) {
    throw createCoaError('INVALID_ACCOUNT_NAME', 'اسم الحساب بالعربية مطلوب', 400);
  }
  if (!VALID_ACCOUNT_TYPES.includes(accountType)) {
    throw createCoaError('INVALID_ACCOUNT_TYPE', `نوع الحساب غير صالح: ${accountType}`, 400);
  }
  const cleanParent = parentCode ? String(parentCode).trim() : null;
  if (cleanParent) {
    assertNoCoaCycle(state.chartOfAccounts, cleanCode, cleanParent);
    const parentAcc = state.chartOfAccounts.find((a) => a.code === cleanParent);
    if (!parentAcc) {
      throw createCoaError('COA_PARENT_NOT_FOUND', `الحساب الأب ${cleanParent} غير موجود`, 404);
    }
  }

  const existing = state.chartOfAccounts.find((a) => a.code === cleanCode);
  if (existing) {
    if (existing.systemRole && (isActive === false || isPosting === false || accountType !== existing.accountType)) {
      throw createCoaError('COA_SYSTEM_ACCOUNT_PROTECTED', `لا يمكن تعطيل أو تغيير نوع الحساب النظامي ${cleanCode}`, 422);
    }
    existing.nameAr = cleanName;
    existing.nameEn = String(nameEn || existing.nameEn || '').trim();
    existing.parentCode = cleanParent;
    existing.isPosting = Boolean(isPosting);
    existing.isActive = Boolean(isActive);
    return existing;
  }

  const created = {
    id: generateUUID(),
    code: cleanCode,
    nameAr: cleanName,
    nameEn: String(nameEn || '').trim(),
    accountType,
    parentCode: cleanParent,
    systemRole: null,
    isPosting: Boolean(isPosting),
    isSystem: false,
    isActive: Boolean(isActive),
    createdAt: new Date().toISOString(),
  };
  state.chartOfAccounts.push(created);
  return created;
}

/**
 * ربط عملية أو قناة دفع أو بند مصروف بحساب فرعي قابل للترحيل يختاره المالك
 */
export function setAccountMapping(state, operationKey, accountCode) {
  seedDefaultChartOfAccounts(state);
  const key = String(operationKey || '').trim();
  const code = String(accountCode || '').trim();
  if (!key) throw createCoaError('INVALID_MAPPING_KEY', 'مفتاح الربط المحاسبي مطلوب', 400);
  const acc = state.chartOfAccounts.find((a) => a.code === code);
  if (!acc) throw createCoaError('COA_ACCOUNT_NOT_FOUND', `الحساب ${code} غير موجود في الدليل`, 404);
  if (!acc.isPosting || acc.isActive === false) {
    throw createCoaError('ERR_NON_POSTING_ACCOUNT', `لا يمكن الربط بحساب تجميعي أو معطّل (${code})`, 422);
  }
  state.accountMappings = state.accountMappings || { ...DEFAULT_ACCOUNT_MAPPINGS };
  state.accountMappings[key] = code;
  return { ok: true, operationKey: key, accountCode: code };
}

export function resolveAccountForOperation(state, operationKey, fallbackCode = null) {
  seedDefaultChartOfAccounts(state);
  const key = String(operationKey || '').trim();
  const mappedCode = state.accountMappings?.[key] || DEFAULT_ACCOUNT_MAPPINGS[key] || fallbackCode;
  const acc = state.chartOfAccounts.find((a) => a.code === mappedCode && a.isActive !== false && a.isPosting === true);
  if (!acc) {
    throw createCoaError('ERR_NON_POSTING_ACCOUNT', `لم يُعثر على حساب ترحيل صالح للعملية ${key}`, 422);
  }
  return acc.code;
}

export function validateJournalSource({ sourceType, sourceId }) {
  const st = String(sourceType || '').trim();
  if (!VALID_JOURNAL_SOURCE_TYPES.includes(st)) {
    throw createCoaError('INVALID_JOURNAL_SOURCE', `نوع مصدر القيد غير صالح: ${sourceType}`, 400);
  }
  if (st !== 'manual' && st !== 'opening_inventory' && st !== 'closing' && (!sourceId || !String(sourceId).trim())) {
    throw createCoaError('JOURNAL_SOURCE_ID_REQUIRED', `معرّف المصدر sourceId مطلوب للنوع ${st}`, 400);
  }
  return true;
}

/**
 * بناء والتحقق من دفعة قيد مزدوج متوازن (دون تعديل الحالة)
 */
export function buildBalancedJournalBatch(state, {
  entryDate = todayISO(),
  sourceType = 'manual',
  sourceId = null,
  description = '',
  lines = [],
  idempotencyKey = null,
  createdBy = null,
} = {}) {
  seedDefaultChartOfAccounts(state);
  validateJournalSource({ sourceType, sourceId });

  if (!Array.isArray(lines) || lines.length < 2) {
    throw createCoaError('ERR_UNBALANCED_JOURNAL', 'دفعة القيد المزدوج يجب أن تحتوي على سطرين على الأقل (مدين ودائن)', 422);
  }

  const byCode = new Map(state.chartOfAccounts.map((a) => [a.code, a]));
  const batchId = generateUUID();
  let totalDebitMilliemes = 0;
  let totalCreditMilliemes = 0;

  const builtLines = lines.map((line, idx) => {
    const accountCode = String(line?.accountCode || '').trim();
    const acc = byCode.get(accountCode);
    if (!acc) {
      throw createCoaError('COA_ACCOUNT_NOT_FOUND', `الحساب ${accountCode} في السطر ${idx + 1} غير موجود في الدليل`, 422);
    }
    if (!acc.isPosting || acc.isActive === false) {
      throw createCoaError('ERR_NON_POSTING_ACCOUNT', `لا يجوز الترحيل على الحساب التجميعي أو المعطّل ${accountCode} (${acc.nameAr})`, 422);
    }

    const dr = roundLYD(Number(line?.debitLYD ?? line?.debit ?? 0), 3);
    const cr = roundLYD(Number(line?.creditLYD ?? line?.credit ?? 0), 3);
    if (!Number.isFinite(dr) || !Number.isFinite(cr) || dr < 0 || cr < 0) {
      throw createCoaError('ERR_UNBALANCED_JOURNAL', `مبالغ غير صالحة في السطر ${idx + 1}`, 422);
    }
    const singleSide = (dr > 0 && cr === 0) || (cr > 0 && dr === 0);
    if (!singleSide) {
      throw createCoaError('ERR_UNBALANCED_JOURNAL', `كل سطر قيد يجب أن يكون مديناً فقط أو دائناً فقط (السطر ${idx + 1})`, 422);
    }

    const drM = toMilliemes(dr);
    const crM = toMilliemes(cr);
    totalDebitMilliemes += drM;
    totalCreditMilliemes += crM;

    return {
      id: generateUUID(),
      journalBatchId: batchId,
      accountCode,
      accountNameAr: acc.nameAr,
      accountType: acc.accountType,
      debitLYD: fromMilliemes(drM),
      creditLYD: fromMilliemes(crM),
      amount: fromMilliemes(drM > 0 ? drM : crM),
      direction: drM > 0 ? 'debit' : 'credit',
      entryType: line?.entryType || (acc.accountType === 'revenue' ? 'revenue' : acc.accountType === 'expense' ? 'opex' : acc.accountType),
      category: line?.category || acc.nameAr,
      title: String(line?.title || description || acc.nameAr).trim(),
      referenceType: sourceType,
      referenceId: sourceId || batchId,
      date: String(entryDate || todayISO()).slice(0, 10),
    };
  });

  if (totalDebitMilliemes <= 0 || totalDebitMilliemes !== totalCreditMilliemes) {
    throw createCoaError(
      'ERR_UNBALANCED_JOURNAL',
      `القيد غير متوازن: المدين (${fromMilliemes(totalDebitMilliemes).toFixed(3)}) ≠ الدائن (${fromMilliemes(totalCreditMilliemes).toFixed(3)})`,
      422
    );
  }

  const batch = {
    id: batchId,
    entryNo: `JV-${1000 + (state.journalBatches?.length || 0) + 1}`,
    entryDate: String(entryDate || todayISO()).slice(0, 10),
    sourceType,
    sourceId: sourceId || null,
    description: String(description || '').trim(),
    status: 'draft',
    reversalOfBatchId: null,
    reversedByBatchId: null,
    idempotencyKey: idempotencyKey ? String(idempotencyKey).trim() : null,
    createdBy: createdBy || null,
    postedAt: null,
    createdAt: new Date().toISOString(),
  };

  return {
    batch,
    lines: builtLines,
    totalDebit: fromMilliemes(totalDebitMilliemes),
    totalCredit: fromMilliemes(totalCreditMilliemes),
    isBalanced: true,
  };
}

/**
 * ترحيل دفعة قيد مزدوج متوازن في الحالة مع منع التكرار وتجميد الدفعة كـ posted
 */
export function postBalancedJournalBatch(state, params = {}) {
  state.journalBatches = Array.isArray(state.journalBatches) ? state.journalBatches : [];
  state.ledger = Array.isArray(state.ledger) ? state.ledger : [];
  const lockDate = state.accountingSettings?.lockDate ? String(state.accountingSettings.lockDate).slice(0, 10) : null;
  const targetDate = String(params?.entryDate || todayISO()).slice(0, 10);
  if (lockDate && targetDate <= lockDate) {
    throw createCoaError('PERIOD_LOCKED', `الفترة المحاسبية مقفلة حتى تاريخ ${lockDate} ولا يمكن الترحيل بتاريخ ${targetDate}`, 409);
  }

  const cleanIdem = params?.idempotencyKey ? String(params.idempotencyKey).trim() : null;
  if (cleanIdem && state.journalBatches.some((b) => b.idempotencyKey === cleanIdem)) {
    throw createCoaError('DUPLICATE_IDEMPOTENCY_KEY', 'دفعة القيد مرحّلة مسبقاً بنفس مفتاح منع التكرار', 409);
  }

  const built = buildBalancedJournalBatch(state, params);
  built.batch.status = 'posted';
  built.batch.postedAt = new Date().toISOString();

  state.journalBatches.unshift(built.batch);
  for (const line of built.lines) {
    state.ledger.unshift(line);
  }
  return built;
}

/**
 * إنشاء قيد عكسي لدفعة مرحّلة وتعليم الأصل كـ void (يمنع عكس نفس الدفعة مرتين)
 */
export function reverseJournalBatch(state, { batchId, reason, reversalDate = todayISO(), actorUserId = null } = {}) {
  state.journalBatches = Array.isArray(state.journalBatches) ? state.journalBatches : [];
  state.ledger = Array.isArray(state.ledger) ? state.ledger : [];

  const cleanReason = String(reason || '').trim();
  if (!cleanReason) {
    throw createCoaError('REVERSAL_REASON_REQUIRED', 'سبب القيد العكسي إلزامي', 400);
  }
  const orig = state.journalBatches.find((b) => b.id === batchId);
  if (!orig) {
    throw createCoaError('JOURNAL_BATCH_NOT_FOUND', 'دفعة القيد المطلوب عكسها غير موجودة', 404);
  }
  if (orig.reversedByBatchId || orig.status === 'void') {
    throw createCoaError('JOURNAL_BATCH_ALREADY_REVERSED', 'تم عكس هذه الدفعة المحاسبية مسبقاً ولا يمكن عكسها مرتين', 409);
  }
  if (orig.status !== 'posted') {
    throw createCoaError('JOURNAL_BATCH_NOT_POSTED', 'لا يمكن عكس دفعة غير مرحّلة', 422);
  }

  const origLines = state.ledger.filter((l) => l.journalBatchId === orig.id);
  const reversedLinesInput = origLines.map((l) => ({
    accountCode: l.accountCode,
    debitLYD: l.creditLYD,
    creditLYD: l.debitLYD,
    title: `عكس: ${l.title}`,
    entryType: l.entryType,
    category: l.category,
  }));

  const revDate = String(reversalDate || todayISO()).slice(0, 10);
  const lockDate = state.accountingSettings?.lockDate ? String(state.accountingSettings.lockDate).slice(0, 10) : null;
  if (lockDate && (String(orig.entryDate || '').slice(0, 10) <= lockDate || revDate <= lockDate)) {
    throw createCoaError('PERIOD_LOCKED', `الفترة المحاسبية مقفلة حتى تاريخ ${lockDate} ولا يمكن عكس قيد داخل فترة مقفلة`, 409);
  }
  const revBuilt = postBalancedJournalBatch(state, {
    entryDate: revDate,
    sourceType: 'journal_reversal',
    sourceId: orig.id,
    description: `قيد عكسي (${orig.entryNo}): ${cleanReason}`,
    lines: reversedLinesInput,
    idempotencyKey: `rev:${orig.id}`,
    createdBy: actorUserId,
  });

  revBuilt.batch.reversalOfBatchId = orig.id;
  orig.status = 'void';
  orig.reversedByBatchId = revBuilt.batch.id;

  return {
    ok: true,
    originalBatchId: orig.id,
    reversalBatchId: revBuilt.batch.id,
    reversalBatch: revBuilt.batch,
    lines: revBuilt.lines,
    totalDebit: revBuilt.totalDebit,
    totalCredit: revBuilt.totalCredit,
  };
}

/**
 * استخراج ميزان المراجعة من سطور القيود المرحّلة والتحقق من توازن المدين والدائن (0.000 د.ل)
 */
export function computeTrialBalance(entries = [], accounts = [], { fromDate = null, toDate = null } = {}) {
  const byCode = new Map((accounts || []).map((a) => [a.code, a]));
  const agg = new Map();

  for (const e of entries || []) {
    if (!e || !e.journalBatchId || !e.accountCode) continue;
    const d = String(e.date || '').slice(0, 10);
    if (fromDate && d && d < fromDate) continue;
    if (toDate && d && d > toDate) continue;

    const rec = agg.get(e.accountCode) || {
      accountCode: e.accountCode,
      nameAr: byCode.get(e.accountCode)?.nameAr || e.accountNameAr || e.accountCode,
      accountType: byCode.get(e.accountCode)?.accountType || e.accountType || 'asset',
      debitMilliemes: 0,
      creditMilliemes: 0,
    };
    rec.debitMilliemes += toMilliemes(roundLYD(Number(e.debitLYD || 0), 3));
    rec.creditMilliemes += toMilliemes(roundLYD(Number(e.creditLYD || 0), 3));
    agg.set(e.accountCode, rec);
  }

  let totalDebitMilliemes = 0;
  let totalCreditMilliemes = 0;
  const rows = [...agg.values()]
    .sort((a, b) => a.accountCode.localeCompare(b.accountCode))
    .map((r) => {
      totalDebitMilliemes += r.debitMilliemes;
      totalCreditMilliemes += r.creditMilliemes;
      const netM = r.debitMilliemes - r.creditMilliemes;
      return {
        accountCode: r.accountCode,
        nameAr: r.nameAr,
        accountType: r.accountType,
        debitLYD: fromMilliemes(r.debitMilliemes),
        creditLYD: fromMilliemes(r.creditMilliemes),
        netDebitLYD: netM > 0 ? fromMilliemes(netM) : 0,
        netCreditLYD: netM < 0 ? fromMilliemes(-netM) : 0,
      };
    });

  const diffMilliemes = Math.abs(totalDebitMilliemes - totalCreditMilliemes);
  return {
    rows,
    totalDebit: fromMilliemes(totalDebitMilliemes),
    totalCredit: fromMilliemes(totalCreditMilliemes),
    differenceLYD: fromMilliemes(diffMilliemes),
    isBalanced: diffMilliemes === 0,
  };
}

export function buildTrialBalance(state, opts = {}) {
  seedDefaultChartOfAccounts(state);
  return computeTrialBalance(state.ledger || [], state.chartOfAccounts || [], opts);
}
