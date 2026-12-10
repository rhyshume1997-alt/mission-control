import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { ArtefactsPage } from "@/components/mission/workspace/artefacts-page";

export const Route = createFileRoute("/artefacts/$artefactId")({
  component: function PageRoute() {
    const { artefactId } = Route.useParams();
    return (
      <Shell>
        <ArtefactsPage artefactId={artefactId} />
      </Shell>
    );
  },
});
