import Link from "next/link";
import type { ReactNode } from "react";
import CopyButton from "@/components/portal/ui/CopyButton";
import Submit from "@/components/portal/ui/Submit";
import { buttonClass, Card, EmptyState, Pill } from "@/components/portal/ui/parts";
import { dayWords, plural } from "@/components/portal/visibility/parts";
import { isRepositoryKind } from "@/hosted/connections.ts";
import type { HealthScreen } from "@/hosted/health.ts";
import { forwardRules } from "@/hosted/hosted-llms.ts";
import { hostedLlmsAction } from "@/lib/server/site-actions";
import styles from "./health.module.css";
import { instance } from "@/instance.config";

/* ---------------------------------------------------------------
   Site health → llms.txt: its state as one card (not
   written yet; current; out of date, and why; found on the site or
   not); how it reaches the site for the way this site is connected;
   the file, with Copy and Download; and "Serve it from Growth
   Avenue", moved here from the Website page.
   --------------------------------------------------------------- */

const DUE_WORDS = (due: string) =>
  due === "a crawl newer than the file"
    ? "the site was crawled again since it was written"
    : due === "there's a crawl and no llms.txt yet"
      ? "there's a crawl to write it from"
      : due.endsWith(" went live")
        ? `${due.replace(/ went live$/, "").replace(/^https?:\/\/(www\.)?/, "")} went live and isn't listed yet`
        : due;

export default function LlmsView({ data, base, preview = false }: { data: HealthScreen; base: string; preview?: boolean }) {
  const llms = data.llms;
  if (!llms) return null;
  const { status, text, full } = llms;
  if (text === null) {
    return (
      <EmptyState title="Not written yet">
        llms.txt is written after the site&apos;s first audit, from its pages and what you&apos;ve told us about the business, then kept current: after each weekly crawl, and when a new
        article goes live.
      </EmptyState>
    );
  }
  const onSite = status.onSite;
  const download = `${base}/health/llms/download`;
  return (
    <div className={styles.columns}>
      <div className={styles.stack}>
        <Card title="Where it stands">
          <div className={styles.state}>
            {status.due ? <Pill tone="amber">Out of date</Pill> : <Pill tone="green">Current</Pill>}
            <p className={styles.stateText}>
              {status.due ? `Written ${status.writtenAt ? dayWords(status.writtenAt) : ""}; ${DUE_WORDS(status.due)}. The next run writes it again.` : `Written ${status.writtenAt ? dayWords(status.writtenAt) : ""}, with ${plural(status.links, "link")}.`}
              {full ? ` llms-full.txt has ${plural(full.pages, "page")} in full, ${Math.max(1, Math.round(full.bytes / 1024)).toLocaleString("en")} KB.` : ""}
            </p>
          </div>
          <div className={styles.state} style={{ marginTop: "0.6rem" }}>
            {!onSite ? (
              <Pill>Not checked yet</Pill>
            ) : !onSite.found ? (
              <Pill tone="red">Not on your site</Pill>
            ) : onSite.same ? (
              <Pill tone="green">On your site</Pill>
            ) : (
              <Pill tone="amber">On your site, older</Pill>
            )}
            <p className={styles.stateText}>
              {!onSite
                ? "The next audit looks for it at /llms.txt on your site."
                : !onSite.found
                  ? `The audit of ${dayWords(onSite.day)} found nothing at ${onSite.url.replace(/^https?:\/\//, "")}. Put it there (below).`
                  : onSite.same
                    ? `The audit of ${dayWords(onSite.day)} found this file at ${onSite.url.replace(/^https?:\/\//, "")}.`
                    : `The audit of ${dayWords(onSite.day)} found a different file at ${onSite.url.replace(/^https?:\/\//, "")}. Replace it with this one.`}
            </p>
          </div>
        </Card>
        <Card
          title="The file"
          action={
            <div className={styles.buttons} style={{ marginTop: 0 }}>
              <CopyButton target="llms-file" label="Copy" />
              <a href={`${download}?file=text`} className={buttonClass("secondary", "sm")} download>
                Download
              </a>
              {full && (
                <a href={`${download}?file=full`} className={buttonClass("quiet", "sm")} download>
                  llms-full.txt
                </a>
              )}
            </div>
          }
        >
          <p className={styles.small} style={{ marginBottom: "0.6rem" }}>
            A plain-text summary of your site for AI assistants (llmstxt.org): what the business does, and links to the pages that answer buyers&apos; questions.
          </p>
          <pre id="llms-file" className={styles.file}>
            {text}
          </pre>
          {llms.truncated && <p className={styles.small}>The file is longer than this page shows: Download has all of it.</p>}
        </Card>
      </div>
      <div className={styles.stack}>
        <Card title="Putting it on your site">
          <p className={styles.small} style={{ marginBottom: "0.6rem" }}>
            At /llms.txt on your site, beside robots.txt.
          </p>
          {llms.install ? <Ways data={data} base={base} /> : <p className={styles.small}>Whoever manages the website on your account puts it on the site; this page shows them how.</p>}
        </Card>
        {llms.install && data.rights.plan && data.org.plan !== "local" && <Hosted data={data} preview={preview} />}
      </div>
    </div>
  );
}

