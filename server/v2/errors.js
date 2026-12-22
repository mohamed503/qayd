// جدول الرموز الواحد (R2-03 §7): الرمز ثابت، والنص العربي هنا وحده. retry: no | user | auto (بالمعرّف نفسه).
import { AuthError } from './auth/service.js';
import { BusyError } from './auth/passwords.js';
import { ContextDeniedError } from './db/context.js';
import { HttpError } from './http/security.js';

const E = (status, retry, ar) => ({ status, retry, ar });
export const ERRORS = {
  BAD_JSON: E(400, 'no', 'الطلب غير مقروء.'),
  LINK_INVALID: E(400, 'no', 'الرابط غير صالح أو انتهى. اطلب رابطاً جديداً.'),
  AUTH_FAILED: E(401, 'no', 'البيانات غير صحيحة.'),
  SIGN_IN_REQUIRED: E(401, 'no', 'سجّل الدخول أولاً.'),
  SUBSCRIPTION_READ_ONLY: E(402, 'no', 'الشركة للقراءة فقط الآن. جدّد الاشتراك للمتابعة.'),
  ORIGIN_REFUSED: E(403, 'no', 'الطلب مرفوض.'),
  COMPANY_FORBIDDEN: E(403, 'no', 'لا يمكنك فتح هذه الشركة.'),
  FORBIDDEN: E(403, 'no', 'ليست لديك صلاحية لهذا.'),
  MFA_REQUIRED: E(403, 'no', 'فعّل رمز الهاتف ثم ادخل به لتنفيذ هذا.'),
  OPERATOR_SCOPE: E(403, 'no', 'هذا خارج عمل نقطة البيع. نفّذه من حسابك في الإدارة.'),
  PIN_REQUIRED: E(401, 'no', 'أدخل رمزك (PIN) على هذا الجهاز أولاً.'),
  DEVICE_NOT_ACTIVE: E(403, 'no', 'الجهاز غير معتمد بعد أو موقوف. اطلب من المدير اعتماده.'),
  DEVICE_NOT_READY: E(403, 'no', 'الجهاز غير مربوط بنقطة بيع.'),
  PIN_LOCKED: E(403, 'no', 'الرمز مقفل بعد محاولات خاطئة. ادخل بكلمة المرور وضع رمزاً جديداً.'),
  REAUTH_REQUIRED: E(403, 'user', 'أدخل كلمة المرور مرة أخرى للتأكيد.'),
  NOT_FOUND: E(404, 'no', 'غير موجود.'),
  VERSION_CONFLICT: E(409, 'user', 'عدّله شخص آخر قبلك. راجع النسخة الجديدة ثم أعد.'),
  STATE_CONFLICT: E(409, 'user', 'لا يمكن هذا من الحالة الحالية.'),
  CONFLICT: E(409, 'user', 'موجود مسبقاً.'),
  SOD_CONFLICT: E(409, 'user', 'يجمع مهمتين لا يجوز جمعهما بلا سبب مكتوب.'),
  GRANT_REFUSED: E(409, 'user', 'لا يمكنك منح ما لا تملكه.'),
  LAST_OWNER: E(409, 'user', 'لا بد أن يبقى للشركة مالك فعّال.'),
  LIMIT_REACHED: E(409, 'user', 'بلغت الحد المسموح.'),
  CODE_LEVEL_FULL: E(409, 'no', 'امتلأ هذا المستوى: لا مكان لرقم جديد تحت هذا الأب.'),
  MFA_ALREADY_ON: E(409, 'no', 'رمز الهاتف مفعّل.'),
  MFA_OFF: E(409, 'no', 'رمز الهاتف غير مفعّل.'),
  LOCK_TIMEOUT: E(409, 'auto', 'النظام مزدحم الآن. ستُعاد المحاولة.'),
  BODY_TOO_LARGE: E(413, 'no', 'الطلب كبير جداً.'),
  JSON_ONLY: E(415, 'no', 'الطلب مرفوض.'),
  FIELD_INVALID: E(422, 'no', 'قيمة غير صحيحة.'),
  VALIDATION: E(422, 'no', 'بيانات غير صحيحة.'),
  OPERATION_ID_REUSED: E(422, 'no', 'معرّف العملية مستعمل لعملية أخرى.'),
  OPERATION_TIME_INVALID: E(422, 'no', 'وقت الجهاز غير صحيح. اضبطه ثم أعد.'),
  CODE_INVALID: E(422, 'no', 'الرمز غير صحيح.'),
  DEVICE_KEY_INVALID: E(422, 'no', 'مفتاح الجهاز غير صالح.'),
  PIN_WEAK: E(422, 'no', 'الرمز سهل التخمين. اختر 6 أرقام غير متتالية ولا متكررة.'),
  PASSWORD_INVALID: E(422, 'no', 'كلمة المرور غير صالحة.'),
  PASSWORD_SHORT: E(422, 'no', 'كلمة المرور قصيرة: 12 حرفاً على الأقل.'),
  PASSWORD_LONG: E(422, 'no', 'كلمة المرور طويلة جداً.'),
  PASSWORD_WEAK: E(422, 'no', 'كلمة المرور سهلة التخمين.'),
  PASSWORD_COMMON: E(422, 'no', 'كلمة المرور شائعة.'),
  PASSWORD_PERSONAL: E(422, 'no', 'كلمة المرور تحوي اسمك أو بريدك.'),
  TOO_MANY: E(429, 'auto', 'محاولات كثيرة. انتظر قليلاً.'),
  INTERNAL: E(500, 'auto', 'حدث خطأ. سُجّل وسنراجعه.'),
  BUSY: E(503, 'auto', 'النظام مزدحم الآن. ستُعاد المحاولة.'),
  OUTCOME_UNKNOWN: E(503, 'auto', 'لم نعرف هل تمت العملية. اضغط «تحقق» ولا تكررها.'),
};

