import { useCallback, useEffect, useState } from "react";
import { Panel, formatWhen } from "@/components/mission/bits";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePlatformSession } from "@/lib/mission/platform/client";

type Login = { exists: boolean; setAt: number | null; signedIn: number };
const ERRORS: Record<string, string> = {
  password_length: "Use 10 to 200 characters.",
  same_as_owner: "That is your own password. Choose a different one for the tablet.",
  preview: "A preview session cannot set this up.",
};

async function call(path: string, method = "GET", body?: object): Promise<Login> {
  const r = await fetch(`/api/v1/tablet/login${path}`, { method, credentials: "same-origin", headers: { "x-mc-request": "1", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const parsed = (await r.json().catch(() => ({}))) as Login & { error?: string };
  if (!r.ok) throw new Error(parsed.error ?? "failed");
  return parsed;
}

/** Settings, owner only: the tablet's own view-only login. */
export function TabletLoginPanel() {
  const session = usePlatformSession();
  const allowed = session.role === "operator" && !session.preview;
  const [login, setLogin] = useState<Login | null>(null);
  const [password, setPassword] = useState("");
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const act = useCallback(async (run: () => Promise<Login>, done: string) => {
    setBusy(true);
    try { setLogin(await run()); setNote(done ? { text: done, bad: false } : null); return true; }
    catch (e) { setNote({ text: ERRORS[e instanceof Error ? e.message : ""] ?? "That did not work. Try again.", bad: true }); return false; }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { if (allowed) void act(() => call(""), ""); }, [allowed, act]);
  if (!allowed) return null;
  return (
    <Panel title="Tablet login">
      <p className="text-sm text-muted">A view-only login for the wall tablet. It can show the tablet screens and nothing else: it cannot approve, change or open anything.</p>
      {login ? <p className="mt-2 text-sm" data-testid="tablet-login-state">{login.exists ? `On since ${formatWhen(login.setAt!)}. ${login.signedIn === 0 ? "No tablet is signed in." : `Signed in on ${login.signedIn} ${login.signedIn === 1 ? "device" : "devices"}.`}` : "Not set up yet."}</p> : null}
      <form className="mt-3 grid gap-3" onSubmit={(e) => {
        e.preventDefault();
        void act(() => call("", "POST", { password }), "Saved. On the tablet, open Glance and type this password.").then((ok) => { if (ok) setPassword(""); });
      }}>
        <label className="grid gap-1">
          <Label>{login?.exists ? "New tablet password" : "Tablet password"}</Label>
          <Input type="password" autoComplete="new-password" value={password} minLength={10} maxLength={200} required onChange={(e) => setPassword(e.target.value)} />
        </label>
        <p className="text-xs text-muted">At least 10 characters, and not your own password.{login?.exists ? " Changing it signs the tablet out." : ""}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>{login?.exists ? "Change password" : "Create tablet login"}</Button>
          {login?.exists ? <Button type="button" variant="secondary" disabled={busy} onClick={() => { if (window.confirm("Remove the tablet login? The tablet is signed out at once.")) void act(() => call("/remove", "POST", {}), "Removed. The tablet is signed out."); }}>Remove</Button> : null}
        </div>
      </form>
      {note ? <p role={note.bad ? "alert" : "status"} className={`mt-2 text-sm ${note.bad ? "text-bad" : ""}`}>{note.text}</p> : null}
    </Panel>
  );
}
