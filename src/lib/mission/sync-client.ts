import type { ModuleState } from "./platform/modules";
import { sanitizeDocument, type MissionDocument } from "./snapshot.ts";
import { useMission } from "./store.ts";
import { bumpSessionGeneration, noteSessionChange } from "./workspace/session-generation.ts";
import { useFleet, type FleetCollector } from "./fleet.ts";

export type SessionInfo = {
  authenticated: boolean;
  email?: string;
  role?: "operator" | "viewer";
  expiresAt?: number;
  preview?: boolean;
  /** The tablet login: the server refuses it everything but the tablet feed, so nothing here may sync. */
  tablet?: boolean;
  modules?: ModuleState[];
  platformSimulation?: boolean;
  energyDemo?: boolean;
};

type SyncState = {
  session: SessionInfo;
  revision: number;
  phase: "checking" | "signed-out" | "synced" | "offline" | "conflict" | "saving";
  detail: string;
};

const sync: SyncState = {
  session: { authenticated: false },
  revision: 0,
  phase: "checking",
  detail: "Checking the server",
};

const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function getSync(): SyncState {
  return sync;
}

export function subscribeSync(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setSync(patch: Partial<SyncState>) {
  const before = sync.session;
  Object.assign(sync, patch);
  noteSessionChange(before, sync.session);
  emit();
}

let applying = false;
let pushing = false;
let lastSent = "";
let started = false;

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.method && init.method !== "GET" && !headers.has("authorization")) {
    headers.set("x-mc-request", "1");
  }
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  return fetch(path, { ...init, headers, credentials: "same-origin" });
}

export function documentFromStore(): MissionDocument {
  const state = useMission.getState();
  return sanitizeDocument({
    theme: state.theme,
    dataMode: state.dataMode,
    operatorName: state.operatorName,
    onboarded: state.onboarded,
    adminUnlocked: state.adminUnlocked,
    chrome: state.chrome,
    layout: state.layout,
    devices: state.devices,
    businesses: state.businesses,
    shortcuts: state.shortcuts,
    backups: state.backups,
    agentNotes: state.agentNotes,
    endpointNotes: state.endpointNotes,
    remoteNote: state.remoteNote,
    alertCpuPct: state.alertCpuPct,
    audit: state.audit,
    tablet: state.tablet,
  });
}

function applyDocument(document: MissionDocument) {
  applying = true;
  useMission.setState(document);
  applying = false;
  lastSent = JSON.stringify(document);
}

export async function refreshSession(): Promise<SessionInfo> {
  const response = await request("/api/v1/auth/session");
  if (!response.ok) {
    setSync({ session: { authenticated: false }, phase: "signed-out", detail: "Signed out" });
    return sync.session;
  }
  const body = (await response.json()) as SessionInfo;
  if (!body.authenticated) {
    setSync({ session: body, phase: "signed-out", detail: "Signed out" });
    return body;
  }
  setSync({
    session: body,
    phase: sync.phase === "checking" ? "synced" : sync.phase,
    detail: body.preview ? "Sandbox preview session" : body.email ?? "Signed in",
  });
  return body;
}

export async function login(email: string, password: string): Promise<string | null> {
  const response = await request("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    return body.error === "rate_limited" ? "Too many attempts. Wait and try again." : "Email or password was rejected.";
  }
  // A new session, even for the account that was signed in before.
  bumpSessionGeneration();
  await refreshSession();
  await pullState(true);
  return null;
}

export async function logout(): Promise<void> {
  // The session ends now: nothing still outstanding for it may land, however long the sign-out takes.
  bumpSessionGeneration();
  await request("/api/v1/auth/logout", { method: "POST", body: "{}" });
  setSync({ session: { authenticated: false }, phase: "signed-out", detail: "Signed out" });
  await refreshSession().catch(() => undefined);
}

async function ensureSession(): Promise<boolean> {
  const health = await request("/api/v1/health");
  if (!health.ok) throw new Error("offline");
  const info = (await health.json()) as { previewSession?: boolean };
  const session = await refreshSession();
  if (session.authenticated) return true;
  if (!info.previewSession) return false;
  const preview = await request("/api/v1/auth/preview", { method: "POST", body: "{}" });
  if (!preview.ok) return false;
  await refreshSession();
  return true;
}

