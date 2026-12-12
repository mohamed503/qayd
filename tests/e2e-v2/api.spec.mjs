// R6-0 T10: عميل الأوامر نفسه (api.js) داخل المتصفح — نفس النية ونفس الحمولة ⇒ نفس operationId عند إعادة
// الإرسال، وحمولة مختلفة ⇒ معرّف جديد. (وُجد بالطفرة M6: زر «تحقّق» يعيد معرّفه المحفوظ، فلم يكن شيء يختبر
// إعادة الإرسال عبر command() نفسها.) الطلب يُقطع قبل الخادم فلا يُنفَّذ شيء.
import { test, expect, open } from './fixtures.mjs';

test.use({ role: 'owner' });

test('C1 command(): نفس النية والحمولة ⇒ نفس المعرّف؛ حمولة أخرى ⇒ معرّف جديد', async ({ page }) => {
  await open(page);
  const seen = [];
  await page.route('**/api/v2/account/commands/org.create_company', async (route) => {
    seen.push(route.request().postDataJSON().operationId);
    await route.abort('failed');
  });
  const ids = await page.evaluate(async () => {
    const { command } = await import('/js/api.js');
    const path = '/api/v2/account/commands/org.create_company';
    const a = await command(path, { name: 'أ' }, { intent: 'c1' });
    const b = await command(path, { name: 'أ' }, { intent: 'c1' });
    const c = await command(path, { name: 'ب' }, { intent: 'c1' });
    return [a, b, c].map((r) => ({ unknown: r.unknown, id: r.operationId }));
  });
  expect(ids.every((r) => r.unknown)).toBe(true);
  expect(ids[1].id).toBe(ids[0].id);
  expect(ids[2].id).not.toBe(ids[0].id);
  expect(seen).toEqual(ids.map((r) => r.id));
});
