import { createFileRoute } from "@tanstack/react-router";
import { EnergyPage } from "@/components/mission/energy-page";
import { Shell } from "@/components/mission/shell";

export const Route = createFileRoute("/energy")({
  component: function EnergyRoute() {
    return (
      <Shell>
        <EnergyPage />
      </Shell>
    );
  },
});
