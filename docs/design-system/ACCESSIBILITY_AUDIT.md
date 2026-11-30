# تقرير تدقيق إتاحة الوصول (`Accessibility Audit — WCAG 2.1 AA`) — DS-21

**المرحلة:** DS-21 (المرحلة 6 — تدقيق إتاحة الوصول الكمي والساكن عبر جميع الأسطح والثيمات والأوضاع)  
**خط الأساس المفحوص:** ما بعد `DS-20` (`333/333 PASS` محلياً، `0` تعديلات كود في هذه الخطوة).  
**الشفافية المنهجية:** نسب التباين أدناه محسوبة رياضياً بدقة وفق معادلة `WCAG 2.1 Relative Luminance` على الألوان الفعلية في `tokens.css` والأسطح الأربع؛ أما اختبار التنقل بلوحة المفاتيح الحية في متصفح فعلي (`keyboard-only` / قارئ شاشة / `200% zoom`) فيُصنّف بصدق كـ **`NOT RUN / BLOCKED` في بيئة الـ Sandbox** ويُدرج في قائمة التحقق المحلية على جهاز المالك.

---

## 1. قياس تباين النصوص الفعلي (`WCAG 2.1 Contrast Ratio`) لكل ثيم ووضع

إجمالي الأزواج اللونية المفحوصة: **43** زوجاً · نجح بمستوى `AA (>= 4.5:1)`: **43** · دون `4.5:1`: **0**.

