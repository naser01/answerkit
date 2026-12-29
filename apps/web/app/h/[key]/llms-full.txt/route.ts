import { hostedLlmsResponse } from "@/hosted/hosted-llms.ts";
import { db } from "@/lib/server/db";

/* The brand's current llms-full.txt, served by this server when it has turned
   that on (Website page): the key alone decides which brand, through the
   database. Off, unknown or not written yet: a plain 404. */

export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  return hostedLlmsResponse(db(), key, "llms-full.txt");
}
