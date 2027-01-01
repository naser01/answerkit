import Link from "next/link";
import type { ReactNode } from "react";
import Notice from "@/components/portal/ui/Notice";
import DraftMarkdown from "@/components/portal/DraftMarkdown";
import LiveStatus from "@/components/portal/ui/LiveStatus";
import Menu from "@/components/portal/ui/Menu";
import { Banner, ButtonLink, Card, Note, PageHeader, Pill, Tabs, buttonClass, menuItemClass } from "@/components/portal/ui/parts";
import Submit from "@/components/portal/ui/Submit";
import { isRepositoryKind, KIND_NAMES, REQUEST_NAMES, TARGET_OF, type Kind } from "@/hosted/connections.ts";
import type { PieceScreen } from "@/hosted/drafts.ts";
import {
  answerCommentAction,
  approveDraftAction,
  commentDraftAction,
  markLiveAction,
  putBackAction,
  requestChangesAction,
  restorePieceAction,
  reviseDraftAction,
  sendPieceAction,
  writeNextAction,
} from "@/lib/server/draft-actions";
import { canEdit } from "./EditView";
import { Compare, DiagnosisCard, WhatChanged } from "./Improvement";
import PageChanges, { PageStatePill } from "./PageHistory";
import { LeavePage, MoveForm, SkipInMenu, SkipReasons } from "./plan-actions";
import { StatusPill, day, onDate, plural, readable, when } from "./shared";
import styles from "./content.module.css";
import { instance } from "@/instance.config";

/* ---------------------------------------------------------------
   One draft: the moment the customer pays for. The
   article to read, a bar that stays in view with Approve and Request
   changes, and beside it why it was written, the editor's check in
   plain words, the comments, and where it goes once approved.

   An improvement of a page the site has opens on the old page beside the
   new one, with what changed and why, and what was wrong before.

   Every form works without JavaScript; with it, a revision appears by
   itself when it's done.
   --------------------------------------------------------------- */

export type DraftTab = "article" | "compare" | "changes" | "research";

function Hidden({ slug, piece }: { slug: string; piece: string }) {
  return (
    <>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="piece" value={piece} />
    </>
  );
}

const EVENT_WORDS: Record<string, string> = {
  comment: "commented",
  revise: "had it revised",
  approve: "approved it",
  dismiss: "skipped it",
  restore: "brought it back",
  publish: "sent it to the site",
  live: "recorded it as live",
  edit: "edited it",
  answer: "marked a comment answered",
  topic: "added it as an idea",
  reschedule: "chose its writing day",
};
const WHO_WORDS = { you: "You", agency: instance.name, client: "Your team", run: "The daily run" } as const;

/** What one event in the history says. */
function eventWords(event: PieceScreen["events"][number]) {
  if (event.action === "live" && event.who === "run") return "found it live";
  if (event.action === "approve" && typeof event.detail.handsOff === "number") return `approved it (hands-off: ${event.detail.handsOff} days without a comment)`;
  if (event.action === "restore" && typeof event.detail.putBack === "string") return "put the page back as it was before";
  if (event.action === "approve" && typeof event.detail.restores === "string") return "asked for the version before";
  if (event.action === "dismiss" && typeof event.detail.why === "string") return `skipped it: ${event.detail.why}`;
  if (event.action === "reschedule" && typeof event.detail.insteadOf === "string") return "chose it for the week, in place of another";
  if (event.action === "reschedule") return event.detail.unpinned ? "gave its day back to the plan" : event.detail.next ? "had it written next" : "moved it";
  return EVENT_WORDS[event.action] ?? event.action;
}

/** Who made the latest version by hand, as the history says: "you", "your team", "this server". */
function editedBy(data: PieceScreen) {
  const latest = data.versions.at(-1);
  if (!latest?.byPerson) return null;
  const event = data.events.find((item) => item.action === "edit" && item.detail.version === latest.n);
  return event?.who === "you" ? "edited by you" : event?.who === "agency" ? `edited by ${instance.name}` : event ? "edited by your team" : "edited by hand";
}

