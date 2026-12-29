import { isAuthRetryableFetchError } from "@supabase/supabase-js";

/**
 * True when a session check failed because Supabase couldn't be reached
 * (or answered with a server error), rather than because there is no
 * valid session. Kept apart from auth.ts so proxy.ts can use it without
 * loading the database client.
 */
export function unreachable(error: unknown) {
  if (!error) return false;
  if (isAuthRetryableFetchError(error)) return true;
  const status = (error as { status?: number }).status;
  return typeof status === "number" && (status === 0 || status >= 500);
}
