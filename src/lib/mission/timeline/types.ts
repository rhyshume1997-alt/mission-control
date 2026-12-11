/**
 * Time machine: the shapes. Every instant is UTC milliseconds. Display is the caller's business (Europe/London in the UI).
 * Nothing here is ever written back: the timeline only normalises records that already exist.
 */
export type ActorType = "agent" | "service" | "owner";
export type SubjectType = "task" | "project" | "service" | "device";
export type Actor = { type: ActorType; id: string };
export type Subject = { type: SubjectType; id: string };

/**
 * Where an event sits in a span. A record with a start and an end gives two events. A record with only one of them
 * gives that one, with `other: "unknown"`: it may still be running, or the other half was never recorded or was purged.
 * `none` means the event is a single moment (or a task cancelled before it ever started).
 */
export type Span = { role: "point" | "start" | "end"; other: "recorded" | "unknown" | "none"; otherAt: number | null };

export type Category = "work" | "approval" | "failure" | "infrastructure" | "security" | "backup" | "owner" | "other";
export type Outcome = "ok" | "failed" | null;

export type TimelineEvent = {
  /** Stable: source table, row id and which timestamp produced it. */
  id: string;
  /** When it happened (UTC ms), as the record says. Same value as occurredAt. */
  at: number;
  occurredAt: number;
  /** When Mission Control recorded or received it, only where the source keeps both. Otherwise null: "not recorded separately". */
  recordedAt: number | null;
  kind: string;
  category: Category;
  outcome: Outcome;
  actor: Actor;
  subject: Subject;
  detail: string;
  source: { table: string; id: string };
  sourceId: SourceId;
  confidence: "recorded";
  span: Span;
};

export const SOURCE_IDS = [
  "audit", "tasks", "approvals", "reviews", "leases", "executions", "business", "network", "hardware",
  "backups", "incidents", "security", "commissioning", "platform",
] as const;
export type SourceId = (typeof SOURCE_IDS)[number];

export type Role = "operator" | "viewer";

export type SourceState = "read" | "unreadable" | "withheld" | "partial" | "excluded";
export type SourceStatus = {
  id: SourceId;
  label: string;
  state: SourceState;
  /** Why it is unreadable, withheld or partial. */
  reason: string | null;
  count: number;
  /** What the host already keeps for this source. */
  retention: string;
};

export type TimelineQuery = {
  from: number;
  to: number;
  kinds?: readonly string[];
  actors?: readonly string[];
  limit?: number;
  role: Role;
  now: number;
  /** Host settings that change what is kept (hardware limits), so coverage is judged against the real retention. */
  retention?: { hardwareRetentionMs?: number; hardwareEventRows?: number };
};

export type TimelineResult = {
  from: number;
  to: number;
  limit: number;
  events: TimelineEvent[];
  /** Real start events from before `from` for activities still open at the start of the range (or ending after it), so replay can show them. Never listed as range events. */
  boundary: TimelineEvent[];
  /** True when more than `limit` events matched: the earliest `limit` are returned and `truncatedAfter` is the last time shown. */
  truncated: boolean;
  truncatedAfter: number | null;
  sources: SourceStatus[];
};

export const MAX_LIMIT = 5000;
export const MAX_RANGE_MS = 31 * 86_400_000;

/** The read-only slice of node:sqlite this module uses. */
export type ReadDb = { prepare(sql: string): { all(...params: any[]): any[]; get(...params: any[]): any } };
