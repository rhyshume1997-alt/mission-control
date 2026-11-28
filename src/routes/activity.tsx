import { createFileRoute } from "@tanstack/react-router";
import { ActivityPage } from "@/components/mission/activity-page";
import { Shell } from "@/components/mission/shell";

export const Route = createFileRoute("/activity")({
  component: function ActivityRoute() {
    return (
      <Shell>
        <ActivityPage />
      </Shell>
    );
  },
});
