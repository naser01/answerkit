import { Solo } from "@/components/portal/shell/Frame";
import { NotFoundPanel } from "@/components/portal/ui/Status";

/* A brand (or agency page) the person can't open: the same answer as a brand that doesn't exist. */
export default function PortalNotFound() {
  return (
    <Solo>
      <NotFoundPanel />
    </Solo>
  );
}
