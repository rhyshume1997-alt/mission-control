import { estimate, type Estimate, type MemoryEvidence } from "../ai/estimator.ts";
import type { LoadedModel } from "../ai/contracts.ts";
import { admit, modes, type ModeId, type Workload } from "./modes.ts";
import type { Provider, ProviderModel } from "./providers.ts";
import type { CapabilityKind } from "./template-contract.ts";

export type RouteTask = {
  id: string;
  kind: CapabilityKind;
  /** 1 routine, 2 substantial, 3 demanding. A model must have at least this capability level. */
  complexity: 1 | 2 | 3;
  contextTokens: number;
  needs: { toolCalling: boolean; vision: boolean };
  privacy: "local_only" | "any_approved";
  latency: "interactive" | "batch";
  estimatedTokens: { input: number; output: number };
  mode: ModeId;
  workload: Workload;
};
export type RouteContext = {
  providers: Provider[];
  memory: MemoryEvidence | null;
  loaded: LoadedModel[];
  runningLocal: number;
  hour: number;
  /** Current time. Evidence age is judged against this, never against the evidence itself. */
  now: number;
  /** Optional inputs for the local energy and hardware cost estimate. Power is measured, prices are manual. */
  localCost?: { gpuWatts: number | null; ratePerKwhUsd: number | null; hardwareUsdPerHour: number | null };
};

/** Availability and hardware evidence older than this is not trusted for an automatic start. */
export const availabilityFreshMs = 600_000;
export const hardwareFreshMs = 120_000;
export type Candidate = {
  providerId: string;
  modelId: string;
  locality: "local" | "cloud";
  route: "run_local" | "run_api" | "manual_handover";
  score: number;
  level: number;
  /** True when running this would cost money per request. */
  chargeable: boolean;
  /** An estimate from manually entered prices, or null when the price is unknown. Never zero-filled. */
  estimatedCostUsd: number | null;
  /** Approvals still required before this could start. */
  requiresApproval: string[];
  /** True only when it could start now without any further approval. Recommending never starts it. */
  startable: boolean;
  fit: Estimate["verdict"] | null;
  /** Material evidence that is missing or untrusted. Any entry makes the candidate non-startable. */
  blockers: string[];
  /** Cost split. A cloud charge is money billed. Local electricity and hardware are not billed and not free. */
  cost: { apiChargeUsd: number | null; electricityUsd: number | null; hardwareUsd: number | null; energyKwh: number | null; basis: string };
  reasons: string[];
};
export type Rejection = { providerId: string; modelId: string; reason: string };
export type RouteResult = {
  /** A recommendation is advice. Nothing is started. */
  startsWork: false;
  recommended: Candidate | null;
  alternatives: Candidate[];
  rejected: Rejection[];
  missing: string[];
};

const fitPoints = { fits_gpu: 25, tight: 12, fits_after_unload: 14, partial_offload: 4, does_not_fit: 0, unknown: -8 } as const;

