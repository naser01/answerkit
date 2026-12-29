// Starts the packed app (scripts/pack.mjs) for `answerkit open`, and stops it
// whole: the database's folder is closed before the process ends, whether
// Ctrl-C, the command or the end of the command stopped it.
process.env.NEXT_MANUAL_SIG_HANDLE = "true";

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  // Whatever hangs, it ends.
  setTimeout(() => process.exit(0), 5000).unref();
  const engine = globalThis.__answerkitLocalDb?.engine;
  if (engine) await engine.then((open) => open.close()).catch(() => {});
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.on("SIGHUP", stop);
// The command that started this has ended, however it ended.
process.on("disconnect", stop);
process.on("message", (message) => message === "stop" && stop());

if (process.env.HOSTNAME !== "127.0.0.1") throw new Error("The app is started by: npx answerkit open");
await import("./server.js");
