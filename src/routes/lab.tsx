import { createFileRoute } from "@tanstack/react-router";
import { CharacterLabPage } from "@/components/mission/characters/lab-page";
import { Shell } from "@/components/mission/shell";

export const Route = createFileRoute("/lab")({
  component: function LabRoute() {
    return (
      <Shell>
        <CharacterLabPage />
      </Shell>
    );
  },
});
