"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import Submit from "@/components/portal/ui/Submit";
import { readSiteNowAction } from "@/lib/server/welcome-actions";
import styles from "./settings.module.css";

/* ---------------------------------------------------------------
   The site's first audit, beside the welcome steps: how many pages it has read while the person answers,
   then "We've read 86 pages of your site. Readiness 92." It asks the
   brand's status every few seconds while the audit runs, and redraws
   only itself, so nothing typed in the step is touched.

   While the steps are still being drafted from the site, the page is
   drawn again once, when they're ready (a field nobody has typed in
   then shows the draft; one they have keeps what they typed).
   --------------------------------------------------------------- */

type Audit = { state: "running" | "done" | "failed"; pages: number; score: number | null };

const EVERY_MS = 3000;
const GIVE_UP_MS = 20 * 60 * 1000;
/** After "Read my site now" (or signing up), how long the audit may take to show it has started. */
const STARTING_MS = 60 * 1000;

export default function AuditProgress({
  slug,
  step,
  initial,
  existing,
  reading,
  drafting,
  site,
}: {
  slug: string;
  step: number;
  initial: Audit | null;
  /** An audit the workspace has already (one brought from the kit). */
  existing: { score: number; pages: number } | null;
  /** Just asked for: show it as starting until the status says so. */
  reading: boolean;
  /** The steps are still being drafted from the site. */
  drafting: boolean;
  site: string;
}) {
  const router = useRouter();
  const [audit, setAudit] = useState<Audit | null>(initial);
  const [starting, setStarting] = useState(reading && !initial);

  useEffect(() => {
    const watching = audit?.state === "running" || starting || drafting;
    if (!watching) return;
    const started = Date.now();
    let timer: number | undefined;
    let stopped = false;
    let stillDrafting = drafting;
    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState === "visible") {
        try {
          const response = await fetch(`/portal/${encodeURIComponent(slug)}/status`, { cache: "no-store", headers: { accept: "application/json" } });
          if (!response.ok || !(response.headers.get("content-type") ?? "").includes("application/json")) return;
          const status = (await response.json()) as { firstAudit: Audit | null; drafted?: boolean };
          if (status.firstAudit) {
            setAudit(status.firstAudit);
            setStarting(false);
          } else if (Date.now() - started > STARTING_MS) {
            setStarting(false);
          }
          if (stillDrafting && status.drafted) {
            stillDrafting = false;
            router.refresh();
          }
          const auditDone = status.firstAudit ? status.firstAudit.state !== "running" : Date.now() - started > STARTING_MS;
          if (auditDone && !stillDrafting) return;
        } catch {
          // A dropped request: ask again next time.
        }
      }
      if (!stopped && Date.now() - started < GIVE_UP_MS) timer = window.setTimeout(tick, EVERY_MS);
    };
    timer = window.setTimeout(tick, EVERY_MS);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
    // Started again only when the audit starts or stops running, not at every page it reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, audit?.state, starting, drafting]);

  const host = site.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") || "your site";
  const done = audit?.state === "done" ? audit : null;
  const shown = done ? { score: done.score, pages: done.pages } : !audit && existing ? existing : null;

  return (
    <div className={styles.form} aria-live="polite">
      {shown ? (
        <>
          <p>
            We&apos;ve read {shown.pages.toLocaleString("en")} {shown.pages === 1 ? "page" : "pages"} of {host}.
          </p>
          {shown.score !== null && (
            <div className={styles.figure}>
              {shown.score}
              <span>readiness, of 100</span>
            </div>
          )}
          <p className={styles.fieldNote}>How well search engines and AI assistants can read your site. What to fix first is on Site health.</p>
          <p className={styles.fieldNote}>
            <Link href={`/portal/${slug}/health`}>See what to fix →</Link>
          </p>
        </>
      ) : audit?.state === "running" || starting ? (
        <>
          <p>Reading {host} while you answer{audit && audit.pages > 0 ? `: ${audit.pages.toLocaleString("en")} pages so far` : "…"}</p>
          <div className={styles.reading} role="progressbar" aria-label="Reading your site" />
          <p className={styles.fieldNote}>Free, and only your public pages. It takes a few minutes; carry on with the steps.</p>
        </>
      ) : audit?.state === "failed" ? (
        <>
          <p>We couldn&apos;t read {host} just now.</p>
          <p className={styles.fieldNote}>The first run tries again when your trial starts. If the site was down, you can try now.</p>
          <ReadNow slug={slug} step={step} label="Try again" />
        </>
      ) : (
        <>
          <p>We read {host} while you answer: how well search engines and AI assistants can read it, and what to fix first.</p>
          <ReadNow slug={slug} step={step} label="Read my site now" />
        </>
      )}
    </div>
  );
}

function ReadNow({ slug, step, label }: { slug: string; step: number; label: string }) {
  return (
    <form action={readSiteNowAction}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="step" value={step} />
      <Submit variant="secondary" size="sm" pending="Starting…">
        {label}
      </Submit>
    </form>
  );
}
