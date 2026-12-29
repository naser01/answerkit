import type { Sql } from "./db.ts";
import { loadEnv } from "./env.ts";
import { instance } from "../../instance.config.ts";

/* ---------------------------------------------------------------
   Email through Resend (resend.com/docs/api-reference/emails/send-email).

   Settings (.env):
     RESEND_API_KEY     without it nothing is sent; emails are only logged
     EMAIL_FROM         default: the instance's (instance.config.ts),
                        Resend's test sender, which can only deliver to
                        the address your Resend account is registered with
     EMAIL_REDIRECT_TO  send every email here instead (the real recipient
                        goes in the subject). Required with the test
                        sender; use it for any local testing.
     EMAIL_REPLY_TO     optional reply-to address

   Every email is recorded in email_log under a dedupe key, so the same
   notification never goes out twice; the key is also sent to Resend as
   Idempotency-Key, which makes a retried request harmless.
   --------------------------------------------------------------- */

export type OutgoingEmail = {
  to: string;
  subject: string;
  heading: string;
  paragraphs: string[];
  quote?: { label: string; text: string } | null;
  button?: { label: string; url: string } | null;
  footer: string;
};

export type SendResult = { status: "sent" | "skipped" | "failed"; deliveredTo: string | null; id?: string; error?: string };
export type Rendered = { to: string; subject: string; html: string; text: string; idempotencyKey: string };
export type Sender = (email: Rendered) => Promise<SendResult>;

const RESEND_API = "https://api.resend.com/emails";
const DEFAULT_FROM = instance.emailFrom;

export function emailConfig() {
  loadEnv();
  return {
    key: process.env.RESEND_API_KEY || "",
    from: process.env.EMAIL_FROM || DEFAULT_FROM,
    redirect: (process.env.EMAIL_REDIRECT_TO || "").trim(),
    replyTo: (process.env.EMAIL_REPLY_TO || "").trim(),
  };
}

/** The public address of the portal (SITE_URL) for links in emails. */
export function siteLink(path: string) {
  loadEnv();
  return `${(process.env.SITE_URL ?? "http://localhost:3100").replace(/\/$/, "")}${path}`;
}

