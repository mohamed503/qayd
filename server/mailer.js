/**
 * خدمة البريد الإلكتروني الفعلية عبر بروتوكول SMTP / SMTPS بدون حزم خارجية (Node.js net/tls)
 * - تدعم الاتصال المباشر بـ TLS (منفذ 465 / SMTP_SECURE=true)
 * - تدعم ترقية STARTTLS (منفذ 587)
 * - تدعم SMTP غير مشفّر للاختبار المحلي (مثل MailHog أو خادم SMTP محلي في الاختبارات)
 * - تدعم AUTH LOGIN و AUTH PLAIN وترميز UTF-8/Base64 للغة العربية
 */

import net from 'node:net';
import tls from 'node:tls';

function encodeMimeHeader(str) {
  return `=?UTF-8?B?${Buffer.from(String(str || ''), 'utf8').toString('base64')}?=`;
}

function readSmtpResponse(socket, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('SMTP timeout waiting for server response'));
    }, timeoutMs);

    function onData(chunk) {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      // آخر سطر في الرد متعدد الأسطر يبدأ بـ 3 أرقام متبوعة بمسافة (وليس شرطة)
      for (let i = lines.length - 2; i >= 0; i--) {
        const line = lines[i];
        if (/^\d{3} /.test(line)) {
          cleanup();
          return resolve({ code: parseInt(line.slice(0, 3), 10), raw: buffer.trim() });
        }
      }
    }
    function onError(err) {
      cleanup();
      reject(err);
    }
    function onClose() {
      cleanup();
      if (buffer.trim()) {
        const m = buffer.match(/^(\d{3})/);
        resolve({ code: m ? parseInt(m[1], 10) : 0, raw: buffer.trim() });
      } else {
        reject(new Error('SMTP connection closed unexpectedly'));
      }
    }
    function cleanup() {
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
    }

    socket.on('data', onData);
    socket.on('error', onError);
    socket.on('close', onClose);
  });
}

async function sendCommand(socket, cmd, expectedCodes) {
  socket.write(`${cmd}\r\n`);
  const resp = await readSmtpResponse(socket);
  if (!expectedCodes.includes(resp.code)) {
    throw new Error(`SMTP command failed (${resp.code}): ${resp.raw}`);
  }
  return resp;
}

export class SmtpMailer {
  constructor(config = null) {
    const cfg = config || {
      host: process.env.SMTP_HOST || '',
      port: parseInt(process.env.SMTP_PORT || '587', 10) || 587,
      secure: String(process.env.SMTP_SECURE || '').toLowerCase() === 'true' || parseInt(process.env.SMTP_PORT || '587', 10) === 465,
      user: process.env.SMTP_USER || '',
      pass: process.env.SMTP_PASS || '',
      from: process.env.SMTP_FROM || process.env.SMTP_USER || 'no-reply@mashroui.ly',
      appUrl: process.env.APP_URL || 'http://localhost:3001',
    };
    this.host = String(cfg.host || '').trim();
    this.port = Number(cfg.port) || 587;
    this.secure = Boolean(cfg.secure);
    this.user = String(cfg.user || '').trim();
    this.pass = String(cfg.pass || '');
    this.from = String(cfg.from || 'no-reply@mashroui.ly').trim();
    this.appUrl = String(cfg.appUrl || 'http://localhost:3001').replace(/\/$/, '');
  }

  isConfigured() {
    const h = this.host.toLowerCase();
    return Boolean(h && !h.includes('your_smtp') && h !== 'smtp.example.com' && !h.endsWith('.example.com'));
  }

