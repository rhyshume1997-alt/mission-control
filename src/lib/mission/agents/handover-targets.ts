/** Browser-safe list of handover destinations. The builder itself uses Node's crypto and stays server side. */
export const handoverTargets = ["chatgpt", "codex", "claude_code", "gemini", "local_agent"] as const;
export type HandoverTarget = (typeof handoverTargets)[number];
