import { PageSkeleton } from "@/components/portal/ui/Skeleton";

/* Shown the moment Site health is asked for, while the audit loads. */
export default function Loading() {
  return <PageSkeleton kind="dashboard" />;
}
