#!/usr/bin/env node
// Checks the Node.js version before loading anything that needs a newer one,
// so an old Node gets a plain message instead of a crash.
const MIN_NODE_MAJOR = 22;
const major = Number(process.versions.node.split(".")[0]);
if (major < MIN_NODE_MAJOR) {
  console.error(`Answerkit needs Node.js ${MIN_NODE_MAJOR} or newer; this is ${process.versions.node}.`);
  console.error("Install the current LTS version from https://nodejs.org and run the command again.");
  process.exit(1);
}

const { main } = await import("./main.ts");
process.exitCode = await main(process.argv.slice(2));
