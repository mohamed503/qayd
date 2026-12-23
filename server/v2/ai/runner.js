// منسّق المساعد الذكي (AI-1):
// جدار حماية ← إعدادات الشركة + السقف اليومي ← اختيار أداة ← تنفيذ قراءة بصلاحيات المستخدم ← صياغة عربية ← مراقبة.
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { withCompanyContext } from '../db/context.js';
import { decryptApiKey } from './crypto.js';
import { checkPromptInjection, maskSensitiveText } from './guardrails.js';
import { ANSWER_PROMPT, PROMPT_VERSION, TOOL_ROUTER_PROMPT } from './prompt.js';
import { callProvider } from './providers.js';
import { describeToolsForPrompt, runReadOnlyTool } from './tools.js';

function parseRouterJson(text) {
  const s = String(text || '').trim();
  const match = s.match(/\{[\s\S]*\}/);
  if (!match) return { calls: [], direct_reply: s || 'لا أملك هذه المعلومة حالياً.' };
  try {
    const obj = JSON.parse(match[0]);
    const calls = Array.isArray(obj.calls) ? obj.calls.slice(0, 3) : [];
    const direct_reply = typeof obj.direct_reply === 'string' ? obj.direct_reply.trim() : null;
    return { calls, direct_reply };
  } catch {
    return { calls: [], direct_reply: s || 'لا أملك هذه المعلومة حالياً.' };
  }
}

async function recordAudit(pool, token, companyId, row) {
  try {
    await withCompanyContext(pool, { token, companyId, readOnly: false }, (c) =>
      c.query(
        'SELECT app.ai_record_audit($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
        [
          crypto.randomUUID(),
          row.provider || null,
          row.model || null,
          row.questionMasked || '',
          row.toolsUsed || [],
          row.status,
          Math.round(row.guardrailMs || 0),
          Math.round(row.toolMs || 0),
          Math.round(row.llmMs || 0),
          Math.round(row.tokensIn || 0),
          Math.round(row.tokensOut || 0),
          row.errorCode || null,
        ],
      ),
    );
  } catch {
    // لا نسقط الإجابة إن تعذّر تسجيل المراقبة
  }
}

