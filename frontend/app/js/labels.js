// أسماء عربية لقيم القاعدة الثابتة (CHECK في الترحيلات). قيمة غير معروفة تُعرض كما هي بدل أن تختفي.
const STATUS = { active: 'نشط', inactive: 'موقوف' };
const WAREHOUSE_KIND = { sales: 'بيع', central: 'رئيسي', transit: 'بضاعة في الطريق', quarantine: 'حجر', damaged: 'تالف' };
const PRODUCT_KIND = { goods: 'بضاعة', material: 'خامة', service: 'خدمة' };
const ACCOUNT_TYPE = { asset: 'أصول', liability: 'خصوم', equity: 'حقوق ملكية', income: 'إيرادات', expense: 'مصروفات' };

const pick = (table) => (value) => table[value] ?? String(value ?? '');
export const statusLabel = pick(STATUS);
export const warehouseKindLabel = pick(WAREHOUSE_KIND);
export const productKindLabel = pick(PRODUCT_KIND);
export const accountTypeLabel = pick(ACCOUNT_TYPE);

// R6-3: أسباب رفض العمليات المحاسبية كما يرجعها الخادم في details.reason (وقد يرافقها رقم السطر details.line).
const ACCOUNTING_REASON = {
  UNBALANCED: 'القيد غير متوازن: مجموع المدين لا يساوي مجموع الدائن.',
  DIMENSION_NOT_REQUIRED: 'هذا البُعد ليس إلزامياً على الحساب، فلا شيء يُلغى.',
  LINE_COUNT: 'المستند يحتاج سطوراً (القيد سطرين على الأقل).',
  BOTH_SIDES: 'في السطر مدين ودائن معاً. اكتب أحدهما فقط.',
  NO_AMOUNT: 'السطر بلا مبلغ أكبر من صفر.',
  LINE_SHAPE: 'بيانات السطر ناقصة أو غير صحيحة.',
  ACCOUNT_MISSING: 'اختر حساباً للسطر.',
  BRANCH_MISSING: 'اختر فرع السطر.',
  GROUP_ACCOUNT: 'الحساب تجميعي، والقيد على الحسابات الترحيلية فقط.',
  ACCOUNT_INACTIVE: 'الحساب موقوف. فعّله من دليل الحسابات أو اختر غيره.',
  CONTROL_ACCOUNT: 'الحساب رقابي (خزينة أو ذمم أو مخزون) يتحرك بمستنداته فقط، لا بقيد يدوي.',
  BRANCH_INACTIVE: 'الفرع موقوف.',
  COST_CENTER_INACTIVE: 'مركز التكلفة موقوف أو غير موجود.',
  DIMENSION_REQUIRED: 'الحساب يتطلب بُعداً إلزامياً لم يُحدَّد في السطر.',
  PERIOD_CLOSED: 'الفترة مقفلة، فلا ترحيل بتاريخها.',
  SOFT_CLOSED: 'الفترة مقفلة مبدئياً، ويُقبل فيها القيد اليدوي فقط.',
  BRANCH_LOCKED: 'الفرع مقفل حتى هذا التاريخ، فلا ترحيل بتاريخ قبله.',
  NO_PERIOD: 'لا سنة مالية مفتوحة لهذا التاريخ.',
  LOCK_BACKWARD: 'قفل الفرع لا يرجع إلى تاريخ أقدم من قفله الحالي.',
  ALREADY_REVERSED: 'هذا القيد عُكس من قبل.',
  REVERSAL_OF_REVERSAL: 'قيد العكس لا يُعكس. رحّل قيداً جديداً إن لزم.',
  SOURCE_DOCUMENT: 'هذا القيد آلي من مستند، ويُصحَّح بعكس مستنده.',
  ALREADY_POSTED: 'المستند مُرحَّل من قبل.',
  YEAR_CLOSED: 'السنة المالية مقفلة.',
  YEAR_NOT_READY: 'أقفل كل فترات السنة أولاً، ثم أقفل السنة.',
  PREVIOUS_OPEN: 'فترة سابقة ما زالت مفتوحة. الإقفال بالترتيب.',
  LATER_CLOSED: 'فترة أو سنة لاحقة مقفلة. أعد فتحها أولاً.',
  CLOSE_BLOCKED: 'قائمة الفحص فيها بنود تمنع الإقفال.',
  PERIOD_NOT_OPEN: 'الفترة ليست مفتوحة.',
  PERIOD_NOT_CLOSED: 'الفترة ليست مقفلة.',
  FISCAL_YEAR_EXISTS: 'السنة المالية موجودة.',
  YEAR_CLOSE_TOO_LARGE: 'إقفال السنة أكبر من أن يتم دفعة واحدة. أعد المحاولة بعد قليل.',
  NO_ACCOUNT_FOR_ROLE: 'لا حساب محدد لهذا النوع في قواعد الترحيل.',
  FX_RATE_MISSING: 'لا سعر صرف معتمد لهذه العملة في ذلك اليوم.',
  FX_RATE_STALE: 'سعر الصرف المعتمد أقدم من المسموح.',
  FX_POLICY_MISSING: 'لا سياسة صرف لهذه العملة بعد.',
  NO_ACCOUNTING_PROFILE: 'الشركة بلا إعداد محاسبي.',
  FIELD_INVALID: 'بيانات السطر غير صحيحة.',
};

/** جملة عربية لخطأ عملية محاسبية: السبب المحدد (مع رقم السطر) إن وُجد، وإلا رسالة الخادم. */
export function accountingError(err) {
  if (!err) return '';
  if (err.code === 'MFA_REQUIRED') return 'هذه العملية تحتاج دخولاً بالتحقق الثنائي. فعّله من «حسابي» ثم سجّل الدخول من جديد.';
  if (err.code === 'VERSION_CONFLICT') return 'عدّل أحدٌ هذا المستند بعد فتحه. أعد فتحه ثم كرّر.';
  const reason = err.details?.reason;
  const text = reason && ACCOUNTING_REASON[reason];
  if (!text) return err.message;
  return err.details?.line ? `السطر ${err.details.line}: ${text}` : text;
}
