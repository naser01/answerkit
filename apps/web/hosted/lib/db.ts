import net from "node:net";
import postgres from "postgres";
import { loadEnv, requireEnv } from "./env.ts";

/**
 * Connects to the Supabase Postgres database as the service owner.
 *
 * The direct host (db.<ref>.supabase.co) is IPv6-only, so when
 * DATABASE_POOLER_HOST is set we go through Supabase's IPv4 pooler
 * instead, with the same password. DATABASE_POOLER_PORT picks the
 * session pooler (5432, default) or the transaction pooler (6543, for
 * serverless hosting, where prepared statements must be off).
 *
 * A DATABASE_URL on this computer is a plain Postgres of our
 * own: no TLS and no pooler, whatever the pooler's settings say. One
 * elsewhere on a private network says ?sslmode=disable; without that,
 * the connection is always encrypted.
 */
export function connect(options: { max?: number; idleTimeout?: number; maxLifetime?: number; debug?: () => void } = {}) {
  loadEnv();
  // Allow each server address up to 10 s to accept the connection before
  // trying the next one (Node's default of 250 ms is far too short for a
  // distant region or a slow local network).
  net.setDefaultAutoSelectFamilyAttemptTimeout(10_000);

  const url = new URL(requireEnv("DATABASE_URL"));
  const port = Number(process.env.DATABASE_POOLER_PORT || 5432);
  const here = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.searchParams.get("sslmode") === "disable";
  // Said to the client below, not to the database, which doesn't know the word.
  url.searchParams.delete("sslmode");
  const base = {
    ssl: here ? (false as const) : ("require" as const),
    max: options.max ?? 1,
    connect_timeout: 30,
    idle_timeout: options.idleTimeout ?? 60,
    ...(options.maxLifetime !== undefined ? { max_lifetime: options.maxLifetime } : {}),
    prepare: port !== 6543,
    onnotice: () => {},
    ...(options.debug ? { debug: options.debug } : {}),
  };
  const pooler = process.env.DATABASE_POOLER_HOST;

  if (!pooler || here) return postgres(url.toString(), base);

  const projectRef = url.hostname.split(".")[1];
  return postgres({
    ...base,
    host: pooler,
    port,
    database: url.pathname.slice(1) || "postgres",
    username: `postgres.${projectRef}`,
    password: decodeURIComponent(url.password),
  });
}

export type Sql = ReturnType<typeof connect>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Connects and waits until the database answers, retrying slow or dropped connects. */
export async function connectReady(attempts = 8): Promise<Sql> {
  const sql = connect();
  for (let attempt = 1; ; attempt++) {
    try {
      await sql`select 1`;
      return sql;
    } catch (error) {
      const code = (error as { code?: string }).code ?? String(error);
      if (attempt >= attempts) {
        await sql.end({ timeout: 1 }).catch(() => {});
        throw new Error(`Could not reach the database after ${attempts} attempts (${code})`);
      }
      console.warn(`database connect attempt ${attempt} failed (${code}), retrying`);
      await sleep(1500);
    }
  }
}

const NETWORK_ERRORS = /ETIMEDOUT|ECONNRESET|ECONNREFUSED|CONNECT_TIMEOUT|CONNECTION_CLOSED|CONNECTION_ENDED|CONNECTION_DESTROYED|EPIPE|ENETUNREACH/;

/** Runs database work again if the connection drops or times out. */
export async function withRetry<T>(work: () => Promise<T>, attempts = 4): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      const code = (error as { code?: string }).code ?? "";
      const network = NETWORK_ERRORS.test(code) || (error instanceof AggregateError && NETWORK_ERRORS.test(String(code)));
      if (!network || attempt >= attempts) throw error;
      await sleep(1500 * attempt);
    }
  }
}
