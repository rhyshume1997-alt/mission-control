import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Panel } from "@/components/mission/bits";
import { maybeSpeakReply } from "@/components/mission/voice/voice-api";
import { useVoiceTranscript } from "@/components/mission/voice/use-voice-transcript";
import { OzoRequestError, ozoJson, ozoReadiness, ozoRequest, type OzoActivity } from "@/lib/mission/ozo/client";
import {
  details,
  inferenceLimits,
  personalities,
  type Detail,
  type Personality,
} from "@/lib/mission/ozo/policy";

type Chat = {
  id: string;
  title: string;
  model: string;
  personality: Personality;
  detail: Detail;
  use_memory: number;
};
type Turn = {
  id: string;
  prompt: string;
  reply: string;
  status: string;
  model: string;
  personality: Personality;
  detail: Detail;
  critical: number;
  memories: string;
  retry_of: string | null;
};
type Memory = { id: string; text: string; category: "fact" | "preference"; updated_at: number };
type Page<T> = { rows: T[]; next: boolean };
type Status = {
  inferenceConfigured: boolean;
  admission: string | null;
  generation: string;
  memoryEnabled: boolean;
  resources: { operatorBytes: number; globalBytes: number; diskBytes: number };
};
type Inventory = { models: { name: string }[]; status: string };
const select = "w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm";
const empty: Page<never> = { rows: [], next: false };

