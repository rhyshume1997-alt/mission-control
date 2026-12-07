import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { SecurityPage } from "@/components/mission/security-page";

/** Sys's security page: incidents, the daily briefing, what is monitored and the lists the owner approves. */
export const Route = createFileRoute("/security")({
  component: function SecurityRoute() {
    return (
      <Shell>
        <SecurityPage />
      </Shell>
    );
  },
});