/** How it gets there, for each kind of site: the connected one first. */
function Ways({ data, base }: { data: HealthScreen; base: string }) {
  const llms = data.llms!;
  const kinds = llms.install?.kinds ?? [];
  const ways: { key: string; label: string; connected: boolean; body: ReactNode }[] = [
    {
      key: "wordpress",
      label: "WordPress",
      connected: kinds.includes("wordpress"),
      body: (
        <>
          The free{" "}
          <a href={llms.plugin.source} target="_blank" rel="noreferrer noopener" className={styles.link}>
            {llms.plugin.name} plugin
          </a>{" "}
          makes llms.txt and llms-full.txt from the site&apos;s live content, so a new post is listed as it&apos;s published. If Yoast SEO or Rank Math already make one, keep one of the two.
        </>
      ),
    },
    {
      key: "webflow",
      label: "Webflow",
      connected: kinds.includes("webflow"),
      body: <>Site settings → SEO → LLMs.txt: upload the file. It&apos;s served once the site is published; upload it again when this page says it&apos;s out of date.</>,
    },
    {
      key: "repository",
      label: "A site from a repository",
      connected: kinds.some((kind) => isRepositoryKind(kind)),
      body: <>Add the file to the folder the site serves as it is, beside robots.txt: public/ for Next.js, Astro and Vite, static/ for Hugo and SvelteKit. Update it when this page says it&apos;s out of date.</>,
    },
  ];
  const others: [string, string][] = [
    ["A server, or a host with a file manager", "Upload it to the folder the site is served from, where robots.txt is."],
    ["Shopify", "A theme template named llms.txt.liquid holding the file's text; without one, Shopify serves its own."],
    ["Wix", "Wix makes its own (SEO & GEO → Tools and settings → llms.txt); pasting this text there replaces it."],
    ["Framer", "On the Pro and Enterprise plans: Site settings → Hosting → Files, uploaded as llms.txt."],
    ["Squarespace", `It can't hold the file: let ${instance.name} serve it (below).`],
  ];
  const connected = ways.filter((way) => way.connected);
  const rest = ways.filter((way) => !way.connected);
  const list = (items: { key: string; label: string; body: ReactNode }[]) => (
    <ul className={styles.ways}>
      {items.map((way) => (
        <li key={way.key}>
          <strong>{way.label}</strong>
          <span>{way.body}</span>
        </li>
      ))}
    </ul>
  );
  return (
    <>
      {connected.length ? (
        list(connected.map((way) => ({ ...way, label: `${way.label}, connected` })))
      ) : (
        <p className={styles.small}>
          <Link href={`${base}/settings/website`} className={styles.link}>
            Connect your site
          </Link>{" "}
          and this says exactly how for yours.
        </p>
      )}
      <details className={styles.more} open={!connected.length}>
        <summary>{connected.length ? "Other kinds of site" : "By kind of site"}</summary>
        {list([...rest, ...others.map(([label, body]) => ({ key: label, label, body }))])}
      </details>
    </>
  );
}

/** llms.txt from this server: the last resort, off by default, and said plainly to work only while the account does. */
function Hosted({ data, preview }: { data: HealthScreen; preview: boolean }) {
  const hosted = data.llms!.install!.hostedLlms;
  const toggle = (enabled: boolean) =>
    preview ? null : (
      <form action={hostedLlmsAction}>
        <input type="hidden" name="slug" value={data.org.slug} />
        <input type="hidden" name="enabled" value={enabled ? "on" : "off"} />
        <Submit variant={enabled ? "secondary" : "quiet"} size="sm" pending={enabled ? "Turning on…" : "Turning off…"}>
          {enabled ? `Serve it from ${instance.name}` : "Turn it off"}
        </Submit>
      </form>
    );
  return (
    <Card id="hosted" title={`Serve it from ${instance.name}`}>
      <p className={styles.small}>
        Only for a site that can&apos;t serve llms.txt itself. It works only while your account does: everything else we publish lives on your own site.
      </p>
      {hosted.enabled && hosted.url ? (
        <>
          <p className={styles.stateText} style={{ marginTop: "0.6rem" }}>
            <Pill tone="green">On</Pill> Your current llms.txt is served at:
          </p>
          <pre className={styles.code}>{hosted.url}</pre>
          {hosted.written.full && hosted.fullUrl && <p className={styles.small}>And llms-full.txt at {hosted.fullUrl}</p>}
          {!hosted.written.text && <p className={styles.small}>Not written yet: the next daily run writes it. Until then the address answers not found.</p>}
          <p className={styles.small} style={{ marginTop: "0.6rem" }}>
            Add one rule to your site so /llms.txt forwards there (a temporary redirect, 302, since this can be turned off):
          </p>
          <ul className={styles.ways}>
            {forwardRules(hosted.url).map((item) => (
              <li key={item.where}>
                <strong>{item.where}</strong>
                <pre className={styles.code}>{item.rule}</pre>
              </li>
            ))}
          </ul>
          <p className={styles.small}>Turning it off makes the address answer not found: take the rule out of your site first.</p>
          <div className={styles.buttons}>{toggle(false)}</div>
        </>
      ) : (
        <>
          <p className={styles.small} style={{ marginTop: "0.4rem" }}>
            Off.{hosted.key ? " Turned on again, it keeps the same address, so a rule already on your site works again." : ""}
          </p>
          <div className={styles.buttons}>{toggle(true)}</div>
        </>
      )}
    </Card>
  );
}
