# المواصفة المعمارية لمحرك الصيانة والضمان الاحترافي Pro (`Pro Repairs & Warranty Engine`)

- **المرحلة:** `PHASE 16` (`STEP 71` – `STEP 73`)
- **الخطوة الحالية:** `STEP 71 — Design Only STOP Gate` *(تصميم معماري فقط — صفر تعديل على الكود أو قواعد البيانات)*
- **القطاعات المستهدفة:** ورش صيانة الهواتف والحواسيب، صيانة الأجهزة المنزلية والإلكترونية، ورش السيارات والمعدات، وأي نشاط يعتمد على تذاكر الصيانة، استهلاك قطع الغيار، والضمان بعد التسليم.
- **المرجع الإلزامي:** `REMEDIATION_PROTOCOL.md` + `docs/PRO_MASTER_EXECUTION_PLAN.md`
- **الدقة المالية:** 3 خانات عشرية للدينار الليبي (`0.001 د.ل` عبر `src/core/money.js` / `roundLYD`).
- **فئة الأداء:** `Tier S` (أقل من 1,000 مستخدم، خطة مجانية، فهارس مركّبة خفيفة بدون فهارس زائدة).

---

## 1. الأهداف ونطاق المحرك
يوفّر محرك الصيانة والضمان الاحترافي Pro دورة عمل متكاملة للورش ومراكز الصيانة داخل **مشروعي من بيتي v5**:
1. **تذاكر صيانة منظّمة (`RPR-101`)** تسجّل نوع الجهاز، الماركة والموديل، الرقم التسلسلي أو `IMEI`، وصف العطل، ملاحظات الفحص، الفني المسؤول (`technician_id`)، ورسوم الفحص وأجرة اليد.
2. **آلة حالات صارمة (`Strict State Machine`)** تمنع القفز العشوائي بين الحالات وتضمن توثيق كل انتقال في `auditLog`.
3. **خصم واسترجاع ذري لقطع الغيار (`repair_ticket_parts`)** مربوط مباشرةً بمخزون المشروع (`state.inventory`) مع منع الخصم المكرر ومنع البيع بالسالب وحساب دقيق لصافي ربح كل تذكرة.
4. **نظام ضمان حقيقي (`Warranty Engine`)** يحسب `warranty_expires_at` تلقائياً لحظة التسليم (`delivered_at + warranty_days`)، ويتيح التحقق الفوري من سريان الضمان عبر رقم التذكرة أو `Serial/IMEI`، ويدعم فتح حالة `warranty_return` ضمن فترة الضمان.
5. **إيصال استلام وإيصال تسليم وضمان + إشعار واتساب** جاهز للطباعة أو الإرسال المباشر للعميل برقم هاتفه الليبي المطبّع.

---

## 2. قاموس البيانات الموحد (State Schema)

