import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { ExecutionsPage } from "@/components/mission/workspace/executions-page";

export const Route = createFileRoute("/executions/")({
  // ?task=<id> opens the execution that task belongs to (used by the Office).
  validateSearch: (s: Record<string, unknown>): { task?: string } => (typeof s.task === "string" && /^[A-Za-z0-9-]{1,64}$/.test(s.task) ? { task: s.task } : {}),
  component: function PageRoute() {
    const { task } = Route.useSearch();
    return (
      <Shell>
        <ExecutionsPage task={task} />
      </Shell>
    );
  },
});
