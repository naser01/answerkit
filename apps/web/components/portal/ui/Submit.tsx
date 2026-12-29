"use client";

import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { buttonClass, type ButtonVariant } from "./parts";

/**
 * A form's button: says what's happening while the action runs, and can't
 * be pressed twice. Without JavaScript it's a plain submit button.
 */
export default function Submit({
  children,
  pending,
  variant = "primary",
  size = "md",
  disabled = false,
  name,
  value,
  formAction,
}: {
  children: ReactNode;
  pending?: string;
  variant?: ButtonVariant;
  size?: "md" | "sm";
  disabled?: boolean;
  name?: string;
  value?: string;
  formAction?: (formData: FormData) => void | Promise<void>;
}) {
  const status = useFormStatus();
  // Only the button that sent the form says it's working.
  const mine = status.pending && (!name || status.data?.get(name) === value);
  return (
    <button type="submit" className={buttonClass(variant, size)} disabled={disabled || status.pending} aria-busy={mine || undefined} name={name} value={value} formAction={formAction}>
      {mine && pending ? pending : children}
    </button>
  );
}
