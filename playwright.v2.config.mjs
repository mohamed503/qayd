// اختبارات المتصفح للواجهة الجديدة (R6-0 T9). عنقود واحد لكل التشغيل (globalSetup)، وعامل واحد لأن الحالة
// مشتركة (إنشاء شركات، جلسات، MFA). المشروعان كالإعداد القديم: desktop وmobile.
import { defineConfig, devices } from '@playwright/test';
import { ORIGIN } from './tests/e2e-v2/paths.mjs';

export default defineConfig({
  testDir: 'tests/e2e-v2',
  outputDir: 'tests/e2e-v2/results',
  globalSetup: './tests/e2e-v2/global-setup.mjs',
  forbidOnly: true,
  retries: 0, // لا إعادة محاولة تخفي اختباراً متقطعاً
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL: ORIGIN,
    locale: 'ar-LY',
    timezoneId: 'Africa/Tripoli',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    serviceWorkers: 'block',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
});
