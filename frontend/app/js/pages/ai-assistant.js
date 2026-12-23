// صفحة «المساعد» + شاشة «إعدادات المساعد» (للمالك فقط).
// لغة عربية يومية واضحة بلا أي اختصارات تقنية خام أو رموز دفعات.
import { get, post, newOperationId } from '../api.js';
import { h, mount } from '../dom.js';
import { registerPage } from '../router.js';
import { getState, hasAny } from '../state.js';

const PROVIDERS = [
  { id: 'gemini', label: 'جيميناي', defaultModel: 'gemini-2.5-flash' },
  { id: 'openai', label: 'شات جي بي تي', defaultModel: 'gpt-4o-mini' },
  { id: 'anthropic', label: 'كلود', defaultModel: 'claude-3-5-haiku-latest' },
  { id: 'openai_compat', label: 'خادم متوافق أو محلي', defaultModel: 'llama-3.3-70b-versatile' },
];

const ROUTING_MODES = [
  { id: 'single', label: 'مزوّد واحد فقط' },
  { id: 'fallback', label: 'تحويل تلقائي للاحتياطي عند الانشغال' },
  { id: 'smart', label: 'توجيه ذكي (السريع للقراءة والاحتياطي للمسودات والصور)' },
];

const STATUS_LABELS = {
  ok: 'ناجح',
  draft_prepared: 'مسودة جاهزة للمعاينة',
  draft_confirmed: 'تم تأكيد المسودة',
  draft_cancelled: 'تم إلغاء المسودة',
  blocked: 'تم إيقافه للأمان',
  denied: 'خارج الصلاحية',
  limit_reached: 'بلغ الحد اليومي',
  not_configured: 'غير مفعّل بعد',
  error: 'خطأ مؤقت',
};

const INPUT_MODE_LABELS = {
  text: 'نصي',
  voice: 'صوتي',
  image: 'صورة',
};

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('تعذّرت قراءة ملف الصورة.'));
    reader.readAsDataURL(file);
  });
}