const escapeHtml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Plain, readable HTML and text versions. Everything we put in is escaped. */
export function renderEmail(email: OutgoingEmail, idempotencyKey: string): Rendered {
  const paragraphs = email.paragraphs
    .map((paragraph) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:#3f3f44">${escapeHtml(paragraph)}</p>`)
    .join("");
  const quote = email.quote
    ? `<div style="margin:4px 0 18px;padding:12px 14px;border-radius:10px;background:#f4f3ef">
         <div style="font-size:12px;color:#6b6b70;margin-bottom:4px">${escapeHtml(email.quote.label)}</div>
         <div style="font-size:15px;line-height:1.5;color:#0a0a0b">${escapeHtml(email.quote.text)}</div>
       </div>`
    : "";
  const button = email.button
    ? `<p style="margin:22px 0 8px"><a href="${escapeHtml(email.button.url)}" style="display:inline-block;padding:12px 20px;border-radius:999px;background:#0a0a0b;color:#f4f3ef;font-size:15px;font-weight:600;text-decoration:none">${escapeHtml(email.button.label)}</a></p>
       <p style="margin:0 0 4px;font-size:12px;color:#6b6b70">Or open: ${escapeHtml(email.button.url)}</p>`
    : "";
  const html = `<!doctype html><html><body style="margin:0;padding:24px 12px;background:#f4f3ef;font-family:Helvetica,Arial,sans-serif">
  <div style="max-width:560px;margin:0 auto;padding:28px 26px;border-radius:18px;background:#ffffff">
    <div style="font-size:13px;font-weight:700;letter-spacing:.02em;color:#0a0a0b;margin-bottom:18px">${instance.name} <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#c8ff3d;vertical-align:middle"></span></div>
    <h1 style="margin:0 0 14px;font-size:22px;line-height:1.25;color:#0a0a0b">${escapeHtml(email.heading)}</h1>
    ${paragraphs}${quote}${button}
    <p style="margin:24px 0 0;padding-top:14px;border-top:1px solid #eceae4;font-size:12px;line-height:1.5;color:#6b6b70">${escapeHtml(email.footer)}</p>
  </div></body></html>`;

  const text = [
    email.heading,
    "",
    ...email.paragraphs.flatMap((paragraph) => [paragraph, ""]),
    ...(email.quote ? [`${email.quote.label}: ${email.quote.text}`, ""] : []),
    ...(email.button ? [`${email.button.label}: ${email.button.url}`, ""] : []),
    "--",
    email.footer,
  ].join("\n");

  return { to: email.to, subject: email.subject, html, text, idempotencyKey: idempotencyKey.slice(0, 256) };
}

/** Sends one email through Resend's API, honouring the settings above. */
export const resendSend: Sender = async (email) => {
  const { key, from, redirect, replyTo } = emailConfig();
  if (!key) return { status: "skipped", deliveredTo: null, error: "RESEND_API_KEY isn't set, so nothing was sent" };
  if (/@resend\.dev>?$/i.test(from) && !redirect) {
    return {
      status: "skipped",
      deliveredTo: null,
      error: "Resend's test sender can only email your own address. Set EMAIL_REDIRECT_TO, or verify a domain and set EMAIL_FROM",
    };
  }
  const deliveredTo = redirect || email.to;
  const subject = redirect && redirect.toLowerCase() !== email.to.toLowerCase() ? `[for ${email.to}] ${email.subject}` : email.subject;

  for (let attempt = 1; ; attempt++) {
    let response: Response;
    try {
      response = await fetch(RESEND_API, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": email.idempotencyKey },
        body: JSON.stringify({
          from,
          to: [deliveredTo],
          subject,
          html: email.html,
          text: email.text,
          ...(replyTo ? { reply_to: replyTo } : {}),
        }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (error) {
      if (attempt >= 3) return { status: "failed", deliveredTo, error: error instanceof Error ? error.message : String(error) };
      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
      continue;
    }
    const body = (await response.json().catch(() => ({}))) as { id?: string; message?: string; name?: string };
    if (response.ok && body.id) return { status: "sent", deliveredTo, id: body.id };
    // Rate limits, a request still in flight, and Resend hiccups clear on their own.
    if ((response.status === 429 || response.status === 409 || response.status >= 500) && attempt < 3) {
      const wait = Number(response.headers.get("retry-after")) || 2 * attempt;
      await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 10) * 1000));
      continue;
    }
    return { status: "failed", deliveredTo, error: `Resend ${response.status}: ${body.message ?? body.name ?? "error"}` };
  }
};

export type LoggedSend = SendResult | { status: "duplicate"; deliveredTo: null };

/**
 * Sends an email once per dedupe key and records the outcome. A key that
 * was skipped or failed earlier may be tried again; one that was sent is not.
 */
export async function sendLogged(
  sql: Sql,
  entry: { kind: string; dedupeKey: string; organizationId?: string | null; email: OutgoingEmail },
  send: Sender = resendSend,
): Promise<LoggedSend> {
  const [row] = await sql`
    insert into email_log (kind, dedupe_key, organization_id, to_email, subject, status)
    values (${entry.kind}, ${entry.dedupeKey}, ${entry.organizationId ?? null},
            ${entry.email.to}, ${entry.email.subject}, 'skipped')
    on conflict (dedupe_key) do update set status = 'skipped', error = null, created_at = now()
      where email_log.status <> 'sent'
    returning id`;
  if (!row) return { status: "duplicate", deliveredTo: null };

  const result = await send(renderEmail(entry.email, entry.dedupeKey));
  await sql`
    update email_log
    set status = ${result.status}, delivered_to = ${result.deliveredTo}, provider_id = ${result.id ?? null}, error = ${result.error ?? null}
    where id = ${row.id}`;
  return result;
}
