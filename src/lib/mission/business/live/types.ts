import type { z } from "zod";
import type { InterfaceKind } from "../adapters.ts";

/** One documented read request. Credentials are never part of a spec; the host adds the authentication header. */
export type RequestSpec = {
  id: string;
  method: "GET" | "POST";
  url: string;
  /** Non-secret headers only (Accept, API version). */
  headers?: Record<string, string>;
  /** Form body for the documented OAuth token refresh only. */
  form?: Record<string, string>;
  /** JSON body for a commissioned cloud model request (agents v1.5 only). Never combined with `form`. */
  json?: object;
  /** Which host rule applies: a fixed vendor host, an owner-named private-capable host, or an owner-named public site. */
  rule: "vendor" | "owner_service" | "public_site";
  /** For the uptime check: read at most this many bytes and measure timing and the certificate. */
  probe?: boolean;
  /** Read an HTML or text page (up to 512 KB) and return its body, status and a few headers. Redirects are reported, never followed by the client. */
  page?: boolean;
};
export type Result = { ok: true; status: number; json: unknown; ms: number; sslDaysLeft?: number | null } | { ok: false; status: number | null; code: string; ms: number };
export type Results = Record<string, Result>;
export type Row = Record<string, string | number | boolean | null>;
export type Normalized = { rows: Partial<Record<InterfaceKind, Row[]>>; notes: string[] };

export type LiveAdapter = {
  id: string;
  label: string;
  /** Fixed vendor hostnames this adapter may contact. Empty when the owner names the host. */
  hosts: readonly string[];
  /** Secret file content: a single token line, or JSON for OAuth refresh. */
  secret: "token" | "oauth_google" | "oauth_microsoft" | "none";
  /** The least privilege the owner should grant when creating the credential. */
  permissions: readonly string[];
  limits: { requests: number };
  config: z.ZodType<Record<string, unknown>>;
  /** The read scope (from the integration catalogue) a request needs. Requests whose scope the owner has not granted are never made. */
  scopeFor(requestId: string): string;
  plan(config: Record<string, unknown>, now: number): RequestSpec[];
  normalize(config: Record<string, unknown>, results: Results, now: number): Normalized;
};
