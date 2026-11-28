import { createFileRoute } from "@tanstack/react-router";
import { AiPage } from "@/components/mission/ai-page";
import { Shell } from "@/components/mission/shell";

export const Route = createFileRoute("/ai")({
  component: function AiRoute() {
    return (
      <Shell>
        <AiPage />
      </Shell>
    );
  },
});
