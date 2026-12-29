import { PageSkeleton } from "@/components/portal/ui/Skeleton";

/* Shown the moment the welcome steps are asked for, while they load. */
export default function Loading() {
  return <PageSkeleton kind="form" />;
}
