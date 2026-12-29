"use client";

import { useState } from "react";
import { buttonClass } from "@/components/portal/ui/parts";
import { makeConnectCodeAction, type ConnectCodeState } from "@/lib/server/bridge-actions";
import ws from "./connect.module.css";

/**
 * A one-time code for `answerkit connect`: made by the server on request,
 * shown here once (never in a URL or the page's HTML), with the command
 * to run in the kit's workspace folder.
 */
export default function ConnectCode({ slug }: { slug: string }) {
  const [state, setState] = useState<ConnectCodeState | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  async function make() {
    setBusy(true);
    setCopied(false);
    try {
      setState(await makeConnectCodeAction(slug));
    } catch {
      setState({ error: "That didn't work. Try again in a minute." });
    }
    setBusy(false);
  }

  const until = state?.expiresAt ? new Date(state.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : null;
  return (
    <div className={ws.code}>
      {state?.command ? (
        <>
          <p>In your workspace&apos;s folder, run:</p>
          <code className={ws.command}>{state.command}</code>
          <div className={ws.actions}>
            <button
              type="button"
              className={buttonClass("secondary")}
              onClick={() => void navigator.clipboard?.writeText(state.command!).then(() => setCopied(true))}
            >
              <span aria-live="polite">{copied ? "Copied" : "Copy the command"}</span>
            </button>
            <span className={ws.muted}>It works once, until {until}. Then reload this page.</span>
          </div>
        </>
      ) : (
        <button type="button" className={buttonClass("secondary")} disabled={busy} onClick={() => void make()}>
          {busy ? "Making a code…" : "Get a connect code"}
        </button>
      )}
      {state?.error && <p role="alert" className={ws.fail}>{state.error}</p>}
    </div>
  );
}
