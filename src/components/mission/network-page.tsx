import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageIntro, Panel, SourceMark } from "@/components/mission/bits";
import { PHASE1_INTEGRATION_LIVE, commandAllowed } from "@/lib/mission/model";
import { useMission } from "@/lib/mission/store";

export function NetworkPage() {
  const remoteNote = useMission((state) => state.remoteNote);
  const setRemoteNote = useMission((state) => state.setRemoteNote);
  const adminUnlocked = useMission((state) => state.adminUnlocked);
  const pushAudit = useMission((state) => state.pushAudit);
  const [online, setOnline] = useState<boolean | null>(null);
  const [history, setHistory] = useState<{ at: string; online: boolean }[]>([]);
  const [wol, setWol] = useState("No packet will be sent.");
  const [note, setNote] = useState(remoteNote);

  useEffect(() => {
    const sync = () => {
      const next = navigator.onLine;
      setOnline(next);
      setHistory((items) => {
        const at = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date());
        if (items[0] && items[0].online === next) return items;
        return [{ at, online: next }, ...items].slice(0, 8);
      });
    };
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);

  useEffect(() => setNote(remoteNote), [remoteNote]);

  return (
    <div>
      <PageIntro
        kicker="Network"
        title="Private by default"
        lede="No port is forwarded from this app. Tailscale, local addresses, and homelab latency are not known yet. The only live signal is whether this browser can see a network."
      />
      <div className="grid gap-3 lg:grid-cols-2">
        <Panel
          title="This browser"
          extra={<SourceMark origin={online == null ? "none" : "browser"} freshness={online == null ? "none" : "current"} />}
        >
          <p className="font-mono text-lg">{online == null ? "Checking" : online ? "Online" : "Offline"}</p>
          <p className="mt-2 text-sm text-muted">This does not mean the workstation or the Lenovo is reachable.</p>
          <ul className="mt-3 grid gap-1 text-sm">
            {history.map((item) => (
              <li key={`${item.at}-${item.online}`} className="flex justify-between font-mono text-xs text-muted">
                <span>{item.at}</span>
                <span>{item.online ? "online" : "offline"}</span>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Homelab" extra={<SourceMark origin="none" freshness="none" />}>
          <ul className="grid gap-2 text-sm text-muted">
            <li>Tailscale — not connected</li>
            <li>Local IP addresses — unreported</li>
            <li>Latency to the workstation — unavailable</li>
            <li>Latency to the Lenovo — unavailable</li>
            <li>Internet at the site — unavailable</li>
          </ul>
        </Panel>
        <Panel title="Wake-on-LAN" extra={<SourceMark origin="none" freshness="none" />}>
          <p className="text-sm text-muted">
            Hardware support is unknown. The control stays refused even if you unlock admin preferences.
          </p>
          <Button
            className="mt-3"
            variant="secondary"
            onClick={() => {
              const allowed = commandAllowed({
                adminUnlocked,
                integrationLive: PHASE1_INTEGRATION_LIVE,
                explicitlyConfirmed: true,
              });
              const message = allowed ? "Unexpectedly allowed." : "Refused. No magic packet was sent.";
              setWol(message);
              pushAudit("Wake-on-LAN refused", message);
            }}
          >
            Wake workstation
          </Button>
          <p className="mt-3 text-sm">{wol}</p>
        </Panel>
        <Panel title="Remote desktop reminder" extra={<SourceMark origin="record" freshness="current" />}>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              setRemoteNote(note);
              pushAudit("Remote note saved", "Local reminder only");
            }}
          >
            <label className="grid gap-1">
              <Label>Reminder</Label>
              <Textarea
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Where the RustDesk or RDP client lives. This does not launch it."
              />
            </label>
            <Button type="submit" variant="secondary">
              Save reminder
            </Button>
          </form>
        </Panel>
      </div>
    </div>
  );
}
