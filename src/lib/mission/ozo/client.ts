export const ozoActivity = {
  idle: "Idle",
  thinking: "Thinking",
  responding: "Responding",
  completed: "Completed",
  cancelled: "Cancelled",
  error: "Response failed",
  offline: "Offline",
} as const;
export type OzoActivity = keyof typeof ozoActivity;

export class OzoRequestError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export async function ozoRequest(
  path: string,
  method = "GET",
  data?: unknown,
  signal?: AbortSignal,
) {
  const response = await fetch(`/api/v1/ozo/${path}`, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    signal,
    headers:
      method === "GET" ? undefined : { "x-mc-request": "1", "content-type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  if (!response.ok) {
    const { error } = (await response.json().catch(() => ({}))) as { error?: string };
    const messages: Record<string, string> = {
      ozo_offline: "The local model is offline or paused.",
      ozo_cancelled: "The generation was cancelled before it started.",
      ozo_busy: "Ozo is already generating a response.",
      ozo_quarantined: "The previous generation has not confirmed it stopped. Inference is locked.",
      ozo_model_unavailable: "Choose an available approved model.",
      ozo_storage_full:
        "Storage limit reached. Review or delete history before starting another turn.",
      ozo_memory_changed: "A selected memory changed. Review and select the entries again.",
      ozo_memory_context_limit: "The selected memories exceed the context budget.",
      ozo_agent_activity_unavailable: "Agent activity is not available on this host.",
      ozo_invalid_input: "Check the fields and message size.",
      unauthorized: "Your session has ended.",
    };
    throw new OzoRequestError(
      error ?? "",
      messages[error ?? ""] ?? "Ozo could not complete this request.",
    );
  }
  return response;
}

export async function ozoJson<T>(
  path: string,
  method?: string,
  data?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  return (await ozoRequest(path, method, data, signal)).json() as Promise<T>;
}

/** What the Ozo card should say on first load, from the server's own status. Anything short of ready is offline. */
export function ozoReadiness(status: { inferenceConfigured: boolean; admission: string | null; generation: string }): "idle" | "offline" {
  return status.inferenceConfigured && !status.admission && status.generation !== "quarantined" ? "idle" : "offline";
}
