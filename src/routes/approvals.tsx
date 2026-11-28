import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { ApprovalsPage } from "@/components/mission/platform-pages";

export const Route = createFileRoute("/approvals")({
  component: () => (
    <Shell>
      <ApprovalsPage />
    </Shell>
  ),
});
