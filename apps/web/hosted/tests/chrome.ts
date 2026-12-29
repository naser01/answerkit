/**
 * Headless Chrome (or Edge) for tests against the running site, driven
 * over its debugging port: open a page with a person's cookies, run
 * JavaScript in it, take screenshots. Used by test:speed and
 * test:browser.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function chromePath() {
  const candidates = [
    process.env.ANSWERKIT_BROWSER,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].filter((item): item is string => Boolean(item));
  return candidates.find((item) => fs.existsSync(item)) ?? null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type Chrome = {
  evaluate: <T>(expression: string) => Promise<T>;
  navigate: (url: string, settleMs?: number) => Promise<void>;
  shot: (name: string) => Promise<string>;
  shots: string;
  close: () => Promise<void>;
};

/** A headless browser signed in with the given cookies for `site`, or null when none is installed. */
export async function openChrome(site: string, cookies: Map<string, string>, options: { width?: number; height?: number } = {}): Promise<Chrome | null> {
  const chrome = chromePath();
  if (!chrome) return null;
  const port = 9400 + Math.floor(Math.random() * 400);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "portal-chrome-"));
  const shots = fs.mkdtempSync(path.join(os.tmpdir(), "portal-shots-"));
  const width = options.width ?? 1440;
  const height = options.height ?? 900;
  const child = spawn(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, `--window-size=${width},${height}`, "about:blank"], { stdio: "ignore" });
  let target: { webSocketDebuggerUrl: string } | undefined;
  for (let attempt = 0; attempt < 60 && !target; attempt++) {
    await sleep(250);
    try {
      const list = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
      target = list.find((item) => item.type === "page");
    } catch {
      // not up yet
    }
  }
  if (!target) {
    child.kill();
    throw new Error("Chrome didn't start");
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
  let id = 0;
  const waiting = new Map<number, (value: unknown) => void>();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: unknown };
    if (message.id && waiting.has(message.id)) waiting.get(message.id)!(message.result ?? message.error);
  });
  const send = <T = unknown>(method: string, params: Record<string, unknown> = {}) =>
    new Promise<T>((resolve) => {
      waiting.set(++id, resolve as (value: unknown) => void);
      socket.send(JSON.stringify({ id, method, params }));
    });
  await send("Page.enable");
  await send("Network.enable");
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  for (const [name, value] of cookies) await send("Network.setCookie", { name, value, url: site, path: "/" });

  return {
    shots,
    evaluate: async <T>(expression: string) => ((await send<{ result: { value: T } }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.value as T),
    navigate: async (url: string, settleMs = 5000) => {
      await send("Page.navigate", { url });
      await sleep(settleMs);
    },
    shot: async (name: string) => {
      const { data } = await send<{ data: string }>("Page.captureScreenshot", { format: "png" });
      const file = path.join(shots, `${name}.png`);
      fs.writeFileSync(file, Buffer.from(data, "base64"));
      return file;
    },
    close: async () => {
      socket.close();
      child.kill();
      // Chrome lets go of its profile a moment after it stops.
      for (let attempt = 0; attempt < 10; attempt++) {
        await sleep(500);
        try {
          fs.rmSync(profile, { recursive: true, force: true });
          break;
        } catch {
          // still held
        }
      }
    },
  };
}
