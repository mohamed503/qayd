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
