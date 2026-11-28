import { createFileRoute } from "@tanstack/react-router";
import { AgentsPage } from "@/components/mission/agents-page";
import { Shell } from "@/components/mission/shell";

export const Route = createFileRoute("/agents")({
  component: function AgentsRoute() {
    return (
      <Shell>
        <AgentsPage />
      </Shell>
    );
  },
});
