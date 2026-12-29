import { PageSkeleton } from "@/components/portal/ui/Skeleton";

/* Shown the moment Results is asked for, while the proof loads. */
export default function Loading() {
  return <PageSkeleton kind="dashboard" />;
}
