/**
 * قوالب القطاعات المنزلية الليبية الـ 6 + نظام المتغيرات + حساب الطلب المسبق بالعملة الأجنبية (STEP 46)
 */

import { roundLYD, addLYD, subLYD, roundFX, convertFXToLYD, computeFXVarianceLYD, generateUUID } from './money.js';

export const BUSINESS_SECTORS = {
  food: {
    id: 'food',
    name: 'الأكل والحلويات والمخبوزات',
    shortName: 'أكل وحلويات',
    inventoryLabel: 'المخزون والوصفات (BOM)',
    orderLabel: 'الطلبيات والتجهيز',
    unitLabel: 'قطعة / بوكس',
    usesBom: true,
    usesVariants: false,
    usesPreOrder: false,
    usesCustomization: true,
    usesAppointments: false,
    usesWarranty: false,
  },
  fashion: {
    id: 'fashion',
    name: 'الملابس والعبايات والتفصيل',
    shortName: 'ملابس وعبايات',
    inventoryLabel: 'مخزون المقاسات والألوان',
    orderLabel: 'الطلبيات والتفصيل',
    unitLabel: 'قطعة',
    usesBom: false,
    usesVariants: true,
    usesPreOrder: true,
    usesCustomization: true,
    usesAppointments: false,
    usesWarranty: false,
  },
  preorder: {
    id: 'preorder',
    name: 'التجارة والطلب المسبق (تركيا / الصين / شي إن)',
    shortName: 'طلب مسبق واستيراد',
    inventoryLabel: 'المخزون والدفعات الواردة',
    orderLabel: 'الطلبات المسبقة والشحن',
    unitLabel: 'قطعة',
    usesBom: false,
    usesVariants: true,
    usesPreOrder: true,
    usesCustomization: false,
    usesAppointments: false,
    usesWarranty: false,
  },
  gifts: {
    id: 'gifts',
    name: 'العطور والهدايا والطباعة والمشغولات',
    shortName: 'عطور وهدايا وطباعة',
    inventoryLabel: 'الخامات والتغليف',
    orderLabel: 'طلبيات الهدايا والتخصيص',
    unitLabel: 'قطعة / طقم',
    usesBom: true,
    usesVariants: true,
    usesPreOrder: false,
    usesCustomization: true,
    usesAppointments: false,
    usesWarranty: false,
  },
  services: {
    id: 'services',
    name: 'الخدمات والمواعيد (تجميل، تصوير، تصميم، دروس)',
    shortName: 'خدمات وحجوزات',
    inventoryLabel: 'مستلزمات العمل (اختياري)',
    orderLabel: 'الحجوزات والمواعيد',
    unitLabel: 'جلسة / ساعة',
    usesBom: false,
    usesVariants: false,
    usesPreOrder: false,
    usesCustomization: true,
    usesAppointments: true,
    usesWarranty: false,
  },
  repairs: {
    id: 'repairs',
    name: 'الصيانة والورش المنزلية',
    shortName: 'صيانة وورش',
    inventoryLabel: 'قطع الغيار والمستلزمات',
    orderLabel: 'تذاكر الصيانة والضمان',
    unitLabel: 'تذكرة صيانة',
    usesBom: true,
    usesVariants: false,
    usesPreOrder: false,
    usesCustomization: true,
    usesAppointments: true,
    usesWarranty: true,
  },
  custom: {
    id: 'custom',
    name: 'نشاط عام / مخصص (أي مشروع آخر)',
    shortName: 'نشاط مخصص',
    inventoryLabel: 'المخزون والمنتجات',
    orderLabel: 'الطلبيات والمبيعات',
    unitLabel: 'وحدة / خدمة',
    usesBom: true,
    usesVariants: true,
    usesPreOrder: true,
    usesCustomization: true,
    usesAppointments: true,
    usesWarranty: true,
  },
};

export function getSectorConfig(sectorId) {
  return BUSINESS_SECTORS[sectorId] || BUSINESS_SECTORS.food;
}

