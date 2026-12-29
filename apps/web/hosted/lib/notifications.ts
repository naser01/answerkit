import type { Sql } from "./db.ts";
import { sendLogged, type Sender } from "./email.ts";
import { latestLink } from "../report-links.ts";
import { instance } from "../../instance.config.ts";

/* ---------------------------------------------------------------
   The emails the portal sends. Each reads the current state from the
   database (as the server), works out who should hear about it, and
   sends once per person per event (see email_log).

   - invite         portal access or a password reset link
   - report_ready   a free-check report link for a prospect
   --------------------------------------------------------------- */

/** Who hears about what a client asks for: owners and the staff assigned to the brand. */
export async function staffRecipients(sql: Sql, organizationId: string) {
  const rows = await sql`
    select distinct u.email from agency_members a join auth.users u on u.id = a.user_id
    where u.email is not null
      and (a.role = 'owner' or exists (
        select 1 from agency_assignments x where x.user_id = a.user_id and x.organization_id = ${organizationId}))`;
  return rows.map((row) => row.email as string);
}

export async function emailInvite(
  sql: Sql,
  invite: { to: string; link: string; type: "invite" | "recovery"; brand?: string | null; organizationId?: string | null },
  send?: Sender,
) {
  const reset = invite.type === "recovery";
  return sendLogged(
    sql,
    {
      kind: "invite",
      // Each link is new, so each email is its own event.
      dedupeKey: `invite:${invite.to.toLowerCase()}:${invite.link.slice(-24)}`,
      organizationId: invite.organizationId ?? null,
      email: {
        to: invite.to,
        subject: reset ? `Set a new password for your ${instance.name} portal` : `Your ${instance.name} portal access`,
        heading: reset ? "Set a new password" : invite.brand ? `Your portal for ${invite.brand}` : `Your ${instance.name} portal`,
        paragraphs: reset
          ? [`Use the button below to choose a new password for the ${instance.name} portal.`]
          : [
              invite.brand
                ? `You've been given access to ${invite.brand}'s ${instance.name} portal: where AI assistants name the brand, who they recommend instead, and the work we propose.`
                : `You've been given access to the ${instance.name} portal.`,
              "Use the button below to choose a password.",
            ],
        button: { label: reset ? "Set a new password" : "Set up your access", url: invite.link },
        footer: `The link works once and expires soon. If it has expired, ask your ${instance.name} contact for a new one.`,
      },
    },
    send,
  );
}

export async function emailReport(sql: Sql, leadId: string, send?: Sender) {
  const [lead] = await sql`select l.id, l.brand_name, l.email, l.organization_id from leads l where l.id = ${leadId}`;
  const report = lead?.organization_id ? await latestLink(sql, lead.organization_id) : null;
  if (!report) throw new Error("This lead has no finished report yet.");
  const link = report.url;
  return sendLogged(
    sql,
    {
      kind: "report_ready",
      dedupeKey: `report_ready:${lead.id}:${String(lead.email).toLowerCase()}`,
      email: {
        to: lead.email,
        subject: `Your free AI visibility check: ${lead.brand_name}`,
        heading: `What AI says about ${lead.brand_name}`,
        paragraphs: [
          `We asked AI assistants the questions your buyers ask and recorded who they named and which pages they relied on. Your report is ready.`,
          "It shows how often you were named, who was recommended instead, and what we'd fix first.",
        ],
        button: { label: "Open your report", url: link },
        footer: `The report is private to this link and available until ${new Date(report.expiresAt).toDateString()}. Reply to this email to talk it through.`,
      },
    },
    send,
  );
}
