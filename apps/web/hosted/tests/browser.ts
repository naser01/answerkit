/**
 * A draft is commented on, revised and approved in the browser.
 *
 * Against the running site (npm run dev on port 3100), as a browser with
 * JavaScript off would use it: it reads each page's HTML, fills in the
 * forms and posts them, keeping the cookies the site sets.
 *
 * - A temporary Starter account gets a copy of a test workspace whose
 *   draft waits for review (--from, default test-savvycal), and a
 *   temporary client admin with a password.
 * - They sign in through the sign-in form, open the draft from the
 *   account's home, ask for a change (the comment and its revision in one
 *   step: a real call to the writing model, a few cents, within the plan's
 *   caps), and see the new version answer the comment.
 * - Then, in headless Chrome with JavaScript on, they ask
 *   for another change and watch the new version arrive without
 *   reloading, and approve it. Without Chrome or Edge, they approve it
 *   with JavaScript off instead.
 * - A second person, signed in but with no access to the account, gets a
 *   404 for the draft, and their post of the same comment form is
 *   refused, changing nothing.
 * - The workspace then holds what the kit's own commands would have
 *   written, and the database who did each step.
 *
 * At the end the account, both people and the workspace are deleted.
 *
 *   npm run test:browser [-- --from test-savvycal]
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { loadPlan, parseLog, readComments, FILES } from "@answerkit/core";
import { connectReady, withRetry } from "../lib/db.ts";
import { loadEnv, requireEnv } from "../lib/env.ts";
import { keyFilesIn, workspaceDir } from "../workspaces.ts";
import { openChrome } from "./chrome.ts";
import { copyExample, EXAMPLE, reviewDraft } from "./example.ts";
import { Browser, notice, SITE, text } from "./web.ts";


loadEnv();

let failures = 0;
const check = (ok: boolean, line: string, detail?: unknown) => {
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : "  FAIL"}  ${line}`);
  if (!ok && detail !== undefined) console.log(`        ${JSON.stringify(detail, null, 2).slice(0, 2000).replace(/\n/g, "\n        ")}`);
};
const section = (title: string) => console.log(`\n${title}`);

/* ---------- The test ---------- */

