import Notice from "@/components/portal/ui/Notice";
import Submit from "@/components/portal/ui/Submit";
import { Card, Note, PageHeader } from "@/components/portal/ui/parts";
import type { NotificationsScreen } from "@/hosted/visibility.ts";
import { saveReportEmailsAction } from "@/lib/server/report-actions";
import styles from "./settings.module.css";

/* ---------------------------------------------------------------
   Settings → Notifications (the emails' form, moved here
   from the foot of the old report page): each of the brand's client
   admins chooses their own emails, the summary after a check, alerts,
   a new draft ready for them, and their week on Mondays. Nobody
   changes anyone else's.
   --------------------------------------------------------------- */

export default function NotificationsView({ data, notice, preview = false }: { data: NotificationsScreen; notice?: string | string[]; preview?: boolean }) {
  const { org, emails } = data;
  return (
    <>
      <PageHeader eyebrow="Settings" title="Notifications" meta={`Your own emails for ${org.name}`} />
      <Notice text={notice} />
      <div className={styles.grid}>
      <Card id="emails" title="Your emails">
        {emails ? (
          <form action={saveReportEmailsAction} className={styles.form}>
            <input type="hidden" name="slug" value={org.slug} />
            <label className={styles.check}>
              <input type="checkbox" name="summary" defaultChecked={emails.summary} disabled={preview} />
              <span>
                <b>The summary after each check</b>
                <span className={styles.note}>The headline, the figures, what&apos;s new and the three things to do first.</span>
              </span>
            </label>
            <label className={styles.check}>
              <input type="checkbox" name="alerts" defaultChecked={emails.alerts} disabled={preview} />
              <span>
                <b>Alerts, when I don&apos;t take the summary</b>
                <span className={styles.note}>Only when something changed, once a day at most.</span>
              </span>
            </label>
            <label className={styles.check}>
              <input type="checkbox" name="drafts" defaultChecked={emails.drafts} disabled={preview} />
              <span>
                <b>A new draft is ready for me</b>
                <span className={styles.note}>When a draft passes our editor&apos;s check and waits for your review.</span>
              </span>
            </label>
            <label className={styles.check}>
              <input type="checkbox" name="weekly" defaultChecked={emails.weekly} disabled={preview} />
              <span>
                <b>Your week, on Mondays</b>
                <span className={styles.note}>What was written, approved and went live, the lead figure and its change, fixes made, and what&apos;s waiting for you. Not sent in a week with nothing to say.</span>
              </span>
            </label>
            {!preview && (
              <div>
                <Submit pending="Saving…">Save</Submit>
              </div>
            )}
          </form>
        ) : (
          <Note>These emails go to {org.name}&apos;s admins, each choosing their own. You aren&apos;t one of them, so there&apos;s nothing to choose here.</Note>
        )}
      </Card>
      </div>
    </>
  );
}
