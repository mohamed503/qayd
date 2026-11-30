// مولّد حالة متجر حتمي: نفس (size, seed) ⇒ نفس SHA-256. لا Date.now ولا Math.random.
import crypto from 'node:crypto';

export const SIZES = {
  S: { variants: 200, customers: 200, invoices: 1_000, lines: 4 },
  M: { variants: 2_000, customers: 2_000, invoices: 10_000, lines: 4 },
  L: { variants: 20_000, customers: 10_000, invoices: 100_000, lines: 4 },
};

export function idOf(seed, kind, n) {
  const h = crypto.createHash('md5').update(`${seed}:${kind}:${n}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
export const barcodeOf = (n) => `62${String(n).padStart(10, '0')}`;

export function generateState(size, seed = 42) {
  const c = SIZES[size];
  const day = (n) => new Date(Date.UTC(2026, 0, 1 + (n % 330))).toISOString().slice(0, 10);
  const variant = (n) => ({
    id: idOf(seed, 'v', n), label: `أسود / ${36 + (n % 10)} / ${n}`, size: String(36 + (n % 10)), color: 'أسود',
    sku: `SKU-${n}`, barcode: barcodeOf(n), attributes: { اللون: 'أسود', المقاس: String(36 + (n % 10)) },
    price: 10, costPrice: 6, cost: 6, stock: 1_000_000, minStock: 5, isActive: true,
  });
  const menuItems = [];
  for (let p = 0; p * 10 < c.variants; p += 1) {
    menuItems.push({
      id: idOf(seed, 'p', p), name: `حذاء رياضي موديل ${p}`, price: 10, unitCost: 6, costPrice: 6, category: 'أحذية', desc: 'وصف المنتج', img: '', recipe: [], isActive: true,
      variants: Array.from({ length: 10 }, (_, k) => variant(p * 10 + k)),
    });
  }
  const customers = Array.from({ length: c.customers }, (_, n) => ({ id: idOf(seed, 'c', n), name: `عميل رقم ${n}`, phone: `091${String(n).padStart(7, '0')}` }));
  const invoices = []; const payments = []; const ledger = []; const inventoryMovements = [];
  for (let n = 0; n < c.invoices; n += 1) {
    const id = idOf(seed, 'inv', n); const cust = customers[n % customers.length];
    invoices.push({
      id, invoiceNo: `INV-${n + 1}`, customer: cust.name, phone: cust.phone, item: 'أحذية', subtotal: 40, deliveryFee: 0, amount: 40, total: 40, paid: 40, remaining: 0, cogs: 24, payMethod: 'cod', status: 'paid', date: day(n),
      lineItems: Array.from({ length: c.lines }, (_, k) => ({ productId: menuItems[(n + k) % menuItems.length].id, variantId: idOf(seed, 'v', (n + k) % c.variants), name: 'حذاء', qty: 1, unitPrice: 10, unitCost: 6, lineTotal: 10 })),
    });
    payments.push({ id: idOf(seed, 'pay', n), invoiceId: id, amount: 40, method: 'cash', date: day(n) });
    ledger.push({ id: idOf(seed, 'led', n), type: 'income', amount: 40, category: 'مبيعات', desc: `فاتورة INV-${n + 1}`, date: day(n) });
    for (let k = 0; k < c.lines; k += 1) {
      inventoryMovements.push({ id: idOf(seed, 'mov', n * c.lines + k), inventoryItemId: null, itemName: 'حذاء', type: 'order_out', qtyDelta: -1, balanceAfter: 0, unit: 'قطعة', unitCost: 6, referenceType: 'invoice', referenceId: id, idempotencyKey: `m-${n}-${k}`, note: '', date: day(n) });
    }
  }
  return { schemaVersion: 5, storeName: 'متجر القياس', menuItems, customers, invoices, payments, ledger, inventoryMovements };
}

export const stateSha = (s) => crypto.createHash('sha256').update(JSON.stringify(s)).digest('hex');
