/**
 * The art direction for the Universe, as plain data shared by the 3D scene and the 2D map. No three.js here, so the
 * pure model and its tests can read it. The same palette is written out for Blender in art/universe/blender/art_direction.py
 * and a test keeps the two in step. Colours are 0xRRGGBB.
 */
export type LandmarkShape = "workshop" | "prism" | "tower" | "spire" | "dome" | "block" | "pylon" | "dish" | "crystal";
export type WorldStyle = {
  id: string;
  /** What the world is meant to feel like, in a line. */
  mood: string;
  base: number;
  accent: number;
  glow: number;
  /** A ring colour, or null for no ring. */
  ring: number | null;
  landmarks: LandmarkShape[];
  /** 0 is smooth, 1 is rugged. */
  roughness: number;
  /** How many landmark buildings sit on the surface. */
  landmarkCount: number;
};

const s = (v: WorldStyle) => v;
export const WORLD_STYLES: Record<string, WorldStyle> = {
  ozo: s({ id: "ozo", mood: "A central, illuminated command station.", base: 0x1f2a44, accent: 0xffd479, glow: 0xffe2a8, ring: 0xffd479, landmarks: ["pylon", "dome"], roughness: 0.05, landmarkCount: 10 }),
  claude: s({ id: "claude", mood: "Warm amber and terracotta engineering world with workshops.", base: 0xc4693d, accent: 0xf2b05e, glow: 0xffa860, ring: null, landmarks: ["workshop", "tower"], roughness: 0.45, landmarkCount: 26 }),
  chatgpt: s({ id: "chatgpt", mood: "Emerald and white geometric library world.", base: 0x1c8f6b, accent: 0xf2f7f4, glow: 0x5cf0b8, ring: 0xdff7ec, landmarks: ["prism", "block"], roughness: 0.2, landmarkCount: 24 }),
  codex: s({ id: "codex", mood: "ChatGPT's engineering moon, pale metal and green lamps.", base: 0x8aa59a, accent: 0x38d49a, glow: 0x7af0c4, ring: null, landmarks: ["block", "pylon"], roughness: 0.55, landmarkCount: 8 }),
  gemini: s({ id: "gemini", mood: "Iridescent blue and violet world.", base: 0x4a63e8, accent: 0xb48cff, glow: 0x8fb4ff, ring: 0xb48cff, landmarks: ["crystal", "spire"], roughness: 0.35, landmarkCount: 22 }),
  grok: s({ id: "grok", mood: "Dark metallic monochrome with comms towers.", base: 0x2b2f36, accent: 0xc9ced6, glow: 0x9aa3b0, ring: null, landmarks: ["tower", "dish"], roughness: 0.5, landmarkCount: 22 }),
  qwen: s({ id: "qwen", mood: "Purple and electric blue; local compute.", base: 0x5a2fbf, accent: 0x2ec8ff, glow: 0x6fa8ff, ring: 0x2ec8ff, landmarks: ["block", "pylon"], roughness: 0.3, landmarkCount: 22 }),
  meta: s({ id: "meta", mood: "A clear blue world.", base: 0x2f7fe0, accent: 0xcfe6ff, glow: 0x7fc0ff, ring: null, landmarks: ["dome", "spire"], roughness: 0.3, landmarkCount: 16 }),
  sys: s({ id: "sys", mood: "A fortified orbital security station with radar.", base: 0x39424d, accent: 0xff6a4a, glow: 0xff8a6a, ring: 0x6c7b8a, landmarks: ["dish", "block"], roughness: 0.2, landmarkCount: 10 }),
  machine: s({ id: "machine", mood: "A compute world of cool steel and cyan lights.", base: 0x3b4a5c, accent: 0x5fd6ff, glow: 0x7fe0ff, ring: null, landmarks: ["block", "pylon"], roughness: 0.3, landmarkCount: 14 }),
  cloud: s({ id: "cloud", mood: "A soft private cloud.", base: 0x7d94b8, accent: 0xe6efff, glow: 0xbcd2ff, ring: 0xe6efff, landmarks: ["dome"], roughness: 0.15, landmarkCount: 8 }),
  network: s({ id: "network", mood: "A lattice of relays.", base: 0x2a5a66, accent: 0x6af0d0, glow: 0x6af0d0, ring: 0x6af0d0, landmarks: ["pylon", "dish"], roughness: 0.25, landmarkCount: 14 }),
  energy: s({ id: "energy", mood: "A sunlit world of solar fields.", base: 0xd8b13a, accent: 0xfff2a8, glow: 0xffe27a, ring: null, landmarks: ["block", "pylon"], roughness: 0.2, landmarkCount: 16 }),
  home: s({ id: "home", mood: "A cosy world of small lit houses.", base: 0xb8774f, accent: 0xffd9a0, glow: 0xffc27a, ring: null, landmarks: ["workshop", "dome"], roughness: 0.3, landmarkCount: 16 }),
  automation: s({ id: "automation", mood: "Interlocking gears and conveyors.", base: 0xd9533f, accent: 0xffb199, glow: 0xff8a6e, ring: 0xffb199, landmarks: ["block", "pylon"], roughness: 0.35, landmarkCount: 16 }),
  media: s({ id: "media", mood: "A screening world with a violet glow.", base: 0x5a3a7a, accent: 0xe4b8ff, glow: 0xc58cff, ring: null, landmarks: ["dome", "spire"], roughness: 0.25, landmarkCount: 10 }),
  security: s({ id: "security", mood: "A watchful, steel-blue world.", base: 0x2d4a6a, accent: 0xff6a4a, glow: 0x7fb0ff, ring: 0x6c7b8a, landmarks: ["dish", "tower"], roughness: 0.3, landmarkCount: 12 }),
  knowledge: s({ id: "knowledge", mood: "An archive of pale stacks.", base: 0xcdbf9a, accent: 0xfff6dc, glow: 0xffefb8, ring: null, landmarks: ["prism", "block"], roughness: 0.2, landmarkCount: 14 }),
  notifications: s({ id: "notifications", mood: "A small beacon world.", base: 0x7a6a9a, accent: 0xffe08a, glow: 0xffe08a, ring: null, landmarks: ["spire"], roughness: 0.2, landmarkCount: 8 }),
  business: s({ id: "business", mood: "A quiet business world in its own colour.", base: 0x3a6f6a, accent: 0xe8d5a0, glow: 0x9fe0d0, ring: 0xe8d5a0, landmarks: ["block", "dome"], roughness: 0.2, landmarkCount: 12 }),
  project: s({ id: "project", mood: "A small workshop rock.", base: 0x6b6f7a, accent: 0xd8dce6, glow: 0xaab4c8, ring: null, landmarks: ["block"], roughness: 0.4, landmarkCount: 5 }),
  service: s({ id: "service", mood: "A small service rock.", base: 0x55606f, accent: 0xaee0ff, glow: 0x8fc8ff, ring: null, landmarks: ["pylon"], roughness: 0.35, landmarkCount: 4 }),
  planned: s({ id: "planned", mood: "A faint outline: planned, not set up.", base: 0x39414f, accent: 0x6b7686, glow: 0x6b7686, ring: null, landmarks: [], roughness: 0.1, landmarkCount: 0 }),
};
export const styleFor = (id: string): WorldStyle => WORLD_STYLES[id] ?? WORLD_STYLES.service!;

