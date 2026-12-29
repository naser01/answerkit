"use client";

import Link from "next/link";
import { useActionState, useDeferredValue, useEffect, useState } from "react";
import DraftMarkdown from "@/components/portal/DraftMarkdown";
import Submit from "@/components/portal/ui/Submit";
import { buttonClass } from "@/components/portal/ui/parts";
import { saveDraftEditAction, type EditState } from "@/lib/server/draft-actions";
import content from "./content.module.css";
import styles from "./control.module.css";

/* ---------------------------------------------------------------
   Editing a draft by hand: the title, the description and
   the article as Markdown, with a live preview drawn the way the draft
   page draws it. Saving keeps a new version marked as theirs, and the
   editor's check runs on it; open comments the change answers can be
   ticked on the way. A save that's refused gives back what was typed.

   Without JavaScript the form still saves (the preview then shows the
   article as it was when the page opened).
   --------------------------------------------------------------- */

export type EditorComment = { n: number; text: string; at: string | null };

const TITLE_MAX = 200;
const DESCRIPTION_MAX = 400;

export default function DraftEditor({
  slug,
  piece,
  initial,
  comments,
  backHref,
  version,
}: {
  slug: string;
  piece: string;
  initial: { title: string; description: string; body: string };
  comments: EditorComment[];
  backHref: string;
  version: number | null;
}) {
  const [state, action] = useActionState<EditState, FormData>(saveDraftEditAction, null);
  const start = state?.values ?? { ...initial, answers: [] as number[] };
  const [title, setTitle] = useState(start.title);
  const [description, setDescription] = useState(start.description);
  const [body, setBody] = useState(start.body);
  const [pane, setPane] = useState<"write" | "preview">("write");
  const preview = useDeferredValue(body);
  const dirty = title !== initial.title || description !== initial.description || body !== initial.body;

  // Leaving with changes not saved asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  return (
    <form action={action} className={styles.editor}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="piece" value={piece} />
      {state?.error && (
        <p className={styles.error} role="alert">
          Not saved: {state.error}
        </p>
      )}

      <div className={styles.fields}>
        <label className={styles.field}>
          Title
          <input name="title" required maxLength={TITLE_MAX + 50} value={title} onChange={(event) => setTitle(event.target.value)} className={content.input} />
          <span className={`${styles.fieldNote} ${title.length > TITLE_MAX ? styles.over : ""}`}>
            The page&apos;s title in search results and AI answers. {title.length} of {TITLE_MAX}.
          </span>
        </label>
        <label className={styles.field}>
          Description
          <textarea name="description" rows={2} maxLength={DESCRIPTION_MAX + 100} value={description} onChange={(event) => setDescription(event.target.value)} className={content.textarea} style={{ minHeight: "3.5rem" }} />
          <span className={`${styles.fieldNote} ${description.length > DESCRIPTION_MAX ? styles.over : ""}`}>
            One or two sentences under the title in search results. {description.length} of {DESCRIPTION_MAX}.
          </span>
        </label>
      </div>

      <div className={styles.paneTabs} role="group" aria-label="Show">
        <button type="button" className={styles.paneTab} aria-pressed={pane === "write"} onClick={() => setPane("write")}>
          Write
        </button>
        <button type="button" className={styles.paneTab} aria-pressed={pane === "preview"} onClick={() => setPane("preview")}>
          Preview
        </button>
      </div>

      <div className={styles.panes}>
        <label className={pane === "write" ? undefined : styles.paneHidden}>
          <span className={styles.sourceLabel}>The article, in Markdown</span>
          <textarea name="body" required value={body} onChange={(event) => setBody(event.target.value)} className={styles.source} spellCheck />
          <span className={styles.fieldNote}># for a heading, ## for a section, - for a list, [words](https://…) for a link. Write [to confirm] where a fact needs checking.</span>
        </label>
        <div className={pane === "preview" ? undefined : styles.paneHidden}>
          <span className={styles.previewLabel}>Preview</span>
          <article className={`${content.article} ${styles.preview}`}>
            <div className={content.articleInner}>
              {description.trim() && <p className={content.lead}>{description}</p>}
              <DraftMarkdown source={preview} />
            </div>
          </article>
          <p className={styles.noScript}>The preview follows your changes with JavaScript on; without it, it shows the article as it was.</p>
        </div>
      </div>

      {comments.length > 0 && (
        <fieldset className={styles.answers}>
          <legend className={styles.field}>Does this change answer a comment?</legend>
          {comments.map((comment) => (
            <label key={comment.n} className={styles.answerItem}>
              <input type="checkbox" name="answers" value={comment.n} defaultChecked={start.answers.includes(comment.n)} />
              <span>
                {comment.text}
                {comment.at && <span className={styles.fieldNote}> · {comment.at} UTC</span>}
              </span>
            </label>
          ))}
          <span className={styles.fieldNote}>A ticked comment is marked answered by your change, so the writer doesn&apos;t revise for it again.</span>
        </fieldset>
      )}

      <div className={styles.footer}>
        <span>{dirty ? "Not saved yet." : version ? `Editing v${version}.` : "No changes yet."} Saving keeps a new version marked as yours, and the editor checks it.</span>
        <div className={styles.footerActions}>
          <Link href={backHref} className={buttonClass("quiet")}>
            Cancel
          </Link>
          <Submit pending="Saving and checking…">Save changes</Submit>
        </div>
      </div>
    </form>
  );
}
