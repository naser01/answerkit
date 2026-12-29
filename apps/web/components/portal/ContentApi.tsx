"use client";

import { useState } from "react";
import { buttonClass } from "@/components/portal/ui/parts";
import { makeApiKeyAction, newSigningAction, saveApiAction, type ShownOnce } from "@/lib/server/site-actions";
import ws from "./connect.module.css";

/* ---------------------------------------------------------------
   The content API on the Website page: a new key, and a new
   hook's signing secret, are made by the server on request and shown
   here once (never in an address or the page's HTML). Only a hash of
   the key, and the secret sealed, are kept.
   --------------------------------------------------------------- */

const TROUBLE = "That didn't work. Try again in a minute.";

function Secret({ label, value, note }: { label: string; value: string; note: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className={ws.code}>
      <p>{label}</p>
      <code className={ws.secret}>{value}</code>
      <div className={ws.actions}>
        <button type="button" className={buttonClass("secondary")} onClick={() => void navigator.clipboard?.writeText(value).then(() => setCopied(true))}>
          <span aria-live="polite">{copied ? "Copied" : "Copy it"}</span>
        </button>
        <span className={ws.muted}>{note}</span>
      </div>
    </div>
  );
}

/** "Make a key": the key, once. */
export function MakeKey({ slug, full }: { slug: string; full: boolean }) {
  const [state, setState] = useState<ShownOnce | null>(null);
  const [busy, setBusy] = useState(false);
  async function make() {
    setBusy(true);
    try {
      setState(await makeApiKeyAction(slug));
    } catch {
      setState({ error: TROUBLE });
    }
    setBusy(false);
  }
  if (state?.key) {
    return (
      <Secret
        label="Your new key. Put it in your site's build settings (an environment variable, such as CONTENT_API_KEY), never in a page's code:"
        value={state.key}
        note="It isn't shown again: if it's lost, make another and withdraw this one."
      />
    );
  }
  return (
    <div className={ws.actions}>
      <button type="button" className={buttonClass("secondary")} disabled={busy || full} onClick={() => void make()}>
        {busy ? "Making a key…" : "Make a key"}
      </button>
      {full && <span className={ws.muted}>Two keys at most: withdraw one to make another.</span>}
      {state?.error && (
        <p role="alert" className={ws.fail}>
          {state.error}
        </p>
      )}
    </div>
  );
}

/** Where the articles live, and the build hook. A new hook's signing secret is shown once. */
export function ApiSettingsForm({ slug, address, hookHint, suggestion }: { slug: string; address: string | null; hookHint: string | null; suggestion: string | null }) {
  const [state, setState] = useState<ShownOnce | null>(null);
  const [busy, setBusy] = useState(false);
  async function save(formData: FormData) {
    setBusy(true);
    try {
      setState(await saveApiAction(slug, formData));
    } catch {
      setState({ error: TROUBLE });
    }
    setBusy(false);
  }
  return (
    <form action={save} className={ws.form} autoComplete="off">
      <label className={ws.field}>
        Where your articles live, with {"{slug}"} where each one&apos;s name goes
        <input name="address" defaultValue={address ?? suggestion ?? ""} className={ws.input} placeholder="https://example.com/blog/{slug}" />
      </label>
      <label className={ws.field}>
        Build hook (optional)
        <input
          name="hook"
          type="password"
          className={ws.input}
          autoComplete="new-password"
          placeholder={hookHint ? `Saved (${hookHint}); blank keeps it` : "https://api.netlify.com/build_hooks/…"}
        />
      </label>
      {hookHint && (
        <label className={ws.inlineCheck}>
          <input type="checkbox" name="removeHook" /> Remove the build hook
        </label>
      )}
      <p className={ws.muted}>
        The address lets the daily run find each article on your site and record it as live. The build hook is the address your host gives for starting a build (Netlify, Vercel, Cloudflare
        Pages, Render and most others have one): we call it when an article is approved, changed or withdrawn. It&apos;s kept sealed, like a sign-in.
      </p>
      <button type="submit" className={buttonClass("primary")} disabled={busy}>
        {busy ? "Checking…" : "Save"}
      </button>
      {state?.notice && <p className={ws.pass}>{state.notice}</p>}
      {state?.signing && (
        <Secret
          label="The signing secret for the hook's calls. Only needed if the hook is your own endpoint: it checks each call's webhook-signature header with it (the Standard Webhooks way)."
          value={state.signing}
          note="It isn't shown again: you can make a new one."
        />
      )}
      {state?.error && (
        <p role="alert" className={ws.fail}>
          {state.error}
        </p>
      )}
    </form>
  );
}

/** A new signing secret for the saved hook, shown once. */
export function NewSigningSecret({ slug }: { slug: string }) {
  const [state, setState] = useState<ShownOnce | null>(null);
  const [busy, setBusy] = useState(false);
  async function make() {
    setBusy(true);
    try {
      setState(await newSigningAction(slug));
    } catch {
      setState({ error: TROUBLE });
    }
    setBusy(false);
  }
  if (state?.signing) return <Secret label={state.notice ?? "A new signing secret:"} value={state.signing} note="It isn't shown again." />;
  return (
    <>
      <button type="button" className={buttonClass("quiet")} disabled={busy} onClick={() => void make()}>
        {busy ? "Making one…" : "New signing secret"}
      </button>
      {state?.error && (
        <p role="alert" className={ws.fail}>
          {state.error}
        </p>
      )}
    </>
  );
}
