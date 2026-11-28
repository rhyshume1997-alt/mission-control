import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FieldError, PageIntro, Panel, SourceMark } from "@/components/mission/bits";
import { capabilityRegister, type Capability, type Origin } from "@/lib/mission/model";
import { useMission } from "@/lib/mission/store";

function originFor(status: Capability["status"]): Origin {
  if (status === "local_only") return "record";
  if (status === "live_browser") return "browser";
  if (status === "simulated") return "demonstration";
  return "none";
}

export function IntegrationsPage() {
  const endpointNotes = useMission((state) => state.endpointNotes);
  const setEndpointNote = useMission((state) => state.setEndpointNote);
  const [open, setOpen] = useState<Capability | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const groups = useMemo(() => {
    const map = new Map<string, Capability[]>();
    for (const entry of capabilityRegister) {
      const list = map.get(entry.area) ?? [];
      list.push(entry);
      map.set(entry.area, list);
    }
    return [...map.entries()];
  }, []);

  return (
    <div>
      <PageIntro
        kicker="Integrations"
        title="Each connection is independent, and off"
        lede="You can store a host reminder. Secrets are refused. Nothing on this page is contacted, and customer systems stay untouched."
      />
      <div className="grid gap-5">
        {groups.map(([area, entries]) => (
          <section key={area}>
            <h2 className="mb-2 font-mono text-xs tracking-wide text-subtle uppercase">{area}</h2>
            <div className="grid gap-2">
              {entries.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface px-4 py-3 text-left"
                  onClick={() => {
                    setOpen(entry);
                    setDraft(endpointNotes[entry.id] ?? "");
                    setError(null);
                  }}
                >
                  <span>
                    <span className="block text-sm font-medium">{entry.name}</span>
                    <span className="mt-1 block text-xs text-muted">{entry.summary}</span>
                  </span>
                  <SourceMark
                    origin={originFor(entry.status)}
                    freshness={originFor(entry.status) === "none" ? "none" : "current"}
                  />
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
      <Dialog
        open={open != null}
        onOpenChange={(next) => {
          if (!next) setOpen(null);
        }}
        title={open?.name ?? "Integration"}
      >
        {open ? (
          <div className="grid gap-3 text-sm">
            <p className="text-muted">{open.summary}</p>
            <p className="font-mono text-xs text-subtle">
              Phase {open.phase} · {open.status.replaceAll("_", " ")} ·{" "}
              {open.control === "locked" ? "control locked" : "no command"}
            </p>
            <Panel title="Credential">
              <p className="text-sm text-muted">
                API keys, tokens, and passwords are not accepted in this build. Leave them on the machine that will eventually run the collector.
              </p>
              <Input className="mt-3" disabled value="" placeholder="Secret field disabled" />
            </Panel>
            <form
              className="grid gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const message = setEndpointNote(open.id, draft);
                setError(message);
              }}
            >
              <Label>Host reminder</Label>
              <Input
                value={draft}
                placeholder="127.0.0.1:11434"
                onChange={(event) => setDraft(event.target.value)}
              />
              <p className="text-xs text-muted">Stored on this browser. Not requested.</p>
              <div className="flex items-center gap-3">
                <Button type="submit" variant="secondary">
                  Save reminder
                </Button>
                <FieldError>{error}</FieldError>
              </div>
            </form>
            <Button
              variant="secondary"
              disabled
              onClick={() => undefined}
            >
              Authorise live connection
            </Button>
            <p className="text-xs text-muted">Authorisation is not available until a later phase, and it will default to read-only.</p>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
