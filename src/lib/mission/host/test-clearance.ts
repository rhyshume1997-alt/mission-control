/**
 * Test support only. The delegation restriction on Codex, Gemini and Grok has no off switch in production. Tests of the
 * chain mechanics (reviews, plans, budgets, cancellation) need a second tool, so they pass this to the host's existing
 * programmatic `companionClearance` hook, which no setting or environment value can reach. Tests of the restriction
 * itself never use it.
 */
export const liftedForTests = {
  codex: { ok: true as const, basis: "test only" },
  gemini: { ok: true as const, basis: "test only" },
  grok: { ok: true as const, basis: "test only" },
};
