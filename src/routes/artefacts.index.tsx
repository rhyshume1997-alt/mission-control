import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { ArtefactsPage } from "@/components/mission/workspace/artefacts-page";

export const Route = createFileRoute("/artefacts/")({
  component: function PageRoute() {
    return (
      <Shell>
        <ArtefactsPage />
      </Shell>
    );
  },
});