/** The sentence on the bar: where the piece stands, and what's next. */
function barText(data: PieceScreen, revising: boolean): ReactNode {
  const { piece, org, improvement } = data;
  if (revising) return <><b>Being revised now.</b> The new version appears here when it&apos;s ready, usually within a minute or two.</>;
  switch (piece.status) {
    case "review":
      return data.approvalBlocked.length ? (
        <><b>Not ready to approve:</b> {plural(data.approvalBlocked.length, "thing")} to settle first (beside the article).</>
      ) : (
        <>
          <b>Ready for you.</b> It passed the editor&apos;s check. {improvement ? "See the old page beside the new one, then approve the change, ask for more or skip it." : "Read it, then approve it or ask for changes."}
          {data.handsOffOn && <> If nobody comments, it&apos;s approved for you from {day(data.handsOffOn)}.</>}
        </>
      );
    case "writing":
      if (data.byPerson) return <><b>Your change doesn&apos;t pass the editor&apos;s check yet.</b> Fix what it found (beside the article) and save again; then it can be approved.</>;
      return data.needsFacts ? (
        <><b>Waiting for facts.</b> A page that compares needs facts about {org.name} before it can pass the editor&apos;s check.</>
      ) : (
        <><b>Still being written.</b> It comes to you for review when it passes the editor&apos;s check.</>
      );
    case "approved":
      if (improvement) return sentWords(data);
      return <><b>Approved.</b> It goes to your site as a draft; nothing goes live without you.</>;
    case "published":
      if (improvement?.putBackBy) return <><b>Live, and being put back.</b> The version before is on its way to the page.</>;
      if (improvement?.kind === "back") return <><b>Put back.</b> The page is as it was before the change.</>;
      if (improvement) return <><b>Live on your site.</b> Its questions are asked again at two, four and eight weeks to see what it changed.</>;
      return <><b>Published.</b> Its questions are asked again at two, four and eight weeks to see what it changed.</>;
    case "dismissed":
      if (piece.kind === "refresh") return <><b>Skipped{piece.skipped ? `: ${piece.skipped}` : ""}.</b> The page stays as it is unless you bring this back.</>;
      return <><b>Skipped{piece.skipped ? `: ${piece.skipped}` : ""}.</b> It won&apos;t be written unless you bring it back.</>;
    default:
      return <><b>Scheduled{piece.date ? ` for ${day(piece.date)}` : ""}.</b> Here is why it&apos;s in the plan.</>;
  }
}

/** Where an approved improvement stands. */
function sentWords(data: PieceScreen) {
  const ways = data.site.sent.map((sent) => sent.way);
  if (ways.includes("live")) return <><b>Approved and sent live.</b> The daily run looks at the page and starts its re-checks.</>;
  if (ways.includes("waiting")) return <><b>Waiting on your site.</b> The page stays as it is until you publish the change there.</>;
  if (ways.includes("document")) return <><b>Ready to put on your site.</b> The steps are under Where it goes.</>;
  return <><b>Approved.</b> It goes to your site as a change to the page, which stays as it is meanwhile.</>;
}

