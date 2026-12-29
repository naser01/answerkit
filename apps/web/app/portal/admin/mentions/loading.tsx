import { PageSkeleton } from "@/components/portal/ui/Skeleton";

/* Shown the moment the question grid is asked for, while it loads. */
export default function Loading() {
  return <PageSkeleton kind="table" />;
}