export function OzoWorkspace({ onActivity }: { onActivity: (activity: OzoActivity) => void }) {
  const [status, setStatus] = useState<Status>();
  const [inventory, setInventory] = useState<Inventory>();
  const [chats, setChats] = useState<Page<Chat>>(empty);
  const [turns, setTurns] = useState<Page<Turn>>(empty);
  const [chat, setChat] = useState<Chat>();
  const [page, setPage] = useState(0);
  const [turnPage, setTurnPage] = useState(0);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [memory, setMemory] = useState<Memory[]>([]);
  const [selection, setSelection] = useState<string[]>([]);
  const [memoryText, setMemoryText] = useState("");
  const [editing, setEditing] = useState<Memory>();
  const [sourceTurn, setSourceTurn] = useState<string>();
  const [category, setCategory] = useState<Memory["category"]>("fact");
  const [prompt, setPrompt] = useState("");
  const [critical, setCritical] = useState(false);
  const [agentActivity, setAgentActivity] = useState(false);
  const [partial, setPartial] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const listAbort = useRef<AbortController | null>(null);
  const conversationAbort = useRef<AbortController | null>(null);
  const pendingRequest = useRef<{ chatId: string; input: string; key: string } | null>(null);
  const chatId = chat?.id;

  // Push-to-talk text lands in the message box as ordinary editable text. It is never sent: the operator reads it, edits it and presses Send.
  useVoiceTranscript((text) => {
    if (!chat || sending) return false;
    setPrompt((current) => `${current}${current && !/\s$/.test(current) ? " " : ""}${text}`.slice(0, inferenceLimits.userBytes));
    return true;
  });

  function showError(value: unknown) {
    if (mounted.current && !(value instanceof Error && value.name === "AbortError")) {
      setError(value instanceof Error ? value.message : "Ozo could not complete this request.");
    }
  }

  async function refreshStatus() {
    const next = await ozoJson<Status>("status");
    if (mounted.current) setStatus(next);
    return next;
  }

  async function refreshList(nextPage = page, value = search) {
    listAbort.current?.abort();
    const abort = new AbortController();
    listAbort.current = abort;
    const result = await ozoJson<Page<Chat>>(
      "conversations?" + new URLSearchParams({ page: String(nextPage), q: value }),
      "GET",
      undefined,
      abort.signal,
    );
    if (mounted.current && !abort.signal.aborted) setChats(result);
  }

  async function open(id: string, nextPage = 0) {
    conversationAbort.current?.abort();
    const abort = new AbortController();
    conversationAbort.current = abort;
    const result = await ozoJson<Page<Turn> & { conversation: Chat }>(
      `conversations/${id}?page=${nextPage}`,
      "GET",
      undefined,
      abort.signal,
    );
    if (!mounted.current || abort.signal.aborted) return;
    if (chatId !== id) setSelection([]);
    setChat(result.conversation);
    setTurns(result);
    setTurnPage(nextPage);
  }

  async function refreshMemories() {
    const result = await ozoJson<{ rows: Memory[] }>("memories");
    if (!mounted.current) return;
    setMemory(result.rows);
    setSelection((ids) =>
      ids.filter((id) => {
        const version = memory.find((entry) => entry.id === id)?.updated_at;
        return result.rows.some((entry) => entry.id === id && entry.updated_at === version);
      }),
    );
  }

  useEffect(() => {
    mounted.current = true;
    void refreshStatus()
      .then((next) => {
        // Show the server's real state as soon as the page opens, not "offline" until a button is pressed.
        if (mounted.current) onActivity(ozoReadiness(next));
        // Load the approved model list too, so a new conversation can pick its model without an extra click.
        if (ozoReadiness(next) === "idle") {
          void ozoJson<Inventory>("models")
            .then((result) => { if (mounted.current) setInventory(result); })
            .catch(() => undefined);
        }
        return refreshList(0, "");
      })
      .catch(showError);
    void refreshMemories().catch(showError);
    return () => {
      mounted.current = false;
      controller.current?.abort();
      listAbort.current?.abort();
      conversationAbort.current?.abort();
    };
    // Initial fetches use the fixed first page, with no background polling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function act(action: () => Promise<unknown>) {
    setError("");
    try {
      await action();
    } catch (failure) {
      showError(failure);
    }
  }

  async function createConversation() {
    const next = await ozoJson<Chat>("conversations", "POST", {
      title: "New conversation",
      model: "",
      personality: "classic",
      detail: "standard",
      useMemory: false,
    });
    await Promise.all([open(next.id), refreshList()]);
  }

  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!chat) return;
    const values = new FormData(event.currentTarget);
    await act(async () => {
      const next = await ozoJson<Chat>(`conversations/${chat.id}`, "PUT", {
        title: values.get("title"),
        model: values.get("model"),
        personality: values.get("personality"),
        detail: values.get("detail"),
        useMemory: values.has("useMemory"),
      });
      setChat(next);
      if (!next.use_memory) setSelection([]);
      await refreshList();
    });
  }

  async function generate(retryOf?: string) {
    if (!chat || controller.current || (!retryOf && !prompt.trim())) return;
    const abort = new AbortController();
    controller.current = abort;
    setSending(true);
    setPartial("");
    setError("");
    const request = {
      ...(retryOf ? { retryOf } : { prompt: prompt.trim() }),
      critical,
      ...(agentActivity ? { agentActivity: true } : {}),
      memories:
        status?.memoryEnabled && chat.use_memory
          ? effectiveMemories.map((item) => ({ id: item.id, version: item.updated_at }))
          : [],
    };
    const encoded = JSON.stringify(request);
    if (pendingRequest.current?.chatId !== chat.id || pendingRequest.current.input !== encoded) {
      pendingRequest.current = { chatId: chat.id, input: encoded, key: crypto.randomUUID() };
    }
    try {
      const response = await ozoRequest(
        `conversations/${chat.id}/generate`,
        "POST",
        { requestKey: pendingRequest.current.key, ...request },
        abort.signal,
      );
      if (!response.headers.get("content-type")?.includes("ndjson")) {
        await open(chat.id);
        return;
      }
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let terminal = false;
      let said = "";
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          buffer += decoder.decode(chunk.value, { stream: true });
          let newline: number;
          while ((newline = buffer.indexOf("\n")) >= 0) {
            const event = JSON.parse(buffer.slice(0, newline)) as {
              type: string;
              text?: string;
              contextOmitted?: boolean;
            };
            buffer = buffer.slice(newline + 1);
            if (!mounted.current) return;
            if (event.type === "accepted") {
              onActivity("thinking");
              if (event.contextOmitted)
                setError("Earlier turns were omitted to fit the context budget.");
              setPrompt("");
            } else if (event.type === "delta") {
              onActivity("responding");
              said += event.text ?? "";
              setPartial((current) => current + (event.text ?? ""));
            } else {
              terminal = true;
              if (event.type === "completed") maybeSpeakReply("ozo", `ozo-${chat.id}-${Date.now()}`, said);
              onActivity(
                event.type === "completed"
                  ? "completed"
                  : event.type === "cancelled"
                    ? "cancelled"
                    : "error",
              );
              if (event.type === "failed")
                setError(
                  "The generation ended early. Any saved partial answer is labelled in history.",
                );
            }
          }
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      if (!terminal) throw new Error("The response stream was interrupted.");
      pendingRequest.current = null;
    } catch (failure) {
      if (mounted.current) onActivity(abort.signal.aborted ? "cancelled" : "error");
      showError(failure);
      // Reload on a stale version without silently retrying or including changed text.
      if (failure instanceof OzoRequestError && failure.code === "ozo_memory_changed") {
        setSelection([]);
        await refreshMemories().catch(showError);
      }
    } finally {
      if (mounted.current) {
        await Promise.allSettled([open(chat.id), refreshStatus(), refreshList()]);
        setPartial("");
        setSending(false);
      }
      controller.current = null;
    }
  }

  async function saveMemory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!new FormData(event.currentTarget).has("confirmed")) return;
    await act(async () => {
      await ozoJson(editing ? `memories/${editing.id}` : "memories", editing ? "PUT" : "POST", {
        text: memoryText,
        category,
        confirmed: true,
        ...(sourceTurn && !editing ? { sourceTurn } : {}),
      });
      setMemoryText("");
      setSourceTurn(undefined);
      setEditing(undefined);
      await refreshMemories();
    });
  }

  const effectiveMemories = memory.filter((entry) => selection.includes(entry.id));
  const modelAvailable = inventory?.models.some((item) => item.name === chat?.model) === true;
  const canSend =
    status?.inferenceConfigured &&
    !status.admission &&
    status.generation !== "quarantined" &&
    modelAvailable;

  return (
    <>
      <Panel title="Local models">
        <p role="status" className="mb-2 text-sm text-muted">
          {status?.generation === "quarantined"
            ? "Inference is locked until the previous generation is confirmed stopped."
            : !status?.inferenceConfigured
              ? "Local inference is offline."
              : status.admission
                ? `Inference unavailable · ${status.admission.replaceAll("_", " ")}`
                : inventory?.status === "available"
                  ? `${inventory.models.length} approved models available`
                  : "Check local model availability."}
        </p>
        <Button
          variant="secondary"
          disabled={sending || !status?.inferenceConfigured}
          onClick={() =>
            void act(async () => {
              const result = await ozoJson<Inventory>("models");
              setInventory(result);
              const next = await refreshStatus();
              onActivity(
                result.status === "offline" || !next.inferenceConfigured ? "offline" : "idle",
              );
            })
          }
        >
          Check local models
        </Button>
        {status && (
          <p className="mt-2 text-xs text-muted">
            Conversation and memory usage {status.resources.operatorBytes.toLocaleString()} bytes ·
            Global {status.resources.globalBytes.toLocaleString()} bytes
          </p>
        )}
      </Panel>
      {error && (
        <p role="alert" className="break-words text-sm text-warn">
          {error}
        </p>
      )}
      <Panel title="Conversation history">
        <div className="flex flex-wrap gap-2">
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              setPage(0);
              setSearch(query);
              void act(() => refreshList(0, query));
            }}
          >
            <Input
              aria-label="Search conversations"
              value={query}
              maxLength={128}
              onChange={(event) => setQuery(event.target.value)}
            />
            <Button variant="secondary" type="submit">
              Search
            </Button>
          </form>
          <Button
            variant="secondary"
            disabled={sending}
            onClick={() => void act(createConversation)}
          >
            New conversation
          </Button>
        </div>
        <ul className="mt-3 space-y-1">
          {chats.rows.map((entry) => (
            <li key={entry.id}>
              <Button
                variant="secondary"
                className="max-w-full whitespace-normal break-all"
                disabled={sending}
                aria-pressed={entry.id === chatId}
                onClick={() => void act(() => open(entry.id))}
              >
                {entry.title}
              </Button>
            </li>
          ))}
        </ul>
        <div className="mt-2 flex gap-2">
          {page > 0 && (
            <Button
              variant="secondary"
              onClick={() => {
                setPage(page - 1);
                void act(() => refreshList(page - 1));
              }}
            >
              Previous conversations
            </Button>
          )}
          {chats.next && (
            <Button
              variant="secondary"
              onClick={() => {
                setPage(page + 1);
                void act(() => refreshList(page + 1));
              }}
            >
              Next conversations
            </Button>
          )}
        </div>
      </Panel>

      {chat && (
        <Panel title={chat.title}>
          <form
            key={`${chat.id}:${chat.title}:${chat.model}:${chat.personality}:${chat.detail}:${chat.use_memory}`}
            className="grid gap-2 sm:grid-cols-2"
            onSubmit={(event) => void saveSettings(event)}
          >
            <label className="text-sm">
              Conversation name
              <Input name="title" defaultValue={chat.title} maxLength={160} required />
            </label>
            <label className="text-sm">
              Local model
              <select className={select} name="model" defaultValue={chat.model}>
                <option value="">Select an approved model</option>
                {chat.model && !modelAvailable && (
                  <option value={chat.model}>{chat.model} · availability unverified</option>
                )}
                {inventory?.models.map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              Personality
              <select className={select} name="personality" defaultValue={chat.personality}>
                {Object.entries(personalities).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              Response detail
              <select className={select} name="detail" defaultValue={chat.detail}>
                {Object.entries(details).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input name="useMemory" type="checkbox" defaultChecked={!!chat.use_memory} />
              Allow selected personal memories in this conversation
            </label>
            <Button variant="secondary" type="submit">
              Save conversation settings
            </Button>
          </form>
          <Button
            className="my-3"
            variant="secondary"
            onClick={() => {
              if (!window.confirm("Delete this conversation? Older backups can retain a copy."))
                return;
              void act(async () => {
                await ozoJson(`conversations/${chat.id}`, "DELETE");
                conversationAbort.current?.abort();
                controller.current?.abort();
                setChat(undefined);
                setTurns(empty);
                setSelection([]);
                await refreshList();
              });
            }}
          >
            Delete conversation
          </Button>

          {turnPage > 0 && (
            <Button
              variant="secondary"
              disabled={sending}
              onClick={() => void act(() => open(chat.id, turnPage - 1))}
            >
              Newer turns
            </Button>
          )}
          {turns.next && (
            <Button
              variant="secondary"
              disabled={sending}
              onClick={() => void act(() => open(chat.id, turnPage + 1))}
            >
              Older turns
            </Button>
          )}
          <div className="my-3 space-y-3">
            {[...turns.rows].reverse().map((turn) => (
              <article key={turn.id} className="rounded-lg border border-border p-3">
                {turn.prompt && (
                  <p className="whitespace-pre-wrap break-words text-sm">
                    <strong>You</strong> {turn.prompt}
                  </p>
                )}
                {turn.retry_of && <p className="text-xs text-muted">Retry of an earlier message</p>}
                {turn.reply && (
                  <p className="mt-2 whitespace-pre-wrap break-words text-sm">{turn.reply}</p>
                )}
                <p className="mt-2 break-words text-xs text-muted">
                  {turn.status} · {turn.model} ·{" "}
                  {turn.critical ? "Critical incident" : personalities[turn.personality]} ·{" "}
                  {details[turn.detail]}
                </p>
                {JSON.parse(turn.memories).length > 0 && (
                  <details className="mt-2 text-xs">
                    <summary>Memory entries used</summary>
                    <ul>
                      {(JSON.parse(turn.memories) as string[]).map((id) => (
                        <li className="break-all" key={id}>
                          {id}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {status?.memoryEnabled && (
                  <Button
                    variant="secondary"
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={(event) => {
                      const selected = window.getSelection();
                      const article = event.currentTarget.closest("article");
                      if (
                        !selected?.anchorNode ||
                        !selected.focusNode ||
                        !article?.contains(selected.anchorNode) ||
                        !article.contains(selected.focusNode) ||
                        !selected.toString().trim()
                      ) {
                        setError("Select the text you want to save from this turn.");
                        return;
                      }
                      setEditing(undefined);
                      setSourceTurn(turn.id);
                      setMemoryText(selected.toString().trim().slice(0, 1024));
                    }}
                  >
                    Use selected text as memory
                  </Button>
                )}
                {turn.status !== "completed" && turn.status !== "pending" && (
                  <Button
                    variant="secondary"
                    disabled={sending || !canSend}
                    onClick={() => void generate(turn.retry_of ?? turn.id)}
                  >
                    Retry message
                  </Button>
                )}
              </article>
            ))}
            {partial && (
              <p className="whitespace-pre-wrap break-words rounded-lg bg-surface-2 p-3 text-sm">
                {partial}
              </p>
            )}
          </div>

          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              void generate();
            }}
          >
            <label className="text-sm">
              Message
              <Textarea
                value={prompt}
                maxLength={inferenceLimits.userBytes}
                onChange={(event) => setPrompt(event.target.value)}
              />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={critical}
                onChange={(event) => setCritical(event.target.checked)}
              />
              Critical incident
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={agentActivity}
                onChange={(event) => setAgentActivity(event.target.checked)}
              />
              Include agent activity (read-only summary of the workforce)
            </label>
            {status?.memoryEnabled && !!chat.use_memory && (
              <fieldset className="space-y-1">
                <legend className="text-sm">Personal memories included in this request</legend>
                {!memory.length && <p className="text-xs text-muted">No saved memories.</p>}
                {memory.map((item) => (
                  <label className="flex items-start gap-2 break-all text-sm" key={item.id}>
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={selection.includes(item.id)}
                      disabled={sending || (!selection.includes(item.id) && selection.length >= 5)}
                      onChange={() =>
                        setSelection((ids) =>
                          ids.includes(item.id)
                            ? ids.filter((id) => id !== item.id)
                            : [...ids, item.id],
                        )
                      }
                    />
                    {item.text}
                  </label>
                ))}
                <p className="text-xs text-muted">
                  {effectiveMemories.length} selected. Only these entries are sent.
                </p>
              </fieldset>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={sending || !canSend || !prompt.trim()}>
                Send
              </Button>
              {sending && (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    void ozoJson(`conversations/${chat.id}/cancel`, "POST", {}).catch(() => {});
                    controller.current?.abort();
                  }}
                >
                  Stop response
                </Button>
              )}
            </div>
          </form>
        </Panel>
      )}

      <Panel title="Personal memory">
        <p className="mb-2 text-sm text-muted">
          Save only facts or preferences you want to reuse. Keep credentials out of memory. Older
          backups and the provider may retain copies of previously sent data.
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={status?.memoryEnabled ?? false}
            onChange={(event) =>
              void act(async () => {
                await ozoJson("memory-settings", "PUT", { enabled: event.target.checked });
                setSelection([]);
                await refreshStatus();
              })
            }
          />
          Enable personal memory
        </label>
        {status?.memoryEnabled && (
          <form
            className="my-3 space-y-2"
            key={editing?.id ?? sourceTurn ?? "new"}
            onSubmit={(event) => void saveMemory(event)}
          >
            {sourceTurn && (
              <p className="text-xs text-muted">Review the selected text before saving.</p>
            )}
            <label className="text-sm">
              Memory text
              <Textarea
                value={memoryText}
                maxLength={1024}
                required
                onChange={(event) => setMemoryText(event.target.value)}
              />
            </label>
            <label className="text-sm">
              Category
              <select
                className={select}
                value={category}
                onChange={(event) => setCategory(event.target.value as Memory["category"])}
              >
                <option value="fact">Fact</option>
                <option value="preference">Preference</option>
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="confirmed" required />
              Confirm the memory text above
            </label>
            <Button type="submit" variant="secondary">
              {editing ? "Update memory" : "Save memory"}
            </Button>
            {(editing || sourceTurn) && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setEditing(undefined);
                  setSourceTurn(undefined);
                  setMemoryText("");
                }}
              >
                Cancel memory draft
              </Button>
            )}
          </form>
        )}
        <ul className="mt-2 space-y-2">
          {memory.map((item) => (
            <li className="rounded-lg border border-border p-2" key={item.id}>
              <p className="whitespace-pre-wrap break-words text-sm">{item.text}</p>
              <div className="mt-1 flex gap-2">
                <Button
                  variant="secondary"
                  disabled={!status?.memoryEnabled}
                  onClick={() => {
                    setSourceTurn(undefined);
                    setEditing(item);
                    setCategory(item.category);
                    setMemoryText(item.text);
                  }}
                >
                  Edit memory
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    if (
                      window.confirm(
                        "Forget this memory for future requests? Older backups and sent copies may retain it.",
                      )
                    ) {
                      void act(async () => {
                        await ozoJson(`memories/${item.id}`, "DELETE");
                        await refreshMemories();
                      });
                    }
                  }}
                >
                  Forget memory
                </Button>
              </div>
            </li>
          ))}
        </ul>
        {memory.length > 0 && (
          <Button
            className="mt-3"
            variant="secondary"
            onClick={() => {
              if (
                window.confirm(
                  "Forget all saved memories? Older backups and sent copies may retain them.",
                )
              ) {
                void act(async () => {
                  await ozoJson("memories", "DELETE");
                  await refreshMemories();
                });
              }
            }}
          >
            Clear all memories
          </Button>
        )}
      </Panel>
    </>
  );
}