/** النتيجة مجهولة: أُرسل الأمر ولم يصل جواب. */
export class OutcomeUnknownError extends Error {}
/** لم يُرسل شيء (لا اتصال بالقاعدة). */
export class UnavailableError extends Error {}

// ما ترفعه دوالنا عمداً (RAISE). الرمز نفسه من غير RAISE خلل أو امتياز ناقص ⇒ 500.
const RAISED = {
  28000: 'COMPANY_FORBIDDEN', 42501: 'FORBIDDEN', P0002: 'NOT_FOUND', QDMFA: 'MFA_REQUIRED', QDRAU: 'REAUTH_REQUIRED', QDVIO: 'GRANT_REFUSED', QDSOD: 'SOD_CONFLICT',
  QDVER: 'VERSION_CONFLICT', QDSTA: 'STATE_CONFLICT', QDVAL: 'VALIDATION', QDTIM: 'OPERATION_TIME_INVALID', QDOPR: 'OPERATION_ID_REUSED', QDRON: 'SUBSCRIPTION_READ_ONLY', QDFUL: 'CODE_LEVEL_FULL', QDOPS: 'OPERATOR_SCOPE',
  23505: 'CONFLICT', 23514: 'VALIDATION', 22023: 'VALIDATION', 23503: 'VALIDATION', 54000: 'LIMIT_REACHED',
};
// من القاعدة نفسها ويُتوقع مع مدخل سليم الشكل: مرجع غير موجود، تكرار، ازدحام. قيد CHECK ليس هنا عمداً (L13).
const TRANSIENT = { '55P03': 'LOCK_TIMEOUT', 57014: 'BUSY', '40P01': 'LOCK_TIMEOUT', 40001: 'LOCK_TIMEOUT' };
const ENGINE = { 23505: 'CONFLICT', 23503: 'VALIDATION' };

const own = (map, key) => (Object.hasOwn(map, key ?? '') ? map[key] : undefined);

