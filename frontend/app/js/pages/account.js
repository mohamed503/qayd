// صفحة «حسابي» (R6-0 T5): الملف، تفعيل/إلغاء المصادقة الثنائية، تغيير كلمة المرور، الجلسات.
// إجراءات حسّاسة (mfaEnroll/mfaConfirm/mfaCodes/mfaDisable/changePassword) تحتاج جلسة «طازجة»؛
// REAUTH_REQUIRED يُعرَض كنافذة تأكيد صغيرة (كلمة المرور، ورمز إن كان MFA مفعَّلاً) ثم تُعاد المحاولة.
import { h, mount } from '../dom.js';
import { get, post } from '../api.js';
import { icon } from '../icons.js';
import { dateTime } from '../format.js';
import { openDialog, confirmDialog } from '../components/dialog.js';
import { errorBox } from '../components/form.js';
import { toast } from '../components/toast.js';
import { registerPage } from '../router.js';

/** نافذة «تأكيد هويتك» (كلمة المرور، ورمز إن كان MFA مفعَّلاً)، مبنية على <dialog> المشترك (T6). */
function showReauthPrompt(needsCode) {
  return openDialog((panel, close) => {
    const passwordInput = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    const codeInput = needsCode ? h('input', { type: 'text', inputmode: 'numeric', maxlength: 6, autocomplete: 'one-time-code' }) : null;
    let busy = false;
    let error = null;
    function paint() {
      panel.replaceChildren(
        h('h2', {}, 'تأكيد هويتك'),
        errorBox(error),
        h('form', {
          on: {
            submit: async (e) => {
              e.preventDefault();
              if (busy) return;
              busy = true; error = null; paint();
              try {
                await post('/api/v2/auth/reauth', { password: passwordInput.value, ...(codeInput ? { code: codeInput.value.trim() } : {}) });
                close(true);
              } catch (err) {
                error = err.message; busy = false; paint();
              }
            },
          },
        },
          h('label', {}, 'كلمة المرور', passwordInput),
          needsCode ? h('label', {}, 'رمز التحقق', codeInput) : null,
          h('div.qd-modal-actions', {},
            h('button.qd-btn-secondary', { type: 'button', on: { click: () => close(false) } }, 'إلغاء'),
            h('button.qd-btn-primary', { type: 'submit', disabled: busy }, busy ? 'جارٍ التأكيد...' : 'تأكيد'),
          ),
        ),
      );
    }
    paint();
  });
}

/** ينفّذ action()؛ عند REAUTH_REQUIRED يعرض نافذة تأكيد ثم يعيد المحاولة مرة واحدة. */
async function withReauth(me, action) {
  try {
    return await action();
  } catch (err) {
    if (err.code !== 'REAUTH_REQUIRED') throw err;
    const confirmed = await showReauthPrompt(Boolean(me.mfa));
    if (!confirmed) throw new Error('cancelled');
    return action();
  }
}

function copyButton(getText) {
  return h('button.qd-icon-btn', {
    type: 'button', title: 'نسخ',
    on: {
      click: async (e) => {
        await navigator.clipboard.writeText(getText());
        const btn = e.currentTarget;
        const old = btn.textContent;
        btn.textContent = '✓';
        setTimeout(() => { btn.textContent = old; }, 1200);
      },
    },
  }, icon('copy', { size: 16 }));
}

function renderMfaSection(me, onChanged) {
  const box = h('div.qd-card');
  function paintOff() {
    mount(box, [
      h('h3', {}, icon('key'), ' المصادقة الثنائية'),
      h('p.qd-muted', {}, 'غير مفعّلة. فعّلها لحماية إضافية لحسابك.'),
      h('button.qd-btn-primary', {
        type: 'button',
        on: {
          click: async () => {
            try {
              const r = await withReauth(me, () => post('/api/v2/auth/mfa/enroll', {}));
              paintEnroll(r.body.secret, r.body.uri);
            } catch (err) { if (err.message !== 'cancelled') toast(err.message || String(err), { kind: 'error' }); }
          },
        },
      }, 'تفعيل المصادقة الثنائية'),
    ]);
  }

  function paintEnroll(secret, uri) {
    const codeInput = h('input', { type: 'text', inputmode: 'numeric', maxlength: 6, autocomplete: 'one-time-code' });
    let error = null;
    let busy = false;
    function paint() {
      mount(box, [
        h('h3', {}, icon('key'), ' تفعيل المصادقة الثنائية'),
        h('p.qd-muted', {}, 'أضف هذا المفتاح في تطبيق مصادقة (Google Authenticator أو ما شابه):'),
        h('div.qd-secret-row', {}, h('code', {}, secret), copyButton(() => secret)),
        h('div.qd-secret-row', {}, h('code.qd-muted', {}, uri), copyButton(() => uri)),
        error ? h('p.qd-form-error', { role: 'alert' }, error) : null,
        h('form', {
          on: {
            submit: async (e) => {
              e.preventDefault();
              if (busy) return;
              busy = true; error = null; paint();
              try {
                // onChanged() يُؤجَّل حتى يضغط المستخدم «حفظتها، إغلاق» في paintRecoveryCodes نفسها؛
                // استدعاؤه هنا فوراً كان يستبدل شاشة الرموز قبل أن يراها المستخدم (خطأ وُجد واختُبر).
                const r = await post('/api/v2/auth/mfa/confirm', { code: codeInput.value.trim() });
                paintRecoveryCodes(r.body.recoveryCodes);
              } catch (err) { error = err.message; busy = false; paint(); }
            },
          },
        },
          h('label', {}, 'أدخل الرمز الظاهر في التطبيق', codeInput),
          h('button.qd-btn-primary', { type: 'submit', disabled: busy }, busy ? 'جارٍ التأكيد...' : 'تأكيد التفعيل'),
        ),
      ]);
    }
    paint();
  }

  function paintRecoveryCodes(codes) {
    mount(box, [
      h('h3', {}, icon('key'), ' رموز الاسترجاع'),
      h('p.qd-muted', {}, 'احفظ هذه الرموز في مكان آمن. كل رمز يُستعمل مرة واحدة إن فقدت هاتفك. لن تُعرض كاملة مرة أخرى.'),
      h('div.qd-recovery-codes', {}, ...codes.map((c) => h('code', {}, c))),
      h('button.qd-btn-primary', { type: 'button', on: { click: () => { onChanged(); } } }, 'حفظتها، إغلاق'),
    ]);
  }

  function paintOn() {
    mount(box, [
      h('h3', {}, icon('key'), ' المصادقة الثنائية مفعّلة'),
      h('p.qd-muted', {}, 'حسابك محمي برمز من تطبيق المصادقة.'),
      h('div.qd-row-actions', {},
        h('button.qd-btn-secondary', {
          type: 'button',
          on: {
            click: async () => {
              try {
                const r = await withReauth(me, () => post('/api/v2/auth/mfa/codes', {}));
                paintRecoveryCodes(r.body.recoveryCodes);
              } catch (err) { if (err.message !== 'cancelled') toast(err.message || String(err), { kind: 'error' }); }
            },
          },
        }, 'رموز استرجاع جديدة'),
        h('button.qd-btn-danger', {
          type: 'button',
          on: {
            click: async () => {
              const ok = await confirmDialog({ title: 'إلغاء المصادقة الثنائية', message: 'هذا يقلّل حماية حسابك. متابعة؟', confirmLabel: 'إلغاء المصادقة', danger: true });
              if (!ok) return;
              try {
                await withReauth(me, () => post('/api/v2/auth/mfa/disable', {}));
                onChanged();
              } catch (err) { if (err.message !== 'cancelled') toast(err.message || String(err), { kind: 'error' }); }
            },
          },
        }, 'إلغاء المصادقة الثنائية'),
      ),
    ]);
  }

  me.mfa ? paintOn() : paintOff();
  return box;
}

