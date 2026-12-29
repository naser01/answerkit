"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import styles from "./health.module.css";

/* ---------------------------------------------------------------
   "Reading your site: 340 pages so far", live.

   While Check again's crawl holds the workspace (its lock is named
   "audit: N pages"), asks /portal/<brand>/status every few seconds and
   counts the pages here, without drawing the page again; when the crawl
   is over, the page is drawn again with the new audit.

   Check again starts after the page has answered (?started=audit), so
   the page may be drawn before the crawl holds the workspace: it waits
   for it to show, and gives up after a while if it never does.

   A crawl the daily run stopped (it carries on in the next run) is said
   once, without asking anything.
   --------------------------------------------------------------- */

const EVERY_MS = 3000;
const GIVE_UP_MS = 30 * 60 * 1000;
const NEVER_STARTED_MS = 45 * 1000;

const pagesIn = (busy: string | null) => {
  const match = busy?.match(/^audit: (\d+) pages?/);
  return match ? Number(match[1]) : null;
};

export default function Crawling({ slug, busy, pages, live }: { slug: string; busy: string | null; pages: number | null; live: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const expecting = params?.get("started") === "audit";
  const running = Boolean(busy?.startsWith("audit"));
  const [count, setCount] = useState<number | null>(pages);
  const [waiting, setWaiting] = useState(expecting && !running);

  useEffect(() => {
    if (!running && !expecting) return;
    const started = Date.now();
    let sawCrawl = running;
    let stopped = false;
    let timer: number | undefined;

    // Drawn again, without ?started (so a reload doesn't wait again).
    const redraw = () => {
      stopped = true;
      if (!params?.has("started")) return router.refresh();
      const next = new URLSearchParams(params.toString());
      next.delete("started");
      const query = next.toString();
      router.replace(`${pathname}${query ? `?${query}` : ""}`, { scroll: false });
    };

    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState === "visible") {
        try {
          const response = await fetch(`/portal/${encodeURIComponent(slug)}/status`, { cache: "no-store", headers: { accept: "application/json" } });
          if (!response.ok || !(response.headers.get("content-type") ?? "").includes("application/json")) return;
          const status = (await response.json()) as { busy: string | null };
          if (status.busy?.startsWith("audit")) {
            sawCrawl = true;
            setWaiting(false);
            const now = pagesIn(status.busy);
            if (now !== null) setCount(now);
          } else if (sawCrawl || Date.now() - started > NEVER_STARTED_MS) {
            return redraw();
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
  }, [slug, running, expecting, params, pathname, router]);

  if (running || waiting) {
    return (
      <div className={styles.crawling} role="status">
        <span className={styles.pulse} aria-hidden="true" />
        <span>
          {waiting || count === null || count === 0 ? "Reading your site: starting…" : `Reading your site: ${count.toLocaleString("en")} ${count === 1 ? "page" : "pages"} so far`}
        </span>
        <span className={styles.crawlingNote}>The new audit appears here when it&apos;s done.</span>
      </div>
    );
  }
  if (!live && pages !== null) {
    return (
      <div className={styles.crawling}>
        <span>
          The weekly crawl is under way: {pages.toLocaleString("en")} {pages === 1 ? "page" : "pages"} read so far, and the next run carries on.
        </span>
      </div>
    );
  }
  return null;
}
