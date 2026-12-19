// Download-link emails, sent through Resend (https://resend.com).
let mock = null;
export function setEmailMock(m) {
  mock = m;
}

export function emailConfigured() {
  return Boolean(mock) || Boolean(process.env.RESEND_API_KEY);
}

const FROM_DEFAULT = 'Maharlika Warrior Soundtrack <orders@maharlikawarriorsoundtrack.com>';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function downloadEmail({ link, itemsText, isTest }) {
  const subject = `${isTest ? '[TEST] ' : ''}Your Maharlika Warrior soundtrack downloads`;
  const text = [
    isTest ? 'THIS IS A TEST PURCHASE. No money was charged.\n' : '',
    'Thank you for your purchase! 10% of every song goes to Selah Freedom to fight trafficking.',
    '',
    `You bought: ${itemsText}`,
    '',
    'Your personal download page (keep this email, the link keeps working for you):',
    link,
    '',
    'CrownLuv Entertainment',
  ].join('\n');
  const htmlBody = `<!DOCTYPE html><html><body style="margin:0;background:#0b0d12;color:#f3efe6;font:16px/1.55 Arial,sans-serif">
<div style="max-width:560px;margin:0 auto;padding:28px 20px">
${isTest ? '<p style="background:#d9a640;color:#111;padding:8px 12px;border-radius:8px;font-weight:bold">TEST PURCHASE. No money was charged.</p>' : ''}
<h1 style="font:28px Impact,Arial Black,sans-serif;margin:0 0 12px">Thank you!</h1>
<p>You bought: <b>${esc(itemsText)}</b></p>
<p><a href="${esc(link)}" style="display:inline-block;background:#ff6a1a;color:#fff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:999px">Open my downloads</a></p>
<p style="color:#b9b2a3;font-size:14px">Keep this email. The link above keeps working for you, so you can come back and download again.</p>
<p style="color:#b9b2a3;font-size:14px">10% of every song goes to Selah Freedom to fight trafficking.<br>CrownLuv Entertainment</p>
</div></body></html>`;
  return { subject, text, html: htmlBody };
}

export async function sendEmail({ to, subject, text, html }) {
  const from = process.env.EMAIL_FROM || FROM_DEFAULT;
  if (mock) return mock.send({ from, to, subject, text, html });
  if (!process.env.RESEND_API_KEY) return { skipped: true, error: 'Email is not set up yet (no RESEND_API_KEY).' };
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [to], subject, text, html }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    return { error: `Email service refused the message (${res.status}). ${body.slice(0, 200)}` };
  }
  return { ok: true };
}
