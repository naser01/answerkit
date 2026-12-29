import { planWords, sellsPlans } from "@/hosted/selling.ts";
import Link from "next/link";
import Notice from "@/components/portal/ui/Notice";
import ConnectCode from "@/components/portal/ConnectCode";
import Submit from "@/components/portal/ui/Submit";
import { Card, Note, PageHeader } from "@/components/portal/ui/parts";
import { TRIAL } from "@/hosted/plans.ts";
import { WELCOME_STEPS, type SetupScreen, type WelcomeStep } from "@/hosted/signup.ts";
import { startFromKitAction } from "@/lib/server/bridge-actions";
import { saveWelcomeAction } from "@/lib/server/welcome-actions";
import AuditProgress from "./AuditProgress";
import { ChipsField, RowsField } from "./ListField";
import styles from "./settings.module.css";

/* ---------------------------------------------------------------
   Getting started (/portal/<brand>/welcome): four steps
   with a progress line, each saved whenever it's left, so nothing is
   lost. Your business; the questions buyers ask AI; competitors; what
   only you know. "What you sell" and three facts are needed before the
   trial starts (decision 11).

   Beside them, the site's first audit runs from the moment the email
   is confirmed (decision 10): "We've read 86 pages of your site.
   Readiness 92." Start my free trial then shows the first run's live
   list on Home. Someone who already uses the kit can bring its
   workspace from the first step instead.
   --------------------------------------------------------------- */

const KIT_NOTE =
  "If you run the free Answerkit kit, send us its workspace instead of starting from this draft: its questions, facts, checks and drafts come with it, and we pick up where the kit left off. Your keys stay on your computer.";

const hostOf = (site: string) => site.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") || "your site";

function StepBody({ data, step }: { data: SetupScreen; step: WelcomeStep }) {
  const { profile, answers } = data;
  if (step === 1) {
    const drafting = !data.questions.length && !profile.summary;
    return (
      <>
        {drafting && <Note>We&apos;re drafting these from {hostOf(profile.site)}: they appear here in a minute. Or write your own.</Note>}
        <label className={styles.field}>
          What you sell
          <input name="summary" defaultValue={profile.summary} maxLength={300} required className={styles.input} placeholder="Bookkeeping for online shops" />
          <span className={styles.fieldNote}>One line. It&apos;s how we describe you, and it counts as a fact about your business.</span>
        </label>
        <label className={styles.field}>
          Who buys it
          <input name="audience" defaultValue={profile.audience} maxLength={300} className={styles.input} placeholder="Owners of small online shops in the UK" />
        </label>
      </>
    );
  }
  if (step === 2) {
    return (
      <>
        <p className={styles.fieldNote}>
          Written the way a buyer would ask ChatGPT. Each check asks the first {data.maxQuestions}: we see whether AI names you for each, and write the pages that answer them. At least 3.
        </p>
        <RowsField name="question" initial={data.questions} blank={data.questions.length >= data.maxQuestions ? 1 : Math.min(3, data.maxQuestions - data.questions.length)} label="Question" placeholder="What's the best bookkeeping service for Shopify stores?" />
      </>
    );
  }
  if (step === 3) {
    return (
      <>
        <p className={styles.fieldNote}>The brands buyers weigh you against. Each check counts who AI recommends: you or them. Up to 10.</p>
        <ChipsField name="competitor" initial={data.competitors} label="Competitor" placeholder="A competitor's name" />
      </>
    );
  }
  const short = Math.max(0, data.facts.needed - data.facts.sourced);
  return (
    <>
      <p className={styles.fieldNote}>
        Articles only state what is on your site or written here. Those that compare you with others need at least {data.facts.needed} facts about your business: {short ? `we have ${data.facts.sourced}, so answer at least ${short} more` : "we have them, so these are a bonus"}.
      </p>
      <label className={styles.field}>
        Your prices or plans, as you&apos;d state them
        <textarea name="prices" defaultValue={answers.prices} rows={2} maxLength={400} className={styles.textarea} placeholder="From $49 a month; no setup fee" />
      </label>
      <label className={styles.field}>
        Why customers choose you over the others
        <textarea name="why" defaultValue={answers.why} rows={2} maxLength={400} className={styles.textarea} />
      </label>
      <label className={styles.field}>
        Anything we must never claim
        <textarea name="never" defaultValue={answers.never.join("\n")} rows={3} className={styles.textarea} placeholder="The cheapest" />
        <span className={styles.fieldNote}>One per line. Our editor stops any draft that says it.</span>
      </label>
    </>
  );
}

function WhatHappens({ trial }: { trial: SetupScreen["trial"] }) {
  return (
    <ol className={styles.next}>
      <li>
        <b>Now</b>
        <span>We read your site and score how well AI can read it.</span>
      </li>
      <li>
        <b>On start</b>
        <span>{trial ? "We ask ChatGPT and Google your questions and see who they recommend." : `We ask the assistants ${planWords().on} your questions and see who they recommend.`}</span>
      </li>
      <li>
        <b>~10 min</b>
        <span>Your first article, researched, written and checked, waiting for your review.</span>
      </li>
      {trial && (
        <li>
          <b>{TRIAL.days} days</b>
          <span>{trial.articles} articles, free. No card needed.</span>
        </li>
      )}
    </ol>
  );
}

