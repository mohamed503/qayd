// محوّل مزوّدي الذكاء الاصطناعي الموحّد (AI-1):
// يقبل Gemini وChatGPT (OpenAI) وClaude (Anthropic) سواء مجاني أو مدفوع،
// إضافةً إلى أي خادم متوافق مع واجهة OpenAI (مثل Ollama أو OpenRouter أو Groq).
// اتصال HTTP مباشر (fetch) — صفر تبعيات جديدة.

export const DEFAULT_MODELS = {
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-haiku-latest',
  openai_compat: 'llama-3.3-70b-versatile',
};

const TIMEOUT_MS = 20000;

async function fetchJson(url, init, fetchImpl = globalThis.fetch) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { ...init, signal: ctrl.signal });
    const text = await res.text();
    let json = {};
    try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text.slice(0, 200) }; }
    if (!res.ok) {
      const err = new Error(`PROVIDER_HTTP_${res.status}`);
      err.code = res.status === 401 || res.status === 403 ? 'AI_AUTH_FAILED' : res.status === 429 ? 'AI_RATE_LIMIT' : 'AI_PROVIDER_ERROR';
      err.status = res.status;
      throw err;
    }
    return json;
  } catch (e) {
    if (e.name === 'AbortError') {
      const err = new Error('AI_TIMEOUT');
      err.code = 'AI_TIMEOUT';
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export function validateBaseUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch {
    const err = new Error('AI_BASE_URL_INVALID'); err.code = 'AI_BASE_URL_INVALID'; throw err;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) {
    const err = new Error('AI_BASE_URL_BLOCKED'); err.code = 'AI_BASE_URL_BLOCKED'; throw err;
  }
  const h = u.hostname.toLowerCase();
  if (h === 'metadata.google.internal' || h === '0.0.0.0' || /^169\.254\./.test(h)) {
    const err = new Error('AI_BASE_URL_BLOCKED'); err.code = 'AI_BASE_URL_BLOCKED'; throw err;
  }
  return u.origin + u.pathname.replace(/\/+$/, '');
}

export async function callProvider({ provider, model, baseUrl, apiKey, system, userMessage, maxTokens = 600, fetchImpl = globalThis.fetch }) {
  const m = model || DEFAULT_MODELS[provider] || DEFAULT_MODELS.gemini;

  if (provider === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`;
    const data = await fetchJson(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': String(apiKey || ''),
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: userMessage }] }],
        generationConfig: { temperature: 0, maxOutputTokens: maxTokens },
      }),
    }, fetchImpl);
    const text = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim() || '';
    const usage = data.usageMetadata || {};
    return {
      text,
      tokensIn: Number(usage.promptTokenCount || 0),
      tokensOut: Number(usage.candidatesTokenCount || 0),
    };
  }

  if (provider === 'openai' || provider === 'openai_compat') {
    const root = provider === 'openai'
      ? 'https://api.openai.com/v1'
      : validateBaseUrl(baseUrl);
    if (!root) {
      const err = new Error('AI_BASE_URL_REQUIRED');
      err.code = 'AI_BASE_URL_REQUIRED';
      throw err;
    }
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const data = await fetchJson(`${root}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: m,
        temperature: 0,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: userMessage },
        ],
      }),
    }, fetchImpl);
    const text = data.choices?.[0]?.message?.content?.trim() || '';
    const usage = data.usage || {};
    return {
      text,
      tokensIn: Number(usage.prompt_tokens || 0),
      tokensOut: Number(usage.completion_tokens || 0),
    };
  }

  if (provider === 'anthropic') {
    const data = await fetchJson('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': String(apiKey || ''),
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: m,
        max_tokens: maxTokens,
        temperature: 0,
        system,
        messages: [{ role: 'user', content: userMessage }],
      }),
    }, fetchImpl);
    const text = (data.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim();
    const usage = data.usage || {};
    return {
      text,
      tokensIn: Number(usage.input_tokens || 0),
      tokensOut: Number(usage.output_tokens || 0),
    };
  }

  const err = new Error('AI_PROVIDER_UNSUPPORTED');
  err.code = 'AI_PROVIDER_UNSUPPORTED';
  throw err;
}

export async function testProviderConnection({ provider, model, baseUrl, apiKey, fetchImpl = globalThis.fetch }) {
  const res = await callProvider({
    provider,
    model,
    baseUrl,
    apiKey,
    system: 'أجب بكلمة واحدة فقط: متصل',
    userMessage: 'اختبار الاتصال',
    maxTokens: 16,
    fetchImpl,
  });
  return { ok: true, reply: res.text.slice(0, 40), tokensIn: res.tokensIn, tokensOut: res.tokensOut };
}
