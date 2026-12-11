import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/mission/bits";
import { pageQuery, platformRequest, usePlatformSession } from "@/lib/mission/platform/client";
import { coveredByOverview } from "@/lib/mission/integrations/present";
import { DEFAULT_ASSISTANT_NAME, moduleLabel, modules } from "@/lib/mission/platform/modules";
import { useMission } from "@/lib/mission/store";
import { refreshSession } from "@/lib/mission/sync-client";

const selectClass = "h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm text-fg";

function usePlatformQuery<T>(path: string, enabled = true) {
  const [version, setVersion] = useState(0);
  const key = `${path}:${version}`;
  const [result, setResult] = useState<{ key: string; data?: T; error?: string }>();
  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    void platformRequest<T>(path, "GET", undefined, abort.signal).then(
      (data) => {
        if (!abort.signal.aborted) setResult({ key, data });
      },
      (error: Error) => {
        if (!abort.signal.aborted) setResult({ key, error: error.message });
      },
    );
    return () => abort.abort();
  }, [path, key, enabled]);
  return {
    data: enabled && result?.key === key ? result.data : undefined,
    error: enabled && result?.key === key ? result.error : undefined,
    reload: () => setVersion((value) => value + 1),
  };
}

function useAction() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  return {
    pending,
    error,
    async run(action: () => Promise<unknown>, done: () => void) {
      setPending(true);
      setError("");
      try {
        await action();
        done();
      } catch (error) {
        setError(error instanceof Error ? error.message : "Request failed.");
      } finally {
        setPending(false);
      }
    },
  };
}

function Status({ error, children }: { error?: string; children?: ReactNode }) {
  return (
    <p role={error ? "alert" : "status"} className="break-words text-sm text-muted">
      {error || children}
    </p>
  );
}

type Page<T> = { rows: T[]; next: boolean };

function Pager({ page, next, set }: { page: number; next: boolean; set: (page: number) => void }) {
  if (!page && !next) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <Button variant="secondary" disabled={page === 0} onClick={() => set(page - 1)}>
        Previous
      </Button>
      <span className="text-sm text-muted">Page {page + 1}</span>
      <Button variant="secondary" disabled={!next} onClick={() => set(page + 1)}>
        Next
      </Button>
    </div>
  );
}

const date = (time: number | null) => (time ? new Date(time).toLocaleString() : "None");

type InboxRow = {
  id: string;
  source: string;
  severity: string;
  title: string;
  message: string;
  state: string;
  device_id: string | null;
  integration_id: string | null;
  project_id: string | null;
  updated_at: number;
  occurrences: number;
  simulated: number;
  link?: string | null;
};

