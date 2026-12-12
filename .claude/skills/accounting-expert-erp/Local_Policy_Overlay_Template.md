# قالب طبقة السياسة المحاسبية والسياق المحلي
## Local Policy & Jurisdiction Overlay Template

> **الغرض:** فصل القواعد الدولية العامة (IFRS) عن القواعد المحلية والسياسات الداخلية الخاصة بكل منشأة أو دولة، بحيث لا يخترع الذكاء الاصطناعي نسب ضرائب أو استهلاك أو عملات. املأ هذا الملف (أو انسخه لكل مشروع/شركة) قبل التشغيل الإنتاجي.

```yaml
entity_profile:
  legal_entity_name: "[اسم الكيان القانوني]"
  country_jurisdiction: "[الدولة — مثال: ليبيا / السعودية / مصر]"
  business_type: "[تجارة تجزئة | تجارة جملة | خدمات | تصنيع | تجارة إلكترونية]"
  reporting_framework: "[IFRS | IFRS for SMEs | معايير محلية]"
  functional_currency: "[العملة الوظيفية — مثال: LYD | SAR | USD]"
  secondary_currencies: ["[مثال: USD, EUR]"]
  fiscal_year_start_month: 1

inventory_policy:
  inventory_system: "[Perpetual (جرد مستمر) | Periodic (جرد دوري)]"
  costing_formula: "[Moving Weighted Average | FIFO | Specific Identification]"
  allow_negative_stock: false
  use_grni_srbnb_clearing: true
  landed_cost_allocation_basis: "[حسب القيمة | حسب الكمية | حسب الوزن]"

tax_and_regulatory:
  vat_or_sales_tax_applicable: "[نعم / لا — حدد القانون والنسبة الرسمية فقط]"
  tax_rates:
    standard_rate: "[لا تخترع نسبة — أدخل النسبة القانونية المعتمدة أو N/A]"
    exempt_categories: []
  withholding_or_stamp_duty: "[اذكر القواعد المحلية إن وجدت أو N/A]"

ppe_and_capitalization:
  capitalization_threshold: "[الحد الأدنى للرسملة بالعملة الوظيفية]"
  default_depreciation_method: "[القسط الثابت | وحدات الإنتاج | الرصيد المتناقص]"
  asset_classes_useful_life_policy:
    - class: "[مثال: أجهزة حاسوب ونقاط بيع]"
      useful_life_years: "[حسب السياسة المعتمدة]"
    - class: "[مثال: أثاث وتجهيزات]"
      useful_life_years: "[حسب السياسة المعتمدة]"

controls_and_erp_governance:
  immutable_posted_entries: true
  allow_backdated_stock_reposting: "[نعم عبر Repost محكوم | لا]"
  period_lock_policy: "[إقفال شهري بعد المطابقة البنكية ومطابقة المخزون]"
  mandatory_dimensions: ["Branch", "Warehouse", "Cost Center"]
  bank_reconciliation_mode: "[Outstanding Receipts/Payments + Bank Suspense]"
```

## قاعدة تشغيل AI مع هذا الملف
- إذا كانت الحقول أعلاه غير مملوءة بقيم فعلية عند سؤال المستخدم، **لا تملأها من تخمينك**؛ بل ضعها في قسم «المعلومات الناقصة» أو اطلبها فقط إذا كانت تغيّر المعالجة المحاسبية للسؤال.
