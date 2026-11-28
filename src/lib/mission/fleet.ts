import { create } from "zustand";
import type { Freshness } from "./model.ts";
import type { NormalizedTelemetry } from "./host/telemetry.ts";

export type FleetCollector = {
  id: string;
  name: string;
  platform: "windows" | "ubuntu" | string;
  inventoryId: string;
  intervalSec: number;
  revoked: boolean;
  lastHeartbeatAt: number | null;
  collectedAt: number | null;
  link: "online" | "disconnected" | "never";
  freshness: Freshness;
  payload: NormalizedTelemetry | null;
  cpuHistory: { at: number; cpu: number }[];
};

type FleetState = {
  collectors: FleetCollector[];
  now: number;
  link: "unknown" | "server" | "offline";
  detail: string;
  setFleet: (collectors: FleetCollector[], now: number) => void;
  setLink: (link: FleetState["link"], detail: string) => void;
};

export const useFleet = create<FleetState>((set) => ({
  collectors: [],
  now: 0,
  link: "unknown",
  detail: "Not checked",
  setFleet: (collectors, now) => set({ collectors, now, link: "server" }),
  setLink: (link, detail) => set({ link, detail }),
}));

export function collectorFor(collectors: FleetCollector[], inventoryId: string): FleetCollector | undefined {
  return collectors.find((item) => item.inventoryId === inventoryId && !item.revoked);
}
