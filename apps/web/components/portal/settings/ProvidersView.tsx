import Notice from "@/components/portal/ui/Notice";
import Submit from "@/components/portal/ui/Submit";
import { Banner, Card, PageHeader, Pill } from "@/components/portal/ui/parts";
import type { ProviderRow, ProvidersScreen } from "@/hosted/local/providers.ts";
import { removeProviderAction, saveProviderAction, testProviderAction } from "@/lib/server/provider-actions";
import styles from "./settings.module.css";

/* ---------------------------------------------------------------
   Settings → Providers (local mode): a card for each company the
   questions are put to. A key can be typed in, tested and taken out;
   one that is there is never shown, only said to be there.
   --------------------------------------------------------------- */

const FIELD: Record<string, string> = { DATAFORSEO_LOGIN: "API login", DATAFORSEO_PASSWORD: "API password" };
const words = new Intl.ListFormat("en", { style: "long", type: "conjunction" });

function Provider({ row, slug, blocked }: { row: ProviderRow; slug: string; blocked: boolean }) {
  const some = row.keys.some((key) => key.from);
  const computer = row.keys.filter((key) => key.from === "computer").map((key) => key.name);
  const hidden = (
    <>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="provider" value={row.id} />
    </>
  );
  return (
    <Card id={row.id} title={row.label} action={row.ready ? <Pill tone="green">{row.access === "key" ? "Key saved" : "Login saved"}</Pill> : <Pill>{some ? "Half there" : `No ${row.access}`}</Pill>}>
      <div className={styles.form}>
        <p className={styles.fieldNote}>
          Asks {words.format(row.assistants)}. {row.chosen.length ? `Your settings ask ${words.format(row.chosen)} through it.` : "None of the assistants in your settings needs it."}
        </p>
        {computer.length > 0 && <p className={styles.fieldNote}>{words.format(computer)} {computer.length === 1 ? "is" : "are"} set on this computer itself, which is used before anything saved here.</p>}
        <form action={saveProviderAction} className={styles.form} autoComplete="off">
          {hidden}
          {row.keys.map((key) => (
            <label key={key.name} className={styles.field}>
              {FIELD[key.name] ?? "API key"}
              <input
                name={key.name}
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                maxLength={4000}
                className={styles.input}
                placeholder={key.from === "file" ? "Saved. Type a new one to replace it" : key.name}
                disabled={blocked}
                required={row.keys.length === 1}
              />
            </label>
          ))}
          <div className={styles.actions}>
            <Submit pending="Saving…" disabled={blocked}>
              Save
            </Submit>
            <a href={`https://${row.createAt.replace(/^https?:\/\//, "").split(" ")[0]}`} target="_blank" rel="noreferrer noopener" className={styles.muted}>
              {row.access === "key" ? "Create a key" : "Find your login"} ↗
            </a>
          </div>
        </form>
        {some && (
          <div className={styles.actions}>
            {row.ready && (
              <form action={testProviderAction}>
                {hidden}
                <Submit variant="secondary" size="sm" pending="Asking them…">
                  Test
                </Submit>
              </form>
            )}
            {row.keys.some((key) => key.from === "file") && (
              <form action={removeProviderAction}>
                {hidden}
                <Submit variant="quiet" size="sm" pending="Taking it out…">
                  Take it out
                </Submit>
              </form>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

export default function ProvidersView({ data, notice }: { data: ProvidersScreen; notice?: string | string[] }) {
  return (
    <>
      <PageHeader eyebrow="Settings" title="Providers" meta="Your own keys. They go into this workspace's .env file on this computer, and are never shown again" />
      <Notice text={notice} />
      {data.unsafe && <Banner tone="red">{data.unsafe}</Banner>}
      <div className={styles.grid}>
        {data.providers.map((row) => (
          <Provider key={row.id} row={row} slug={data.org.slug} blocked={Boolean(data.unsafe)} />
        ))}
        <Card title="What a test does">
          <p className={styles.fieldNote}>
            It asks the provider whether it takes the key, and what balance is left where it says. It spends nothing. Checks and writing do spend, on your account with each provider, within the caps in answerkit.yaml. Other keys the kit can use (a Google service account, GitHub, WordPress, Webflow) are listed in the workspace&apos;s .env.example.
          </p>
        </Card>
      </div>
    </>
  );
}
