import Notice from "@/components/portal/ui/Notice";
import Submit from "@/components/portal/ui/Submit";
import { Card, Note, PageHeader, Pill } from "@/components/portal/ui/parts";
import type { Member, TeamScreen } from "@/hosted/team.ts";
import { changeRoleAction, inviteMemberAction, removeMemberAction, resendInviteAction } from "@/lib/server/team-actions";
import styles from "./settings.module.css";

/* ---------------------------------------------------------------
   Settings → Team: who has access, as rows; invite
   someone with an address and a role; change a role; remove someone;
   send an invitation again. Admins approve drafts, change settings and
   manage the team; viewers see everything and change nothing. Ten
   people a brand; the last admin stays.
   --------------------------------------------------------------- */

const ROLE_WORDS: Record<Member["role"], string> = { client_admin: "Admin", client_viewer: "Viewer" };
const since = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

function Row({ person, slug, lastAdmin, preview }: { person: Member; slug: string; lastAdmin: boolean; preview: boolean }) {
  const other = person.role === "client_admin" ? "client_viewer" : "client_admin";
  return (
    <li className={styles.item}>
      <div className={styles.itemMain}>
        <span className={styles.itemTitle}>
          {person.email}
          {person.you && <span className={styles.muted}> (you)</span>}
        </span>
        <span className={styles.itemMeta}>
          <Pill tone={person.role === "client_admin" ? "dark" : "neutral"}>{ROLE_WORDS[person.role]}</Pill>
          {person.signedIn ? <span>Since {since.format(person.since)}</span> : <span>Invited {since.format(person.since)}, not signed in yet</span>}
        </span>
      </div>
      {!preview && (
        <div className={styles.itemEnd}>
          {!person.signedIn && (
            <form action={resendInviteAction}>
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="member" value={person.userId} />
              <Submit variant="quiet" size="sm" pending="Sending…">
                Send again
              </Submit>
            </form>
          )}
          {!lastAdmin && (
            <>
              <form action={changeRoleAction}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="member" value={person.userId} />
                <input type="hidden" name="role" value={other} />
                <Submit variant="secondary" size="sm" pending="Saving…">
                  {other === "client_admin" ? "Make admin" : "Make viewer"}
                </Submit>
              </form>
              <form action={removeMemberAction}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="member" value={person.userId} />
                <Submit variant="quiet" size="sm" pending="Removing…">
                  {person.you ? "Leave" : "Remove"}
                </Submit>
              </form>
            </>
          )}
        </div>
      )}
    </li>
  );
}

export default function TeamView({ data, notice, preview = false }: { data: TeamScreen; notice?: string | string[]; preview?: boolean }) {
  const { org, members, limit } = data;
  const admins = members.filter((person) => person.role === "client_admin").length;
  const pending = members.filter((person) => !person.signedIn);
  const full = members.length >= limit;
  return (
    <>
      <PageHeader eyebrow="Settings" title="Team" meta={`${members.length} of ${limit} people with access to ${org.name}`} />
      <Notice text={notice} />
      <div className={styles.grid}>
        <Card id="invite" title="Invite someone">
          {full ? (
            <Note>
              {org.name} has {limit} people, the most a brand can have. Remove someone to invite another.
            </Note>
          ) : preview ? (
            <Note>An address and a role: they get an email with a link to set up their access.</Note>
          ) : (
            <form action={inviteMemberAction} className={styles.form}>
              <input type="hidden" name="slug" value={org.slug} />
              <div className={styles.inline}>
                <label className={styles.field}>
                  Email address
                  <input name="email" type="email" required maxLength={254} autoComplete="off" className={styles.input} placeholder="name@company.com" />
                </label>
                <label className={styles.field} style={{ flex: "0 1 10rem" }}>
                  Role
                  <select name="role" defaultValue="client_viewer" className={styles.select}>
                    <option value="client_viewer">Viewer</option>
                    <option value="client_admin">Admin</option>
                  </select>
                </label>
                <Submit pending="Inviting…">Invite</Submit>
              </div>
              <p className={styles.fieldNote}>Admins approve drafts, change settings and manage the team. Viewers see everything and change nothing.</p>
            </form>
          )}
        </Card>
        <Card id="people" title="People" action={pending.length > 0 ? <span className={styles.muted}>{pending.length} invitation{pending.length === 1 ? "" : "s"} waiting</span> : undefined}>
          <ul className={styles.list}>
            {members.map((person) => (
              <Row key={person.userId} person={person} slug={org.slug} lastAdmin={person.role === "client_admin" && admins <= 1} preview={preview} />
            ))}
          </ul>
          {admins <= 1 && <Note>A brand always keeps one admin: make someone else an admin first to change or remove the last one.</Note>}
        </Card>
      </div>
    </>
  );
}