### 2.1 تذكرة الصيانة (`state.repairTickets[]`)
| الحقل | النوع | الوصف والقيود |
|---|---|---|
| `id` | `UUID` | معرّف فريد للتذكرة (معزول لكل مشروع) |
| `ticketNo` | `string` | رقم مرجعي تسلسلي مقروء مثل `RPR-101` |
| `customerName` | `string` | اسم العميل (`2..100` حرف) |
| `customerPhone` | `string` | رقم هاتف ليبي مطبّع عبر `normalizeLibyanPhone` |
| `deviceType` | `string` | نوع الجهاز (هاتف، لابتوب، غسالة، مكيف، سيارة، إلخ) |
| `deviceBrandModel` | `string` | الماركة والموديل (مثال: `iPhone 14 Pro` أو `Samsung EcoBubble`) |
| `serialOrImei` | `string` | الرقم التسلسلي أو `IMEI` (مفهرس للبحث السريع والتحقق من الضمان) |
| `faultDescription` | `string` | وصف العطل عند الاستلام (`<= 500` حرف) |
| `diagnosisNotes` | `string` | تقرير الفحص الفني والقطع المطلوبة (`<= 1000` حرف) |
| `technicianId` | `UUID \| null` | معرّف الفني من `state.employees` (اختياري) |
| `technicianName` | `string` | لقطة ثابتة لاسم الفني |
| `status` | `enum` | `received` \| `diagnosing` \| `awaiting_approval` \| `repairing` \| `ready` \| `delivered` \| `cancelled` \| `warranty_return` |
| `inspectionFee` | `number` | رسوم الكشف/الفحص (`>= 0`, دقة `0.001` د.ل) |
| `laborFee` | `number` | أجرة اليد/الصيانة (`>= 0`, دقة `0.001` د.ل) |
| `partsSaleTotal` | `number` | إجمالي بيع قطع الغيار للعميل (محسوب تلقائياً من `parts[]`) |
| `partsCostTotal` | `number` | إجمالي تكلفة قطع الغيار الفعلية من المخزون (محسوب تلقائياً من `parts[]`) |
| `total` | `number` | إجمالي التذكرة = `inspectionFee + laborFee + partsSaleTotal` |
| `netProfit` | `number` | صافي ربح التذكرة = `total - partsCostTotal` |
| `deposit` | `number` | العربون المدفوع عند الاستلام (`0 <= deposit <= total`) |
| `paidAmount` | `number` | إجمالي المحصّل حتى الآن (العربون + تسوية التسليم) |
| `paymentMethod` | `string` | قناة الدفع الليبية (`cash`, `sadad`, `mobicash`, `bank_transfer`, ...) |
| `parts` | `array` | قائمة قطع الغيار المستخدمة (`repair_ticket_parts`) |
| `partsDeducted` | `boolean` | علم حراسة يمنع خصم قطع الغيار من المخزون أكثر من مرة |
| `warrantyDays` | `integer` | مدة الضمان بالأيام (`0..1095` يوم، افتراضياً `30`) |
| `deliveredAt` | `ISO \| null` | طابع زمني للتسليم الفعلي |
| `warrantyExpiresAt` | `ISO \| null` | تاريخ انتهاء الضمان (`deliveredAt + warrantyDays`) |
| `linkedInvoiceId` | `UUID \| null` | معرّف الفاتورة الصادرة عند التسليم (لمنع التكرار) |
| `parentTicketId` | `UUID \| null` | في حال `warranty_return` يربط بتذكرة الصيانة الأصلية |
| `createdAt` / `updatedAt` | `ISO-8601` | طوابع الإنشاء والتحديث |

### 2.2 قطعة الغيار داخل التذكرة (`ticket.parts[]`)
| الحقل | النوع | الوصف |
|---|---|---|
| `id` | `UUID` | معرّف السطر |
| `inventoryItemId` | `UUID \| null` | معرّف القطعة في `state.inventory` (اختياري لقطعة خارجية) |
| `name` | `string` | اسم قطعة الغيار (مثال: `شاشة أصلية OLED`) |
| `qty` | `number` | الكمية المستخدمة (`> 0`) |
| `unitCost` | `number` | تكلفة الشراء للوحدة (`0.001` د.ل) |
| `unitPrice` | `number` | سعر البيع للعميل (`0.001` د.ل) |
| `lineCost` | `number` | `qty * unitCost` |
| `lineTotal` | `number` | `qty * unitPrice` |

---

## 3. مخطط قاعدة البيانات (`Migration 018`)

الملف المستهدف في `STEP 72`: `supabase/migrations/018_pro_repairs_warranty_engine.sql` *(بدون أي تعديل على `001`–`017`)*.

### 3.1 الجداول الجديدة والقيود
1. **`public.repair_tickets`**:
   - المفتاح الأساسي: `id UUID PRIMARY KEY`
   - المفاتيح والعلاقات: `project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE`, `technician_id UUID NULL`, `linked_invoice_id UUID NULL`, `parent_ticket_id UUID NULL REFERENCES public.repair_tickets(id) ON DELETE SET NULL`.
   - قيود التكامل:
     - `CHECK (status IN ('received','diagnosing','awaiting_approval','repairing','ready','delivered','cancelled','warranty_return'))`
     - `CHECK (inspection_fee_lyd >= 0 AND labor_fee_lyd >= 0 AND parts_cost_lyd >= 0 AND parts_sale_lyd >= 0 AND total_lyd >= 0 AND deposit_lyd >= 0 AND paid_lyd >= 0)`
     - `CHECK (warranty_days BETWEEN 0 AND 1095)`
   - فهارس `Tier S`:
     - `idx_repair_tickets_project_status ON public.repair_tickets (project_id, status, created_at DESC)`
     - `idx_repair_tickets_project_serial ON public.repair_tickets (project_id, lower(serial_or_imei)) WHERE serial_or_imei <> ''`
     - `idx_repair_tickets_project_ticket_no ON public.repair_tickets (project_id, lower(ticket_no))`
