import { cappedBody, CONNECT, receiveBundle } from "@/hosted/bridge.ts";
import { db } from "@/lib/server/db";
import { closedLocally } from "@/lib/server/closed";

/* ---------------------------------------------------------------
   `answerkit connect --code <code>` posts the kit's workspace here, as a
   gzipped Answerkit bundle with the connect code as its bearer token.

   - The code alone decides which account it goes to: it is checked
     (one-time, an hour, before the account's first run) before the
     bundle is read, and no session, cookie or name in the request counts.
   - The bundle is read with a size limit, then checked in full before
     anything is written (hosted/bridge.ts: receiveBundle).
   - Answers JSON the kit shows the person: { account, message } when
     taken, { message } otherwise.
   --------------------------------------------------------------- */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const json = (status: number, body: { account?: string; message: string }) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  const closed = closedLocally();
  if (closed) return closed;
  const code = /^Bearer ([A-Za-z0-9_-]{8,128})$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!code) return json(401, { message: "Send the connect code from your account's Setup page." });
  const body = await cappedBody(request, CONNECT.maxBodyBytes);
  if (!body) return json(413, { message: `The workspace is over ${CONNECT.maxBodyBytes / 1024 / 1024} MB as sent.` });
  const kit = request.headers.get("x-answerkit-version")?.slice(0, 40) ?? null;
  const result = await receiveBundle(db(), { code, body, kit });
  return json(result.status, result.body);
}
