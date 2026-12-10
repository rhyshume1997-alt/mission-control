import { useCallback, useEffect, useRef, useState } from "react";
import { Panel, formatWhen } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePlatformSession } from "@/lib/mission/platform/client";

/**
 * Companion credentials: an interactive token for a named device running the desktop companion. It can chat with Ozo,
 * send a prompt and decide pending approvals as you, and nothing else. It works only with this Mission Control, always
 * expires. Only the operator who created one can rotate it (a new token would let them act as its creator); any operator
 * can revoke one. Separate from viewer devices, which can only read the office.
 */
type Credential = {
  id: string; name: string; lifetimeDays: number; createdAt: number; createdBy: string; expiresAt: number;
  rotatedAt: number | null; lastUsedAt: number | null; revokedAt: number | null; state: "active" | "expired" | "revoked";
  createdByYou: boolean; canWork?: boolean;
};

const field = "block w-full min-w-0 rounded-md border border-border bg-bg px-2 py-2 text-sm";
const expiryChoices = [7, 30, 90, 180, 365];

async function credentialsApi<T>(path: string, method = "GET", body?: object): Promise<T> {
  const response = await fetch(`/api/v1/companion-credentials${path}`, {
    method, credentials: "same-origin", headers: { "x-mc-request": "1", "content-type": "application/json" },
    body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
  });
  const parsed = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(parsed.error ?? "failed");
  return parsed;
}

const unavailable = "This Mission Control's local key file is missing or unreadable, so companion credentials are switched off. See docs/SECURITY.md.";
const stateLabel = { active: "Active", expired: "Expired", revoked: "Revoked" } as const;
const stateTone = { active: "text-ok", expired: "text-warn", revoked: "text-bad" } as const;

export function CompanionCredentialsPanel() {
  const session = usePlatformSession();
  const allowed = session.role === "operator" && !session.preview;
  const [credentials, setCredentials] = useState<Credential[]>([]);
  const [name, setName] = useState("Desktop companion");
  const [days, setDays] = useState(90);
  const [work, setWork] = useState(false);
  const [issued, setIssued] = useState<{ name: string; token: string; expiresAt: number; rotated: boolean } | null>(null);
  const [error, setError] = useState("");
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const next = await credentialsApi<{ credentials: Credential[] }>("");
      if (alive.current) { setCredentials(next.credentials); setError(""); }
    } catch { if (alive.current) setError("Could not load the companion credentials."); }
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
    setIssued(null);
    try {
      const result = await credentialsApi<{ credential: Credential; token: string }>("", "POST", { name, expiresInDays: days, work });
      setIssued({ name: result.credential.name, token: result.token, expiresAt: result.credential.expiresAt, rotated: false });
      await load();
    } catch (e) {
      const code = e instanceof Error ? e.message : "";
      setError(code === "capacity" ? "There are already four active companion credentials. Revoke one first." : code === "invalid_name" ? "Give the device a name." : code === "invalid_expiry" ? "Choose how long it lasts: 1 to 365 days." : code === "unavailable" ? unavailable : "Could not create a credential.");
    }
  };
  const rotate = async (c: Credential) => {
    if (!window.confirm(`Rotate "${c.name}"? Its current token stops working at once and you will need to paste the new one into the companion.`)) return;
    setIssued(null);
    try {
      const result = await credentialsApi<{ credential: Credential; token: string }>(`/${c.id}/rotate`, "POST");
      setIssued({ name: result.credential.name, token: result.token, expiresAt: result.credential.expiresAt, rotated: true });
      await load();
    } catch (e) {
      const code = e instanceof Error ? e.message : "";
      setError(code === "not_creator" ? "Only the operator who created it can rotate it." : code === "expired" ? "It has expired. Create a new credential instead." : code === "unavailable" ? unavailable : "Could not rotate the credential.");
    }
  };
  const revoke = async (c: Credential) => {
    if (!window.confirm(`Revoke "${c.name}"? The companion on that device can no longer chat or decide approvals.`)) return;
    try { await credentialsApi(`/${c.id}/revoke`, "POST"); await load(); } catch { setError("Could not revoke the credential."); }
  };

  return (
    <Panel title="Companion credentials">
      <p className="text-sm text-muted">
        An interactive token for the desktop companion on a named device. It can chat with Ozo, send a prompt and approve or
        refuse pending approvals as you, and nothing else: no settings, memory, files or other pages. It works only with this
        Mission Control and always expires. For a display that only shows the office, use a viewer device instead.
      </p>
      {error && <p role="alert" className="mt-2 text-sm text-bad">{error}</p>}
      <ul className="mt-3 space-y-3">
        {credentials.length === 0 && <li className="text-sm text-muted">No companion credentials yet.</li>}
        {credentials.map((c) => (
          <li key={c.id} className="rounded-md border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{c.name} <span className="text-xs text-muted">{c.id}</span>{c.canWork ? <span className="ml-2 text-xs text-warn">Can start agent work</span> : null}</span>
              <span className={`text-sm ${stateTone[c.state]}`}>{stateLabel[c.state]}</span>
            </div>
            <p className="mt-1 text-sm text-muted">
              Created {formatWhen(c.createdAt)} by {c.createdBy} · {c.state === "expired" ? "expired" : "expires"} {formatWhen(c.expiresAt)} ·{" "}
              {c.lastUsedAt ? `last used ${formatWhen(c.lastUsedAt)}` : "never used"}
              {c.rotatedAt ? ` · rotated ${formatWhen(c.rotatedAt)}` : ""}
              {c.revokedAt ? ` · revoked ${formatWhen(c.revokedAt)}` : ""}
            </p>
            {c.state !== "revoked" && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {c.state === "active" && c.createdByYou && <Button type="button" variant="ghost" onClick={() => void rotate(c)}>Rotate</Button>}
                <Button type="button" variant="ghost" onClick={() => void revoke(c)}>Revoke</Button>
                {c.state === "active" && !c.createdByYou && <span className="text-xs text-muted">Only {c.createdBy} can rotate it.</span>}
              </div>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <div>
          <Label htmlFor="companion-credential-name">Device name</Label>
          <Input id="companion-credential-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="companion-credential-expiry">Expires after</Label>
          <select id="companion-credential-expiry" className={field} value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {expiryChoices.map((d) => <option key={d} value={d}>{d} days{d === 90 ? " (recommended)" : ""}</option>)}
          </select>
        </div>
        <Button type="button" onClick={() => void create()}>Create credential</Button>
      </div>
      <div className="mt-2">
        <label className="flex items-start gap-2 text-sm" htmlFor="companion-credential-work">
          <input id="companion-credential-work" type="checkbox" checked={work} onChange={(e) => setWork(e.target.checked)} />
          <span>Allow this device to start agent work</span>
        </label>
        <p className="mt-1 text-xs text-muted">
          Off by default and fixed once the credential is made. With it, the device can propose read-only or research work for Claude, Codex, Gemini or Grok, and start it after you approve the exact brief and context. What you approve is sent to those providers. Without it, the credential cannot start anything. To add it later, create a new credential.
        </p>
      </div>
      {issued && (
        <div className="mt-2 text-sm">
          <p>{issued.rotated ? "New token" : "Token"} for {issued.name}, valid until {formatWhen(issued.expiresAt)}. Copy it now: it is not shown again.</p>
          <p className="mt-1 break-all"><code>{issued.token}</code></p>
          <p className="mt-1 text-muted">
            In the companion, open its tray menu, choose Connect…, then paste this Mission Control address and the token. The
            companion keeps it encrypted for your Windows account.
          </p>
        </div>
      )}
    </Panel>
  );
}
