import { PageSkeleton } from "@/components/portal/ui/Skeleton";

/* Shown the moment Visibility is asked for, while the report loads. */
export default function Loading() {
  return <PageSkeleton kind="dashboard" />;
}
