/**
 * Is this server set up? Each problem comes with what to do.
 *
 *   npm run check:server
 *
 * Reads and asks only; spends nothing, prints no secret. Ends with an
 * error while something has to be fixed.
 */
import { connectReady } from "../lib/db.ts";
import { loadEnv } from "../lib/env.ts";
import { serverChecks } from "../server-check.ts";

loadEnv();
const sql = process.env.DATABASE_URL ? await connectReady(2).catch(() => null) : null;
try {
  const findings = await serverChecks(process.env, { sql });
  let area = "";
  for (const finding of findings) {
    if (finding.area !== area) console.log(`\n${(area = finding.area)}`);
    console.log(`  ${{ ok: "ok  ", note: "note", fix: "FIX " }[finding.status]}  ${finding.line}`);
  }
  const fixes = findings.filter((finding) => finding.status === "fix").length;
  console.log(fixes ? `\n${fixes} thing(s) to fix.` : "\nThis server is set up.");
  process.exitCode = fixes ? 1 : 0;
} finally {
  await sql?.end();
}
