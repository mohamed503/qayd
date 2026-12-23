// R6-10 بوابة السرعة والضغط (R6-PLAN.md §13):
// - بيع 10 بنود عبر الخادم وقاعدة البيانات الحقيقية (sales.save + sales.post)
// - بحث الباركود عبر قراءة الأصناف
// - 16 فرعاً متزامناً: صفر تعارض قفل وصفر فجوات ترقيم
import { performance } from 'node:perf_hooks';
import { must } from '../pg-v2/app.mjs';
import { fresh, rid } from '../pg-v2/orders-kit.mjs';

const pct = (arr, p) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? 0;
};

async function main() {
  const f = await fresh('سرعة R6-10');
  try {
    const cid = f.company;
    const b1 = f.branch;
    const w1 = f.wh;
    const today = new Date().toISOString().slice(0, 10);

    // إنشاء 10 أصناف بباركود + رصيد افتتاحي
    const variants = [];
    const barcodes = [];
    for (let i = 0; i < 10; i++) {
      const v = await f.product(`صنف سرعة ${i + 1}`, 25 + i);
      variants.push(v);
      barcodes.push(await f.barcode(v));
    }
    for (const v of variants) {
      must(await f.stock(v, 1000, 10), 200);
    }
    const cust = rid(await f.run('parties.create', { kind: 'person', name: 'زبون سرعة', roles: ['customer'] }));

    // إحماء بسيط
    {
      const s = must(await f.run('sales.save', {
        branch: b1, warehouse: w1, customer: cust, date: today,
        lines: [{ variant: variants[0], qty: 1, price: 25 }],
      }), 200).body.result;
      must(await f.run('sales.post', { invoice: s.id, version: 1 }), 200);
    }

    // 1) قياس زمن حفظ وترحيل فاتورة من 10 بنود (20 تكراراً)
    const tenLineSaveTimes = [];
    const tenLinePostTimes = [];
    const tenLineTotalTimes = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      const s = must(await f.run('sales.save', {
        branch: b1, warehouse: w1, customer: cust, date: today,
        lines: variants.map((variant, idx) => ({ variant, qty: 1, price: 25 + idx })),
      }), 200).body.result;
      const t1 = performance.now();
      must(await f.run('sales.post', { invoice: s.id, version: 1 }), 200);
      const t2 = performance.now();
      tenLineSaveTimes.push(t1 - t0);
      tenLinePostTimes.push(t2 - t1);
      tenLineTotalTimes.push(t2 - t0);
    }

    // 2) قياس بحث الباركود (30 تكراراً)
    const bcTimes = [];
    for (let i = 0; i < 30; i++) {
      const bc = barcodes[i % barcodes.length];
      const t0 = performance.now();
      must(await f.get(`/products?q=${bc}`), 200);
      bcTimes.push(performance.now() - t0);
    }

    // 3) 16 فرعاً متزامناً: إنشاء فروع ومخازن وإصدار 16 فاتورة مرحّلة في آنٍ واحد
    const branches = [];
    for (let i = 0; i < 16; i++) {
      const br = rid(await f.run('org.create_branch', { name: `فرع ضغط ${i + 1}` }));
      const wh = rid(await f.run('org.create_warehouse', { name: `مخزن ضغط ${i + 1}`, kind: 'sales', branch: br }));
      must(await f.run('stock.open', { warehouse: wh, lines: [{ variant: variants[0], qty: 100, cost: 10 }] }), 200);
      branches.push({ br, wh });
    }

    const tConc = performance.now();
    const results = await Promise.all(branches.map(async ({ br, wh }) => {
      const s = must(await f.run('sales.save', {
        branch: br, warehouse: wh, customer: cust, date: today,
        lines: [{ variant: variants[0], qty: 1, price: 25 }],
      }), 200).body.result;
      must(await f.run('sales.post', { invoice: s.id, version: 1 }), 200);
      return { br, id: s.id };
    }));
    const concTotalMs = performance.now() - tConc;

    // تحقق صفر فجوات في أرقام المستندات لكل فرع
    const gaps = (await f.su.query(`
      SELECT count(*)::int AS n FROM (
        SELECT branch_id, no, lag(no) OVER (PARTITION BY branch_id ORDER BY no) AS prev
        FROM app.sales_invoices WHERE company_id = $1 AND status = 'posted'
      ) x WHERE prev IS NOT NULL AND no <> prev + 1
    `, [cid])).rows[0].n;

    const report = {
      tenLineSave: {
        samples: tenLineSaveTimes.length,
        p50Ms: Number(pct(tenLineSaveTimes, 50).toFixed(1)),
        p95Ms: Number(pct(tenLineSaveTimes, 95).toFixed(1)),
        maxMs: Number(Math.max(...tenLineSaveTimes).toFixed(1)),
      },
      tenLinePost: {
        samples: tenLinePostTimes.length,
        p50Ms: Number(pct(tenLinePostTimes, 50).toFixed(1)),
        p95Ms: Number(pct(tenLinePostTimes, 95).toFixed(1)),
        maxMs: Number(Math.max(...tenLinePostTimes).toFixed(1)),
      },
      tenLineInvoiceTotal: {
        samples: tenLineTotalTimes.length,
        p50Ms: Number(pct(tenLineTotalTimes, 50).toFixed(1)),
        p95Ms: Number(pct(tenLineTotalTimes, 95).toFixed(1)),
        maxMs: Number(Math.max(...tenLineTotalTimes).toFixed(1)),
      },
      barcodeSearch: {
        samples: bcTimes.length,
        p50Ms: Number(pct(bcTimes, 50).toFixed(1)),
        p95Ms: Number(pct(bcTimes, 95).toFixed(1)),
        maxMs: Number(Math.max(...bcTimes).toFixed(1)),
      },
      concurrent16Branches: {
        succeeded: results.length,
        totalMs: Number(concTotalMs.toFixed(1)),
        numberingGaps: gaps,
      },
    };
    console.log(JSON.stringify(report, null, 2));
    if (gaps !== 0) throw new Error(`تم رصد ${gaps} فجوات ترقيم!`);
  } finally {
    try { if (f.app?.close) await f.app.close(); } catch {}
    try { if (f.close) await f.close(); } catch {}
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