const sql = await connectReady();
const admin = createClient(requireEnv("NEXT_PUBLIC_SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false, autoRefreshToken: false } }).auth.admin;
const tag = randomBytes(4).toString("hex");
const slug = `browser-test-${tag}`;
const made: { orgId?: string; users: string[]; dir?: string } = { users: [] };
let spent = 0;

try {
  const probe = await fetch(`${SITE}/login`, { signal: AbortSignal.timeout(60_000) }).catch(() => null);
  if (!probe || !(await probe.text()).includes("/portal")) throw new Error(`The site isn't running at ${SITE} (npm run dev -- --port 3100).`);

  section(`A temporary Starter account (${slug}) with a copy of the kit's example, ${EXAMPLE.name}`);
  const [org] = await withRetry(() => sql`
    insert into organizations (slug, name, kind, website) values (${slug}, ${`Browser test (${EXAMPLE.name})`}, 'client', ${EXAMPLE.website}) returning id`);
  made.orgId = org.id;
  // Active: a paused brand's drafts can't be revised. Nothing runs it in the minutes it exists (it's deleted at the end).
  await withRetry(() => sql`insert into workspaces (organization_id, plan, status) values (${org.id}, 'starter', 'active')`);
  const dir = workspaceDir(org.id);
  made.dir = dir;
  copyExample(dir);
  check(!keyFilesIn(dir).length, "the copy holds no key files");
  const piece = await reviewDraft(dir);
  const waiting = loadPlan(dir)!.pieces.find((item) => item.id === piece)!;
  check(waiting.status === "review", `its draft "${piece}" passes the editor and waits for review`);
  const versionsBefore = JSON.parse(fs.readFileSync(path.join(dir, "content", piece, "versions.json"), "utf8")).length as number;

  const password = randomBytes(18).toString("base64url");
  const person = async (label: string) => {
    // This PC's network drops new connections now and then ("fetch failed"):
    // ask again, each time with its own address in case a lost reply made one.
    for (let attempt = 1; ; attempt++) {
      const { data, error } = await admin.createUser({ email: `${label}-${tag}${attempt > 1 ? `-${attempt}` : ""}@browser-test.invalid`, password, email_confirm: true });
      if (!error && data.user) {
        made.users.push(data.user.id);
        return { id: data.user.id, email: data.user.email! };
      }
      if (attempt >= 4 || !/fetch failed/i.test(error?.message ?? "")) throw new Error(`Couldn't make a test user: ${error?.message}`);
      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    }
  };
  const client = await person("client");
  const stranger = await person("stranger");
  await withRetry(() => sql`insert into organization_members (organization_id, user_id, role) values (${org.id}, ${client.id}, 'client_admin')`);

  section("The client admin, in the browser");
  const browser = new Browser();
  const signedIn = await browser.signIn(client.email, password);
  check(signedIn.status === 303 && /\/portal(\?from=signin)?$/.test(signedIn.location ?? "") && [...browser.cookies.keys()].some((name) => name.includes("auth-token")), `signs in through the sign-in form (${signedIn.status} → ${signedIn.location})`);

  const home = await browser.get(`/portal/${slug}`);
  check(home.status === 200 && text(home.html).includes("Needs you") && home.html.includes(`/portal/${slug}/content/${piece}`), "the account's home lists the draft waiting for them, under Needs you");

  const pageUrl = `/portal/${slug}/content/${piece}`;
  // Links in emails and bookmarks from before still arrive.
  const moved = await Promise.all([`/portal/${slug}/plan?tab=approved`, `/portal/${slug}/plan/${piece}?v=1`, `/portal/${slug}/plan/${piece}/word`].map((old) => browser.get(old)));
  const movedTo = moved.map((item) => (item.location ? new URL(item.location, SITE).pathname + new URL(item.location, SITE).search : ""));
  check(
    moved.every((item) => item.status === 307 || item.status === 308) && movedTo[0] === `/portal/${slug}/content?tab=approved` && movedTo[1] === `${pageUrl}?v=1` && movedTo[2] === `${pageUrl}/word`,
    "the old /plan addresses send them to the same place under /content, query kept",
    moved.map((item, index) => `${item.status} ${movedTo[index]}`),
  );
  let page = await browser.get(pageUrl);
  check(page.status === 200 && page.html.includes('name="comment"') && !text(page.html).includes("Revise now"), "the draft opens, with a comment box (and nothing to revise yet)");
  const withCommentForm = page.html;

  const comment = `Add one short sentence near the start saying this guide compares tools by how clients pick a time (test ${tag}).`;
  // The comment and its revision in one step: the form's own button is Request changes.
  const revising = await browser.submit(pageUrl, page.html, (form) => form.includes('name="comment"'), { comment });
  check(revising.status === 303 && notice(revising.location).startsWith("Revising") && (revising.location ?? "").includes("revising=1"), `asks for changes in one step: "${notice(revising.location)}"`);
  const started = Date.now();
  let revised = false;
  while (Date.now() - started < 300_000) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    page = await browser.get(pageUrl);
    const versions = JSON.parse(fs.readFileSync(path.join(dir, "content", piece, "versions.json"), "utf8")).length as number;
    if (versions > versionsBefore && !text(page.html).includes("Being revised now")) {
      revised = true;
      break;
    }
  }
  const events = async () => withRetry(() => sql`select action, actor, by_agency, detail from workspace_events where organization_id = ${org.id} order by id`);
  const reviseEvent = (await events()).find((row) => row.action === "revise");
  spent += Number(reviseEvent?.detail?.spentUsd ?? 0);
  check(revised, `the page shows the new version when it's done (${Math.round((Date.now() - started) / 1000)}s, $${spent.toFixed(4)})`, reviseEvent?.detail);
  const answered = readComments(dir, piece).find((item) => item.text.includes(comment));
  check(Boolean(answered && !answered.open && / → v\d+: /.test(answered.text)), "the comment is ticked with what changed and in which version", answered);
  check(text(page.html).includes(`v${versionsBefore + 1}`) && !text(page.html).includes("Revise now"), "the page shows the answer and has nothing more to revise");

  const blocked = text(page.html).includes("Before it can be approved");
  check(!blocked, "the revised draft can be approved (it passes the editor, nothing to confirm, no comment open)", blocked ? text(page.html).slice(text(page.html).indexOf("Before it can be approved"), text(page.html).indexOf("Before it can be approved") + 400) : undefined);
  let viaChrome = false;
  if (!blocked) {
    section("The same client, with JavaScript on (headless Chrome)");
    // Chrome opens the dev site as localhost: from [::1] or 127.0.0.1, `next dev` refuses its live-reload socket
    // (allowedDevOrigins), and after 12 tries, about 45 seconds, Next's own client reloads the page, so a revision
    // that takes longer than that would seem to arrive by a reload.
    const chromeSite = SITE.replace(/\/\/(\[::1\]|127\.0\.0\.1)(?=:)/, "//localhost");
    const chrome = await openChrome(chromeSite, browser.cookies);
    if (chrome) {
      viaChrome = true;
      try {
        const before = JSON.parse(fs.readFileSync(path.join(dir, "content", piece, "versions.json"), "utf8")).length as number;
        const second = `Add one short sentence at the end inviting the reader to try a booking link this week (test ${tag}).`;
        await chrome.navigate(`${chromeSite}${pageUrl}`, 2000);
        // Clicked before React has hydrated the page, the form posts the
        // old way and loads a new document: wait until the button is React's.
        const hydratedFrom = Date.now();
        while (Date.now() - hydratedFrom < 60_000) {
          const hydrated = await chrome.evaluate<boolean | undefined>(`(() => {
            const button = [...document.querySelectorAll('button')].find((item) => item.textContent.trim() === 'Request changes');
            return Boolean(button && Object.keys(button).some((key) => key.startsWith('__reactProps')));
          })()`);
          if (hydrated) break;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        const asked = await chrome.evaluate<boolean>(`(() => {
          window.__sameDocument = true;
          const box = document.querySelector('textarea[name="comment"]');
          const button = [...document.querySelectorAll('button')].find((item) => item.textContent.trim() === 'Request changes');
          if (!box || !button) return false;
          box.value = ${JSON.stringify(second)};
          button.click();
          return true;
        })()`);
        check(asked, "asks for another change from the draft's own page");
        const waitedFrom = Date.now();
        let arrived = false;
        while (Date.now() - waitedFrom < 300_000) {
          await new Promise((resolve) => setTimeout(resolve, 3000));
          // Undefined while the page is between documents or mid-redraw.
          const shown = (await chrome.evaluate<string | undefined>("document.body.innerText")) ?? "";
          if (shown.includes(`version ${before + 1}`) && !shown.includes("Being revised now")) {
            arrived = true;
            break;
          }
        }
        await chrome.shot("revised-live");
        const sameDocument = await chrome.evaluate<boolean>("window.__sameDocument === true");
        const how = sameDocument ? undefined : await chrome.evaluate<string>("performance.getEntriesByType('navigation')[0]?.type + ' ' + location.search");
        check(arrived && sameDocument, `the new version (v${before + 1}) arrives on the page by itself, with no reload (${Math.round((Date.now() - waitedFrom) / 1000)}s)`, how);
        const secondEvent = (await events()).filter((row) => row.action === "revise")[1];
        spent += Number(secondEvent?.detail?.spentUsd ?? 0);
        const approvedClick = await chrome.evaluate<boolean>(`(() => {
          const button = [...document.querySelectorAll('button')].find((item) => item.textContent.trim() === 'Approve');
          if (!button) return false;
          button.click();
          return true;
        })()`);
        let shownApproved = false;
        const clickedAt = Date.now();
        while (approvedClick && Date.now() - clickedAt < 60_000) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          const shown = (await chrome.evaluate<string | undefined>("document.body.innerText")) ?? "";
          if (shown.includes("Approved.") && !shown.includes("Request changes")) {
            shownApproved = true;
            break;
          }
        }
        await chrome.shot("approved");
        check(approvedClick && shownApproved, `approves it, and the page says so (${((Date.now() - clickedAt) / 1000).toFixed(1)}s)`);
        console.log(`        screenshots: ${chrome.shots}`);
      } finally {
        await chrome.close();
      }
    } else {
      console.log("        no Chrome or Edge here: approving with JavaScript off instead");
      const approved = await browser.submit(pageUrl, page.html, (form) => text(form).includes("Approve"));
      check(approved.status === 303 && notice(approved.location).startsWith("Approved"), `approves it: "${notice(approved.location)}"`);
    }
    page = await browser.get(pageUrl);
    check(text(page.html).includes("Approved") && !page.html.includes('name="comment"'), "the page shows it approved, with no comment box");
  }

  section("Someone signed in without access to the account");
  const outsider = new Browser();
  await outsider.signIn(stranger.email, password);
  const theirs = await outsider.get(pageUrl);
  check(theirs.status === 404 && !text(theirs.html).includes(waiting.title), `the draft's address is a 404 for them (${theirs.status})`);
  const commentsBefore = fs.readFileSync(path.join(dir, "content", piece, "comments.md"), "utf8");
  // The client's comment form, with its hidden fields, posted by the outsider.
  const forged = await outsider.submit(pageUrl, withCommentForm, (form) => form.includes('name="comment"'), { comment: "An outsider's comment" });
  check(forged.status === 303 && /permission/i.test(notice(forged.location)), `their post of the account's form is refused: "${notice(forged.location)}"`);
  check(fs.readFileSync(path.join(dir, "content", piece, "comments.md"), "utf8") === commentsBefore && loadPlan(dir)!.pieces.find((item) => item.id === piece)!.status === (blocked ? "review" : "approved"), "and changes nothing");

  section("What the workspace and the database hold");
  const log = parseLog(fs.readFileSync(path.join(dir, FILES.log), "utf8")).value.filter((entry) => Date.parse(String(entry.at)) >= started - 600_000);
  const commands = log.map((entry) => String(entry.command));
  check(commands.includes("comment") && commands.includes("revise") && commands.includes("write") && (blocked || commands.includes("plan")), `the workspace's log has what the kit's commands log: ${[...new Set(commands)].join(", ")}`);
  if (!blocked) check(loadPlan(dir)!.pieces.find((item) => item.id === piece)!.status === "approved", "plan.json: the piece is approved");
  const rows = await events();
  check(
    JSON.stringify(rows.map((row) => row.action)) === JSON.stringify(blocked ? ["comment", "revise"] : viaChrome ? ["comment", "revise", "comment", "revise", "approve"] : ["comment", "revise", "approve"]) &&
      rows.every((row) => row.actor === client.id && !row.by_agency),
    "the database records each step, by the client admin, and nothing by the outsider",
    rows,
  );
} catch (error) {
  console.error(error instanceof Error ? error.stack : error);
  failures++;
} finally {
  section("Clean up");
  try {
    if (made.orgId) await withRetry(() => sql`delete from organizations where id = ${made.orgId!}`);
    for (const id of made.users) await admin.deleteUser(id);
    if (made.dir) fs.rmSync(made.dir, { recursive: true, force: true });
    console.log(`  the temporary account, ${made.users.length} test user(s) and the workspace copy are deleted`);
  } catch (error) {
    console.error("  cleaning up failed:", error);
    failures++;
  }
  await sql.end();
}

console.log(`\nAI spent: $${spent.toFixed(4)}`);
console.log(failures ? `${failures} check(s) failed` : "A draft was commented on, revised and approved in the browser, and only by those allowed.");
process.exitCode = failures ? 1 : 0;
