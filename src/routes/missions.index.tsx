import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { MissionsPage } from "@/components/mission/workspace/missions-page";

export const Route = createFileRoute("/missions/")({
  component: function PageRoute() {
    return (
      <Shell>
        <MissionsPage />
      </Shell>
    );
  },
});
