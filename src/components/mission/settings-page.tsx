import { HOME_KEY } from "@/lib/mission/universe/home";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { PageIntro, Panel, SourceMark } from "@/components/mission/bits";
import { useMission } from "@/lib/mission/store";
import { TabletLoginPanel } from "@/components/mission/tablet-login-panel";
import { CommissioningCentre } from "@/components/mission/commissioning-centre";
import { downloadBackup, getSync, login, logout, restoreBackup, subscribeSync } from "@/lib/mission/sync-client";

/** Off by default. When on, Mission Control opens on the full-screen realistic Universe with the dashboard in a floating tablet. */
function UniverseHomeSetting() {
  const [on, setOn] = useState(false);
  useEffect(() => { try { setOn(window.localStorage.getItem(HOME_KEY) === "1"); } catch { /* storage may be blocked */ } }, []);
  const flip = () => { const next = !on; setOn(next); try { if (next) window.localStorage.setItem(HOME_KEY, "1"); else window.localStorage.removeItem(HOME_KEY); } catch { /* not saved */ } };
  return (
    <div className="grid gap-2 text-sm">
      <label className="flex items-center gap-3"><input type="checkbox" checked={on} onChange={flip} data-testid="universe-home-setting" className="size-5" /><span>Open Mission Control on the full-screen Universe</span></label>
      <p className="text-xs text-muted">Experimental. Your dashboard pages float over the scene in a tablet panel. This browser only. Devices without 3D, or short of resources, keep the classic layout. The classic layout is always one click away, or use /?home=classic.</p>
    </div>
  );
}

