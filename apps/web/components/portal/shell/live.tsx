"use client";

import { useEffect, useSyncExternalStore } from "react";

/* ---------------------------------------------------------------
   What the frame shows that changes under it: the count of drafts
   waiting. The layout draws it once; every brand page reads the brand
   afresh anyway (each move, each action, each redraw after a run), so
   each hands its count here and the sidebar follows at once, with no
   request of its own.
   --------------------------------------------------------------- */

type Live = { slug: string; waiting: number } | null;

let live: Live = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The latest count a page gave for this brand, or the layout's own until one has. */
export function useWaiting(slug: string, initial: number) {
  const current = useSyncExternalStore(
    subscribe,
    () => live,
    () => null,
  );
  return current && current.slug === slug ? current.waiting : initial;
}

/** Rendered by each brand page with what it just read. */
export function FrameSync({ slug, waiting }: { slug: string; waiting: number }) {
  useEffect(() => {
    if (live?.slug === slug && live.waiting === waiting) return;
    live = { slug, waiting };
    for (const listener of listeners) listener();
  }, [slug, waiting]);
  return null;
}
