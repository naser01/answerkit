import { PageSkeleton } from "@/components/portal/ui/Skeleton";

/* Shown the moment a followed page is asked for. */
export default function Loading() {
  return <PageSkeleton kind="article" />;
}
