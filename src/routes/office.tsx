import { createFileRoute } from "@tanstack/react-router";
import { OfficePage } from "@/components/mission/characters/office-page";
import { Shell } from "@/components/mission/shell";
import { officeViewFrom, validateOfficeSearch } from "@/lib/mission/characters/office-view";

/**
 * /office shows the office in the app; /office?view=full shows it alone, sized for a second monitor. The DOM office is
 * the default; /office?renderer=iso opts in to the isometric PixiJS prototype.
 */
export const Route = createFileRoute("/office")({
  validateSearch: validateOfficeSearch,
  component: function OfficeRoute() {
    const search = Route.useSearch();
    const { view } = search;
    return (
      <Shell bare={view === "full"}>
        <OfficePage full={view === "full"} renderer={officeViewFrom(search)} />
      </Shell>
    );
  },
});
