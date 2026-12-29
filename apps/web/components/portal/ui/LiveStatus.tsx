"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect } from "react";
import { holderOf } from "@/hosted/progress";

/* ---------------------------------------------------------------
   While something holds the brand's workspace (the daily run, or a
   draft being revised), asks /portal/<brand>/status every few seconds
   and redraws the page when it has finished, so nobody has to reload.

   On a draft's page, given the draft and its version, it also waits for
   a revision just asked for (?revising=1): the revision starts after the
   page has answered, so the page may be drawn before the workspace is
   busy. It redraws when a newer version is there, when the revision has
   come and gone, or, if it never showed, after a while.

   A run says how far it has got ("first run: check 6 of 10"); the page
   is drawn again when the work changes or ends, not at every step (the
   first run's live list follows the steps itself).

   Asks nothing when nothing is running, while the tab is hidden, or
   after a quarter of an hour.
   --------------------------------------------------------------- */

const EVERY_MS = 4000;
const GIVE_UP_MS = 15 * 60 * 1000;
const NEVER_STARTED_MS = 45 * 1000;

export default function LiveStatus({ slug, busy, piece, version }: { slug: string; busy: string | null; piece?: string; version?: number | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const expecting = params?.get("revising") === "1";

  useEffect(() => {
    const revising = Boolean(piece) && (expecting || busy === `revise ${piece}`);
    if (!busy && !revising) return;
    const started = Date.now();
    let sawBusy = Boolean(busy);
    let timer: number | undefined;
    let stopped = false;

    // Drawn again, without ?revising (so a reload doesn't wait again).
    const redraw = () => {
      stopped = true;
      if (!params?.has("revising")) return router.refresh();
      const next = new URLSearchParams(params.toString());
      next.delete("revising");
      const query = next.toString();
      router.replace(`${pathname}${query ? `?${query}` : ""}`, { scroll: false });
    };

    const tick = async () => {
      if (stopped) return;
      if (document.visibilityState === "visible") {
        try {
          const url = `/portal/${encodeURIComponent(slug)}/status${piece ? `?piece=${encodeURIComponent(piece)}` : ""}`;
          const response = await fetch(url, { cache: "no-store", headers: { accept: "application/json" } });
          // Signed out, or no longer allowed: stop asking.
          if (!response.ok || !(response.headers.get("content-type") ?? "").includes("application/json")) return;
          const status = (await response.json()) as { busy: string | null; version?: number | null };
          if (revising) {
            if (status.busy === `revise ${piece}`) sawBusy = true;
            const newer = typeof status.version === "number" && typeof version === "number" && status.version > version;
            const cameAndWent = sawBusy && status.busy !== `revise ${piece}`;
            const neverStarted = !sawBusy && Date.now() - started > NEVER_STARTED_MS;
            if (newer || cameAndWent || neverStarted) return redraw();
          } else if (holderOf(status.busy) !== holderOf(busy)) {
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
  }, [slug, busy, piece, version, expecting, params, pathname, router]);

  return null;
}
