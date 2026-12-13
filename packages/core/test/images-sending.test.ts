import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync, inflateRawSync } from "node:zlib";
import { after, describe, test } from "node:test";
import { bundleFiles, packWorkspace, unpackBundle } from "../src/hosted/bundle.ts";
import { chartable, chartSvg, coverSvg, makeImages, markdownTables, outgoingImages } from "../src/images/images.ts";
import { fontCharacters, fontPath, ImageRenderError, missingCharacters, rendererWorks, svgToPng } from "../src/images/png.ts";
import { refreshPlan, savePlan, loadPlan } from "../src/planning/plan.ts";
import { coverFields, publishToWebflow, publishToWordPress, type CmsImage } from "../src/publishing/cms.ts";
import { draftDocx } from "../src/publishing/docx.ts";
import { loadPublish, publishPiece } from "../src/publishing/publish.ts";
import { imageConventions, publishToRepo, repoConventions } from "../src/publishing/repo.ts";
import { staticPage } from "../src/publishing/static.ts";
import { initWorkspace } from "../src/workspace/init.ts";
import { parseDraft } from "../src/writing/draft.ts";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "answerkit-images-test-"));
after(() => fs.rmSync(temp, { recursive: true, force: true }));
const hasGit = spawnSync("git", ["--version"]).status === 0;
const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const md5 = (data: Buffer) => createHash("md5").update(data).digest("hex");
const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A .docx's parts, as bytes. */
function unzip(buffer: Buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let index = 0; index < count; index++) {
    const packed = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    files.set(name, inflateRawSync(buffer.subarray(start, start + packed)));
    offset += 46 + nameLength;
  }
  return files;
}

const TITLE = "What bookkeeping costs an online shop in 2026";
const COVER = coverSvg({ title: TITLE, brand: "Acme Books", colors: ["#5850ec"] });
const CHART = chartSvg(chartable({ head: ["Plan", "Price"], rows: [["Starter", "$49"], ["Growth", "$99"], ["Scale", "$199"]] })!, "#5850ec");
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/* ---------- PNG copies ---------- */