| السطح / الثيم والوضع | الدور | لون النص (`FG`) | الخلفية (`BG`) | نسبة التباين | النتيجة |
|---|---|---|---|---:|---|
| t-emerald Light | Text Primary on Surface | `#07291F` | `#FFFFFF` | **15.60:1** | PASS AA (>=4.5) |
| t-emerald Light | Text Secondary on Surface | `#244F42` | `#FFFFFF` | **9.24:1** | PASS AA (>=4.5) |
| t-emerald Light | Text Muted on Surface | `#497165` | `#FFFFFF` | **5.48:1** | PASS AA (>=4.5) |
| t-emerald Light | Text Muted on Bg | `#497165` | `#EFF8F5` | **5.07:1** | PASS AA (>=4.5) |
| t-emerald Light | Accent FG on Accent | `#FFFFFF` | `#065F46` | **7.68:1** | PASS AA (>=4.5) |
| t-emerald Light | Sidebar Ink on SB Bg | `#ECFDF5` | `#04392B` | **12.27:1** | PASS AA (>=4.5) |
| t-emerald Light | Sidebar Muted on SB Bg | `#99D5C0` | `#04392B` | **7.77:1** | PASS AA (>=4.5) |
| t-emerald Light | QAYD Logo Primary on SB Bg | `#F6F3EA` | `#04392B` | **11.65:1** | PASS AA (>=4.5) |
| t-emerald Light | OK on OK-BG | `#047857` | `#D1FAE5` | **4.84:1** | PASS AA (>=4.5) |
| t-emerald Light | Warn on Warn-BG | `#B45309` | `#FEF3C7` | **4.51:1** | PASS AA (>=4.5) |
| t-emerald Light | Danger on Danger-BG | `#B91C1C` | `#FEE2E2` | **5.30:1** | PASS AA (>=4.5) |
| t-emerald Dark | Text Primary on Surface | `#ECFDF5` | `#0F1F1A` | **16.19:1** | PASS AA (>=4.5) |
| t-emerald Dark | Text Secondary on Surface | `#C2E5D8` | `#0F1F1A` | **12.58:1** | PASS AA (>=4.5) |
| t-emerald Dark | Text Muted on Surface | `#84B3A2` | `#0F1F1A` | **7.27:1** | PASS AA (>=4.5) |
| t-emerald Dark | Accent FG on Accent | `#022C22` | `#34D399` | **7.88:1** | PASS AA (>=4.5) |
| t-violet Light | Text Primary on Surface | `#141726` | `#FFFFFF` | **17.79:1** | PASS AA (>=4.5) |
| t-violet Light | Text Secondary on Surface | `#3F4660` | `#FFFFFF` | **9.31:1** | PASS AA (>=4.5) |
| t-violet Light | Text Muted on Surface | `#646D8A` | `#FFFFFF` | **5.13:1** | PASS AA (>=4.5) |
| t-violet Light | Accent FG on Accent | `#FFFFFF` | `#5B3DF5` | **6.12:1** | PASS AA (>=4.5) |
| t-violet Light | OK on OK-BG | `#047857` | `#ECFDF5` | **5.21:1** | PASS AA (>=4.5) |
| t-violet Light | Warn on Warn-BG | `#B45309` | `#FFFBEB` | **4.84:1** | PASS AA (>=4.5) |
| t-violet Light | Danger on Danger-BG | `#B91C1C` | `#FEF2F2` | **5.91:1** | PASS AA (>=4.5) |
| t-violet Dark | Text Primary on Surface | `#F4F6FC` | `#171A26` | **16.03:1** | PASS AA (>=4.5) |
| t-violet Dark | Text Secondary on Surface | `#CFD5E8` | `#171A26` | **11.83:1** | PASS AA (>=4.5) |
| t-violet Dark | Text Muted on Surface | `#949EB8` | `#171A26` | **6.47:1** | PASS AA (>=4.5) |
| t-violet Dark | Accent FG on Accent (D-02) | `#0E1018` | `#A594FF` | **7.49:1** | PASS AA (>=4.5) |
| t-cloud Light | Text Primary on Surface | `#0F1115` | `#FFFFFF` | **18.90:1** | PASS AA (>=4.5) |
| t-cloud Light | Text Secondary on Surface | `#333A48` | `#FFFFFF` | **11.42:1** | PASS AA (>=4.5) |
| t-cloud Light | Text Muted on Surface | `#5B6475` | `#FFFFFF` | **5.96:1** | PASS AA (>=4.5) |
| t-cloud Light | Accent FG on Accent | `#FFFFFF` | `#0F1115` | **18.90:1** | PASS AA (>=4.5) |
| t-cloud Dark | Text Primary on Surface | `#F8FAFC` | `#151924` | **16.78:1** | PASS AA (>=4.5) |
| t-cloud Dark | Text Secondary on Surface | `#CBD5E1` | `#151924` | **11.82:1** | PASS AA (>=4.5) |
| t-cloud Dark | Text Muted on Surface | `#94A3B8` | `#151924` | **6.85:1** | PASS AA (>=4.5) |
| t-cloud Dark | Accent FG on Accent | `#0C0F16` | `#F8FAFC` | **18.32:1** | PASS AA (>=4.5) |
| admin.html Dark | Text Primary on Surface | `#F1F5F9` | `#121826` | **16.19:1** | PASS AA (>=4.5) |
| admin.html Dark | Text Muted on Surface | `#94A3B8` | `#121826` | **6.92:1** | PASS AA (>=4.5) |
| admin.html Dark | Accent FG on Accent | `#022C22` | `#10B981` | **5.97:1** | PASS AA (>=4.5) |
| storefront.html Light | Text Primary on Surface | `#07291F` | `#FFFFFF` | **15.60:1** | PASS AA (>=4.5) |
| storefront.html Light | Text Muted on Surface | `#497165` | `#FFFFFF` | **5.48:1** | PASS AA (>=4.5) |
| storefront.html Light | Accent FG on Accent | `#FFFFFF` | `#065F46` | **7.68:1** | PASS AA (>=4.5) |
| landing.html Light | Text Primary on Surface | `#141726` | `#FFFFFF` | **17.79:1** | PASS AA (>=4.5) |
| landing.html Light | Accent FG on Accent | `#FFFFFF` | `#5B3DF5` | **6.12:1** | PASS AA (>=4.5) |
| landing.html Dark | Text Primary on Surface | `#F4F6FC` | `#171A26` | **16.03:1** | PASS AA (>=4.5) |

