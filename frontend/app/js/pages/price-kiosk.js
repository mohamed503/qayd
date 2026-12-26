// شاشة فحص السعر الذاتية للزبون (Price Checker Kiosk) — مقفولة بملء الشاشة للممرات والسوبرماركت.
// يمسح الزبون الباركود فيظهر اسم الصنف وصورته وسعر القطعة وأسعار الصندوق/الدستة تلقائياً، ثم تعود لوضع الاستعداد.
import { h, mount } from '../dom.js';
import { icon } from '../icons.js';
import { get } from '../api.js';
import { money } from '../format.js';

const POS = '/api/v2/pos';
const RESET_MS = 7500;

export function renderPriceKiosk(container, opts = {}) {
  const storeName = opts.store || 'قيد';
  const currency = opts.currency || 'د.ل';
  const host = h('div.qp-kiosk');
  const stage = h('main.qp-kiosk-stage', { 'aria-live': 'polite' });
  const scanIn = h('input.qp-kiosk-input', {
    type: 'text',
    autocomplete: 'off',
    inputmode: 'text',
    placeholder: 'امسح الباركود هنا...',
    'aria-label': 'مسح الباركود لمعرفة السعر',
  });

  let resetTimer = null;
  let scanBuf = '';
  let scanAt = 0;

  function showIdle() {
    clearTimeout(resetTimer);
    mount(stage, h('div.qp-kiosk-idle', {},
      h('div.qp-kiosk-badge', {}, icon('tag', { size: 48 })),
      h('h1', {}, 'امسح باركود أي صنف لمعرفة سعره'),
      h('p', {}, 'ضع الباركود أمام الماسح ليظهر السعر بالقطعة والصندوق فوراً.'),
      h('div.qp-kiosk-scanbox', {}, scanIn)));
    setTimeout(() => scanIn.focus(), 30);
  }

  function showError(msg) {
    clearTimeout(resetTimer);
    mount(stage, h('div.qp-kiosk-err', {},
      h('div.qp-kiosk-err-ic', {}, icon('alert-triangle', { size: 44 })),
      h('h2', {}, msg || 'لم يتم العثور على هذا الباركود'),
      h('p', {}, 'تأكد من توجيه الباركود بشكل واضح أو استفسر من أقرب موظف.'),
      h('div.qp-kiosk-scanbox', {}, scanIn)));
    scanIn.value = '';
    setTimeout(() => scanIn.focus(), 30);
    resetTimer = setTimeout(showIdle, 4500);
  }

  function showProduct(r) {
    clearTimeout(resetTimer);
    const units = Array.isArray(r.units) ? r.units : [];
    const baseUnit = units.find((u) => Number(u.factor) === 1) || units[0] || null;
    const packUnits = units.filter((u) => u !== baseUnit && u.price !== null && u.price !== undefined);

    mount(stage, h('div.qp-kiosk-result', {},
      h('div.qp-kiosk-main', {},
        r.image_url
          ? h('img.qp-kiosk-img', { src: r.image_url, alt: r.product_name || '' })
          : h('div.qp-kiosk-img-ph', { 'aria-hidden': 'true' }, icon('package', { size: 54 })),
        h('div.qp-kiosk-info', {},
          h('h1.qp-kiosk-name', {}, r.product_name || '—'),
          r.variant_label ? h('p.qp-kiosk-var', {}, r.variant_label) : null,
          h('div.qp-kiosk-price-hero', {},
            h('span.qp-kiosk-unit-lbl', {}, `سعر ${baseUnit?.unit || 'القطعة'}`),
            h('strong.qp-kiosk-price-val', { dir: 'ltr' },
              baseUnit && baseUnit.price !== null && baseUnit.price !== undefined
                ? `${money(baseUnit.price)} ${currency}`
                : 'السعر عند الكاشير')))),
      packUnits.length
        ? h('div.qp-kiosk-packs', {},
            h('div.qp-kiosk-packs-ttl', {}, 'أسعار الجملة والعبوات الأخرى'),
            h('div.qp-kiosk-packs-grid', {}, ...packUnits.map((u) => h('div.qp-kiosk-pack-card', {},
              h('div.qp-kiosk-pack-name', {}, u.unit),
              Number(u.factor) > 1 ? h('div.qp-kiosk-pack-fac', {}, `يحتوي ${Number(u.factor)} ${baseUnit?.unit || 'قطعة'}`) : null,
              h('div.qp-kiosk-pack-price', { dir: 'ltr' }, `${money(u.price)} ${currency}`)))))
        : null,
      h('div.qp-kiosk-bar', {}, h('div.qp-kiosk-bar-fill')),
      h('div.qp-kiosk-scanbox.is-compact', {}, scanIn)));

    scanIn.value = '';
    setTimeout(() => scanIn.focus(), 30);
    resetTimer = setTimeout(showIdle, RESET_MS);
  }

  async function lookupBarcode(raw) {
    const code = String(raw || '').trim();
    if (!code) return;
    clearTimeout(resetTimer);
    mount(stage, h('div.qp-kiosk-loading', {}, 'جاري فحص السعر...'));
    try {
      const found = (await get(`${POS}/lookup?code=${encodeURIComponent(code)}`)).body;
      if (!found?.variant_id) { showError('الصنف غير مسجّل بهذا الباركود'); return; }
      const priced = (await get(`${POS}/price?variant=${encodeURIComponent(found.variant_id)}`)).body;
      showProduct({
        product_name: priced.product_name || found.product_name,
        variant_label: priced.variant_label || found.variant_label,
        image_url: priced.image_url || found.image_url || null,
        units: priced.units || [],
      });
    } catch {
      showError('لم يتم العثور على صنف بهذا الباركود');
    }
  }

  scanIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const v = scanIn.value;
      scanIn.value = '';
      lookupBarcode(v);
    }
  });

  // التقاط الماسح الضوئي حتى لو فقد الحقل التركيز
  const onGlobalKey = (e) => {
    if (!document.body.contains(host)) { document.removeEventListener('keydown', onGlobalKey); return; }
    if (e.target === scanIn) return;
    if (e.key === 'Enter' && scanBuf) {
      e.preventDefault();
      const v = scanBuf;
      scanBuf = '';
      lookupBarcode(v);
      return;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const now = Date.now();
      if (now - scanAt > 600) scanBuf = '';
      scanAt = now;
      scanBuf += e.key;
    }
  };
  document.addEventListener('keydown', onGlobalKey);

  mount(host, [
    h('header.qp-kiosk-hdr', {},
      h('div.qp-cd-brand', {}, icon('store', { size: 24 }), h('span', {}, storeName)),
      h('a.qp-kiosk-exit', { href: '#/pos', title: 'العودة لشاشة الكاشير (تتطلب رمز المشرف)' }, icon('lock', { size: 14 }), ' خروج للمشرف')),
    stage,
  ]);
  mount(container, host);
  showIdle();
  return () => { clearTimeout(resetTimer); document.removeEventListener('keydown', onGlobalKey); };
}