describe("PNG copies", () => {
  test("the same bytes on every computer: the bundled renderer and font, no system fonts", async () => {
    assert.deepEqual(await rendererWorks(), { ok: true });
    const cover = await svgToPng(COVER);
    assert.deepEqual([cover.width, cover.height], [1200, 630]);
    assert.ok(cover.png.subarray(0, 8).equals(PNG_SIGNATURE));
    assert.equal(cover.md5, md5(cover.png));
    assert.equal(cover.sha256, sha256(cover.png));
    // Pinned: CI renders these on Linux, macOS and Windows and must get these exact files.
    assert.equal(cover.sha256, "9a40c4300f45c8c9b4e312ca8c430f7163eb990f62de3992719818b0911f3d87");
    const chart = await svgToPng(CHART);
    assert.deepEqual([chart.width, chart.height], [960, 222]);
    assert.equal(chart.sha256, "332c638a53655f79fc905714023249823a43856400bb2098bd896400fa67fb95");
    assert.equal((await svgToPng(CHART)).sha256, chart.sha256, "the same again");
  });

  test("text the bundled font can't draw is refused, not drawn as boxes", async () => {
    const covered = fontCharacters(fs.readFileSync(fontPath("Geist-Regular.ttf")));
    assert.deepEqual(missingCharacters(coverSvg({ title: "Café prices: €49, “fair” and 50% off…", brand: "Acme", colors: [] }), covered), []);
    const arabic = coverSvg({ title: "كم تكلفة مسك الدفاتر", brand: "Acme", colors: [] });
    assert.ok(missingCharacters(arabic, covered).length > 0);
    await assert.rejects(svgToPng(arabic), (error: Error) => error instanceof ImageRenderError && /the bundled font \(Geist\) doesn't draw/.test(error.message));
  });

  test("the font's licence ships beside it", () => {
    assert.match(fs.readFileSync(fontPath("OFL.txt"), "utf8"), /SIL OPEN FONT LICENSE Version 1\.1/i);
  });
});

/* ---------- Word ---------- */

const BODY = `# ${TITLE}

Shops pay a monthly fee.

| Plan | Price |
|---|---|
| Starter | $49 |
| Growth | $99 |
| Scale | $199 |

| Situation | Typical cost |
|---|---|
| Solo | $0–$40 |
| Team | $40–$80 |

| Extra | Price |
|---|---|
| Payroll | $20 |
| Tax return | $150 |

The end.
`;

describe("Word documents", () => {
  const now = new Date("2026-12-13T10:00:00.000Z");
  const meta = { title: TITLE, description: "D" };
  const fake = (name: string) => Buffer.concat([PNG_SIGNATURE, Buffer.from(name)]);
  const images = [
    { kind: "cover" as const, alt: "The cover", png: fake("cover"), width: 1200, height: 630 },
    { kind: "chart" as const, alt: "Chart of plan prices", png: fake("chart-1"), width: 960, height: 222, table: 0 },
    { kind: "chart" as const, alt: "Chart of extras", png: fake("chart-2"), width: 960, height: 178, table: 2 },
  ];

  test("the cover under the title and each chart after its table, with alt text", () => {
    const files = unzip(draftDocx(meta, BODY, { piece: "p", now, images }));
    assert.deepEqual([...files.keys()].filter((name) => name.startsWith("word/media/")), ["word/media/image1.png", "word/media/image2.png", "word/media/image3.png"]);
    assert.ok(files.get("word/media/image2.png")!.equals(images[1].png));
    assert.match(files.get("[Content_Types].xml")!.toString(), /<Default Extension="png" ContentType="image\/png"\/>/);
    const rels = files.get("word/_rels/document.xml.rels")!.toString();
    for (const n of [1, 2, 3]) assert.match(rels, new RegExp(`Id="rIdImage${n}" Type="[^"]+/relationships/image" Target="media/image${n}\\.png"`));
    const document = files.get("word/document.xml")!.toString();
    assert.match(document, /xmlns:wp="[^"]+" xmlns:a="[^"]+" xmlns:pic="[^"]+"/);
    assert.match(document, /<w:pStyle w:val="Title"\/><\/w:pPr><w:r><w:t xml:space="preserve">What bookkeeping costs[^<]*<\/w:t><\/w:r><\/w:p><w:p><w:pPr><w:jc w:val="center"\/><\/w:pPr><w:r><w:drawing>.*?descr="The cover".*?r:embed="rIdImage1"/);
    const tables = [...document.matchAll(/<\/w:tbl>/g)].map((match) => match.index!);
    assert.equal(tables.length, 4, "three in the page, then the publishing details");
    assert.ok(document.indexOf('descr="Chart of plan prices"') > tables[0] && document.indexOf('descr="Chart of plan prices"') < tables[1], "chart 1 after the first table");
    assert.ok(document.indexOf('descr="Chart of extras"') > tables[2], "chart 2 after the third table");
    assert.match(document, /<wp:extent cx="5731510" cy="3009043"\/>/, "the cover fits the page's text width");
  });

  test("with no images, the same document as before", () => {
    const plain = draftDocx(meta, BODY, { piece: "p", now });
    assert.ok(draftDocx(meta, BODY, { piece: "p", now, images: [] }).equals(plain));
    const files = unzip(plain);
    assert.ok(![...files.keys()].some((name) => name.startsWith("word/media/")));
    assert.doesNotMatch(files.get("[Content_Types].xml")!.toString(), /png/);
    assert.doesNotMatch(files.get("word/document.xml")!.toString(), /xmlns:pic|<w:drawing>/);
  });
});

/* ---------- A static page's share picture ---------- */

describe("a static page", () => {
  const page = { title: "T", heading: "H", description: "D", language: "en", canonical: "https://acme.example/guides/cost/", schema: null, html: "<p>x</p>", home: "https://acme.example/", brand: "Acme" };
  test("carries the cover as its share picture, at its full address", () => {
    const html = staticPage({ ...page, image: { url: "https://acme.example/guides/cost/cover.png", alt: 'Cover "quoted"', width: 1200, height: 630 } });
    assert.match(html, /<meta property="og:image" content="https:\/\/acme\.example\/guides\/cost\/cover\.png">/);
    assert.match(html, /<meta property="og:image:width" content="1200">\n<meta property="og:image:height" content="630">/);
    assert.match(html, /<meta property="og:image:alt" content="Cover &quot;quoted&quot;">/);
    assert.match(html, /<meta name="twitter:card" content="summary_large_image">\n<meta name="twitter:image" content="https:\/\/acme\.example\/guides\/cost\/cover\.png">/);
  });
  test("not without a full address, and nothing changes without one", () => {
    assert.equal(staticPage({ ...page, image: { url: "/guides/cost/cover.png", alt: "x", width: 1, height: 1 } }), staticPage(page));
    assert.doesNotMatch(staticPage(page), /og:image|twitter:/);
  });
});

/* ---------- WordPress ---------- */

const cmsImage = (kind: "cover" | "chart", file: string, extra: Partial<CmsImage> = {}): CmsImage => {
  const png = Buffer.concat([PNG_SIGNATURE, Buffer.from(file)]);
  return { file, kind, alt: `Alt for ${file}`, width: kind === "cover" ? 1200 : 960, height: kind === "cover" ? 630 : 222, source: `source-${file}`, png, md5: md5(png), fileName: `cost-${file.replace(".svg", ".png")}`, ...(kind === "chart" ? { table: 0 } : {}), ...extra };
};
const IMAGES = [cmsImage("cover", "cover.svg"), cmsImage("chart", "chart-1.svg")];
const placing = (figure: (image: { url: string; alt: string; width: number; height: number; id: number | string }) => string) => (placed: { kind: string; url: string; alt: string; width: number; height: number; id: number | string }[]) =>
  `<p>a</p><table></table>${placed.filter((image) => image.kind === "chart").map(figure).join("")}`;

describe("WordPress images", () => {
  const wordpress = () => {
    const calls: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = [];
    const media = new Map<number, { id: number; source_url: string; alt_text: string }>();
    let next = 40;
    const fetcher = (async (url: string, init: RequestInit = {}) => {
      const headers = (init.headers ?? {}) as Record<string, string>;
      calls.push({ url, method: init.method ?? "GET", headers, body: init.body });
      const route = url.replace("https://blog.acme.example/wp-json", "");
      if (route === "/wp/v2/media" && init.method === "POST") {
        const id = ++next;
        const name = /filename="([^"]+)"/.exec(headers["Content-Disposition"])![1];
        media.set(id, { id, source_url: `https://blog.acme.example/wp-content/uploads/2026/12/${name}`, alt_text: "" });
        return respond(201, media.get(id));
      }
      const one = /^\/wp\/v2\/media\/(\d+)$/.exec(route);
      if (one) {
        const item = media.get(Number(one[1]));
        if (!item) return respond(404, { code: "rest_post_invalid_id" });
        if (init.method === "POST") item.alt_text = JSON.parse(String(init.body)).alt_text;
        return respond(200, item);
      }
      if (route.startsWith("/wp/v2/posts")) return respond(route === "/wp/v2/posts" ? 201 : 200, { id: 12, status: "draft" });
      return respond(404, { code: "rest_no_route" });
    }) as typeof fetch;
    return { calls, media, fetcher };
  };
  const page = { title: "T", description: "D", slug: "/guides/cost", html: placing((image) => `<figure class="wp-block-image"><img class="wp-image-${image.id}" src="${image.url}"></figure>`) };

  test("uploaded to the media library with alt text; the cover as the featured image, each chart at its table", async () => {
    const { calls, media, fetcher } = wordpress();
    const result = await publishToWordPress({ siteUrl: "https://blog.acme.example", user: "editor", password: "x", page, images: IMAGES, fetcher });
    const uploads = calls.filter((call) => call.url.endsWith("/wp/v2/media"));
    assert.equal(uploads.length, 2);
    assert.equal(uploads[0].headers["Content-Type"], "image/png");
    assert.equal(uploads[0].headers["Content-Disposition"], 'attachment; filename="cost-cover.png"');
    assert.ok(Buffer.from(uploads[0].body as Uint8Array).equals(IMAGES[0].png), "the PNG's own bytes");
    assert.deepEqual([...media.values()].map((item) => item.alt_text), ["Alt for cover.svg", "Alt for chart-1.svg"]);
    const post = JSON.parse(String(calls.at(-1)!.body));
    assert.equal(post.featured_media, 41);
    assert.match(post.content, /<table><\/table><figure class="wp-block-image"><img class="wp-image-42" src="https:\/\/blog\.acme\.example\/wp-content\/uploads\/2026\/12\/cost-chart-1\.png">/);
    assert.deepEqual(result.images, [
      { file: "cover.svg", kind: "cover", source: "source-cover.svg", id: 41, url: "https://blog.acme.example/wp-content/uploads/2026/12/cost-cover.png" },
      { file: "chart-1.svg", kind: "chart", source: "source-chart-1.svg", id: 42, url: "https://blog.acme.example/wp-content/uploads/2026/12/cost-chart-1.png" },
    ]);
    assert.deepEqual(result.imageNotes, []);

    // Sent again: the same images aren't uploaded twice; a changed chart is.
    const changed = [IMAGES[0], cmsImage("chart", "chart-1.svg", { source: "changed" })];
    const again = await publishToWordPress({ siteUrl: "https://blog.acme.example", user: "editor", password: "x", page, images: changed, previous: result.images, existingId: 12, fetcher });
    assert.equal(calls.filter((call) => call.url.endsWith("/wp/v2/media")).length, 3, "only the changed chart went up");
    assert.deepEqual(again.images!.map((image) => image.id), [41, 43]);
    assert.equal(JSON.parse(String(calls.at(-1)!.body)).featured_media, 41);
    // Deleted from the library since: uploaded again.
    media.delete(41);
    const third = await publishToWordPress({ siteUrl: "https://blog.acme.example", user: "editor", password: "x", page, images: changed, previous: again.images, existingId: 12, fetcher });
    assert.deepEqual(third.images!.map((image) => image.id), [44, 43]);
  });

  test("a user who can't upload: the draft goes without images, and says why", async () => {
    const calls: string[] = [];
    let post: Record<string, unknown> = {};
    const fetcher = (async (url: string, init: RequestInit = {}) => {
      calls.push(`${init.method ?? "GET"} ${url}`);
      if (url.endsWith("/wp/v2/posts")) post = JSON.parse(String(init.body));
      if (url.endsWith("/wp/v2/media")) return respond(403, { code: "rest_cannot_create", message: "Sorry, you are not allowed to upload files." });
      return respond(201, { id: 7, status: "draft" });
    }) as typeof fetch;
    const result = await publishToWordPress({ siteUrl: "https://blog.acme.example", user: "contributor", password: "x", page, images: IMAGES, fetcher });
    assert.equal(calls.filter((call) => call.endsWith("/wp/v2/media")).length, 1, "it stops after the first refusal");
    assert.equal(result.id, 7);
    assert.deepEqual(result.images, []);
    assert.match(result.imageNotes![0], /WordPress didn't let contributor upload images \(403: Sorry, you are not allowed to upload files\.\).*author, editor or administrator/);
    assert.equal(post.featured_media, undefined);
    assert.match(String(post.content), /^<p>a<\/p><table><\/table>$/, "no figures for images that aren't there");
  });

  test("without images, the post is sent as before", async () => {
    const { calls, fetcher } = wordpress();
    const result = await publishToWordPress({ siteUrl: "https://blog.acme.example", user: "editor", password: "x", page: { ...page, html: "<p>x</p>" }, fetcher });
    assert.deepEqual(Object.keys(result), ["id", "status", "link", "editUrl", "updated"]);
    assert.deepEqual(JSON.parse(String(calls.at(-1)!.body)), { title: "T", content: "<p>x</p>", excerpt: "D", slug: "cost", status: "draft" });
  });
});

