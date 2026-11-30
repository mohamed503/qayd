# DB-ARCHITECTURE.md — التصميم العلائقي القابل للتوسع (المشرف)

> **الحالة: مسودة غير معتمدة.** تهمل نطاق المجموعة/الشركة والأجهزة وFX والموافقات. لا تُنفَّذ. تُستبدل بمخرجات R2 (راجع `PLAN-REVIEW.md`).

**قرار المالك:** قاعدة بيانات حقيقية قابلة للتوسع وسريعة. **أُلغي** قرار «الوثيقة الواحدة» في المراجعة 002.
الحالة: تصميم مرجعي لم يُنفَّذ. الأرقام أهداف تُثبت بالقياس.

## 1. المبادئ الملزمة
1. PostgreSQL هو مصدر الحقيقة. الخادم **بلا حالة**: لا `tenantStates` ولا تحميل متجر كامل في الذاكرة.
2. كل عملية تجارية = **أمر واحد في معاملة واحدة** يلمس صفوفها فقط. لا لقطات ولا حذف وإعادة إدراج.
3. المخزون والمحاسبة **دفاتر append-only**؛ التصحيح بقيد أو حركة عكسية. الأرصدة جداول مشتقة تُحدَّث في المعاملة نفسها، ويمكن إعادة بنائها من الدفتر بفرق صفر.
4. سلامة البيانات بقيود القاعدة (`FK/CHECK/UNIQUE/EXCLUDE`) قبل كود التطبيق.
5. كل جدول مستأجر: `PRIMARY KEY (project_id, id)` وكل FK مركّب `(project_id, x_id)`، فيستحيل الربط بين متجرين.
6. المال `NUMERIC(18,3)` للعملة الأساس؛ الكمية `NUMERIC(18,4)`؛ سعر الصرف `NUMERIC(18,8)`. لا `float`.
7. المعرّفات UUIDv7 تولَّد في التطبيق (مرتبة زمنياً، أرفق بالفهارس من v4).
8. `JSONB` مسموح فقط: تفضيلات واجهة، حمولة تدقيق، رد خام من مزوّد، نسخة طباعة ثابتة. **ممنوع** للمال والكمية والحالة والعلاقات.
9. الحذف: كيان بلا تاريخ يُحذف؛ كيان له تاريخ يُؤرشف `archived_at`. المستند المالي لا يُحذف أبداً.

## 2. النماذج

### المنصة
`projects`, `project_members`, `roles/permissions`, `branches`, `warehouses`, `project_settings` (أعمدة مكتوبة + `ui_prefs jsonb`)،
`idempotency_keys(project_id, scope, key, request_hash, status, response, expires_at)`،
`document_sequences(project_id, doc_type, fiscal_year, next_no)`، `outbox_events`، `audit_log` (append-only).

### الكتالوج
`categories` (parent_id، عمق ≤3) · `products` · `product_variants` (**كل مُباع له متغير؛ المنتج البسيط له متغير افتراضي**، فمسار البيع واحد) ·
`attributes`, `attribute_values`, `variant_attribute_values` (بدل `attributes_json`) · `variant_barcodes` (فريد لكل متجر) · `variant_prices` (قائمة سعر، من/إلى).
منع تكرار التركيبة: `variant_signature` محسوبة من القيم المرتبة + `UNIQUE(project_id, product_id, signature) WHERE archived_at IS NULL`.

### المخزون
- `stock_items`: كيان مخزني موحّد (`kind: material|finished`)، وتشير إليه المتغيرات والمواد الخام. **دفتر واحد للكل** (يُنهي F15 من جذوره).
- `stock_movements` (append-only): `warehouse_id, stock_item_id, qty_delta, unit_cost, ref_type, ref_id, ref_line, reverses_id, occurred_at`. `UNIQUE(project_id, ref_type, ref_id, ref_line, kind)` يمنع الخصم المزدوج.
- `stock_balances`: PK `(project_id, warehouse_id, stock_item_id)`؛ `on_hand, reserved, avg_cost, version`؛ `CHECK (reserved >= 0 AND on_hand >= reserved)`.
- `stock_reservations`, `stock_transfers/_lines`, `stock_counts/_lines`, `bom_lines`.

### الأطراف
`customers`, `suppliers`, `couriers`, `party_addresses`، بحث عربي بعمود مُطبَّع + `pg_trgm`.

### المبيعات والمشتريات
`orders/_lines/order_status_history` · `sales_invoices/_lines` · `sales_returns/_lines` · `purchase_invoices/_lines` · `supplier_returns/_lines` ·
`payments` + `payment_allocations` (الدفعة توزَّع على عدة فواتير؛ لا رصيد يُكتب يدوياً). البنود تحفظ لقطة السعر والتكلفة والضريبة وقت البيع.

### نقطة البيع
`pos_shifts` (فهرس فريد جزئي: وردية مفتوحة واحدة لكل مستخدم) · `pos_cash_events` · `held_carts/_lines`. بيع POS = `sales_invoice` بقناة `pos`، لا مسار مستقل.

