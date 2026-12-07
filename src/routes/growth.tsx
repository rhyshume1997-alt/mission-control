import { createFileRoute } from "@tanstack/react-router";
import { GrowthPage } from "@/components/mission/growth/growth-page";
import { Shell } from "@/components/mission/shell";

export const Route = createFileRoute("/growth")({
  component: function GrowthRoute() {
    return (
      <Shell>
        <GrowthPage />
      </Shell>
    );
  },
});
