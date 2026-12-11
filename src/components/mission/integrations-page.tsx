import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { PageIntro, Panel } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { usePlatformSession } from "@/lib/mission/platform/client";
import { IntegrationsOverview } from "@/components/mission/integrations-overview";

/** Where each kind of connection is set up. Nothing here connects to anything; it points to the page that does. */
const places = [
  { to: "/connections", title: "Connections", text: "AI providers, keys kept on the server, local models through Ollama, and the tools the desktop worker reports." },
  { to: "/businesses", title: "Businesses", text: "Read-only GitHub, Vercel, website availability, n8n, Supabase and calendar feeds, connected and approved one workspace at a time." },
  { to: "/devices", title: "Devices", text: "Collectors on your machines. Each has its own token, which you can revoke." },
  { to: "/network", title: "Network", text: "What the collectors can see of your network. It changes no router, firewall or Tailscale setting." },
  { to: "/security", title: "Security", text: "Sys reports what the collectors and Mission Control record. He changes nothing." },
  { to: "/settings", title: "Settings", text: "System readiness, the capability register and the commissioning sequence." },
] as const;

type Cap = { id: string; area: string; name: string; state: string; enable: string };
type Register = { count: Record<string, number>; capabilities: Cap[] };
/** The register comes from the server as JSON; check its shape before rendering it. */
function asRegister(body: unknown): Register | null {
  if (!body || typeof body !== "object") return null;
  const { count, capabilities } = body as Partial<Register>;
  if (!count || typeof count !== "object" || !Array.isArray(capabilities)) return null;
  const ok = capabilities.every((c) => c && typeof c.id === "string" && typeof c.name === "string" && typeof c.state === "string" && typeof c.area === "string");
  return ok ? { count, capabilities } : null;
}
const tone: Record<string, string> = { unavailable: "text-subtle", simulated: "text-warn", implemented: "text-info", configured: "text-ok", commissioned: "text-ok" };

export function IntegrationsPage() {
  const session = usePlatformSession();
  const operator = session.role === "operator";
  const [register, setRegister] = useState<Register | null | "failed">(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setRegister(null);
    if (!operator) return;
    const abort = new AbortController();
    fetch("/api/v1/release/state", { credentials: "same-origin", headers: { "x-mc-request": "1" }, signal: abort.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((body) => setRegister(asRegister(body) ?? "failed"))
      .catch(() => {
        if (!abort.signal.aborted) setRegister("failed");
      });
    return () => abort.abort();
  }, [operator, session.email, attempt]);

  return (
    <div>
      <PageIntro
        kicker="Services and integrations"
        title="What is connected, and whether it works"
        lede="Every service shows one of five states, decided on the server from real evidence. Fixture and simulated data is never shown as connected or operational. Keys and tokens stay on the server; this page never asks for one."
      />
      <IntegrationsOverview />
      <h2 className="mt-6 mb-3 text-sm font-medium">Where each connection is set up</h2>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2 [&>*]:min-w-0">
        {places.map((place) => (
          <Link
            key={place.to}
            to={place.to}
            className="block rounded-2xl border border-border bg-surface px-4 py-3 hover:border-accent"
          >
            <span className="block text-sm font-medium">{place.title}</span>
            <span className="mt-1 block text-xs text-muted">{place.text}</span>
          </Link>
        ))}
      </div>
      <div className="mt-5">
        <Panel title="What is switched on">
          {!operator ? (
            <p className="text-sm text-muted">Only the operator can see the live capability register.</p>
          ) : register === null ? (
            <p role="status" className="text-sm text-muted">Reading the register…</p>
          ) : register === "failed" ? (
            <div role="status" className="flex flex-wrap items-center gap-3">
              <p className="text-sm text-muted">The register could not be read.</p>
              <Button variant="secondary" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
            </div>
          ) : (
            <>
              <p className="text-sm text-muted">
                {Object.entries(register.count)
                  .filter(([, n]) => n > 0)
                  .map(([state, n]) => `${n} ${state}`)
                  .join(", ")}
                . Configured and commissioned mean you switched them on; implemented means built and tested but off.
              </p>
              <ul className="mt-3 grid gap-2 text-sm">
                {register.capabilities.map((c) => (
                  <li key={c.id} className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 border-t border-border pt-2">
                    <span className="min-w-0">
                      {c.name} <span className="text-xs text-subtle">{c.area}</span>
                    </span>
                    <span className={`font-mono text-xs ${tone[c.state] ?? "text-subtle"}`}>{c.state}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Panel>
      </div>
    </div>
  );
}
