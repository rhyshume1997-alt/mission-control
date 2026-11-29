import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { CommissioningPage } from "@/components/mission/commissioning-page";

export const Route = createFileRoute("/commissioning")({
  component: function CommissioningRoute() {
    return (
      <Shell>
        <CommissioningPage />
      </Shell>
    );
  },
});