registerPage('ai-assistant', async (container) => {
  const { companyId } = getState();
  const statusEl = h('p.qd-muted', {}, 'جارٍ تحميل حالة المساعد...');
  const messagesEl = h('div.qd-ai-messages', {
    style: 'display:flex;flex-direction:column;gap:10px;min-height:180px;max-height:520px;overflow:auto;padding:12px;border:1px solid var(--ds-border, #e2e8f0);border-radius:12px;background:var(--ds-surface, #fff);',
  });
  const inputEl = h('input.qd-input', {
    type: 'text',
    placeholder: 'اسأل مثلاً: كم بعنا اليوم؟ أو حضّر مسودة فاتورة أو أرفق صورة فاتورة...',
    style: 'flex:1;min-width:180px;',
  });
  const sendBtn = h('button.qd-btn.qd-btn-primary', { type: 'submit' }, 'إرسال');
  const helperNoteEl = h('p.qd-muted', { style: 'margin:6px 0 0;font-size:12px;min-height:18px;' }, '');

  let pendingInputMode = 'text';
  let pendingImage = null; // { name, mimeType, data }
  let voiceAllowed = true;
  let recognition = null;
  let isRecording = false;

  const imagePillText = h('span', { style: 'font-size:13px;' }, '');
  const clearImageBtn = h('button.qd-btn', {
    type: 'button',
    style: 'padding:2px 8px;font-size:12px;',
    on: { click: () => {
      pendingImage = null;
      fileInput.value = '';
      imagePillWrap.style.display = 'none';
      helperNoteEl.textContent = '';
    } },
  }, 'إزالة');
  const imagePillWrap = h('div.qd-ai-image-pill', {
    style: 'display:none;align-items:center;gap:8px;margin-top:8px;padding:6px 10px;border:1px solid var(--ds-border, #cbd5e1);border-radius:10px;background:var(--ds-bg-subtle, #f8fafc);flex-wrap:wrap;',
  }, imagePillText, clearImageBtn);

  const fileInput = h('input', {
    type: 'file',
    accept: ALLOWED_IMAGE_TYPES.join(','),
    style: 'display:none;',
    on: { change: async () => {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      if (!ALLOWED_IMAGE_TYPES.includes(f.type)) {
        helperNoteEl.textContent = 'الرجاء اختيار صورة بصيغة مدعومة (JPG أو PNG أو WebP).';
        fileInput.value = '';
        return;
      }
      if (f.size > MAX_IMAGE_BYTES) {
        helperNoteEl.textContent = 'حجم الصورة يتجاوز الحد المسموح (4 ميجابايت).';
        fileInput.value = '';
        return;
      }
      try {
        const data = await readFileAsBase64(f);
        pendingImage = { name: f.name, mimeType: f.type, data };
        imagePillText.textContent = `صورة مرفقة للمعاينة: ${f.name}`;
        imagePillWrap.style.display = 'flex';
        helperNoteEl.textContent = 'أضف ملاحظة اختيارية أو اضغط «إرسال» ليقرأ المساعد الصورة ويجهّز لك مسودة للمعاينة.';
      } catch {
        helperNoteEl.textContent = 'تعذّرت قراءة الصورة المختارة.';
      }
    } },
  });

  const attachBtn = h('button.qd-btn.qd-ai-attach-btn', {
    type: 'button',
    title: 'إرفاق صورة فاتورة أو إيصال',
    on: { click: () => fileInput.click() },
  }, 'صورة فاتورة');

  const SpeechRec = typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
  const voiceBtn = h('button.qd-btn.qd-ai-voice-btn', {
    type: 'button',
    title: 'إدخال صوتي بالعربية والليبية (يظهر في الخانة لمراجعته قبل الإرسال)',
    on: { click: () => {
      if (!voiceAllowed) {
        helperNoteEl.textContent = 'الإدخال الصوتي غير مفعّل لهذه الشركة حالياً.';
        return;
      }
      if (!SpeechRec) {
        helperNoteEl.textContent = 'هذا المتصفح لا يدعم التسجيل الصوتي المباشر؛ يمكنك الكتابة أو استخدام لوحة مفاتيح الجوال الصوتية.';
        return;
      }
      if (isRecording && recognition) {
        recognition.stop();
        return;
      }
      try {
        recognition = new SpeechRec();
        recognition.lang = 'ar-LY';
        recognition.interimResults = false;
        recognition.maxAlternatives = 1;
        isRecording = true;
        voiceBtn.textContent = 'إيقاف الصوت';
        helperNoteEl.textContent = 'جارٍ الاستماع... تحدّث بوضوح، وسيظهر النص في الخانة لتراجعه قبل الإرسال.';
        recognition.onresult = (ev) => {
          const transcript = ev.results?.[0]?.[0]?.transcript?.trim() || '';
          if (transcript) {
            inputEl.value = inputEl.value ? `${inputEl.value.trim()} ${transcript}` : transcript;
            pendingInputMode = 'voice';
            helperNoteEl.textContent = 'تم تحويل الصوت إلى نص — راجعه في الخانة ثم اضغط «إرسال».';
            inputEl.focus();
          }
        };
        recognition.onerror = () => {
          helperNoteEl.textContent = 'تعذّر التقاط الصوت. تأكد من إذن الميكروفون وحاول مجدداً.';
        };
        recognition.onend = () => {
          isRecording = false;
          voiceBtn.textContent = 'تسجيل صوتي';
        };
        recognition.start();
      } catch {
        isRecording = false;
        voiceBtn.textContent = 'تسجيل صوتي';
        helperNoteEl.textContent = 'تعذّر بدء التسجيل الصوتي في هذا المتصفح.';
      }
    } },
  }, 'تسجيل صوتي');

  function addBubble(role, text, meta) {
    const isUser = role === 'user';
    const bubble = h('div', {
      style: [
        'max-width:85%',
        'padding:10px 14px',
        'border-radius:12px',
        'line-height:1.6',
        'white-space:pre-wrap',
        isUser ? 'align-self:flex-start;background:var(--ds-primary, #0f766e);color:#fff;' : 'align-self:flex-end;background:var(--ds-bg-subtle, #f1f5f9);color:var(--ds-text, #0f172a);',
      ].join(';'),
    }, text, meta ? h('div', { style: 'font-size:12px;opacity:.75;margin-top:4px;' }, meta) : '');
    messagesEl.appendChild(bubble);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function addDraftCard(proposal) {
    const p = proposal?.preview || {};
    const fields = Array.isArray(p.fields) ? p.fields : [];
    const lines = Array.isArray(p.lines) ? p.lines : [];
    const feedback = h('p', { style: 'margin:8px 0 0;font-size:13px;font-weight:600;' }, '');
    const actionsWrap = h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;' });

    const confirmBtn = h('button.qd-btn.qd-btn-primary', {
      type: 'button',
      on: { click: async () => {
        confirmBtn.disabled = true;
        cancelBtn.disabled = true;
        feedback.textContent = 'جارٍ الحفظ كمسودة عبر النظام...';
        try {
          const out = await post(`/api/v2/companies/${companyId}/ai/drafts/${proposal.id}/confirm`, {
            operationId: newOperationId(),
          });
          const body = out?.body || {};
          if (out?.status === 200 && body.ok) {
            feedback.textContent = body.message || 'تم الحفظ بنجاح كمسودة غير مرحَّلة ✓';
            if (p.targetHash && p.targetLabel) {
              actionsWrap.appendChild(h('a.qd-btn', { href: p.targetHash }, p.targetLabel));
            }
          } else {
            feedback.textContent = body.message || 'تعذّر حفظ المسودة.';
          }
        } catch (err) {
          feedback.textContent = err?.message || 'تعذّر تأكيد المسودة حالياً.';
        }
      } },
    }, 'تأكيد وحفظ كمسودة');

    const cancelBtn = h('button.qd-btn', {
      type: 'button',
      on: { click: async () => {
        confirmBtn.disabled = true;
        cancelBtn.disabled = true;
        feedback.textContent = 'جارٍ الإلغاء...';
        try {
          const out = await post(`/api/v2/companies/${companyId}/ai/drafts/${proposal.id}/cancel`, {});
          const body = out?.body || {};
          feedback.textContent = body.message || 'تم إلغاء المقترح ولم يُحفظ شيء.';
        } catch (err) {
          feedback.textContent = err?.message || 'تعذّر إلغاء المقترح.';
        }
      } },
    }, 'إلغاء');

    actionsWrap.appendChild(confirmBtn);
    actionsWrap.appendChild(cancelBtn);

    const fieldList = fields.length
      ? h('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:6px 12px;margin:8px 0;' },
        ...fields.map((f) => h('div', { style: 'font-size:13px;' },
          h('span.qd-muted', {}, `${f.label}: `),
          h('strong', {}, String(f.value ?? '—')),
        )))
      : '';

    let linesTable = '';
    if (lines.length) {
      const isJournal = lines[0] && ('debit' in lines[0] || 'credit' in lines[0]);
      linesTable = h('div', { style: 'overflow-x:auto;margin-top:8px;' },
        h('table.qd-table', {},
          h('thead', {}, h('tr', {}, ...(isJournal
            ? [h('th', {}, 'الحساب'), h('th', {}, 'مدين'), h('th', {}, 'دائن'), h('th', {}, 'بيان')]
            : [h('th', {}, 'الصنف'), h('th', {}, 'الكمية'), h('th', {}, 'السعر')]))),
          h('tbody', {}, ...lines.map((l) => h('tr', {}, ...(isJournal
            ? [h('td', {}, l.item || '—'), h('td', {}, l.debit || '0'), h('td', {}, l.credit || '0'), h('td', {}, l.memo || '—')]
            : [h('td', {}, l.item || '—'), h('td', {}, l.qty || '—'), h('td', {}, l.price || '—')])))),
        ),
      );
    }

    const card = h('div.qd-ai-draft-card', {
      style: 'align-self:stretch;padding:12px 14px;border:1px solid var(--ds-primary, #0f766e);border-radius:12px;background:var(--ds-surface, #fff);',
    },
      h('h3', { style: 'margin:0 0 6px;font-size:15px;' }, p.title || 'معاينة مسودة'),
      fieldList,
      linesTable,
      h('p.qd-muted', { style: 'margin:8px 0 0;font-size:12px;' }, p.notice || 'سيُحفظ هذا الطلب كمسودة غير مرحَّلة للمراجعة والترحيل من شاشته.'),
      actionsWrap,
      feedback,
    );
    messagesEl.appendChild(card);
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  const form = h('form', {
    style: 'display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;align-items:center;',
    on: { submit: async (ev) => {
      ev.preventDefault();
      const q = inputEl.value.trim();
      const img = pendingImage;
      if (!q && !img) return;
      const modeToSend = img ? 'image' : pendingInputMode;
      inputEl.value = '';
      pendingInputMode = 'text';
      pendingImage = null;
      fileInput.value = '';
      imagePillWrap.style.display = 'none';
      helperNoteEl.textContent = '';
      sendBtn.disabled = true;

      const userLabel = img ? `${q || 'اقرأ صورة الفاتورة وحضّر مسودة للمعاينة'} (مرفق: ${img.name})` : q;
      addBubble('user', userLabel);
      try {
        const payload = {
          question: q,
          input_mode: modeToSend,
          ...(img ? { image: { mimeType: img.mimeType, data: img.data } } : {}),
        };
        const res = (await post(`/api/v2/companies/${companyId}/ai/ask`, payload)).body;
        const routeNote = res.metrics?.routedVia === 'fallback' ? ' · عبر المزوّد الاحتياطي' : '';
        const meta = (res.status === 'ok' || res.status === 'draft_prepared') && res.metrics
          ? `الزمن: ${Math.round((res.metrics.guardrailMs || 0) + (res.metrics.toolMs || 0) + (res.metrics.llmMs || 0))} مللي ثانية${routeNote}`
          : (STATUS_LABELS[res.status] || '');
        addBubble('assistant', res.answer || 'لا أملك هذه المعلومة حالياً.', meta);
        if (res.draftProposal) addDraftCard(res.draftProposal);
      } catch (err) {
        addBubble('assistant', err?.message || 'تعذّر إرسال السؤال حالياً.');
      } finally {
        sendBtn.disabled = false;
        inputEl.focus();
      }
    } },
  }, inputEl, voiceBtn, attachBtn, fileInput, sendBtn);

  mount(container, h('div.qd-card', { style: 'max-width:860px;margin:0 auto;padding:18px;' },
    h('h1', { style: 'margin:0 0 6px;' }, 'المساعد'),
    h('p.qd-muted', { style: 'margin:0 0 12px;' }, 'يساعدك في قراءة بيانات متجرك، قراءة صور الفواتير، وتحضير المسودات لتراجعها وتؤكدها بنفسك — ولا يرحّل أي عملية تلقائياً.'),
    statusEl,
    messagesEl,
    imagePillWrap,
    form,
    helperNoteEl,
  ));

  try {
    const res = await get(`/api/v2/companies/${companyId}/ai-settings`);
    const s = res?.body?.item || res?.body;
    if (s && s.voice_enabled === false) {
      voiceAllowed = false;
      voiceBtn.style.display = 'none';
    }
    if (!s || !s.enabled || (!s.has_key && s.provider !== 'openai_compat')) {
      statusEl.textContent = 'المساعد غير مفعّل لهذه الشركة بعد. اطلب من المالك ربط مفتاحه الخاص من «الإدارة ← إعدادات المساعد».';
    } else {
      const pName = PROVIDERS.find((x) => x.id === s.provider)?.label || s.provider;
      const tier = s.plan_tier === 'paid' ? 'مدفوع' : 'مجاني';
      const routeLabel = s.routing_mode && s.routing_mode !== 'single' && s.fallback_provider
        ? ` · احتياطي: ${PROVIDERS.find((x) => x.id === s.fallback_provider)?.label || s.fallback_provider}`
        : '';
      statusEl.textContent = `متصل عبر ${pName} (${tier})${routeLabel} — الاستهلاك اليوم: ${s.today_tokens || 0} من ${s.daily_token_limit}`;
    }
  } catch {
    statusEl.textContent = 'تعذّر التحقق من حالة المساعد حالياً.';
  }
});

registerPage('ai-settings', async (container) => {
  const { companyId } = getState();
  if (!hasAny(['ai.settings.manage'])) {
    mount(container, h('div.qd-card', { style: 'padding:18px;' },
      h('h1', {}, 'إعدادات المساعد'),
      h('p.qd-muted', {}, 'هذه الشاشة خاصة بمالك الشركة فقط.'),
    ));
    return;
  }

  const noticeEl = h('p.qd-muted', {}, 'جارٍ تحميل الإعدادات...');
  const providerSel = h('select.qd-input', {}, ...PROVIDERS.map((p) => h('option', { value: p.id }, p.label)));
  const tierSel = h('select.qd-input', {},
    h('option', { value: 'free' }, 'مجاني'),
    h('option', { value: 'paid' }, 'مدفوع'),
  );
  const modelIn = h('input.qd-input', { type: 'text', placeholder: 'اسم النموذج' });
  const baseUrlIn = h('input.qd-input', { type: 'url', placeholder: 'أدخل رابط الخادم هنا' });
  const baseUrlWrap = h('label', { style: 'display:none;flex-direction:column;gap:4px;' }, h('span', {}, 'رابط الخادم المتوافق'), baseUrlIn);
  const keyIn = h('input.qd-input', { type: 'password', autocomplete: 'new-password', placeholder: 'الصق مفتاح الربط هنا (يُشفَّر ولا يُعرض مجدداً)' });
  const keyStateEl = h('span.qd-muted', { style: 'font-size:13px;' }, '');
  const limitIn = h('input.qd-input', { type: 'number', min: '1000', max: '10000000', step: '1000', value: '50000' });
  const enabledChk = h('input', { type: 'checkbox' });
  const voiceChk = h('input', { type: 'checkbox', checked: true });

  // إعدادات التوجيه والمزوّد الاحتياطي
  const routingSel = h('select.qd-input', {}, ...ROUTING_MODES.map((m) => h('option', { value: m.id }, m.label)));
  const fbProviderSel = h('select.qd-input', {}, ...PROVIDERS.map((p) => h('option', { value: p.id }, p.label)));
  const fbTierSel = h('select.qd-input', {},
    h('option', { value: 'free' }, 'مجاني'),
    h('option', { value: 'paid' }, 'مدفوع'),
  );
  const fbModelIn = h('input.qd-input', { type: 'text', placeholder: 'اسم النموذج الاحتياطي' });
  const fbBaseUrlIn = h('input.qd-input', { type: 'url', placeholder: 'أدخل رابط الخادم الاحتياطي هنا' });
  const fbBaseUrlWrap = h('label', { style: 'display:none;flex-direction:column;gap:4px;' }, h('span', {}, 'رابط الخادم الاحتياطي'), fbBaseUrlIn);
  const fbKeyIn = h('input.qd-input', { type: 'password', autocomplete: 'new-password', placeholder: 'الصق مفتاح المزوّد الاحتياطي (يُشفَّر ولا يُعرض مجدداً)' });
  const fbKeyStateEl = h('span.qd-muted', { style: 'font-size:13px;' }, '');
  const feedbackEl = h('p', { style: 'min-height:22px;margin:8px 0 0;' }, '');
  const auditBox = h('div', { style: 'margin-top:20px;' });

  const fbTestBtn = h('button.qd-btn', {
    type: 'button',
    on: { click: async () => {
      feedbackEl.textContent = 'جارٍ اختبار الاتصال بالمزوّد الاحتياطي...';
      try {
        const res = (await post(`/api/v2/companies/${companyId}/ai/test-connection`, {
          provider: fbProviderSel.value,
          model: fbModelIn.value.trim(),
          base_url: fbBaseUrlIn.value.trim(),
          api_key: fbKeyIn.value.trim(),
          target: 'fallback',
        })).body;
        feedbackEl.textContent = res.ok ? 'الاتصال الاحتياطي ناجح ✓' : (res.message || 'تعذّر الاتصال بالمزوّد الاحتياطي.');
      } catch (err) {
        feedbackEl.textContent = err?.message || 'تعذّر الاتصال بالمزوّد الاحتياطي.';
      }
    } },
  }, 'اختبار الاتصال الاحتياطي');

  const fbClearBtn = h('button.qd-btn', {
    type: 'button',
    on: { click: async () => {
      feedbackEl.textContent = 'جارٍ مسح المفتاح الاحتياطي...';
      try {
        await post(`/api/v2/companies/${companyId}/ai/settings`, {
          provider: providerSel.value,
          plan_tier: tierSel.value,
          model: modelIn.value.trim(),
          base_url: baseUrlIn.value.trim(),
          daily_token_limit: Number(limitIn.value) || 50000,
          enabled: enabledChk.checked,
          routing_mode: 'single',
          voice_enabled: voiceChk.checked,
          clear_fallback_key: true,
          operationId: newOperationId(),
        });
        fbKeyIn.value = '';
        fbKeyStateEl.textContent = 'غير مربوط';
        routingSel.value = 'single';
        syncProviderUi();
        feedbackEl.textContent = 'تم مسح المفتاح الاحتياطي والعودة لمزوّد واحد.';
      } catch (err) {
        feedbackEl.textContent = err?.message || 'تعذّر مسح المفتاح الاحتياطي.';
      }
    } },
  }, 'مسح المفتاح الاحتياطي');

  const fallbackPanel = h('div.qd-ai-fallback-panel', {
    style: 'display:none;flex-direction:column;gap:10px;padding:12px;border:1px solid var(--ds-border, #e2e8f0);border-radius:10px;background:var(--ds-bg-subtle, #f8fafc);',
  },
    h('strong', {}, 'إعدادات المزوّد الاحتياطي'),
    h('label', { style: 'display:flex;flex-direction:column;gap:4px;' }, h('span', {}, 'المزوّد الاحتياطي'), fbProviderSel),
    h('label', { style: 'display:flex;flex-direction:column;gap:4px;' }, h('span', {}, 'نوع الباقة الاحتياطية'), fbTierSel),
    h('label', { style: 'display:flex;flex-direction:column;gap:4px;' }, h('span', {}, 'النموذج الاحتياطي'), fbModelIn),
    fbBaseUrlWrap,
    h('label', { style: 'display:flex;flex-direction:column;gap:4px;' }, h('span', {}, 'مفتاح الربط الاحتياطي'), fbKeyIn, fbKeyStateEl),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;' }, fbTestBtn, fbClearBtn),
  );

  function syncProviderUi() {
    const p = PROVIDERS.find((x) => x.id === providerSel.value);
    if (p && !modelIn.dataset.touched) modelIn.value = p.defaultModel;
    baseUrlWrap.style.display = providerSel.value === 'openai_compat' ? 'flex' : 'none';

    const fbP = PROVIDERS.find((x) => x.id === fbProviderSel.value);
    if (fbP && !fbModelIn.dataset.touched) fbModelIn.value = fbP.defaultModel;
    fbBaseUrlWrap.style.display = fbProviderSel.value === 'openai_compat' ? 'flex' : 'none';
    fallbackPanel.style.display = routingSel.value === 'single' ? 'none' : 'flex';
  }
  providerSel.addEventListener('change', () => {
    delete modelIn.dataset.touched;
    syncProviderUi();
  });
  modelIn.addEventListener('input', () => { modelIn.dataset.touched = '1'; });
  fbProviderSel.addEventListener('change', () => {
    delete fbModelIn.dataset.touched;
    syncProviderUi();
  });
  fbModelIn.addEventListener('input', () => { fbModelIn.dataset.touched = '1'; });
  routingSel.addEventListener('change', syncProviderUi);

  const testBtn = h('button.qd-btn', {
    type: 'button',
    on: { click: async () => {
      feedbackEl.textContent = 'جارٍ اختبار الاتصال...';
      try {
        const res = (await post(`/api/v2/companies/${companyId}/ai/test-connection`, {
          provider: providerSel.value,
          model: modelIn.value.trim(),
          base_url: baseUrlIn.value.trim(),
          api_key: keyIn.value.trim(),
          target: 'primary',
        })).body;
        feedbackEl.textContent = res.ok ? 'الاتصال ناجح ✓' : (res.message || 'تعذّر الاتصال بالمزوّد.');
      } catch (err) {
        feedbackEl.textContent = err?.message || 'تعذّر الاتصال بالمزوّد.';
      }
    } },
  }, 'اختبار الاتصال');

  const clearBtn = h('button.qd-btn', {
    type: 'button',
    on: { click: async () => {
      feedbackEl.textContent = 'جارٍ مسح المفتاح...';
      try {
        await post(`/api/v2/companies/${companyId}/ai/settings`, {
          provider: providerSel.value,
          plan_tier: tierSel.value,
          model: modelIn.value.trim(),
          base_url: baseUrlIn.value.trim(),
          clear_key: true,
          daily_token_limit: Number(limitIn.value) || 50000,
          enabled: false,
          routing_mode: routingSel.value,
          voice_enabled: voiceChk.checked,
          operationId: newOperationId(),
        });
        keyIn.value = '';
        keyStateEl.textContent = 'غير مربوط';
        enabledChk.checked = false;
        feedbackEl.textContent = 'تم مسح المفتاح وإيقاف المساعد.';
      } catch (err) {
        feedbackEl.textContent = err?.message || 'تعذّر مسح المفتاح.';
      }
    } },
  }, 'مسح المفتاح');

  const form = h('form', {
    style: 'display:flex;flex-direction:column;gap:12px;margin-top:12px;',
    on: { submit: async (ev) => {
      ev.preventDefault();
      feedbackEl.textContent = 'جارٍ حفظ الإعدادات...';
      const useFallback = routingSel.value !== 'single';
      try {
        await post(`/api/v2/companies/${companyId}/ai/settings`, {
          provider: providerSel.value,
          plan_tier: tierSel.value,
          model: modelIn.value.trim(),
          base_url: baseUrlIn.value.trim(),
          api_key: keyIn.value.trim(),
          daily_token_limit: Number(limitIn.value) || 50000,
          enabled: enabledChk.checked,
          routing_mode: routingSel.value,
          voice_enabled: voiceChk.checked,
          ...(useFallback ? {
            fallback_provider: fbProviderSel.value,
            fallback_plan_tier: fbTierSel.value,
            fallback_model: fbModelIn.value.trim(),
            fallback_base_url: fbBaseUrlIn.value.trim(),
            fallback_api_key: fbKeyIn.value.trim(),
          } : {}),
          operationId: newOperationId(),
        });
        const hadNewKey = Boolean(keyIn.value.trim());
        const hadNewFbKey = Boolean(fbKeyIn.value.trim());
        keyIn.value = '';
        fbKeyIn.value = '';
        if (hadNewKey) keyStateEl.textContent = 'الحالة: مربوط ومشفّر ✓';
        if (hadNewFbKey) fbKeyStateEl.textContent = 'الحالة: مربوط ومشفّر ✓';
        feedbackEl.textContent = 'تم حفظ إعدادات المساعد بنجاح ✓';
      } catch (err) {
        feedbackEl.textContent = err?.message || 'تعذّر حفظ الإعدادات.';
      }
    } },
  },
    h('label', { style: 'display:flex;flex-direction:column;gap:4px;' }, h('span', {}, 'المزوّد الأساسي'), providerSel),
    h('label', { style: 'display:flex;flex-direction:column;gap:4px;' }, h('span', {}, 'نوع الباقة'), tierSel),
    h('label', { style: 'display:flex;flex-direction:column;gap:4px;' }, h('span', {}, 'النموذج'), modelIn),
    baseUrlWrap,
    h('label', { style: 'display:flex;flex-direction:column;gap:4px;' },
      h('span', {}, 'مفتاح الربط'),
      keyIn,
      keyStateEl,
    ),
    h('label', { style: 'display:flex;flex-direction:column;gap:4px;' }, h('span', {}, 'طريقة توجيه الطلبات'), routingSel),
    fallbackPanel,
    h('label', { style: 'display:flex;flex-direction:column;gap:4px;' }, h('span', {}, 'الحد اليومي للاستهلاك'), limitIn),
    h('label', { style: 'display:flex;align-items:center;gap:8px;' }, voiceChk, h('span', {}, 'تفعيل الإدخال الصوتي في شاشة المساعد')),
    h('label', { style: 'display:flex;align-items:center;gap:8px;' }, enabledChk, h('span', {}, 'تفعيل المساعد لهذه الشركة')),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;' },
      h('button.qd-btn.qd-btn-primary', { type: 'submit' }, 'حفظ الإعدادات'),
      testBtn,
      clearBtn,
    ),
    feedbackEl,
  );

  mount(container, h('div.qd-card', { style: 'max-width:720px;margin:0 auto;padding:18px;' },
    h('h1', { style: 'margin:0 0 6px;' }, 'إعدادات المساعد'),
    h('p.qd-muted', { style: 'margin:0 0 8px;' }, 'لكل شركة مفتاح ربط خاص بها ومشفّر. بعد الحفظ لا يعود المفتاح للظهور في المتصفح أبداً.'),
    noticeEl,
    form,
    auditBox,
  ));

  try {
    const res = await get(`/api/v2/companies/${companyId}/ai-settings`);
    const s = res?.body?.item || res?.body;
    if (s) {
      providerSel.value = s.provider || 'gemini';
      tierSel.value = s.plan_tier || 'free';
      modelIn.value = s.model || PROVIDERS[0].defaultModel;
      modelIn.dataset.touched = '1';
      baseUrlIn.value = s.base_url || '';
      limitIn.value = String(s.daily_token_limit || 50000);
      enabledChk.checked = Boolean(s.enabled);
      voiceChk.checked = s.voice_enabled !== false;
      routingSel.value = s.routing_mode || 'single';
      fbProviderSel.value = s.fallback_provider || 'openai';
      fbTierSel.value = s.fallback_plan_tier || 'paid';
      fbModelIn.value = s.fallback_model || PROVIDERS[1].defaultModel;
      if (s.fallback_model) fbModelIn.dataset.touched = '1';
      fbBaseUrlIn.value = s.fallback_base_url || '';
      keyStateEl.textContent = s.has_key ? 'الحالة: مربوط ومشفّر ✓' : 'الحالة: غير مربوط بعد';
      fbKeyStateEl.textContent = s.has_fallback_key ? 'الحالة: مربوط ومشفّر ✓' : 'الحالة: غير مربوط بعد';
      noticeEl.textContent = `استهلاك اليوم: ${s.today_tokens || 0} من ${s.daily_token_limit || 50000}`;
    } else {
      noticeEl.textContent = 'اختر المزوّد وأدخل مفتاح شركتك للبدء.';
    }
    syncProviderUi();
  } catch {
    noticeEl.textContent = 'تعذّر تحميل الإعدادات الحالية.';
  }

  try {
    const logRes = await get(`/api/v2/companies/${companyId}/ai-audit-log`);
    const items = logRes?.body?.items || [];
    if (items.length) {
      mount(auditBox, h('div', {},
        h('h3', { style: 'margin:12px 0 8px;' }, 'آخر استخدامات المساعد'),
        h('div', { style: 'overflow-x:auto;' },
          h('table.qd-table', {},
            h('thead', {}, h('tr', {},
              h('th', {}, 'السؤال'),
              h('th', {}, 'الإدخال'),
              h('th', {}, 'المسار'),
              h('th', {}, 'الحالة'),
              h('th', {}, 'الاستهلاك'),
            )),
            h('tbody', {}, ...items.slice(0, 15).map((r) => h('tr', {},
              h('td', {}, String(r.question_masked || '').slice(0, 60)),
              h('td', {}, INPUT_MODE_LABELS[r.input_mode] || 'نصي'),
              h('td', {}, r.routed_via === 'fallback' ? 'احتياطي' : 'أساسي'),
              h('td', {}, STATUS_LABELS[r.status] || r.status),
              h('td', {}, String((r.tokens_in || 0) + (r.tokens_out || 0))),
            ))),
          ),
        ),
      ));
    }
  } catch {
    // لا نعرض خطأ لو لم توجد سجلات بعد
  }
});
