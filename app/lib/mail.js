'use strict';
/*
 * Sends email through Resend (https://resend.com/docs/api-reference/emails/send-email).
 * Needs RESEND_API_KEY and a sender on a domain verified in Resend (MAIL_FROM, e.g. "Dioba <login@dioba.app>").
 * Without a key, and only when DIOBA_DEV_MAIL=1, emails are printed to the log instead (for testing).
 */
async function sendMail(cfg, msg, fetchImpl = globalThis.fetch) {
  if (!cfg.resendKey) {
    if (cfg.devMail) {
      console.log('[dev mail] to ' + msg.to + ': ' + msg.subject + '\n' + msg.text);
      return { dev: true };
    }
    throw new Error('Email is not set up: add RESEND_API_KEY to /etc/dioba-app/app.env.');
  }
  const res = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + cfg.resendKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: cfg.mailFrom, to: [msg.to], subject: msg.subject, html: msg.html, text: msg.text, reply_to: msg.replyTo || cfg.replyTo || undefined })
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).message || ''; } catch (e) { /* ignore */ }
    throw new Error('Resend answered HTTP ' + res.status + (detail ? ': ' + String(detail).slice(0, 200) : '') + '.');
  }
  return res.json();
}

module.exports = { sendMail };