2. **`public.repair_ticket_parts`**:
   - المفتاح الأساسي: `id UUID PRIMARY KEY`
   - المفاتيح والعلاقات: `project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE`, `ticket_id UUID NOT NULL REFERENCES public.repair_tickets(id) ON DELETE CASCADE`, `inventory_item_id UUID NULL`.
   - قيود التكامل: `CHECK (qty > 0 AND unit_cost_lyd >= 0 AND unit_price_lyd >= 0)`.
   - فهرس `Tier S`: `idx_repair_parts_ticket ON public.repair_ticket_parts (project_id, ticket_id)`.

### 3.2 الأمان (`RLS`) والحفظ الذري (`RPC`)
- تفعيل `ENABLE ROW LEVEL SECURITY` على الجدولين مع سياسات عزل صارمة باستخدام **`(SELECT auth.uid())`** (نمط InitPlan المعتمد في `010` و`016` و`017`).
- إنشاء الدالة الذرية **`public.save_tenant_repairs_atomic(p_project_id UUID, p_tickets JSONB)`**:
  - مقيدة بـ `REVOKE ALL FROM PUBLIC, anon, authenticated` و`GRANT EXECUTE ... TO service_role` فقط.
  - تبدأ بقفل معاملاتي `PERFORM pg_advisory_xact_lock(hashtext('repairs:' || p_project_id::text))`.
  - تتحقق من ملكية `project_id` وترفض أي سجل بمشروع مخالف (`TENANT_ISOLATION_VIOLATION`).

---

## 4. آلة حالات التذكرة الصارمة (`Strict State Machine`)

```text
received ──► diagnosing ──► awaiting_approval ──► repairing ──► ready ──► delivered ──► warranty_return
   │             │                 │                 │            │                         │
   └─────────────┴─────────────────┴─────────────────┴────────────┴──► cancelled            └──► repairing
```

### جدول الانتقالات المسموحة (`ALLOWED_REPAIR_TRANSITIONS`)
| الحالة الحالية | الحالات المسموح الانتقال إليها |
|---|---|
| `received` | `diagnosing`, `awaiting_approval`, `repairing`, `cancelled` |
| `diagnosing` | `awaiting_approval`, `repairing`, `cancelled` |
| `awaiting_approval` | `repairing`, `cancelled` |
| `repairing` | `ready`, `awaiting_approval`, `cancelled` |
| `ready` | `delivered`, `repairing`, `cancelled` |
| `delivered` | `warranty_return` *(فقط إذا كان الضمان سارياً أو بتأكيد صريح)* |
| `warranty_return` | `diagnosing`, `repairing`, `ready`, `delivered`, `cancelled` |
| `cancelled` | *(حالة نهائية — لا انتقال)* |

أي محاولة انتقال غير مدرجة في الجدول تُرفض فوراً برمز **`400 INVALID_REPAIR_TRANSITION`**.

---

## 5. قواعد خصم واسترجاع قطع الغيار والربح والضمان

1. **الخصم الذري لقطع الغيار (`deductTicketParts`):**
   - تُخصم قطع الغيار المربوطة بـ `inventoryItemId` من `state.inventory` **مرة واحدة فقط** عند وصول التذكرة إلى حالة `repairing` أو `ready` أو `delivered` (إذا لم تكن قد خُصمت سابقاً `partsDeducted === false`).
   - قبل الخصم يتم التحقق من توفر الكمية لكل قطعة؛ إذا كانت الكمية غير كافية يُرفض الانتقال برمز **`409 INSUFFICIENT_PART_STOCK`** دون تعديل أي قطعة أخرى (All-or-Nothing).
   - تُسجل كل حركة خصم في `state.inventoryMovements` بنوع `repair_part_deduct` مع مرجع `ticketId` و`ticketNo`.
2. **استرجاع قطع الغيار عند الإلغاء (`restoreTicketParts`):**
   - إذا أُلغيت التذكرة (`cancelled`) بعد أن كانت `partsDeducted === true`، تُعاد القطع تلقائياً إلى `state.inventory` ويُضبط `partsDeducted = false` وتُسجل حركة `repair_part_restore` في `state.inventoryMovements`.
