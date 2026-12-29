import { PageSkeleton } from "@/components/portal/ui/Skeleton";

/* Shown the moment Settings → Content is asked for, while it loads. */
export default function Loading() {
  return <PageSkeleton kind="form" />;
}
