import { PageSkeleton } from "@/components/portal/ui/Skeleton";

/* Shown the moment plans and payments is asked for, while it loads. */
export default function Loading() {
  return <PageSkeleton kind="form" />;
}