function Bar({ data, basePath, preview, revising, hidden }: { data: PieceScreen; basePath: string; preview: boolean; revising: boolean; hidden: boolean }) {
  const { org, rights, piece, draft, improvement } = data;
  const canPutBack = rights.approve && !preview && piece.status === "published" && Boolean(improvement?.before) && improvement?.kind !== "back" && !improvement?.putBackBy;
  const canApprove = rights.approve && !preview && piece.status === "review" && Boolean(draft) && !data.approvalBlocked.length && !revising;
  const canRequest = rights.review && !preview && !hidden && (piece.status === "review" || piece.status === "writing") && Boolean(draft) && !revising;
  const canPlan = rights.plan && !preview;
  const editable = canEdit(data) && !preview && !revising;
  const notStarted = canPlan && (piece.kind === "new_page" || Boolean(data.improves?.onPace)) && (piece.status === "planned" || piece.status === "researched");
  return (
    <div className={styles.bar}>
      <p className={styles.barText}>{barText(data, revising)}</p>
      <div className={styles.barActions}>
        {canApprove && (
          <form action={approveDraftAction}>
            <Hidden slug={org.slug} piece={piece.id} />
            <Submit pending="Approving…">Approve</Submit>
          </form>
        )}
        {canRequest && (
          <a href="#request" className={buttonClass(canApprove ? "secondary" : data.byPerson ? "secondary" : "primary")}>
            Request changes
          </a>
        )}
        {improvement && canPlan && piece.status === "review" && !revising && (
          <Menu text="Skip" label="Skip it, and say why">
            <SkipReasons slug={org.slug} piece={piece.id} back={{ from: "piece" }} />
          </Menu>
        )}
        {canPutBack && (
          <form action={putBackAction}>
            <Hidden slug={org.slug} piece={piece.id} />
            <Submit variant="secondary" pending="Putting back…">
              Put the old version back
            </Submit>
          </form>
        )}
        {editable && (
          <ButtonLink href={`${basePath}/content/${piece.id}/edit`} variant={data.byPerson && piece.status === "writing" ? "primary" : "secondary"}>
            Edit
          </ButtonLink>
        )}
        {notStarted && !org.paused && (
          <form action={writeNextAction}>
            <Hidden slug={org.slug} piece={piece.id} />
            <input type="hidden" name="from" value="piece" />
            <Submit variant="secondary" pending="Moving…">
              {piece.kind === "refresh" ? "Improve this next" : "Write this next"}
            </Submit>
          </form>
        )}
        {(draft || canPlan) && (
          <Menu label="More">
            {draft && !preview && (
              <a href={`${basePath}/content/${piece.id}/word`} className={menuItemClass}>
                Download as Word
              </a>
            )}
            <a href="#history" className={menuItemClass}>
              History
            </a>
            {notStarted && <MoveForm slug={org.slug} piece={piece.id} pinned={piece.pinned} from="piece" />}
            {canPlan && (["planned", "researched", "writing"].includes(piece.status) || (piece.status === "review" && !improvement)) && (
              <SkipInMenu slug={org.slug} piece={piece.id} back={{ from: "piece" }} />
            )}
            {canPlan && piece.kind === "refresh" && piece.page && data.history?.state !== "left-alone" && <LeavePage slug={org.slug} page={piece.page} back="week" />}
            {canPlan && piece.status === "dismissed" && (
              <form action={restorePieceAction}>
                <Hidden slug={org.slug} piece={piece.id} />
                <button type="submit" className={menuItemClass}>
                  Bring it back
                </button>
              </form>
            )}
          </Menu>
        )}
      </div>
    </div>
  );
}

function Article({ data, basePath, showing, latest }: { data: PieceScreen; basePath: string; showing: number | null; latest: number | null }) {
  const { draft, piece } = data;
  if (!draft) {
    return (
      <Card title="Not written yet">
        <p className={styles.reason}>{piece.date ? `It's planned for ${day(piece.date)}.` : "It isn't dated yet."} It&apos;s in the plan because:</p>
        <p className={styles.reason}>{readable(piece.reason)}</p>
        {data.improves?.waits && <Note>It couldn&apos;t be improved yet: {data.improves.waits}. It&apos;s tried again after a week.</Note>}
      </Card>
    );
  }
  const cover = !showing ? data.images.find((image) => image.kind === "cover") : null;
  const charts = !showing ? data.images.filter((image) => image.kind !== "cover") : [];
  return (
    <>
      {showing && showing !== latest && (
        <p className={styles.oldVersion}>
          This is v{showing}, an earlier version. <Link href={`${basePath}/content/${piece.id}`}>See the latest (v{latest}) →</Link>
        </p>
      )}
      <article className={styles.article}>
        <div className={styles.articleInner}>
          {cover && (
            // eslint-disable-next-line @next/next/no-img-element -- an SVG from the workspace, as a data URI
            <img src={cover.src} alt={cover.alt} width={cover.width} height={cover.height} className={styles.cover} />
          )}
          {draft.description && <p className={styles.lead}>{draft.description}</p>}
          <DraftMarkdown source={draft.body} />
          {charts.length > 0 && (
            <div className={styles.charts}>
              {charts.map((image, index) => (
                // eslint-disable-next-line @next/next/no-img-element -- an SVG from the workspace, as a data URI
                <img key={index} src={image.src} alt={image.alt} width={image.width} height={image.height} />
              ))}
            </div>
          )}
        </div>
      </article>
    </>
  );
}

