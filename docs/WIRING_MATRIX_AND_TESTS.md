# جدول الربط الفعلي (UI ← API ← Persistence) — الإصدار v2.2

| العملية في الواجهة الأمامية | الزر / الحدث | مسار API المرتبط فعلياً | آلية الحماية والتخزين |
| :--- | :--- | :--- | :--- |
| إنشاء حساب مشروع | `#createAccountBtn` | `POST /api/auth/register` | `scryptSync` + مقفول على دور `owner` حصراً |
| تسجيل الدخول | `#apiLoginBtn` | `POST /api/auth/login` | `timingSafeEqual` + Bearer Token مشفّر |
| تسجيل الخروج | `#apiLogoutBtn` | `POST /api/auth/logout` | إبطال الجلسة فوراً وتفريغ الحالة النشطة |
| إضافة منتج + وصفة BOM | `#addMenuProductBtn` | `POST /api/products` | `Idempotency-Key` + `products` + `product_recipes` |
| تحديث منتج من حاسبة التسعير | `#pushCalcToStoreBtn` | `POST/PUT /api/products/:id` | تحديث السعر والتكلفة الدقيقة (3 خانات عشرية) |
| حذف منتج | `[data-del-prod]` | `DELETE /api/products/:id` | حذف من المصدر الدائم وتحديث الواجهة |
| إضافة صنف مخزون | `#addStockBtn` | `POST /api/inventory` | `inventory_items` |
| تعديل كمية مخزون (`+/-`) | `[data-stk-inc/dec]` | `PATCH /api/inventory/:id` | حفظ ذري على الخادم |
| تسجيل مشتريات من مورد | `#recordPurchaseBtn` | `POST /api/inventory/purchases` | `inventory_movements` + `suppliers` + `financial_ledger` |
| إنشاء / تعديل طلبية + عربون | `#saveOrderBtn` / `#cartToOrderBtn` | `POST /api/orders` · `PATCH /api/orders/:id` | `Idempotency-Key` + قيد عربون في `payments` |
| تسليم الطلبية وإصدار الفاتورة | `[data-adv-ord][data-next="delivered"]` | `POST /api/orders/:id/deliver` | قفل تزامن `withOrderLock` + `UNIQUE(order_id)` + خصم BOM |
| إلغاء / مرتجع طلبية | `[data-cancel-ord]` / `[data-return-ord]` | `POST /api/orders/:id/cancel` · `/return` | استرجاع مخزون مرة واحدة فقط + قيد مرتجع |
| حذف طلبية | `[data-del-ord]` | `DELETE /api/orders/:id` | حذف من المصدر الدائم |
| فاتورة مباشرة | `#addInvoiceBtn` | `POST /api/finance/invoices` | `Idempotency-Key` + `invoices` + `financial_ledger` |
| دفعة جزئية / تحصيل | `#confirmPaymentBtn` | `POST /api/finance/payments` | `Idempotency-Key` + تحديث الفاتورة والذمم والتدفق النقدي |
| تسجيل / حذف مصروف | `#addExpenseBtn` / `[data-del-exp]` | `POST/DELETE /api/finance/expenses` | فصل OpEx عن مشتريات المخزون |
| الديون / الأصول / الالتزامات | `#addBalanceBtn` | `POST /api/finance/balance-items` | تحديث الميزانية العمومية |
| الحملات التسويقية (CAC/ROAS) | `#addCampaignBtn` | `POST /api/marketing/campaigns` | `marketing_campaigns` |
| إعدادات المشروع / الأكاديمية / المحاكي / التحديات | `saveState()` | `PUT /api/project/settings` | مزامنة فورية للخادم عند الاتصال |
| النسخ الاحتياطي والاستعادة | `#exportBackupBtn` / `#importBackupInput` | `GET /api/backup/export` · `POST /api/backup/import` | ترحيل آمن v4→v5 وتعقيم XSS |

## ملاحظة صريحة حول اختبارات السحابة والمتصفح
- **اختبارات Node.js (`npm test`)**: نجحت **12/12 (0 Fail)** وتشمل التحقق من الربط، وتزامن 5 عمليات تسليم مع `orderLocks.size === 0`، وإعادة تشغيل الخادم بالكامل.
- **اختبار المتصفح الآلي (`tests/browser_e2e.py`)**: ملف Selenium/Chromium جاهز بالكامل داخل المشروع لتشغيله على جهازك المحلي (`python tests/browser_e2e.py`)؛ في بيئة الـ Sandbox الحالية يمنع العزل الشبكي متصفح Chromium من الاتصال بالمنافذ المحلية، لذا تم التحقق الآلي الكامل عبر خادم HTTP الحقيقي واختبار الربط `tests/wiring_and_resilience.test.js`.
- **Supabase السحابي الحي**: محول `SupabasePersistenceAdapter` يغطي الجداول الـ 16 بالكامل ويرفض الحفظ عند أي فشل بدون ابتلاع الأخطاء، ولم يُختبر ضد خادم Supabase سحابي حقيقي لعدم توفر إنترنت أو مفاتيح مشروع في هذه البيئة.
