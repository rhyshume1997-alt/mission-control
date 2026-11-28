import { createFileRoute } from "@tanstack/react-router";
import { NetworkPage } from "@/components/mission/network-page";
import { Shell } from "@/components/mission/shell";

export const Route = createFileRoute("/network")({
  component: function NetworkRoute() {
    return (
      <Shell>
        <NetworkPage />
      </Shell>
    );
  },
});
