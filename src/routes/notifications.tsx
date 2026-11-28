import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { NotificationsPage } from "@/components/mission/platform-pages";

export const Route = createFileRoute("/notifications")({
  component: () => (
    <Shell>
      <NotificationsPage />
    </Shell>
  ),
});