3. **الحساب المالي وصافي الربح والفوترة (دقة `0.001 د.ل`):**
   - `partsSaleTotal = sum(qty * unitPrice)`، `partsCostTotal = sum(qty * unitCost)`.
   - `total = inspectionFee + laborFee + partsSaleTotal`.
   - `netProfit = total - partsCostTotal`.
   - عند الانتقال إلى `delivered`:
     - تُصدر فاتورة صيانة واحدة غير مكررة في `state.invoices` (`linkedInvoiceId`) مع تحصيل المتبقي (`total - paidAmount`) في `state.payments` بالقناة المختارة.
     - يُحسب `deliveredAt = now` و`warrantyExpiresAt = deliveredAt + warrantyDays * 86400000` (إذا كان `warrantyDays > 0`).
4. **التحقق من سريان الضمان (`checkWarrantyStatus`):**
   - البحث برقم التذكرة (`RPR-101`) أو `serialOrImei` (بدون حساسية لحالة الأحرف).
   - يعيد `{ valid: boolean, daysRemaining: number, warrantyExpiresAt, ticket }` بدقة كاملة.

---

## 6. تصميم مسارات الـ API (للتنفيذ في `STEP 72`)

| المسار | الطريقة | الصلاحية | الوظيفة |
|---|---|---|---|
| `/api/repairs` | `GET` | تاجر | جلب تذاكر الصيانة مع فلترة `status`، `q` (رقم التذكرة/السيريال/العميل/الهاتف) |
| `/api/repairs` | `POST` | تاجر | إنشاء تذكرة استلام جديدة مع تسجيل العربون (إن وجد) |
| `/api/repairs/:id` | `PATCH` | تاجر | تحديث الفحص، الأجور، قطع الغيار، الفني، ومدة الضمان |
| `/api/repairs/:id/status` | `POST` | تاجر | انتقال صارم عبر آلة الحالات + خصم/استرجاع القطع + فوترة التسليم وحساب الضمان |
| `/api/repairs/warranty-check` | `GET` | تاجر | التحقق السريع من سريان الضمان بـ `?query=` (رقم تذكرة أو Serial/IMEI) |
| `/api/repairs/:id/whatsapp` | `POST` | تاجر | توليد رسالة واتساب للعميل (إيصال استلام، جاهزية للاستلام، أو إيصال ضمان) |

---

## 7. مصفوفة اختبارات القبول والانحدار (`STEP 72` & `STEP 73`)
1. **آلة الحالات الصارمة:** نجاح التسلسل `received -> diagnosing -> awaiting_approval -> repairing -> ready -> delivered`، ورفض أي قفزة غير مشروعة (مثل `received -> delivered` أو إعادة فتح `cancelled`) بـ `400`.
2. **قطع الغيار الذرية:** خصم القطع مرة واحدة فقط من `state.inventory`، رفض نقص الرصيد (`409 INSUFFICIENT_PART_STOCK`) دون خصم جزئي، واسترجاعها كاملة عند الإلغاء.
3. **الدقة المالية والربح (`0.001 د.ل`):** التحقق من `total = inspection + labor + partsSale` و`netProfit = total - partsCost` وعدم تكرار الفاتورة عند التسليم.
4. **الضمان والتحقق بالسيريال/IMEI:** حساب `warrantyExpiresAt` بدقة عند التسليم، نجاح التحقق بـ `warranty-check`، وفتح `warranty_return` ضمن فترة الضمان.
5. **عزل المستأجرين وMigration 018:** عزل تام للتذاكر والبحث بالـ `IMEI` بين المشاريع، وعقد SQL كامل لـ `Migration 018` وتسلسل `EXPECTED_MIGRATIONS` (`001`–`018`).

---

## 8. تأكيد الامتثال لبروتوكول `STEP 71`
- **نوع الخطوة:** `Design Only — STOP Gate`.
- **التعديلات على الكود أو قاعدة البيانات:** **صفر** (`0` ملفات `.js` / `.html` / `.sql` معدّلة).
- **الحالة:** بانتظار موافقة المالك الصريحة للانتقال إلى **`STEP 72`** (تنفيذ `Migration 018` + `src/core/repairs.js` + `server/index.js` + `server/storage.js` + `EXPECTED_MIGRATIONS 001–018`).
