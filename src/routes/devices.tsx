import { createFileRoute } from "@tanstack/react-router";
import { DevicesPage } from "@/components/mission/devices-page";
import { Shell } from "@/components/mission/shell";

export const Route = createFileRoute("/devices")({
  component: function DevicesRoute() {
    return (
      <Shell>
        <DevicesPage />
      </Shell>
    );
  },
});
