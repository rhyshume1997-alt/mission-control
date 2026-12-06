import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { NewChat } from "@/components/mission/workspace/chat-view";

/** The start page is a conversation: ask a question or describe work. The machine overview lives at /systems. */
export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): { project?: string } => (typeof search.project === "string" && /^[0-9a-f-]{36}$/.test(search.project) ? { project: search.project } : {}),
  component: function StartRoute() {
    const { project } = Route.useSearch();
    return (
      <Shell>
        <NewChat key={project ?? "none"} projectId={project ?? null} />
      </Shell>
    );
  },
});
