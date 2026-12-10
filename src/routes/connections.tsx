import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { ConnectionsPage } from "@/components/mission/workspace/connections-page";

export const Route = createFileRoute("/connections")({
  component: function ConnectionsRoute() {
    return (
      <Shell>
        <ConnectionsPage />
      </Shell>
    );
  },
});
