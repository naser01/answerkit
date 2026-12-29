"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { readProgress, type RunJob } from "@/hosted/progress";
import styles from "@/components/portal/settings/settings.module.css";

/* ---------------------------------------------------------------
   The first run, live, on Home: reading your site,
   asking ChatGPT your questions (6 of 10), planning, writing your
   first article. It asks the brand's status every few seconds and
   follows the run's own words on the workspace's lock ("first run:
   check 6 of 10"); the first audit's pages come from its own state.
   When the run has finished, Home is drawn again with what it made.

   The person can leave: the draft's email says when it's ready.
   --------------------------------------------------------------- */

type Audit = { state: "running" | "done" | "failed"; pages: number; score: number | null };
type Phase = "read" | "ask" | "plan" | "write";

const EVERY_MS = 3000;
const GIVE_UP_MS = 30 * 60 * 1000;
/** Nothing running and nothing seen for this long: Home is drawn again (the run may have come and gone between two looks). */
const QUIET_MS = 2 * 60 * 1000;

const PHASE_OF: Partial<Record<RunJob, Phase>> = { audit: "read", check: "ask", plan: "plan", topics: "plan", research: "write", draft: "write", revise: "write", publish: "write" };
const ORDER: Phase[] = ["ask", "plan", "write"];

export default function FirstRun({ slug, busy, audit, audited, questions, assistant }: { slug: string; busy: string | null; audit: Audit | null; audited: boolean; questions: number; assistant: string }) {
  const router = useRouter();
  const [now, setNow] = useState({ busy, audit });
  // The furthest of asking, planning and writing the run has reached (each before it is done).
  const [reached, setReached] = useState(() => {
    const job = readProgress(busy)?.job;
    const phase = job ? PHASE_OF[job] : undefined;
    return phase && phase !== "read" ? ORDER.indexOf(phase) : -1;
  });

  useEffect(() => {
    const started = Date.now();
    let sawRun = readProgress(busy)?.holder === "first run";
    let quietSince = sawRun ? null : Date.now();
    let timer: number | undefined;
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState === "visible") {
        try {
          const response = await fetch(`/portal/${encodeURIComponent(slug)}/status`, { cache: "no-store", headers: { accept: "application/json" } });
          if (!response.ok || !(response.headers.get("content-type") ?? "").includes("application/json")) return;
          const status = (await response.json()) as { busy: string | null; firstAudit: Audit | null };
          setNow({ busy: status.busy, audit: status.firstAudit });
          const progress = readProgress(status.busy);
          const phase = progress?.job ? PHASE_OF[progress.job] : undefined;
          if (phase && phase !== "read") setReached((was) => Math.max(was, ORDER.indexOf(phase)));
          if (progress?.holder === "first run") {
            sawRun = true;
            quietSince = null;
          } else if (!status.busy && status.firstAudit?.state !== "running") {
            // The run has finished (or came and went unseen): Home shows what it made.
            if (sawRun) return router.refresh();
            quietSince ??= Date.now();
            if (Date.now() - quietSince > QUIET_MS) return router.refresh();
          }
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
    // Set up once: it follows the status itself from here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug]);

  const progress = readProgress(now.busy);
  const running = progress?.holder === "first run" ? progress : null;
  const phase = running?.job ? PHASE_OF[running.job] : undefined;
  const auditNow = now.audit;

  const readState = phase === "read" || auditNow?.state === "running" ? "now" : audited || auditNow?.state === "done" ? "done" : "waiting";
  const readDetail =
    phase === "read" && running?.done
      ? `${running.done} pages so far`
      : auditNow?.state === "running"
        ? auditNow.pages
          ? `${auditNow.pages} pages so far`
          : "Starting"
        : auditNow?.state === "done"
          ? `${auditNow.pages} pages read${auditNow.score !== null ? `, readiness ${auditNow.score}` : ""}`
          : auditNow?.state === "failed"
            ? "We'll read it again at the end of the run"
            : undefined;
  const stateOf = (index: number): "done" | "now" | "waiting" => {
    const at = phase && phase !== "read" ? ORDER.indexOf(phase) : -1;
    if (at === index) return "now";
    return reached > index || (at > index) ? "done" : "waiting";
  };
  const askDetail = phase === "ask" && running?.total ? `${running.done ?? 0} of ${running.total}` : undefined;

  const items: { key: string; label: string; state: "done" | "now" | "waiting"; detail?: string }[] = [
    { key: "read", label: "Reading your site", state: readState, detail: readDetail },
    { key: "ask", label: `Asking ${assistant} your ${questions} questions`, state: stateOf(0), detail: askDetail },
    { key: "plan", label: "Planning your articles", state: stateOf(1) },
    { key: "write", label: "Writing your first article", state: stateOf(2), detail: stateOf(2) === "now" ? "A few minutes: it's researched, written and checked by our editor" : undefined },
  ];

  return (
    <ol className={styles.live} aria-live="polite">
      {items.map((item) => (
        <li key={item.key} className={`${styles.liveItem} ${item.state === "done" ? styles.liveDone : item.state === "now" ? styles.liveNow : ""}`}>
          <span className={styles.liveMark} aria-hidden="true">
            {item.state === "done" ? "✓" : ""}
          </span>
          <span>
            {item.label}
            <span className={styles.srOnly}>{item.state === "done" ? " (done)" : item.state === "now" ? " (now)" : ""}</span>
            {item.detail && <span className={styles.liveDetail}>{item.detail}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}
