import { hostedLlmsResponse } from "@/hosted/hosted-llms.ts";
import { db } from "@/lib/server/db";
import { closedLocally } from "@/lib/server/closed";

/* The brand's current llms-full.txt, served by this server when it has turned
   that on (Website page): the key alone decides which brand, through the
   database. Off, unknown or not written yet: a plain 404. */

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ key: string }> }) {
  const closed = closedLocally();
  if (closed) return closed;
  const { key } = await params;
  return hostedLlmsResponse(db(), key, "llms-full.txt");
}
