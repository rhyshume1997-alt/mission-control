import { createFileRoute } from "@tanstack/react-router";
import { BusinessPage } from "@/components/mission/business-page";
import { Shell } from "@/components/mission/shell";

export const Route = createFileRoute("/businesses")({
  component: function BusinessRoute() {
    return (
      <Shell>
        <BusinessPage />
      </Shell>
    );
  },
});
