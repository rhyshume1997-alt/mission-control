import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { OverviewPage } from "@/components/mission/overview-page";

export const Route = createFileRoute("/")({
  component: function OverviewRoute() {
    return (
      <Shell>
        <OverviewPage />
      </Shell>
    );
  },
});
