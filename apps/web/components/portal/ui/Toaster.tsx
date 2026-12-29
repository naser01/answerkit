"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import styles from "./ui.module.css";

/* ---------------------------------------------------------------
   Results of actions, as toasts. A server action ends by redirecting
   with ?notice=… (so it works without JavaScript, where the page prints
   the notice). With JavaScript the notice is shown here instead, the
   page's printed copy is hidden (html[data-js]), and ?notice= is taken
   out of the address so a reload or a shared link doesn't repeat it.
   --------------------------------------------------------------- */

type Toast = { id: number; text: string };

const listeners = new Set<(text: string) => void>();

/** Shows a toast from anywhere in the browser. */
export function toast(text: string) {
  for (const listener of listeners) listener(text);
}

const LIFETIME_MS = 6500;

function Toasts() {
  const [items, setItems] = useState<Toast[]>([]);
  const next = useRef(1);
  const params = useSearchParams();
  const pathname = usePathname();
  const notice = params?.get("notice") ?? null;

  const push = useCallback((text: string) => {
    const id = next.current++;
    setItems((list) => [...list.slice(-2), { id, text: text.slice(0, 300) }]);
    window.setTimeout(() => setItems((list) => list.filter((item) => item.id !== id)), LIFETIME_MS);
  }, []);

  useEffect(() => {
    listeners.add(push);
    return () => {
      listeners.delete(push);
    };
  }, [push]);

  useEffect(() => {
    if (!notice) return;
    push(notice);
    const url = new URL(window.location.href);
    url.searchParams.delete("notice");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, [notice, pathname, push]);

  return (
    <div className={styles.toasts} role="status" aria-live="polite">
      {items.map((item) => (
        <div key={item.id} className={styles.toast}>
          <span>{item.text}</span>
          <button type="button" className={styles.toastClose} aria-label="Dismiss" onClick={() => setItems((list) => list.filter((other) => other.id !== item.id))}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

export default function Toaster() {
  return (
    <Suspense fallback={null}>
      <Toasts />
    </Suspense>
  );
}
