import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: 'tests/e2e/results',
  forbidOnly: true,
  retries: 0, // لا إعادة محاولة تخفي اختباراً متقطعاً
  workers: 2,
  timeout: 30_000,
  reporter: [['list']],
  use: { locale: 'ar-LY', timezoneId: 'Africa/Tripoli', trace: 'retain-on-failure', screenshot: 'only-on-failure', serviceWorkers: 'block' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
});
