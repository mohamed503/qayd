import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const storefrontHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'storefront.html'), 'utf8');

test('DS-18 [1/3] — الالتزام بقرارَي D-08 وD-09 (ثيم Emerald ثابت + إدراج هوية قيد QAYD في العنوان)', () => {
  assert.ok(storefrontHtml.includes('--accent: #065F46;'), 'Storefront must preserve fixed Emerald Light accent (#065F46) per D-09');
  assert.ok(storefrontHtml.includes('قيد QAYD'), 'Storefront title must include QAYD identity per D-08');
  assert.ok(storefrontHtml.includes('/api/public/store/'), 'Storefront public API endpoints must remain untouched');
});

test('DS-18 [2/3] — إضافة قواعد التجاوب Responsive لـ Mobile / Tablet / Desktop وحماية النصوص والتركيز', () => {
  assert.ok(storefrontHtml.includes('@media (max-width: 640px)'), 'Storefront must define mobile breakpoint <= 640px');
  assert.ok(storefrontHtml.includes('@media (min-width: 641px) and (max-width: 1023px)'), 'Storefront must define tablet breakpoint');
  assert.ok(storefrontHtml.includes('@media (min-width: 1024px)'), 'Storefront must define desktop breakpoint >= 1024px');
  assert.ok(storefrontHtml.includes('env(safe-area-inset-bottom'), 'Storefront cart bar must respect mobile safe-area');
  assert.ok(storefrontHtml.includes('overflow-wrap: anywhere'), 'Storefront product cards must prevent text clipping');
  assert.ok(storefrontHtml.includes('.cat-btn:focus-visible'), 'Storefront category/qty buttons must support :focus-visible');
});

test('DS-18 [3/3] — بقاء النسخة المستقلة مطابقة بايت-ببايت دون أي تعديل جانبي على index.html', () => {
  const indexHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'index.html'), 'utf8');
  const distHtml = fs.readFileSync(path.join(rootDir, 'dist', 'mashroui-min-beiti-v2.html'), 'utf8');
  assert.strictEqual(indexHtml, distHtml, 'frontend/index.html must match dist/mashroui-min-beiti-v2.html');
});
