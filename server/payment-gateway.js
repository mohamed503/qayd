/**
 * واجهة محوّل بوابات الدفع للمنصة (STEP 58 — PHASE SAAS)
 * - الوضع الفعّال حالياً في المرحلة الأولى: التحقق من الدفع اليدوي (manual)
 * - واجهة قياسية جاهزة للبوابات المستقبلية (معاملات، سداد، تداول، Stripe) دون ادعاء تفعيلها حالياً
 */

export const SUPPORTED_FUTURE_GATEWAYS = ['moamalat', 'sadad', 'tadawul', 'stripe'];

export class PaymentGatewayAdapter {
  constructor({
    provider = process.env.PAYMENT_GATEWAY_PROVIDER || 'manual',
    apiKey = process.env.PAYMENT_GATEWAY_API_KEY || '',
    webhookSecret = process.env.PAYMENT_GATEWAY_WEBHOOK_SECRET || '',
  } = {}) {
    this.provider = String(provider || 'manual').trim().toLowerCase() || 'manual';
    this.apiKey = String(apiKey || '').trim();
    this.webhookSecret = String(webhookSecret || '').trim();
  }

  getStatus() {
    if (this.provider === 'manual') {
      return {
        provider: 'manual',
        mode: 'manual_verification',
        automatedGatewayLive: false,
        status: 'active_manual',
        message: 'الدفع اليدوي الموثّق (موبي كاش / تداول / تحويل مصرفي / كود تفعيل) هو الوضع الفعّال حالياً في المرحلة الأولى.',
        supportedFutureGateways: SUPPORTED_FUTURE_GATEWAYS,
      };
    }

    return {
      provider: this.provider,
      mode: 'future_adapter_not_enabled',
      automatedGatewayLive: false,
      status: 'not_enabled',
      message: `واجهة التكامل مع (${this.provider}) مهيأة برمجياً فقط وليست مفعّلة للإنتاج بعد — يُعتمد التحقق اليدوي حتى اكتمال الربط والاختبار الحي.`,
      supportedFutureGateways: SUPPORTED_FUTURE_GATEWAYS,
    };
  }

  async createCheckoutSession({ tenantId, planId, amountLYD }) {
    return {
      ok: false,
      live: false,
      status: 'not_enabled',
      provider: this.provider,
      tenantId,
      planId,
      amountLYD,
      reason: 'بوابة الدفع الإلكترونية الآلية غير مفعّلة بعد — يرجى استخدام طلب التحقق من الدفع اليدوي أو كود التفعيل.',
    };
  }

  async verifyWebhook() {
    return {
      verified: false,
      live: false,
      status: 'not_enabled',
      reason: 'استقبال Webhooks لبوابات الدفع الإلكترونية غير مفعّل بعد.',
    };
  }
}