function FromKit({ data, notice, preview }: { data: SetupScreen; notice?: string | string[]; preview: boolean }) {
  const kit = data.fromKit!;
  const counts: [number, string, string][] = [
    [kit.checks, "check", "checks"],
    [kit.questions, "question", "questions"],
    [kit.competitors, "competitor", "competitors"],
    [kit.pieces, "piece in the plan", "pieces in the plan"],
    [kit.written, "draft", "drafts"],
  ];
  return (
    <>
      <PageHeader eyebrow="Getting started" title="Your Answerkit workspace is here" meta="Start your trial and we pick up where the kit left off, with our keys: you don't need any." />
      <Notice text={notice} />
      <div className={styles.grid}>
        <Card title="What came with it">
          <ul className={styles.list}>
            {counts.map(([n, one, many]) => (
              <li key={one} className={styles.item}>
                <span className={styles.itemTitle}>
                  {n.toLocaleString("en")} {n === 1 ? one : many}
                </span>
              </li>
            ))}
          </ul>
          {kit.questions > data.maxQuestions && <Note>{sellsPlans() ? `Each check on your plan asks the first ${data.maxQuestions} questions; the others are kept for a bigger plan.` : `Each check asks the first ${data.maxQuestions} questions; the others are kept.`}</Note>}
          {data.trial && <Note>The trial writes {data.trial.articles} new articles; the drafts you brought don&apos;t count towards them.</Note>}
        </Card>
        {!preview && (
          <form action={startFromKitAction} className={styles.actions}>
            <input type="hidden" name="slug" value={data.org.slug} />
            <Submit pending="Starting…">{data.trial ? "Start my free trial" : "Start"}</Submit>
          </form>
        )}
        {data.canConnect && !preview && (
          <Card title="Sent the wrong one?">
            <Note>Send it again from the right folder: the new one replaces this one.</Note>
            <ConnectCode slug={data.org.slug} />
          </Card>
        )}
      </div>
    </>
  );
}

export default function WelcomeView({ data, step, notice, reading = false, preview = false }: { data: SetupScreen; step: WelcomeStep; notice?: string | string[]; reading?: boolean; preview?: boolean }) {
  if (data.fromKit && !data.setupDone) return <FromKit data={data} notice={notice} preview={preview} />;
  const { org, profile } = data;
  const done: Record<WelcomeStep, boolean> = { 1: Boolean(profile.summary), 2: data.questions.length >= 3, 3: data.competitors.length > 0, 4: data.facts.sourced >= data.facts.needed };
  const drafting = !data.questions.length && !profile.summary;
  return (
    <>
      <PageHeader eyebrow="Getting started · about five minutes" title={`Set up ${org.name}`} meta="Each step saves as you go: leave and come back any time." />
      <Notice text={notice} />
      <div className={styles.welcome}>
        <div className={styles.grid} style={{ maxWidth: "none" }}>
          <form action={saveWelcomeAction} className={styles.form}>
            <input type="hidden" name="slug" value={org.slug} />
            <input type="hidden" name="step" value={step} />
            <input type="hidden" name="trial" value={data.trial ? "yes" : "no"} />
            <ol className={styles.steps} aria-label="Steps">
              {WELCOME_STEPS.map((title, index) => {
                const n = (index + 1) as WelcomeStep;
                return (
                  <li key={title}>
                    <button
                      type="submit"
                      name="goto"
                      value={n}
                      formNoValidate
                      disabled={preview}
                      className={`${styles.step} ${n === step ? styles.stepNow : done[n] ? styles.stepDone : ""}`}
                      aria-current={n === step ? "step" : undefined}
                    >
                      <b>Step {n}</b>
                      <span>{title}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
            <Card title={WELCOME_STEPS[step - 1]}>
              <div className={styles.form}>
                <StepBody data={data} step={step} />
              </div>
            </Card>
            {!preview && (
              <div className={`${styles.actions} ${styles.spread}`}>
                <span>
                  {step > 1 && (
                    <Submit variant="quiet" name="goto" value={String(step - 1)} pending="Saving…">
                      ← Back
                    </Submit>
                  )}
                </span>
                <span className={styles.actions}>
                  {step < 4 ? (
                    <Submit name="goto" value={String(step + 1)} pending="Saving…">
                      Next: {WELCOME_STEPS[step as 1 | 2 | 3]}
                    </Submit>
                  ) : (
                    <>
                      <Submit variant="secondary" name="goto" value="4" pending="Saving…">
                        Save for now
                      </Submit>
                      <Submit name="goto" value="start" pending="Starting…">
                        {data.trial ? "Start my free trial" : "Finish setup"}
                      </Submit>
                    </>
                  )}
                </span>
              </div>
            )}
          </form>
          {step === 1 && data.canConnect && !preview && (
            <details className={styles.more}>
              <summary>Already use Answerkit? Bring my Answerkit workspace</summary>
              <div className={styles.moreBody}>
                <p className={styles.fieldNote}>{KIT_NOTE}</p>
                <ConnectCode slug={org.slug} />
              </div>
            </details>
          )}
        </div>
        <aside className={styles.aside}>
          <Card title="Your site">
            {preview ? (
              <Note>{data.audit ? `We've read ${data.audit.pages} pages of ${hostOf(profile.site)}. Readiness ${data.audit.score}.` : `Reading ${hostOf(profile.site)} while you answer.`}</Note>
            ) : (
              <AuditProgress
                slug={org.slug}
                step={step}
                initial={data.firstAudit ? { state: data.firstAudit.state, pages: data.firstAudit.pages, score: data.firstAudit.score ?? null } : null}
                existing={data.audit}
                reading={reading}
                drafting={drafting}
                site={profile.site}
              />
            )}
          </Card>
          <Card title="What happens next">
            <WhatHappens trial={data.trial} />
          </Card>
          {data.connected.length === 0 && (
            <Note>
              Your website can be connected later, in <Link href={`/portal/${org.slug}/settings/website`}>Settings → Website</Link>: until then every draft downloads as a Word document.
            </Note>
          )}
        </aside>
      </div>
    </>
  );
}