export function routeTask(task: RouteTask, ctx: RouteContext): RouteResult {
  const candidates: Candidate[] = [];
  const rejected: Rejection[] = [];
  const missing: string[] = [];
  const mode = modes[task.mode];
  if (!ctx.memory) missing.push("Dedicated VRAM: no current hardware observation, so local fit is unknown.");
  else if (ctx.now - ctx.memory.at > hardwareFreshMs) missing.push("Hardware evidence is stale, so local fit is treated as unknown.");

  for (const provider of ctx.providers) {
    for (const model of provider.models) {
      const reject = (reason: string) => rejected.push({ providerId: provider.id, modelId: model.id, reason });
      const level = model.capabilities[task.kind];
      if (provider.locality === "cloud" && task.privacy === "local_only") { reject("Task is local-only and this is a cloud provider."); continue; }
      if (provider.locality === "cloud" && !mode.allowCloudEscalation) { reject(`${mode.label} mode does not allow cloud escalation.`); continue; }
      if (level === null) { reject(`Capability for ${task.kind} is unknown, so it cannot be recommended.`); continue; }
      if (level < task.complexity) { reject(`Capability level ${level} for ${task.kind} is below the required ${task.complexity}.`); continue; }
      if (task.needs.toolCalling && model.toolCalling !== true) { reject(model.toolCalling === false ? "No tool calling." : "Tool calling is unverified."); continue; }
      if (task.needs.vision && model.vision !== true) { reject(model.vision === false ? "No vision support." : "Vision support is unverified."); continue; }
      if (model.contextTokens !== null && task.contextTokens > model.contextTokens) { reject(`Context limit ${model.contextTokens} is below the required ${task.contextTokens}.`); continue; }

      const reasons: string[] = [`Capability for ${task.kind}: level ${level} against a required ${task.complexity}.`];
      const requiresApproval: string[] = [];
      let score = level * 10;
      let fit: Estimate["verdict"] | null = null;
      let route: Candidate["route"] = "run_local";
      let chargeable = false;
      let cost: number | null = 0;

      if (provider.locality === "local") {
        const admission = admit(task.mode, task.workload, { vramTotal: ctx.memory?.vramTotal ?? null, vramUsed: ctx.memory?.vramUsed ?? null, runningLocal: ctx.runningLocal, hour: ctx.hour });
        if (!admission.allowed) { reject(admission.reasons.join(" ")); continue; }
        if (model.arch) {
          const trusted = ctx.memory && ctx.now - ctx.memory.at <= hardwareFreshMs && ctx.memory.at <= ctx.now + 60_000 ? ctx.memory : null;
          const est = estimate({ model: { name: model.id, sizeBytes: model.arch.sizeBytes, paramsB: model.arch.paramsB, quantization: model.arch.quantization, layers: model.arch.layers, kvHeads: model.arch.kvHeads, headDim: model.arch.headDim, contextLength: model.arch.contextLength }, contextTokens: task.contextTokens, memory: trusted, loaded: ctx.loaded });
          fit = est.verdict;
          if (est.verdict === "does_not_fit") { reject("Estimated not to fit in the memory currently available."); continue; }
          score += fitPoints[est.verdict];
          reasons.push(`Fit: ${est.verdict.replaceAll("_", " ")} (estimate).`);
        }
        score += task.complexity <= 2 ? 30 : 10;
        reasons.push(task.complexity <= 2 ? "Routine work defaults to local inference." : "Demanding work: local is preferred only if capable.");
        if (task.latency === "interactive" && ctx.loaded.some((m) => m.name === model.id)) { score += 8; reasons.push("Already loaded."); }
        if (model.measuredTokensPerSecond !== null) { score += Math.min(8, model.measuredTokensPerSecond / 10); reasons.push(`Measured ${model.measuredTokensPerSecond.toFixed(1)} tokens per second.`); }
      } else if (provider.billing.kind === "metered_api") {
        route = "run_api";
        chargeable = true;
        cost = model.price ? (task.estimatedTokens.input / 1e6) * model.price.inputPerMTokUsd + (task.estimatedTokens.output / 1e6) * model.price.outputPerMTokUsd : null;
        if (cost === null) { requiresApproval.push("enter_price"); reasons.push("Price is not recorded, so the cost cannot be estimated."); }
        else if (provider.billing.approvedBudgetUsd < cost || provider.billing.approvedBudgetUsd === 0) { requiresApproval.push("approve_budget"); reasons.push(`Estimated cost $${cost.toFixed(4)} exceeds the approved budget of $${provider.billing.approvedBudgetUsd.toFixed(2)}.`); }
        else reasons.push(`Estimated cost $${cost.toFixed(4)} is within the approved budget.`);
        score -= cost === null ? 20 : Math.min(20, cost * 10);
        reasons.push("Escalation: local models do not meet this requirement or were not preferred.");
      } else {
        route = "manual_handover";
        cost = null;
        reasons.push("Subscription access: reached by a manual handover or an official CLI. No metered cost is recorded and the remaining allowance is not known.");
        score -= 15;
      }
      const blockers: string[] = [];
      if (provider.status === "disabled") requiresApproval.push("commission_provider");
      else if (provider.status === "unreachable") blockers.push("provider_unreachable");
      else if (provider.status === "configured") blockers.push("provider_not_connected");
      else if (provider.verifiedAt === null || ctx.now - provider.verifiedAt > availabilityFreshMs || provider.verifiedAt > ctx.now + 60_000) blockers.push("provider_availability_unverified");
      if (model.contextTokens === null) blockers.push("context_capacity_unknown");
      if (provider.locality === "local") {
        if (fit === null || fit === "unknown") blockers.push("model_fit_unknown");
        if (!ctx.memory) blockers.push("hardware_evidence_missing");
        else if (ctx.now - ctx.memory.at > hardwareFreshMs || ctx.memory.at > ctx.now + 60_000) blockers.push("hardware_evidence_stale");
      }
      if (provider.privacy === "third_party_unreviewed" && provider.locality === "cloud") { requiresApproval.push("review_data_privacy"); reasons.push("Data privacy for this provider has not been reviewed."); }
      for (const b of blockers) reasons.push(`Blocked: ${b.replaceAll("_", " ")}.`);
      // Local inference carries no API charge, but electricity and hardware wear are real and are kept apart.
      let kwh: number | null = null, electricity: number | null = null, hardware: number | null = null, basis = "Cloud charge from the manually entered price and the task's token estimate.";
      if (provider.locality === "local") {
        const lc = ctx.localCost;
        const seconds = model.measuredTokensPerSecond ? task.estimatedTokens.output / model.measuredTokensPerSecond : null;
        kwh = lc?.gpuWatts != null && seconds !== null ? (lc.gpuWatts * seconds) / 3.6e6 : null;
        electricity = kwh !== null && lc?.ratePerKwhUsd != null ? kwh * lc.ratePerKwhUsd : null;
        hardware = seconds !== null && lc?.hardwareUsdPerHour != null ? (seconds / 3600) * lc.hardwareUsdPerHour : null;
        basis = "No API charge. Electricity is estimated from measured power, measured speed and a manual rate, and is null when any input is missing. Hardware wear uses a manual hourly figure and is null when none is entered. Neither is billed and neither is assumed to be zero.";
      }
      candidates.push({
        providerId: provider.id, modelId: model.id, locality: provider.locality, route, score: Math.round(score * 10) / 10, level, chargeable,
        estimatedCostUsd: cost, requiresApproval: [...new Set(requiresApproval)],
        startable: requiresApproval.length === 0 && blockers.length === 0 && route !== "manual_handover",
        fit, blockers, cost: { apiChargeUsd: provider.locality === "local" ? 0 : cost, electricityUsd: electricity, hardwareUsd: hardware, energyKwh: kwh, basis }, reasons,
      });
    }
  }
  candidates.sort((a, b) => Number(b.startable) - Number(a.startable) || b.score - a.score || a.modelId.localeCompare(b.modelId));
  return { startsWork: false, recommended: candidates[0] ?? null, alternatives: candidates.slice(1), rejected, missing };
}

