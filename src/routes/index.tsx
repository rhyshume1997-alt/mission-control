import { CharacterQuestion } from "@/components/mission/workspace/character-question";
import { questionTarget } from "@/lib/mission/workspace/character-models";
import { getSessionGeneration } from "@/lib/mission/workspace/session-generation";
import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useState } from "react";
import { Shell } from "@/components/mission/shell";
import { OzoBriefing } from "@/components/mission/ozo-briefing";
import { NewChat } from "@/components/mission/workspace/chat-view";
import { usePlatformSession } from "@/lib/mission/platform/client";
import { canUseChat } from "@/lib/mission/workspace/chat-gates";
import { detectEnvironment } from "@/lib/mission/universe/fallback";
import { HOME_KEY, homeAllowed, homeRequested } from "@/lib/mission/universe/home";

/** Universe home is its own chunk: nothing of it loads unless the person has turned it on. */
const UniverseHome = lazy(() => import("@/components/mission/universe/home/universe-home").then((m) => ({ default: m.UniverseHome })));

/**
 * The start page is a conversation: ask a question or describe work. The machine overview lives at /systems. Viewers get the briefing only.
 * Experimental and OFF by default: with Universe home on (Settings, or ?home=universe) this opens on the full-screen realistic Universe
 * with the dashboard in a floating tablet. ?home=classic always gives the classic layout; weak or WebGL-less devices get it automatically.
 */
export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): { project?: string; home?: string; fixture?: string; ask?: "qwen" | "meta" | "claude" } => ({
    ask: questionTarget(search.ask),
    ...(typeof search.project === "string" && /^[0-9a-f-]{36}$/.test(search.project) ? { project: search.project } : {}),
    ...(search.home === "universe" || search.home === "classic" ? { home: search.home } : {}),
    ...(search.fixture === "1" || search.fixture === 1 || search.fixture === true ? { fixture: "1" } : {}),
  }),
  component: function StartRoute() {
    const { project, home, fixture, ask } = Route.useSearch();
    const [mode, setMode] = useState<"classic" | "home">("classic");
    useEffect(() => {
      let stored: string | null = null;
      try { stored = window.localStorage.getItem(HOME_KEY); } catch { /* storage may be blocked */ }
      setMode(homeRequested(home, stored) && homeAllowed(detectEnvironment()).ok ? "home" : "classic");
    }, [home]);
    // The chat is the owner's: a viewer sees the briefing only, and the page makes no workspace calls for them.
    const owner = canUseChat(usePlatformSession());
    if (owner && ask) return <Shell><CharacterQuestion key={ask + getSessionGeneration()} target={ask} /></Shell>;
    if (mode === "home") return <Suspense fallback={<div className="fixed inset-0 bg-black" />}><UniverseHome fixture={fixture === "1"} /></Suspense>;
    return (
      <Shell>
        <div className="mx-auto w-full max-w-3xl px-4 pt-4"><OzoBriefing heading="Your morning briefing" /></div>
        {owner && <NewChat key={project ?? "none"} projectId={project ?? null} />}
      </Shell>
    );
  },
});
