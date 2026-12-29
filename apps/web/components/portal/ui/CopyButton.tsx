"use client";

import { useState } from "react";
import { buttonClass, type ButtonVariant } from "./parts";

/**
 * Copy, to the clipboard: the text given, or (for a long one already on
 * the page, such as a file) the text of the element with that id, so it
 * isn't sent twice. Says "Copied" for a moment.
 */
export default function CopyButton({
  text,
  target,
  label = "Copy",
  variant = "secondary",
  size = "sm",
}: {
  text?: string;
  target?: string;
  label?: string;
  variant?: ButtonVariant;
  size?: "md" | "sm";
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  async function copy() {
    const value = text ?? (target ? (document.getElementById(target)?.textContent ?? "") : "");
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
    window.setTimeout(() => setState("idle"), 2000);
  }
  return (
    <button type="button" className={buttonClass(variant, size)} onClick={() => void copy()}>
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Select it and copy" : label}</span>
    </button>
  );
}
