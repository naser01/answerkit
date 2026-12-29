import { handleEvent } from "@/hosted/billing.ts";
import { billingProvider } from "@/lib/server/billing";
import { db } from "@/lib/server/db";
import { closedLocally } from "@/lib/server/closed";

/* ---------------------------------------------------------------
   Paddle's notices (webhooks): the address set in Paddle under
   Developer tools → Notifications (docs/self-hosting.md).

   - A notice counts only with a valid Paddle-Signature, made with this
     server's PADDLE_WEBHOOK_SECRET, within five minutes; anything else
     gets 401 and changes nothing.
   - Each notice is applied once (hosted/billing.ts): Paddle retries until
     it hears 200, so a repeat answers 200 and changes nothing.
   - A failure on our side answers 500, and Paddle tries again later.
   --------------------------------------------------------------- */

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const closed = closedLocally();
  if (closed) return closed;
  const provider = billingProvider();
  const raw = await request.text();
  const event = provider.verifyWebhook(raw, request.headers.get("paddle-signature"));
  if (!event) return new Response("Bad signature", { status: 401 });
  try {
    const result = await handleEvent(db(), provider, event);
    return Response.json({ ok: true, duplicate: result.duplicate, outcome: result.outcome });
  } catch (error) {
    console.error(`paddle notice ${event.id} (${event.type}) failed`, error);
    return Response.json({ ok: false }, { status: 500 });
  }
}
