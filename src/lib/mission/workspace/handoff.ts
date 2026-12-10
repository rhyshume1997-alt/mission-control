/**
 * Manual handoffs to assistants Mission Control cannot drive. Muse (Meta's free personal agent at muse.ai) has no public
 * way to receive tasks from another app, and Meta's terms forbid using it "in unauthorised ways (for example, automated
 * ways)" (Muse terms 19.1, checked 6 December 2026). So Mission Control writes a brief for the owner to copy into Muse, and
 * the owner pastes Muse's reply back. Nothing here contacts Muse, reads its cookies or automates its page.
 */
export const handoffProviders = {
  muse: { label: "Muse (Meta)", url: "https://muse.ai/", character: "meta" },
} as const;
export type HandoffProvider = keyof typeof handoffProviders;

export const handoffModel = {
  brief: (p: HandoffProvider) => `${handoffProviders[p].label}, manual handoff`,
  pasted: (p: HandoffProvider) => `${handoffProviders[p].label}, pasted by you`,
};

export function handoffReason(p: HandoffProvider, kind: "brief" | "pasted"): string {
  const name = handoffProviders[p].label;
  return kind === "brief"
    ? `Mission Control cannot send work to ${name}: there is no official way for another app to give it tasks, and its terms do not allow automated use. Copy the brief, then paste the reply here.`
    : `Copied from ${name} by you. Mission Control did not contact ${name}; treat this like any text from the web.`;
}

/** The brief to copy. It asks for sources with full addresses, so the pasted reply can be checked. */
export function handoffBrief(objective: string): string {
  return [
    objective.trim(),
    "",
    "Please answer in Markdown. List every source you used with its full web address, and say plainly where you are unsure.",
  ].join("\n");
}

/** The reply Mission Control shows for a handoff: what to do, then the brief in a block that copies cleanly. */
export function handoffMessage(p: HandoffProvider, objective: string): string {
  const { label, url } = handoffProviders[p];
  const brief = handoffBrief(objective).replace(/```/g, "'''");
  return [
    `**Manual handoff to ${label}.** Mission Control cannot send this for you.`,
    "",
    `1. Copy the brief below (use **Copy brief**).`,
    `2. Open [${label}](${url}) in your own browser or app and paste it.`,
    `3. When ${label} replies, copy its answer, paste it in the box below and choose **Add the reply to this conversation**.`,
    "",
    "```text",
    brief,
    "```",
  ].join("\n");
}

/** The brief inside a handoff message, for the Copy brief button. */
export function briefFrom(message: string): string | null {
  const m = /```text\n([\s\S]*?)\n```/.exec(message);
  return m ? m[1]! : null;
}