export async function askAssistant({ pool, config, token, companyId, question, fetchImpl = globalThis.fetch }) {
  const tGuard0 = performance.now();
  const questionMasked = maskSensitiveText(question);
  const guard = checkPromptInjection(question);
  const guardrailMs = performance.now() - tGuard0;

  if (guard.blocked) {
    await recordAudit(pool, token, companyId, {
      questionMasked,
      status: 'blocked',
      guardrailMs,
      errorCode: guard.reason,
    });
    return {
      ok: false,
      status: 'blocked',
      answer: guard.reason === 'PROMPT_INJECTION_DETECTED'
        ? 'تم إيقاف هذا الطلب لأنه يحتوي على تعليمات غير مسموح بها. اسألني سؤالاً مباشراً عن بيانات المتجر.'
        : 'الرجاء كتابة سؤال واضح ومختصر (حتى 1000 حرف).',
      toolsUsed: [],
      promptVersion: PROMPT_VERSION,
    };
  }

  // جلب إعدادات الشركة الحالية فقط (معزولة بـ RLS)
  const { rows: cfgRows } = await withCompanyContext(
    pool,
    { token, companyId, readOnly: true },
    (c) => c.query('SELECT * FROM app.ai_runtime_config()'),
  );
  const cfg = cfgRows[0];
  if (!cfg || !cfg.enabled || (!cfg.api_key_enc && cfg.provider !== 'openai_compat')) {
    await recordAudit(pool, token, companyId, {
      provider: cfg?.provider,
      model: cfg?.model,
      questionMasked,
      status: 'not_configured',
      guardrailMs,
      errorCode: 'AI_NOT_CONFIGURED',
    });
    return {
      ok: false,
      status: 'not_configured',
      answer: 'المساعد الذكي غير مفعّل لهذه الشركة بعد. اطلب من المالك ربط مفتاحه الخاص من «الإدارة ← إعدادات المساعد».',
      toolsUsed: [],
      promptVersion: PROMPT_VERSION,
    };
  }

  if (Number(cfg.today_tokens || 0) >= Number(cfg.daily_token_limit || 50000)) {
    await recordAudit(pool, token, companyId, {
      provider: cfg.provider,
      model: cfg.model,
      questionMasked,
      status: 'limit_reached',
      guardrailMs,
      errorCode: 'DAILY_LIMIT_REACHED',
    });
    return {
      ok: false,
      status: 'limit_reached',
      answer: 'تم الوصول إلى الحد اليومي لاستهلاك المساعد لهذه الشركة. يمكنك تعديل الحد من «إعدادات المساعد» أو المحاولة غداً.',
      toolsUsed: [],
      promptVersion: PROMPT_VERSION,
    };
  }

  const apiKey = cfg.api_key_enc ? decryptApiKey(config.mfaKeys, cfg.api_key_enc) : '';
  let tokensIn = 0;
  let tokensOut = 0;
  let llmMs = 0;
  let toolMs = 0;
  const toolsUsed = [];

  try {
    // 1) توجيه واختيار أدوات القراءة فقط
    const tLlm0 = performance.now();
    const routed = await callProvider({
      provider: cfg.provider,
      model: cfg.model,
      baseUrl: cfg.base_url,
      apiKey,
      system: `${TOOL_ROUTER_PROMPT}\n\nالأدوات المتاحة:\n${describeToolsForPrompt()}`,
      userMessage: questionMasked,
      maxTokens: 250,
      fetchImpl,
    });
    llmMs += performance.now() - tLlm0;
    tokensIn += routed.tokensIn;
    tokensOut += routed.tokensOut;

    const plan = parseRouterJson(routed.text);
    if (!plan.calls.length) {
      await recordAudit(pool, token, companyId, {
        provider: cfg.provider,
        model: cfg.model,
        questionMasked,
        toolsUsed: [],
        status: 'ok',
        guardrailMs,
        toolMs: 0,
        llmMs,
        tokensIn,
        tokensOut,
      });
      return {
        ok: true,
        status: 'ok',
        answer: plan.direct_reply || 'أنا مساعد قيد، أساعدك في قراءة وشرح بيانات متجرك ضمن صلاحيات حسابك.',
        toolsUsed: [],
        promptVersion: PROMPT_VERSION,
        metrics: { guardrailMs: Math.round(guardrailMs), toolMs: 0, llmMs: Math.round(llmMs), tokensIn, tokensOut },
      };
    }

    // 2) تنفيذ الأدوات القرائية بجلسة المستخدم وصلاحياته
    const tTool0 = performance.now();
    const results = [];
    let anyDenied = false;
    for (const c of plan.calls) {
      const name = String(c?.tool || '');
      if (!name) continue;
      try {
        const res = await runReadOnlyTool({ pool, token, companyId, name, args: c?.args || {} });
        toolsUsed.push(name);
        if (res.denied) anyDenied = true;
        results.push(res);
      } catch (e) {
        if (e?.code === 'TOOL_NOT_ALLOWED') {
          await recordAudit(pool, token, companyId, {
            provider: cfg.provider,
            model: cfg.model,
            questionMasked,
            toolsUsed: [name],
            status: 'blocked',
            guardrailMs,
            toolMs: performance.now() - tTool0,
            llmMs,
            tokensIn,
            tokensOut,
            errorCode: 'TOOL_NOT_ALLOWED',
          });
          return {
            ok: false,
            status: 'blocked',
            answer: 'المساعد في وضع القراءة فقط ولا يستطيع تنفيذ عمليات تعديل أو ترحيل.',
            toolsUsed: [name],
            promptVersion: PROMPT_VERSION,
          };
        }
        throw e;
      }
    }
    toolMs = performance.now() - tTool0;

    if (anyDenied && results.every((r) => !r.ok)) {
      await recordAudit(pool, token, companyId, {
        provider: cfg.provider,
        model: cfg.model,
        questionMasked,
        toolsUsed,
        status: 'denied',
        guardrailMs,
        toolMs,
        llmMs,
        tokensIn,
        tokensOut,
        errorCode: 'PERMISSION_DENIED',
      });
      return {
        ok: false,
        status: 'denied',
        answer: 'صلاحية حسابك لا تسمح بعرض هذه المعلومة.',
        toolsUsed,
        promptVersion: PROMPT_VERSION,
      };
    }

    // 3) صياغة الجواب من نتائج الأدوات فقط (بلا حساب ذهني)
    const tLlm1 = performance.now();
    const final = await callProvider({
      provider: cfg.provider,
      model: cfg.model,
      baseUrl: cfg.base_url,
      apiKey,
      system: ANSWER_PROMPT,
      userMessage: `السؤال: ${questionMasked}\n\nنتائج الأدوات:\n${JSON.stringify(results)}`,
      maxTokens: 500,
      fetchImpl,
    });
    llmMs += performance.now() - tLlm1;
    tokensIn += final.tokensIn;
    tokensOut += final.tokensOut;

    await recordAudit(pool, token, companyId, {
      provider: cfg.provider,
      model: cfg.model,
      questionMasked,
      toolsUsed,
      status: 'ok',
      guardrailMs,
      toolMs,
      llmMs,
      tokensIn,
      tokensOut,
    });
    return {
      ok: true,
      status: 'ok',
      answer: final.text || 'لا أملك هذه المعلومة حالياً.',
      toolsUsed,
      promptVersion: PROMPT_VERSION,
      metrics: {
        guardrailMs: Math.round(guardrailMs),
        toolMs: Math.round(toolMs),
        llmMs: Math.round(llmMs),
        tokensIn,
        tokensOut,
      },
    };
  } catch (e) {
    const code = e?.code || 'AI_ERROR';
    await recordAudit(pool, token, companyId, {
      provider: cfg.provider,
      model: cfg.model,
      questionMasked,
      toolsUsed,
      status: 'error',
      guardrailMs,
      toolMs,
      llmMs,
      tokensIn,
      tokensOut,
      errorCode: code,
    });
    return {
      ok: false,
      status: 'error',
      error: code,
      answer: code === 'AI_AUTH_FAILED'
        ? 'تعذّر الاتصال بمزوّد الذكاء الاصطناعي — تأكد من صحة المفتاح في «إعدادات المساعد».'
        : code === 'AI_RATE_LIMIT'
          ? 'تم بلوغ حد الطلبات المؤقت عند المزوّد. حاول بعد قليل.'
          : 'تعذّر الحصول على إجابة حالياً. حاول مرة أخرى.',
      toolsUsed,
      promptVersion: PROMPT_VERSION,
    };
  }
}
