import { HardwareIntelligence } from "@/components/mission/hardware-intelligence";
import { OzoAsk } from "@/components/mission/ozo-ask";
import { LocalAiIntelligence } from "@/components/mission/local-ai-intelligence";
import { OzoAgentRecommendations } from "@/components/mission/ozo-agent-recommendations";
import { OzoSysNotices } from "@/components/mission/ozo-sys-notices";
import { OzoBriefing } from "@/components/mission/ozo-briefing";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/mission/bits";
import { NetworkRecommendations } from "@/components/mission/network-intelligence";
import { moduleVisible, usePlatformSession } from "@/lib/mission/platform/client";
import { moduleLabel } from "@/lib/mission/platform/modules";
import { OzoWorkspace } from "@/components/mission/ozo-workspace";
import { ozoActivity, type OzoActivity } from "@/lib/mission/ozo/client";
import { useMission } from "@/lib/mission/store";
import reference from "./assets/ozo-reference.png";
import "./ozo.css";

const captions = {
  ...ozoActivity,
  listening: "Listening",
  executing: "Executing an approved task",
} as const;
type Activity = keyof typeof captions;

type CharacterAsset = { still: string; motion?: string; width?: number; height?: number };
const gestures = {
  blink: "Blink",
  stretch: "Stretch",
  sleep: "Fall asleep",
  celebrate: "Celebrate",
} as const;
type Gesture = keyof typeof gestures;
const character: {
  idle: CharacterAsset;
  activities: Partial<Record<Exclude<Activity, "idle">, CharacterAsset>>;
  gestures: Partial<Record<Gesture, CharacterAsset>>;
} = {
  idle: { still: reference },
  activities: {},
  gestures: {},
};

function OzoCharacter({ activity, gesture }: { activity: Activity; gesture?: Gesture }) {
  const asset =
    (gesture ? character.gestures[gesture] : undefined) ??
    (activity === "idle" ? undefined : character.activities[activity]) ??
    character.idle;
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <picture className="ozo-character block w-24 shrink-0 sm:w-32" data-gesture={gesture}>
      {asset.motion && (
        <source media="(prefers-reduced-motion: no-preference)" srcSet={asset.motion} />
      )}
      <img
        src={asset.still}
        alt=""
        width={asset.width ?? 1199}
        height={asset.height ?? 1312}
        decoding="async"
        className="h-auto w-full rounded-2xl"
        onError={() => setFailed(true)}
      />
    </picture>
  );
}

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
  const [liveActivity, setLiveActivity] = useState<OzoActivity>("offline");
  const [gesture, setGesture] = useState<{ kind: Gesture; revision: number }>();
  const running = liveActivity === "thinking" || liveActivity === "responding";
  const inPreview = preview && !running && sample.revision > 0;
  const activity = inPreview ? sample.activity : liveActivity;
  const cosmetic = preview && !running ? gesture : undefined;
  return (
    <div className="max-w-4xl space-y-4">
      <h1 className="text-2xl font-medium">{name}</h1>
      {session.role === "operator" && <OzoAsk />}
      <Panel title="Assistant">
        <div className="flex items-center gap-4">
          <OzoCharacter
            key={`${activity}:${cosmetic?.revision ?? 0}:${sample.revision}`}
            activity={activity}
            gesture={cosmetic?.kind}
          />
          <OzoMark key={sample.revision} activity={activity} className="size-10 shrink-0" />
          <div>
            <p role="status" className="font-medium">
              {inPreview && activity !== "idle"
                ? `Simulated · ${captions[activity]}`
                : captions[activity]}
            </p>
            {activity === "offline" && (
              <p className="text-sm text-muted">Local inference is offline.</p>
            )}
          </div>
        </div>
        <p className="mt-4 text-sm text-muted">
          {name} will bring together local AI, personal knowledge, home energy, smart home controls,
          business operations, and automations as those capabilities become available.
        </p>
      </Panel>
      {preview && !running && (
        <Panel title="Motion preview">
          <div className="flex flex-wrap gap-2">
            {(["idle", "listening", "thinking", "responding", "executing"] as const).map(
              (state) => (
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
              ),
            )}
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            {(Object.keys(gestures) as Gesture[]).map((key) => (
              <Button
                key={key}
                variant="secondary"
                onClick={() => {
                  setGesture((current) => ({ kind: key, revision: (current?.revision ?? 0) + 1 }));
                }}
              >
                {gestures[key]}
              </Button>
            ))}
          </div>
        </Panel>
      )}
      {session.role === "operator" && moduleVisible("network", session.modules) && (
        <NetworkRecommendations key={String(preview)} demo={preview} />
      )}
      <HardwareIntelligence assistant />
      <LocalAiIntelligence assistant />
      <OzoAgentRecommendations />
      <OzoBriefing />
      <OzoSysNotices />
      {session.role === "operator" && (
        <OzoWorkspace
          key={session.email}
          onActivity={(next) => {
            setSample({ activity: "idle", revision: 0 });
            setGesture(undefined);
            setLiveActivity(next);
          }}
        />
      )}
    </div>
  );
}
