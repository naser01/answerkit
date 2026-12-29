"use client";

import ErrorPanel from "@/components/portal/ui/ErrorPanel";

/* One of a brand's pages failed to load: the sidebar stays. */
export default function BrandError({ error, retry }: { error: unknown; retry: () => void }) {
  return <ErrorPanel error={error} retry={retry} />;
}
