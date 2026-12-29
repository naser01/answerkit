import { after } from "next/server";
import { createLead, draftLead, LeadError } from "@/hosted/free-check.ts";
import { db } from "@/lib/server/db";
import { instance } from "@/instance.config";
import { closedLocally } from "@/lib/server/closed";

/**
 * The website's free AI visibility check form posts here.
 *
 * Saves the request, then (after responding) reads the prospect's
 * website and drafts the questions to check, ready for review.
 */

// Time for the drafting step that runs after the response.
export const maxDuration = 60;

type Body = { brand?: unknown; website?: unknown; email?: unknown; company_size?: unknown; source?: unknown };

const text = (value: unknown) => (typeof value === "string" ? value : "");

export async function POST(request: Request) {
  const closed = closedLocally();
  if (closed) return closed;
  if (!instance.signUps) return new Response("Not found", { status: 404 });
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return Response.json({ ok: false, error: "Something went wrong. Please try again." }, { status: 400 });
  }

  // Honeypot: real visitors never see this field. Pretend it worked.
  if (text(body.company_size)) return Response.json({ ok: true });

  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = forwarded || request.headers.get("x-real-ip") || undefined;

  try {
    const sql = db();
    const lead = await createLead(sql, {
      brand: text(body.brand),
      website: text(body.website),
      email: text(body.email),
      source: text(body.source) || undefined,
      ip,
    });
    after(async () => {
      try {
        await draftLead(sql, lead.id);
      } catch (error) {
        // Stored on the lead as draft_error; the operator can redraft.
        console.error(`draft failed for lead ${lead.id}:`, error instanceof Error ? error.message : error);
      }
    });
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof LeadError) {
      // A repeat request is not the visitor's problem: thank them anyway.
      if (error.status === 429) return Response.json({ ok: true, message: error.message });
      return Response.json({ ok: false, error: error.message }, { status: error.status });
    }
    console.error("free-check failed:", error);
    return Response.json({ ok: false, error: "Something went wrong on our side. Please try again." }, { status: 500 });
  }
}
