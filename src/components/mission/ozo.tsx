import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/mission/bits";
import { usePlatformSession } from "@/lib/mission/platform/client";
import { moduleLabel } from "@/lib/mission/platform/modules";
import { useMission } from "@/lib/mission/store";
import "./ozo.css";

const captions = {
  idle: "Idle",
  listening: "Listening",
  thinking: "Thinking",
  responding: "Responding",
  executing: "Executing an approved task",
} as const;
type Activity = keyof typeof captions;

export function OzoMark({
  className,
  activity = "idle",
}: {
  className?: string;
  activity?: Activity;
}) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      className={`ozo-mark ${className ?? ""}`}
      data-activity={activity}
      aria-hidden="true"
      focusable="false"
    >
      <g className="ozo-ring">
        <circle
          cx="16"
          cy="16"
          r="10.25"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeDasharray="50 14.4"
          transform="rotate(210 16 16)"
        />
      </g>
      <circle
        className="ozo-response"
        cx="16"
        cy="16"
        r="13"
        stroke="currentColor"
        strokeWidth="1"
        strokeLinecap="round"
        pathLength="100"
        strokeDasharray="27 73"
        transform="rotate(-90 16 16)"
        opacity="0"
      />
      <circle className="ozo-node" cx="22.4" cy="10.6" r="1.4" fill="currentColor" />
    </svg>
  );
}

export function OzoPage() {
  const session = usePlatformSession();
  const name = moduleLabel(
    "assistant",
    session.modules?.find((entry) => entry.id === "assistant")?.configuration,
  );
  const preview =
    useMission((state) => state.dataMode === "demo") && session.platformSimulation === true;
  const [sample, setSample] = useState<{ activity: Activity; revision: number }>({
    activity: "idle",
    revision: 0,
  });
  const activity = preview ? sample.activity : "idle";
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <h1 className="text-2xl font-medium">{name}</h1>
      <Panel title="Assistant">
        <div className="flex items-center gap-4">
          <OzoMark key={sample.revision} activity={activity} className="size-14 shrink-0" />
          <div>
            <p role="status" className="font-medium">
              {preview && activity !== "idle"
                ? `Simulated · ${captions[activity]}`
                : captions[activity]}
            </p>
            <p className="text-sm text-muted">Local inference is offline.</p>
          </div>
        </div>
        <p className="mt-4 text-sm text-muted">
          {name} will bring together local AI, personal knowledge, home energy, smart home controls,
          business operations, and automations as those capabilities become available.
        </p>
      </Panel>
      {preview && (
        <Panel title="Motion preview">
          <div className="flex flex-wrap gap-2">
            {(Object.keys(captions) as Activity[]).map((state) => (
              <Button
                key={state}
                variant="secondary"
                aria-pressed={activity === state}
                onClick={() =>
                  setSample(({ revision }) => ({ activity: state, revision: revision + 1 }))
                }
              >
                {captions[state]}
              </Button>
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
}
