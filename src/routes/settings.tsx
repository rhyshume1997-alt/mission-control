import { createFileRoute } from "@tanstack/react-router";
import { SettingsPage } from "@/components/mission/settings-page";
import { Shell } from "@/components/mission/shell";

export const Route = createFileRoute("/settings")({
  component: function SettingsRoute() {
    return (
      <Shell>
        <SettingsPage />
      </Shell>
    );
  },
});
