import type { Metadata } from "next";
import type { ReactNode } from "react";
import { PageFrame, PageHeader, SectionHeader } from "@/components/site/PageFrame";
import { RichLink } from "@/components/site/Rich";
import { apiAddress, EXAMPLES, exampleCode, PER_MINUTE, VERIFY_HOOK, type ExampleFile } from "@/content/content-api";
import { siteUrl } from "@/lib/site-url";
import { instance } from "@/instance.config";

export const metadata: Metadata = {
  title: "The content API: your approved articles, for your site's own code",
  description:
    `For a site built with code on any host: read your approved articles from ${instance.name} when the site is built, keep your own copy of each image, and build again when an article changes.`,
  alternates: { canonical: "/docs/content-api" },
};

/* The content API's docs: how a site built with code reads its
   approved articles, with Next.js and Astro examples that are the very
   files the tests build sites from (content/content-api.ts). */

const API = apiAddress(siteUrl());

function Code({ children, label }: { children: string; label?: string }) {
  return (
    <figure className="mt-4 min-w-0">
      {label && <figcaption className="mb-2 font-mono text-[12px] text-ink-muted">{label}</figcaption>}
      <pre className="overflow-x-auto rounded-[16px] border border-obsidian/10 bg-paper p-5 font-mono text-[13px] leading-relaxed text-obsidian">
        <code>{children}</code>
      </pre>
    </figure>
  );
}

const files = (list: ExampleFile[]) => list.map((file) => <Code key={file.path} label={file.path}>{exampleCode(file, API)}</Code>);

function Block({ id, label, title, intro, children }: { id: string; label: string; title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="mx-auto mt-20 max-w-[1320px] px-5 sm:mt-24 sm:px-8">
      <SectionHeader id={id} label={label} title={title} intro={intro} />
      <div className="mt-8 max-w-[980px]">{children}</div>
    </section>
  );
}

const P = ({ children }: { children: ReactNode }) => <p className="mt-4 max-w-[72ch] text-[16px] leading-relaxed text-ink-soft">{children}</p>;
const M = ({ children }: { children: ReactNode }) => <code className="rounded-[6px] bg-paper px-1.5 py-0.5 font-mono text-[14px] text-obsidian">{children}</code>;

const FIELDS: [string, string][] = [
  ["slug", "The article's name in its address (lowercase letters, digits and hyphens)."],
  ["title", "The page's heading, for its <h1>."],
  ["metaTitle", "For the page's <title>."],
  ["description", "For the meta description."],
  ["language", "Such as en."],
  ["published", "The day it went live on your site, else the day the API first gave it (YYYY-MM-DD)."],
  ["modified", "The day its text last changed."],
  ["url", "Its address on your site, from the address you set; null when none is set."],
  ["html", "The body as HTML, without the heading; each chart after its table."],
  ["markdown", "The same as Markdown."],
  ["schema", "Its structured data (JSON-LD), for a <script type=\"application/ld+json\">; null when it has none."],
  ["cover", "The cover image, or null: name, kind, alt, width, height, src (where the HTML points: /article-images/<name>), url (where to fetch it, with the key)."],
  ["images", "The cover and every chart, the same way."],
];

const ANSWERS: [string, string][] = [
  ["200", "The articles, or the image (a PNG)."],
  ["304", "Nothing changed since you last read it (send the ETag you got back as If-None-Match)."],
  ["401", "No key, or one that was withdrawn."],
  ["403", "The request came from a page in a browser (it carried an Origin). Read the API on your server or when the site is built."],
  ["404", "No approved article by that name: it may never have been approved, been withdrawn, or be another brand's."],
  ["429", `Over ${PER_MINUTE} requests a minute for that key. Wait the seconds in Retry-After.`],
];