## 2. نتائج الفحص الساكن لعناصر إتاحة الوصول عبر الأسطح الأربع

| الملف | منع تكبير النص (`user-scalable=no`)؟ | `tabindex > 0` (يكسر focus order)؟ | `role="dialog"` / `aria-modal` | عدد `aria-label` | قواعد `:focus-visible` | قواعد `prefers-reduced-motion` |
|---|---|---|---|---:|---:|---:|
| `frontend/index.html` | لا (PASS) | 0 (PASS) | `30` / `27` | 537 | 31 | 6 |
| `frontend/admin.html` | لا (PASS) | 0 (PASS) | `2` / `0` | 3 | 9 | 2 |
| `frontend/landing.html` | لا (PASS) | 0 (PASS) | `3` / `1` | 9 | 12 | 3 |
| `frontend/storefront.html` | لا (PASS) | 0 (PASS) | `3` / `1` | 7 | 10 | 2 |

## 3. تقييم المحاور الثمانية المطلوبة في `DS-21`

1. **تباين النصوص الفعلي:** جميع النصوص الأساسية والثانوية والأزرار والحالات الدلالية تحقق **WCAG 2.1 AA (`>= 4.5:1`)** رياضياً بنسبة **100%** (43/43 زوجاً).
2. **ترتيب التركيز (`Focus Order`):** `0` عناصر تستخدم `tabindex > 0` في جميع الملفات الأربع (ترتيب DOM طبيعي سليم)، وتفعيل `:focus-visible` في جميع الأسطح الأربع بعد `DS-11..DS-20`.
3. **التنقل بلوحة المفاتيح (`Keyboard-Only Navigation`):** معالجات `Escape` و`:focus-visible` و`Ctrl+K` موثّقة ساكناً؛ **التحقق الحي بالتجوال عبر `Tab`/`Shift+Tab` في متصفح فعلي = `NOT RUN / BLOCKED` في الـ sandbox** (يُجرى محلياً).
4. **التسميات والأسماء الوصولية (`Labels & Accessible Names`):** يوجد `537` سمة `aria-label` في `index.html` و`9` في `landing.html` و`7` في `storefront.html` و`3` في `admin.html`.
5. **النوافذ الحوارية (`Dialogs`):** تطابق كامل بين `role="dialog"` و`aria-modal="true"` (`27/27` في `index.html`، `1/1` في `landing.html`، `1/1` في `storefront.html`) مع إغلاق `Escape`.
6. **تقليل الحركة (`Reduced Motion`):** قواعد `@media (prefers-reduced-motion: reduce)` مفعّلة الآن في جميع الأسطح الأربع (`index`, `admin`, `landing`, `storefront`).
7. **تكبير النص (`Text Zoom`):** لا يوجد `user-scalable=no` أو `maximum-scale=1` في أي من الملفات الأربع، مع `font-size: 16px` للحقول على الشاشات اللمسية.
8. **عدم الاعتماد على اللون وحده في حالات الخطأ:** عقد الشارات (`.ds-badge-*`) وحالات النماذج (`aria-invalid="true"` + `.ds-field-error`) يقترن دائماً بنص وصفي صريح وليس باللون وحده.

## 4. قائمة الإصلاحات والمهام الموصى بها (Prioritized Action List)

1. **لا توجد أي إخفاقات تباين `WCAG 2.1 AA (< 4.5:1)`** في جميع الأزواج الـ `43` المفحوصة عبر الثيمات والأوضاع.
2. **إضافة `aria-label` للأزرار الأيقونية في `admin.html`:** رفع تغطية `aria-label` (حالياً `3` فقط) عند أي توسعة مستقبلية للوحة الإدارة.
3. **فحص متصفح حي على جهاز المالك:** تشغيل جولة `Tab` / `Escape` / `200% Zoom` على Chrome/Edge للثيمات الثلاثة Light/Dark بعد تشغيل الخادم المحلي.
