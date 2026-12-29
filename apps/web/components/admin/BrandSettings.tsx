import { instance } from "@/instance.config";
import Link from "next/link";
import { Card } from "@/components/portal/ui/parts";
import type { BrandSettings } from "@/hosted/portal-data.ts";
import { INTENTS } from "@answerkit/core";
import { estimateCheck, PICKABLE_ASSISTANTS } from "@/hosted/plans.ts";
import {
  addArticleAction,
  addCompetitorAction,
  addQuestionAction,
  draftQuestionsAction,
  removeCompetitorAction,
  runCheckNowAction,
  saveConnectionAction,
  saveScheduleAction,
  setArticleStatusAction,
  setQuestionActiveAction,
  syncNowAction,
  updateBrandAction,
} from "@/lib/server/brand-actions";
import { handOverAction } from "@/lib/server/bridge-actions";
import styles from "./staff.module.css";
import SubmitButton from "./SubmitButton";

const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function Locked({ who }: { who: string }) {
  return <p className={styles.muted}>Only {who} can change this.</p>;
}

/**
 * One brand's settings: tracked questions, competitors, articles and the
 * Google connection. In the development preview every control is shown
 * but disabled (`preview`), since saving needs a signed-in user.
 */
export default function BrandSettingsView({
  settings,
  robotEmail,
  portalBase,
  adminBase,
  strategists = null,
  preview = false,
}: {
  settings: BrandSettings;
  robotEmail: string | null;
  portalBase: string;
  adminBase: string;
  /** The agency's strategists: given only to the owner, who alone hands a brand over to Managed. */
  strategists?: { id: string; email: string }[] | null;
  preview?: boolean;
}) {
  const { org, questions, brands, articles, connection } = settings;
  const manage = settings.canManage && !preview;
  const write = settings.canWrite && !preview;
  const activeQuestions = questions.filter((question) => question.active);
  const running = settings.checks.some((check) => check.status === "queued" || check.status === "running");
  const estimate = estimateCheck(settings.schedule.surfaces, activeQuestions.length, settings.schedule.samples);
  const slug = <input type="hidden" name="slug" value={org.slug} />;

  return (
    <>
      <div className={styles.headerMeta}>
        <Link href={`${portalBase}/${org.slug}`}>Open {org.name}&apos;s dashboard</Link>
        <Link href={`${adminBase}/mentions?brand=${org.slug}`}>Question mentions</Link>
        {preview && <span>Preview: saving is off without signing in.</span>}
      </div>

      {/* Questions */}
      <Card id="questions" title="Questions we track">
        <p className={styles.muted}>
          {activeQuestions.length} active. Checks ask the active ones. Paused questions keep their past answers. Reword one in the brand&apos;s own Settings, so it keeps its history.
        </p>
        <ul className={styles.settingsList}>
          {questions.map((question) => (
            <li key={question.id} className={question.active ? undefined : styles.paused}>
              <span className={styles.settingsMain}>
                <span className={styles.settingsTitle}>{question.text}</span>
                <span className={styles.muted}>
                  {question.intent ?? "no intent"} · {question.answers} answer{question.answers === 1 ? "" : "s"} so far{question.active ? "" : " · paused"}
                </span>
              </span>
              {manage && (
                <form action={setQuestionActiveAction}>
                  {slug}
                  <input type="hidden" name="id" value={question.id} />
                  <input type="hidden" name="active" value={String(!question.active)} />
                  <SubmitButton variant="quiet" pending="…">
                    {question.active ? "Pause" : "Resume"}
                  </SubmitButton>
                </form>
              )}
            </li>
          ))}
        </ul>
        {manage ? (
          <form action={addQuestionAction} className={styles.addForm}>
            {slug}
            <label className={styles.field}>
              New question, as a buyer would ask it
              <input name="text" className={styles.input} required minLength={10} maxLength={300} placeholder="Which … should I hire for …?" />
            </label>
            <label className={styles.field}>
              Intent
              <select name="intent" className={styles.input} defaultValue="recommendation">
                {INTENTS.map((intent) => (
                  <option key={intent} value={intent}>
                    {intent}
                  </option>
                ))}
              </select>
            </label>
            <SubmitButton pending="Adding…">Add question</SubmitButton>
          </form>
        ) : (
          <Locked who="owners and the brand's strategist" />
        )}
        {manage && !activeQuestions.length && org.website && (
          <form action={draftQuestionsAction} className={styles.inlineForm}>
            {slug}
            <p className={styles.muted}>No questions yet. Draft ten from {org.website.replace(/^https?:\/\/(www\.)?/, "")} (about $0.001), then review them.</p>
            <SubmitButton variant="secondary" pending="Reading the website…">
              Draft questions from the website
            </SubmitButton>
          </form>
        )}
      </Card>

      {/* AI checks */}
      <Card id="checks" title="AI visibility checks">
        <p className={styles.muted}>
          A check asks every active question on the chosen assistants and records who gets named and which pages are cited; the
          suggestion queue refreshes afterwards. This month: <strong>${settings.monthSpend.toFixed(2)}</strong> of the $
          {settings.schedule.budget.toFixed(2)} cap.
        </p>
        {settings.checks.length > 0 && (
          <ul className={styles.compact}>
            {settings.checks.map((check) => (
              <li key={check.id}>
                <strong>{check.label}</strong> · {shortDate.format(new Date(check.startedAt))} · {check.status === "running" || check.status === "queued" ? "in progress" : check.status} ·{" "}
                {check.ok}/{check.total} answers · ${check.cost.toFixed(2)}
              </li>
            ))}
          </ul>
        )}
        {manage && (
          <form action={runCheckNowAction} className={styles.inlineForm}>
            {slug}
            <p className={styles.muted}>
              {running
                ? "A check is in progress. Reload to follow it."
                : activeQuestions.length
                  ? `Run one now with the settings below: ${activeQuestions.length} questions, at most about $${estimate.toFixed(2)}.`
                  : "Add questions before running a check."}
            </p>
            <SubmitButton variant="secondary" pending="Starting…" disabled={running || !activeQuestions.length}>
              Run a check now
            </SubmitButton>
          </form>
        )}
        <form action={saveScheduleAction} className={styles.addForm}>
          {slug}
          <label className={styles.field}>
            Schedule
            <select name="cadence" defaultValue={settings.schedule.cadence} className={styles.input} disabled={!manage}>
              <option value="off">Off</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
            </select>
          </label>
          <label className={styles.field}>
            Times each question is asked
            <select name="samples" defaultValue={String(settings.schedule.samples)} className={styles.input} disabled={!manage}>
              {[1, 2, 3, 4, 5].map((count) => (
                <option key={count} value={count}>
                  {count}
                </option>
              ))}
            </select>
          </label>
          <label className={styles.field}>
            Monthly cap (USD)
            <input name="budget" type="number" min={0} max={500} step={1} defaultValue={settings.schedule.budget} className={styles.input} disabled={!manage} />
          </label>
          <fieldset className={styles.checks}>
            <legend>Assistants</legend>
            {PICKABLE_ASSISTANTS.map((surface) => (
              <label key={surface.key}>
                <input type="checkbox" name="surface" value={surface.key} defaultChecked={settings.schedule.surfaces.includes(surface.key)} disabled={!manage} />{" "}
                {surface.assistant} <span className={styles.muted}>· {surface.label}</span>
              </label>
            ))}
            <span className={styles.muted}>Assistants through OpenRouter are skipped while that account has no credit.</span>
          </fieldset>
          {manage && <SubmitButton pending="Saving…">Save schedule</SubmitButton>}
        </form>
        {settings.schedule.nextRunAt && settings.schedule.cadence !== "off" && (
          <p className={styles.muted}>Next scheduled check: {shortDate.format(new Date(settings.schedule.nextRunAt))} (runs with the 07:00 daily job).</p>
        )}
      </Card>

      {/* Competitors */}
      <Card id="competitors" title="Brand and competitors">
        <p className={styles.muted}>
          Aliases are other names AI uses (for example a short form); domains mark which cited pages belong to whom. AI-recommended brands outside this list still appear in reports.
        </p>
        <ul className={styles.settingsList}>
          {brands.map((brand) => (
            <li key={brand.id} className={styles.brandRow}>
              <span className={styles.settingsMain}>
                <span className={styles.settingsTitle}>
                  {brand.name}
                  {brand.role === "self" && <span className={styles.youTag}>this brand</span>}
                </span>
                <span className={styles.muted}>
                  {brand.mentions} matched mention{brand.mentions === 1 ? "" : "s"}
                </span>
              </span>
              <form action={updateBrandAction} className={styles.brandForm}>
                {slug}
                <input type="hidden" name="id" value={brand.id} />
                <label className={styles.field}>
                  Aliases
                  <input name="aliases" defaultValue={brand.aliases.join(", ")} className={styles.input} disabled={!manage} placeholder="comma separated" />
                </label>
                <label className={styles.field}>
                  Domains
                  <input name="domains" defaultValue={brand.domains.join(", ")} className={styles.input} disabled={!manage} placeholder="acme.com" />
                </label>
                {manage && (
                  <SubmitButton variant="secondary" pending="Saving…">
                    Save
                  </SubmitButton>
                )}
              </form>
              {manage && brand.role === "competitor" && (
                <form action={removeCompetitorAction}>
                  {slug}
                  <input type="hidden" name="id" value={brand.id} />
                  <SubmitButton variant="quiet" pending="Removing…">
                    Stop tracking
                  </SubmitButton>
                </form>
              )}
            </li>
          ))}
        </ul>
        {manage ? (
          <form action={addCompetitorAction} className={styles.addForm}>
            {slug}
            <label className={styles.field}>
              Competitor
              <input name="name" className={styles.input} required minLength={2} maxLength={120} placeholder="Name as buyers know it" />
            </label>
            <label className={styles.field}>
              Domains
              <input name="domains" className={styles.input} placeholder="rival.com" />
            </label>
            <SubmitButton pending="Adding…">Track competitor</SubmitButton>
          </form>
        ) : (
          <Locked who="owners and the brand's strategist" />
        )}
      </Card>

      {/* Articles */}
      <Card id="articles" title="Articles">
        <p className={styles.muted}>Pages whose views, AI visits, Google clicks and AI citations the client sees in their portal.</p>
        <ul className={styles.settingsList}>
          {articles.map((article) => (
            <li key={article.id} className={article.status === "retired" ? styles.paused : undefined}>
              <span className={styles.settingsMain}>
                <span className={styles.settingsTitle}>{article.title ?? article.url}</span>
                <span className={styles.muted}>
                  {article.url.replace(/^https?:\/\/(www\.)?/, "")} · {article.questions} linked question{article.questions === 1 ? "" : "s"}
                  {article.status === "retired" ? " · retired" : ""}
                </span>
              </span>
              {write && (
                <form action={setArticleStatusAction}>
                  {slug}
                  <input type="hidden" name="id" value={article.id} />
                  <input type="hidden" name="status" value={article.status === "retired" ? "published" : "retired"} />
                  <SubmitButton variant="quiet" pending="…">
                    {article.status === "retired" ? "Track again" : "Retire"}
                  </SubmitButton>
                </form>
              )}
            </li>
          ))}
          {!articles.length && <li className={styles.muted}>No articles yet.</li>}
        </ul>
        {write ? (
          <form action={addArticleAction} className={styles.addForm}>
            {slug}
            <label className={styles.field}>
              Address
              <input name="url" type="url" className={styles.input} required placeholder="https://www.acme.com/blog/…" />
            </label>
            <label className={styles.field}>
              Title (read from the page if empty)
              <input name="title" className={styles.input} maxLength={300} />
            </label>
            <label className={styles.field}>
              Published
              <input name="published" type="date" className={styles.input} />
            </label>
            {activeQuestions.length > 0 && (
              <fieldset className={styles.checks}>
                <legend>Questions it should help win</legend>
                {activeQuestions.map((question) => (
                  <label key={question.id}>
                    <input type="checkbox" name="question" value={question.id} /> {question.text}
                  </label>
                ))}
              </fieldset>
            )}
            <SubmitButton pending="Adding…">Add article</SubmitButton>
          </form>
        ) : (
          <Locked who="staff working on this brand" />
        )}
      </Card>

      {/* Google */}
      <Card id="google" title="Google Analytics and Search Console">
        <p className={styles.muted}>
          {robotEmail ? (
            <>
              The client adds <strong>{robotEmail}</strong> as a Viewer in Google Analytics and a Restricted user in Search Console, then you enter the
              property details here. Numbers update every morning.
            </>
          ) : (
            "No Google service account is configured on the server yet."
          )}
        </p>
        <form action={saveConnectionAction} className={styles.addForm}>
          {slug}
          <label className={styles.field}>
            Analytics property ID
            <input name="ga4" defaultValue={connection?.ga4 ?? ""} className={styles.input} inputMode="numeric" disabled={!manage} placeholder="412345678" />
          </label>
          <label className={styles.field}>
            Search Console property
            <input name="gsc" defaultValue={connection?.gsc ?? ""} className={styles.input} disabled={!manage} placeholder="sc-domain:acme.com" />
          </label>
          {manage && <SubmitButton pending="Saving…">Save</SubmitButton>}
        </form>
        {connection && Object.keys(connection.lastSync).length > 0 && (
          <ul className={styles.compact}>
            {Object.entries(connection.lastSync).map(([source, info]) => (
              <li key={source}>
                {source === "ga4" ? "Analytics" : "Search Console"}: {info.status === "ok" ? "updated" : "failed"} {shortDate.format(new Date(info.at))}
                {info.error ? ` · ${info.error}` : ""}
              </li>
            ))}
          </ul>
        )}
        {manage && connection && (connection.ga4 || connection.gsc) && (
          <form action={syncNowAction} className={styles.inlineForm}>
            {slug}
            <p className={styles.muted}>Pull the last 30 days now instead of waiting for the morning run.</p>
            <SubmitButton variant="secondary" pending="Syncing…">
              Sync now
            </SubmitButton>
          </form>
        )}
        {!manage && <Locked who="owners and the brand's strategist" />}
      </Card>

      <Handover settings={settings} strategists={preview ? null : strategists} />
    </>
  );
}