function renderPasswordSection(me) {
  const box = h('div.qd-card');
  let busy = false;
  let error = null;
  let done = false;
  function paint() {
    const passwordInput = h('input', { type: 'password', autocomplete: 'new-password', required: true });
    mount(box, [
      h('h3', {}, icon('lock'), ' كلمة المرور'),
      done ? h('p.qd-form-notice', {}, 'تم تغيير كلمة المرور.') : null,
      errorBox(error),
      h('form', {
        on: {
          submit: async (e) => {
            e.preventDefault();
            if (busy) return;
            busy = true; error = null; done = false; paint();
            try {
              await withReauth(me, () => post('/api/v2/auth/password/change', { password: passwordInput.value }));
              done = true; busy = false; paint();
            } catch (err) {
              if (err.message === 'cancelled') { busy = false; paint(); return; }
              error = err.message; busy = false; paint();
            }
          },
        },
      },
        h('label', {}, 'كلمة المرور الجديدة', passwordInput),
        h('button.qd-btn-primary', { type: 'submit', disabled: busy }, busy ? 'جارٍ الحفظ...' : 'تغيير كلمة المرور'),
      ),
    ]);
  }
  paint();
  return box;
}

function renderSessionsSection() {
  const box = h('div.qd-card');
  async function load() {
    const { items } = (await get('/api/v2/auth/sessions')).body;
    mount(box, [
      h('h3', {}, icon('clock'), ' الجلسات المفتوحة'),
      h('div.qd-sessions-list', {}, ...items.map((s) => h('div.qd-session-row', {},
        h('div', {}, h('strong', {}, s.client_label || 'جهاز غير معروف'), s.current ? h('span.qd-badge', {}, 'هذا الجهاز') : null),
        h('div.qd-muted', {}, `آخر نشاط: ${dateTime(s.last_seen_at)}`),
        s.current ? null : h('button.qd-btn-secondary', {
          type: 'button',
          on: {
            click: async () => {
              await post(`/api/v2/auth/sessions/${s.session_id}/revoke`, {});
              load();
            },
          },
        }, 'إنهاء'),
      ))),
      h('button.qd-btn-danger', {
        type: 'button',
        on: {
          click: async () => {
            const ok = await confirmDialog({ title: 'تسجيل الخروج من كل الأجهزة', message: 'بما فيها هذا الجهاز. متابعة؟', confirmLabel: 'تسجيل الخروج', danger: true });
            if (!ok) return;
            await post('/api/v2/auth/logout-all', {});
            location.replace('/');
          },
        },
      }, 'تسجيل الخروج من كل الأجهزة'),
    ]);
  }
  load();
  return box;
}

registerPage('account', (container) => {
  mount(container, h('div.qd-loading', {}, 'تحميل...'));
  get('/api/v2/auth/me').then(({ body: me }) => {
    const root = h('div.qd-account', {},
      h('h1', {}, 'حسابي'),
      h('div.qd-card', {}, h('h3', {}, me.displayName), h('p.qd-muted', {}, me.email)),
    );
    let mfaBox = renderMfaSection(me, refreshMfa);
    function refreshMfa() {
      get('/api/v2/auth/me').then(({ body: freshMe }) => {
        const next = renderMfaSection(freshMe, refreshMfa);
        mfaBox.replaceWith(next);
        mfaBox = next;
      });
    }
    root.append(mfaBox, renderPasswordSection(me), renderSessionsSection());
    mount(container, root);
  });
});
