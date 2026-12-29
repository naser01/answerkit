import crypto from "node:crypto";

/* ---------------------------------------------------------------
   Website sign-ins, sealed for storage (AES-256-GCM).

   - The key is CONNECTIONS_KEY (32 random bytes, base64) in this
     server's environment. It is never stored in the database, a
     workspace or an export, so a copy of the database alone opens
     nothing.
   - Each sealed value is bound to its brand and kind (authenticated
     data), so one copied into another brand's row, or used for another
     kind of site, doesn't open.
   - A sealed value names its key by a short fingerprint. To change the
     key, put the old one in CONNECTIONS_KEY_PREVIOUS and a new one in
     CONNECTIONS_KEY: old values still open, and each is sealed again
     with the new key the next time it is saved.

   Make a key with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   --------------------------------------------------------------- */

const VERSION = "v1";

export class SecretsUnavailable extends Error {}
export class SecretUnreadable extends Error {}

type Key = { id: string; key: Buffer };

function keyFrom(name: string): Key | null {
  const value = process.env[name]?.trim();
  if (!value) return null;
  const key = Buffer.from(value, "base64");
  if (key.length !== 32) throw new SecretsUnavailable(`${name} must be 32 random bytes, base64-encoded.`);
  return { id: crypto.createHash("sha256").update(key).digest("hex").slice(0, 8), key };
}

function keys() {
  const current = keyFrom("CONNECTIONS_KEY");
  if (!current) throw new SecretsUnavailable("Website connections need CONNECTIONS_KEY in the server's environment.");
  const previous = keyFrom("CONNECTIONS_KEY_PREVIOUS");
  return { current, all: previous && previous.id !== current.id ? [current, previous] : [current] };
}

export type SecretContext = { organizationId: string; kind: string };

const aad = (context: SecretContext) => Buffer.from(`${VERSION}:${context.organizationId}:${context.kind}`, "utf8");

/** The sign-in, sealed for this brand and kind of site. */
export function seal(plain: string, context: SecretContext): string {
  const { current } = keys();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", current.key, iv);
  cipher.setAAD(aad(context));
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [VERSION, current.id, iv.toString("base64url"), data.toString("base64url"), cipher.getAuthTag().toString("base64url")].join(".");
}

/** Opens a sealed sign-in; refuses one that was altered, or belongs to another brand or kind. */
export function open(sealed: string, context: SecretContext): string {
  const [version, id, iv, data, tag, ...rest] = sealed.split(".");
  if (version !== VERSION || !id || !iv || !data || !tag || rest.length) throw new SecretUnreadable("The stored sign-in isn't in a form this server reads.");
  const key = keys().all.find((candidate) => candidate.id === id);
  if (!key) throw new SecretUnreadable("The stored sign-in was sealed with a key this server doesn't have.");
  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", key.key, Buffer.from(iv, "base64url"));
    decipher.setAAD(aad(context));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    throw new SecretUnreadable("The stored sign-in doesn't open: it was altered, or it isn't this site's.");
  }
}

/** Whether a sealed value uses an older key (so it should be sealed again). */
export function sealedWithOldKey(sealed: string) {
  return sealed.split(".")[1] !== keys().current.id;
}

/** The last four characters, to tell sign-ins apart without showing them. */
export function secretHint(secret: string) {
  const compact = secret.replace(/\s+/g, "");
  return compact.length >= 12 ? `…${compact.slice(-4)}` : "…";
}
