import { Metric, PageIntro, Panel, SourceMark, TruthBanner } from "@/components/mission/bits";
import { VRAM_TOTAL_GB, demoModelTps, demoWorkstation } from "@/lib/mission/model";
import { useMission } from "@/lib/mission/store";
import { useEffect, useState } from "react";
import { LocalAiIntelligence } from "@/components/mission/local-ai-intelligence";

export function AiPage() {
  const mode = useMission((state) => state.dataMode);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (mode !== "demo") return;
    const id = window.setInterval(() => setTick((value) => value + 1), 3000);
    return () => window.clearInterval(id);
  }, [mode]);
  const sample = demoWorkstation(tick);
  const demo = mode === "demo";

  return (
    <div>
      <PageIntro
        kicker="Local AI"
        title="Models on the workstation"
        lede="The RTX 5080 is the planned inference device. This dashboard does not call it. When the desktop is off, the panel is meant to keep running on the Lenovo — that host is not provisioned, so this session cannot reach a GPU."
      />
      <TruthBanner mode={mode} />
      <LocalAiIntelligence />
      <div className="grid min-w-0 gap-3 lg:grid-cols-2 [&>section]:min-w-0">
        <Panel
          title="GPU"
          extra={<SourceMark origin={demo ? "demonstration" : "none"} freshness={demo ? "current" : "none"} />}
        >
          {demo ? (
            <div className="grid grid-cols-2 gap-4">
              <Metric label="Utilisation" value={String(sample.gpu)} unit="%" />
              <Metric label="Temperature" value={String(sample.gpuTemp)} unit="°C" />
              <Metric label="VRAM" value={`${sample.vram.toFixed(1)} / ${VRAM_TOTAL_GB}`} unit="GB" />
              <Metric label="Sample throughput" value={String(demoModelTps(tick))} unit="tok/s" detail="Not measured" />
            </div>
          ) : (
            <p className="text-sm text-muted">NVIDIA SMI is not running. 16GB is a specification, not a live reading.</p>
          )}
        </Panel>
        <Panel title="Chat" extra={<SourceMark origin="none" freshness="none" />}>
          <p className="text-sm text-muted">
            The composer is disabled. Messages are not sent to a local model or to a hosted API.
          </p>
          <textarea
            disabled
            aria-label="Prompt composer (disabled)"
            placeholder="Connect Ollama on the workstation before this can send a prompt."
            className="mt-3 min-h-28 w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-muted"
          />
        </Panel>
        <Panel title="Image and transcription history" extra={<SourceMark origin="none" freshness="none" />}>
          <p className="text-sm text-muted">ComfyUI has no jobs. Whisper has no transcripts. Nothing is uploaded from here.</p>
        </Panel>
      </div>
    </div>
  );
}
