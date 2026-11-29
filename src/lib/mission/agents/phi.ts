/**
 * Deterministic screen that keeps personal health information out of general-purpose agent workflows.
 *
 * This is a heuristic with real limits: it recognises common health vocabulary and identifiers, not every
 * way health information can be expressed. It is a second control. The primary control is structural: RDH
 * templates are given no tool that supplies health data, and client data is restricted to local providers.
 * A match blocks the input. A non-match is never proof that text is free of health information.
 */
const terms = [
  "diagnos", "medical", "medication", "prescri", "injur", "surgery", "operation", "pregnan", "postnatal", "menopaus",
  "blood pressure", "blood sugar", "cholesterol", "diabet", "heart condition", "asthma", "allerg", "disorder", "eating disorder",
  "anorex", "bulimi", "depress", "anxiety", "mental health", "therap", "chronic", "disabilit", "cancer", "arthritis", "hormone",
  "thyroid", "pcos", "gp said", "doctor said", "physio", "illness", "condition", "symptom", "pain", "medicat", "health condition",
];
export type PhiScreen = { blocked: boolean; matches: string[] };

export function screenForHealthInformation(text: string): PhiScreen {
  const lower = String(text).toLowerCase().slice(0, 200_000);
  const found = terms.filter((term) => lower.includes(term));
  // NHS numbers are ten digits, usually grouped 3-3-4.
  if (/\b\d{3}[ -]?\d{3}[ -]?\d{4}\b/.test(lower) && /nhs|patient|health/.test(lower)) found.push("health identifier");
  return { blocked: found.length > 0, matches: [...new Set(found)].slice(0, 10) };
}
