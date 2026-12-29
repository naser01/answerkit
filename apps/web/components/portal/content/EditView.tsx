import { ButtonLink, Card, PageHeader } from "@/components/portal/ui/parts";
import { handEditable } from "@/hosted/content-control.ts";
import type { PieceScreen } from "@/hosted/drafts.ts";
import DraftEditor from "./DraftEditor";
import { StatusPill, plural } from "./shared";
import styles from "./content.module.css";

/* ---------------------------------------------------------------
   Editing a draft by hand: the page around the editor.
   Who may: those who may approve the brand's drafts, on a draft waiting
   for review, or one being written whose latest version is their own
   change (staff: any draft in progress). Anyone else is told why, with
   the way back.
   --------------------------------------------------------------- */

/** Whether this person may open the editor on this draft now. */
export function canEdit(data: PieceScreen) {
  return data.rights.approve && Boolean(data.draft) && handEditable(data.piece, data.byPerson, data.rights.staff);
}

export default function EditView({ data, basePath }: { data: PieceScreen; basePath: string }) {
  const { org, piece, draft, comments, versions } = data;
  const back = `${basePath}/content/${piece.id}`;
  const latest = versions.at(-1)?.n ?? null;
  const revising = org.busy === `revise ${piece.id}`;
  const open = comments.map((comment, index) => ({ ...comment, n: index + 1 })).filter((comment) => comment.open);

  return (
    <>
      <PageHeader
        back={{ href: back, label: "Back to the draft" }}
        eyebrow="Edit"
        title={draft?.title || piece.title}
        meta={
          <>
            <StatusPill status={piece.status} />
            {draft && <span>{plural(draft.words, "word")}</span>}
            {latest && <span>version {latest}</span>}
          </>
        }
      />
      {!canEdit(data) || revising || !draft ? (
        <Card title="This draft can't be changed here now">
          <p className={styles.reason}>
            {revising
              ? "It's being revised right now. Once the new version is in, you can change it."
              : !data.rights.approve
                ? "Changing a draft is for those who approve this brand's drafts. You can still ask for changes in a comment."
                : piece.kind !== "new_page"
                  ? "Only a new article is changed here."
                  : piece.status === "writing"
                    ? "It's still being written: it can be changed once it comes to you for review."
                    : `It's ${piece.status === "approved" ? "approved" : piece.status === "published" ? "published" : "not a draft in progress"}, so it's no longer changed here.`}
          </p>
          <div className={styles.formRow}>
            <ButtonLink href={back} variant="secondary">
              Back to the draft
            </ButtonLink>
          </div>
        </Card>
      ) : (
        <DraftEditor
          slug={org.slug}
          piece={piece.id}
          initial={{ title: draft.title, description: draft.description, body: draft.body.replace(/^\n+/, "") }}
          comments={open.map((comment) => ({ n: comment.n, text: comment.text, at: comment.at }))}
          backHref={back}
          version={latest}
        />
      )}
    </>
  );
}
