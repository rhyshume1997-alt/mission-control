import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { OzoBriefing } from "@/components/mission/ozo-briefing";
import { NewChat } from "@/components/mission/workspace/chat-view";
import { usePlatformSession } from "@/lib/mission/platform/client";
import { canUseChat } from "@/lib/mission/workspace/chat-gates";

/** The start page is a conversation: ask a question or describe work. The machine overview lives at /systems. Viewers get the briefing only. */
export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): { project?: string } => (typeof search.project === "string" && /^[0-9a-f-]{36}$/.test(search.project) ? { project: search.project } : {}),
  component: function StartRoute() {
    const { project } = Route.useSearch();
    // The chat is the owner's: a viewer sees the briefing only, and the page makes no workspace calls for them.
    const owner = canUseChat(usePlatformSession());
    return (
      <Shell>
        <div className="mx-auto w-full max-w-3xl px-4 pt-4"><OzoBriefing heading="Your morning briefing" /></div>
        {owner && <NewChat key={project ?? "none"} projectId={project ?? null} />}
      </Shell>
    );
  },
});
