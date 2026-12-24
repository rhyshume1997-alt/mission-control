import { useState } from "react";
import { TABLET_ACCOUNT } from "@/lib/mission/tablet/login";
import { login } from "@/lib/mission/sync-client";

/** Shown on the tablet screens while signed out: one box, for the tablet's own password. */
export function TabletSignIn() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form className="cc-signin" onSubmit={(e) => {
      e.preventDefault();
      setBusy(true);
      setError("");
      // A reload, so the screen asks for its readings at once instead of at the next slow signed-out retry.
      login(TABLET_ACCOUNT, password).then((bad) => {
        if (!bad) return window.location.reload();
        setError(bad.startsWith("Too many") ? bad : "That tablet password was not accepted.");
        setBusy(false);
      }, () => { setError("Mission Control could not be reached."); setBusy(false); });
    }}>
      <input type="text" name="username" autoComplete="username" value={TABLET_ACCOUNT} readOnly hidden />
      <label>Tablet password <input type="password" autoComplete="current-password" value={password} required onChange={(e) => setPassword(e.target.value)} /></label>
      <button type="submit" className="cc-link" disabled={busy}>Sign in</button>
      <span>Set it on your PC: Settings, Tablet login. Or <a href="/settings">use your own login</a>.</span>
      {error ? <b role="alert">{error}</b> : null}
    </form>
  );
}
