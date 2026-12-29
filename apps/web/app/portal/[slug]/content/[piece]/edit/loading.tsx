import { PageSkeleton } from "@/components/portal/ui/Skeleton";

/* Shown the moment the editor is asked for, while the draft loads. */
export default function Loading() {
  return <PageSkeleton kind="form" />;
}
