import ConnectCode from "@/components/portal/ConnectCode";
import { buttonClass, Card, Note, PageHeader } from "@/components/portal/ui/parts";
import type { WorkspaceScreen } from "@/hosted/brand-settings.ts";
import styles from "./settings.module.css";

/* ---------------------------------------------------------------
   Settings → Workspace: never locked in. Everything we
   work from and everything we've made, whole, in the free Answerkit
   kit's format, to download any time; and, before the first run, the
   connect code that brings a kit workspace here instead.
   --------------------------------------------------------------- */

export default function WorkspaceView({ data, preview = false }: { data: WorkspaceScreen; preview?: boolean }) {
  const { org } = data;
  return (
    <>
      <PageHeader eyebrow="Settings" title="Workspace" meta={`${org.name}'s workspace, in the free Answerkit kit's format`} />
      <div className={styles.grid}>
        <Card id="download" title="Your workspace, to keep">
          <div className={styles.form}>
            {data.folder && (
              <p className={styles.fieldNote}>
                It&apos;s the folder <code>{data.folder}</code> on this computer. This portal, the commands and your coding agent all work on it, so what one changes the others see.
              </p>
            )}
            <p className={styles.fieldNote}>
              Questions, facts, every check, the plan and its drafts with their versions: everything, in one file. Unpack it on your computer with <code>npx answerkit unpack</code> and the kit carries on from it.
              It never holds keys.
            </p>
            {!preview && (
              <div>
                <a href={`/portal/${org.slug}/export`} className={buttonClass("secondary")} download>
                  Download your workspace
                </a>
              </div>
            )}
          </div>
        </Card>
        {data.canConnect && (
          <Card id="connect" title="Bring an Answerkit workspace">
            <div className={styles.form}>
              <p className={styles.fieldNote}>
                If you run the free Answerkit kit, send us its workspace before your first run: its questions, facts, checks and drafts come with it, and we pick up where the kit left off. Your keys stay on your computer.
              </p>
              {preview ? <Note>A one-time code for <code>npx answerkit connect</code>, shown here.</Note> : <ConnectCode slug={org.slug} />}
            </div>
          </Card>
        )}
      </div>
    </>
  );
}
