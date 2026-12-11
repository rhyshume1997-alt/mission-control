import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { UniversePage } from "@/components/mission/universe/universe-page";
import { universeSearch } from "@/lib/mission/universe/entry";

/**
 * /universe is experimental and is not in the sidebar. Read only: it never starts anything.
 * ?mode=tablet is Universe mode for the tablet (full screen), for another branch to link to (UNIVERSE_TABLET_PATH).
 * ?fixture=1 shows labelled demonstration data on the dev server only. ?renderer=2d|3d|real forces a view (real is the experimental Realistic (beta) view; ?profile=cinematic|high|balanced|low|ambient|static picks its quality). ?stats=1 shows frame timings (for the realistic view, ?stats=overlay).
 */
export const Route = createFileRoute("/universe")({
  validateSearch: universeSearch,
  component: function UniverseRoute() {
    const s = Route.useSearch();
    const page = <UniversePage fixture={s.fixture === "1"} initialRenderer={s.renderer} initialProfile={s.profile} focus={s.focus} view={s.view} tablet={s.mode === "tablet"} />;
    return <Shell bare={s.mode === "tablet"}>{page}</Shell>;
  },
});
