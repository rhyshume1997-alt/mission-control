import type { ModuleId } from "../platform/modules.ts";

export type Connection =
  | "disabled"
  | "not_configured"
  | "unsupported"
  | "available"
  | "connected"
  | "simulated"
  | "degraded"
  | "disconnected";

type Reading = { value: number; measuredAt: number };
export type IntegrationAdapter = {
  id: string;
  module: ModuleId;
  label: string;
  simulated: true;
  timeoutMs: number;
  capabilities: readonly string[];
  operations: {
    measure: {
      permission: "platform.fixture.measure";
      run: (signal: AbortSignal) => Promise<Reading>;
    };
  };
};

type Health = {
  connection: Connection;
  lastConnectionAt: number | null;
  lastMeasurementAt: number | null;
  reading: Reading | null;
  error: "timeout" | "invalid_result" | "adapter_failed" | null;
};
const initial: Health = {
  connection: "available",
  lastConnectionAt: null,
  lastMeasurementAt: null,
  reading: null,
  error: null,
};

export function createIntegrationRunner(adapter: IntegrationAdapter) {
  let health = initial;
  let inFlight = false;
  let controller: AbortController | null = null;
  return {
    describe(enabled: boolean) {
      return {
        id: adapter.id,
        module: adapter.module,
        label: adapter.label,
        simulated: true,
        timeoutMs: adapter.timeoutMs,
        capabilities: adapter.capabilities,
        configuration: "fixture",
        operations: [{ id: "measure", permission: adapter.operations.measure.permission }],
        ...(enabled ? health : { ...initial, connection: "disabled" as const }),
      };
    },
    cancel() {
      controller?.abort();
      health = initial;
    },
    async measure(allowed: boolean) {
      if (!allowed) return "disabled" as const;
      if (inFlight) return "busy" as const;
      inFlight = true;
      const run = new AbortController();
      controller = run;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let timedOut = false;
      const work = Promise.resolve().then(() => {
        run.signal.throwIfAborted();
        return adapter.operations.measure.run(run.signal);
      });
      const clear = () => {
        inFlight = false;
        controller = null;
      };
      void work.then(clear, clear);
      try {
        const stopped = new Promise<never>((_, reject) => {
          run.signal.addEventListener("abort", () => reject(new Error("cancelled")), {
            once: true,
          });
          timer = setTimeout(() => {
            timedOut = true;
            run.abort();
          }, adapter.timeoutMs);
        });
        const sample = await Promise.race([work, stopped]);
        if (run.signal.aborted) return "disabled" as const;
        const now = Date.now();
        if (
          !sample ||
          !Number.isFinite(sample.value) ||
          !Number.isSafeInteger(sample.measuredAt) ||
          sample.measuredAt < 0 ||
          sample.measuredAt > now
        ) {
          health = {
            ...health,
            connection: "degraded",
            lastConnectionAt: now,
            error: "invalid_result",
          };
          return "failed" as const;
        }
        health = {
          connection: "simulated",
          lastConnectionAt: now,
          lastMeasurementAt: sample.measuredAt,
          reading: { value: sample.value, measuredAt: sample.measuredAt },
          error: null,
        };
        return "ok" as const;
      } catch {
        if (run.signal.aborted && !timedOut) return "disabled" as const;
        health = {
          ...health,
          connection: health.reading ? "degraded" : "disconnected",
          error: timedOut ? "timeout" : "adapter_failed",
        };
        return "failed" as const;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

const fixture = (
  id: string,
  label: string,
  run: IntegrationAdapter["operations"]["measure"]["run"],
): IntegrationAdapter => ({
  id,
  label,
  module: "network",
  simulated: true,
  timeoutMs: 150,
  capabilities: ["fixture_measurement"],
  operations: { measure: { permission: "platform.fixture.measure", run } },
});

export const fixtureAdapters = [
  fixture("fixture-ok", "Fixture measurement", async () => ({ value: 42, measuredAt: Date.now() })),
  fixture("fixture-error", "Fixture failure", async () => {
    throw new Error("fixture failure");
  }),
  fixture(
    "fixture-timeout",
    "Fixture timeout",
    (signal) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true });
      }),
  ),
];

export const integrationRegister = [
  ["tailscale", "vpn", "Tailscale", "device inventory"],
  ["ollama", "models", "Ollama", "model inventory"],
  ["lm-studio", "models", "LM Studio / llama.cpp", "model inventory"],
  ["cloud-models", "assistant", "Hosted model providers", "text generation"],
  ["home-assistant", "smart_home", "Home Assistant", "entity readings"],
  ["solar", "solar", "Solar inverter", "generation readings"],
  ["forecast", "solar", "Forecast providers", "generation forecast"],
  ["smart-plugs", "energy", "Smart plugs", "energy readings"],
  ["speed-test", "network", "Broadband test", "throughput"],
  ["iperf", "network", "iPerf3", "local throughput"],
  ["uptime-kuma", "network", "Uptime Kuma", "service availability"],
  ["dns", "security", "AdGuard Home / Pi-hole", "DNS counters"],
  ["firewall", "security", "UFW / Windows Defender", "host security status"],
  ["nextcloud", "cloud", "Nextcloud", "file metadata"],
  ["syncthing", "cloud", "Syncthing", "sync status"],
  ["backup", "backups", "Restic / Kopia", "snapshot health"],
  ["n8n", "automations", "n8n", "execution status"],
  ["sunshine", "gaming", "Sunshine / Moonlight", "host status"],
  ["business", "business", "GitHub / Vercel / Supabase", "project health"],
] as const satisfies readonly (readonly [string, ModuleId, string, string])[];
