import { createFileRoute } from "@tanstack/react-router";
import { canUseChat } from "@/lib/mission/workspace/chat-gates";
import { getSessionGeneration } from "@/lib/mission/workspace/session-generation";
import { usePlatformSession } from "@/lib/mission/platform/client";
import { Shell } from "@/components/mission/shell";
import { ChatView } from "@/components/mission/workspace/chat-view";

/** One conversation. Replies carry on being written on the server if this page is closed. */
export const Route = createFileRoute("/c/$chatId")({
  validateSearch: (search: Record<string, unknown>): { attach?: string } => (typeof search.attach === "string" && /^[0-9a-f-]{36}$/.test(search.attach) ? { attach: search.attach } : {}),
  component: function ChatRoute() {
    const session = usePlatformSession();
    const { chatId } = Route.useParams();
    const { attach } = Route.useSearch();
    return (
      <Shell>
        {canUseChat(session) && <ChatView key={chatId + getSessionGeneration()} chatId={chatId} attach={attach} />}
      </Shell>
    );
  },
});
