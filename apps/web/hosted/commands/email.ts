/**
 * Email setup and history.
 *
 *   npm run email -- status              what's configured (no secrets printed)
 *   npm run email -- test [address]      send a sample email (to EMAIL_REDIRECT_TO by default)
 *   npm run email -- log [--limit 20]    what was sent, skipped or failed
 */
import { parseArgs } from "node:util";
import { connectReady } from "../lib/db.ts";
import { emailConfig, sendLogged, siteLink } from "../lib/email.ts";
import { instance } from "../../instance.config.ts";

const { positionals, values: args } = parseArgs({
  allowPositionals: true,
  options: { limit: { type: "string", default: "20" } },
});
const [command = "status", target] = positionals;
const config = emailConfig();

if (command === "status") {
  console.log(`RESEND_API_KEY     ${config.key ? "set" : "not set (emails are only logged)"}`);
  console.log(`EMAIL_FROM         ${config.from}${/@resend\.dev>?$/i.test(config.from) ? "  (Resend test sender: delivers only to your Resend account's address)" : ""}`);
  console.log(`EMAIL_REDIRECT_TO  ${config.redirect || "not set"}${config.redirect ? "  (every email goes here; test mode)" : ""}`);
  console.log(`EMAIL_REPLY_TO     ${config.replyTo || "not set"}`);
  console.log(`Links point to     ${siteLink("/")}`);
  process.exit(0);
}

const sql = await connectReady();
try {
  if (command === "test") {
    const to = target ?? config.redirect;
    if (!to) throw new Error("Give an address, or set EMAIL_REDIRECT_TO.");
    const result = await sendLogged(sql, {
      kind: "test",
      dedupeKey: `test:${Date.now()}`,
      email: {
        to,
        subject: `Test email from the ${instance.name} portal`,
        heading: "Email works",
        paragraphs: [
          `This is a test from the ${instance.name} portal. Drafts, invites and free-check reports will look like this.`,
        ],
        quote: { label: "Sent from", text: config.from },
        button: { label: "Open the portal", url: siteLink("/portal") },
        footer: "You're receiving this because someone ran npm run email -- test.",
      },
    });
    console.log(
      result.status === "sent"
        ? `Sent to ${result.deliveredTo} (Resend id ${"id" in result ? result.id : "?"}).`
        : `Not sent (${result.status})${"error" in result && result.error ? `: ${result.error}` : ""}.`,
    );
    if (result.status === "failed") process.exitCode = 1;
  } else if (command === "log") {
    const rows = await sql`
      select created_at, kind, status, to_email, delivered_to, subject, error
      from email_log order by id desc limit ${Number(args.limit)}`;
    if (!rows.length) console.log("No emails yet.");
    for (const row of rows) {
      const when = new Date(row.created_at).toISOString().slice(0, 16).replace("T", " ");
      const where = row.delivered_to && row.delivered_to !== row.to_email ? `${row.to_email} → ${row.delivered_to}` : row.to_email;
      console.log(`${when}  ${row.status.padEnd(7)} ${row.kind.padEnd(13)} ${where}  "${row.subject}"${row.error ? `\n${" ".repeat(18)}${row.error}` : ""}`);
    }
  } else {
    throw new Error("Usage: npm run email -- <status|test|log>");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await sql.end();
}