export type Override = { selected: Candidate; blocked: boolean; blockers: string[]; warnings: string[]; audit: { by: string; chose: string; recommended: string | null } };
/**
 * The owner can choose any candidate. An override never waives an approval: a chargeable choice without an
 * approved budget stays blocked, and the blockers say what is needed.
 */
export function overrideRoute(result: RouteResult, providerId: string, modelId: string, by: string): Override | null {
  const all = [...(result.recommended ? [result.recommended] : []), ...result.alternatives];
  const chosen = all.find((c) => c.providerId === providerId && c.modelId === modelId);
  if (!chosen) return null;
  const blockers = [...chosen.blockers.map((b) => `Missing or untrusted evidence: ${b.replaceAll("_", " ")}.`), ...chosen.requiresApproval.map((a) => ({ approve_budget: "An approved budget covering the estimated cost is required.", enter_price: "A price must be recorded.", commission_provider: "The provider has not been commissioned.", review_data_privacy: "The provider's data privacy has not been reviewed." } as Record<string, string>)[a] ?? a)];
  const warnings: string[] = [];
  if (result.recommended && chosen !== result.recommended) warnings.push(`This differs from the recommendation (${result.recommended.providerId}/${result.recommended.modelId}).`);
  if (chosen.route === "manual_handover") warnings.push("This is a manual handover. Nothing runs automatically.");
  return { selected: chosen, blocked: blockers.length > 0 || chosen.route === "manual_handover", blockers, warnings, audit: { by, chose: `${providerId}/${modelId}`, recommended: result.recommended ? `${result.recommended.providerId}/${result.recommended.modelId}` : null } };
}
export type { ProviderModel };

export type Revalidation = { authorised: boolean; reasons: string[]; candidate: Candidate | null };
/**
 * A recommendation is never an authorisation. Immediately before dispatch the route is recomputed from
 * current evidence, and the chosen provider and model must still be a startable candidate. Anything that
 * went stale, became unavailable, lost its budget or changed mode since the recommendation fails closed.
 */
export function revalidateRoute(task: RouteTask, chosen: { providerId: string; modelId: string }, ctx: RouteContext): Revalidation {
  const result = routeTask(task, ctx);
  const all = [...(result.recommended ? [result.recommended] : []), ...result.alternatives];
  const hit = all.find((c) => c.providerId === chosen.providerId && c.modelId === chosen.modelId) ?? null;
  if (!hit) {
    const why = result.rejected.find((r) => r.providerId === chosen.providerId && r.modelId === chosen.modelId)?.reason ?? "No longer a candidate.";
    return { authorised: false, reasons: [why], candidate: null };
  }
  const reasons = [...hit.blockers.map((b) => b.replaceAll("_", " ")), ...hit.requiresApproval.map((a) => `approval needed: ${a.replaceAll("_", " ")}`), ...(hit.route === "manual_handover" ? ["manual handover only"] : [])];
  return { authorised: hit.startable, reasons, candidate: hit };
}