const ACCOUNTING_REASONS = new Set(['PERIOD_CLOSED', 'NO_PERIOD', 'LOCK_BACKWARD', 'SOURCE_DOCUMENT', 'ALREADY_REVERSED', 'REVERSAL_OF_REVERSAL',
  'YEAR_CLOSED', 'YEAR_NOT_READY', 'PREVIOUS_OPEN', 'LATER_CLOSED', 'CLOSE_BLOCKED', 'PERIOD_NOT_OPEN', 'PERIOD_NOT_CLOSED', 'FISCAL_YEAR_EXISTS', 'ALREADY_POSTED',
  'YEAR_CLOSE_TOO_LARGE', 'NO_ACCOUNT_FOR_ROLE', 'FX_RATE_MISSING', 'FX_RATE_STALE', 'FX_POLICY_MISSING', 'NO_ACCOUNTING_PROFILE',
  // R6-3B: التحويل في الطريق والمصروف والمسير
  'TRANSFER_RECEIVED', 'TRANSFER_CLOSED', 'EXPENSE_NOT_POSTED', 'EXPENSE_POSTED', 'RUN_PAID', 'RUN_NOT_APPROVED', 'RUN_NOT_DRAFT', 'NO_CAPABLE_APPROVER', 'DRAWER_EXISTS',
  // R6-3C: تسوية المصرف
  'BANK_FINISHED', 'BANK_NOT_FINISHED', 'BANK_DRAFT_EXISTS', 'BANK_MATCHED_AFTER_END', 'BANK_LINE_MATCHED', 'BANK_LINE_UNAVAILABLE', 'BANK_STATEMENT_TOTAL',
  'BANK_UNMATCHED_LINES', 'BANK_DIFF', 'BANK_NOT_LATEST', 'BANK_WAS_FINISHED', 'BANK_MATCHED', 'BANK_RECONCILED',
  // R6-4A: فاتورة الشراء
  'DUPLICATE_SUPPLIER_INVOICE', 'FX_RATE_DEVIATION', 'PAYMENT_APPROVAL_REQUIRED', 'NOT_POSTED', 'NO_POSTING_RULE',
  // R6-4B: أوامر الشراء، الاستلام، المطابقة الثلاثية، التكاليف الإضافية، والمرتجع
  'OVER_RECEIPT', 'ORDER_NOT_APPROVED', 'ALREADY_APPROVED', 'ALREADY_CLOSED', 'NOT_APPROVED', 'RECEIPT_INVOICED',
  'RECEIPT_QTY_EXCEEDED', 'MATCH_PRICE_DEVIATION', 'LC_NOT_CAPITALIZABLE', 'MEASURE_MISSING', 'MANUAL_SUM_MISMATCH',
  'STOCK_CHANGED_SINCE', 'RETURN_EXCEEDS', 'INVOICE_HAS_RETURNS', 'INVOICE_HAS_LANDED_COSTS', 'WAREHOUSE_FROZEN', 'STOCK_HELD']);
// R6-5: الوردية والدرج والموافقات والأسعار والميزان (سبب مسمّى تعرضه شاشة الكاشير برسالته)
export const POS_REASONS = new Set(['SHIFT_ALREADY_OPEN', 'CASHIER_HAS_SHIFT', 'SHIFT_PENDING', 'SHIFT_CLOSED', 'SHIFT_NOT_PENDING', 'SHIFT_NOT_YOURS', 'OPENING_REVIEWED',
  'COUNT_MISMATCH', 'OPEN_SHIFTS', 'NO_DRAWER', 'NO_DEFAULT_SAFE', 'EXCEEDS_DRAWER', 'CURRENCY_MISMATCH', 'POLICY_DENIED', 'APPROVAL_REQUIRED', 'APPROVAL_INVALID',
  'APPROVAL_USED', 'APPROVAL_PENDING', 'APPROVAL_EXPIRED', 'APPROVAL_CART_CHANGED', 'APPROVAL_ISSUED', 'APPROVAL_SELF', 'APPROVAL_OVER_CAP', 'LIST_INACTIVE',
  'ASSIGNMENT_INACTIVE', 'NO_PRICE', 'CODE_UNKNOWN', 'SCALE_PLU_UNKNOWN', 'NAME_TAKEN']);
