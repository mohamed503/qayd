# مجلد اللقطات المرجعية لخط الأساس (DS-00 Baseline Snapshots)

هذا المجلد مخصص لحفظ لقطات الشاشة المرجعية (قبل تعديلات نظام التصميم) للأسطح التالية عند تشغيلها محلياً على جهاز المالك:

- التطبيق الرئيسي (`frontend/index.html`) لكل ثيم (`t-emerald`, `t-violet`, `t-cloud`) في وضعي Light وDark، ولأحجام Mobile (`<768px`) وTablet (`768–1023px`) وDesktop (`>=1024px`).
- شاشة نقطة البيع (POS).
- لوحة إدارة المنصة (`frontend/admin.html`).
- الصفحة التسويقية (`frontend/landing.html`).
- المتجر العام (`frontend/storefront.html`).

**حالة بيئة الـ Sandbox:**  
تعذّر توليد اللقطات تلقائياً داخل بيئة الـ sandbox لأن Headless Chromium محجوب عن الوصول إلى `127.0.0.1` (`E2E_BROWSER_ENV_BLOCKED`).  
يمكن تشغيل الاختبار والتقاط اللقطات محلياً من جهاز المالك عبر:

```bash
npm run test:e2e
```
