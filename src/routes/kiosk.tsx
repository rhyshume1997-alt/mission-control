import { createFileRoute } from "@tanstack/react-router";
import { KioskPage } from "@/components/mission/kiosk/kiosk-page";
import { Shell } from "@/components/mission/shell";

/**
 * /kiosk is the permanent tablet headquarters. It uses the normal signed-in session and adds no access of its own.
 * ?fixture=1 shows labelled stand-in data in a development build only (for screenshots); a production build ignores it.
 */
export const Route = createFileRoute("/kiosk")({
  validateSearch: (search: Record<string, unknown>): { fixture?: 1 } => (search.fixture === 1 || search.fixture === "1" ? { fixture: 1 } : {}),
  component: function KioskRoute() {
    const { fixture } = Route.useSearch();
    return (
      <Shell bare>
        <KioskPage useFixture={import.meta.env.DEV && fixture === 1} />
      </Shell>
    );
  },
});
