import { sellsPlans } from "@/hosted/selling.ts";
import Notice from "@/components/portal/ui/Notice";
import { Card, Note, PageHeader } from "@/components/portal/ui/parts";
import Submit from "@/components/portal/ui/Submit";
import type { ContentSettingsScreen } from "@/hosted/content-control.ts";
import { HANDS_OFF_DAYS } from "@/hosted/plans.ts";
import { saveHandsOffAction, saveImprovementsLiveAction, savePaceAction } from "@/lib/server/draft-actions";
import { paceWords, plural } from "./shared";
import styles from "./control.module.css";
import { instance } from "@/instance.config";

/* ---------------------------------------------------------------
   Settings → Content.

   - The pace: articles a week, up to the plan's, and which days. Those
     who plan the brand's content change it; it moves the plan's dates at
     once, and every run after writes at it (never above the plan's).
   - Hands-off approval (off unless chosen): a draft nobody
     has commented on for 3, 5 or 7 days is approved for them, and still
     reaches their site only as a draft. Those who approve drafts choose.
   - Improvements to pages the site has: how many a week (with the pace),
     and whether an approved one waits on the site (as it does unless
     chosen) or goes live at once. Those who approve drafts choose.
   --------------------------------------------------------------- */

const DAY_LABELS: Record<string, string> = { monday: "Mon", tuesday: "Tue", wednesday: "Wed", thursday: "Thu", friday: "Fri", saturday: "Sat", sunday: "Sun" };

export default function ContentSettingsView({ data, notice, preview = false }: { data: ContentSettingsScreen; basePath: string; notice?: string | string[]; preview?: boolean }) {
  const { org, rights, limit, pace } = data;
  const handsOff = org.preferences.handsOffDays;
  const canPace = rights.plan && !preview;
  const canHandsOff = rights.approve && !preview;

  return (
    <>
      <PageHeader eyebrow="Settings" title="Content" meta={limit && pace ? paceWords(pace) : `Written by your ${instance.name} team`} />
      <Notice text={notice} />
      <div className={styles.settingsGrid}>
        <Card id="pace" title="Pace">
          {!limit || !pace ? (
            <p className={styles.fieldNote}>Your {instance.name} team writes for {org.name} and sets the pace with you.</p>
          ) : canPace ? (
            <form action={savePaceAction} className={styles.formGrid}>
              <input type="hidden" name="slug" value={org.slug} />
              <label className={styles.field}>
                Articles a week
                <select name="perWeek" defaultValue={String(pace.perWeek)} className={styles.selectInput}>
                  {Array.from({ length: limit.perWeek + 1 }, (_, n) => (
                    <option key={n} value={n}>
                      {n === 0 ? "None for now" : n}
                    </option>
                  ))}
                </select>
                <span className={styles.fieldNote}>{sellsPlans() ? "Your plan writes" : "Your limits allow"} up to {plural(limit.perWeek, "article")} a week. Fewer, better pages do more than many thin ones.</span>
              </label>
              {limit.improvementsPerWeek > 0 && (
                <label className={styles.field}>
                  Pages improved a week
                  <select name="improvements" defaultValue={String(pace.improvementsPerWeek)} className={styles.selectInput}>
                    {Array.from({ length: limit.improvementsPerWeek + 1 }, (_, n) => (
                      <option key={n} value={n}>
                        {n === 0 ? "None for now" : n}
                      </option>
                    ))}
                  </select>
                  <span className={styles.fieldNote}>Pages you already have, changed where they need it. They never take an article&apos;s place.</span>
                </label>
              )}
              <fieldset className={styles.days}>
                <legend>Writing days</legend>
                {limit.writeDays.map((day) => (
                  <label key={day} className={styles.dayChip}>
                    <input type="checkbox" name="days" value={day} defaultChecked={pace.days.includes(day)} />
                    {DAY_LABELS[day] ?? day}
                  </label>
                ))}
              </fieldset>
              <Note>The plan&apos;s dates move to match as soon as you save. Revisions, publishing and the site&apos;s fixes carry on every day whatever the pace.</Note>
              <div>
                <Submit pending="Saving…">Save the pace</Submit>
              </div>
            </form>
          ) : (
            <p className={styles.fieldNote}>
              {paceWords(pace)}. Those who plan {org.name}&apos;s content can change it.
            </p>
          )}
        </Card>

        <Card id="hands-off" title="Hands-off approval">
          {!limit ? (
            <p className={styles.fieldNote}>Drafts for {org.name} come from your {instance.name} team, who send each one for your decision.</p>
          ) : canHandsOff ? (
            <form action={saveHandsOffAction} className={styles.formGrid}>
              <input type="hidden" name="slug" value={org.slug} />
              <fieldset className={styles.choices}>
                <legend>When nobody comments on a draft</legend>
                <label className={styles.choice}>
                  <input type="radio" name="handsOff" value="off" defaultChecked={!handsOff} />
                  <span>
                    It waits for your approval
                    <span className={styles.choiceNote}>Every draft is approved by someone on your team. This is how it starts.</span>
                  </span>
                </label>
                {HANDS_OFF_DAYS.map((days) => (
                  <label key={days} className={styles.choice}>
                    <input type="radio" name="handsOff" value={days} defaultChecked={handsOff === days} />
                    <span>
                      It&apos;s approved for you after {days} days
                      <span className={styles.choiceNote}>Counted from the last change or comment on it.</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <Note>
                An approved draft still goes to your site only as a draft: nothing goes live without you. A draft with an open comment, a sentence marked [to confirm], or anything else the editor holds
                back always waits for you.
              </Note>
              <div>
                <Submit pending="Saving…">Save</Submit>
              </div>
            </form>
          ) : (
            <p className={styles.fieldNote}>
              {handsOff ? `On: a draft nobody has commented on for ${handsOff} days is approved.` : "Off: every draft waits for approval."} Those who approve {org.name}&apos;s drafts can change it.
            </p>
          )}
        </Card>

        {limit && limit.improvementsPerWeek > 0 && (
          <Card id="improvements" title="Improvements to your pages">
            {canHandsOff ? (
              <form action={saveImprovementsLiveAction} className={styles.formGrid}>
                <input type="hidden" name="slug" value={org.slug} />
                <fieldset className={styles.choices}>
                  <legend>When you approve an improvement</legend>
                  <label className={styles.choice}>
                    <input type="radio" name="improvementsLive" value="off" defaultChecked={!org.preferences.improvementsLive} />
                    <span>
                      It waits on your site for you to publish
                      <span className={styles.choiceNote}>The page stays as it is until then. This is how it starts.</span>
                    </span>
                  </label>
                  <label className={styles.choice}>
                    <input type="radio" name="improvementsLive" value="on" defaultChecked={org.preferences.improvementsLive === true} />
                    <span>
                      It goes live when it&apos;s sent
                      <span className={styles.choiceNote}>On WordPress and Webflow, with no step on the site. Every improvement then waits for someone&apos;s approval, even with hands-off approval on.</span>
                    </span>
                  </label>
                </fieldset>
                <Note>No page is ever unpublished, and the version before can be put back. A repository always gets a pull request. A site whose code reads the content API shows an approved change when it&apos;s next built.</Note>
                <div>
                  <Submit pending="Saving…">Save</Submit>
                </div>
              </form>
            ) : (
              <p className={styles.fieldNote}>{org.preferences.improvementsLive ? "An approved improvement goes live when it's sent." : "An approved improvement waits on the site to be published."} Those who approve {org.name}&apos;s drafts can change it.</p>
            )}
          </Card>
        )}
      </div>
    </>
  );
}
