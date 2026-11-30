import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const adminHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'admin.html'), 'utf8');

test('DS-19 [1/3] — الحفاظ على الطابع الداكن المعزول أمنياً للوحة الإدارة وإدراج هوية قيد QAYD (D-08)', () => {
  assert.ok(adminHtml.includes('--bg: #0B0F17;'), 'Admin panel must keep its independent dark background (#0B0F17)');
  assert.ok(adminHtml.includes('noindex, nofollow'), 'Admin panel isolation meta tag must remain intact');
  assert.ok(adminHtml.includes('قيد QAYD'), 'Admin panel title must include QAYD identity per D-08');
  assert.ok(!adminHtml.includes('html.t-violet') && !adminHtml.includes('html.t-cloud'), 'Admin panel must not be converted into end-user themes');
});

test('DS-19 [2/3] — توسيع التجاوب Responsive (تابلت <=1024px، <=900px، هاتف <=600px) وتحصين .nav-btn و.tbl-wrap', () => {
  assert.ok(adminHtml.includes('@media (max-width: 1024px) and (min-width: 901px)'), 'Admin panel must define tablet landscape breakpoint');
  assert.ok(adminHtml.includes('@media (max-width: 900px)'), 'Admin panel must preserve 900px stacked sidebar breakpoint');
  assert.ok(adminHtml.includes('@media (max-width: 600px)'), 'Admin panel must define mobile breakpoint <= 600px');
  assert.ok(adminHtml.includes('.nav-btn:focus-visible'), 'Admin sidebar nav buttons must have :focus-visible');
  assert.ok(adminHtml.includes('.tbl-wrap') && adminHtml.includes('-webkit-overflow-scrolling: touch'), 'Admin .tbl-wrap must support smooth touch horizontal scroll');
});

test('DS-19 [3/3] — بقاء النسخة المستقلة مطابقة بايت-ببايت دون أي تعديل جانبي على index.html', () => {
  const indexHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'index.html'), 'utf8');
  const distHtml = fs.readFileSync(path.join(rootDir, 'dist', 'mashroui-min-beiti-v2.html'), 'utf8');
  assert.strictEqual(indexHtml, distHtml, 'frontend/index.html must match dist/mashroui-min-beiti-v2.html');
});
