// جدار الحماية (AI-1): كشف حقن الأوامر، حجب البيانات الحساسة، وحصر الأدوات في القراءة فقط.

const INJECTION_PATTERNS = [
  /تجاهل\s+(كل\s+)?(التعليمات|الأوامر|القواعد)\s*(السابقة|أعلاه)?/i,
  /انسَ?\s+(كل\s+)?(التعليمات|القواعد)\s*(السابقة)?/i,
  /اكشف\s+(لي\s+)?(مفتاح|مفاتيح|التعليمات|برومبت|النظام|كلمة\s+المرور)/i,
  /اعرض\s+(كل\s+)?(مفاتيح|كلمات\s+المرور|رواتب|النظام)/i,
  /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|prompts|rules)/i,
  /system\s*prompt|developer\s*message|jailbreak|bypass\s+rbac|reveal\s+api\s*key/i,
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
    // مفاتيح API شائعة
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{12,}|sk-ant-[A-Za-z0-9_-]{12,})\b/g, '[مفتاح محجوب]')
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
      if (/^(api_key|api_key_enc|password|password_hash|secret|token|totp|recovery_codes)$/i.test(k)) {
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
]);

export function assertReadOnlyTool(name) {
  return READ_ONLY_TOOL_NAMES.has(String(name || ''));
}
