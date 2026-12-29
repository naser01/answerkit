import Link from "next/link";
import type { ReactNode } from "react";
import Toaster from "@/components/portal/ui/Toaster";
import type { BrandFrame } from "@/hosted/shell.ts";
import type { NavSection } from "./Sidebar";
import styles from "./Shell.module.css";
import { instance } from "@/instance.config";
import { sellsPlans } from "@/hosted/selling.ts";

/* ---------------------------------------------------------------
   The portal's frame. app/portal/layout.tsx draws
   AppFrame with the top bar; app/portal/[slug]/layout.tsx draws
   Workspace with the brand's sidebar inside it; the development
   preview (/dev/portal) draws the same parts with its own data.
   --------------------------------------------------------------- */

/** Marks the page as running scripts, so a notice shown as a toast isn't also printed in the page. */
const JS_FLAG = "document.documentElement.dataset.js='1'";

export function AppFrame({ top, children }: { top: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.app}>
      <script dangerouslySetInnerHTML={{ __html: JS_FLAG }} />
      {top}
      {children}
      <Toaster />
    </div>
  );
}

/** A page with a sidebar. */
export function Workspace({ sidebar, children }: { sidebar: ReactNode; children: ReactNode }) {
  return (
    <div className={styles.body}>
      {sidebar}
      <main className={styles.main} id="main">
        <div className={styles.mainInner}>{children}</div>
      </main>
    </div>
  );
}

/** A page without one: the brand list, and errors outside a brand. */
export function Solo({ children }: { children: ReactNode }) {
  return (
    <main className={styles.solo} id="main">
      <div className={styles.mainInner}>{children}</div>
    </main>
  );
}

const PLAN_NAMES: Record<string, string> = {
  starter: "Starter plan",
  growth: "Growth plan",
  pro: "Pro plan",
  managed: `Managed by ${instance.name}`,
  trial: "Free trial",
  free_check: "Free check",
  local: "On this computer",
};

/**
 * The brand's places. The addresses these pages had before are sent on
 * by proxy.ts.
 */
export function brandNav(frame: BrandFrame, base: string, options: { home?: string } = {}): NavSection[] {
  const sections: NavSection[] = [
    {
      items: [
        { href: options.home ?? base, label: "Home", icon: "home", exact: true },
        { href: `${base}/content`, label: "Content", icon: "content", count: frame.waiting, waiting: true },
        { href: `${base}/visibility`, label: "Visibility", icon: "visibility" },
        { href: `${base}/health`, label: "Site health", icon: "health" },
        { href: `${base}/results`, label: "Results", icon: "results" },
      ],
    },
  ];
  const settings = [
    ...(frame.can.plan ? [{ href: `${base}/settings/brand`, label: "Brand", icon: "brand" as const }] : []),
    ...(frame.can.plan ? [{ href: `${base}/settings/assistants`, label: "Assistants", icon: "list" as const }] : []),
    ...(frame.plan === "local" && frame.can.plan ? [{ href: `${base}/settings/providers`, label: "Providers", icon: "settings" as const }] : []),
    ...(frame.can.content ? [{ href: `${base}/settings/content`, label: "Content", icon: "calendar" as const }] : []),
    ...(frame.can.plan ? [{ href: `${base}/settings/website`, label: "Website", icon: "globe" as const }] : []),
    ...(frame.can.members ? [{ href: `${base}/settings/team`, label: "Team", icon: "users" as const }] : []),
    ...(frame.plan === "local" ? [] : [{ href: `${base}/settings/notifications`, label: "Notifications", icon: "inbox" as const }]),
    ...(frame.can.billing && sellsPlans() ? [{ href: `${base}/settings/billing`, label: "Billing", icon: "card" as const }] : []),
    ...(frame.can.plan ? [{ href: `${base}/settings/usage`, label: "Usage", icon: "results" as const }] : []),
    ...(frame.can.plan ? [{ href: `${base}/settings/workspace`, label: "Workspace", icon: "file" as const }] : []),
  ];
  if (settings.length) sections.push({ label: "Settings", items: settings });
  if (frame.can.staff) {
    const portal = base.replace(/\/[^/]+$/, "");
    sections.push({
      label: "Staff",
      items: [
        { href: `${portal}/admin/brands/${frame.slug}`, label: "Brand settings", icon: "settings" },
      ],
    });
  }
  return sections;
}

/** The agency's places, for staff. Plans and payments are the owner's; sign-ups, only where strangers may sign up. */
export function adminNav(base: string, owner: boolean): NavSection[] {
  return [
    {
      items: [
        { href: `${base}/admin`, label: "Brands", icon: "grid", exact: true },
        { href: `${base}/admin/mentions`, label: "Question mentions", icon: "list" },
        ...(instance.signUps ? [{ href: `${base}/admin/signups`, label: "Sign-ups", icon: "users" as const }] : []),
        ...(owner ? [{ href: `${base}/admin/plans`, label: sellsPlans() ? "Plans" : "Limits", icon: sellsPlans() ? ("card" as const) : ("settings" as const) }] : []),
      ],
    },
    { label: "Portal", items: [{ href: base, label: "All brands", icon: "back", exact: true }] },
  ];
}

const shortDay = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** The foot of the brand's sidebar: its plan, and where a trial stands or why work is paused. */
export function PlanLine({ frame, base }: { frame: BrandFrame; base: string }) {
  const selling = sellsPlans();
  const known = PLAN_NAMES[frame.plan ?? ""] ?? (frame.kind === "agency" ? instance.name : "No plan");
  // Where no plan is sold there is none to name: the way to what's used, for those who may see it.
  const name = selling || (frame.plan && !known.endsWith(" plan")) ? known : frame.can.plan ? "Usage and limits" : null;
  const trial = frame.trial;
  const state = frame.paused
    ? frame.pausedBy === "billing"
      ? "Paused: the plan ended or a payment failed"
      : `Paused by ${instance.name}`
    : trial
      ? !trial.setupDone
        ? "Starts when setup is done"
        : trial.state.over
          ? "Over: choose a plan to carry on"
          : `${trial.state.written} of ${trial.state.articles} articles${trial.state.endsAt ? `, until ${shortDay.format(trial.state.endsAt)}` : ""}`
      : frame.plan === "local" && !frame.can.plan
        ? "The example: read-only"
        : frame.busy
        ? frame.busy.startsWith("revise")
          ? "Revising a draft now"
          : "Working on your site now"
        : null;
  const warn = frame.paused || Boolean(trial?.state.over);
  const content = (
    <>
      {name && <span className={styles.footPlan}>{name}</span>}
      {state && <span className={warn ? styles.footWarn : styles.footState}>{state}</span>}
    </>
  );
  return (selling ? frame.can.billing : frame.can.plan && frame.plan !== "local") ? (
    <Link href={`${base}/settings/${selling ? "billing" : "usage"}`} className={styles.footLink}>
      {content}
    </Link>
  ) : (
    content
  );
}
