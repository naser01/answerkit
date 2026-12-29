import { isLocal } from "@/hosted/local/mode.ts";

/** An address only a server answers (webhooks, the content API, the daily job, shared links): in local mode, a 404 before anything is read. */
export const closedLocally = () => (isLocal() ? new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } }) : null);
