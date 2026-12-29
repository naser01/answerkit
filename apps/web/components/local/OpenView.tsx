import CopyButton from "@/components/portal/ui/CopyButton";
import Logo from "@/components/site/Logo";
import Waiting from "./Waiting";
import styles from "./open.module.css";

/* The two pages local mode shows before there is a portal to show. */

/** The kit's one prompt, word for word as its README gives it. */
export const SETUP_PROMPT = "Set up Answerkit for my business, https://example.com: read https://raw.githubusercontent.com/naser01/answerkit/main/setup.md and follow it.";

export default function OpenView({ state, folder }: { state: "closed" | "empty"; folder?: string }) {
  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <Logo className="h-6 w-auto" eager />
        {state === "closed" ? (
          <>
            <h1 className={styles.title}>Open it from the terminal</h1>
            <p>
              This portal belongs to whoever started it. In the workspace&apos;s folder, run <code>npx answerkit open</code>: it opens this page signed in. If it&apos;s running already, the same command opens it again.
            </p>
          </>
        ) : (
          <>
            <h1 className={styles.title}>There&apos;s no workspace here yet</h1>
            <p>
              Answerkit keeps a business&apos;s questions, checks and drafts in a folder. Your coding agent makes it: open the agent in <code>{folder}</code>, and paste this, with your own site&apos;s address.
            </p>
            <pre className={styles.prompt} id="setup-prompt">
              {SETUP_PROMPT}
            </pre>
            <div className={styles.row}>
              <CopyButton target="setup-prompt" label="Copy the prompt" variant="primary" />
            </div>
            <p className={styles.small}>
              By hand instead: <code>npx answerkit init --site https://your-site.com</code>, in that folder. To look around first, <code>npx answerkit open --demo</code> opens an example.
            </p>
            <Waiting />
          </>
        )}
      </div>
    </main>
  );
}
