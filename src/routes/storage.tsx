import { createFileRoute } from "@tanstack/react-router";
import { Shell } from "@/components/mission/shell";
import { StoragePage } from "@/components/mission/storage-page";

export const Route = createFileRoute("/storage")({
  component: function StorageRoute() {
    return (
      <Shell>
        <StoragePage />
      </Shell>
    );
  },
});