// R6-6: البيع (سبب مسمّى تعرضه شاشة الكاشير وفاتورة المكتب برسالته)
export const SALES_REASONS = new Set(['QUOTE_STALE', 'CUSTOMER_REQUIRED', 'CREDIT_LIMIT', 'INSUFFICIENT_STOCK', 'NOT_AVAILABLE', 'NO_TERMINAL',
  'TERMINAL_INVALID', 'INVOICE_POSTED', 'REP_OVERLAP', 'RESERVATION_CLOSED', 'SERIAL_NOT_IN_STOCK', 'BELOW_RESERVED',
  // R6-7: المرتجع والاستبدال والفحص ورصيد الزبون
  'RETURN_QTY_EXCEEDED', 'RETURN_EXCEEDS_INVOICE', 'RETURN_OTHER_BRANCH', 'RETURN_COST_UNKNOWN', 'RETURN_POSTED', 'SERIAL_NOT_SOLD_HERE',
  'STORE_CREDIT_SHORT', 'INSPECT_QTY_EXCEEDED', 'WRITEDOWN_EXCEEDED', 'ALREADY_POSTED']);
// R6-8: الطلب والعربون والتجهيز والكشف والتسليم والراجع والدمج (سبب مسمّى تعرضه لوحة الطلبات برسالته)
export const ORDER_REASONS = new Set(['DEPOSIT_OPEN', 'ORDER_IN_PROGRESS', 'ORDER_CLOSED', 'ORDER_NOT_CONFIRMED', 'ORDER_FOR_DELIVERY', 'FORFEIT_TOO_EARLY',
  'REFUND_LIMIT', 'MERGE_POSTED', 'MANIFEST_SEALED', 'SCAN_UNKNOWN', 'SCAN_NOT_IN_ORDER', 'SCAN_EXCEEDS', 'SERIAL_REQUIRED', 'SHIPMENT_CLOSED',
  'SHIPMENT_NOT_OUT', 'SHIPMENT_NOT_PACKED', 'SHIPMENT_OUT', 'SHIPMENT_QTY_EXCEEDED',
  // R6-8B: 3PL
  'THREE_PL_WAREHOUSE_MISMATCH', 'SERIAL_NOT_ALLOWED_3PL', 'USE_3PL_DISPATCH', 'NOT_3PL_SHIPMENT',
  // R6-9: التوريد والاستثناءات والمطالبات
  'REMITTANCE_SEALED', 'EXCEPTION_CLOSED', 'SHIPMENT_ALREADY_SETTLED', 'REMITTANCE_NEGATIVE_NET', 'REMITTANCE_ZERO_AMOUNT',
  'CLAIM_OFFSET_EXCEEDS_BALANCE', 'CLAIM_COLLECT_EXCEEDS_BALANCE', 'SHORT_MUST_USE_WRITEOFF', 'INVALID_EXCEPTION_ACTION', 'NOT_A_SHORTAGE', 'COURIER_MISMATCH']);

