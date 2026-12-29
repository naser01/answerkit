import Link from "next/link";
import type { ReactNode } from "react";
import Notice from "@/components/portal/ui/Notice";
import { ApiSettingsForm, MakeKey, NewSigningSecret } from "@/components/portal/ContentApi";
import CopyButton from "@/components/portal/ui/CopyButton";
import Submit from "@/components/portal/ui/Submit";
import { buttonClass, Card, PageHeader, Pill } from "@/components/portal/ui/parts";
import { plural, SidePanel } from "@/components/portal/visibility/parts";
import { isRepositoryKind, KIND_NAMES, REQUEST_NAMES, type ConnectionView, type Kind, type RepositoryKind, type SiteScreen } from "@/hosted/connections.ts";
import type { SearchDataView } from "@/hosted/search-data.ts";
import {
  cancelConnectAction,
  checkSiteAction,
  chooseRepositoryAction,
  connectSearchDataAction,
  disconnectSearchDataAction,
  removeApiAction,
  removeSiteAction,
  saveSiteAction,
  sendTestDraftAction,
  startConnectAction,
  testHookAction,
  withdrawApiKeyAction,
} from "@/lib/server/site-actions";
import StepPicture from "./StepPicture";
import styles from "./website.module.css";
import { instance } from "@/instance.config";

/* ---------------------------------------------------------------
   Settings → Website: getting approved drafts onto the
   site with as little effort as possible.

   - Not connected: one question, "Where is your site built?".
   - The choice opens one guided flow in a side panel (?connect=, an
     address of its own): the steps for that kind, each with a picture
     of where to click, the fields, and Check and connect. A repository
     uses the hosts' own screens where this server has the apps.
   - Connected: a card with what it is, its state, Send a test draft,
     Change, Remove.
   - Search data: Google Search Console and Analytics, connected by the
     brand's client admins themselves.
   - For developers, closed: the content API (keys, where the articles
     live, the build hook, the signing secret).
   --------------------------------------------------------------- */

export type WebsiteScreen = SiteScreen & { search: SearchDataView };

type Flow = "wordpress" | "webflow" | "repository" | "api" | "other";
const FLOWS: Flow[] = ["wordpress", "webflow", "repository", "api", "other"];

const CHOICES: { flow: Flow; name: string; note: string }[] = [
  { flow: "wordpress", name: "WordPress", note: "Drafts arrive as draft posts, with their cover and charts." },
  { flow: "webflow", name: "Webflow", note: "Drafts arrive as draft items in your blog collection." },
  { flow: "repository", name: "A code repository", note: "GitHub, GitLab or Bitbucket: drafts arrive as pull requests." },
  { flow: "api", name: "My own code (API)", note: "Your site's code reads approved articles from us." },
  { flow: "other", name: "Something else", note: "Squarespace, Wix, Shopify…: Word documents to paste in." },
];

const timeFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" });
const dayFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** "today, 09:12 UTC", or "12 Dec, 09:12 UTC". */
function when(value: Date | string) {
  const date = new Date(value);
  const today = new Date().toISOString().slice(0, 10) === date.toISOString().slice(0, 10);
  return `${today ? "today" : dayFormat.format(date)}, ${timeFormat.format(date)} UTC`;
}

/** Which panel the address asks for: a flow, a connection to change, or nothing. */
export function panelOf(value: string | string[] | undefined): { flow: Flow } | { change: Kind } | null {
  if (typeof value !== "string") return null;
  if (value.startsWith("change-")) {
    const kind = value.slice(7);
    return ["wordpress", "webflow", "github", "gitlab", "bitbucket"].includes(kind) ? { change: kind as Kind } : null;
  }
  if (value === "github" || value === "gitlab" || value === "bitbucket") return { flow: "repository" };
  return (FLOWS as string[]).includes(value) ? { flow: value as Flow } : null;
}

const flowOf = (kind: Kind): Flow => (isRepositoryKind(kind) ? "repository" : (kind as Flow));

