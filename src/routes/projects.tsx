import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { ProjectsPage } from "@/components/mission/workspace/projects-page";

export const Route = createFileRoute("/projects")({
  component: function ProjectsRoute() {
    return (
      <Shell>
        <ProjectsPage />
      </Shell>
    );
  },
});
