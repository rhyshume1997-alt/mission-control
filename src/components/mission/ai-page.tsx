import { Metric, PageIntro, Panel, SourceMark, TruthBanner } from "@/components/mission/bits";
import { VRAM_TOTAL_GB, demoModelTps, demoWorkstation } from "@/lib/mission/model";
import { useMission } from "@/lib/mission/store";
import { useEffect, useState } from "react";

const catalog = [
  { name: "Example Llama 3.1 8B", quant: "Q4_K_M", size: "4.9 GB", vram: "~6 GB", fit: "Fits 16GB" },
  { name: "Example Qwen 2.5 14B", quant: "Q4_K_M", size: "9.0 GB", vram: "~11 GB", fit: "Tight on 16GB" },
  { name: "Example Whisper large v3", quant: "distil", size: "1.5 GB", vram: "Varies", fit: "Not a chat model" },
];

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
      <div className="grid gap-3 lg:grid-cols-2">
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
        <Panel title="Installed models" extra={<SourceMark origin="none" freshness="none" />}>
          <p className="text-sm text-muted">
            Ollama, LM Studio, and Open WebUI have not reported a library. Nothing below is installed.
          </p>
        </Panel>
        <Panel
          title="Example catalog"
          extra={<SourceMark origin="demonstration" freshness="current" />}
          className="lg:col-span-2"
        >
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-left text-sm">
              <thead className="text-xs text-subtle">
                <tr>
                  <th className="py-2 font-medium">Example</th>
                  <th className="py-2 font-medium">Quant</th>
                  <th className="py-2 font-medium">Size</th>
                  <th className="py-2 font-medium">VRAM guess</th>
                  <th className="py-2 font-medium">Fit</th>
                </tr>
              </thead>
              <tbody>
                {catalog.map((row) => (
                  <tr key={row.name} className="border-t border-border">
                    <td className="py-3">{row.name}</td>
                    <td className="py-3 font-mono text-xs">{row.quant}</td>
                    <td className="py-3">{row.size}</td>
                    <td className="py-3">{row.vram}</td>
                    <td className="py-3 text-muted">{row.fit}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <Panel title="Chat" extra={<SourceMark origin="none" freshness="none" />}>
          <p className="text-sm text-muted">
            The composer is disabled. Messages are not sent to a local model or to a hosted API.
          </p>
          <textarea
            disabled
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
