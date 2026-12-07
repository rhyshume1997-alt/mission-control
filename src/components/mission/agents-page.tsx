import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FieldError, PageIntro, Panel, SourceMark, formatWhen } from "@/components/mission/bits";
import { capabilityRegister } from "@/lib/mission/model";
import { AgentControlRoom } from "@/components/mission/agent-control-room";
import { WorkforcePanel } from "@/components/mission/workforce-panel";
import { WorkersPanel } from "@/components/mission/workers-panel";
import { ViewerDevicesPanel } from "@/components/mission/viewer-devices-panel";
import { CompanionCredentialsPanel } from "@/components/mission/companion-credentials-panel";
import { useMission } from "@/lib/mission/store";

const agents = capabilityRegister.filter((entry) => entry.area === "Agents");

export function AgentsPage() {
  const notes = useMission((state) => state.agentNotes);
  const addAgentNote = useMission((state) => state.addAgentNote);
  const mode = useMission((state) => state.dataMode);
  const [agent, setAgent] = useState("Custom");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  return (
    <div>
      <PageIntro
        kicker="Agents"
        title="Agent control room"
        lede="Name, guide, group, schedule and talk to your agents, then queue, approve and review their work. Nothing runs until you open the gates and approve a budget. Agents run on the offline fixture or on local AI on the workstation, one local agent generation at a time. Cloud providers stay switched off until you commission one with a key, a recorded price and a spending cap. Claude Code, Codex, ChatGPT, Grok and Gemini do not publish a session feed this dashboard can read, so the notes at the bottom are yours, not executions."
      />
      <WorkforcePanel />
      <WorkersPanel />
      <ViewerDevicesPanel />
      <CompanionCredentialsPanel />
      <AgentControlRoom />
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        {agents.map((entry) => (
          <Panel
            key={entry.id}
            title={entry.name}
            extra={
              <SourceMark
                origin={entry.status === "local_only" ? "record" : entry.status === "simulated" ? "demonstration" : "none"}
                freshness={entry.status === "unavailable" || entry.status === "unsupported" || entry.status === "manual" ? "none" : "current"}
              />
            }
          >
            <p className="text-sm text-muted">{entry.summary}</p>
            <p className="mt-2 font-mono text-xs text-subtle">Phase {entry.phase}</p>
          </Panel>
        ))}
      </div>
      {mode === "demo" ? (
        <Panel title="Demonstration queue" className="mt-3" extra={<SourceMark origin="demonstration" freshness="current" />}>
          <ul className="grid gap-2 text-sm">
            <li className="flex justify-between gap-3">
              <span>sample: review a README</span>
              <span className="text-muted">Not running</span>
            </li>
            <li className="flex justify-between gap-3">
              <span>sample: failed tool call</span>
              <span className="text-muted">Illustrative failure</span>
            </li>
          </ul>
          <p className="mt-3 text-xs text-muted">Token totals and API cost are omitted. There is no usage to count.</p>
        </Panel>
      ) : null}
      <Panel title="Manual log" className="mt-3" extra={<SourceMark origin="record" freshness="current" />}>
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const message = addAgentNote({ agent, text });
            setError(message);
            if (!message) setText("");
          }}
        >
          <label className="grid gap-1">
            <Label>Which tool</Label>
            <Input value={agent} onChange={(event) => setAgent(event.target.value)} />
          </label>
          <label className="grid gap-1">
            <Label>What you want to remember</Label>
            <Textarea value={text} onChange={(event) => setText(event.target.value)} />
          </label>
          <div className="flex items-center gap-3">
            <Button type="submit">Add note</Button>
            <FieldError>{error}</FieldError>
          </div>
        </form>
        <ul className="mt-4 grid gap-3">
          {notes.length === 0 ? <li className="text-sm text-muted">No notes yet.</li> : null}
          {notes.map((note) => (
            <li key={note.id} className="rounded-lg border border-border px-3 py-2">
              <div className="flex items-center justify-between gap-3 text-xs text-subtle">
                <span>{note.agent}</span>
                <span className="font-mono">{formatWhen(note.recordedAt)}</span>
              </div>
              <p className="mt-1 text-sm">{note.text}</p>
            </li>
          ))}
        </ul>
      </Panel>
    </div>
  );
}
