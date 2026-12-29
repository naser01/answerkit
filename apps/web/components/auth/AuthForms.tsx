"use client";

import Link from "next/link";
import { useActionState } from "react";
import { confirmLink, forgotPasswordAction, googleSignInAction, setPassword, signIn, type FormState } from "@/lib/server/auth-actions";
import { signUpAction } from "@/lib/server/signup-actions";
import styles from "./Auth.module.css";

function ErrorLine({ state }: { state: FormState }) {
  return state?.error ? (
    <p className={styles.error} role="alert">
      {state.error}
    </p>
  ) : null;
}

export function SignInForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState(signIn, null);
  return (
    <form action={action} className={styles.form}>
      <input type="hidden" name="next" value={next} />
      <label className={styles.field}>
        Work email
        <input
          className={styles.input}
          name="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          required
          defaultValue={state?.email}
        />
      </label>
      <div className={styles.field}>
        <span className={styles.labelRow}>
          <label htmlFor="sign-in-password">Password</label>
          <Link href="/login/forgot">Forgot your password?</Link>
        </span>
        <input id="sign-in-password" className={styles.input} name="password" type="password" autoComplete="current-password" required />
      </div>
      <ErrorLine state={state} />
      <button type="submit" className={styles.submit} disabled={pending}>
        {pending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}

/** Continue with Google: shown only when it's set up. */
export function GoogleSignIn({ next }: { next: string }) {
  return (
    <>
      <p className={styles.or}>or</p>
      <form action={googleSignInAction} className={styles.form} style={{ marginTop: "1rem" }}>
        <input type="hidden" name="next" value={next} />
        <button type="submit" className={styles.alt}>
          <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
            <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
            <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
            <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z" />
            <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
          </svg>
          Continue with Google
        </button>
      </form>
    </>
  );
}

/** "Forgot your password?": the same reply whatever the address. */
export function ForgotForm() {
  const [state, action, pending] = useActionState(forgotPasswordAction, null);
  if (state?.sent) {
    return (
      <div className={styles.sent} role="status">
        <strong>Check your email.</strong> If {state.email || "that address"} has an account, a link to choose a new password is on its way. It can take a minute to arrive; look in
        spam if it doesn&apos;t. The link works once, for an hour.
      </div>
    );
  }
  return (
    <form action={action} className={styles.form}>
      <label className={styles.field}>
        Work email
        <input className={styles.input} name="email" type="email" autoComplete="email" inputMode="email" required defaultValue={state?.email} />
      </label>
      {state?.error && (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      )}
      <button type="submit" className={styles.submit} disabled={pending}>
        {pending ? "Sending…" : "Send me a link"}
      </button>
    </form>
  );
}

export function ConfirmLinkForm({ tokenHash, type, label }: { tokenHash: string; type: string; label: string }) {
  const [state, action, pending] = useActionState(confirmLink, null);
  return (
    <form action={action} className={styles.form}>
      <input type="hidden" name="token_hash" value={tokenHash} />
      <input type="hidden" name="type" value={type} />
      <ErrorLine state={state} />
      <button type="submit" className={styles.submit} disabled={pending}>
        {pending ? "Checking your link…" : label}
      </button>
    </form>
  );
}

export function SetPasswordForm({ from }: { from?: "account" } = {}) {
  const [state, action, pending] = useActionState(setPassword, null);
  return (
    <form action={action} className={styles.form}>
      {from && <input type="hidden" name="from" value={from} />}
      <label className={styles.field}>
        New password
        <input className={styles.input} name="password" type="password" autoComplete="new-password" minLength={10} required />
        <span className={styles.hint}>At least 10 characters. A short sentence works well.</span>
      </label>
      <label className={styles.field}>
        Type it again
        <input className={styles.input} name="confirm" type="password" autoComplete="new-password" minLength={10} required />
      </label>
      <ErrorLine state={state} />
      <button type="submit" className={styles.submit} disabled={pending}>
        {pending ? "Saving…" : from === "account" ? "Change my password" : "Save password and continue"}
      </button>
    </form>
  );
}

/** The free trial's sign-up form (/start). Works without JavaScript too. */
export function SignUpForm({ from, report, brand, website }: { from: string; report: string; brand: string; website: string }) {
  const [state, action, pending] = useActionState(signUpAction, null);
  if (state?.sent) {
    return (
      <div className={styles.form} role="status">
        <p className={styles.lede}>
          <strong>Check your email.</strong> We sent a link to {state.email || "your address"}. Open it to confirm your address and set up your workspace. It can take a
          minute to arrive; look in spam if it doesn&apos;t.
        </p>
      </div>
    );
  }
  return (
    <form action={action} className={styles.form}>
      <input type="hidden" name="from" value={from} />
      <input type="hidden" name="report" value={report} />
      <div className={styles.trap} aria-hidden="true">
        <label>
          Company size
          <input name="company_size" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <label className={styles.field}>
        Your brand
        <input className={styles.input} name="brand" required minLength={2} maxLength={80} defaultValue={state?.brand ?? brand} autoComplete="organization" />
      </label>
      <label className={styles.field}>
        Its website
        <input className={styles.input} name="website" required maxLength={200} defaultValue={state?.website ?? website} placeholder="acme.com" inputMode="url" autoComplete="url" />
      </label>
      <label className={styles.field}>
        Work email
        <input className={styles.input} name="email" type="email" autoComplete="email" inputMode="email" required defaultValue={state?.email} />
      </label>
      <label className={styles.field}>
        Choose a password
        <input className={styles.input} name="password" type="password" autoComplete="new-password" minLength={10} maxLength={72} required />
        <span className={styles.hint}>At least 10 characters. A short sentence works well.</span>
      </label>
      <ErrorLine state={state} />
      <button type="submit" className={styles.submit} disabled={pending}>
        {pending ? "Starting…" : "Start my free trial"}
      </button>
    </form>
  );
}