### المحاسبة
`accounts` · `fiscal_periods` · `journal_entries` · `journal_lines` · `account_period_balances`.
- السطر: `CHECK ((debit=0) <> (credit=0))` وكلاهما ≥ 0.
- التوازن: `CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED`.
- المرحَّل غير قابل للتعديل، والفترة المقفلة مرفوضة في القاعدة.
- `UNIQUE(project_id, source_type, source_id, posting_kind)`: المستند لا يُرحَّل مرتين.

### الخدمات والبقية
`appointments` بـ `EXCLUDE USING gist (project_id WITH =, staff_id WITH =, tstzrange(start_at,end_at) WITH &&) WHERE (status IN (...))` يمنع الحجز المتداخل · `repair_tickets/_parts` (القطع حركات مخزون) · الموظفون والسلف والرواتب · التسويق · SaaS.

## 3. طبقة الأوامر
دوال PL/pgSQL `cmd_*`: `pos_checkout, order_create, order_deliver, sale_return, purchase_receive, stock_transfer_ship/receive, stock_count_post, payment_record, journal_post, journal_reverse, repair_*`.
كل أمر: تحقق الدور والصلاحية ← `idempotency_keys` (بصمة الطلب) ← أقفال بترتيب ثابت ← كتابة المستند والحركات والأرصدة والقيد ← `outbox` + تدقيق ← حفظ الرد.
**ترتيب الأقفال (لا استثناء، لمنع deadlock):** idempotency ← المستند/الوردية ← `stock_balances` بترتيب `(warehouse_id, stock_item_id)` ← `account_period_balances` بترتيب الحساب ← `document_sequences` أخيراً.
الحسابات الصرفة في `src/core` (WAC، التقريب، الضريبة) تبقى **مرجعاً للاختبار التفاضلي** مقابل SQL.

## 4. القراءة
- نهايات لكل شاشة بترقيم **keyset** `(created_at,id)`، لا `OFFSET` ولا `GET /api/project/state` الكامل.
- فهارس تبدأ بـ `project_id` ومطابقة للاستعلام الفعلي، وجزئية للحالات المفتوحة. لا فهرس بلا `EXPLAIN (ANALYZE, BUFFERS)`.
- لوحات القيادة من `daily_sales_rollup` وما يشبهه، تُحدَّث من `outbox` وقابلة لإعادة البناء.
- التقسيم (partitioning): لا تقسيم مبكر. المفاتيح تسمح به لاحقاً، ويُقرَّر بالقياس لـ `stock_movements`, `journal_lines`, `audit_log`.
- RLS مفعّلة، والكتابة عبر الأوامر فقط. `search_path` ثابت، وصلاحيات صريحة.

## 5. ميزانية الأداء (تُثبت بالقياس)
بيانات: 500 متجر، أكبرها 50 ألف متغير و300 ألف فاتورة و2 مليون حركة؛ الإجمالي 10 ملايين حركة.
| العملية | هدف p95 (زمن القاعدة) |
|---|---:|
| باركود ← متغير وسعر ورصيد | 10ms |
| `pos_checkout` بعشرة بنود | 100ms |
| بحث عربي في المنتجات | 60ms |
| صفحة فواتير (50) في أي عمق | 40ms |
| كشف عميل سنة | 100ms |
| ميزان مراجعة سنة | 200ms |
تزامن: 50 عملية على آخر قطعة ⇒ نجاح واحد بالضبط، ولا رصيد سالب ولا deadlock غير معالج. والأداء لا يتدهور جوهرياً بين 1 و10 ملايين حركة (مسارات الفهرس فقط).

## 6. استراتيجية الانتقال
النظام الحالي ينفذ العملية عبر مجالات متداخلة، فالتحويل مجالاً مجالاً مع كتابة مزدوجة **ممنوع**. بدلاً منه:
1. بناء المخطط الجديد في schema مستقل `app` بجانب القديم، وإثباته كاملاً.
2. بناء الأوامر والقراءات مجالاً مجالاً خلف واجهة `repositories`، باختبارات PostgreSQL حقيقية.
3. التحويل **لكل متجر كاملاً** بعلم تشغيل، مع مستورد من JSON القديم ومطابقة: عدد، كميات، ذمم، ميزان مراجعة = فرق 0.000.
4. بعد ثبات كل المتاجر: حذف مسار اللقطات.

## 7. المراحل
| # | المحتوى | بوابة القبول |
|---|---|---|
| A | الأساس: المستأجر، الصلاحيات، idempotency، التسلسل، outbox، تدقيق | عزل وRLS وتزامن |
| B | الكتالوج | قيود وبحث وباركود |
| C | المخزون | رصيد = مجموع الحركات، سباق آخر قطعة |
| D | نواة المحاسبة | توازن، إقفال، عدم تعديل |
| E | المشتريات والمدفوعات | WAC وذمم مطابقة |
| F | الطلبات والفواتير والمرتجعات | دورة كاملة ذرية |
| G | POS | ميزانية الأداء |
| H | المواعيد والصيانة والموارد والتسويق | لا تداخل مواعيد |
| I | القراءات والتقارير والواجهة | إلغاء الحالة الكاملة |
| J | المستورد والتحويل | فرق صفر وتراجع مُجرَّب |
لا تبدأ مرحلة قبل قبول سابقتها.
