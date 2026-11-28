import { useSyncExternalStore } from "react";
import { getSync, subscribeSync } from "../sync-client";
import { moduleDefault, type ModuleId, type ModuleState } from "./modules";

const emptySession = { authenticated: false };

export function usePlatformSession() {
  return useSyncExternalStore(
    subscribeSync,
    () => getSync().session,
    () => emptySession as ReturnType<typeof getSync>["session"],
  );
}

export function moduleVisible(id: ModuleId, states: ModuleState[] | undefined) {
  return states ? states.some((state) => state.id === id && state.canRead) : moduleDefault(id);
}

export async function platformRequest<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(`/api/v1/platform/${path}`, {
    method,
    signal,
    credentials: "same-origin",
    headers:
      method === "GET" ? undefined : { "x-mc-request": "1", "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) {
    const code = result.error;
    if (response.status === 401 || response.status === 403)
      throw new Error("Sign in with permission to use this module.");
    if (response.status === 404) throw new Error("This module or item is unavailable.");
    if (response.status === 507) throw new Error("The platform storage limit has been reached.");
    if (code === "approval_expired") throw new Error("The request expired. Refresh the list.");
    if (code === "approval_terminal") throw new Error("This request has already been decided.");
    if (code === "approval_mismatch")
      throw new Error("The action changed. Refresh before deciding.");
    if (response.status === 502)
      throw new Error("The simulated measurement failed. Refresh to see adapter health.");
    throw new Error("Mission Control refused the request.");
  }
  return result as T;
}

export function pageQuery(page: number, simulated: boolean) {
  return new URLSearchParams({ page: String(page), includeSimulated: simulated ? "1" : "0" });
}
