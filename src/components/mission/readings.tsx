import { Bar, Metric } from "@/components/mission/bits";
import { collectorFor, useFleet, type FleetCollector } from "@/lib/mission/fleet";
import type { NormalizedTelemetry } from "@/lib/mission/host/telemetry";

function mbps(bytesPerSec: number): string {
  return ((bytesPerSec * 8) / 1_000_000).toFixed(2);
}

function gb(bytes: number): string {
  return (bytes / 1_000_000_000).toFixed(1);
}

export function useCollector(inventoryId: string): FleetCollector | undefined {
  return useFleet((state) => collectorFor(state.collectors, inventoryId));
}

export function ReadingValue({
  label,
  value,
  unit,
  detail,
}: {
  label: string;
  value: number | null | undefined;
  unit?: string;
  detail: string;
}) {
  if (value == null) {
    return <Metric label={label} value="—" detail={detail} />;
  }
  return (
    <div>
      <Metric label={label} value={String(value)} unit={unit} detail={detail} />
      {unit === "%" ? <Bar value={value} /> : null}
    </div>
  );
}

export function PayloadFacts({ payload }: { payload: NormalizedTelemetry | null }) {
  if (!payload) return <p className="text-sm text-muted">No sample has been stored for this collector.</p>;
  const memory =
    payload.memory.usedBytes != null && payload.memory.totalBytes
      ? `${gb(payload.memory.usedBytes)} / ${gb(payload.memory.totalBytes)} GB`
      : null;
  return (
    <div className="grid gap-3">
      <ReadingValue label="CPU" value={payload.cpu.percent} unit="%" detail={payload.cpu.tempC == null ? "Temperature not reported" : `${payload.cpu.tempC}°C`} />
      <ReadingValue
        label="GPU"
        value={payload.gpu?.utilPercent ?? null}
        unit="%"
        detail={
          payload.gpu == null
            ? "No GPU sample"
            : [
                payload.gpu.tempC != null ? `${payload.gpu.tempC}°C` : "Temperature not reported",
                payload.gpu.powerW != null ? `${payload.gpu.powerW} W` : "Power not reported",
              ].join(" · ")
        }
      />
      <p className="text-sm text-muted">
        RAM {memory ?? "not reported"}
        {payload.gpu?.vramUsedBytes != null && payload.gpu.vramTotalBytes != null
          ? ` · VRAM ${gb(payload.gpu.vramUsedBytes)} / ${gb(payload.gpu.vramTotalBytes)} GB`
          : " · VRAM not reported"}
      </p>
      <p className="text-sm text-muted">
        Network{" "}
        {payload.network.rxBytesPerSec == null
          ? "not reported"
          : `${mbps(payload.network.rxBytesPerSec)} Mb/s in`}
        {payload.network.txBytesPerSec == null ? "" : ` · ${mbps(payload.network.txBytesPerSec)} Mb/s out`}
      </p>
      {payload.storage == null ? (
        <p className="text-sm text-muted">Storage was not reported.</p>
      ) : (
        <ul className="grid gap-1 text-sm text-muted">
          {payload.storage.map((disk) => (
            <li key={disk.mount}>
              {disk.mount}
              {disk.usedBytes != null && disk.totalBytes
                ? ` · ${gb(disk.usedBytes)} / ${gb(disk.totalBytes)} GB`
                : " · size not reported"}
            </li>
          ))}
        </ul>
      )}
      {payload.docker == null ? (
        <p className="text-sm text-muted">Docker was not queried.</p>
      ) : payload.docker.length === 0 ? (
        <p className="text-sm text-muted">Docker answered and listed no containers.</p>
      ) : (
        <ul className="grid gap-1 text-sm">
          {payload.docker.map((container) => (
            <li key={container.name}>
              {container.name} · {container.status}
              {container.health ? ` · ${container.health}` : ""}
            </li>
          ))}
        </ul>
      )}
      {payload.errors.length > 0 ? (
        <ul className="grid gap-1 text-xs text-muted">
          {payload.errors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
