/**
 * اختبار التكامل الحي الحقيقي مع Gemini API (يعمل فقط عند ضبط RUN_LIVE_AI_TESTS=1 وتوفر GEMINI_API_KEY حقيقي)
 * لا يصف أي محاكاة أو Mock بأنه تكامل حي!
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { AIProviderAdapter, isUsableApiKey } from '../server/ai-provider.js';
import { createEmptyProjectState } from '../src/core/migration.js';
import { issueInvoice } from '../src/core/finance.js';
import { generateUUID, todayISO } from '../src/core/money.js';

const shouldRunLive = process.env.RUN_LIVE_AI_TESTS === '1' && isUsableApiKey(process.env.GEMINI_API_KEY);

test('LIVE Gemini API Integration (runs ONLY with RUN_LIVE_AI_TESTS=1 & real GEMINI_API_KEY)', { skip: !shouldRunLive }, async () => {
  const adapter = new AIProviderAdapter({
    provider: 'gemini',
    geminiApiKey: process.env.GEMINI_API_KEY,
    model: process.env.AI_MODEL || 'gemini-2.5-flash',
    timeoutMs: 15000,
  });

  const st = createEmptyProjectState({ tenantId: generateUUID(), projectName: 'اختبار حي' });
  issueInvoice(st, { customerName: 'عميل اختبار', item: 'كيك منزلي', subtotal: 150, cogs: 60, initialPaid: 100, date: todayISO() });

  const res = await adapter.askWithGrounding({ state: st, planId: 'full', question: 'لخص وضع مشروعي المالي بناءً على الأرقام الموثّقة فقط.' });
  assert.equal(res.mode, 'cloud_ai_grounded');
  assert.equal(res.connectionStatus.connected, true);
  assert.ok(res.aiAnalysis && res.aiAnalysis.narrative.length > 10);
  assert.ok(res.usage.totalTokens > 0);
  assert.ok(!res.aiAnalysis.narrative.includes(process.env.GEMINI_API_KEY), 'لا يجوز تسرب المفتاح في الاستجابة');
});