/* ---------- Webflow ---------- */

describe("Webflow images", () => {
  const collection = (fields: { slug: string; displayName?: string; type: string; isRequired?: boolean }[] = []) => ({
    id: "col1",
    displayName: "Blog Posts",
    fields: [
      { slug: "name", type: "PlainText", isRequired: true },
      { slug: "slug", type: "PlainText", isRequired: true },
      { slug: "post-body", displayName: "Post Body", type: "RichText" },
      { slug: "thumbnail-image", displayName: "Thumbnail image", type: "Image" },
      { slug: "main-image", displayName: "Main Image", type: "Image" },
      ...fields,
    ],
  });
  const S3 = "https://webflow-prod-assets.s3.amazonaws.com/";
  const webflow = (options: { collection?: ReturnType<typeof collection>; assets?: number; uploadUrl?: string } = {}) => {
    const calls: { url: string; method: string; authorization: string; body: unknown }[] = [];
    const uploads: { url: string; keys: string[]; file: Blob; authorization: string | null }[] = [];
    const assets = new Map<string, { id: string; hostedUrl: string; altText?: string; fileHash: string }>();
    let next = 0;
    const fetcher = (async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const body = init.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url, method, authorization: String((init.headers as Record<string, string>).Authorization), body });
      const route = url.replace("https://api.webflow.com/v2", "");
      if (route === "/sites") return respond(200, { sites: [{ id: "site1" }, { id: "site2" }] });
      if (route === "/sites/site1/collections") return respond(200, { collections: [{ id: "col0" }] });
      if (route === "/sites/site2/collections") return respond(200, { collections: [{ id: "col1" }] });
      if (route === "/collections/col1") return respond(200, options.collection ?? collection());
      if (route === "/sites/site2/assets" && method === "POST") {
        if (options.assets) return respond(options.assets, { message: "missing scopes: assets:write" });
        const id = `asset${++next}`;
        assets.set(id, { id, hostedUrl: `https://cdn.prod.website-files.com/site2/${id}_${body.fileName}`, fileHash: body.fileHash });
        return respond(202, {
          id,
          uploadUrl: options.uploadUrl ?? S3,
          uploadDetails: { acl: "public-read", bucket: "webflow-prod-assets", "X-Amz-Algorithm": "AWS4-HMAC-SHA256", key: `site2/${id}_${body.fileName}`, Policy: "cG9saWN5", success_action_status: "201", "content-type": "image/png", "Cache-Control": "max-age=31536000, must-revalidate" },
          hostedUrl: assets.get(id)!.hostedUrl,
        });
      }
      const asset = /^\/assets\/(\w+)$/.exec(route);
      if (asset) {
        const item = assets.get(asset[1]);
        if (!item) return respond(404, { message: "Requested resource not found" });
        if (method === "PATCH") item.altText = body.altText;
        return respond(200, item);
      }
      if (route === "/collections/col1/items" && method === "POST") return respond(202, { id: "item9" });
      if (route === "/collections/col1/items/item9" && method === "PATCH") return respond(200, { id: "item9" });
      return respond(404, { message: "not found" });
    }) as typeof fetch;
    const uploadFetcher = (async (url: string, init: RequestInit = {}) => {
      const form = init.body as FormData;
      uploads.push({ url, keys: [...form.keys()], file: form.get("file") as Blob, authorization: (init.headers as Record<string, string> | undefined)?.Authorization ?? null });
      return new Response("", { status: 201 });
    }) as typeof fetch;
    return { calls, uploads, assets, fetcher, uploadFetcher };
  };
  const page = { title: "T", description: "D", slug: "/guides/cost", html: placing((image) => `<figure><div><img src="${image.url}" alt="${image.alt}"></div></figure>`) };

  test("site assets with their alt text; the cover in the main image field, each chart in the body", async () => {
    const { calls, uploads, assets, fetcher, uploadFetcher } = webflow();
    const result = await publishToWebflow({ token: "t", collectionId: "col1", page, images: IMAGES, fetcher, uploadFetcher });
    const metadata = calls.filter((call) => call.url.endsWith("/sites/site2/assets"));
    assert.deepEqual(metadata.map((call) => call.body), [
      { fileName: "cost-cover.png", fileHash: IMAGES[0].md5 },
      { fileName: "cost-chart-1.png", fileHash: IMAGES[1].md5 },
    ]);
    assert.equal(uploads.length, 2);
    assert.equal(uploads[0].url, S3, "the upload address exactly as Webflow gave it");
    assert.deepEqual(uploads[0].keys, ["acl", "bucket", "X-Amz-Algorithm", "key", "Policy", "success_action_status", "content-type", "Cache-Control", "file"], "Webflow's fields, then the file last");
    assert.ok(Buffer.from(await uploads[0].file.arrayBuffer()).equals(IMAGES[0].png));
    assert.equal(uploads[0].authorization, null, "the token never goes to the upload address");
    assert.deepEqual([...assets.values()].map((asset) => asset.altText), ["Alt for cover.svg", "Alt for chart-1.svg"]);
    const item = calls.find((call) => call.url.endsWith("/collections/col1/items"))!.body as { fieldData: Record<string, unknown> };
    const cover = { fileId: "asset1", url: "https://cdn.prod.website-files.com/site2/asset1_cost-cover.png", alt: "Alt for cover.svg" };
    assert.deepEqual(item.fieldData["main-image"], cover);
    assert.deepEqual(item.fieldData["thumbnail-image"], cover, "the thumbnail too, so lists show it");
    assert.match(String(item.fieldData["post-body"]), /<table><\/table><figure><div><img src="https:\/\/cdn\.prod\.website-files\.com\/site2\/asset2_cost-chart-1\.png" alt="Alt for chart-1\.svg"><\/div><\/figure>/);
    assert.equal(result.siteId, "site2", "found from the site holding the collection");
    assert.deepEqual(result.imageFields, ["main-image", "thumbnail-image"]);
    assert.deepEqual(result.imageNotes, []);

    // Sent again: the item is updated and the assets reused.
    const again = await publishToWebflow({ token: "t", collectionId: "col1", siteId: result.siteId, page, images: IMAGES, previous: result.images, existingItemId: "item9", fetcher, uploadFetcher });
    assert.equal(uploads.length, 2, "nothing uploaded twice");
    assert.equal(again.updated, true);
    assert.deepEqual(again.images!.map((image) => image.id), ["asset1", "asset2"]);
  });

  test("the image field named in the settings, or none to take the cover", async () => {
    assert.deepEqual(coverFields(collection().fields, "Thumbnail image").map((field) => field.slug), ["thumbnail-image"]);
    assert.throws(() => coverFields(collection().fields, "hero"), /no image field called "hero"; its image fields are Thumbnail image, Main Image/);
    const bare = { ...collection(), fields: collection().fields.filter((field) => field.type !== "Image") };
    const { uploads, fetcher, uploadFetcher } = webflow({ collection: bare });
    const result = await publishToWebflow({ token: "t", collectionId: "col1", siteId: "site2", page, images: IMAGES, fetcher, uploadFetcher });
    assert.equal(uploads.length, 1, "only the chart: the cover has nowhere to go");
    assert.match(result.imageNotes![0], /The Blog Posts collection has no image field, so the cover wasn't sent/);
    // A required image field: filled by the cover, or the draft can't be made.
    const required = collection([{ slug: "hero", displayName: "Hero", type: "Image", isRequired: true }]);
    await assert.rejects(publishToWebflow({ token: "t", collectionId: "col1", page: { ...page, html: "<p>x</p>" }, fetcher: webflow({ collection: required }).fetcher }), /requires Hero/);
    const filled = webflow({ collection: required });
    await publishToWebflow({ token: "t", collectionId: "col1", siteId: "site2", imageField: "hero", page, images: IMAGES, fetcher: filled.fetcher, uploadFetcher: filled.uploadFetcher });
    assert.deepEqual(Object.keys((filled.calls.find((call) => call.url.endsWith("/items"))!.body as { fieldData: object }).fieldData), ["name", "slug", "post-body", "hero"]);
  });

  test("a token without assets permission, or an upload address that isn't https: the draft goes without them", async () => {
    const refused = webflow({ assets: 403 });
    const result = await publishToWebflow({ token: "t", collectionId: "col1", siteId: "site2", page, images: IMAGES, fetcher: refused.fetcher, uploadFetcher: refused.uploadFetcher });
    assert.equal(result.itemId, "item9");
    assert.deepEqual(result.images, []);
    assert.match(result.imageNotes![0], /can't upload images \(403: it needs Assets: read and write\)/);
    assert.equal(refused.calls.filter((call) => call.url.endsWith("/assets")).length, 1);
    const plain = webflow({ uploadUrl: "http://webflow-prod-assets.s3.amazonaws.com/" });
    const sent = await publishToWebflow({ token: "t", collectionId: "col1", siteId: "site2", page, images: IMAGES, fetcher: plain.fetcher, uploadFetcher: plain.uploadFetcher });
    assert.equal(plain.uploads.length, 0);
    assert.match(sent.imageNotes!.join(" "), /upload address isn't https/);
    assert.equal(((plain.calls.find((call) => call.url.endsWith("/items"))!.body as { fieldData: Record<string, unknown> }).fieldData)["main-image"], undefined);
  });
});

/* ---------- Markdown blogs in a repository ---------- */

function gitRepo(name: string, files: Record<string, string>) {
  const repo = fs.mkdtempSync(path.join(temp, `${name}-`));
  const git = (...args: string[]) => spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  git("init", "-q", "-b", "main");
  for (const [key, value] of [["user.email", "test@example.com"], ["user.name", "Test"], ["core.autocrlf", "false"]]) git("config", key, value);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  }
  git("add", "-A");
  git("commit", "-q", "-m", "site");
  return { repo, git };
}

