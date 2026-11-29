import { z } from "zod";
import { matchCatalogue } from "../ai/catalogue.ts";
import { tokensPerSecond, type PerfRecord, type RuntimeSnapshot } from "../ai/contracts.ts";
import { taskKinds } from "./template-contract.ts";

/** null means unknown. Unknown is never treated as zero or as capable. */
const level = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).nullable();

export const providerModel = z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/),
  label: z.string().min(1).max(80),
  contextTokens: z.number().int().min(256).max(10_000_000).nullable(),
  capabilities: z.strictObject(Object.fromEntries(taskKinds.map((k) => [k, level])) as Record<(typeof taskKinds)[number], typeof level>),
  toolCalling: z.boolean().nullable(),
  vision: z.boolean().nullable(),
  /** Manually entered price per million tokens. Never inferred. */
  price: z.strictObject({ inputPerMTokUsd: z.number().min(0).max(10_000), outputPerMTokUsd: z.number().min(0).max(10_000), source: z.literal("manual") }).nullable(),
  /** Memory and size facts for the compatibility estimator. Local models only. */
  arch: z.strictObject({ sizeBytes: z.number().int().min(0), paramsB: z.number().nullable(), quantization: z.string().nullable(), layers: z.number().int().nullable(), kvHeads: z.number().int().nullable(), headDim: z.number().int().nullable(), contextLength: z.number().int().nullable() }).nullable(),
  /** Runtime-reported throughput. Null when nothing was measured. */
  measuredTokensPerSecond: z.number().min(0).nullable(),
});
export type ProviderModel = z.infer<typeof providerModel>;

export const billingKinds = ["local", "subscription_app", "metered_api", "unknown"] as const;
export const providerSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z][a-z0-9-]{1,47}$/),
    label: z.string().min(2).max(80),
    locality: z.enum(["local", "cloud"]),
    vendor: z.string().min(2).max(60),
    auth: z.enum(["none", "private_endpoint", "api_key", "oauth", "subscription_login"]),
    /** How Mission Control may work with it. Only documented official methods exist here. */
    integration: z.enum(["runtime_adapter", "official_api", "official_cli", "openai_compatible", "manual_handover"]),
    billing: z.strictObject({
      kind: z.enum(billingKinds),
      /** A consumer subscription never grants API access or unlimited use. This is not configurable. */
      subscriptionCoversApi: z.literal(false),
      /** Manually entered monthly subscription cost. Never inferred. */
      monthlyUsdManual: z.number().min(0).max(100_000).nullable(),
      /** Spending the owner has approved for metered requests. Zero means none. */
      approvedBudgetUsd: z.number().min(0).max(100_000),
    }),
    status: z.enum(["disabled", "configured", "unreachable", "connected"]),
    /** When availability was last verified (a runtime read or an owner-run check). Null means never. */
    verifiedAt: z.number().int().min(0).nullable(),
    privacy: z.enum(["private_local", "third_party_unreviewed", "third_party_reviewed"]),
    usage: z.strictObject({ source: z.enum(["manual", "measured"]), note: z.string().max(200) }).nullable(),
    models: z.array(providerModel).max(500),
  })
  .superRefine((p, ctx) => {
    const bad = (message: string) => ctx.addIssue({ code: "custom", message });
    if (p.locality === "local" && (p.billing.kind !== "local" || p.privacy !== "private_local")) bad("local providers are local-billed and private");
    if (p.locality === "cloud" && p.billing.kind === "local") bad("a cloud provider cannot be local-billed");
    if (p.billing.kind === "subscription_app" && !["manual_handover", "official_cli"].includes(p.integration)) bad("a subscription is reached only by manual handover or an official CLI, never assumed to have API access");
    if (p.billing.kind === "subscription_app" && p.billing.approvedBudgetUsd !== 0) bad("a subscription has no metered budget");
    if (p.billing.kind === "metered_api" && !["official_api", "openai_compatible"].includes(p.integration)) bad("metered billing needs a documented API");
    if (p.locality === "cloud" && p.privacy === "private_local") bad("a cloud provider is never private-local");
    if (p.locality === "cloud" && p.models.some((m) => m.arch !== null)) bad("only local models carry memory architecture");
  });
export type Provider = z.infer<typeof providerSchema>;

const unknownCaps = Object.fromEntries(taskKinds.map((k) => [k, null])) as ProviderModel["capabilities"];

