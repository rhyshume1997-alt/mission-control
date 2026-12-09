import { PageIntro } from "@/components/mission/bits";
import { Link } from "@tanstack/react-router";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const states = [
  ["Unavailable", "Not built in this release."],
  ["Simulated", "Works only with labelled fixtures or demonstration data."],
  ["Implemented", "Built and tested, and switched off."],
  ["Configured", "You switched it on, through a gate or a host setting."],
  ["Commissioned", "Switched on, and you recorded an explicit approval."],
] as const;

export function DocsPage() {
  return (
    <div>
      <PageIntro
        kicker="Help"
        title="How Mission Control is built"
        lede="Every live capability starts off. Implemented means built and tested, not that your machines, models or accounts are connected. Simulated figures are illustrations. Unavailable means there is no reading."
      />
      <Tabs defaultValue="register" className="min-w-0 max-w-full">
        <TabsList>
          <TabsTrigger value="register">States</TabsTrigger>
          <TabsTrigger value="architecture">Architecture</TabsTrigger>
          <TabsTrigger value="roadmap">Roadmap</TabsTrigger>
          <TabsTrigger value="install">Install</TabsTrigger>
          <TabsTrigger value="security">Security</TabsTrigger>
        </TabsList>
        <TabsContent value="register">
          <article className="grid max-w-3xl gap-3 text-sm text-muted">
            <p>Each capability is in one of five states. Recording an approval never switches anything on; gates and host settings are separate and manual.</p>
            <dl className="grid gap-2">
              {states.map(([name, meaning]) => (
                <div key={name} className="grid gap-1 sm:grid-cols-[9rem_1fr]">
                  <dt className="font-medium text-fg">{name}</dt>
                  <dd>{meaning}</dd>
                </div>
              ))}
            </dl>
            <p>
              The live register, with the state of each capability on this server, is on{" "}
              <Link to="/integrations" className="underline">Integrations</Link> and, with the commissioning steps, on{" "}
              <Link to="/settings" className="underline">Settings</Link>. Only the operator can see it.
            </p>
          </article>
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
          <article className="grid max-w-3xl gap-3 text-sm text-muted">
            <p>
              The roadmap is kept in the repository, in <code className="font-mono text-xs">docs/ROADMAP.md</code>. It is the
              one list of everything asked for, and each row carries one status with its evidence.
            </p>
            <ul className="grid gap-1">
              <li><b className="font-medium text-fg">Planned</b>: agreed, not started.</li>
              <li><b className="font-medium text-fg">In progress</b>: being built now.</li>
              <li><b className="font-medium text-fg">Implemented</b>: the code exists and its automated tests pass.</li>
              <li><b className="font-medium text-fg">Tested</b>: shown working live, with real providers or real data.</li>
              <li><b className="font-medium text-fg">Deployed</b>: running on the Lenovo.</li>
              <li><b className="font-medium text-fg">Blocked</b>: waiting for you, with the reason named.</li>
            </ul>
            <p>New work is built on branches and reaches the Lenovo only after review and your approval.</p>
          </article>
        </TabsContent>
        <TabsContent value="install">
          <article className="grid max-w-3xl gap-3 text-sm text-muted">
            <p>
              Mission Control runs on a machine you control and is reached privately, through Tailscale Serve. Do not
              forward a router port or publish it to the internet.
            </p>
            <p>The step-by-step guides are in the repository:</p>
            <ul className="grid gap-1">
              <li><code className="font-mono text-xs">docs/INSTALL-UBUNTU.md</code>: the server on the Lenovo.</li>
              <li><code className="font-mono text-xs">docs/INSTALL-WINDOWS.md</code>: the Windows collector on the desktop.</li>
              <li><code className="font-mono text-xs">docs/DESKTOP-WORKER.md</code>: the desktop worker that runs agent jobs.</li>
              <li><code className="font-mono text-xs">docs/TABLET-ACCEPTANCE.md</code>: the tablet as a permanent screen on the Kiosk page.</li>
              <li><code className="font-mono text-xs">docs/RECOVERY-V0.9.md</code>: backups and restoring.</li>
            </ul>
            <p>
              The tablet and the phone are screens, not hosts. They sign in the normal way at the private address.
            </p>
          </article>
        </TabsContent>
        <TabsContent value="security">
          <article className="grid max-w-3xl gap-3 text-sm text-muted">
            <p>Sign-in is a local operator account stored in SQLite. It is not Google, X, or any other external account. Viewer accounts can read and cannot register collectors or restore the database.</p>
            <p>The admin switch is still only a preference. It cannot authorise a command.</p>
            <p>Collector tokens are shown once and stored as SHA-256 hashes. Do not commit collector.json. AI provider keys added on Connections are kept on the server in files only the service can read. Business integration credentials are files you place on the host; no browser page asks for them.</p>
            <p>Inputs that become links must be http or https and must not carry a username or password. Device names and notes are length-limited.</p>
            <p>A collector token can post readings and nothing else, so it cannot wake or change a machine. Destructive actions need a typed confirmation and stay default-deny.</p>
            <p>The local log can be edited by anyone who can open devtools. Treat it as a notebook.</p>
            <p>Dependency review belongs in the repository toolchain before a collector is allowed to run. Mission Control contacts outside services only for work you start, such as a chat or a mission, or through a connection you switched on.</p>
          </article>
        </TabsContent>
      </Tabs>
    </div>
  );
}