describe("Markdown blogs", { skip: !hasGit }, () => {
  const PAGE = { title: "What it costs", description: "A fee.", slug: "/blog/what-it-costs", date: "2026-12-13", heading: "What it costs", body: "# What it costs\n\n| Plan | Price |\n|---|---|\n| Starter | $49 |\n| Growth | $99 |\nAfter the table.\n" };
  const images = [
    { file: "cover.svg", kind: "cover" as const, alt: "Cover: What it costs", png: Buffer.from("cover-png"), pngName: "cover.png" },
    { file: "chart-1.svg", kind: "chart" as const, alt: "Bar chart of price by plan", table: 0, png: Buffer.from("chart-png"), pngName: "chart-1.png" },
  ];
  const send = async (repo: string, branch: string) =>
    publishToRepo({ repoPath: repo, base: "main", branch, page: PAGE, push: false, pullRequest: { title: "Draft", body: "Body." }, images });

  test("a folder per post in public/, as the Next.js blog starter keeps them, named as the posts name theirs", async () => {
    const post = (name: string) => `---\ntitle: "${name}"\ndate: 2026-01-01\ncoverImage: "/assets/blog/${name}/cover.jpg"\n---\n\nText ![a](/assets/blog/${name}/inline.png)\n`;
    const { repo, git } = gitRepo("next", { "_posts/hello.md": post("hello"), "_posts/dynamic.md": post("dynamic"), "public/assets/blog/hello/cover.jpg": "x", "public/assets/blog/hello/inline.png": "x", "public/assets/blog/dynamic/cover.jpg": "x" });
    const result = await send(repo, "answerkit/a");
    assert.deepEqual(result.images!.map((image) => [image.path, image.link]), [
      ["public/assets/blog/what-it-costs/cover.png", "/assets/blog/what-it-costs/cover.png"],
      ["public/assets/blog/what-it-costs/chart-1.png", "/assets/blog/what-it-costs/chart-1.png"],
    ]);
    const file = git("show", `answerkit/a:${result.file}`).stdout;
    assert.match(file, /\ncoverImage: "\/assets\/blog\/what-it-costs\/cover\.png"\n/);
    assert.match(file, /\| Growth \| \$99 \|\n\n!\[Bar chart of price by plan\]\(\/assets\/blog\/what-it-costs\/chart-1\.png\)\n\nAfter the table\./);
    assert.equal(git("show", "answerkit/a:public/assets/blog/what-it-costs/cover.png").stdout, "cover-png");
    assert.match(result.imageNote!, /in public\/assets\/blog\/what-it-costs\/, where the other posts keep theirs\.$/);
  });

  test("Astro's blog template: the header's heroImage, from the post to a shared folder", async () => {
    const post = (name: string) => `---\ntitle: "${name}"\npubDate: 2026-01-01\nheroImage: "../../assets/${name}.jpg"\n---\n\nText.\n`;
    const { repo, git } = gitRepo("astro", { "src/content/blog/first.md": post("first"), "src/content/blog/second.md": post("second"), "src/assets/first.jpg": "x", "src/assets/second.jpg": "x" });
    const result = await send(repo, "answerkit/b");
    assert.deepEqual(result.images!.map((image) => image.path), ["src/assets/what-it-costs-cover.png", "src/assets/what-it-costs-chart-1.png"]);
    assert.match(git("show", `answerkit/b:${result.file}`).stdout, /\nheroImage: "\.\.\/\.\.\/assets\/what-it-costs-cover\.png"\n/);
  });

  test("Hugo's cover: image: with its alt beside it, in static/", async () => {
    const post = (name: string) => `---\ntitle: "${name}"\ndate: 2026-01-01\ncover:\n  image: "/images/${name}.png"\n  alt: "A picture"\n---\n\nText.\n`;
    const { repo, git } = gitRepo("hugo", { "content/posts/one.md": post("one"), "content/posts/two.md": post("two"), "static/images/one.png": "x", "static/images/two.png": "x" });
    const result = await send(repo, "answerkit/c");
    assert.equal(result.images![0].path, "static/images/what-it-costs-cover.png");
    assert.match(git("show", `answerkit/c:${result.file}`).stdout, /\ncover:\n  image: "\/images\/what-it-costs-cover\.png"\n  alt: "Cover: What it costs"\n/);
  });

  test("no post with an image to copy: public/images/<slug>/ and `image:`, said as a guess", async () => {
    const post = "---\ntitle: \"One\"\ndate: 2026-01-01\n---\n\nText.\n";
    const { repo, git } = gitRepo("bare", { "src/content/blog/one.md": post, "public/favicon.svg": "<svg/>" });
    const result = await send(repo, "answerkit/d");
    assert.deepEqual(result.images!.map((image) => image.link), ["/images/what-it-costs/cover.png", "/images/what-it-costs/chart-1.png"]);
    assert.match(git("show", `answerkit/d:${result.file}`).stdout, /\nimage: "\/images\/what-it-costs\/cover\.png"\n/);
    assert.match(result.imageNote!, /A guess: no post has its images in the repository, so they went in the site's public folder; no post names a cover in its header, so it's `image`\./);
    // No public folder either: beside the posts, from the post.
    const { repo: plain } = gitRepo("plain", { "content/blog/one.md": post });
    const conventions = repoConventions(plain);
    assert.deepEqual(imageConventions(plain, conventions, "content/blog/what-it-costs.md", "what-it-costs"), { folder: "content/blog/images/what-it-costs", link: "./images/what-it-costs", prefix: "", coverKey: ["image"], coverList: false, altKey: null, found: "fallback", keyFound: false });
  });

  test("without images, the post is the same as before", async () => {
    const { repo, git } = gitRepo("none", { "src/content/blog/one.md": "---\ntitle: \"One\"\n---\n\nText.\n" });
    const result = await publishToRepo({ repoPath: repo, base: "main", branch: "answerkit/e", page: PAGE, push: false, pullRequest: { title: "Draft", body: "Body." } });
    assert.equal(result.images, undefined);
    assert.doesNotMatch(git("show", `answerkit/e:${result.file}`).stdout, /image|!\[/);
    assert.equal(git("show", "--stat", "--format=", "answerkit/e").stdout.trim().split("\n").length, 2, "one file changed");
  });
});

/* ---------- From the workspace: made when sending, never kept ---------- */

describe("sending a piece with its images", async () => {
  const workspace = path.join(temp, "acme");
  initWorkspace(workspace, { site: "https://acme.example" });
  fs.writeFileSync(path.join(workspace, "profile.yaml"), fs.readFileSync(path.join(workspace, "profile.yaml"), "utf8").replace(/^name: ""$/m, 'name: "Acme Books"').replace(/^languages: \[\]$/m, "languages: [en]"));
  fs.writeFileSync(path.join(workspace, "facts.md"), "# Facts\n\n- Acme Books keeps the books of online shops from $49 a month [source: pricing page]\n");
  const now = new Date(2026, 11, 9, 12);
  const plan = refreshPlan(
    null,
    {
      gaps: [{ kind: "new_article" as const, fingerprint: "question:q1", questionId: "q1", title: TITLE, rationale: "r", score: 90, evidence: { runId: "c", runAt: "2026-12-01T00:00:00.000Z", brand: "Acme Books", intent: "pricing", competitors: [], pages: [] } }],
      search: [],
      facts: [],
    },
    { pace: { perWeek: 1, days: ["monday", "thursday"] }, check: "c", facts: [], now },
  ).plan;
  savePlan(workspace, { ...plan, pieces: plan.pieces.map((piece) => ({ ...piece, status: "approved" as never })) }, "");
  const id = loadPlan(workspace)!.pieces[0].id;
  const dir = path.join(workspace, "content", id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "draft.md"),
    `---\npiece: ${id}\ntitle: "${TITLE} | Acme Books"\ndescription: "Acme Books keeps the books of online shops from $49 a month."\nslug: /guides/bookkeeping-cost\nlanguage: en\n---\n\n${BODY.replace("Shops pay a monthly fee.", `Acme Books keeps the books of online shops from $49 a month. ${"Shops need their books kept so they see cash and tax clearly. ".repeat(40)}`)}`,
  );
  makeImages(workspace, id, { brand: "Acme Books", colors: ["#5850ec"], covers: true, charts: true });
  const settings = path.join(workspace, "answerkit.yaml");
  const original = fs.readFileSync(settings, "utf8");
  const pngsIn = (folder: string): string[] =>
    fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? pngsIn(path.join(folder, entry.name)) : entry.name.endsWith(".png") ? [path.join(folder, entry.name)] : []));

  test("the drawn images: a cover and two charts, numbered by their tables", () => {
    assert.deepEqual(markdownTables(parseDraft(fs.readFileSync(path.join(dir, "draft.md"), "utf8")).body).length, 3);
  });

  test("a Word document with the images in it; no PNG kept in the workspace", async () => {
    const { result } = await publishPiece(workspace, id, "document", { now });
    assert.deepEqual(result.images, ["cover.svg", "chart-1.svg", "chart-2.svg"]);
    const files = unzip(fs.readFileSync(path.join(workspace, String(result.file))));
    assert.equal([...files.keys()].filter((name) => name.startsWith("word/media/")).length, 3);
    assert.ok(files.get("word/media/image1.png")!.subarray(0, 8).equals(PNG_SIGNATURE));
    assert.deepEqual(pngsIn(workspace), []);
    assert.equal((loadPublish(workspace, id)!.targets.document!.images as string[]).length, 3);
  });

  test("a static page in the repository: the SVGs beside it, the cover as its share picture", { skip: !hasGit }, async () => {
    const { repo, git } = gitRepo("static", { "index.html": "<div id=root></div>\n" });
    const { result } = await publishPiece(workspace, id, "repo", { repo: { path: repo, base: "main", format: "html" }, now });
    assert.equal(result.shareImage, "https://acme.example/guides/bookkeeping-cost/cover.png");
    const branch = String(result.branch);
    const page = git("show", `${branch}:public/guides/bookkeeping-cost/index.html`).stdout;
    assert.match(page, /<meta property="og:image" content="https:\/\/acme\.example\/guides\/bookkeeping-cost\/cover\.png">/);
    assert.match(page, /<figure><img src="cover\.svg" alt="[^"]+" width="1200" height="630"><\/figure>/);
    assert.match(page, /<\/table>\n<figure><img src="chart-1\.svg"/);
    assert.ok(Number(git("cat-file", "-s", `${branch}:public/guides/bookkeeping-cost/cover.png`).stdout) > 10_000, "the share picture is a PNG beside the page");
    assert.equal(git("cat-file", "-e", `${branch}:public/guides/bookkeeping-cost/chart-2.svg`).status, 0);
    assert.deepEqual(pngsIn(workspace), []);
  });

  test("with images switched off, nothing changes", async () => {
    const before = draftDocx(parseDraft(fs.readFileSync(path.join(dir, "draft.md"), "utf8")).meta, parseDraft(fs.readFileSync(path.join(dir, "draft.md"), "utf8")).body, { piece: id, now });
    fs.writeFileSync(settings, `${original}\nimages:\n  covers: none\n  charts: false\n`);
    try {
      assert.deepEqual(await outgoingImages(workspace, id, { covers: "none", charts: false }), { images: [], notes: [] });
      const { result } = await publishPiece(workspace, id, "document", { now });
      assert.equal(result.images, undefined);
      assert.equal(result.imageNotes, undefined);
      assert.ok(fs.readFileSync(path.join(workspace, String(result.file))).equals(before), "the same document as without images");
      assert.equal(loadPublish(workspace, id)!.targets.document!.images, undefined);
    } finally {
      fs.writeFileSync(settings, original);
    }
  });

  test("the bundle is no bigger: Word documents are made again, not packed", () => {
    const docx = `content/${id}/bookkeeping-cost.docx`;
    assert.ok(fs.existsSync(path.join(workspace, docx)));
    const { files } = bundleFiles(workspace);
    assert.ok(!files.includes(docx));
    assert.ok(!files.some((file) => file.endsWith(".png")));
    assert.ok(files.includes(`content/${id}/images/cover.svg`), "the SVGs travel, as before");
    // A bundle made by an older kit, with the document in it, still unpacks.
    const packed = packWorkspace(workspace, { kit: "0.11.0", now });
    const older = JSON.parse(gunzipSync(packed.buffer).toString("utf8"));
    const data = fs.readFileSync(path.join(workspace, docx));
    older.files.push({ path: docx, size: data.length, sha256: sha256(data), data: data.toString("base64") });
    const target = path.join(temp, "unpacked");
    const { written } = unpackBundle(gzipSync(JSON.stringify(older)), target);
    assert.ok(written.includes(docx));
  });
});
