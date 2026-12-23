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
  { id: 'openai_compat', label: 'خادم متوافق', defaultModel: 'llama-3.3-70b-versatile' },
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

registerPage('ai-assistant', async (container) => {
  const { companyId } = getState();
  const statusEl = h('p.qd-muted', {}, 'جارٍ تحميل حالة المساعد...');
  const messagesEl = h('div.qd-ai-messages', {
    style: 'display:flex;flex-direction:column;gap:10px;min-height:180px;max-height:520px;overflow:auto;padding:12px;border:1px solid var(--ds-border, #e2e8f0);border-radius:12px;background:var(--ds-surface, #fff);',
  });
  const inputEl = h('input.qd-input', {
    type: 'text',
    placeholder: 'اسأل مثلاً: كم بعنا اليوم؟ أو حضّر مسودة فاتورة أو أضف مورداً جديداً...',
    style: 'flex:1;min-width:0;',
  });
  const sendBtn = h('button.qd-btn.qd-btn-primary', { type: 'submit' }, 'إرسال');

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
    style: 'display:flex;gap:8px;margin-top:12px;flex-wrap:wrap;',
    on: { submit: async (ev) => {
      ev.preventDefault();
      const q = inputEl.value.trim();
      if (!q) return;
      inputEl.value = '';
      sendBtn.disabled = true;
      addBubble('user', q);
      try {
        const res = (await post(`/api/v2/companies/${companyId}/ai/ask`, { question: q })).body;
        const meta = (res.status === 'ok' || res.status === 'draft_prepared') && res.metrics
          ? `الزمن: ${Math.round((res.metrics.guardrailMs || 0) + (res.metrics.toolMs || 0) + (res.metrics.llmMs || 0))} مللي ثانية`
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
  }, inputEl, sendBtn);

  mount(container, h('div.qd-card', { style: 'max-width:860px;margin:0 auto;padding:18px;' },
    h('h1', { style: 'margin:0 0 6px;' }, 'المساعد'),
    h('p.qd-muted', { style: 'margin:0 0 12px;' }, 'يساعدك في قراءة بيانات متجرك وتحضير المسودات لتراجعها وتؤكدها بنفسك — ولا يرحّل أي عملية تلقائياً.'),
    statusEl,
    messagesEl,
    form,
  ));

  try {
    const res = await get(`/api/v2/companies/${companyId}/ai-settings`);
    const s = res?.body?.item || res?.body;
    if (!s || !s.enabled || (!s.has_key && s.provider !== 'openai_compat')) {
      statusEl.textContent = 'المساعد غير مفعّل لهذه الشركة بعد. اطلب من المالك ربط مفتاحه الخاص من «الإدارة ← إعدادات المساعد».';
    } else {
      const pName = PROVIDERS.find((x) => x.id === s.provider)?.label || s.provider;
      const tier = s.plan_tier === 'paid' ? 'مدفوع' : 'مجاني';
      statusEl.textContent = `متصل عبر ${pName} (${tier}) — الاستهلاك اليوم: ${s.today_tokens || 0} من ${s.daily_token_limit}`;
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
  const feedbackEl = h('p', { style: 'min-height:22px;margin:8px 0 0;' }, '');
  const auditBox = h('div', { style: 'margin-top:20px;' });

  function syncProviderUi() {
    const p = PROVIDERS.find((x) => x.id === providerSel.value);
    if (p && !modelIn.dataset.touched) modelIn.value = p.defaultModel;
    baseUrlWrap.style.display = providerSel.value === 'openai_compat' ? 'flex' : 'none';
  }
  providerSel.addEventListener('change', () => {
    delete modelIn.dataset.touched;
    syncProviderUi();
  });
  modelIn.addEventListener('input', () => { modelIn.dataset.touched = '1'; });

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
        })).body;
        feedbackEl.textContent = res.ok ? 'الاتصال ناجح ✓' : 'تعذّر الاتصال بالمزوّد.';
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
      try {
        await post(`/api/v2/companies/${companyId}/ai/settings`, {
          provider: providerSel.value,
          plan_tier: tierSel.value,
          model: modelIn.value.trim(),
          base_url: baseUrlIn.value.trim(),
          api_key: keyIn.value.trim(),
          daily_token_limit: Number(limitIn.value) || 50000,
          enabled: enabledChk.checked,
          operationId: newOperationId(),
        });
        const hadNewKey = Boolean(keyIn.value.trim());
        keyIn.value = '';
        if (hadNewKey) keyStateEl.textContent = 'الحالة: مربوط ومشفّر ✓';
        feedbackEl.textContent = 'تم حفظ إعدادات المساعد بنجاح ✓';
      } catch (err) {
        feedbackEl.textContent = err?.message || 'تعذّر حفظ الإعدادات.';
      }
    } },
  },
    h('label', { style: 'display:flex;flex-direction:column;gap:4px;' }, h('span', {}, 'المزوّد'), providerSel),
    h('label', { style: 'display:flex;flex-direction:column;gap:4px;' }, h('span', {}, 'نوع الباقة'), tierSel),
    h('label', { style: 'display:flex;flex-direction:column;gap:4px;' }, h('span', {}, 'النموذج'), modelIn),
    baseUrlWrap,
    h('label', { style: 'display:flex;flex-direction:column;gap:4px;' },
      h('span', {}, 'مفتاح الربط'),
      keyIn,
      keyStateEl,
    ),
    h('label', { style: 'display:flex;flex-direction:column;gap:4px;' }, h('span', {}, 'الحد اليومي للاستهلاك'), limitIn),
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
      keyStateEl.textContent = s.has_key ? 'الحالة: مربوط ومشفّر ✓' : 'الحالة: غير مربوط بعد';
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
              h('th', {}, 'الحالة'),
              h('th', {}, 'الاستهلاك'),
            )),
            h('tbody', {}, ...items.slice(0, 10).map((it) => h('tr', {},
              h('td', {}, it.question_masked || '—'),
              h('td', {}, STATUS_LABELS[it.status] || it.status),
              h('td', {}, String((it.tokens_in || 0) + (it.tokens_out || 0))),
            ))),
          ),
        ),
      ));
    }
  } catch {
    // السجل اختياري للعرض
  }
});