export default function WebsiteView({ data, base, panel, notice, preview = false }: { data: WebsiteScreen; base: string; panel: ReturnType<typeof panelOf>; notice?: string | string[]; preview?: boolean }) {
  const { connections } = data;
  const here = `${base}/settings/website`;
  // After a host's own screen, the repository to choose is waiting: its panel opens by itself.
  const open = data.pending ? { flow: "repository" as Flow } : panel;
  const connectedFlows = new Set(connections.map((connection) => flowOf(connection.kind)));
  if (data.contentApi.keys.length || data.contentApi.settings) connectedFlows.add("api");

  return (
    <div className={styles.screen}>
      <PageHeader
        eyebrow="Settings"
        title="Website"
        meta={connections.length ? `Approved drafts go to ${connections.map((connection) => KIND_NAMES[connection.kind]).join(" and ")}, as drafts.` : "Where approved drafts go, and the search data we read."}
      />
      <Notice text={notice} />

      {connections.length > 0 && (
        <div id="connected" className={styles.connected}>
          {connections.map((connection) => (
            <Connected key={connection.kind} data={data} connection={connection} base={base} preview={preview} />
          ))}
        </div>
      )}

      <Card id="where" title={connections.length ? "Connect another place" : "Where is your site built?"}>
        {!connections.length && (
          <p className={styles.small} style={{ marginBottom: "0.75rem" }}>
            Connect it once: approved drafts then arrive there as drafts, and nothing is published until you publish it.
          </p>
        )}
        <ul className={styles.choices}>
          {CHOICES.filter((choice) => choice.flow !== "api" || data.org.plan !== "local").map((choice) => (
            <li key={choice.flow}>
              <Link href={`${here}?connect=${choice.flow}`} className={styles.choice} scroll={false}>
                <span className={styles.choiceName}>
                  {choice.name}
                  {connectedFlows.has(choice.flow) && <Pill tone="green">Connected</Pill>}
                </span>
                <span className={styles.choiceNote}>{choice.note}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>

      {data.org.plan === "local" ? <OwnSearchData /> : <SearchData data={data} preview={preview} />}

      {data.org.plan !== "local" && <Card id="api">
        <details className={styles.developers} open={Boolean(data.contentApi.keys.length || data.contentApi.settings)}>
          <summary>For developers: the content API</summary>
          <ContentApi data={data} preview={preview} />
        </details>
      </Card>}

      {open && (
        <SidePanel title={panelTitle(open)} eyebrow="Connect your website" close={here} wide={"flow" in open && open.flow === "repository" && Boolean(data.pending)}>
          {"change" in open ? <ChangeFlow data={data} kind={open.change} preview={preview} /> : <FlowBody data={data} flow={open.flow} base={base} preview={preview} />}
        </SidePanel>
      )}
    </div>
  );
}

function panelTitle(open: { flow: Flow } | { change: Kind }) {
  if ("change" in open) return `Change ${KIND_NAMES[open.change]}`;
  return { wordpress: "WordPress", webflow: "Webflow", repository: "A code repository", api: "My own code (API)", other: "Something else" }[open.flow];
}

/* ---------- Connected ---------- */

function Connected({ data, connection, base, preview }: { data: WebsiteScreen; connection: ConnectionView; base: string; preview: boolean }) {
  const slug = data.org.slug;
  const kind = connection.kind;
  const can = !preview;
  return (
    <Card>
      <div className={styles.connectedHead}>
        <p className={styles.connectedName}>{KIND_NAMES[kind]}</p>
        {connection.ok === false ? <Pill tone="red">Not working</Pill> : <Pill tone="green">Working</Pill>}
        <span className={styles.small}>
          {connection.checkedAt ? `${connection.ok === false ? "Tried" : "Reached"} ${when(connection.checkedAt)}` : ""}
        </span>
      </div>
      {connection.detail && <p className={styles.text}>{connection.detail}</p>}
      <Facts connection={connection} />
      {can && (
        <div className={styles.buttons}>
          {(kind === "wordpress" || kind === "webflow") && (
            <form action={sendTestDraftAction} className={styles.inlineForm}>
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="kind" value={kind} />
              <Submit variant="secondary" size="sm" pending="Sending a test draft…">
                Send a test draft
              </Submit>
            </form>
          )}
          <form action={checkSiteAction} className={styles.inlineForm}>
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="kind" value={kind} />
            <Submit variant={isRepositoryKind(kind) ? "secondary" : "quiet"} size="sm" pending="Checking…">
              Check it now
            </Submit>
          </form>
          {connection.ok === false && isRepositoryKind(kind) && data.apps[kind] && (
            <ConnectButton slug={slug} provider={kind} variant="secondary">
              Connect {KIND_NAMES[kind]} again
            </ConnectButton>
          )}
          <Link href={`${base}/settings/website?connect=change-${kind}`} className={buttonClass("quiet", "sm")} scroll={false}>
            Change
          </Link>
          <form action={removeSiteAction} className={styles.inlineForm}>
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="kind" value={kind} />
            <Submit variant="quiet" size="sm" pending="Removing…">
              Remove
            </Submit>
          </form>
        </div>
      )}
    </Card>
  );
}

function Facts({ connection }: { connection: ConnectionView }) {
  const settings = connection.settings;
  const rows: [string, string][] =
    connection.kind === "wordpress"
      ? [
          ["Site", String(settings.url ?? "")],
          ["User", `${String(settings.user ?? "")}${settings.name ? ` (${String(settings.name)})` : ""}`],
        ]
      : connection.kind === "webflow"
        ? [
            ["Collection", String(settings.collection ?? settings.collectionId ?? "")],
            ...(settings.site ? ([["Site", String(settings.site)]] as [string, string][]) : []),
            ...(settings.images === false
              ? ([["Images", "not sent: the token can't reach the site's assets"]] as [string, string][])
              : settings.coverIn
                ? ([["Cover", `in ${String(settings.coverIn)}`]] as [string, string][])
                : []),
          ]
        : [
            [connection.kind === "gitlab" ? "Project" : "Repository", String(settings.repository ?? "")],
            ["Branch", String(settings.base ?? "")],
            ["Folder", settings.folder ? String(settings.folder) : "found from the posts already there"],
            ["As", settings.format === "html" ? "static pages" : "Markdown posts"],
          ];
  const through =
    connection.kind === "github" && typeof settings.installationId === "number"
      ? `${instance.name}'s GitHub App${settings.account ? `, on ${String(settings.account)}` : ""}: no token is kept; each draft uses one that lasts an hour.`
      : isRepositoryKind(connection.kind) && connection.kind !== "github"
        ? `${KIND_NAMES[connection.kind]}'s own screen${settings.account ? `, by ${String(settings.account)}` : ""}: its access is kept sealed.`
        : null;
  return (
    <dl className={styles.facts}>
      {rows.map(([label, value]) => (
        <div key={label} style={{ display: "contents" }}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
      <dt>{through ? "Through" : connection.kind === "wordpress" ? "Application password" : "Token"}</dt>
      <dd>{through ?? <span className={styles.mono}>{connection.hint} (kept sealed, never shown)</span>}</dd>
    </dl>
  );
}

/* ---------- The guided flows ---------- */

function Step({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <li className={styles.step}>
      <h3 className={styles.stepTitle}>{title}</h3>
      {children}
    </li>
  );
}

function FlowBody({ data, flow, base, preview }: { data: WebsiteScreen; flow: Flow; base: string; preview: boolean }) {
  const slug = data.org.slug;
  const existing = (kind: Kind) => data.connections.find((connection) => connection.kind === kind);
  if (flow === "wordpress" || flow === "webflow") {
    const connection = existing(flow);
    if (connection) return <AlreadyConnected kind={flow} base={base} />;
  }
  switch (flow) {
    case "wordpress":
      return (
        <ol className={styles.steps}>
          <Step title="Open your profile in WordPress">
            <p className={styles.text}>Sign in to your site&apos;s admin, then Users → Profile. Scroll to Application Passwords near the bottom.</p>
            <StepPicture name="wp-profile" />
          </Step>
          <Step title="Make an application password">
            <p className={styles.text}>
              Name it {instance.name} and choose Add New Application Password. WordPress shows it once: copy it. It isn&apos;t the password you sign in with, and you can revoke it there any time.
            </p>
            <StepPicture name="wp-password" />
          </Step>
          <Step title="Paste it here">
            <p className={styles.small}>The user must be able to write posts and upload files: an author, editor or administrator.</p>
            <SiteForm kind="wordpress" slug={slug} preview={preview} />
          </Step>
        </ol>
      );
    case "webflow":
      return (
        <ol className={styles.steps}>
          <Step title="Open your site's API access">
            <p className={styles.text}>In Webflow, open the site&apos;s settings, then Apps &amp; integrations, and scroll to API access.</p>
            <StepPicture name="webflow-settings" />
          </Step>
          <Step title="Make a token">
            <p className={styles.text}>
              Generate an API token named {instance.name} with CMS: read and write, Sites: read-only, and Assets: read and write (for the cover and charts). Copy it: Webflow shows it once. A
              token&apos;s permissions can&apos;t change later; make a new one if you need to.
            </p>
            <StepPicture name="webflow-token" />
          </Step>
          <Step title="Paste it here">
            <SiteForm kind="webflow" slug={slug} preview={preview} />
          </Step>
        </ol>
      );
    case "repository":
      return <RepositoryFlow data={data} base={base} preview={preview} />;
    case "api":
      return (
        <ol className={styles.steps}>
          <Step title="Make a key">
            <p className={styles.text}>A key reads this brand&apos;s approved articles and nothing else. It&apos;s shown once: put it in your site&apos;s environment, never in its code.</p>
            {!preview && <MakeKey slug={slug} full={data.contentApi.keys.length >= 2} />}
          </Step>
          <Step title="Read the articles in your site's code">
            <p className={styles.text}>
              When the site is built, or on its server, its code asks for the approved articles and keeps its own copy of each image, so the articles are in the pages&apos; HTML where AI
              crawlers read them. How, with examples:{" "}
              <Link href="/docs/content-api" className={styles.link}>
                the API&apos;s docs
              </Link>
              .
            </p>
          </Step>
          <Step title="Say where they live, and how to rebuild">
            <p className={styles.text}>Where an article is on your site (so the daily run finds it live), and a build hook we call when one is approved.</p>
            {!preview && <ApiSettingsForm slug={slug} address={data.contentApi.settings?.articleAddress ?? null} hookHint={data.contentApi.settings?.hookHint ?? null} suggestion={data.contentApi.suggestion} />}
          </Step>
        </ol>
      );
    case "other":
      return (
        <div className={styles.connected}>
          <p className={styles.text}>
            Nothing to connect. Each approved draft downloads as a Word document from its page in Content, with its images, ready to paste into Squarespace, Wix, Shopify or any site builder.
          </p>
          <p className={styles.text}>
            Then mark it live on the draft&apos;s page once it&apos;s published, so the daily run tracks it. Your site&apos;s llms.txt can still be put in place:{" "}
            <Link href={`${base}/health/llms`} className={styles.link}>
              Site health → llms.txt
            </Link>{" "}
            says how for your kind of site.
          </p>
          <div className={styles.buttons}>
            <Link href={`${base}/content`} className={buttonClass("secondary", "sm")}>
              Go to Content
            </Link>
          </div>
        </div>
      );
  }
}

function AlreadyConnected({ kind, base }: { kind: Kind; base: string }) {
  return (
    <div className={styles.connected}>
      <p className={styles.text}>{KIND_NAMES[kind]} is connected already.</p>
      <div className={styles.buttons}>
        <Link href={`${base}/settings/website?connect=change-${kind}`} className={buttonClass("secondary", "sm")} scroll={false}>
          Change it
        </Link>
      </div>
    </div>
  );
}

const CONSENT: Record<RepositoryKind, string> = {
  github: `On GitHub's screen you pick the repositories ${instance.name}'s app may reach. It writes branches and opens pull requests there, nothing else; no token is kept here.`,
  gitlab: `GitLab asks you to let ${instance.name} use its API for you (the narrowest scope that can open merge requests). Then you choose the project.`,
  bitbucket: `Bitbucket asks you to let ${instance.name} write to your repositories and open pull requests. Then you choose the repository.`,
};

function RepositoryFlow({ data, base, preview }: { data: WebsiteScreen; base: string; preview: boolean }) {
  const slug = data.org.slug;
  const repository = data.connections.find((connection) => isRepositoryKind(connection.kind));
  if (data.pending && isRepositoryKind(data.pending.provider)) return <ChooseRepository data={data} provider={data.pending.provider} preview={preview} />;
  if (repository) {
    return (
      <div className={styles.connected}>
        <p className={styles.text}>
          Drafts go to one repository, and yours is on {KIND_NAMES[repository.kind]}. To use another, remove it first.
        </p>
        <div className={styles.buttons}>
          <Link href={`${base}/settings/website?connect=change-${repository.kind}`} className={buttonClass("secondary", "sm")} scroll={false}>
            Change its branch or folder
          </Link>
        </div>
      </div>
    );
  }
  const hosts = (["github", "gitlab", "bitbucket"] as RepositoryKind[]).filter((kind) => data.apps[kind]);
  return (
    <ol className={styles.steps}>
      <Step title="Choose where it is">
        <p className={styles.text}>Drafts arrive as {hosts.length ? "pull requests (merge requests on GitLab)" : "pull requests"}: a page in the folder your site keeps its posts in, with its images beside the others.</p>
        {hosts.length > 0 && !preview && (
          <div className={styles.connected}>
            {hosts.map((kind) => (
              <div key={kind} className={styles.source}>
                <div className={styles.buttons}>
                  <ConnectButton slug={slug} provider={kind}>
                    Connect {KIND_NAMES[kind]}
                  </ConnectButton>
                  {kind === "github" && (
                    <ConnectButton slug={slug} provider="github" installed variant="quiet">
                      Already installed? Choose a repository
                    </ConnectButton>
                  )}
                </div>
                <p className={styles.small}>{CONSENT[kind]}</p>
              </div>
            ))}
          </div>
        )}
      </Step>
      <Step title="Choose the repository, its branch and folder">
        <p className={styles.text}>Back here after {hosts.length ? "the host's screen" : "the token"}: the repository, the branch pull requests go to, and where posts live (found from the posts already there if you leave it).</p>
      </Step>
      {!preview && (
        <li className={styles.step}>
          <details open={!hosts.length}>
            <summary className={styles.link} style={{ cursor: "pointer", fontSize: 13.5 }}>
              {hosts.length ? "Use a GitHub token instead" : "With a GitHub token"}
            </summary>
            <p className={styles.small} style={{ margin: "0.5rem 0" }}>
              A fine-grained token for just this repository, with Contents: read and write and Pull requests: read and write.
            </p>
            <SiteForm kind="github" slug={slug} preview={preview} />
          </details>
        </li>
      )}
    </ol>
  );
}

function ChooseRepository({ data, provider, preview }: { data: WebsiteScreen; provider: RepositoryKind; preview: boolean }) {
  const pending = data.pending!;
  const only = pending.choices.length === 1 ? pending.choices[0] : null;
  if (preview) return null;
  return (
    <div className={styles.connected}>
      <form action={chooseRepositoryAction} className={styles.form} autoComplete="off">
        <input type="hidden" name="slug" value={data.org.slug} />
        <input type="hidden" name="provider" value={provider} />
        <label className={styles.field}>
          {provider === "gitlab" ? "Project" : "Repository"}
          {pending.account ? ` (${KIND_NAMES[provider]}: ${pending.account})` : ""}
          <select name="repository" required defaultValue={only?.id ?? ""} className={styles.input}>
            {!only && (
              <option value="" disabled>
                Choose one of {pending.choices.length}
              </option>
            )}
            {pending.choices.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.name}
                {choice.private ? " (private)" : ""}
              </option>
            ))}
          </select>
        </label>
        <RepositoryFields kind={provider} settings={{}} branch={only?.branch} />
        <p className={styles.small}>Choose within 30 minutes. It&apos;s checked with {KIND_NAMES[provider]} before it&apos;s kept.</p>
        <div className={styles.buttons}>
          <Submit pending="Checking…">Check and connect</Submit>
        </div>
      </form>
      <form action={cancelConnectAction}>
        <input type="hidden" name="slug" value={data.org.slug} />
        <Submit variant="quiet" size="sm" pending="Stopping…">
          Stop
        </Submit>
      </form>
    </div>
  );
}

function ChangeFlow({ data, kind, preview }: { data: WebsiteScreen; kind: Kind; preview: boolean }) {
  const connection = data.connections.find((item) => item.kind === kind);
  if (!connection) return <p className={styles.text}>{KIND_NAMES[kind]} isn&apos;t connected.</p>;
  return (
    <div className={styles.connected}>
      <Facts connection={connection} />
      <hr className={styles.divider} />
      <SiteForm kind={kind} slug={data.org.slug} connection={connection} preview={preview} />
    </div>
  );
}

/** The fields for a connection, new or changed; checked with the site, then kept sealed. */
function SiteForm({ kind, slug, connection, preview }: { kind: Kind; slug: string; connection?: ConnectionView; preview: boolean }) {
  if (preview) return null;
  const settings = connection?.settings ?? {};
  // A repository connected with a button: only its branch, folder and format change.
  const button = connection && isRepositoryKind(kind) && (kind !== "github" || typeof settings.installationId === "number");
  return (
    <form action={saveSiteAction} className={styles.form} autoComplete="off">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="kind" value={kind} />
      {connection && <input type="hidden" name="flow" value="change" />}
      {kind === "wordpress" && (
        <>
          <label className={styles.field}>
            Site address
            <input name="url" type="url" required defaultValue={String(settings.url ?? "")} className={styles.input} placeholder="https://example.com" />
          </label>
          <label className={styles.field}>
            WordPress user name
            <input name="user" required defaultValue={String(settings.user ?? "")} className={styles.input} autoComplete="off" />
          </label>
          <label className={styles.field}>
            Application password
            <input name="password" type="password" required={!connection} className={styles.input} autoComplete="new-password" placeholder={connection ? "Blank keeps the saved one" : "abcd efgh ijkl mnop qrst uvwx"} />
          </label>
        </>
      )}
      {kind === "webflow" && (
        <>
          <label className={styles.field}>
            Site API token
            <input name="token" type="password" required={!connection} className={styles.input} autoComplete="new-password" placeholder={connection ? "Blank keeps the saved one" : undefined} />
          </label>
          <label className={styles.field}>
            Collection id <span className={styles.hint}>Only if the site has more than one blog</span>
            <input name="collection" defaultValue={String(settings.collectionId ?? "")} className={styles.input} placeholder="Optional" />
          </label>
          <label className={styles.field}>
            Image field for the cover <span className={styles.hint}>Only if it isn&apos;t the main image</span>
            <input name="imageField" defaultValue={String(settings.imageField ?? "")} className={styles.input} placeholder="Optional, such as Main Image" />
          </label>
        </>
      )}
      {kind === "github" && !button && (
        <>
          <label className={styles.field}>
            Repository
            <input name="repository" required defaultValue={String(settings.repository ?? "")} className={styles.input} placeholder="owner/name" />
          </label>
          <label className={styles.field}>
            Token
            <input name="token" type="password" required={!connection || typeof settings.installationId === "number"} className={styles.input} autoComplete="new-password" placeholder={connection ? "Blank keeps the saved one" : "github_pat_…"} />
          </label>
        </>
      )}
      {kind === "github" && button && <input type="hidden" name="repository" value={String(settings.repository ?? "")} />}
      {isRepositoryKind(kind) && <RepositoryFields kind={kind} settings={settings} />}
      {button && <p className={styles.small}>The repository stays the one chosen on {KIND_NAMES[kind]}. To use another, remove this and connect again.</p>}
      <p className={styles.small}>It&apos;s checked with the site first, then kept sealed; nobody sees it again.</p>
      <div className={styles.buttons}>
        <Submit pending="Checking…">{connection ? "Check and save" : "Check and connect"}</Submit>
      </div>
    </form>
  );
}

function RepositoryFields({ kind, settings, branch }: { kind: RepositoryKind; settings: Record<string, unknown>; branch?: string | null }) {
  return (
    <>
      <label className={styles.field}>
        Branch for {REQUEST_NAMES[kind]}s
        <input name="base" defaultValue={String(settings.base ?? "")} className={styles.input} placeholder={branch ? `${branch} (the main branch)` : "The repository's main branch"} />
      </label>
      <label className={styles.field}>
        Folder for posts
        <input name="folder" defaultValue={String(settings.folder ?? "")} className={styles.input} placeholder="Found from the posts already there" />
      </label>
      <label className={styles.field}>
        Pages as
        <select name="format" defaultValue={settings.format === "html" ? "html" : "markdown"} className={styles.input}>
          <option value="markdown">Markdown posts (most blogs in a repository)</option>
          <option value="html">Static HTML pages</option>
        </select>
      </label>
    </>
  );
}

/** "Connect GitHub" and the like: off to the host's own screen. */
function ConnectButton({ slug, provider, installed = false, children, variant = "primary" }: { slug: string; provider: RepositoryKind; installed?: boolean; children: ReactNode; variant?: "primary" | "secondary" | "quiet" }) {
  return (
    <form action={startConnectAction} className={styles.inlineForm}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="provider" value={provider} />
      {installed && <input type="hidden" name="installed" value="on" />}
      <Submit variant={variant} size="sm" pending={`Opening ${KIND_NAMES[provider]}…`}>
        {children}
      </Submit>
    </form>
  );
}

/* ---------- Search data ---------- */

/** In local mode the kit reads Google with the person's own service account, set up as its commands need it. */
function OwnSearchData() {
  return (
    <Card id="search-data" title="Search data">
      <p className={styles.text}>
        Google Search Console and Analytics are read with a service account of your own: name its key file in the workspace&apos;s .env, and your property under search_console: and analytics: in answerkit.yaml. <code>npx answerkit doctor</code> says whether it works.
      </p>
    </Card>
  );
}

const SYNC_WORDS = (sync: { status: string; at: string; error?: string; rows?: number } | undefined) =>
  !sync ? null : sync.status === "ok" ? `Last read ${when(sync.at)}.` : `The last read, ${when(sync.at)}, failed: ${sync.error ?? "Google didn't answer"}.`;

function SearchData({ data, preview }: { data: WebsiteScreen; preview: boolean }) {
  const search = data.search;
  const slug = data.org.slug;
  const site = data.org.website?.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "") ?? null;
  const source = (key: "searchConsole" | "analytics") => {
    const value = search[key];
    const name = key === "searchConsole" ? "Google Search Console" : "Google Analytics";
    const sync = SYNC_WORDS(search.lastSync[key === "searchConsole" ? "gsc" : "ga4"]);
    return (
      <div className={styles.source}>
        <div className={styles.sourceHead}>
          <p className={styles.sourceName}>{name}</p>
          {value ? <Pill tone="green">Connected</Pill> : <Pill>Not connected</Pill>}
          {value && <span className={styles.small}>{key === "analytics" ? `Property ${value}` : value}</span>}
        </div>
        {value ? (
          <>
            {sync && <p className={styles.small}>{sync}</p>}
            {!preview && (
              <form action={disconnectSearchDataAction}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="source" value={key} />
                <Submit variant="quiet" size="sm" pending="Disconnecting…">
                  Disconnect
                </Submit>
              </form>
            )}
          </>
        ) : (
          <>
            <p className={styles.small}>
              {key === "searchConsole"
                ? "In Search Console: Settings → Users and permissions → Add user, with the address above and Restricted permission."
                : "In Analytics: Admin → Property access management → Add users, with the address above as a Viewer."}
            </p>
            <StepPicture name={key === "searchConsole" ? "gsc-users" : "ga-access"} />
            {!preview && (
              <form action={connectSearchDataAction} className={styles.inline}>
                <input type="hidden" name="slug" value={slug} />
                <input type="hidden" name="source" value={key} />
                <label className={styles.field}>
                  {key === "searchConsole" ? "Property" : "Property ID"}
                  <input
                    name="property"
                    className={styles.input}
                    required={key === "analytics"}
                    inputMode={key === "analytics" ? "numeric" : undefined}
                    placeholder={key === "searchConsole" ? (site ? `${site} (leave blank for your site)` : "acme.com") : "412345678"}
                  />
                </label>
                <Submit variant="secondary" pending="Checking with Google…">
                  Check and connect
                </Submit>
              </form>
            )}
          </>
        )}
      </div>
    );
  };
  return (
    <Card id="search-data" title="Search data">
      <p className={styles.small} style={{ marginBottom: "0.75rem" }}>
        Your pages&apos; clicks from Google, and the visits AI assistants send: shown on each article and on every fix that&apos;s done. Read once a day; nothing is changed in your accounts.
      </p>
      {search.account ? (
        <>
          <div className={styles.account}>
            <span className={styles.small}>Add this address to each:</span>
            <code id="service-account">{search.account}</code>
            <CopyButton target="service-account" label="Copy" variant="quiet" />
          </div>
          <hr className={styles.divider} />
          {source("searchConsole")}
          <hr className={styles.divider} />
          {source("analytics")}
        </>
      ) : (
        <p className={styles.text}>Search data can&apos;t be connected from here yet. Reply to any of our emails and we&apos;ll connect it for you.</p>
      )}
    </Card>
  );
}

/* ---------- For developers: the content API ---------- */

function ContentApi({ data, preview }: { data: WebsiteScreen; preview: boolean }) {
  const { org, contentApi: api } = data;
  const settings = api.settings;
  return (
    <div className={styles.connected}>
      <p className={styles.small}>
        For a site built with code (Next.js, Astro or anything else) on any host: its code reads your approved articles from us.{" "}
        <Link href="/docs/content-api" className={styles.link}>
          The API&apos;s docs
        </Link>
      </p>
      <p className={styles.subhead}>Keys</p>
      {api.keys.length ? (
        <ul className={styles.keys}>
          {api.keys.map((key) => (
            <li key={key.id}>
              <span>
                Key ending <span className={styles.mono}>{key.hint}</span>, made {when(key.createdAt)}
                {key.usedAt ? `, last used ${when(key.usedAt)}` : ", not used yet"}
              </span>
              {!preview && (
                <form action={withdrawApiKeyAction}>
                  <input type="hidden" name="slug" value={org.slug} />
                  <input type="hidden" name="key" value={key.id} />
                  <Submit variant="quiet" size="sm" pending="Withdrawing…">
                    Withdraw
                  </Submit>
                </form>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.small}>No key yet. A key reads this brand&apos;s approved articles and nothing else.</p>
      )}
      {!preview && <MakeKey slug={org.slug} full={api.keys.length >= 2} />}
      <p className={styles.subhead}>Where your articles live, and the build hook</p>
      {settings && (
        <dl className={styles.facts}>
          <dt>Articles at</dt>
          <dd>{settings.articleAddress ?? "not set (the daily run can't find them live; set it below)"}</dd>
          <dt>Build hook</dt>
          <dd>{settings.hookHint ? <span className={styles.mono}>{settings.hookHint} (kept sealed, never shown)</span> : "none"}</dd>
          {settings.hookCalledAt && (
            <>
              <dt>Last called</dt>
              <dd>
                {when(settings.hookCalledAt)}: {settings.hookDetail}
              </dd>
            </>
          )}
          <dt>In the API</dt>
          <dd>
            {plural(api.articles, "approved article")}
            {settings.changedAt ? `; last changed ${when(settings.changedAt)}` : ""}
          </dd>
        </dl>
      )}
      {!preview && <ApiSettingsForm slug={org.slug} address={settings?.articleAddress ?? null} hookHint={settings?.hookHint ?? null} suggestion={api.suggestion} />}
      {settings && !preview && (
        <div className={styles.buttons}>
          {settings.hookHint && (
            <>
              <form action={testHookAction}>
                <input type="hidden" name="slug" value={org.slug} />
                <Submit variant="secondary" size="sm" pending="Calling…">
                  Send a test call
                </Submit>
              </form>
              <NewSigningSecret slug={org.slug} />
            </>
          )}
          <form action={removeApiAction}>
            <input type="hidden" name="slug" value={org.slug} />
            <Submit variant="quiet" size="sm" pending="Removing…">
              Remove the API
            </Submit>
          </form>
        </div>
      )}
    </div>
  );
}
