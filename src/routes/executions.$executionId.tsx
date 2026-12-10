import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { ExecutionsPage } from "@/components/mission/workspace/executions-page";

export const Route = createFileRoute("/executions/$executionId")({
  component: function PageRoute() {
    const { executionId } = Route.useParams();
    return (
      <Shell>
        <ExecutionsPage executionId={executionId} />
      </Shell>
    );
  },
});
