import { planWords } from "@/hosted/selling.ts";
import Link from "next/link";
import Notice from "@/components/portal/ui/Notice";
import Submit from "@/components/portal/ui/Submit";
import { Banner, ButtonLink, Card, Note, PageHeader, Pill } from "@/components/portal/ui/parts";
import type { BrandFact, BrandScreen } from "@/hosted/brand-settings.ts";
import { COUNTRIES, LANGUAGES, placeWords } from "@/hosted/places.ts";
import {
  addBrandCompetitorAction,
  addBrandQuestionAction,
  addFactAction,
  changeFactAction,
  pauseBrandQuestionAction,
  removeBrandCompetitorAction,
  removeFactAction,
  resumeBrandQuestionAction,
  rewordBrandQuestionAction,
  saveBusinessAction,
} from "@/lib/server/settings-actions";
import styles from "./settings.module.css";

/* ---------------------------------------------------------------
   Settings → Brand: what the customer told us,
   changeable for good, in four parts: the business; the questions,
   each with its last result (add, pause, resume, reword with a
   warning); the competitors with their other spellings and sites (add,
   remove); and the facts in their sections with where each came from
   (add, correct, remove). Every form works without JavaScript and
   comes back to its part of the page; the next run uses what's saved.
   --------------------------------------------------------------- */

const plural = (count: number, word: string, many = `${word}s`) => `${count.toLocaleString("en")} ${count === 1 ? word : many}`;

function Hidden({ slug, fields = {} }: { slug: string; fields?: Record<string, string> }) {
  return (
    <>
      <input type="hidden" name="slug" value={slug} />
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
    </>
  );
}

function resultWords(result: { n: number; of: number } | null) {
  if (!result || !result.of) return "Not checked yet";
  return result.n ? `Named in ${result.n} of ${result.of} answers` : `Not named in ${plural(result.of, "answer")}`;
}

