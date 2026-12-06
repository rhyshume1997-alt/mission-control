import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { OverviewPage } from "@/components/mission/overview-page";

/** The detailed machine view that used to be the home page: every widget, reading and source mark is unchanged. */
export const Route = createFileRoute("/systems")({
  component: function SystemsRoute() {
    return (
      <Shell>
        <OverviewPage />
      </Shell>
    );
  },
});