export function normalizeProductVariants(rawVariants, fallbackPrice = 0) {
  if (!rawVariants) return [];
  let list = rawVariants;
  if (typeof rawVariants === 'string') {
    list = rawVariants
      .split(/[,،\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((label) => ({ label, price: fallbackPrice, stock: 0 }));
  }
  if (!Array.isArray(list)) return [];
  return list
    .map((v) => {
      if (typeof v === 'string') {
        const label = v.trim().slice(0, 60);
        if (!label) return null;
        return { id: generateUUID(), label, size: '', color: '', price: roundLYD(fallbackPrice, 3), stock: 0 };
      }
      if (!v || typeof v !== 'object') return null;
      const label = String(v.label || [v.size, v.color].filter(Boolean).join(' / ')).trim().slice(0, 60);
      if (!label) return null;
      return {
        id: v.id || generateUUID(),
        label,
        size: String(v.size || '').trim().slice(0, 30),
        color: String(v.color || '').trim().slice(0, 30),
        price: roundLYD(v.price != null && Number.isFinite(Number(v.price)) ? Number(v.price) : fallbackPrice, 3),
        stock: Math.max(0, Number(v.stock) || 0),
      };
    })
    .filter(Boolean)
    .slice(0, 50);
}

/**
 * حساب تكلفة الطلب المسبق بالعملة الأجنبية بدقة محاسبية حقيقية:
 * - العملة الأجنبية (USD/EUR/TRY) تُقرّب لخانتين عشريتين (سنت)
 * - المقابل بالدينار الليبي يُحسب بـ 3 خانات عشرية (مليم)
 * - يحسب فرق سعر الصرف الفعلي (FX Variance) إذا تغيّر السعر بين وقت التسعير ووقت الشراء
 */
export function computePreOrderCostLYD({
  fxAmount = 0,
  fxCurrency = 'USD',
  fxRate = 1,
  actualFxRate = null,
  intlShippingLYD = 0,
  localCustomsLYD = 0,
} = {}) {
  const curr = ['USD', 'EUR', 'TRY', 'LYD'].includes(String(fxCurrency || '').toUpperCase())
    ? String(fxCurrency).toUpperCase()
    : 'USD';
  const cleanFx = roundFX(Math.max(0, Number(fxAmount) || 0), curr);
  const quotedRate = curr === 'LYD' ? 1 : roundLYD(Math.max(0, Number(fxRate) || 0), 3);
  const effectiveRate = curr === 'LYD'
    ? 1
    : roundLYD(actualFxRate != null && Number(actualFxRate) > 0 ? Number(actualFxRate) : quotedRate, 3);

  const quotedBaseLYD = curr === 'LYD' ? roundLYD(cleanFx, 3) : convertFXToLYD(cleanFx, quotedRate);
  const actualBaseLYD = curr === 'LYD' ? roundLYD(cleanFx, 3) : convertFXToLYD(cleanFx, effectiveRate);
  const shipLYD = roundLYD(Math.max(0, Number(intlShippingLYD) || 0), 3);
  const customsLYD = roundLYD(Math.max(0, Number(localCustomsLYD) || 0), 3);
  const totalCostLYD = addLYD(addLYD(actualBaseLYD, shipLYD), customsLYD);
  // موجب = ربح فرق صرف (اشترينا بأرخص)، سالب = خسارة فرق صرف (ارتفع الدولار علينا)
  const fxVarianceLYD = curr === 'LYD' ? 0 : computeFXVarianceLYD(cleanFx, quotedRate, effectiveRate);

  return {
    fxCurrency: curr,
    fxAmount: cleanFx,
    fxRate: quotedRate,
    actualFxRate: effectiveRate,
    quotedBaseLYD,
    actualBaseLYD,
    intlShippingLYD: shipLYD,
    localCustomsLYD: customsLYD,
    totalCostLYD,
    fxVarianceLYD,
  };
}
