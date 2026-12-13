/**
 * Maps the energy view onto the illustrative digital twin. Pure: no browser, no three.js, so the 3D scene and the 2D
 * fallback share these semantics and the rules are testable.
 *
 * It reads ONLY the already-protected figures in the view (stale, withheld and per-sensor freshness checks, and the battery
 * sign convention, are applied upstream in view.ts) and never recomputes a flow from raw readings. So it cannot bring back
 * a flow that was corrected before: a reading that is unavailable gives a grey "Not measured" link, never a drawn flow.
 *
 * Data categories, each shown distinctly:
 *  measured     a sensor reading with its own observation time
 *  derived      arithmetic on identified measurements, no assumption
 *  estimated    needs stated assumptions and a method
 *  unmeasured   unknown: nothing is shown as a value
 *  illustrative a labelled simulation (a battery that is not installed, the model of the house itself)
 *
 * Flow lines animate ONLY for measured flows. An unmeasured flow is grey and says "Not measured". A source that is not
 * connected (no solar, no battery installed) loses its link altogether.
 */
import type { Figure } from "./types.ts";
import type { EnergyView } from "./view.ts";

export const TWIN_TITLE = "Illustrative model, not your actual house layout";
export type TwinCategory = "measured" | "derived" | "estimated" | "unmeasured" | "illustrative";
export const CATEGORY_TEXT: Record<TwinCategory, string> = { measured: "Measured", derived: "Derived", estimated: "Estimated", unmeasured: "Not measured", illustrative: "Illustrative" };

export type TwinComponentId = "solar" | "meter" | "house" | "ev_charger" | "ev" | "server" | "workstation" | "router" | "battery";
export type TwinComponent = {
  id: TwinComponentId; name: string; category: TwinCategory;
  watts: number | null; observedAt: number | null;
  /** Plain words: the reason there is no value, or what the value is. */
  detail: string; method: string | null; assumptions: string[];
};
export type TwinLinkState = "flowing" | "idle" | "not_measured" | "disconnected";
export type TwinLink = {
  id: string; from: TwinComponentId; to: TwinComponentId; state: TwinLinkState;
  /** True only for a measured, non-zero flow. */
  animate: boolean; watts: number | null; category: TwinCategory;
  /** Grey with a label when not measured; absent when disconnected. */
  caption: string;
};
export type TwinState = { title: string; fixture: boolean; components: TwinComponent[]; links: TwinLink[] };

const categoryOf = (f: Figure): TwinCategory => !f.available ? "unmeasured" : f.label === "measured" ? "measured" : f.label === "derived" ? "derived" : f.label === "scenario" ? "illustrative" : "estimated";

/** One link between two components, from the figure of the component it measures. */
function link(id: string, from: TwinComponentId, to: TwinComponentId, f: Figure | null, what: string): TwinLink {
  if (!f || !f.available) return { id, from, to, state: "not_measured", animate: false, watts: null, category: "unmeasured", caption: `${what}: Not measured` };
  const cat = categoryOf(f);
  if (f.value === 0) return { id, from, to, state: "idle", animate: false, watts: 0, category: cat, caption: `${what}: 0 W` };
  // Only a measured flow animates; a derived or estimated one is drawn still.
  return { id, from, to, state: "flowing", animate: cat === "measured", watts: Math.abs(f.value), category: cat, caption: `${what}: ${Math.abs(f.value)} W${cat === "measured" ? "" : ` (${CATEGORY_TEXT[cat].toLowerCase()})`}` };
}

export function twinFromView(v: EnergyView): TwinState {
  function component(id: TwinComponentId, name: string, f: Figure | null, extra: { illustrative?: string; noReading?: string } = {}): TwinComponent {
    if (extra.illustrative) return { id, name, category: "illustrative", watts: null, observedAt: null, detail: extra.illustrative, method: null, assumptions: [] };
    if (!f) return { id, name, category: "unmeasured", watts: null, observedAt: null, detail: extra.noReading ?? "No power reading is configured for this.", method: null, assumptions: [] };
    if (!f.available) return { id, name, category: "unmeasured", watts: null, observedAt: null, detail: f.reason, method: f.method, assumptions: f.assumptions };
    return { id, name, category: categoryOf(f), watts: f.value, observedAt: f.asOf, detail: f.label === "measured" ? (v.demo ? "Invented demonstration reading." : "Reading from your sensor.") : f.method, method: f.method, assumptions: f.assumptions };
  }

  const node = (id: string) => v.nodes.find((n) => n.id === id);
  const solar = node("solar"), grid = node("grid"), house = node("house"), ev = node("ev"), battery = node("battery");
  const wall = v.wall;
  const noSolar = solar?.note === "No solar configured.";
  const noBattery = battery?.futureBattery === true;
  const components: TwinComponent[] = [
    noSolar ? component("solar", "Solar panels", null, { illustrative: "No solar is configured, so the panels are drawn only as part of the model." }) : component("solar", "Solar panels", solar?.watts ?? null),
    component("meter", "Meter and grid connection", grid?.watts ?? null),
    component("house", "House (total use)", house?.watts ?? null),
    component("ev_charger", "EV charger", ev?.watts ?? null),
    component("ev", "Electric car (generic)", null, { illustrative: "A generic car for the model. Its battery level is not read." }),
    component("server", "Server", wall?.server ?? null, { noReading: "No wall meter is mapped to the server." }),
    component("workstation", "Workstation", wall?.workstation ?? null, { noReading: "No wall meter is mapped to the workstation." }),
    component("router", "Router", null, { noReading: "The router has no power reading. It is part of the model only." }),
    noBattery ? component("battery", "Battery slot", null, { illustrative: "No battery is installed. This is only a place where one could go." }) : component("battery", "Battery", battery?.watts ?? null),
  ];
  const links: TwinLink[] = [];
  if (!noSolar) links.push(link("solar-house", "solar", "house", solar?.watts ?? null, "Solar to house"));
  // Grid: positive is importing (meter to house), negative is exporting (house to meter).
  const g = grid?.watts;
  if (g && g.available && g.value < 0) links.push({ ...link("house-grid", "house", "meter", { ...g, value: -g.value }, "Export to grid"), id: "house-grid" });
  else links.push({ ...link("grid-house", "meter", "house", g ?? null, g && g.available && g.value === 0 ? "Grid" : "Grid import"), id: "grid-house" });
  links.push(link("house-ev", "house", "ev_charger", ev?.watts ?? null, "EV charging"));
  links.push(link("house-server", "house", "server", wall?.server ?? null, "Server"));
  links.push(link("house-workstation", "house", "workstation", wall?.workstation ?? null, "Workstation"));
  if (!noBattery) {
    const b = battery?.watts;
    // Battery power: positive is discharging into the house, negative is charging (the sign convention set in view.ts).
    if (b && b.available && b.value < 0) links.push(link("house-battery", "house", "battery", { ...b, value: -b.value }, "Battery charging"));
    else links.push(link("battery-house", "battery", "house", b ?? null, b && b.available && b.value === 0 ? "Battery" : "Battery discharging"));
  }
  return { title: TWIN_TITLE, fixture: v.demo, components, links };
}