/** أي خطأ ⇒ رمز من الجدول وتفاصيل آمنة. غير المعروف INTERNAL بلا تفاصيل. command: أخطاء قيود القاعدة ترد برمزها. */
export function classify(err, { command = false } = {}) {
  if (err instanceof OutcomeUnknownError) return { code: 'OUTCOME_UNKNOWN' };
  if (err instanceof UnavailableError || err instanceof BusyError) return { code: 'BUSY' };
  if (err instanceof ContextDeniedError) return { code: 'COMPANY_FORBIDDEN' };
  if (err instanceof AuthError || err instanceof HttpError) return Object.hasOwn(ERRORS, err.code) ? { code: err.code, field: err.field, ...(err.details ? { details: err.details } : {}) } : { code: 'INTERNAL' };
  const raised = err.routine === 'exec_stmt_raise';
  if (raised && err.constraint === 'company_has_owner') return { code: 'LAST_OWNER' };
  // خارج الأوامر يبقى ما كان: القرار وحده يُعلن.
  let code;
  if (command) code = own(TRANSIENT, err.code) ?? own(raised ? RAISED : ENGINE, err.code);
  else if (raised && ['28000', '42501', 'QDMFA', 'P0002', 'QDOPS'].includes(err.code)) code = RAISED[err.code];
  if (!code) return { code: 'INTERNAL' };
  const detail = String(err.detail ?? '');
  if (code === 'VERSION_CONFLICT') return { code, details: { currentVersion: Number(detail) } };
  if (code === 'OPERATION_TIME_INVALID') return { code, details: { serverTime: Number(detail) } };
  // R6-3: سبب الرفض ورقم السطر (HINT = السبب[:السطر]) لتعرض الواجهة جملة واضحة بدل «بيانات غير صحيحة».
  if (err.code === 'QDVAL') {
    const m = /^([A-Z_]+)(?::(\d+))?$/.exec(String(err.hint ?? ''));
    return m ? { code, field: detail, details: { reason: m[1], ...(m[2] ? { line: Number(m[2]) } : {}) } } : { code, field: detail };
  }
  if (code === 'GRANT_REFUSED') {
    const [reason, keys = ''] = detail.split(':');
    return { code, details: { reason, keys: keys.split(',').filter(Boolean) } };
  }
  // B3: قطعة الجرد المجهولة أو التي في مخزن آخر تُسمّى ومكانها، ليصححها العادّ.
  if (code === 'STATE_CONFLICT' && /^SERIAL_(UNKNOWN|ELSEWHERE):/.test(detail)) {
    const [reason, ...rest] = detail.split(':');
    return reason === 'SERIAL_UNKNOWN' ? { code, details: { reason, serial: rest.join(':') } } : { code, details: { reason, warehouse: rest[0], serial: rest.slice(1).join(':') } };
  }
  // B6 و0068: أسباب تعرضها الواجهة برسالة واضحة (رمز ثابت بلا بيانات): الجرد المتتبع يلزمه التجميد، وحد الطلبات المفتوحة، والفرع المورّد لا يشارك التوفر أو بلا مخزن بيع.
  // K2/K8/K17: قفل الوحدة الأساسية، والاسم المكرر في القاموس أو الحقول، والمعاينة المتغيرة قبل الحفظ.
  if (code === 'STATE_CONFLICT' && ['TRACKED_COUNT_NEEDS_FREEZE', 'REQUEST_LIMIT', 'BRANCH_NOT_SHARING', 'SUPPLIER_NO_WAREHOUSE',
    'BASE_UNIT_LOCKED', 'DUPLICATE_NAME', 'FIELD_LIMIT', 'IMPORT_CHANGED', 'IMPORT_HAS_ERRORS'].includes(detail)) return { code, details: { reason: detail } };
  // R6-3: أسباب الفترات والقيود؛ HINT يميّز ما يجمعه DETAIL (الفترة المقفلة نهائياً أو مبدئياً أو قفل الفرع).
  // R6-7: بوابة المرتجع تسمّي سياستها في HINT (return_late…) لتطلب الشاشة الموافقة الصحيحة.
  if (code === 'STATE_CONFLICT' && (POS_REASONS.has(detail) || SALES_REASONS.has(detail) || ORDER_REASONS.has(detail))) {
    const action = /^[a-z_]{3,40}$/.test(String(err.hint ?? '')) ? String(err.hint) : null;
    return { code, details: { reason: detail, ...(action ? { action } : {}) } };
  }
  if (code === 'STATE_CONFLICT' && ACCOUNTING_REASONS.has(detail)) {
    const m = /^([A-Z_]+)(?::(\d+))?$/.exec(String(err.hint ?? ''));
    return { code, details: { reason: m ? m[1] : detail, ...(m?.[2] ? { line: Number(m[2]) } : {}) } };
  }
  // R6-3C: المركز المالي للشركة كلها فقط (نطاق الفرع يُرفض بسبب مسمّى)
  if (code === 'FORBIDDEN' && detail === 'COMPANY_SCOPE_REQUIRED') return { code, details: { reason: detail } };
  if (code === 'SOD_CONFLICT') return { code, details: { pairs: String(err.message).replace(/^[^:]*: /, '').split(',') } };
  return { code };
}
