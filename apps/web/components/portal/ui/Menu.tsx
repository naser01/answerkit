"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
import { buttonClass } from "./parts";
import styles from "./parts.module.css";

/**
 * A "more" menu: a button that opens a short list of actions (links or
 * small forms). It closes on a click outside, on Escape, and when the
 * page changes. Without JavaScript it still opens and closes (a
 * details element). `text` shows the label as a button's words instead
 * of the three dots.
 */
export default function Menu({ label = "More", text, children, align = "end" }: { label?: string; text?: string; children: ReactNode; align?: "start" | "end" }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const pathname = usePathname();

  useEffect(() => {
    if (menu.current) menu.current.open = false;
  }, [pathname]);

  useEffect(() => {
    const close = (event: MouseEvent | KeyboardEvent) => {
      const element = menu.current;
      if (!element?.open) return;
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !element.contains(event.target as Node)) element.open = false;
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", close);
    };
  }, []);

  // On a narrow screen the button can sit anywhere in its row: once open, a panel that would cross an edge of the
  // window is moved to just inside it.
  const place = () => {
    const element = menu.current;
    const panel = element?.querySelector<HTMLElement>(":scope > summary + div");
    if (!element || !panel) return;
    panel.style.left = "";
    panel.style.right = "";
    if (!element.open) return;
    const box = panel.getBoundingClientRect();
    const most = document.documentElement.clientWidth - 8 - box.width;
    const left = Math.max(8, Math.min(box.left, most));
    if (left !== box.left) Object.assign(panel.style, { left: `${left - element.getBoundingClientRect().left}px`, right: "auto" });
  };

  return (
    <details className={styles.menu} ref={menu} onToggle={place}>
      <summary className={text ? `${buttonClass("secondary", "sm")} ${styles.menuText}` : styles.menuButton} aria-label={label}>
        {text ?? (
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="3.5" cy="8" r="1.4" fill="currentColor" />
            <circle cx="8" cy="8" r="1.4" fill="currentColor" />
            <circle cx="12.5" cy="8" r="1.4" fill="currentColor" />
          </svg>
        )}
      </summary>
      <div className={`${styles.menuPanel} ${align === "start" ? styles.menuStart : ""}`}>{children}</div>
    </details>
  );
}

