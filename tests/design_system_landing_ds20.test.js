import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const landingHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'landing.html'), 'utf8');

test('DS-20 [1/3] — الحفاظ على الهوية البنفسجية المستقلة بوضعي Light/Dark وعدم تغيير النصوص التسويقية', () => {
  assert.ok(landingHtml.includes('html[data-mode="light"]'), 'Landing must preserve independent light mode');
  assert.ok(landingHtml.includes('html[data-mode="dark"]'), 'Landing must preserve independent dark mode');
  assert.ok(landingHtml.includes('مشروعي من بيتي — نظّم مشروعك وزيد أرباحك في ليبيا'), 'Landing marketing title must remain unchanged');
  assert.ok(landingHtml.includes('id="authModal"'), 'Landing registration/auth modal must remain intact');
});

test('DS-20 [2/3] — تحصين التجاوب وviewport-fit=cover و:focus-visible وprefers-reduced-motion في landing.html', () => {
  assert.ok(landingHtml.includes('viewport-fit=cover'), 'Landing viewport must include viewport-fit=cover');
  assert.ok(landingHtml.includes('.faq-q:focus-visible'), 'Landing FAQ/nav/mode controls must have :focus-visible');
  assert.ok(landingHtml.includes('overflow-wrap: anywhere'), 'Landing cards must prevent text overflow');
  assert.ok(landingHtml.includes('env(safe-area-inset-bottom'), 'Landing floating back-top button must respect safe-area');
});

test('DS-20 [3/3] — بقاء النسخة المستقلة مطابقة بايت-ببايت دون أي تعديل جانبي على index.html', () => {
  const indexHtml = fs.readFileSync(path.join(rootDir, 'frontend', 'index.html'), 'utf8');
  const distHtml = fs.readFileSync(path.join(rootDir, 'dist', 'mashroui-min-beiti-v2.html'), 'utf8');
  assert.strictEqual(indexHtml, distHtml, 'frontend/index.html must match dist/mashroui-min-beiti-v2.html');
});
