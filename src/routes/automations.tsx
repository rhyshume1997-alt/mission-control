import { createFileRoute } from "@tanstack/react-router";
import { AutomationsPage } from "@/components/mission/automations-page";
import { Shell } from "@/components/mission/shell";

export const Route = createFileRoute("/automations")({
  component: function AutomationsRoute() {
    return (
      <Shell>
        <AutomationsPage />
      </Shell>
    );
  },
});
