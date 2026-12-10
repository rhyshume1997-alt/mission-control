import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { MemoryPage } from "@/components/mission/workspace/memory-page";

export const Route = createFileRoute("/memory")({
  component: function MemoryRoute() {
    return (
      <Shell>
        <MemoryPage />
      </Shell>
    );
  },
});