export async function pullState(force = false): Promise<void> {
  if (sync.session.tablet) return setSync({ phase: "synced", detail: "Tablet: view only" });
  const path =
    force || sync.revision === 0 ? "/api/v1/state" : `/api/v1/state?ifRevision=${sync.revision}`;
  const response = await request(path);
  if (response.status === 401) {
    setSync({ session: { authenticated: false }, phase: "signed-out", detail: "Signed out" });
    return;
  }
  if (!response.ok) throw new Error("state");
  const body = (await response.json()) as {
    revision: number;
    unchanged?: boolean;
    document?: MissionDocument;
  };
  sync.revision = body.revision;
  if (!body.unchanged && body.document) {
    const document = sanitizeDocument(body.document);
    if (body.revision === 0) {
      const local = documentFromStore();
      const pushed = await request("/api/v1/state", {
        method: "PUT",
        body: JSON.stringify({ baseRevision: 0, document: local }),
      });
      if (pushed.ok) {
        const saved = (await pushed.json()) as { revision: number };
        sync.revision = saved.revision;
        lastSent = JSON.stringify(local);
      } else if (pushed.status === 409) {
        await pullState(true);
        return;
      }
    } else {
      applyDocument(document);
    }
  }
  setSync({ phase: "synced", detail: sync.session.preview ? "Sandbox preview session" : "Synced" });
}

export async function pushState(): Promise<void> {
  if (!sync.session.authenticated || sync.session.role === "viewer" || pushing) return;
  const document = documentFromStore();
  const encoded = JSON.stringify(document);
  if (encoded === lastSent) return;
  pushing = true;
  setSync({ phase: "saving", detail: "Saving" });
  try {
    const response = await request("/api/v1/state", {
      method: "PUT",
      body: JSON.stringify({ baseRevision: sync.revision, document }),
    });
    if (response.status === 409) {
      setSync({ phase: "conflict", detail: "Server copy replaced this one" });
      await pullState(true);
      return;
    }
    if (!response.ok) throw new Error("push");
    const body = (await response.json()) as { revision: number };
    sync.revision = body.revision;
    lastSent = encoded;
    setSync({ phase: "synced", detail: sync.session.preview ? "Sandbox preview session" : "Synced" });
  } finally {
    pushing = false;
  }
}

export async function refreshFleet(): Promise<void> {
  if (sync.session.tablet) return;
  if (sync.session.modules && !sync.session.modules.some((module) => module.id === "fleet" && module.canRead)) {
    useFleet.getState().setFleet([], Date.now());
    return;
  }
  const response = await request("/api/v1/fleet");
  if (!response.ok) return;
  const body = (await response.json()) as { now: number; collectors: FleetCollector[] };
  useFleet.getState().setFleet(body.collectors ?? [], body.now);
}

export async function registerCollector(input: {
  name: string;
  platform: "windows" | "ubuntu";
  inventoryId: string;
  intervalSec: number;
}): Promise<{ token: string } | { error: string }> {
  const response = await request("/api/v1/collectors", { method: "POST", body: JSON.stringify(input) });
  const body = (await response.json().catch(() => ({}))) as { token?: string; error?: string };
  if (!response.ok || !body.token) return { error: body.error ?? "Could not register" };
  await refreshFleet();
  return { token: body.token };
}

export async function revokeCollector(id: string): Promise<void> {
  await request("/api/v1/collectors/revoke", { method: "POST", body: JSON.stringify({ id }) });
  await refreshFleet();
}

export function startSync() {
  if (started || typeof window === "undefined") return;
  started = true;
  let timer = 0;
  useMission.subscribe(() => {
    if (applying || !sync.session.authenticated) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      void pushState().catch(() => setSync({ phase: "offline", detail: "Save failed" }));
    }, 700);
  });
  void pump();
}

async function pump() {
  let delay = 1000;
  const tick = async () => {
    try {
      const ready = await ensureSession();
      if (!ready) {
        useFleet.getState().setLink("server", "Sign in to sync");
        setSync({ phase: "signed-out", detail: "Sign in on Settings to sync this browser" });
      } else {
        await pullState(false);
        await refreshFleet();
        useFleet.getState().setLink("server", "Server reachable");
        delay = 1000;
      }
    } catch {
      useFleet.getState().setLink("offline", "Server unreachable. Showing the last copy on this browser.");
      setSync({ phase: "offline", detail: "Server unreachable" });
      delay = Math.min(delay * 2, 30_000);
    }
    const refresh = useMission.getState().tablet.refreshSeconds * 1000;
    window.setTimeout(() => void tick(), Math.max(delay, refresh));
  };
  void tick();
}

export async function downloadBackup(): Promise<string | null> {
  const response = await request("/api/v1/admin/backup");
  if (!response.ok) return "Backup was refused.";
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "mission-control.sqlite";
  link.click();
  URL.revokeObjectURL(url);
  return null;
}

export async function restoreBackup(file: File): Promise<string | null> {
  const response = await fetch("/api/v1/admin/restore", {
    method: "POST",
    credentials: "same-origin",
    headers: { "x-mc-request": "1", "x-mc-confirm": "RESTORE" },
    body: await file.arrayBuffer(),
  });
  if (!response.ok) return "Restore was refused. The file must be a Mission Control backup.";
  await refreshSession();
  return null;
}
