import { useCallback, useEffect, useRef, useState } from "react";
import { Panel, formatWhen } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePlatformSession, moduleVisible } from "@/lib/mission/platform/client";

/**
 * Viewer devices: read-only tokens for a display such as the Windows desktop companion. A token reads one thing, the
 * office's presence and status words with the number of approvals waiting, and nothing else. Create, list, revoke.
 */
type Device = { id: string; name: string; createdAt: number; createdBy: string; lastUsedAt: number | null; revokedAt: number | null };

async function devicesApi<T>(path: string, method = "GET", body?: object): Promise<T> {
  const response = await fetch(`/api/v1/viewer-devices${path}`, {
    method, credentials: "same-origin", headers: { "x-mc-request": "1", "content-type": "application/json" },
    body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
  });
  const parsed = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(parsed.error ?? "failed");
  return parsed;
}

export function ViewerDevicesPanel() {
  const session = usePlatformSession();
  const allowed = session.role === "operator";
  const agentsOn = moduleVisible("agents", session.modules);
  const [devices, setDevices] = useState<Device[]>([]);
  const [name, setName] = useState("Desktop companion");
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [error, setError] = useState("");
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const next = await devicesApi<{ devices: Device[] }>("");
      if (alive.current) { setDevices(next.devices); setError(""); }
    } catch { if (alive.current) setError("Could not load the viewer devices."); }
  }, []);
  useEffect(() => {
    alive.current = true;
    if (!allowed) return;
    void load();
    const timer = setInterval(() => void load(), 30_000);
    return () => { alive.current = false; clearInterval(timer); };
  }, [allowed, load]);
  if (!allowed) return null;

  const create = async () => {
    setCreated(null);
    try {
      const result = await devicesApi<{ device: Device; token: string }>("", "POST", { name });
      setCreated({ name: result.device.name, token: result.token });
      await load();
    } catch (e) {
      const code = e instanceof Error ? e.message : "";
      setError(code === "capacity" ? "There are already eight active viewer devices. Revoke one first." : code === "invalid_name" ? "Give the device a name." : code === "preview" ? "A preview session cannot create tokens." : "Could not create a token.");
    }
  };
  const revoke = async (device: Device) => {
    if (!window.confirm(`Revoke "${device.name}"? Its token stops working at once.`)) return;
    try { await devicesApi(`/${device.id}/revoke`, "POST"); await load(); } catch { setError("Could not revoke the device."); }
  };

  return (
    <Panel title="Viewer devices">
      <p className="text-sm text-muted">
        A read-only token for a display such as the desktop companion. It can read who is in the office, what kind of thing
        they are doing and how many approvals are waiting, and nothing else: no task titles, briefs, prompts, repositories,
        memory or costs, and it cannot change anything.
      </p>
      {!agentsOn && <p className="mt-2 text-sm text-warn">The AI Agents module is off, so a viewer device gets nothing until it is switched on.</p>}
      {error && <p role="alert" className="mt-2 text-sm text-bad">{error}</p>}
      <ul className="mt-3 space-y-3">
        {devices.length === 0 && <li className="text-sm text-muted">No viewer devices yet.</li>}
        {devices.map((d) => (
          <li key={d.id} className="rounded-md border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{d.name} <span className="text-xs text-muted">{d.id}</span></span>
              <span className={`text-sm ${d.revokedAt ? "text-bad" : "text-ok"}`}>{d.revokedAt ? "Revoked" : "Active"}</span>
            </div>
            <p className="mt-1 text-sm text-muted">
              Created {formatWhen(d.createdAt)} by {d.createdBy} · {d.lastUsedAt ? `last used ${formatWhen(d.lastUsedAt)}` : "never used"}
              {d.revokedAt ? ` · revoked ${formatWhen(d.revokedAt)}` : ""}
            </p>
            {!d.revokedAt && <Button type="button" variant="ghost" className="mt-2" onClick={() => void revoke(d)}>Revoke</Button>}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <div>
          <Label htmlFor="viewer-device-name">Name</Label>
          <Input id="viewer-device-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </div>
        <Button type="button" onClick={() => void create()}>Create token</Button>
      </div>
      {created && (
        <div className="mt-2 text-sm">
          <p>Token for {created.name}. Copy it now: it is not shown again.</p>
          <p className="mt-1 break-all"><code>{created.token}</code></p>
          <p className="mt-1 text-muted">
            In the companion, open its tray menu, choose Connect…, then paste this Mission Control address and the token.
          </p>
        </div>
      )}
    </Panel>
  );
}