function Changes({ data }: { data: PieceScreen }) {
  if (!data.diff) return <Note>This is the first version: nothing to compare yet.</Note>;
  return (
    <Card title={`What changed in v${data.diff.to}`}>
      <Note>
        {plural(data.diff.added, "line")} added and {plural(data.diff.removed, "line")} removed, against v{data.diff.from}.
      </Note>
      <pre className={styles.diff}>
        {data.diff.patch
          .split("\n")
          .filter((line) => !line.startsWith("+++") && !line.startsWith("---"))
          .map((line, index) => (
            <span key={index} className={line.startsWith("+") ? styles.added : line.startsWith("-") ? styles.removed : line.startsWith("@@") ? styles.hunk : undefined}>
              {line.startsWith("@@") ? "…" : line.replace(/^[+-]/, "")}
              {"\n"}
            </span>
          ))}
      </pre>
    </Card>
  );
}

function Comments({ data, preview, revising }: { data: PieceScreen; preview: boolean; revising: boolean }) {
  const { org, rights, piece, draft, comments } = data;
  const open = comments.filter((comment) => comment.open);
  const editable = !preview && (piece.status === "review" || piece.status === "writing") && Boolean(draft) && rights.review;
  if (!editable && !comments.length) return null;
  return (
    <Card id="request" title="Ask for changes">
      {comments.length > 0 && (
        <ul className={styles.comments}>
          {comments.map((comment, index) => (
            <li key={index} className={`${styles.comment} ${comment.open ? styles.commentOpen : ""}`}>
              <span className={styles.commentMeta}>
                {comment.at ? `${comment.at} UTC` : ""}
                {comment.version ? ` · on v${comment.version}` : ""}
                {comment.open ? " · open" : ""}
              </span>
              <span>{comment.text}</span>
              {comment.answer && (
                <span className={styles.answer}>
                  Answered in v{comment.answer.version}: {comment.answer.change}
                </span>
              )}
              {comment.open && editable && !revising && (
                <form action={answerCommentAction} className={styles.formRow}>
                  <Hidden slug={org.slug} piece={piece.id} />
                  <input type="hidden" name="comment" value={index + 1} />
                  <Submit variant="quiet" size="sm" pending="Marking…">
                    Mark answered
                  </Submit>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
      {editable && !revising && (
        <form action={data.reviseBlocked ? commentDraftAction : requestChangesAction} className={styles.request}>
          <Hidden slug={org.slug} piece={piece.id} />
          <label>
            <span className="sr-only">What should change</span>
            <textarea name="comment" required minLength={2} maxLength={2000} rows={4} className={styles.textarea} placeholder="Say what should change, in your own words." />
          </label>
          {data.reviseBlocked ? (
            <>
              <Note>{data.reviseBlocked}</Note>
              <div className={styles.formRow}>
                <Submit pending="Sending…">Send comment</Submit>
              </div>
            </>
          ) : (
            <>
              <div className={styles.formRow}>
                <Submit pending="Starting…">Request changes</Submit>
                <Submit variant="quiet" pending="Saving…" formAction={commentDraftAction} name="only" value="note">
                  Save as a note
                </Submit>
              </div>
              <Note>The writer answers it with a new version, usually within a minute or two. A note waits for the next writing day.</Note>
            </>
          )}
        </form>
      )}
      {editable && !revising && open.length > 0 && !data.reviseBlocked && (
        <form action={reviseDraftAction} className={styles.formRow}>
          <Hidden slug={org.slug} piece={piece.id} />
          <Note>{plural(open.length, "comment is", "comments are")} open.</Note>
          <Submit variant="secondary" size="sm" pending="Starting…">
            Revise now
          </Submit>
        </form>
      )}
    </Card>
  );
}

function EditorCheck({ data }: { data: PieceScreen }) {
  const card = data.scorecard;
  if (!card) return null;
  const total = card.checks.length;
  const issues = card.checks.filter((check) => check.status !== "pass").sort((a, b) => (a.status === b.status ? 0 : a.status === "fail" ? -1 : 1));
  return (
    <Card title="The editor's check">
      <p className={styles.score}>
        <b>
          Passed {card.counts.pass} of {total}
        </b>{" "}
        checks{card.counts.fail ? `, ${card.counts.fail} failed` : ""}. Checked {when(card.checkedAt)}.
      </p>
      {issues.length > 0 && (
        <ul className={styles.checks}>
          {issues.map((check) => (
            <li key={check.id}>
              <span className={styles.checkTitle}>
                <Pill tone={check.status === "fail" ? "red" : "amber"}>{check.status === "fail" ? "Fix" : "Look at"}</Pill>
                {check.title}
              </span>
              {check.details.length > 0 && (
                <ul className={styles.checkDetails}>
                  {check.details.slice(0, 3).map((detail, index) => (
                    <li key={index}>{detail.text.charAt(0).toUpperCase() + detail.text.slice(1)}</li>
                  ))}
                  {check.details.length > 3 && <li>and {check.details.length - 3} more</li>}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function WhereItGoes({ data, basePath, preview }: { data: PieceScreen; basePath: string; preview: boolean }) {
  const { org, rights, piece, draft, site, improvement } = data;
  if (!draft || piece.status === "dismissed") return null;
  const approved = piece.status === "approved" || piece.status === "published";
  const canSend = rights.plan && !preview && approved;
  const sendable = (site.connected as Kind[])
    .filter((kind) => !isRepositoryKind(kind) || !site.sent.some((sent) => sent.target === "repo" && sent.way !== "document"))
    // Live, a post isn't sent again: it would go back to being a draft on the site.
    .filter((kind) => !site.live || !site.sent.some((sent) => sent.target === TARGET_OF[kind]));
  return (
    <Card id="site" title="Where it goes">
      <ol className={styles.steps}>
        <li className={styles.step}>
          <span className={`${styles.stepDot} ${approved ? styles.stepDone : ""}`} aria-hidden="true" />
          <span>{approved ? "Approved" : improvement ? "Approve it, and it goes to your site as a change to the page. The page stays published." : "Approve it, and it goes to your site as a draft."}</span>
        </li>
        <li className={styles.step}>
          <span className={`${styles.stepDot} ${site.sent.length || (site.api && approved) ? styles.stepDone : ""}`} aria-hidden="true" />
          <span>
            {site.sent.length ? (
              site.sent.map((sent) => (
                <span key={sent.target} style={{ display: "block" }}>
                  {sent.way === "document" ? "Made into" : "Sent as"} {sent.what}, {when(sent.at)}.{" "}
                  {sent.link && (
                    <a href={sent.link} target="_blank" rel="noreferrer noopener">
                      Open it →
                    </a>
                  )}
                  {sent.reason && <span className={styles.stepNote} style={{ display: "block" }}>Your site couldn&apos;t be given it. {sent.reason}</span>}
                  {sent.steps.length > 0 && !site.live && (
                    <span className={styles.stepNote} style={{ display: "block" }} role="list">
                      {sent.steps.map((step, index) => (
                        <span key={step} role="listitem" style={{ display: "block", marginTop: "0.3rem" }}>
                          {index + 1}. {step}
                        </span>
                      ))}
                    </span>
                  )}
                  {sent.notes.map((note) => (
                    <span key={note} className={styles.stepNote} style={{ display: "block" }}>
                      {note}
                    </span>
                  ))}
                </span>
              ))
            ) : site.api ? (
              approved ? "Your site's own code reads it from the API; it appears when your site is built again." : "Your site's own code reads it from the API once it's approved."
            ) : site.connected.length ? (
              improvement
                ? approved ? "Ready to send to your site." : "Sent to your site once approved."
                : approved ? "Ready to send to your site as a draft." : "Sent to your site as a draft once approved."
            ) : improvement ? (
              <>
                No website connected, so it&apos;s put on the page by hand.
                {approved && (
                  <span className={styles.stepNote} style={{ display: "block" }} role="list">
                    {improvement.steps.map((step, index) => (
                      <span key={step} role="listitem" style={{ display: "block", marginTop: "0.3rem" }}>
                        {index + 1}. {step}
                      </span>
                    ))}
                  </span>
                )}{" "}
                {rights.plan && <Link href={`${basePath}/settings/website`}>Connect your website</Link>}
              </>
            ) : (
              <>
                No website connected: it downloads as a Word document.{" "}
                {rights.plan && <Link href={`${basePath}/settings/website`}>Connect your website</Link>}
              </>
            )}
            {canSend && sendable.length > 0 && (
              <span className={styles.formRow} style={{ marginTop: "0.5rem" }}>
                {sendable.map((kind) => {
                  const again = site.sent.some((sent) => sent.target === TARGET_OF[kind]);
                  return (
                    <form key={kind} action={sendPieceAction}>
                      <Hidden slug={org.slug} piece={piece.id} />
                      <input type="hidden" name="to" value={kind} />
                      <Submit variant={again ? "secondary" : "primary"} size="sm" pending="Sending…">
                        {again ? `Send to ${KIND_NAMES[kind]} again` : isRepositoryKind(kind) ? `Open a ${REQUEST_NAMES[kind]} on ${KIND_NAMES[kind]}` : `Send to ${KIND_NAMES[kind]}`}
                      </Submit>
                    </form>
                  );
                })}
              </span>
            )}
          </span>
        </li>
        <li className={styles.step}>
          <span className={`${styles.stepDot} ${site.live ? styles.stepDone : ""}`} aria-hidden="true" />
          <span>
            {site.live ? (
              <>
                Live at{" "}
                <a href={site.live.url} target="_blank" rel="noreferrer noopener">
                  {site.live.url.replace(/^https?:\/\//, "")}
                </a>{" "}
                since {onDate(site.live.date)}.
                {site.live.rechecks.length > 0 && (
                  <span className={styles.stepNote} style={{ display: "block" }}>
                    Asked again at {site.live.rechecks.map((recheck) => `${recheck.weeks} weeks (${onDate(recheck.due)}${recheck.done ? ", done" : ""})`).join(", ")}.
                  </span>
                )}
                {site.live.unreadable && <span className={`${styles.stepNote} ${styles.warn}`} style={{ display: "block" }}>{site.live.unreadable}</span>}
              </>
            ) : site.waiting ? (
              <>
                Not live yet. {site.waiting.note} <span className={styles.stepNote}>(Looked {when(site.waiting.at)}.)</span>
              </>
            ) : (
              improvement ? "Live once the page shows it: the daily run looks at the page." : "Live once you publish it on your site: the daily run finds its page."
            )}
            {rights.plan && !preview && approved && !site.live && (
              <form action={markLiveAction} className={styles.request} style={{ marginTop: "0.6rem" }}>
                <Hidden slug={org.slug} piece={piece.id} />
                <label className={styles.stepNote}>
                  Already live? Its address
                  <input name="url" type="url" required maxLength={2000} className={styles.input} defaultValue={improvement?.page ?? site.api?.url ?? undefined} placeholder="https://example.com/blog/your-article" />
                </label>
                <div className={styles.formRow}>
                  <Submit variant="secondary" size="sm" pending="Checking the page…">
                    Check and record it
                  </Submit>
                </div>
              </form>
            )}
          </span>
        </li>
      </ol>
      {!preview && (
        <Note>
          <a href={`${basePath}/content/${piece.id}/word`} className={styles.link}>
            Download it as a Word document
          </a>
        </Note>
      )}
    </Card>
  );
}

function History({ data }: { data: PieceScreen }) {
  if (!data.events.length && data.versions.length < 2) return null;
  return (
    <Card id="history">
      <details className={styles.history}>
        <summary className={styles.cardTitleLike}>History</summary>
        <ol className={styles.timeline}>
          {data.events.map((event, index) => (
            <li key={index}>
              <span>
                {WHO_WORDS[event.who]} {eventWords(event)}
                {(event.action === "revise" || event.action === "edit") && typeof event.detail.version === "number" ? ` (v${event.detail.version})` : ""}
                {event.action === "reschedule" && typeof event.detail.date === "string" ? `: ${day(event.detail.date)}` : ""}
              </span>
              <span className={styles.muted}>{when(event.at)}</span>
              {event.action === "comment" && typeof event.detail.text === "string" && <span className={styles.muted}>“{event.detail.text}”</span>}
              {event.action === "answer" && typeof event.detail.note === "string" && <span className={styles.muted}>“{event.detail.note}”</span>}
              {event.action === "revise" && event.detail.outcome !== "done" && typeof event.detail.detail === "string" && <span className={styles.muted}>{event.detail.detail}</span>}
            </li>
          ))}
        </ol>
      </details>
    </Card>
  );
}

export default function DraftView({ data, basePath, notice, tab, preview = false }: { data: PieceScreen; basePath: string; notice?: string | string[]; tab?: DraftTab; preview?: boolean }) {
  const { org, rights, piece, draft, versions, improvement } = data;
  const latest = versions.at(-1)?.n ?? null;
  const showing = draft?.version ?? null;
  const revising = org.busy === `revise ${piece.id}`;
  // While a piece is still being written it isn't the client's to read yet (staff see it, to help it along),
  // unless its latest version is a person's own change: theirs to see and fix.
  const hidden = piece.status === "writing" && !rights.staff && !data.byPerson;
  const edited = editedBy(data);
  const tabs = [
    ...(improvement && draft ? [{ id: "compare" as const, label: "Old beside new" }] : []),
    { id: "article" as const, label: improvement ? "The new page" : "Article" },
    ...(data.diff ? [{ id: "changes" as const, label: `What changed in v${data.diff.to}` }] : []),
    ...(data.research ? [{ id: "research" as const, label: "Research" }] : []),
  ];
  const first: DraftTab = tabs[0].id;
  const current = tabs.find((item) => item.id === tab)?.id ?? first;
  const href = (id: DraftTab) => `${basePath}/content/${piece.id}${id === first ? (showing ? `?v=${showing}` : "") : `?tab=${id}${showing ? `&v=${showing}` : ""}`}`;
  const versionHref = (n: number) => {
    const asked = [first === "article" ? null : "tab=article", n === latest ? null : `v=${n}`].filter(Boolean).join("&");
    return `${basePath}/content/${piece.id}${asked ? `?${asked}` : ""}`;
  };

  return (
    <>
      <PageHeader
        back={{ href: `${basePath}/content`, label: "Content" }}
        eyebrow={`${piece.format}${piece.date ? ` · ${day(piece.date)}` : ""}`}
        title={improvement ? piece.title : draft?.title || piece.title}
        meta={
          <>
            <StatusPill status={piece.status} />
            {piece.own && <Pill tone="lime">Your idea</Pill>}
            {draft && <span>{plural(draft.words, "word")}</span>}
            {latest && <span>version {showing ?? latest}</span>}
            {edited && (showing ?? latest) === latest && <span>{edited}</span>}
          </>
        }
      />
      <Notice text={notice} />
      {!preview && <LiveStatus slug={org.slug} busy={org.busy} piece={piece.id} version={latest} />}
      <Bar data={data} basePath={basePath} preview={preview} revising={revising} hidden={hidden} />
      {data.needsFacts && rights.plan && (
        <Banner tone="amber" action={<ButtonLink href={`${basePath}/settings/brand#facts`} size="sm" variant="secondary">Add facts</ButtonLink>}>
          This page compares {org.name} with others, and the fact base has too little about {org.name} to present it: what you sell, your prices, why customers choose you. Once
          they&apos;re added, the next writing day writes it again.
        </Banner>
      )}

      <div className={styles.draftGrid}>
        <div className={styles.stack}>
          {hidden ? (
            <Card title="Still being written">
              <p className={styles.reason}>It comes to you for review when it passes the editor&apos;s check. Here is why it&apos;s in the plan:</p>
              <p className={styles.reason}>{readable(piece.reason)}</p>
            </Card>
          ) : (
            <>
              {tabs.length > 1 && <Tabs label="Draft" items={tabs.map((item) => ({ href: href(item.id), label: item.label, current: item.id === current }))} />}
              {versions.length > 1 && current === "article" && (
                <nav className={styles.versions} aria-label="Versions">
                  {versions.map((version) => (
                    <Link
                      key={version.n}
                      href={versionHref(version.n)}
                      className={(showing ?? latest) === version.n ? styles.versionCurrent : styles.version}
                      aria-current={(showing ?? latest) === version.n ? "page" : undefined}
                      title={version.byPerson ? "Changed by hand" : undefined}
                    >
                      v{version.n}
                      {version.byPerson ? " · edited" : ""}
                    </Link>
                  ))}
                </nav>
              )}
              {current === "compare" && improvement && (
                <>
                  <WhatChanged improvement={improvement} />
                  <Compare data={data} improvement={improvement} />
                </>
              )}
              {current === "article" && <Article data={data} basePath={basePath} showing={showing} latest={latest} />}
              {current === "changes" && <Changes data={data} />}
              {current === "research" && data.research && (
                <article className={styles.article}>
                  <div className={styles.articleInner}>
                    <DraftMarkdown source={data.research} />
                  </div>
                </article>
              )}
            </>
          )}
        </div>

        <aside className={styles.stack}>
          <Card title={piece.kind === "refresh" ? "Why this page" : "Why this article"}>
            <p className={styles.reason}>{readable(piece.reason)}</p>
            {data.evidence.length > 0 && (
              <details className={styles.why}>
                <summary>The figures</summary>
                <ul>
                  {data.evidence.map((line) => (
                    <li key={line}>{readable(line)}</li>
                  ))}
                </ul>
              </details>
            )}
            {piece.targetQuestions.length > 0 && (
              <div className={styles.questions}>
                <span className={styles.label}>{improvement ? "The questions it's for" : "It answers"}</span>
                {piece.targetQuestions.map((question) => (
                  <span key={question}>{question}</span>
                ))}
              </div>
            )}
            {piece.page && (
              <Note>
                Changes{" "}
                <a href={piece.page} target="_blank" rel="noreferrer noopener" className={styles.link}>
                  {piece.page.replace(/^https?:\/\/(www\.)?/, "")}
                </a>
              </Note>
            )}
            {improvement && improvement.round > 2 && <Note>The page was improved before: this is round {improvement.round - 1}.</Note>}
            {improvement?.restores && (
              <Note>
                <Link href={`${basePath}/content/${improvement.restores}`} className={styles.link}>
                  The change it undoes
                </Link>
              </Note>
            )}
            {improvement?.putBackBy && (
              <Note>
                <Link href={`${basePath}/content/${improvement.putBackBy}`} className={styles.link}>
                  The version before, on its way back
                </Link>
              </Note>
            )}
          </Card>
          {data.history && (
            <Card title="This page so far" action={<PageStatePill state={data.history.state} />}>
              {/* What happens next is this piece, until it's live. */}
              <PageChanges history={piece.status === "published" ? data.history : { ...data.history, next: "" }} />
            </Card>
          )}
          {!hidden && improvement && <DiagnosisCard improvement={improvement} />}
          {piece.status === "review" && data.approvalBlocked.length > 0 && (
            <Card title="Before it can be approved">
              <ul className={styles.blocks}>
                {data.approvalBlocked.map((reason) => (
                  <li key={reason}>{reason[0].toUpperCase() + reason.slice(1)}.</li>
                ))}
              </ul>
            </Card>
          )}
          {!hidden && <Comments data={data} preview={preview} revising={revising} />}
          {!hidden && <EditorCheck data={data} />}
          <WhereItGoes data={data} basePath={basePath} preview={preview} />
          <History data={data} />
        </aside>
      </div>
    </>
  );
}
