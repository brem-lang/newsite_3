/**
 * Outgoing email for app notifications (winner, payment, refund, delivery,
 * admin messages) through the cPanel mailbox, using the same SMTP account as
 * Supabase Auth. Auth emails (OTP, password reset) are sent by GoTrue itself
 * from public/email-templates/, not from here.
 *
 * Env (functions service): SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS,
 * SMTP_FROM (defaults to SMTP_USER), SMTP_SENDER_NAME, SITE_URL.
 * With no SMTP_HOST set, sending is skipped and reported as "not configured".
 */
import nodemailer from "npm:nodemailer@6.9.16";

const env = (k: string) => Deno.env.get(k) || "";

export const SITE_URL = env("SITE_URL").replace(/\/+$/, "");
const SENDER_NAME = env("SMTP_SENDER_NAME") || "BidKita";

// deno-lint-ignore no-explicit-any
let transport: any = null;
function getTransport() {
  if (!env("SMTP_HOST")) return null;
  if (!transport) {
    const port = Number(env("SMTP_PORT") || 465);
    transport = nodemailer.createTransport({
      host: env("SMTP_HOST"),
      port,
      secure: port === 465, // 465 = implicit TLS; 587 upgrades with STARTTLS
      auth: { user: env("SMTP_USER"), pass: env("SMTP_PASS") },
    });
  }
  return transport;
}

export const mailerConfigured = () => !!env("SMTP_HOST");

/** Connects and signs in without sending. "" when the mail server is ready. */
export async function mailerProblem(): Promise<string> {
  const t = getTransport();
  if (!t) return "smtp_not_configured";
  try {
    await t.verify();
    return "";
  } catch (e) {
    return String((e as Error)?.message || e).slice(0, 500);
  }
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Plain-text bodies use site-relative links such as /pay/<token>; make them absolute. */
function absolutize(text: string) {
  if (!SITE_URL) return text;
  return text.replace(/(^|\s)(\/[A-Za-z0-9][\w\-./?=&%#]*)/g, (_m, pre, path) => `${pre}${SITE_URL}${path}`);
}

function bodyToHtml(text: string) {
  return escapeHtml(text)
    .replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)"']/g, (url) => `<a href="${url}" style="color:#0e7490;">${url}</a>`)
    .replace(/\r?\n/g, "<br>");
}

/** Same look as the auth templates in public/email-templates/. */
function layout(subject: string, text: string) {
  const logo = SITE_URL ? `<td style="vertical-align:middle;padding-right:12px;"><img src="${SITE_URL}/favicon.png" width="36" height="36" alt="" style="display:block;border:0;border-radius:8px;"></td>` : "";
  const preview = escapeHtml(text.slice(0, 140));
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light only"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#eef1f5;font-family:Inter,Segoe UI,Helvetica,Arial,sans-serif;color:#0f172a;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${preview}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#eef1f5;"><tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#ffffff;border-radius:14px;overflow:hidden;">
<tr><td style="background:#06101e;padding:22px 32px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${logo}<td style="vertical-align:middle;font-size:20px;font-weight:700;color:#efbd48;">BidKita</td></tr></table></td></tr>
<tr><td style="padding:36px 32px 32px 32px;">
<h1 style="margin:0 0 16px 0;font-size:22px;line-height:1.3;color:#0f172a;">${escapeHtml(subject)}</h1>
<p style="margin:0;font-size:15px;line-height:1.6;color:#334155;">${bodyToHtml(text)}</p>
</td></tr>
<tr><td style="background:#f8fafc;border-top:1px solid #e2e8f0;padding:18px 32px;font-size:12px;line-height:1.6;color:#64748b;">Sent by ${SITE_URL ? `<a href="${SITE_URL}" style="color:#0e7490;text-decoration:none;">BidKita</a>` : "BidKita"}. This is an automated message, so replies aren't monitored.</td></tr>
</table></td></tr></table>
</body></html>`;
}

export type MailResult = { ok: true } | { ok: false; error: string };

/**
 * Sends one email. Never throws. `html` is a ready-made design from
 * emailRender.ts; without it, `body` is placed in the standard layout above.
 * `headers` are added to the message as they are.
 */
export async function sendMail(
  to: string, subject: string, body: string, html?: string, headers?: Record<string, string>,
): Promise<MailResult> {
  const t = getTransport();
  if (!t) return { ok: false, error: "smtp_not_configured" };
  const text = html ? body : absolutize(body);
  try {
    await t.sendMail({
      from: { name: SENDER_NAME, address: env("SMTP_FROM") || env("SMTP_USER") },
      to,
      subject,
      text,
      html: html || layout(subject, text),
      ...(headers ? { headers } : {}),
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message || e).slice(0, 500) };
  }
}
