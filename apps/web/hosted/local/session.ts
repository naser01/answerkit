import { createHash, timingSafeEqual } from "node:crypto";
import { LOCAL_USER, localMode } from "./mode.ts";

/* ---------------------------------------------------------------
   Who is asking, in local mode. The app listens on this computer only,
   but every program and every web page open here can reach that, so
   each start has a key of its own: the address `answerkit open` opens
   carries it once, and the browser keeps a cookie made from it (never
   the key itself). A new start makes the old cookie worthless.
   --------------------------------------------------------------- */

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/** Cookies are shared between ports, so each start's has a name of its own. */
export const localCookieName = () => `answerkit_local_${digest(`name:${localMode()!.key}`).slice(0, 10)}`;
export const localCookieValue = () => digest(`session:${localMode()!.key}`);

const same = (given: string, wanted: string) => {
  const a = Buffer.from(digest(given));
  const b = Buffer.from(digest(wanted));
  return timingSafeEqual(a, b);
};

export const isLocalKey = (given: string | null | undefined) => Boolean(given) && same(given!, localMode()!.key);
export const isLocalCookie = (given: string | null | undefined) => Boolean(given) && same(given!, localCookieValue());

/** The address was asked for by its own name. A web page elsewhere can point a name of its own at this computer; its requests say that name. */
export function isLocalHost(host: string | null | undefined) {
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i.test(host ?? "");
}

/** The one person: the workspace's owner. */
export const LOCAL_VIEWER = { userId: LOCAL_USER, email: null, asClient: null } as const;
