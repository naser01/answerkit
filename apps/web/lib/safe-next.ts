/**
 * Where to send someone after signing in. Only portal paths are allowed,
 * so a crafted ?next= link can't bounce a client to another site.
 */
export function safeNext(value: unknown): string {
  const path = typeof value === "string" ? value : "";
  return /^\/portal(?:[/?][\w\-/?=&%.]*)?$/.test(path) && !path.includes("//") ? path : "/portal";
}