const PLAN_WORDS: Record<string, string> = { trial: "the free trial", starter: "Starter", growth: "Growth", pro: "Pro" };

/** Up to Managed: who asked, and for the owner, the handover itself. */
function Handover({ settings, strategists }: { settings: BrandSettings; strategists: { id: string; email: string }[] | null }) {
  const { plan, handover } = settings;
  const hosted = plan in PLAN_WORDS;
  // Offered only where the people who run the server take brands over.
  if (!handover.managedSince && (!hosted || !instance.managed)) return null;
  const slug = <input type="hidden" name="slug" value={settings.org.slug} />;
  return (
    <Card id="handover" title="Managed">
      {handover.managedSince ? (
        <p className={styles.muted}>
          Handed over to Managed on {shortDate.format(handover.managedSince)}
          {handover.managedFrom ? `, writing as on ${PLAN_WORDS[handover.managedFrom] ?? handover.managedFrom}` : ", checks only"}. Its checks follow the schedule above.
        </p>
      ) : (
        <>
          <p className={styles.muted}>
            On {PLAN_WORDS[plan]}, run by the client.
            {handover.requestedAt ? <> They asked for Managed on <strong>{shortDate.format(handover.requestedAt)}</strong>.</> : " They haven't asked for Managed."}
          </p>
          {strategists ? (
            strategists.length ? (
              <form action={handOverAction} className={styles.addForm}>
                {slug}
                <p className={styles.muted}>
                  Assigns the strategist and makes the brand Managed. The workspace doesn&apos;t change. Writing, fixes and the audit carry on as on the plan you pick; checks
                  follow a schedule set from it, which you can change above. A Paddle plan ends at the close of the period paid for.
                </p>
                <label className={styles.field}>
                  Strategist
                  <select name="strategist" className={styles.input} required defaultValue="">
                    <option value="" disabled>
                      Pick one
                    </option>
                    {strategists.map((person) => (
                      <option key={person.id} value={person.id}>
                        {person.email}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={styles.field}>
                  Keep writing as on
                  <select name="from" className={styles.input} defaultValue={plan === "trial" ? "growth" : plan}>
                    <option value="starter">Starter</option>
                    <option value="growth">Growth</option>
                    <option value="pro">Pro</option>
                    <option value="">Nothing: checks only</option>
                  </select>
                </label>
                <SubmitButton pending="Handing over…">Hand over to Managed</SubmitButton>
              </form>
            ) : (
              <p className={styles.muted}>Add a strategist first (npm run portal:users), then hand it over here.</p>
            )
          ) : (
            <Locked who="the owner" />
          )}
        </>
      )}
    </Card>
  );
}
