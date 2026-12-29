/**
 * What this instance is: its name, where people write for help, and which
 * parts are on. Used by every page, email and command.
 *
 * Set the names in the environment (.env.example lists them; those that
 * start with NEXT_PUBLIC_ are read when the app is built), or replace this
 * file in your deployment.
 */
const name = process.env.NEXT_PUBLIC_INSTANCE_NAME || "Answerkit";

export const instance = {
  /** Said in pages, emails, and the names of tokens and apps people make for it. */
  name,
  /** The site's title and description, when a page has none of its own. */
  title: name,
  description: "What AI assistants say about your brand, and the work that changes it.",
  /** Where people write for help. Null: no address is shown. */
  support: (process.env.NEXT_PUBLIC_SUPPORT_EMAIL || null) as string | null,
  /** A logo's address (/logo.svg from public/, or a full one), in place of the name in words. */
  logo: (process.env.NEXT_PUBLIC_INSTANCE_LOGO || null) as string | null,
  /** Anyone may start a free trial at /start, and ask for a free check. */
  signUps: false,
  /** The people who run this server can take a brand over ("Managed"), asked for in Settings → Billing. */
  managed: false,
  /** Pages this instance has outside the app. Null: no link is shown. */
  links: {
    home: null as string | null,
    managed: null as string | null,
    howItWorks: null as string | null,
    talk: null as string | null,
  },
  /** Sent with every request to a customer's site. */
  userAgent: "Answerkit/1.0",
  /** The email on commits in a customer's repository, unless PUBLISH_GIT_EMAIL says. */
  gitEmail: "drafts@answerkit.invalid",
  /** The From of an email, unless EMAIL_FROM says (Resend's test sender: it reaches only your own address). */
  emailFrom: `${name} <onboarding@resend.dev>`,
};