/**
 * Local providers are discovered from authorised runtime snapshots. No model name or family is
 * hardcoded: whatever the runtime reports becomes an entry. Capabilities come from the catalogue when it
 * matches and stay unknown otherwise.
 */
export function providersFromSnapshots(snapshots: RuntimeSnapshot[], perf: PerfRecord[] = []): Provider[] {
  return snapshots
    .filter((s) => s.status === "reachable")
    .map((s) =>
      providerSchema.parse({
        id: `local-${s.runtime}`,
        label: `Local ${s.kind} (${s.runtime})`,
        locality: "local",
        vendor: s.kind,
        auth: "private_endpoint",
        integration: "runtime_adapter",
        billing: { kind: "local", subscriptionCoversApi: false, monthlyUsdManual: null, approvedBudgetUsd: 0 },
        status: "connected",
        verifiedAt: s.at,
        privacy: "private_local",
        usage: null,
        models: s.models.map((m) => {
          const entry = matchCatalogue(m.name);
          const measured = perf.filter((p) => p.runtime === s.runtime && p.model === m.name).sort((a, b) => b.at - a.at)[0];
          return {
            id: m.name,
            label: m.name,
            contextTokens: m.contextLength ?? entry?.contextMax ?? null,
            capabilities: entry && entry.kind === "chat" ? { ...entry.capabilities } : { ...unknownCaps },
            toolCalling: entry ? entry.tools : null,
            vision: null,
            price: null,
            arch: { sizeBytes: m.sizeBytes, paramsB: m.paramsB, quantization: m.quantization, layers: m.layers ?? entry?.layers ?? null, kvHeads: m.kvHeads ?? entry?.kvHeads ?? null, headDim: m.headDim ?? entry?.headDim ?? null, contextLength: m.contextLength ?? entry?.contextMax ?? null },
            measuredTokensPerSecond: measured ? tokensPerSecond(measured) : null,
          };
        }),
      }),
    );
}

const cloudModel = (id: string, label: string, caps: [number, number, number, number, number, number], ctx: number, price: ProviderModel["price"]): ProviderModel => ({
  id, label, contextTokens: ctx, capabilities: Object.fromEntries(taskKinds.map((k, i) => [k, caps[i]])) as ProviderModel["capabilities"],
  toolCalling: true, vision: false, price, arch: null, measuredTokensPerSecond: null,
});
/**
 * Illustrative cloud providers for demonstrations. Names are generic placeholders, not real products, and
 * every figure is a fixture. They are disabled. Real vendor models, prices and allowances must be entered
 * by the owner from official documentation.
 */
export const cloudFixtures = (): Provider[] => [
  providerSchema.parse({ id: "example-subscription-app", label: "Example subscription assistant (app)", locality: "cloud", vendor: "Example vendor A", auth: "subscription_login", integration: "manual_handover",
    billing: { kind: "subscription_app", subscriptionCoversApi: false, monthlyUsdManual: null, approvedBudgetUsd: 0 }, status: "disabled", verifiedAt: null, privacy: "third_party_unreviewed",
    usage: { source: "manual", note: "Allowance not recorded. Enter it from the vendor's own usage page." },
    models: [cloudModel("example-app-large", "Example large model (app)", [3, 3, 3, 3, 3, 3], 200_000, null)] }),
  providerSchema.parse({ id: "example-cli-agent", label: "Example coding agent (official CLI)", locality: "cloud", vendor: "Example vendor B", auth: "subscription_login", integration: "official_cli",
    billing: { kind: "subscription_app", subscriptionCoversApi: false, monthlyUsdManual: null, approvedBudgetUsd: 0 }, status: "disabled", verifiedAt: null, privacy: "third_party_unreviewed", usage: null,
    models: [cloudModel("example-cli-coder", "Example coding model (CLI)", [3, 3, 2, 2, 2, 3], 200_000, null)] }),
  providerSchema.parse({ id: "example-metered-api", label: "Example metered API", locality: "cloud", vendor: "Example vendor C", auth: "api_key", integration: "official_api",
    billing: { kind: "metered_api", subscriptionCoversApi: false, monthlyUsdManual: null, approvedBudgetUsd: 0 }, status: "disabled", verifiedAt: null, privacy: "third_party_unreviewed", usage: null,
    models: [cloudModel("example-api-large", "Example large API model", [3, 3, 3, 3, 3, 3], 1_000_000, { inputPerMTokUsd: 3, outputPerMTokUsd: 15, source: "manual" })] }),
];
