import { createFileRoute } from "@tanstack/react-router";
import { PlatformIntegrations } from "@/components/mission/platform-pages";
import { IntegrationsPage } from "@/components/mission/integrations-page";
import { Shell } from "@/components/mission/shell";

export const Route = createFileRoute("/integrations")({
  component: function IntegrationsRoute() {
    return (
      <Shell>
        <IntegrationsPage />
        <PlatformIntegrations />
      </Shell>
    );
  },
});
