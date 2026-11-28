import { createFileRoute } from "@tanstack/react-router";
import { OzoPage } from "@/components/mission/ozo";
import { Shell } from "@/components/mission/shell";

export const Route = createFileRoute("/assistant")({
  component: () => (
    <Shell>
      <OzoPage />
    </Shell>
  ),
});
