"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { buttonClass } from "@/components/portal/ui/parts";
import type { CheckoutScript } from "@/hosted/billing.ts";
import { confirmCheckoutAction, startCheckoutAction } from "@/lib/server/billing-actions";
import styles from "./PaddleCheckout.module.css";

/* ---------------------------------------------------------------
   Paying for a plan with Paddle.js. The server makes the checkout for
   this brand and plan (startCheckoutAction); Paddle's overlay takes the
   payment; then the server asks Paddle whether it was paid
   (confirmCheckoutAction). What the overlay says is never trusted on its
   own: if Paddle hasn't confirmed yet, the page says so and Paddle's
   notice settles it.
   --------------------------------------------------------------- */

type PaddleEvent = { name?: string; data?: { transaction_id?: string } };
type PaddleJs = {
  Environment: { set(environment: string): void };
  Initialize(options: { token: string; eventCallback?: (event: PaddleEvent) => void }): void;
  Checkout: { open(options: { transactionId: string; settings?: Record<string, unknown> }): void };
};
declare global {
  interface Window {
    Paddle?: PaddleJs;
  }
}

let ready: Promise<PaddleJs> | null = null;
let onEvent: (event: PaddleEvent) => void = () => {};

function loadPaddle(checkout: CheckoutScript): Promise<PaddleJs> {
  ready ??= new Promise<PaddleJs>((resolve, reject) => {
    const start = () => {
      const paddle = window.Paddle;
      if (!paddle) return reject(new Error("Paddle.js didn't load"));
      if (checkout.environment === "sandbox") paddle.Environment.set("sandbox");
      paddle.Initialize({ token: checkout.token, eventCallback: (event) => onEvent(event) });
      resolve(paddle);
    };
    if (window.Paddle) return start();
    const script = document.createElement("script");
    script.src = checkout.script;
    script.async = true;
    script.onload = start;
    script.onerror = () => {
      ready = null;
      reject(new Error("Paddle.js didn't load"));
    };
    document.head.appendChild(script);
  });
  return ready;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export default function PaddleCheckout({
  slug,
  plan,
  label,
  checkout,
  disabled = false,
  openTransaction,
}: {
  slug: string;
  plan: string;
  label: string;
  checkout: CheckoutScript;
  disabled?: boolean;
  /** A checkout to open as soon as the page loads (a Paddle link with ?_ptxn=). */
  openTransaction?: string | null;
}) {
  const router = useRouter();
  const [state, setState] = useState<"idle" | "starting" | "open" | "confirming" | "waiting" | "done">("idle");
  const [error, setError] = useState<string | null>(null);
  const current = useRef<string | null>(null);

  async function confirm(transactionId: string) {
    setState("confirming");
    // Paddle marks the payment paid a few seconds after its overlay says so.
    for (let attempt = 0; attempt < 6; attempt++) {
      const result = await confirmCheckoutAction(slug, transactionId);
      if (result.error) {
        setError(result.error);
        setState("idle");
        return;
      }
      if (result.state === "done") {
        setState("done");
        router.refresh();
        return;
      }
      await sleep(2500);
    }
    setState("waiting");
  }

  function show(paddle: PaddleJs, transactionId: string) {
    current.current = transactionId;
    onEvent = (event) => {
      if (event.name === "checkout.completed" && current.current) void confirm(current.current);
      if (event.name === "checkout.closed") setState((value) => (value === "open" ? "idle" : value));
    };
    paddle.Checkout.open({ transactionId, settings: { displayMode: "overlay", theme: "light", allowLogout: false } });
    setState("open");
  }

  async function start() {
    setError(null);
    setState("starting");
    try {
      const result = await startCheckoutAction(slug, plan);
      if (!result.transactionId) {
        setError(result.error ?? "That didn't work. Try again in a minute.");
        setState("idle");
        return;
      }
      show(await loadPaddle(checkout), result.transactionId);
    } catch {
      setError("The payment form didn't open. Check your connection and try again.");
      setState("idle");
    }
  }

  useEffect(() => {
    if (!openTransaction) return;
    loadPaddle(checkout).then(
      (paddle) => show(paddle, openTransaction),
      () => setError("The payment form didn't open. Reload to try again."),
    );
    // Only once, for the link the page was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (state === "done") return <p role="status">Paid: your plan is active.</p>;
  if (state === "waiting") return <p role="status">Payment received. Your plan shows here within a few minutes; reload to see it.</p>;
  return (
    <div>
      <button type="button" className={buttonClass("primary")} disabled={disabled || state !== "idle"} onClick={() => void start()}>
        {state === "starting" ? "Opening…" : state === "confirming" ? "Confirming with Paddle…" : state === "open" ? "Checkout open" : label}
      </button>
      {error && (
        <p role="alert" className={styles.alert}>
          {error}
        </p>
      )}
    </div>
  );
}
