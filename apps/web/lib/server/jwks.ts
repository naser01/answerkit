/* ---------------------------------------------------------------
   The keys that sign Supabase sessions, kept warm for the server.

   Supabase signs sessions with a key whose public half it publishes.
   The auth library verifies a session against it locally, but fetches
   the list again every ten minutes inside whichever request comes
   then, and that fetch took 2.6 s from a PC far from the project. Here
   the list is fetched once, and refreshed in the background when it's
   older than ten minutes: no request waits for it after the first.

   A key the list doesn't have (Supabase rotated its keys) still works:
   the library then fetches the list itself.
   --------------------------------------------------------------- */

type Jwks = { keys: Record<string, unknown>[] };

const TTL_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 5000;

const globalForKeys = globalThis as unknown as { __supabaseJwks?: { jwks: Jwks; at: number }; __supabaseJwksLoading?: Promise<Jwks | null> | null };

async function fetchKeys(): Promise<Jwks | null> {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!base) return null;
  try {
    const response = await fetch(`${base.replace(/\/+$/, "")}/auth/v1/.well-known/jwks.json`, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
    if (!response.ok) return null;
    const body = (await response.json()) as Partial<Jwks>;
    if (!Array.isArray(body.keys) || !body.keys.length) return null;
    const jwks = { keys: body.keys };
    globalForKeys.__supabaseJwks = { jwks, at: Date.now() };
    return jwks;
  } catch {
    return null;
  }
}

function load() {
  globalForKeys.__supabaseJwksLoading ??= fetchKeys().finally(() => {
    globalForKeys.__supabaseJwksLoading = null;
  });
  return globalForKeys.__supabaseJwksLoading;
}

/** The signing keys to verify a session with, or undefined to let the auth library fetch them itself. */
export async function signingKeys(): Promise<Jwks | undefined> {
  const cached = globalForKeys.__supabaseJwks;
  if (cached) {
    if (Date.now() - cached.at > TTL_MS) void load();
    return cached.jwks;
  }
  return (await load()) ?? undefined;
}
