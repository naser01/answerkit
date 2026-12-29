"use client";

import ErrorPanel from "@/components/portal/ui/ErrorPanel";

/* A portal page that failed to load, inside the top bar. */
export default function PortalError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <main style={{ padding: "1.75rem 1rem 4rem" }}>
      <ErrorPanel error={error} retry={retry} />
    </main>
  );
}
