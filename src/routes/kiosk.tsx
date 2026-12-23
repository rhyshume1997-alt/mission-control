import { createFileRoute } from "@tanstack/react-router";
import { KioskPage } from "@/components/mission/kiosk/kiosk-page";
import { CommandPage } from "@/components/mission/command/command-page";
import { Shell } from "@/components/mission/shell";
import { parseMode, type DisplayMode } from "@/lib/mission/tablet/modes";

/**
 * /kiosk is the permanent tablet headquarters. It uses the normal signed-in session and adds no access of its own.
 * ?mode=glance|command|universe|ambient opens the Command Centre (a restricted read-only feed, readable by a viewer session); without it the original kiosk panels show.
 * ?fixture=1 shows labelled stand-in data on the dev server only (a compile-time flag, see kiosk-flag.ts); every build ignores it.
 */
export const Route = createFileRoute("/kiosk")({
  validateSearch: (search: Record<string, unknown>): { fixture?: 1; mode?: DisplayMode } => ({
    ...(search.fixture === 1 || search.fixture === "1" ? { fixture: 1 as const } : {}),
    ...(parseMode(search.mode) ? { mode: parseMode(search.mode)! } : {}),
  }),
  component: function KioskRoute() {
    const { fixture, mode } = Route.useSearch();
    return (
      <Shell bare>
        {mode ? <CommandPage mode={mode} useFixture={fixture === 1} /> : <KioskPage useFixture={fixture === 1} />}
      </Shell>
    );
  },
});
