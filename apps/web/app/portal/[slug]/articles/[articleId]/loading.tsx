import { PageSkeleton } from "@/components/portal/ui/Skeleton";

/* Shown the moment an article's numbers is asked for, while it loads. */
export default function Loading() {
  return <PageSkeleton kind="dashboard" />;
}
