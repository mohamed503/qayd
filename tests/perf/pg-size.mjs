// حجم فاتورة فعلي على PostgreSQL 16 مؤقت بعد 001–023. لا تعطيل لقيود أو triggers.
// سطور الفاتورة بلا variant_id لأن إدخال المتغيرات محجوب بالعيب المعروف F2 (لا التفاف عليه).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { createTempPgCluster, listMigrationFiles } from '../pg/lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const N = Number(process.argv[2] || 10_000);
const cluster = await createTempPgCluster({ prefix: 'size' });
try {
  cluster.createDatabase('app');
  const q = (sql) => cluster.psql(sql, { db: 'app', tuplesOnly: true }).trim();
  cluster.psqlFile(path.join(ROOT, 'tests/pg/stub.sql'), { db: 'app' });
  for (const f of listMigrationFiles(path.join(ROOT, 'supabase/migrations'))) cluster.psqlFile(path.join(ROOT, 'supabase/migrations', f), { db: 'app' });
  q(`INSERT INTO auth.users(id,email) VALUES (md5('u')::uuid,'u@t.test');
     INSERT INTO projects(id,owner_id,slug,name) VALUES (md5('p')::uuid,md5('u')::uuid,'s','متجر');
     INSERT INTO inventory_items(id,project_id,name,qty) SELECT md5('i'||g)::uuid,md5('p')::uuid,'صنف '||g,1 FROM generate_series(1,500) g;
     INSERT INTO products(id,project_id,name,category,price_lyd) SELECT md5('r'||g)::uuid,md5('p')::uuid,'حذاء '||g,'أحذية',10 FROM generate_series(1,500) g;`);
  const size = () => Number(q("SELECT sum(pg_total_relation_size(c.oid)) FROM pg_class c WHERE relnamespace='public'::regnamespace AND relkind='r'"));
  q('VACUUM ANALYZE');
  const before = size();
  q(`INSERT INTO orders(id,project_id,order_no,customer_name,subtotal_lyd,total_lyd,paid_lyd,cogs_lyd) SELECT md5('o'||g)::uuid,md5('p')::uuid,'ORD-'||g,'عميل رقم '||g,40,40,40,24 FROM generate_series(1,${N}) g;
     INSERT INTO order_items(project_id,order_id,product_id,product_name,qty,unit_price_lyd,unit_cost_lyd,line_total_lyd) SELECT md5('p')::uuid,md5('o'||g)::uuid,md5('r'||(1+(g+k)%500))::uuid,'حذاء رياضي أسود 42',1,10,6,10 FROM generate_series(1,${N}) g, generate_series(1,4) k;
     INSERT INTO invoices(id,project_id,order_id,invoice_no,customer_name,subtotal_lyd,total_lyd,paid_lyd,cogs_lyd,status) SELECT md5('v'||g)::uuid,md5('p')::uuid,md5('o'||g)::uuid,'INV-'||g,'عميل رقم '||g,40,40,40,24,'paid' FROM generate_series(1,${N}) g;
     INSERT INTO payments(project_id,invoice_id,payment_type,method,amount_lyd) SELECT md5('p')::uuid,md5('v'||g)::uuid,'final','cash',40 FROM generate_series(1,${N}) g;
     INSERT INTO inventory_movements(project_id,inventory_item_id,movement_type,qty_delta,unit_cost_lyd,reference_type,reference_id,idempotency_key) SELECT md5('p')::uuid,md5('i'||(1+(g+k)%500))::uuid,'order_out',-1,6,'invoice',md5('v'||g)::uuid,'m-'||g||'-'||k FROM generate_series(1,${N}) g, generate_series(1,4) k;
     INSERT INTO financial_ledger(project_id,entry_type,category,title,amount_lyd,direction) SELECT md5('p')::uuid,t.e,'مبيعات','فاتورة INV-'||g,t.a,t.d FROM generate_series(1,${N}) g, (VALUES ('cash_in',40,'debit'),('revenue',40,'credit'),('cogs',24,'debit'),('purchase',24,'credit')) t(e,a,d);
     INSERT INTO audit_logs(project_id,action,entity_type) SELECT md5('p')::uuid,'pos_checkout','invoice' FROM generate_series(1,${N}) g;
     VACUUM ANALYZE;`);
  const grown = size() - before;
  const rowsPer = 1 + 4 + 1 + 1 + 4 + 4 + 1;
  const tables = q(`SELECT c.relname||' rows='||c.reltuples::bigint||' heap='||pg_relation_size(c.oid)||' index='||pg_indexes_size(c.oid) FROM pg_class c
    WHERE relnamespace='public'::regnamespace AND relkind='r' AND relname IN ('orders','order_items','invoices','payments','inventory_movements','financial_ledger','audit_logs') ORDER BY 1`);
  console.log(JSON.stringify({ invoices: N, rowsPerInvoice: rowsPer, bytesPerInvoice: Math.round(grown / N), gbPer100kInvoices: +((grown / N) * 1e5 / 2 ** 30).toFixed(2) }));
  console.log(tables);
  console.log('FK index coverage:');
  console.log(q(fs.readFileSync(path.join(ROOT, 'tests/perf/fk-indexes.sql'), 'utf8')));
} finally {
  cluster.stop();
}
