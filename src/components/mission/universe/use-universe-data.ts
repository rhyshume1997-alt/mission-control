import { getSessionGeneration } from "@/lib/mission/workspace/session-generation";
import { useEffect, useState } from "react";
import { asOverview } from "@/lib/mission/integrations/present";
import type { UniverseFacts } from "@/lib/mission/universe/model";
import { usePlatformSession } from "@/lib/mission/platform/client";

const POLL_MS = 10_000;
const get = async (path: string, signal: AbortSignal): Promise<unknown | null> => {
  try {
    const r = await fetch(path, { credentials: "same-origin", headers: { "x-mc-request": "1" }, signal });
    return r.ok ? await r.json() : null;
  } catch { return null; }
};
const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Reads the host's own routes (read only) and hands the pure model its facts. A route that fails or answers 404 becomes
 * null and the model says so on screen; nothing is cached across polls beyond the last good answer for a section.
 * `fixture` swaps in the labelled demonstration facts, on the dev server only.
 */
export function useUniverseFacts(fixture: boolean): { facts: UniverseFacts | null; loading: boolean } {
  const session = usePlatformSession();
  const role: "operator" | "viewer" | "none" = session.authenticated ? (session.role === "operator" ? "operator" : "viewer") : "none";
  const generation = getSessionGeneration();
  const [reading, store] = useState<{ generation: number; fixture: boolean; facts: UniverseFacts } | null>(null);
  const facts = reading?.generation === generation && reading.fixture === fixture && reading.facts.viewer.role === role ? reading.facts : null;
  useEffect(() => {
    const setFacts = (value: UniverseFacts) => store({ generation, fixture, facts: value });
    if (fixture && import.meta.env.DEV) {
      let live = true;
      void import("@/lib/mission/universe/fixtures").then((m) => { if (live) setFacts(m.sampleFacts({ fixture: true, simulated: true, viewer: role })); });
      return () => { live = false; };
    }
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = async () => {
      if (document.hidden) return schedule();
      if (role !== "operator") { setFacts({ now: Date.now(), viewer: { role }, fixture: false, overview: null, office: null, projects: null, businesses: null }); return schedule(); }
      const [ov, office, projects, business] = await Promise.all([
        get("/api/v1/integrations/overview", abort.signal), get("/api/v1/office/state", abort.signal),
        get("/api/v1/workspace/projects", abort.signal), get("/api/v1/business/state", abort.signal),
      ]);
      if (abort.signal.aborted) return;
      const projectList = isRec(projects) && Array.isArray(projects.projects) ? (projects.projects as { id: string; name: string; archivedAt?: number | null }[]).filter((p) => typeof p.id === "string" && typeof p.name === "string" && !p.archivedAt).map((p) => ({ id: p.id, name: p.name })) : null;
      const bizList = isRec(business) && Array.isArray(business.workspaces) ? (business.workspaces as { id: string; name: string; integrations?: unknown[] }[]).filter((w) => typeof w.id === "string" && typeof w.name === "string").map((w) => ({ id: w.id, name: w.name, integrations: Array.isArray(w.integrations) ? w.integrations.length : 0 })) : null;
      setFacts({
        now: Date.now(), viewer: { role }, fixture: false, overview: asOverview(ov),
        office: isRec(office) && Array.isArray(office.tasks) && Array.isArray(office.capabilities) ? (office as unknown as UniverseFacts["office"]) : null,
        projects: projectList, businesses: bizList,
      });
      schedule();
    };
    const schedule = () => { if (!abort.signal.aborted) timer = setTimeout(() => void load(), POLL_MS); };
    const onVisible = () => { if (!document.hidden) { if (timer) clearTimeout(timer); void load(); } };
    document.addEventListener("visibilitychange", onVisible);
    void load();
    return () => { abort.abort(); if (timer) clearTimeout(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [fixture, role, generation]);
  return { facts, loading: facts === null };
}
