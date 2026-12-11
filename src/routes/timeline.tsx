import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { TimelinePage } from "@/components/mission/timeline-page";

export const Route = createFileRoute("/timeline")({
  component: function TimelineRoute() {
    return (
      <Shell>
        <TimelinePage />
      </Shell>
    );
  },
});
