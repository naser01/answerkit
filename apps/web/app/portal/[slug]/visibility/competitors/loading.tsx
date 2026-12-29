import { PageSkeleton } from "@/components/portal/ui/Skeleton";

/* Shown the moment this Visibility tab is asked for, while the report loads. */
export default function Loading() {
  return <PageSkeleton kind="table" />;
}
