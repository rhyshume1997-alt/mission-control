import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { ChatView } from "@/components/mission/workspace/chat-view";

/** One conversation. Replies carry on being written on the server if this page is closed. */
export const Route = createFileRoute("/c/$chatId")({
  component: function ChatRoute() {
    const { chatId } = Route.useParams();
    return (
      <Shell>
        <ChatView key={chatId} chatId={chatId} />
      </Shell>
    );
  },
});
