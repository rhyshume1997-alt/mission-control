// Mineral and sea colours, cloud opacity, liquid fraction, banding, ring tilt,
// number of radial arms and the module at each tip. Claude keeps the original maps.
type Module = "crown" | "vault" | "forge" | "spire" | "radar" | "dome" | "sail";
type Design = readonly [number, number, number, number, number, number, number, Module];
// prettier-ignore
const designs: Record<string, Design> = {
  ozo: [0x324267, 0xefb35a, 0.64, 0.45, 0.12, 0.29, 6, "crown"], // Crown of command
  chatgpt: [0x46b986, 0x0a665e, 0.65, 1, 0, -0.38, 4, "vault"], // Emerald library
  codex: [0xb6c2bb, 0x568e82, 0.04, 0.16, 0, 0, 3, "forge"], // Titanium foundry
  gemini: [0x6972ed, 0xcc90ef, 0.55, 0.66, 0.53, 0.56, 2, "spire"], // Twin crystal spires
  grok: [0x767984, 0x373846, 0.12, 0.22, 0, 0, 3, "radar"], // Graphite observatory
  qwen: [0x834ed5, 0x295ccc, 0.37, 0.83, 0.34, -0.68, 8, "forge"], // Indigo compute torus
  meta: [0x89d6f2, 0x0754ba, 0.87, 1, 0.05, 0, 5, "dome"], // Pelagic observatory
  sys: [0x485667, 0xa7462b, 0.22, 0.4, 0.32, 0.19, 6, "radar"], // Armoured radar perimeter
  machine: [0x4d687c, 0x41bde3, 0.19, 0.6, 0, 0, 4, "forge"], // Steel radiator stacks
  workstation: [0x27446f, 0x97d8ff, 0.34, 0.38, 0.51, 0, 4, "sail"], // Cobalt solar cruciform
  cloud: [0xb2c6de, 0x829dd1, 1.5, 0.9, 0.43, -0.22, 3, "dome"], // Pearl cloud banks
  network: [0x307672, 0x0e484e, 0.28, 0.98, 0.17, 0.46, 5, "radar"], // Jade relay lattice
  energy: [0xe9a534, 0xfce088, 0.31, 0.56, 0.33, 0, 9, "sail"], // Helios solar fan
  home: [0xd48753, 0x285e72, 0.69, 0.91, 0, 0, 4, "dome"], // Copper habitat gardens
  automation: [0xc84631, 0xf98a5f, 0.25, 0.28, 0.24, -0.49, 10, "vault"], // Vermilion gearworks
  media: [0x784186, 0xa078e0, 0.52, 0.9, 0.4, 0, 2, "sail"], // Amethyst theatre
  security: [0x3d5d7d, 0x162b57, 0.51, 0.8, 0, 0.67, 3, "crown"], // Polar watch
  knowledge: [0xdbbb89, 0x887258, 0.2, 0.48, 0, 0, 6, "vault"], // Ivory archive stacks
  notifications: [0x8063a1, 0xffbe56, 0.33, 0.67, 0.32, 0, 5, "spire"], // Amber beacon
  business: [0x37786c, 0x95bc9a, 0.42, 0.94, 0, -0.31, 5, "vault"], // Gilded exchange
  project: [0x737984, 0x55526c, 0.06, 0.1, 0, 0, 2, "forge"], // Basalt assembly yard
  service: [0x6487a6, 0xbdeafe, 0.12, 0.32, 0.12, 0, 4, "spire"], // Ice relay pylons
  worker: [0x756d67, 0x769da1, 0.1, 0.1, 0, 0, 5, "forge"], // Nickel fabrication dock
  electricity: [0xe8a447, 0x98b1ee, 0.3, 0.34, 0.4, 0.57, 6, "spire"], // Amber induction halo
  battery: [0x894920, 0xf3ad55, 0.09, 0.26, 0.1, 0, 5, "sail"], // Solar storage petals
  habitat: [0x3f856e, 0x629cb1, 0.75, 0.92, 0, 0, 6, "dome"], // Garden terraces
  sunshine: [0xd87b47, 0xf5bd85, 0.64, 0.3, 0.5, 0, 4, "radar"], // Honeycomb transmitter
  maritime: [0x267778, 0x23568f, 0.87, 0.84, 0.17, 0, 5, "sail"], // Maritime trade platform
  highland: [0xc89051, 0x7c5347, 0.32, 0.3, 0, 0.52, 3, "dome"], // Highland exchange domes
  ice: [0xced8f1, 0x4466ad, 0.34, 0.74, 0.2, -0.24, 3, "radar"], // Glacial research dock
};

const moons: Record<string, string> = {
  "service:electricity": "electricity",
  "service:solar-battery": "battery",
  "service:home-assistant": "habitat",
  "service:sunshine": "sunshine",
};
export function designFor(id: string, style: string) {
  const family =
    id === "system:workstation"
      ? "workstation"
      : id.startsWith("service:worker:")
        ? "worker"
        : (moons[id] ?? (id.startsWith("service:") ? "service" : style));
  // A stable local variation for each project, workspace or child service.
  let seed = 0;
  for (const c of id) seed = (Math.imul(seed, 31) + c.charCodeAt(0)) >>> 0;
  const key =
    family === "business"
      ? ["maritime", "highland", "business"][(seed >>> 2) % 3]!
      : family === "project" && seed % 2
        ? "ice"
        : family;
  const design = designs[key] ?? designs[family];
  if (!design) return null;
  const [land, water, haze, ocean, belts, tilt, arms, module] = design;
  const variant = ["worker", "service", "project", "business"].includes(family);
  return {
    land,
    water,
    haze,
    ocean,
    belts,
    tilt,
    module,
    arms: arms + (variant ? seed % 3 : 0),
    hue: variant ? (seed % 100) / 170 - 0.27 : 0,
    angle: ((seed % 360) * Math.PI) / 180,
  };
}
export type DesignSpec = NonNullable<ReturnType<typeof designFor>>;