function Questions({ data, preview }: { data: BrandScreen; preview: boolean }) {
  const slug = data.org.slug;
  const active = data.questions.filter((question) => !question.paused).length;
  const room = data.questionsHere === null || active < data.questionsHere;
  const across = data.sites > 1 ? ` across your ${data.sites} sites` : "";
  return (
    <Card id="questions" title="Questions" action={<span className={styles.muted}>{data.questionLimit === null ? plural(active, "question") : `${data.asked} of ${data.questionLimit} asked${across}`}</span>}>
      <div className={styles.form}>
        {!preview && (
          <form action={addBrandQuestionAction} className={data.places > 1 ? styles.form : styles.inline}>
            <Hidden slug={slug} />
            <label className={styles.field}>
              A question your buyers ask AI
              <input name="text" required minLength={8} maxLength={300} className={styles.input} placeholder="What's the best bookkeeping service for Shopify stores?" disabled={!room} />
            </label>
            {data.places > 1 && (
              <div className={styles.two}>
                <label className={styles.field}>
                  Asked from
                  <select name="country" className={styles.select} defaultValue="" disabled={!room}>
                    <option value="">Your usual country</option>
                    {COUNTRIES.map((country) => (
                      <option key={country.code} value={country.code}>
                        {country.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={styles.field}>
                  Asked in
                  <select name="language" className={styles.select} defaultValue="" disabled={!room}>
                    <option value="">Your usual language</option>
                    {LANGUAGES.map((language) => (
                      <option key={language.code} value={language.code}>
                        {language.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
            {data.places > 1 && <p className={styles.fieldNote}>{Number.isFinite(data.places) && `Your plan covers ${data.places} countries and languages, your usual one included. `}Write the question in the language it&apos;s asked in.</p>}
            <div>
              <Submit pending="Adding…" disabled={!room}>
                Add
              </Submit>
            </div>
          </form>
        )}
        {!room && <Note>All {data.questionLimit} questions {planWords().on} are asked{across}. Pause one to add another, or {planWords().more("asks")}.</Note>}
        {data.questions.length === 0 ? (
          <Note>No questions yet.</Note>
        ) : (
          <ul className={styles.list}>
            {data.questions.map((question) => (
              <li key={question.id} className={`${styles.item} ${question.paused ? styles.paused : ""}`}>
                <div className={styles.itemMain}>
                  <Link href={`/portal/${slug}/visibility/questions/${question.address}`} className={styles.itemTitle}>
                    {question.text}
                  </Link>
                  <span className={styles.itemMeta}>
                    {question.paused ? <Pill>Paused</Pill> : <span className={styles.tally}>{resultWords(question.result)}</span>}
                    {placeWords(question) && <span>{placeWords(question)}</span>}
                    {question.topic && <span>{question.topic}</span>}
                  </span>
                </div>
                {!preview && (
                  <div className={styles.itemEnd}>
                    {question.paused ? (
                      <form action={resumeBrandQuestionAction}>
                        <Hidden slug={slug} fields={{ id: question.id }} />
                        <Submit variant="secondary" size="sm" pending="Resuming…" disabled={!room}>
                          Resume
                        </Submit>
                      </form>
                    ) : (
                      <form action={pauseBrandQuestionAction}>
                        <Hidden slug={slug} fields={{ id: question.id }} />
                        <Submit variant="quiet" size="sm" pending="Pausing…">
                          Pause
                        </Submit>
                      </form>
                    )}
                  </div>
                )}
                {!preview && (
                  <details className={styles.more}>
                    <summary>Reword</summary>
                    <form action={rewordBrandQuestionAction} className={styles.moreBody}>
                      <Hidden slug={slug} fields={{ id: question.id }} />
                      <label className={styles.field}>
                        New wording
                        <input name="wording" defaultValue={question.text} required minLength={8} maxLength={300} className={styles.input} />
                      </label>
                      <p className={styles.warn}>It stays the same question and keeps its history, with the change marked. AI may answer the new words differently, so its result starts again from the next check; the two are never compared.</p>
                      <div>
                        <Submit size="sm" pending="Saving…">
                          Save the new wording
                        </Submit>
                      </div>
                    </form>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

function Competitors({ data, preview }: { data: BrandScreen; preview: boolean }) {
  const slug = data.org.slug;
  const room = data.competitorLimit === null || data.competitors.length < data.competitorLimit;
  return (
    <Card id="competitors" title="Competitors" action={<span className={styles.muted}>{data.competitorLimit === null ? plural(data.competitors.length, "brand") : `${data.competitors.length} of ${data.competitorLimit}`} tracked</span>}>
      <div className={styles.form}>
        {!preview && (
          <form action={addBrandCompetitorAction} className={styles.inline}>
            <Hidden slug={slug} />
            <label className={styles.field}>
              Name
              <input name="name" required maxLength={80} className={styles.input} placeholder="A competitor's name" disabled={!room} />
            </label>
            <label className={styles.field}>
              Other spellings (optional)
              <input name="aliases" maxLength={600} className={styles.input} placeholder="Separated by commas" disabled={!room} />
            </label>
            <Submit pending="Adding…" disabled={!room}>
              Track
            </Submit>
          </form>
        )}
        {!room && !preview && <Note>Your plan tracks {data.competitorLimit} competitors for each site. Remove one to track another, or move to a plan that tracks more.</Note>}
        {data.competitors.length === 0 ? (
          <Note>No competitors tracked yet. Each check counts who AI recommends: you or them.</Note>
        ) : (
          <ul className={styles.list}>
            {data.competitors.map((competitor) => (
              <li key={competitor.name} className={styles.item}>
                <div className={styles.itemMain}>
                  <span className={styles.itemTitle}>{competitor.name}</span>
                  <span className={styles.itemMeta}>
                    {competitor.aliases.length > 0 && <span>Also {competitor.aliases.join(", ")}</span>}
                    {competitor.domains.length > 0 && <span>{competitor.domains.join(", ")}</span>}
                    {competitor.source && <span>{competitor.source}</span>}
                  </span>
                </div>
                {!preview && (
                  <div className={styles.itemEnd}>
                    <form action={removeBrandCompetitorAction}>
                      <Hidden slug={slug} fields={{ name: competitor.name }} />
                      <Submit variant="quiet" size="sm" pending="Removing…">
                        Remove
                      </Submit>
                    </form>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

const STATUS_WORDS: Record<BrandFact["status"], string | null> = {
  sourced: null,
  unknown: "Not known yet",
  "to-confirm": "To confirm",
  unsourced: "No source",
  "never-claim": "Never claim",
};

function FactRow({ fact, slug, preview }: { fact: BrandFact; slug: string; preview: boolean }) {
  const status = STATUS_WORDS[fact.status];
  return (
    <li className={styles.item}>
      <div className={styles.itemMain}>
        <span className={styles.itemTitle}>{fact.text}</span>
        <span className={styles.itemMeta}>
          {status && <Pill tone={fact.status === "unsourced" ? "amber" : fact.status === "never-claim" ? "red" : "neutral"}>{status}</Pill>}
          {fact.source && <span>Source: {fact.source}</span>}
        </span>
      </div>
      {!preview && (
        <div className={styles.itemEnd}>
          <form action={removeFactAction}>
            <Hidden slug={slug} fields={{ fact: fact.key }} />
            <Submit variant="quiet" size="sm" pending="Removing…">
              Remove
            </Submit>
          </form>
        </div>
      )}
      {!preview && (
        <details className={styles.more}>
          <summary>Correct</summary>
          <form action={changeFactAction} className={styles.moreBody}>
            <Hidden slug={slug} fields={{ fact: fact.key }} />
            <label className={styles.field}>
              The fact
              <textarea name="text" defaultValue={fact.text} required maxLength={500} rows={2} className={styles.textarea} />
            </label>
            {fact.status !== "never-claim" && (
              <label className={styles.field}>
                Where it comes from
                <input name="source" defaultValue={fact.source ?? ""} maxLength={200} className={styles.input} placeholder="A page on your site, a document, or you" />
                <span className={styles.fieldNote}>Left empty, it&apos;s you, today.</span>
              </label>
            )}
            <div>
              <Submit size="sm" pending="Saving…">
                Save
              </Submit>
            </div>
          </form>
        </details>
      )}
    </li>
  );
}

function Facts({ data, preview }: { data: BrandScreen; preview: boolean }) {
  const slug = data.org.slug;
  const short = Math.max(0, data.needed - data.sourced);
  return (
    <Card id="facts" title="Facts" action={<span className={styles.muted}>{plural(data.sourced, "fact")} with a source</span>}>
      <div className={styles.form}>
        <p className={styles.fieldNote}>
          Articles only state what is on your site or written here, and our editor stops any draft that says what&apos;s under Never claim.
          {short > 0 && ` Articles that compare you with others need ${data.needed} facts about your business: add ${short} more.`}
        </p>
        {data.facts
          .filter((section) => section.facts.length > 0)
          .map((section) => (
            <div key={section.name}>
              <h3 className={styles.sectionHead}>{section.name}</h3>
              <ul className={styles.list}>
                {section.facts.map((fact) => (
                  <FactRow key={fact.key} fact={fact} slug={slug} preview={preview} />
                ))}
              </ul>
            </div>
          ))}
        {data.facts.every((section) => section.facts.length === 0) && <Note>No facts yet.</Note>}
        {!preview && (
          <details className={styles.more} open={data.sourced < data.needed}>
            <summary>Add a fact</summary>
            <form action={addFactAction} className={styles.moreBody}>
              <Hidden slug={slug} />
              <label className={styles.field}>
                Where it goes
                <select name="section" className={styles.select} defaultValue={data.facts[0]?.name}>
                  {data.facts.map((section) => (
                    <option key={section.name} value={section.name}>
                      {section.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className={styles.field}>
                The fact
                <textarea name="text" required maxLength={500} rows={2} className={styles.textarea} placeholder="Every plan includes a named bookkeeper" />
              </label>
              <label className={styles.field}>
                Where it comes from (optional)
                <input name="source" maxLength={200} className={styles.input} placeholder="A page on your site, a document, or you" />
                <span className={styles.fieldNote}>Left empty, it&apos;s you, today. Under Never claim, no source is needed.</span>
              </label>
              <div>
                <Submit size="sm" pending="Adding…">
                  Add the fact
                </Submit>
              </div>
            </form>
          </details>
        )}
      </div>
    </Card>
  );
}

export default function BrandView({ data, notice, preview = false }: { data: BrandScreen; notice?: string | string[]; preview?: boolean }) {
  const { org, business } = data;
  return (
    <>
      <PageHeader eyebrow="Settings" title="Brand" meta={org.plan === "local" ? "What the kit works from: this workspace's own files" : "What we work from. The next run uses what you save here."} />
      <Notice text={notice} />
      {!data.setupDone && org.plan === "trial" && (
        <Banner tone="blue" action={<ButtonLink href={`/portal/${org.slug}/welcome`} size="sm">Getting started</ButtonLink>}>
          Your trial starts when the welcome steps are done.
        </Banner>
      )}
      <div className={styles.wide}>
        <Card id="business" title="Your business">
          <form action={saveBusinessAction} className={styles.form}>
            <Hidden slug={org.slug} />
            <div className={styles.two}>
              <label className={styles.field}>
                What you sell
                <input name="summary" defaultValue={business.summary} maxLength={300} className={styles.input} disabled={preview} />
              </label>
              <label className={styles.field}>
                Who buys it
                <input name="audience" defaultValue={business.audience} maxLength={300} className={styles.input} disabled={preview} />
              </label>
            </div>
            <div className={`${styles.actions} ${styles.spread}`}>
              <span className={styles.muted}>
                {business.name}
                {business.site ? ` · ${business.site.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}` : ""}
              </span>
              {!preview && <Submit pending="Saving…">Save</Submit>}
            </div>
          </form>
        </Card>
        <Questions data={data} preview={preview} />
        <Competitors data={data} preview={preview} />
        <Facts data={data} preview={preview} />
      </div>
    </>
  );
}
