import path from "node:path";
import {
  apiBriefer,
  applyBrief,
  briefOf,
  briefQuote,
  briefWorstCase,
  BriefError,
  confirmLine,
  dropProposal,
  FILES,
  lineText,
  loadWorkspace,
  monthSpending,
  readPages,
  takeProposal,
  useEnvFile,
  writeBrief,
  type Brief,
  type BriefPart,
  type ShownLine,
} from "@answerkit/core";
import { CliError, workspaceFrom } from "./commands.ts";
import type { Style } from "./terminal.ts";

/* `answerkit brief`: who the business is, as the workspace has it, each
   line with where it came from; the site read for it; and what the site
   says differently since, to take or turn down. */

const TITLES: Record<BriefPart, string> = {
  summary: "What you sell", audience: "Who buys", offers: "Offers", customers: "Customer groups", why: "Why they choose you", not_for: "Who it isn't for",
  sell: "Facts: what you sell", prices: "Facts: prices", proof: "Facts: proof", tone: "Tone", markets: "Markets", languages: "Languages", action: "Next step for a buyer",
};
const short = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");

export const originWords = (line: ShownLine) =>
  line.from === "page" ? `from ${short(line.page ?? "your site")}${line.confirmed ? ", confirmed" : ""}` : line.from === "you" ? "from you" : line.from === "document" ? "from a document" : line.inFiles ? "a guess: is this right?" : "a guess, not used until you confirm it";

function show(brief: Brief, style: Style) {
  let part = "";
  brief.lines.forEach((line, index) => {
    if (line.part !== part) console.log(`\n${style.bold(TITLES[line.part])}`);
    part = line.part;
    console.log(`  ${String(index + 1).padStart(2)}. ${line.text}  ${style.dim(`(${originWords(line)})`)}`);
  });
  if (brief.missing.length) {
    console.log(`\n${style.bold("Not found on your site")}`);
    for (const item of brief.missing) console.log(`  ${item.found} ${item.ask}`);
  }
  if (brief.proposals.length) {
    console.log(`\n${style.bold("Your site says something different now")}`);
    brief.proposals.forEach((item, index) => {
      const words = item.kind === "gone" ? `No longer on the page: ${lineText(item.value)}` : item.kind === "change" ? `${lineText(item.was!)} → ${lineText(item.value)}` : `New: ${lineText(item.value)}`;
      console.log(`  ${index + 1}. ${words}  ${style.dim(`(${TITLES[item.part]}, ${short(item.page ?? "")})`)}`);
    });
    console.log(style.dim("  npx answerkit brief --take <number>, or --drop <number>"));
  }
}

const numbered = <T>(items: T[], given: string, what: string): T => {
  const item = items[Number(given) - 1];
  if (!/^\d+$/.test(given) || !item) throw new CliError(`There's no ${what} ${given}. See the numbers with: npx answerkit brief`, 2);
  return item;
};

export async function brief(options: { dir?: string; read?: boolean; yes?: boolean; confirm?: string; take?: string; drop?: string; json?: boolean }, style: Style) {
  const workspace = workspaceFrom(options.dir);
  try {
    if (options.confirm || options.take || options.drop) {
      const now = briefOf(workspace);
      if (options.confirm) {
        const line = numbered(now.lines, options.confirm, "line");
        confirmLine(workspace, line.part, line.text);
        console.log(`${style.highlight("Confirmed")} ${line.text}`);
      } else {
        const proposal = numbered(now.proposals, (options.take ?? options.drop)!, "change");
        if (options.take) takeProposal(workspace, proposal.id);
        else dropProposal(workspace, proposal.id);
        console.log(`${style.highlight(options.take ? "Taken" : "Turned down")} ${lineText(proposal.value)}`);
      }
      return 0;
    }
    if (!options.read) {
      const now = briefOf(workspace);
      if (options.json) console.log(JSON.stringify(now, null, 2));
      else {
        console.log(now.readAt ? `Your site was read on ${now.readAt.slice(0, 10)} (${now.pages.length} pages).` : "Your site hasn't been read for the brief yet: npx answerkit brief --read");
        show(now, style);
      }
      return 0;
    }

    useEnvFile(path.join(workspace, FILES.env));
    const loaded = loadWorkspace(workspace);
    const model = loaded.settings.schedule.writerModel;
    const briefer = model === "none" ? null : apiBriefer(model);
    if (!options.json) console.log(`Reading ${loaded.profile.site} ...`);
    const read = await readPages(workspace);
    if (!options.json) {
      for (const page of read.learned.pages) console.log(`  ${page.kind.padEnd(8)} ${page.url}${read.first || read.changed.includes(page) ? "" : style.dim("  nothing new")}`);
      for (const failure of read.learned.failed) console.log(`  ${style.bold("failed")}   ${failure.url}  ${style.dim(failure.reason)}`);
    }
    if (read.changed.length && !options.yes) {
      if (!briefer) throw new CliError("Writing the brief needs OPENAI_API_KEY or OPENROUTER_API_KEY in .env. Without one, your agent writes it with the answerkit-setup skill.");
      const quote = briefQuote(model, read.changed, loaded.profile.name);
      if (options.json) console.log(JSON.stringify({ pages: read.learned.pages.length, changed: read.changed.length, aboutUsd: quote.about, atMostUsd: quote.most }, null, 2));
      else console.log(style.bold(`\n${model} writes the brief from ${read.changed.length} page${read.changed.length === 1 ? "" : "s"}: about $${quote.about.toFixed(2)}, at most $${quote.most.toFixed(2)}; nothing spent yet. To go ahead: npx answerkit brief --read --yes`));
      return 0;
    }
    const month = await monthSpending(workspace);
    const { perRunUsd, perMonthUsd } = loaded.settings.caps;
    const found = await writeBrief(workspace, read, { briefer, mayCost: () => briefWorstCase(model) <= Math.min(perRunUsd, perMonthUsd - month.total) });
    const applied = applyBrief(workspace, read, found);
    const now = briefOf(workspace);
    if (options.json) console.log(JSON.stringify({ ...applied, spentUsd: found?.costUsd ?? 0, brief: now }, null, 2));
    else {
      console.log(
        read.first
          ? `\n${style.highlight(`${applied.added} lines written`)} into profile.yaml, facts.md and voice.md; ${applied.guesses} are guesses. Cost: $${(found?.costUsd ?? 0).toFixed(3)}.${applied.kept.length ? ` Left as you had them: ${applied.kept.map((part) => TITLES[part].toLowerCase()).join(", ")}.` : ""}`
          : `\n${applied.proposals.length ? `${style.highlight(`${applied.proposals.length} change${applied.proposals.length === 1 ? "" : "s"}`)} to look at` : "Nothing new for the brief"}. Cost: $${(found?.costUsd ?? 0).toFixed(3)}.`,
      );
      show(now, style);
      if (read.first) console.log(style.dim("\nChange anything in the files themselves: what you write is never replaced. Confirm a guess with: npx answerkit brief --confirm <number>"));
    }
    return 0;
  } catch (error) {
    if (error instanceof BriefError) throw new CliError(error.message);
    throw error;
  }
}
