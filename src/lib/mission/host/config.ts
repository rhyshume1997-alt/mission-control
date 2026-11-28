import { mkdirSync } from "node:fs";
import { join } from "node:path";

export type HostConfig = {
  dataDir: string;
  /** Sandbox only. Production Docker must leave this false. */
  previewSession: boolean;
  sessionMs: number;
  operatorEmail: string;
  operatorPassword: string | null;
  staleAfterMs: number;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): HostConfig {
  const hours = Number(env.MC_SESSION_HOURS ?? 12);
  const sessionHours = Number.isFinite(hours) ? Math.min(168, Math.max(1, hours)) : 12;
  const password = env.MC_OPERATOR_PASSWORD?.trim() || null;
  return {
    dataDir: env.MC_DATA_DIR?.trim() || join(process.cwd(), "data"),
    previewSession: env.MC_PREVIEW_SESSION === "1",
    sessionMs: sessionHours * 60 * 60 * 1000,
    operatorEmail: (env.MC_OPERATOR_EMAIL?.trim() || "operator@localhost").toLowerCase(),
    operatorPassword: password,
    staleAfterMs: 10 * 60 * 1000,
  };
}

export function ensureDataDir(config: HostConfig): void {
  mkdirSync(config.dataDir, { recursive: true });
}
