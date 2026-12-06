import { createFileRoute } from "@tanstack/react-router";
import { OfficePage } from "@/components/mission/characters/office-page";
import { Shell } from "@/components/mission/shell";

export const Route = createFileRoute("/office")({
  component: function OfficeRoute() {
    return (
      <Shell>
        <OfficePage />
      </Shell>
    );
  },
});
