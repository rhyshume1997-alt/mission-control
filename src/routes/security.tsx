import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { SecurityPage } from "@/components/mission/security-page";
import { SecurityViews } from "@/components/mission/radar-page";

/** Sys's security page: incidents, the daily briefing, what is monitored and the lists the owner approves; plus the radar and observatory views. */
export const Route = createFileRoute("/security")({
  component: function SecurityRoute() {
    return (
      <Shell>
        <SecurityViews incidents={<SecurityPage />} />
      </Shell>
    );
  },
});
