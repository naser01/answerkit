"use client";

import { useFormStatus } from "react-dom";
import { buttonClass, type ButtonVariant } from "@/components/portal/ui/parts";

/** A form button that shows progress while its server action runs (AI drafts take a few seconds). */
export default function SubmitButton({
  children,
  pending,
  variant = "primary",
  size = "md",
  name,
  value,
  disabled,
}: {
  children: React.ReactNode;
  pending?: string;
  variant?: ButtonVariant;
  size?: "md" | "sm";
  name?: string;
  value?: string;
  disabled?: boolean;
}) {
  const status = useFormStatus();
  const busy = status.pending && (!name || status.data?.get(name) === value);
  return (
    <button
      type="submit"
      name={name}
      value={value}
      disabled={disabled || status.pending}
      className={buttonClass(variant, size)}
      aria-busy={busy || undefined}
    >
      {busy && pending ? pending : children}
    </button>
  );
}
