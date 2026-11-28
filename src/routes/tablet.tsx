import { createFileRoute } from "@tanstack/react-router";
import { TabletPage } from "@/components/mission/tablet-page";

export const Route = createFileRoute("/tablet")({
  component: TabletPage,
});
