import { createFileRoute } from "@tanstack/react-router";
import { EnergyPage } from "@/components/mission/energy-page";
import { Shell } from "@/components/mission/shell";

export const Route = createFileRoute("/energy")({
  component: function EnergyRoute() {
    // Energy defaults to Actual even on a new profile whose dashboard starts in Demo.
    const search = Route.useSearch() as { demo?: number | string };
    const navigate = Route.useNavigate();
    const mode = String(search.demo) === "1" ? "demo" : "actual";
    const change = (next: "demo" | "actual") => {
      void navigate({
        replace: true,
        search: (old) => ({ ...old, demo: next === "demo" ? 1 : undefined }),
      });
    };
    return (
      <Shell pageMode={{ mode, change }}>
        <EnergyPage key={mode} mode={mode} change={change} />
      </Shell>
    );
  },
});
