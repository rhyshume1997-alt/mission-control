import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FieldError, PageIntro, Panel, SourceMark } from "@/components/mission/bits";
import { useMission } from "@/lib/mission/store";
import { BusinessIntelligence } from "@/components/mission/business-intelligence";

const blanks = [
  ["Uptime", "No probe is running."],
  ["Domain expiry", "Not looked up."],
  ["SSL expiry", "Not looked up."],
  ["GitHub", "No repository is linked."],
  ["Pull requests", "Unavailable."],
  ["CI", "Unavailable."],
  ["Vercel", "No deployment feed."],
  ["Infrastructure cost", "Unavailable. Customer billing stays separate."],
] as const;

export function BusinessPage() {
  const businesses = useMission((state) => state.businesses);
  const shortcuts = useMission((state) => state.shortcuts);
  const updateBusiness = useMission((state) => state.updateBusiness);
  const addShortcut = useMission((state) => state.addShortcut);
  const removeShortcut = useMission((state) => state.removeShortcut);
  const mode = useMission((state) => state.dataMode);
  const [active, setActive] = useState(businesses[0]?.id ?? "");
  const business = businesses.find((item) => item.id === active) ?? businesses[0];
  const [website, setWebsite] = useState(business?.website ?? "");
  const [notes, setNotes] = useState(business?.notes ?? "");
  const [label, setLabel] = useState("");
  const [href, setHref] = useState("");
  const [error, setError] = useState<string | null>(null);

  if (!business) return null;

  return (
    <div>
      <PageIntro
        kicker="Business"
        title="Workspaces"
        lede="Each business is a place for notes and links. Monitoring is not connected, and client production is kept separate from the homelab."
      />
      <div className="mb-4 flex gap-2 overflow-auto">
        {businesses.map((item) => (
          <button
            key={item.id}
            type="button"
            className={
              item.id === business.id
                ? "h-11 shrink-0 rounded-full bg-accent-fill px-4 text-sm text-accent-fg"
                : "h-11 shrink-0 rounded-full border border-border px-4 text-sm text-muted"
            }
            onClick={() => {
              setActive(item.id);
              setWebsite(item.website);
              setNotes(item.notes);
              setError(null);
            }}
          >
            {item.name}
          </button>
        ))}
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <Panel title={business.name} extra={<SourceMark origin="record" freshness="current" />}>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              setError(updateBusiness(business.id, { website, notes }));
            }}
          >
            <label className="grid gap-1">
              <Label>Website</Label>
              <Input
                value={website}
                placeholder="https://"
                onChange={(event) => setWebsite(event.target.value)}
              />
            </label>
            <label className="grid gap-1">
              <Label>Notes</Label>
              <Textarea value={notes} onChange={(event) => setNotes(event.target.value)} />
            </label>
            <div className="flex items-center gap-3">
              <Button type="submit" variant="secondary">
                Save workspace
              </Button>
              <FieldError>{error}</FieldError>
            </div>
          </form>
          {business.website ? (
            <p className="mt-3 text-sm">
              <a className="text-accent underline" href={business.website} target="_blank" rel="noreferrer">
                Open saved website
              </a>
              <span className="text-muted"> · not monitored</span>
            </p>
          ) : null}
        </Panel>
        <Panel title="Signals" extra={<SourceMark origin="none" freshness="none" />}>
          <ul className="grid gap-2 text-sm">
            {blanks.map(([name, detail]) => (
              <li key={name} className="flex items-start justify-between gap-3 border-b border-border py-2">
                <span>{name}</span>
                <span className="text-right text-muted">{detail}</span>
              </li>
            ))}
          </ul>
          {mode === "demo" ? (
            <p className="mt-3 text-xs text-muted">
              A demonstration row for example.invalid is not shown here, so a real workspace cannot be mistaken for a healthy site.
            </p>
          ) : null}
        </Panel>
        <Panel title="Shortcuts" className="lg:col-span-2" extra={<SourceMark origin="record" freshness="current" />}>
          <form
            className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]"
            onSubmit={(event) => {
              event.preventDefault();
              const message = addShortcut(business.id, { label, href });
              setError(message);
              if (!message) {
                setLabel("");
                setHref("");
              }
            }}
          >
            <Input aria-label="Shortcut label" placeholder="Label" value={label} onChange={(event) => setLabel(event.target.value)} />
            <Input aria-label="Shortcut link" placeholder="https://" value={href} onChange={(event) => setHref(event.target.value)} />
            <Button type="submit">Add link</Button>
          </form>
          <ul className="mt-3 grid gap-2">
            {shortcuts.filter((item) => item.businessId === business.id).length === 0 ? (
              <li className="text-sm text-muted">No shortcuts for this workspace.</li>
            ) : null}
            {shortcuts
              .filter((item) => item.businessId === business.id)
              .map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-3 text-sm">
                  <a className="text-accent underline" href={item.href} target="_blank" rel="noreferrer">
                    {item.label}
                  </a>
                  <Button variant="ghost" onClick={() => removeShortcut(item.id)}>
                    Remove
                  </Button>
                </li>
              ))}
          </ul>
        </Panel>
      </div>
      <BusinessIntelligence key={business.id} workspace={business.id} workspaceName={business.name} />
    </div>
  );
}
