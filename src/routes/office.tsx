import { createFileRoute } from "@tanstack/react-router";
import { OfficePage } from "@/components/mission/characters/office-page";
import { Shell } from "@/components/mission/shell";

/** /office shows the office in the app; /office?view=full shows it alone, sized for a second monitor. */
export const Route = createFileRoute("/office")({
  validateSearch: (search: Record<string, unknown>): { view?: "full" } => (search.view === "full" ? { view: "full" } : {}),
  component: function OfficeRoute() {
    const { view } = Route.useSearch();
    return (
      <Shell bare={view === "full"}>
        <OfficePage full={view === "full"} />
      </Shell>
    );
  },
});
