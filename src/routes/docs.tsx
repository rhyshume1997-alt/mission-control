import { createFileRoute } from "@tanstack/react-router";
import { DocsPage } from "@/components/mission/docs-page";
import { Shell } from "@/components/mission/shell";

export const Route = createFileRoute("/docs")({
  component: function DocsRoute() {
    return (
      <Shell>
        <DocsPage />
      </Shell>
    );
  },
});
