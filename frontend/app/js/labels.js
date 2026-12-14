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
  // R6-3 الجزء ب
  ACCOUNT_TYPE: 'نوع الحساب لا يناسب هذا المستند (المصروف على حسابات المصروفات فقط).',
  CURRENCY_MISMATCH: 'الخزينتان بعملتين مختلفتين. استعمل «صرف العملة» بدل التحويل.',
  SAME_CURRENCY: 'الخزينتان بالعملة نفسها. استعمل «تحويل الخزائن» بدل صرف العملة.',
  TREASURY_BRANCH: 'الخزينتان يجب أن تكونا مختلفتين وفي فرع المستند نفسه.',
  FX_DEVIATION: 'سعر الصرف الفعلي يبتعد عن السعر المعتمد أكثر من حد سياسة العملة.',
  ADJUSTMENT_NEEDS_INVOICE: 'سطر العمولة أو الخصم أو التقريب يحتاج تخصيصاً على فاتورة في السند نفسه.',
  ADJUSTMENT_EXCEEDS: 'سطر التسوية أكبر من المتبقي على الفواتير المخصصة.',
  BEFORE_DOCUMENT: 'تاريخ العكس قبل تاريخ المستند نفسه.',
  EXCEEDS_ADVANCE: 'المبلغ أكبر من المتبقي على سلف الموظف بعد ما حُجز في مسيرات لم تُصرف.',
  TRANSFER_RECEIVED: 'التحويل استُلم، فلا يُلغى ولا يُرفض. صحّحه بتحويل معاكس.',
  TRANSFER_CLOSED: 'التحويل أُلغي أو رُفض من قبل.',
  EXPENSE_NOT_POSTED: 'المصروف ليس مُرحَّلاً (معلق أو معكوس)، فلا يُعكس.',
  EXPENSE_POSTED: 'المصروف مُرحَّل، فلا يُعدَّل. اعكسه وأنشئ غيره.',
  RUN_PAID: 'المسير صُرف، فلا يُلغى اعتماده.',
  RUN_NOT_APPROVED: 'المسير ليس معتمداً.',
  RUN_NOT_DRAFT: 'المسير ليس مسودة.',
  CREDIT_LIMIT: 'العملية تتجاوز حد ائتمان الطرف.',
  DRAWER_EXISTS: 'لنقطة البيع درج من قبل.',
  NO_CAPABLE_APPROVER: 'عدد المعتمدين المطلوب أكبر من عدد من يملكون صلاحية الاعتماد.',
  NO_POSTING_RULE: 'لا قاعدة ترحيل لهذه العملية.',
  // R6-3C: التقارير وتسوية المصرف
  COMPANY_SCOPE_REQUIRED: 'قائمة المركز المالي للشركة كلها، ونطاق صلاحيتك فرع فقط. يمكنك قراءة ميزان المراجعة وقائمة الدخل لفرعك.',
  BANK_NOT_BANK: 'التسوية للخزائن من نوع «حساب مصرفي» فقط.',
  BANK_FOREIGN_CURRENCY: 'تسوية المصرف متاحة الآن للحسابات المصرفية بعملة الشركة فقط.',
  BANK_DATES: 'تاريخ نهاية الكشف قبل بدايته.',
  BANK_OVERLAP: 'الكشف يجب أن يبدأ بعد نهاية آخر تسوية لهذا الحساب.',
  BANK_DRAFT_EXISTS: 'لهذا الحساب تسوية مفتوحة. أنهِها أو احذفها قبل فتح غيرها.',
  BANK_OPENING_LOCKED: 'رصيد أول الكشف هو رصيد آخر التسوية السابقة، فلا يُغيَّر هنا.',
  BANK_MATCHED_AFTER_END: 'في التسوية مطابقة لحركة بعد التاريخ الجديد. فكّها أولاً.',
  BANK_AMOUNT: 'المبلغ غير صحيح.',
  BANK_LINE: 'سطر الكشف ناقص: التاريخ والمبلغ مطلوبان، والمبلغ لا يكون صفراً.',
  BANK_LINE_MATCHED: 'السطر مطابَق. فكّ المطابقة أولاً.',
  BANK_LINE_UNAVAILABLE: 'أحد السطور المختارة مطابَق من قبل أو خارج هذه التسوية أو مستبعد.',
  BANK_MATCH_EMPTY: 'اختر سطراً من الكشف وحركة من الدفتر على الأقل.',
  BANK_MATCH_SUM: 'مجموع سطور الكشف المختارة لا يساوي مجموع حركات الدفتر المختارة.',
  BANK_STATEMENT_TOTAL: 'رصيد أول الكشف مع سطوره لا يساوي رصيد آخره. راجع السطور أو الرصيدين.',
  BANK_UNMATCHED_LINES: 'في الكشف سطور غير مطابَقة. طابِقها أو سجّل حركتها في الدفتر أو استبعدها.',
  BANK_DIFF: 'الفرق ليس صفراً، فلا تُنهى التسوية.',
  BANK_FINISHED: 'التسوية منتهية. أعد فتحها أولاً إن كان التعديل لازماً.',
  BANK_NOT_FINISHED: 'التسوية ليست منتهية.',
  BANK_NOT_LATEST: 'تُعاد فتح آخر تسوية للحساب فقط.',
  BANK_WAS_FINISHED: 'التسوية أُنهيت من قبل، فلا تُحذف. يمكن إعادة فتحها وتعديلها.',
  BANK_MATCHED: 'القيد مطابَق في تسوية مصرف مفتوحة. فكّ المطابقة قبل عكسه.',
  BANK_RECONCILED: 'القيد داخل تسوية مصرف منتهية. أعد فتح التسوية وفكّ المطابقة قبل عكسه.',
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
