export const prerender = false;

import type { APIRoute } from 'astro';
import { Resend } from 'resend';
import { validateFooterSubmission, buildFooterEmail } from '../../lib/footerForm';

// Footer "Feedback / Let's talk" form. Same protections as /api/contact:
// Cloudflare Turnstile, a honeypot field, and a per-instance rate limit.
const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const RATE_LIMIT_MAX = 3;
const submissionsByIp = new Map<string, number[]>();

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (submissionsByIp.get(ip) ?? []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= RATE_LIMIT_MAX) {
    submissionsByIp.set(ip, recent);
    return true;
  }
  recent.push(now);
  submissionsByIp.set(ip, recent);
  if (submissionsByIp.size > 500) {
    for (const [key, timestamps] of submissionsByIp) {
      const stillRecent = timestamps.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
      if (stillRecent.length === 0) submissionsByIp.delete(key);
      else submissionsByIp.set(key, stillRecent);
    }
  }
  return false;
}

function json(data: unknown, status: number): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

const SEND_FAILED = "Something went wrong sending your message. Please use the contact page instead.";

export const POST: APIRoute = async (context) => {
  const { request } = context;

  let ip = 'unknown';
  try {
    ip = context.clientAddress || 'unknown';
  } catch {
    ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
  }
  if (isRateLimited(ip)) {
    return json({ error: 'rate_limited', message: 'Too many messages from this connection. Please try again in an hour.' }, 429);
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'invalid_request', message: 'Malformed request.' }, 400);
  }

  const turnstileToken = typeof body.turnstileToken === 'string' ? body.turnstileToken : '';
  if (!turnstileToken) return json({ error: 'turnstile_failed', message: 'Verification failed. Please try again.' }, 400);
  try {
    const verifyRes = await fetch(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: import.meta.env.TURNSTILE_SECRET_KEY,
        response: turnstileToken,
        remoteip: ip !== 'unknown' ? ip : undefined,
      }),
    });
    const verifyData = (await verifyRes.json()) as { success: boolean };
    if (!verifyData.success) return json({ error: 'turnstile_failed', message: 'Verification failed. Please try again.' }, 400);
  } catch {
    return json({ error: 'turnstile_failed', message: 'Verification failed. Please try again.' }, 400);
  }

  // Honeypot: pretend success, send nothing.
  const honeypot = typeof body.honeypot === 'string' ? body.honeypot : '';
  if (honeypot.trim() !== '') return json({ success: true }, 200);

  const checked = validateFooterSubmission(body);
  if (!checked.ok) return json({ error: 'validation_failed', fields: checked.fields }, 400);

  const mail = buildFooterEmail(checked.data, new Date().toISOString());
  try {
    const resend = new Resend(import.meta.env.RESEND_API_KEY);
    const { error } = await resend.emails.send({
      from: import.meta.env.CONTACT_FORM_FROM_EMAIL,
      to: [import.meta.env.CONTACT_FORM_TO_EMAIL],
      ...(mail.replyTo ? { replyTo: mail.replyTo } : {}),
      subject: mail.subject,
      text: mail.text,
    });
    if (error) {
      console.error('Resend send failed:', error);
      return json({ error: 'send_failed', message: SEND_FAILED }, 502);
    }
  } catch (err) {
    console.error('Resend send failed:', err);
    return json({ error: 'send_failed', message: SEND_FAILED }, 502);
  }

  return json({ success: true }, 200);
};