/** The five integration states as scene colours. Never the only signal: the panel and labels always say it in words too. */
export const STATE_COLOURS = { not_configured: 0x7a8494, unverified: 0xe0a93a, connected: 0x4fa8ff, operational: 0x46d08a, degraded: 0xff5d5d } as const;
export const STATE_HEX: Record<keyof typeof STATE_COLOURS, string> = Object.fromEntries(Object.entries(STATE_COLOURS).map(([k, v]) => [k, `#${v.toString(16).padStart(6, "0")}`])) as Record<keyof typeof STATE_COLOURS, string>;

export const BACKDROP = { space: 0x05070f, nebulaA: 0x3a2a7a, nebulaB: 0x0f4a6a, key: 0xfff0d8, rim: 0x7fb0ff };
export const hex = (n: number) => `#${n.toString(16).padStart(6, "0")}`;

/** Spacecraft colours, mirrored in art/universe/blender/art_direction.py (SHIPS); a test keeps the two in step. */
export type ShipStyle = { label: string; home: string; hull: number; trim: number; accent: number; dark: number; glow: number; scale: number };
export const SHIP_STYLES: Record<string, ShipStyle> = {
  ozo: { label: "Ozo", home: "agent:ozo", hull: 0x2a52c8, trim: 0xf4f7fc, accent: 0xffd479, dark: 0x1a2238, glow: 0xffe2a8, scale: 1.0 },
  claude: { label: "Claude", home: "agent:claude", hull: 0xc4693d, trim: 0xf1e3c8, accent: 0xf2b05e, dark: 0x3a2a22, glow: 0xffa860, scale: 1.1 },
  chatgpt: { label: "ChatGPT", home: "agent:chatgpt", hull: 0x1c8f6b, trim: 0xf2f7f4, accent: 0x5cf0b8, dark: 0x2a2f33, glow: 0x5cf0b8, scale: 1.0 },
  codex: { label: "Codex", home: "moon:codex", hull: 0x8aa59a, trim: 0xe6eeea, accent: 0x38d49a, dark: 0x2a2f33, glow: 0x7af0c4, scale: 0.7 },
  gemini: { label: "Gemini", home: "agent:gemini", hull: 0x4a63e8, trim: 0xdfe8ff, accent: 0xb48cff, dark: 0x1c2350, glow: 0x8fb4ff, scale: 1.05 },
  grok: { label: "Grok", home: "agent:grok", hull: 0x15171b, trim: 0xf2f4f7, accent: 0xc9ced6, dark: 0x08090b, glow: 0x9aa3b0, scale: 1.05 },
  qwen: { label: "Qwen", home: "agent:qwen", hull: 0x5a2fbf, trim: 0xd9d4f2, accent: 0x2ec8ff, dark: 0x1a1530, glow: 0x6fa8ff, scale: 1.1 },
  meta: { label: "Meta", home: "agent:meta", hull: 0x2f7fe0, trim: 0xcfe6ff, accent: 0x2fd6c4, dark: 0x16294a, glow: 0x7fc0ff, scale: 1.0 },
  sys: { label: "Sys", home: "agent:sys", hull: 0x24402f, trim: 0xc2cad2, accent: 0xff6a4a, dark: 0x161c1a, glow: 0xff8a6a, scale: 1.0 },
};