export default function ContentApiDocs() {
  return (
    <PageFrame>
      <PageHeader
        label="Docs · The content API"
        title="Your articles, in your site's own code."
        intro={`For a site built with code, on any host: when it's built, it reads your approved articles from ${instance.name} and keeps its own copy of each image. When an article is approved, changed or withdrawn, your host is told to build again.`}
      />

      <Block id="steps" label="Setting it up" title="Four steps, once.">
        <ol className="grid gap-4">
          {[
            <>
              On your brand&apos;s <b>Website</b> page, under <b>Your own code (API)</b>, make a key. Put it in your site&apos;s build settings as <M>CONTENT_API_KEY</M>: never in a
              page&apos;s code. A key reads your brand&apos;s approved articles and nothing else; you can have two, so one can replace the other, and a key withdrawn stops at once.
            </>,
            <>
              Say where your articles live, such as <M>https://example.com/blog/{"{slug}"}</M>. The daily run looks there for each approved article and records it as live, so its
              questions are asked again two, four and eight weeks later.
            </>,
            <>
              Add your host&apos;s build hook, if it has one (Netlify, Vercel, Cloudflare Pages, Render and most others do). We call it when an article is approved, changed or
              withdrawn, once per change. &ldquo;Send a test call&rdquo; tries it.
            </>,
            <>Add the code for your framework below. Your build reads the articles and copies their images; every article is in its page&apos;s HTML.</>,
          ].map((step, index) => (
            <li key={index} className="flex gap-4 text-[17px] leading-relaxed text-ink-soft">
              <span className="grid size-8 shrink-0 place-items-center rounded-full border border-obsidian/15 font-mono text-[13px] text-obsidian">{index + 1}</span>
              <span className="pt-0.5">{step}</span>
            </li>
          ))}
        </ol>
        <P>
          Why not in the browser: a key in a page&apos;s code is public, and an article loaded in the visitor&apos;s browser is invisible to AI crawlers, which read the page&apos;s HTML and run
          no scripts. The API gives pages in a browser no permission to call it.
        </P>
      </Block>

      {(["next", "astro"] as const).map((framework) => (
        <Block key={framework} id={`${framework}-title`} label="Example" title={EXAMPLES[framework].name} intro={EXAMPLES[framework].note}>
          <P>
            In <M>package.json</M>, build with <M>{EXAMPLES[framework].build}</M>, so the images are copied first. Add <M>public/article-images/</M> to <M>.gitignore</M>.
          </P>
          {files(EXAMPLES[framework].files)}
        </Block>
      ))}

      <Block id="requests-title" label="Anything else" title="The plain requests." intro="Any language that can make an HTTP request: send the key as a bearer token.">
        <Code label="The list (each article in full with ?include=content)">{`curl -H "Authorization: Bearer $CONTENT_API_KEY" "${API}/articles?include=content"`}</Code>
        <Code label="One article">{`curl -H "Authorization: Bearer $CONTENT_API_KEY" ${API}/articles/<slug>`}</Code>
        <Code label="An image (cover.png, chart-1.png, chart-2.png …), to keep in your site">{`curl -H "Authorization: Bearer $CONTENT_API_KEY" -o cover.png ${API}/articles/<slug>/images/cover.png`}</Code>
        <P>
          The article&apos;s HTML and Markdown point at each image as <M>/article-images/&lt;name&gt;</M>. Keep the images somewhere else? Add <M>?images=/your/folder/</M> (or a full https
          address ending in /) to the request.
        </P>
        <h3 className="mt-10 text-[20px] font-semibold tracking-[-0.02em] text-obsidian">Each article</h3>
        <dl className="mt-4 grid gap-3 sm:grid-cols-[minmax(9rem,auto)_1fr]">
          {FIELDS.map(([name, about]) => (
            <div key={name} className="contents">
              <dt className="font-mono text-[14px] text-obsidian">{name}</dt>
              <dd className="text-[15px] leading-relaxed text-ink-soft">{about}</dd>
            </div>
          ))}
        </dl>
        <h3 className="mt-10 text-[20px] font-semibold tracking-[-0.02em] text-obsidian">Answers</h3>
        <dl className="mt-4 grid gap-3 sm:grid-cols-[5rem_1fr]">
          {ANSWERS.map(([status, about]) => (
            <div key={status} className="contents">
              <dt className="font-mono text-[14px] text-obsidian">{status}</dt>
              <dd className="text-[15px] leading-relaxed text-ink-soft">{about}</dd>
            </div>
          ))}
        </dl>
      </Block>

      <Block id="hook-title" label="The build hook" title="What we send." intro="A POST with a small JSON body, signed the Standard Webhooks way.">
        <Code label="The body">{`{
  "type": "articles.changed",
  "version": 7,
  "added": ["what-bookkeeping-costs"],
  "updated": [],
  "removed": [],
  "api": "${API}/articles",
  "at": "2026-12-21T09:30:00.000Z"
}`}</Code>
        <P>
          A host&apos;s build hook needs nothing more: the call starts a build. If the hook is your own endpoint, check each call came from us with the signing secret shown when you saved
          it. The headers <M>webhook-id</M>, <M>webhook-timestamp</M> and <M>webhook-signature</M> follow the Standard Webhooks specification, so its libraries work too. A test call has
          type <M>test</M>. If your host doesn&apos;t answer with a 2xx, the next daily run calls it again, with the same version and empty lists.
        </P>
        <Code label={VERIFY_HOOK.path}>{exampleCode(VERIFY_HOOK, API)}</Code>
        <P>
          The hook&apos;s address is kept sealed, like a sign-in, and we only call addresses on the public internet over https.
        </P>
      </Block>

      <Block id="leaving-title" label="Yours to keep" title="If you leave.">
        <P>
          Your site keeps everything it has built: the articles are in its pages and the images in its own folder, so nothing breaks if the account ends. The workspace download on
          your account&apos;s Setup page holds every article as well.{instance.links.talk && (
            <>
              {" "}
              Questions: <RichLink href={instance.links.talk}>talk to us</RichLink>.
            </>
          )}
        </P>
      </Block>
    </PageFrame>
  );
}
