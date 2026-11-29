import { PageIntro } from "@/components/mission/bits";
import { capabilityRegister } from "@/lib/mission/model";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export function DocsPage() {
  const areas = [...new Set(capabilityRegister.map((entry) => entry.area))];
  return (
    <div>
      <PageIntro
        kicker="Docs"
        title="How this phase is built"
        lede="Implemented means the code is in this repository and covered by tests. It does not mean your machines, models, or accounts are connected. Simulated figures are illustrations. Unavailable means there is no reading."
      />
      <Tabs defaultValue="register" className="min-w-0 max-w-full">
        <TabsList>
          <TabsTrigger value="register">Register</TabsTrigger>
          <TabsTrigger value="architecture">Architecture</TabsTrigger>
          <TabsTrigger value="roadmap">Roadmap</TabsTrigger>
          <TabsTrigger value="install">Install</TabsTrigger>
          <TabsTrigger value="security">Security</TabsTrigger>
        </TabsList>
        <TabsContent value="register">
          <div className="grid gap-4 [&>*]:min-w-0">
            {areas.map((area) => (
              <section key={area}>
                <h2 className="mb-2 text-sm font-medium">{area}</h2>
                <div className="overflow-x-auto rounded-3xl border border-border">
                  <table className="w-full min-w-[40rem] text-left text-sm">
                    <thead className="text-xs text-subtle">
                      <tr>
                        <th className="px-3 py-2 font-medium">Capability</th>
                        <th className="px-3 py-2 font-medium">Phase</th>
                        <th className="px-3 py-2 font-medium">State</th>
                        <th className="px-3 py-2 font-medium">Notes</th>
                      </tr>
                    </thead>
                    <tbody>
                      {capabilityRegister
                        .filter((entry) => entry.area === area)
                        .map((entry) => (
                          <tr key={entry.id} className="border-t border-border">
                            <td className="px-3 py-3">{entry.name}</td>
                            <td className="px-3 py-3 font-mono text-xs">{entry.phase}</td>
                            <td className="px-3 py-3 font-mono text-xs">{entry.status.replaceAll("_", " ")}</td>
                            <td className="px-3 py-3 text-muted">{entry.summary}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ))}
          </div>
        </TabsContent>
        <TabsContent value="architecture">
          <article className="grid max-w-3xl gap-3 text-sm text-muted">
            <p>
              The interface is TanStack Start, React, TypeScript, and Tailwind. SQLite, via Node's built-in
              driver, holds the operator profile, sessions, collector tokens, and telemetry. Postgres was not
              added. The 8GB Lenovo should not run a second database just to keep this dashboard.
            </p>
            <p>
              Sessions are scrypt password hashes and httpOnly cookies. Google, X, and other external accounts
              are intentionally not connected. A sandbox preview session is enabled only when
              MC_PREVIEW_SESSION=1. Docker Compose leaves that off.
            </p>
            <p>
              Windows and Ubuntu collectors are Python scripts on the machine they measure. They post JSON with
              a bearer token. A missing sensor is null. The dashboard container does not receive the Docker
              socket. The Ubuntu agent may call the docker CLI on the host, and it records an error if that fails.
            </p>
            <p>
              The tablet reads the server, so it can stay on when the Windows desktop is off. If the server
              itself is down, the tablet keeps the last profile in the browser and does not invent telemetry.
            </p>
            <p>
              Demonstration numbers are a pure function of a tick. Tests pin their ranges so a sample cannot
              quietly become “your GPU”. Actual mode hides them.
            </p>
          </article>
        </TabsContent>
        <TabsContent value="roadmap">
          <ol className="grid max-w-3xl gap-3 text-sm">
            <li><strong className="font-medium">Phase 1 — now.</strong> Interface, tablet panel, records, simulated profile, docs, tests.</li>
            <li><strong className="font-medium">Phase 2 — in this build, not attached to hardware.</strong> SQLite, sessions, device tokens, Windows and Ubuntu collectors, heartbeat, and database backup. No machine has been enrolled.</li>
            <li><strong className="font-medium">Phase 3 — local AI.</strong> Ollama inventory and chat only after a private endpoint is configured. NVIDIA samples already have a collector field; nothing here queried a GPU.</li>
            <li><strong className="font-medium">Phase 4 — business read-only.</strong> GitHub, Vercel, uptime, n8n history. Separate credentials from the homelab. No customer writes.</li>
            <li><strong className="font-medium">Phase 5 — access.</strong> Tailscale, then a deny-by-default command channel for Wake-on-LAN and approved workflow runs.</li>
            <li><strong className="font-medium">Phase 6 — storage.</strong> Real disk trends, backup jobs, and a restore test that records evidence.</li>
            <li><strong className="font-medium">Phase 7 — product.</strong> Modular enough to offer through Build AI Here, still private by default.</li>
          </ol>
        </TabsContent>
        <TabsContent value="install">
          <article className="grid max-w-3xl gap-3 text-sm text-muted">
            <p>
              Run this on a machine you control. Do not publish port 8080 to the internet. When Tailscale
              exists, prefer its interface or an SSH tunnel. Firewall everything else.
            </p>
            <p className="text-fg">Windows workstation</p>
            <p>
              Install Node.js 22. From the project folder run <code className="font-mono text-xs">npm install</code> and{" "}
              <code className="font-mono text-xs">npm run dev</code>. Open the app on localhost. This does not
              install the collector. The Windows agent calls nvidia-smi on that PC. It does not run inside the browser.
            </p>
            <p className="text-fg">Ubuntu on the Lenovo</p>
            <p>
              Install Ubuntu Server only when you are ready. Then use Docker Compose from deploy/ or Node 22
              under a dedicated user. Set MC_OPERATOR_PASSWORD in the shell environment. Leave
              MC_PREVIEW_SESSION unset. Bind to loopback or Tailscale. Do not forward a router port.
            </p>
            <p>
              Docker is optional and documented in the repository under deploy/. Native Node is the lower-memory
              choice. The container publishes to loopback only. Collectors are not in the container, and the
              Docker socket is not mounted.
            </p>
            <p>
              Galaxy Tab A8: open the tablet route in landscape, use the browser install prompt or Fully Kiosk,
              enable keep-awake in Kiosk if the wake lock is refused, and point the start URL at the tablet
              view. The tablet is a display. It should not host the app.
            </p>
            <p>
              iPhone: same private address once Tailscale exists. Until then, do not expose the app to make the
              phone reach it.
            </p>
          </article>
        </TabsContent>
        <TabsContent value="security">
          <article className="grid max-w-3xl gap-3 text-sm text-muted">
            <p>Sign-in is a local operator account stored in SQLite. It is not Google, X, or any other external account. Viewer accounts can read and cannot register collectors or restore the database.</p>
            <p>The admin switch is still only a preference. It cannot authorise a command.</p>
            <p>Collector tokens are shown once and stored as SHA-256 hashes. Do not commit collector.json. API keys for GitHub, Stripe, and the rest are still refused.</p>
            <p>Inputs that become links must be http or https and must not carry a username or password. Device names and notes are length-limited.</p>
            <p>Monitoring and commands will be separate processes. A read token cannot wake a machine. Destructive actions need a second confirmation and stay default-deny.</p>
            <p>The local log can be edited by anyone who can open devtools. Treat it as a notebook.</p>
            <p>Dependency review belongs in the repository toolchain before a collector is allowed to run. This phase does not phone home.</p>
          </article>
        </TabsContent>
      </Tabs>
    </div>
  );
}