export function NotificationsPage() {
  const session = usePlatformSession();
  const demo =
    useMission((state) => state.dataMode === "demo") && session.platformSimulation === true;
  const [state, setState] = useState("active");
  const [severity, setSeverity] = useState("");
  const [related, setRelated] = useState("");
  const [groupOverride, setGroup] = useState<string>();
  const group =
    groupOverride ??
    session.modules?.find((entry) => entry.id === "notifications")?.configuration.defaultGroup ??
    "source";
  const [page, setPage] = useState(0);
  const params = pageQuery(page, demo);
  params.set("state", state);
  params.set("severity", severity);
  params.set("related", related);
  const query = usePlatformQuery<Page<InboxRow>>(`notifications?${params}`);
  const action = useAction();
  const grouped = new Map<string, InboxRow[]>();
  for (const row of query.data?.rows ?? []) {
    const key = group === "severity" ? row.severity : row.source;
    const rows = grouped.get(key) ?? [];
    rows.push(row);
    grouped.set(key, rows);
  }

  return (
    <div className="max-w-4xl space-y-4">
      <h1 className="text-2xl font-medium">Notifications</h1>
      <Panel
        title="Inbox"
        extra={
          <Button variant="secondary" onClick={query.reload}>
            Refresh
          </Button>
        }
      >
        <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <label className="text-sm">
            State
            <select
              className={selectClass}
              value={state}
              onChange={(event) => {
                setState(event.target.value);
                setPage(0);
              }}
            >
              {["active", "unread", "read", "acknowledged", "dismissed"].map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            Severity
            <select
              className={selectClass}
              value={severity}
              onChange={(event) => {
                setSeverity(event.target.value);
                setPage(0);
              }}
            >
              <option value="">All severities</option>
              {["info", "warning", "critical"].map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            Related ID
            <input
              className={selectClass}
              maxLength={80}
              value={related}
              onChange={(event) => {
                setRelated(event.target.value);
                setPage(0);
              }}
            />
          </label>
          <label className="text-sm">
            Group by
            <select
              className={selectClass}
              value={group}
              onChange={(event) => setGroup(event.target.value)}
            >
              <option value="source">Source</option>
              <option value="severity">Severity</option>
            </select>
          </label>
        </div>
        {demo && session.role === "operator" && (
          <Button
            variant="secondary"
            disabled={action.pending}
            onClick={() =>
              void action.run(
                () =>
                  platformRequest("notifications/fixture", "POST", {
                    key: crypto.randomUUID(),
                    severity: "warning",
                  }),
                query.reload,
              )
            }
          >
            Add simulated notification
          </Button>
        )}
        <Status error={action.error || query.error}>
          {query.data ? !query.data.rows.length && "No matching notifications." : "Loading inbox…"}
        </Status>
        {[...grouped].map(([label, rows]) => (
          <section key={label} className="mt-4 space-y-2" aria-label={label}>
            <h3 className="text-sm font-medium capitalize">{label}</h3>
            {rows.map((row) => (
              <article key={row.id} className="rounded-xl border border-border bg-surface-2 p-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <h4 className="font-medium">{row.title}</h4>
                  <span className="text-muted">
                    {row.severity} · {row.state} · {row.occurrences} occurrence
                    {row.occurrences === 1 ? "" : "s"}
                  </span>
                </div>
                <p className="mt-1 break-words text-sm text-muted">{row.message}</p>
                {row.link && /^\/(?!\/)/.test(row.link) && (
                  <p className="mt-1 text-sm">
                    <a className="text-accent underline" href={row.link}>{row.link === "/" ? "Open the briefing" : "Open the conversation"}</a>
                  </p>
                )}
                <p className="mt-1 break-words font-mono text-xs text-muted">
                  {[date(row.updated_at), row.device_id, row.integration_id, row.project_id]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {(
                    [
                      ["read", "Mark read"],
                      ["acknowledged", "Acknowledge"],
                      ["dismissed", "Dismiss"],
                    ] as const
                  )
                    .slice(
                      (
                        { unread: 0, read: 1, acknowledged: 2, dismissed: 3 } as Record<
                          string,
                          number
                        >
                      )[row.state],
                    )
                    .map(([next, caption]) => (
                      <Button
                        key={next}
                        variant="secondary"
                        disabled={action.pending}
                        onClick={() =>
                          void action.run(
                            () =>
                              platformRequest(
                                `notifications/${row.id}?${pageQuery(0, demo)}`,
                                "PUT",
                                { state: next },
                              ),
                            query.reload,
                          )
                        }
                      >
                        {caption}
                      </Button>
                    ))}
                </div>
              </article>
            ))}
          </section>
        ))}
        <Pager page={page} next={query.data?.next ?? false} set={setPage} />
      </Panel>
    </div>
  );
}

type ApprovalRow = {
  id: string;
  action_json: string;
  action_hash: string;
  expires_at: number;
  status: string;
};

export function ApprovalsPage() {
  const session = usePlatformSession();
  const demo =
    useMission((state) => state.dataMode === "demo") && session.platformSimulation === true;
  const [page, setPage] = useState(0);
  const query = usePlatformQuery<Page<ApprovalRow>>(`approvals?${pageQuery(page, demo)}`, demo);
  const action = useAction();
  return (
    <div className="max-w-4xl space-y-4">
      <h1 className="text-2xl font-medium">Approvals</h1>
      <Panel
        title="Review queue"
        extra={
          demo && (
            <Button variant="secondary" onClick={query.reload}>
              Refresh
            </Button>
          )
        }
      >
        {demo ? (
          <>
            <p className="mb-3 text-sm text-muted">
              Simulated requests record a decision without executing an action.
            </p>
            <Button
              variant="secondary"
              disabled={action.pending}
              onClick={() =>
                void action.run(
                  () =>
                    platformRequest("approvals", "POST", {
                      requestKey: crypto.randomUUID(),
                      action: "fixture.review",
                      target: "fixture-device",
                      parameters: { scenario: "health" },
                      expiresAt: Date.now() + 5 * 60_000,
                    }),
                  query.reload,
                )
              }
            >
              Create simulated request
            </Button>
            <Status error={action.error || query.error}>
              {query.data ? !query.data.rows.length && "No requests." : "Loading approvals…"}
            </Status>
            {query.data?.rows.map((row) => (
              <article
                key={row.id}
                className="mt-3 rounded-xl border border-border bg-surface-2 p-3"
              >
                <h3 className="text-sm font-medium">Simulated request · {row.status}</h3>
                <p className="text-sm text-muted">Expires {date(row.expires_at)}</p>
                <details className="my-2 text-sm" open={row.status === "pending"}>
                  <summary>Exact action and permission</summary>
                  <pre className="mt-2 whitespace-pre-wrap break-all text-xs">
                    {JSON.stringify(JSON.parse(row.action_json), null, 2)}
                  </pre>
                  <p className="break-all font-mono text-xs text-muted">
                    SHA-256 {row.action_hash}
                  </p>
                </details>
                {row.status === "pending" && (
                  <div className="flex flex-wrap gap-2">
                    {(["approve", "reject"] as const).map((decision) => (
                      <Button
                        key={decision}
                        variant="secondary"
                        disabled={action.pending}
                        onClick={() =>
                          void action.run(
                            () =>
                              platformRequest(`approvals/${row.id}`, "POST", {
                                hash: row.action_hash,
                                decision,
                              }),
                            query.reload,
                          )
                        }
                      >
                        {decision === "approve" ? "Approve simulation" : "Reject request"}
                      </Button>
                    ))}
                  </div>
                )}
              </article>
            ))}
            <Pager page={page} next={query.data?.next ?? false} set={setPage} />
          </>
        ) : (
          <Status>
            There are no live approval actions. Simulation requires Demo mode and a development
            fixture session.
          </Status>
        )}
      </Panel>
    </div>
  );
}

type Resources = {
  notificationTextBytes: number;
  disk: {
    databaseBytes: number;
    walBytes: number;
    sharedMemoryBytes: number;
    preRestoreBytes: number;
    totalBytes: number;
  };
  memory: { rssBytes: number; heapUsedBytes: number };
  limits: {
    eventDays: number;
    historyDays: number;
    events: number;
    notifications: number;
    warningBytes: number;
    stopBytes: number;
  };
  storageStatus: string;
  rows: { events: number; notifications: number; inboxStates: number; approvals: number };
};
const size = (bytes: number) => `${(bytes / 1_048_576).toFixed(1)} MiB`;

export function PlatformSettings() {
  const session = usePlatformSession();
  const operator = session.role === "operator" && session.authenticated;
  const resources = usePlatformQuery<Resources>("resources", operator);
  const action = useAction();
  if (!operator) return null;
  const report = resources.data;
  return (
    <div className="mt-5 grid gap-4 xl:grid-cols-2">
      <Panel title="Modules">
        <Status error={action.error} />
        <div className="divide-y divide-border">
          {session.modules?.map((state) => (
            <div
              key={state.id}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2 text-sm"
            >
              <span>
                {moduleLabel(state.id, state.configuration)}{" "}
                <span className="text-xs text-muted">· {state.availability}</span>
              </span>
              <div className="flex flex-wrap gap-3">
                {state.id === "assistant" && (
                  <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
                    event.preventDefault();
                    const displayName = String(new FormData(event.currentTarget).get("displayName") ?? "").trim();
                    void action.run(async () => {
                      await platformRequest("modules/assistant", "PUT", {
                        enabled: state.enabled, viewerRead: state.viewerRead,
                        configuration: displayName ? { displayName } : {},
                      });
                      await refreshSession();
                    }, () => {});
                  }}>
                    <label className="text-sm">Assistant display name
                      <input className={selectClass} name="displayName" maxLength={32}
                        key={state.configuration.displayName ?? ""} defaultValue={state.configuration.displayName}
                        placeholder={DEFAULT_ASSISTANT_NAME} />
                    </label>
                    <Button type="submit" variant="secondary" disabled={action.pending}>Save assistant name</Button>
                  </form>
                )}
                {state.id === "notifications" && (
                  <label className="flex min-h-11 items-center gap-1.5">
                    Default grouping
                    <select
                      className="rounded border border-border bg-surface px-2"
                      value={state.configuration.defaultGroup ?? "source"}
                      disabled={action.pending}
                      onChange={(event) => {
                        const patch = {
                          enabled: state.enabled,
                          viewerRead: state.viewerRead,
                          configuration: { defaultGroup: event.target.value },
                        };
                        void action.run(
                          async () => {
                            await platformRequest("modules/notifications", "PUT", patch);
                            await refreshSession();
                          },
                          () => {},
                        );
                      }}
                    >
                      <option value="source">Source</option>
                      <option value="severity">Severity</option>
                    </select>
                  </label>
                )}
                {(["enabled", "viewerRead"] as const).map((key) => (
                  <label key={key} className="flex min-h-11 items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={state[key]}
                      disabled={
                        action.pending ||
                        "fixed" in modules[state.id] ||
                        (key === "viewerRead" && state.id === "approvals")
                      }
                      onChange={(event) => {
                        const patch = {
                          enabled: state.enabled,
                          viewerRead: state.viewerRead,
                          [key]: event.target.checked,
                        };
                        void action.run(
                          async () => {
                            await platformRequest(`modules/${state.id}`, "PUT", patch);
                            await refreshSession();
                          },
                          () => {},
                        );
                      }}
                    />
                    {key === "enabled" ? "Enabled" : "Viewer read"}
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Panel>
      <Panel
        title="Application resources"
        extra={
          <Button variant="secondary" onClick={resources.reload}>
            Refresh
          </Button>
        }
      >
        <Status error={resources.error}>{!report && "Loading resource report…"}</Status>
        {report && (
          <dl className="space-y-2 whitespace-normal text-sm">
            {[
              ["SQLite", size(report.disk.databaseBytes)],
              ["WAL and shared memory", size(report.disk.walBytes + report.disk.sharedMemoryBytes)],
              ["Pre-restore snapshot", size(report.disk.preRestoreBytes)],
              ["Tracked storage", `${size(report.disk.totalBytes)} · ${report.storageStatus}`],
              ["Process RSS", size(report.memory.rssBytes)],
              ["JavaScript heap used", size(report.memory.heapUsedBytes)],
              [
                "Events",
                `${report.rows.events} / ${report.limits.events} · ${report.limits.eventDays} days`,
              ],
              [
                "Notifications",
                `${report.rows.notifications} / ${report.limits.notifications} · ${report.limits.historyDays} days`,
              ],
              ["Notification text", size(report.notificationTextBytes)],
              ["Inbox state rows", report.rows.inboxStates],
              ["Approvals", report.rows.approvals],
            ].map(([name, value]) => (
              <div key={name} className="flex flex-wrap justify-between gap-2">
                <dt className="text-muted">{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </Panel>
    </div>
  );
}

type Integration = {
  id: string;
  label: string;
  connection: string;
  configuration: string;
  simulated: boolean;
  enabled: boolean;
  moduleEnabled: boolean;
  capabilities: string[];
  operations: { id: string; permission: string }[];
  timeoutMs: number | null;
  lastConnectionAt: number | null;
  lastMeasurementAt: number | null;
  error: string | null;
  reading: { value: number } | null;
};

export function PlatformIntegrations() {
  const session = usePlatformSession();
  const operator = session.authenticated && session.role === "operator";
  const demo =
    useMission((state) => state.dataMode === "demo") && session.platformSimulation === true;
  const query = usePlatformQuery<{ integrations: Integration[] }>(
    `integrations?${pageQuery(0, demo)}`,
    operator,
  );
  const action = useAction();
  if (!operator) return null;
  return (
    <Panel
      className="mt-5"
      title="Older capability list (simulated adapters)"
      extra={
        <Button variant="secondary" onClick={query.reload}>
          Refresh
        </Button>
      }
    >
      <p className="mb-3 text-sm text-muted">This is the older list of simulated adapters. For whether a real service is connected or working, use Services and connections above: where that covers a service, its state is shown there and not repeated here.</p>
      <Status error={action.error || query.error}>
        {!query.data && "Loading adapter register…"}
      </Status>
      <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {query.data?.integrations.map((integration) => (
          <li key={integration.id} className="rounded-xl border border-border p-3 text-sm">
            <h3 className="font-medium">{integration.label}</h3>
            {coveredByOverview(integration.id) ? (
              <p className="text-muted">State: see Services and connections above.</p>
            ) : (
              <p className="text-muted">
                {integration.simulated ? "Simulation · " : ""}
                {integration.connection.replaceAll("_", " ")} ·{" "}
                {integration.configuration.replaceAll("_", " ")}
              </p>
            )}
            <p className="text-muted">{integration.capabilities.join(", ")}</p>
            {integration.simulated && (
              <>
                <p className="text-muted">Last connection {date(integration.lastConnectionAt)}</p>
                <p className="text-muted">
                  Last measurement {date(integration.lastMeasurementAt)}
                  {integration.reading && ` · ${integration.reading.value}`}
                </p>
                <p className="break-words text-muted">
                  {integration.timeoutMs} ms timeout · {integration.operations[0]?.permission}
                </p>
                {integration.error && (
                  <p className="text-muted">{integration.error.replaceAll("_", " ")}</p>
                )}
                <Button
                  variant="secondary"
                  className="mt-2 mr-2"
                  disabled={action.pending || (!integration.enabled && !integration.moduleEnabled)}
                  onClick={() =>
                    void action.run(
                      () =>
                        platformRequest(`integrations/${integration.id}`, "PUT", {
                          enabled: !integration.enabled,
                        }),
                      query.reload,
                    )
                  }
                >
                  {integration.enabled ? "Disable fixture" : "Enable fixture"}
                </Button>
                <Button
                  className="mt-2"
                  variant="secondary"
                  disabled={action.pending || integration.connection === "disabled"}
                  onClick={() =>
                    void action.run(
                      async () => {
                        try {
                          await platformRequest(
                            `integrations/${integration.id}/measure`,
                            "POST",
                            {},
                          );
                        } finally {
                          query.reload();
                        }
                      },
                      () => {},
                    )
                  }
                >
                  Run fixture
                </Button>
              </>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