export function SettingsPage() {
  const operatorName = useMission((state) => state.operatorName);
  const setOperatorName = useMission((state) => state.setOperatorName);
  const theme = useMission((state) => state.theme);
  const setTheme = useMission((state) => state.setTheme);
  const dataMode = useMission((state) => state.dataMode);
  const setDataMode = useMission((state) => state.setDataMode);
  const adminUnlocked = useMission((state) => state.adminUnlocked);
  const setAdminUnlocked = useMission((state) => state.setAdminUnlocked);
  const alertCpuPct = useMission((state) => state.alertCpuPct);
  const setAlertCpuPct = useMission((state) => state.setAlertCpuPct);
  const tablet = useMission((state) => state.tablet);
  const setTablet = useMission((state) => state.setTablet);
  const pushAudit = useMission((state) => state.pushAudit);
  const resetLocal = useMission((state) => state.resetLocal);
  const [name, setName] = useState(operatorName);
  const [confirm, setConfirm] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [sync, setSync] = useState(getSync());

  useEffect(() => subscribeSync(() => setSync({ ...getSync() })), []);

  return (
    <div>
      <PageIntro
        kicker="Settings"
        title="Profile"
        lede="Layout, devices, and these preferences sync through the signed-in SQLite profile when the server is reachable. This browser keeps a copy while it is not. No external account is connected."
      />
      <div className="grid gap-3 lg:grid-cols-2">
        <Panel title="Operator" extra={<SourceMark origin="record" freshness="current" />}>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              setOperatorName(name);
              pushAudit("Operator name set", name || "Operator");
            }}
          >
            <label className="grid gap-1">
              <Label>Name</Label>
              <Input value={name} onChange={(event) => setName(event.target.value)} />
            </label>
            <Button type="submit" variant="secondary">
              Save name
            </Button>
          </form>
          <p className="mt-3 text-xs text-muted">
            {sync.session.authenticated
              ? `${sync.session.preview ? "Sandbox preview session. " : ""}${sync.session.email} · ${sync.session.role}`
              : "Signed out. The name above is a label until you sign in."}
          </p>
        </Panel>
        <Panel title="Universe home (experimental)"><UniverseHomeSetting /></Panel>
        <Panel title="Session" extra={<SourceMark origin={sync.session.authenticated ? "record" : "none"} freshness={sync.session.authenticated ? "current" : "none"} />}>
          <p className="text-sm text-muted">{sync.detail}</p>
          {sync.session.expiresAt ? (
            <p className="mt-2 text-xs text-muted">
              Session expires {new Date(sync.session.expiresAt).toLocaleString()}. It is an httpOnly cookie, not a token in this page.
            </p>
          ) : null}
          {sync.session.authenticated ? (
            <Button className="mt-3" variant="secondary" onClick={() => void logout()}>
              Sign out
            </Button>
          ) : (
            <form
              className="mt-3 grid gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void login(email, password).then((message) => setAuthError(message));
              }}
            >
              <label className="grid gap-1">
                <Label>Email</Label>
                <Input value={email} autoComplete="username" onChange={(event) => setEmail(event.target.value)} />
              </label>
              <label className="grid gap-1">
                <Label>Password</Label>
                <Input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </label>
              <Button type="submit">Sign in</Button>
              {authError ? <p className="text-sm text-muted">{authError}</p> : null}
            </form>
          )}
          <p className="mt-3 text-xs text-muted">
            Production requires MC_OPERATOR_PASSWORD on the server. The sandbox may open a preview session so this
            screen stays usable. That switch is off in Docker Compose.
          </p>
        </Panel>
        <Panel title="Appearance">
          <div className="grid gap-3">
            <Row label="Light theme">
              <Switch
                checked={theme === "light"}
                onCheckedChange={(checked) => setTheme(checked ? "light" : "dark")}
                aria-label="Light theme"
              />
            </Row>
            <Row label="Demonstration profile">
              <Switch
                checked={dataMode === "demo"}
                onCheckedChange={(checked) => setDataMode(checked ? "demo" : "actual")}
                aria-label="Demonstration profile"
              />
            </Row>
            <label className="grid gap-1 text-sm">
              <Label>Illustrative CPU alert at</Label>
              <Input
                type="number"
                min={50}
                max={99}
                value={alertCpuPct}
                onChange={(event) => setAlertCpuPct(Number(event.target.value))}
              />
            </label>
          </div>
        </Panel>
        <TabletLoginPanel />
        <Panel title="Tablet panel">
          <label className="grid gap-1 text-sm">
            <Label>Dimming</Label>
            <input
              type="range"
              min={0}
              max={70}
              value={Math.round(tablet.dim * 100)}
              onChange={(event) => setTablet({ dim: Number(event.target.value) / 100 })}
              aria-label="Panel dimming"
            />
          </label>
          <label className="mt-3 grid gap-1 text-sm">
            <Label>Rotate every (seconds)</Label>
            <Input
              type="number"
              min={10}
              max={120}
              value={tablet.rotateSeconds}
              onChange={(event) => setTablet({ rotateSeconds: Number(event.target.value) })}
            />
          </label>
          <div className="mt-3">
            <Row label="Minimal motion on the panel">
              <Switch
                checked={tablet.minimalMotion}
                onCheckedChange={(checked) => setTablet({ minimalMotion: checked })}
                aria-label="Minimal motion"
              />
            </Row>
          </div>
          <label className="mt-3 grid gap-1 text-sm">
            <Label>Refresh every (seconds)</Label>
            <Input
              type="number"
              min={5}
              max={120}
              value={tablet.refreshSeconds}
              onChange={(event) => setTablet({ refreshSeconds: Number(event.target.value) })}
            />
          </label>
        </Panel>
        <Panel title="Database">
          <p className="text-sm text-muted">
            Download a SQLite backup or restore profile and telemetry. Restore signs out all sessions and keeps current accounts and collector access.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                void downloadBackup().then((message) => setRestoreError(message));
              }}
            >
              Download backup
            </Button>
            <label className="inline-flex h-11 cursor-pointer items-center rounded-lg border border-border px-3 text-sm">
              Restore file
              <input
                className="sr-only"
                type="file"
                accept=".sqlite,application/vnd.sqlite3,application/octet-stream"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (!file) return;
                  const typed = window.prompt("Type RESTORE to restore the profile and telemetry. All sessions will be signed out.");
                  if (typed !== "RESTORE") {
                    setRestoreError("Restore cancelled.");
                    return;
                  }
                  void restoreBackup(file).then((message) => setRestoreError(message ?? "Restore complete. Sign in again."));
                }}
              />
            </label>
          </div>
          {restoreError ? <p className="mt-2 text-sm text-muted">{restoreError}</p> : null}
        </Panel>
        <Panel title="Commands" extra={<SourceMark origin="none" freshness="none" />}>
          <Row label="Remember that I may want admin actions later">
            <Switch
              checked={adminUnlocked}
              onCheckedChange={(checked) => {
                setAdminUnlocked(checked);
                pushAudit("Admin preference changed", checked ? "Noted, still refused" : "Off");
              }}
              aria-label="Admin preference"
            />
          </Row>
          <p className="mt-3 text-sm text-muted">
            This preference cannot wake a machine, run a workflow, or call an API. There is no command channel.
          </p>
          <p className="mt-2 text-xs text-muted">Sign-ins last up to 7 days on the homelab and renew themselves while you use Mission Control. The server enforces this.</p>
        </Panel>
        <Panel title="Reset" className="lg:col-span-2">
          <p className="text-sm text-muted">
            Clears this browser. If a session is connected, the next sync also replaces the shared server profile.
          </p>
          <Button className="mt-3" variant="danger" onClick={() => setConfirm(true)}>
            Reset local data
          </Button>
        </Panel>
      </div>
      <Dialog open={confirm} onOpenChange={setConfirm} title="Reset this browser?">
        <p className="text-sm text-muted">Records on this browser will be cleared. A connected session writes that empty profile back to the server.</p>
        <div className="mt-4 flex gap-2">
          <Button
            variant="danger"
            onClick={() => {
              resetLocal();
              pushAudit("Local data reset", "Browser storage cleared");
              setConfirm(false);
              setName("Operator");
            }}
          >
            Reset
          </Button>
          <Button variant="secondary" onClick={() => setConfirm(false)}>
            Cancel
          </Button>
        </div>
      </Dialog>
      <CommissioningCentre />
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm pointer-coarse:min-h-11">
      <span>{label}</span>
      {children}
    </div>
  );
}
