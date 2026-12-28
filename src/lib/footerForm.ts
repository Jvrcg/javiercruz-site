// Shared rules for the footer "Feedback / Let's talk" form.
// The API route (src/pages/api/feedback.ts) wires in Turnstile and Resend;
// keeping the checks here makes them easy to read and test on their own.

export const FOOTER_FORM_TYPES = ['Feedback', "Let's talk"] as const;
export type FooterFormType = (typeof FOOTER_FORM_TYPES)[number];
export const MESSAGE_MAX_LENGTH = 600;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SITE_URL = 'https://jjcruzgalera.com';

export interface FooterSubmission {
  type: FooterFormType;
  message: string;
  email: string; // '' when not given
  pagePath: string;
  pageTitle: string;
}

// One line, no control characters, capped length. Used for anything that lands in the email subject.
function oneLine(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function validateFooterSubmission(body: Record<string, unknown>):
  | { ok: true; data: FooterSubmission }
  | { ok: false; fields: Record<string, string> } {
  const type = typeof body.type === 'string' ? body.type : '';
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const rawPath = oneLine(body.pagePath, 200);
  const pagePath = rawPath.startsWith('/') && !rawPath.startsWith('//') ? rawPath : '/';
  const pageTitle = oneLine(body.pageTitle, 120) || 'Unknown page';

  const fields: Record<string, string> = {};
  if (!(FOOTER_FORM_TYPES as readonly string[]).includes(type)) fields.type = 'Select Feedback or Let\'s talk.';
  if (!message) fields.message = 'Write a message.';
  else if (message.length > MESSAGE_MAX_LENGTH) fields.message = `Message must be ${MESSAGE_MAX_LENGTH} characters or fewer.`;
  if (type === "Let's talk" && !email) fields.email = 'Add your email so I can reply.';
  else if (email && !EMAIL_RE.test(email)) fields.email = 'Enter a valid email address.';

  if (Object.keys(fields).length) return { ok: false, fields };
  return { ok: true, data: { type: type as FooterFormType, message, email, pagePath, pageTitle } };
}

// The email Javier receives. The subject names the page or tool it was sent from.
export function buildFooterEmail(d: FooterSubmission, timestamp: string) {
  return {
    subject: `[Site ${d.type}] ${d.pageTitle}`,
    replyTo: d.email || undefined,
    text: [
      `Type: ${d.type}`,
      `Sent from: ${d.pageTitle}`,
      `Page: ${SITE_URL}${d.pagePath}`,
      `Email: ${d.email || '(not given)'}`,
      `Timestamp: ${timestamp}`,
      '',
      'Message:',
      d.message,
    ].join('\n'),
  };
}