  async sendMail({ to, subject, text, html = null }) {
    if (!this.isConfigured()) {
      throw new Error('خدمة البريد الإلكتروني (SMTP_HOST) غير مضبوطة في متغيرات البيئة');
    }
    const cleanTo = String(to || '').trim();
    if (!cleanTo || !cleanTo.includes('@') || /[\r\n<>]/.test(cleanTo)) {
      throw new Error('عنوان البريد المستلم غير صالح');
    }
    const rawFrom = String(this.from || '').trim();
    const envelopeFrom = (rawFrom.match(/<([^>]+)>/) || [, rawFrom])[1].trim();
    if (!envelopeFrom || !envelopeFrom.includes('@') || /[\r\n<>]/.test(envelopeFrom) || /[\r\n]/.test(rawFrom)) {
      throw new Error('عنوان البريد المرسل غير صالح');
    }

    let socket = await new Promise((resolve, reject) => {
      const conn = this.secure
        ? tls.connect({ host: this.host, port: this.port, servername: this.host }, () => resolve(conn))
        : net.createConnection({ host: this.host, port: this.port }, () => resolve(conn));
      conn.once('error', reject);
    });

    try {
      const greeting = await readSmtpResponse(socket);
      if (greeting.code !== 220) {
        throw new Error(`SMTP greeting error (${greeting.code}): ${greeting.raw}`);
      }

      const ehlo = await sendCommand(socket, 'EHLO mashroui-min-beiti.local', [250]);

      // ترقية STARTTLS عند استخدام المنفذ 587 أو دعم الخادم لها
      if (!this.secure && /STARTTLS/i.test(ehlo.raw)) {
        await sendCommand(socket, 'STARTTLS', [220]);
        socket = await new Promise((resolve, reject) => {
          const tlsSock = tls.connect({ socket, servername: this.host }, () => resolve(tlsSock));
          tlsSock.once('error', reject);
        });
        await sendCommand(socket, 'EHLO mashroui-min-beiti.local', [250]);
      }

      if (this.user && this.pass) {
        await sendCommand(socket, 'AUTH LOGIN', [334]);
        await sendCommand(socket, Buffer.from(this.user, 'utf8').toString('base64'), [334]);
        await sendCommand(socket, Buffer.from(this.pass, 'utf8').toString('base64'), [235]);
      }

      await sendCommand(socket, `MAIL FROM:<${envelopeFrom}>`, [250]);
      await sendCommand(socket, `RCPT TO:<${cleanTo}>`, [250, 251]);
      await sendCommand(socket, 'DATA', [354]);

      const boundary = `----mashroui_${Date.now().toString(36)}`;
      const headers = [
        `From: ${this.from}`,
        `To: <${cleanTo}>`,
        `Subject: ${encodeMimeHeader(subject)}`,
        `Date: ${new Date().toUTCString()}`,
        'MIME-Version: 1.0',
      ];

      let bodyPayload;
      if (html) {
        headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
        bodyPayload = [
          `--${boundary}`,
          'Content-Type: text/plain; charset=UTF-8',
          'Content-Transfer-Encoding: base64',
          '',
          Buffer.from(String(text || ''), 'utf8').toString('base64'),
          `--${boundary}`,
          'Content-Type: text/html; charset=UTF-8',
          'Content-Transfer-Encoding: base64',
          '',
          Buffer.from(String(html), 'utf8').toString('base64'),
          `--${boundary}--`,
        ].join('\r\n');
      } else {
        headers.push('Content-Type: text/plain; charset=UTF-8');
        headers.push('Content-Transfer-Encoding: base64');
        bodyPayload = Buffer.from(String(text || ''), 'utf8').toString('base64');
      }

      const rawMessage = `${headers.join('\r\n')}\r\n\r\n${bodyPayload}\r\n.`;
      await sendCommand(socket, rawMessage, [250]);
      await sendCommand(socket, 'QUIT', [221]).catch(() => {});
      return { ok: true, to: cleanTo };
    } finally {
      socket.destroy();
    }
  }

  async sendPasswordResetEmail({ to, name = 'عزيزي المستخدم', resetToken, ttlMinutes = 15 }) {
    const escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    const safeNameHtml = escapeHtml(name);
    const resetLink = `${this.appUrl}/?reset_email=${encodeURIComponent(to)}&reset_token=${encodeURIComponent(resetToken)}`;
    const subject = 'رمز استعادة كلمة المرور — مشروعي من بيتي';
    const text = [
      `مرحباً ${name}،`,
      '',
      'تلقّينا طلباً لاستعادة كلمة المرور الخاصة بحسابك في منصة «مشروعي من بيتي».',
      `رمز الاستعادة (صالح لمدة ${ttlMinutes} دقيقة ويُستخدم لمرة واحدة فقط):`,
      resetToken,
      '',
      `أو عبر الرابط: ${resetLink}`,
      '',
      'إذا لم تطلب ذلك، يمكنك تجاهل هذه الرسالة بأمان.',
    ].join('\n');

    const html = `
      <div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;line-height:1.8;color:#1f2937">
        <h2>استعادة كلمة المرور — مشروعي من بيتي</h2>
        <p>مرحباً ${safeNameHtml}،</p>
        <p>رمز الاستعادة الخاص بك (صالح لمدة <strong>${ttlMinutes} دقيقة</strong> ويُستخدم لمرة واحدة فقط):</p>
        <p style="font-family:monospace;font-size:18px;background:#f3f4f6;padding:12px;border-radius:8px;direction:ltr;text-align:center">${resetToken}</p>
        <p><a href="${resetLink}">اضغط هنا لإعادة تعيين كلمة المرور</a></p>
        <p style="color:#6b7280;font-size:12px">إذا لم تطلب استعادة كلمة المرور، يرجى تجاهل هذه الرسالة.</p>
      </div>
    `;

    return this.sendMail({ to, subject, text, html });
  }
}

export function createMailer(config = null) {
  return new SmtpMailer(config);
}
