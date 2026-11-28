import { createFileRoute } from "@tanstack/react-router";
import { PlatformSettings } from "@/components/mission/platform-pages";
import { SettingsPage } from "@/components/mission/settings-page";
import { Shell } from "@/components/mission/shell";

export const Route = createFileRoute("/settings")({
  component: function SettingsRoute() {
    return (
      <Shell>
        <SettingsPage />
        <PlatformSettings />
      </Shell>
    );
  },
});
