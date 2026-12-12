// npm run dev:v2 — نسخة تجريبية كاملة بأمر واحد (R6-0 T2). Ctrl+C يوقف كل شيء ويحذف العنقود.
import { seedDemo, startStack } from './v2-stack.mjs';

const PORT = Number(process.env.QAYD_DEV_PORT || 8090);

let stack;
let stopping = false;
async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  console.log('\nإيقاف... (حذف العنقود المؤقت)');
  try { await stack?.stop(); } catch (err) { console.error(err); }
  process.exit(code);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

try {
  console.log('إقلاع عنقود PostgreSQL مؤقت وترحيلات v2...');
  stack = await startStack({ port: PORT });
  console.log(`الترحيلات: ${stack.applied.length} مُطبَّقة.`);
  console.log('زرع بيانات تجريبية عبر API (مالك، فرع طرابلس، مخزن رئيسي، كاشير، محاسب)...');
  const demo = await seedDemo(stack);
  console.log('---------------------------------------------');
  console.log(`الرابط: ${stack.origin}`);
  console.log('الحسابات التجريبية:');
  console.log(`  مالك:    ${demo.owner.email}      كلمة السر: قطة بيضاء تنام بسلام 1`);
  console.log(`  كاشير:   ${demo.cashier.email}    كلمة السر: سيارة حمراء سريعة جدا 2`);
  console.log(`  محاسب:   ${demo.accountant.email} كلمة السر: شجرة زيتون عمرها طويل 3`);
  console.log(`  الشركة:  ${demo.companyId}`);
  console.log('---------------------------------------------');
  console.log('Ctrl+C للإيقاف وحذف كل شيء.');
} catch (err) {
  console.error('فشل الإقلاع:', err);
  await shutdown(1);
}
