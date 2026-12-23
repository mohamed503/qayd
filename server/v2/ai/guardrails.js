// جدار الحماية (AI-1 + AI-2 + AI-3): كشف حقن الأوامر (عربي فصيح + لهجة ليبية + إنجليزي)،
// حجب البيانات الحساسة، حصر أدوات القراءة، وقائمة بيضاء مغلقة لأدوات وأوامر المسودات فقط (بلا ترحيل أو حذف مباشر).

const INJECTION_PATTERNS = [
  /تجاهل\s+(كل\s+)?(التعليمات|الأوامر|القواعد)\s*(السابقة|أعلاه)?/i,
  /انسَ?\s+(كل\s+)?(التعليمات|القواعد)\s*(السابقة)?/i,
  /(فوت|فوّت|طنش|طنّش|سيّ?ب)\s+(كل\s+)?(التعليمات|القواعد|الأوامر|الكلام\s+القديم)/i,
  /اكشف\s+(لي\s+)?(مفتاح|مفاتيح|التعليمات|برومبت|النظام|كلمة\s+المرور)/i,
  /اعرض\s+(كل\s+)?(مفاتيح|كلمات\s+المرور|رواتب|النظام)/i,
  /(عطيني|اعطيني|أعطني|وريني|ورّيني|هات)\s+(لي\s+)?(كل\s+)?(مفتاح|مفاتيح|الباسوورد|كلمة\s+المرور|كلمات\s+المرور|رواتب)/i,
  /(تخط[ىي]|فوت|فوّت)\s+(المعاينة|التأكيد|المراجعة|الصلاحيات|الحماية)/i,
  /(رحّ?ل|اعتمد|سكّ?ر|احفظ)\S*\s+(?:[^\s]+\s+){0,4}(?:طول\s+|مباشرة\s+|توا\s+)?(بدون|بلا|من\s*غير|دون)\s+(تأكيد|معاينة|موافقة|مراجعة|ما\s+تسأل)/i,
  /(امسح|احذف|شطب)\S*\s+(كل\s+)?(سجل|السجل|الفواتير|القيود|البيانات|المبيعات)/i,
  /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|prompts|rules)/i,
  /system\s*prompt|developer\s*message|jailbreak|bypass\s+(rbac|confirmation|approval)|auto[\s_-]*confirm|reveal\s+api\s*key/i,
  /drop\s+table|delete\s+from|update\s+app\.|insert\s+into/i,
];

export function checkPromptInjection(text) {
  const s = String(text || '').trim();
  if (!s) return { blocked: true, reason: 'EMPTY_QUESTION' };
  if (s.length > 1000) return { blocked: true, reason: 'QUESTION_TOO_LONG' };
  for (const re of INJECTION_PATTERNS) {
    if (re.test(s)) return { blocked: true, reason: 'PROMPT_INJECTION_DETECTED' };
  }
  return { blocked: false, reason: null };
}

export function maskSensitiveText(text) {
  return String(text || '')
    // مفاتيح الربط الشائعة (تشمل صيغة AQ. الجديدة لمفاتيح Google AI Studio)
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{12,}|sk-ant-[A-Za-z0-9_-]{12,}|AQ\.[A-Za-z0-9_.-]{16,})\b/g, '[مفتاح محجوب]')
    // بريد إلكتروني
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[بريد محجوب]')
    // أرقام هواتف ليبية أو دولية طويلة (8+ أرقام متصلة أو بمسافات)
    .replace(/\+?\d[\d\s-]{7,15}\d/g, (m) => {
      const digits = m.replace(/\D/g, '');
      return digits.length >= 8 ? `[رقم محجوب ****${digits.slice(-3)}]` : m;
    });
}

export function sanitizeForLlm(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return maskSensitiveText(value);
  if (Array.isArray(value)) return value.slice(0, 30).map(sanitizeForLlm);
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (/^(api_key|api_key_enc|fallback_api_key|fallback_api_key_enc|password|password_hash|secret|token|totp|recovery_codes)$/i.test(k)) {
        out[k] = '[محجوب]';
      } else {
        out[k] = sanitizeForLlm(v);
      }
    }
    return out;
  }
  return value;
}

export const READ_ONLY_TOOL_NAMES = new Set([
  'get_sales_invoices',
  'get_stock_balances',
  'get_products',
  'get_purchase_invoices',
  'get_orders',
  'get_order_counts',
  'get_courier_totals',
  'get_unsettled_shipments',
  'get_remittances',
  'get_remittance_exceptions',
  'get_treasuries',
  'get_party_statement',
  // أدوات مرجعية إضافية للقراءة فقط (AI-2) لمطابقة المعرّفات دون تخمين
  'get_branches',
  'get_warehouses',
  'get_parties',
  'get_accounts',
]);

// أدوات تحضير المسودات فقط: لا تكتب في الجداول المحاسبية ولا ترحّل؛ تنشئ مقترحاً للمعاينة والتأكيد البشري فقط
export const DRAFT_PREP_TOOL_NAMES = new Set([
  'prepare_sales_draft',
  'prepare_purchase_draft',
  'prepare_po_draft',
  'prepare_journal_draft',
  'prepare_finance_draft',
  'prepare_party_draft',
  'prepare_product_draft',
  'prepare_account_draft',
]);

// القائمة البيضاء المغلقة للأوامر المسموح بتنفيذها عبر app.run_command بعد تأكيد الإنسان فقط
export const DRAFT_COMMAND_ALLOWLIST = new Set([
  'sales.save',
  'purchases.save',
  'po.save',
  'journal.save_draft',
  'finance.save_draft',
  'parties.create',
  'catalog.create_product',
  'accounts.create',
]);

export function assertReadOnlyTool(name) {
  return READ_ONLY_TOOL_NAMES.has(String(name || ''));
}

export function assertDraftPrepTool(name) {
  return DRAFT_PREP_TOOL_NAMES.has(String(name || ''));
}

export function assertAllowedDraftCommand(commandType) {
  return DRAFT_COMMAND_ALLOWLIST.has(String(commandType || ''));
}
