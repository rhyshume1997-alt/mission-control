import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { MissionsPage } from "@/components/mission/workspace/missions-page";

export const Route = createFileRoute("/missions/$missionId")({
  component: function PageRoute() {
    const { missionId } = Route.useParams();
    return (
      <Shell>
        <MissionsPage missionId={missionId} />
      </Shell>
    );
  },
});
