import { HardwareIntelligence } from "@/components/mission/hardware-intelligence";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FieldError, PageIntro, Panel, SourceMark, TruthBanner } from "@/components/mission/bits";
import { provisionLabel, type DeviceKind, type DeviceRecord } from "@/lib/mission/model";
import { useFleet } from "@/lib/mission/fleet";
import { registerCollector, revokeCollector } from "@/lib/mission/sync-client";
import { useMission } from "@/lib/mission/store";

const kinds: DeviceKind[] = ["desktop", "server", "tablet", "phone", "nas", "pi", "other"];

const empty = {
  name: "",
  kind: "other" as DeviceKind,
  os: "",
  hardware: "",
  memoryNote: "",
  storageNote: "",
  role: "",
};

export function DevicesPage() {
  const devices = useMission((state) => state.devices);
  const mode = useMission((state) => state.dataMode);
  const updateDevice = useMission((state) => state.updateDevice);
  const addDevice = useMission((state) => state.addDevice);
  const removeDevice = useMission((state) => state.removeDevice);
  const [draft, setDraft] = useState(empty);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const collectors = useFleet((state) => state.collectors);
  const [agentName, setAgentName] = useState("Workstation agent");
  const [platform, setPlatform] = useState<"windows" | "ubuntu">("windows");
  const [inventoryId, setInventoryId] = useState("workstation");
  const [issued, setIssued] = useState<string | null>(null);
  const [agentError, setAgentError] = useState<string | null>(null);

  return (
    <div>
      <PageIntro
        kicker="Fleet"
        title="Machines you registered"
        lede="Records sync with the signed-in profile. A collector is separate: it posts telemetry with a token and never appears just because a machine is listed."
      />
      <TruthBanner mode={mode} />
      <HardwareIntelligence />
      <Panel title="Collectors" className="mb-3">
        <p className="text-sm text-muted">
          Issue a token, put it in collector.json on that machine, and run the Windows or Ubuntu agent. The token is
          shown once. This environment has not contacted your hardware.
        </p>
        <form
          className="mt-3 grid gap-3 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            void registerCollector({ name: agentName, platform, inventoryId, intervalSec: 30 }).then((result) => {
              if ("error" in result) {
                setAgentError(result.error);
                setIssued(null);
                return;
              }
              setAgentError(null);
              setIssued(result.token);
            });
          }}
        >
          <Field label="Agent name">
            <Input value={agentName} onChange={(event) => setAgentName(event.target.value)} />
          </Field>
          <Field label="Platform">
            <select
              className="h-11 w-full rounded-lg border border-border bg-surface-2 px-3 text-sm"
              value={platform}
              onChange={(event) => setPlatform(event.target.value as "windows" | "ubuntu")}
            >
              <option value="windows">Windows 11</option>
              <option value="ubuntu">Ubuntu</option>
            </select>
          </Field>
          <Field label="Linked record">
            <select
              className="h-11 w-full rounded-lg border border-border bg-surface-2 px-3 text-sm"
              value={inventoryId}
              onChange={(event) => setInventoryId(event.target.value)}
            >
              {devices.map((device) => (
                <option key={device.id} value={device.id}>
                  {device.name}
                </option>
              ))}
            </select>
          </Field>
          <div className="flex items-end">
            <Button type="submit">Issue token</Button>
          </div>
        </form>
        {issued ? (
          <p className="mt-3 break-all rounded-lg bg-surface-2 px-3 py-2 font-mono text-xs">
            Token, copy it now: {issued}
          </p>
        ) : null}
        {agentError ? <p className="mt-2 text-sm text-muted">{agentError}</p> : null}
        <ul className="mt-4 grid gap-2 text-sm">
          {collectors.length === 0 ? <li className="text-muted">No collector has been registered.</li> : null}
          {collectors.map((collector) => (
            <li key={collector.id} className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {collector.name} · {collector.platform} · {collector.link}
                {collector.revoked ? " · revoked" : ""}
              </span>
              {!collector.revoked ? (
                <Button variant="secondary" onClick={() => void revokeCollector(collector.id)}>
                  Revoke
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      </Panel>
      <div className="grid gap-3">
        {devices.map((device) => (
          <Panel
            key={device.id}
            title={device.name}
            extra={<SourceMark origin="record" freshness="current" />}
          >
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs text-subtle">Provision</dt>
                <dd>{provisionLabel[device.provision]}</dd>
              </div>
              <div>
                <dt className="text-xs text-subtle">System</dt>
                <dd>{device.os}</dd>
              </div>
              <div>
                <dt className="text-xs text-subtle">Hardware</dt>
                <dd>{device.hardware}</dd>
              </div>
              <div>
                <dt className="text-xs text-subtle">Memory / storage notes</dt>
                <dd>
                  {device.memoryNote} · {device.storageNote}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-xs text-subtle">Role</dt>
                <dd className="text-muted">{device.role}</dd>
              </div>
            </dl>
            {device.id === "workstation" && mode === "demo" ? (
              <p className="mt-3 rounded-lg bg-surface-2 px-3 py-2 text-xs text-muted">
                Demonstration telemetry for this machine is on the overview. It is not coming from Windows.
              </p>
            ) : null}
            {device.id === "lenovo" ? (
              <p className="mt-3 text-xs text-muted">
                CPU, temperature and disk usage for this machine appear on the overview once its Ubuntu collector posts a reading.
              </p>
            ) : null}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setEditing(editing === device.id ? null : device.id)}>
                {editing === device.id ? "Close" : "Edit record"}
              </Button>
              {!device.protected ? (
                <Button
                  variant="danger"
                  onClick={() => {
                    const message = removeDevice(device.id);
                    setError(message);
                  }}
                >
                  Remove
                </Button>
              ) : null}
            </div>
            {editing === device.id ? <Editor device={device} onSave={(patch) => updateDevice(device.id, patch)} /> : null}
          </Panel>
        ))}
      </div>
      <Panel title="Register another machine" className="mt-3">
        <form
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            const message = addDevice(draft);
            setError(message);
            if (!message) setDraft(empty);
          }}
        >
          <Field label="Name">
            <Input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
          </Field>
          <Field label="Kind">
            <select
              className="h-11 w-full rounded-lg border border-border bg-surface-2 px-3 text-sm"
              value={draft.kind}
              onChange={(event) => setDraft({ ...draft, kind: event.target.value as DeviceKind })}
            >
              {kinds.map((kind) => (
                <option key={kind} value={kind}>
                  {kind}
                </option>
              ))}
            </select>
          </Field>
          <Field label="System">
            <Input value={draft.os} onChange={(event) => setDraft({ ...draft, os: event.target.value })} />
          </Field>
          <Field label="Hardware">
            <Input value={draft.hardware} onChange={(event) => setDraft({ ...draft, hardware: event.target.value })} />
          </Field>
          <Field label="Memory note">
            <Input value={draft.memoryNote} onChange={(event) => setDraft({ ...draft, memoryNote: event.target.value })} />
          </Field>
          <Field label="Storage note">
            <Input value={draft.storageNote} onChange={(event) => setDraft({ ...draft, storageNote: event.target.value })} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Role">
              <Input value={draft.role} onChange={(event) => setDraft({ ...draft, role: event.target.value })} />
            </Field>
          </div>
          <div className="sm:col-span-2 flex items-center gap-3">
            <Button type="submit">Save record</Button>
            <FieldError>{error}</FieldError>
          </div>
        </form>
      </Panel>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid gap-1">
      <span className="text-xs font-medium text-muted">{label}</span>
      {children}
    </label>
  );
}

function Editor({
  device,
  onSave,
}: {
  device: DeviceRecord;
  onSave: (patch: Partial<DeviceRecord>) => void;
}) {
  const [name, setName] = useState(device.name);
  const [os, setOs] = useState(device.os);
  const [role, setRole] = useState(device.role);
  return (
    <form
      className="mt-3 grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSave({ name, os, role });
      }}
    >
      <Field label="Display name">
        <Input value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
      <Field label="System note">
        <Input value={os} onChange={(event) => setOs(event.target.value)} />
      </Field>
      <Field label="Role">
        <Input value={role} onChange={(event) => setRole(event.target.value)} />
      </Field>
      <Button type="submit" variant="secondary">
        Update record
      </Button>
    </form>
  );
}
