// The clips every rigged character gets, as authored motion curves over the rig's parts. Each clip is a list of poses
// (one per frame) for lib/rig.mjs to draw, with its timing, whether it loops, and how it was made (`kind`).
//
// Conventions: positive rotation turns clockwise on screen, so a hanging limb's foot or hand moves to screen LEFT.
// Part names: torso, head, armL / armR, legL / legR (L and R are screen left and right in the FRONT view), plus any
// extra part a rig adds (Grok's cape). `s` is +1 when the character heads to screen right (SE, NE), -1 to the left.
// Amplitudes come from the rig's `motion` block, so a character with its hands in its pockets swings its arms less.

const TAU = Math.PI * 2;
const ease = (t) => 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, t)));

/** Looped keyframe curve: `keys` is [[t, v], ...] with t in [0, 1); values ease between keys (cosine). */
export function curve(keys, t) {
  const k = [...keys].sort((a, b) => a[0] - b[0]);
  const u = ((t % 1) + 1) % 1;
  for (let i = 0; i < k.length; i++) {
    const [t0, v0] = k[i], [t1raw, v1] = k[(i + 1) % k.length];
    const t1 = i + 1 < k.length ? t1raw : t1raw + 1;
    const uu = u < t0 ? u + 1 : u;
    if (uu >= t0 && uu < t1) return v0 + (v1 - v0) * ease((uu - t0) / (t1 - t0));
  }
  return k[0][1];
}

const defaults = {
  legSwing: 5, armSwing: 6, depth: 0.06, bob: 2, lift: 0.14, sitDrop: 16, sitWiden: 0.04, celebrateArm: 140, typeReach: 35, headNod: 1,
  runScale: 1.7, sway: 1.2,
};
export const motionOf = (rig) => ({ ...defaults, ...(rig.motion ?? {}) });
/** The arm parts of a view, [screen-left, screen-right] by pivot (the derived back view is the front mirrored). */
export function arms(rig, view) {
  const art = view === "back" && rig.back?.mode === "art";
  const parts = (art ? rig.back.parts : rig.front.parts).filter((p) => p.role === "arm");
  const x = (p) => (view === "back" && !art ? 256 - p.pivot[0] : p.pivot[0]);
  return parts.sort((a, b) => x(a) - x(b)).map((p) => p.name);
}
/** Arm names paired with legs for counter-swing: the arm on the same side of the body as legL first. */
const armsByLeg = (rig, view) => {
  const art = view === "back" && rig.back?.mode === "art";
  const parts = art ? rig.back.parts : rig.front.parts;
  const legL = parts.find((p) => p.name === "legL");
  return parts.filter((p) => p.role === "arm").sort((a, b) => Math.abs(a.pivot[0] - legL.pivot[0]) - Math.abs(b.pivot[0] - legL.pivot[0])).map((p) => p.name);
};

// ---------------------------------------------------------------------------------------------------------------------
// Locomotion.
// ---------------------------------------------------------------------------------------------------------------------
/**
 * One frame of a walk (or run) cycle at phase p in [0, 1). Legs swing about the hips in opposition, the passing leg
 * shortens (the knee lifts towards the camera, so the foot rises), the forward foot sits lower in the front views
 * (nearer the camera) and higher in the back views; arms counter-swing; the torso bobs twice a cycle (down after each
 * contact, up at passing) and shifts its weight over the stance leg; the head lags slightly.
 */
export function locomotionPose(rig, { view, s, run = false }, p, extra = {}) {
  const m = motionOf(rig);
  const k = run ? m.runScale : 1;
  // Front views: the forward foot is nearer the camera (lower on screen), the trailing heel lifts (shorter). Back views:
  // the forward foot is further away (higher), the trailing leg nearer (a little lower).
  const fwd = view === "back" ? -m.depth : m.depth, trail = view === "back" ? -0.5 * m.depth : 1.6 * m.depth;
  const leg = (q) => {
    const a = Math.cos(TAU * q); // +1 forward (contact), -1 back (toe-off)
    const air = Math.max(0, Math.sin(TAU * (q - 0.5))); // 0..1 while the leg swings forward through the air
    return { rot: -s * m.legSwing * k * a, sy: 1 + (a > 0 ? fwd : trail) * a - m.lift * (run ? 1.5 : 1) * air };
  };
  const arm = (q) => {
    const a = Math.cos(TAU * q);
    return { rot: -s * m.armSwing * (run ? 1.8 : 1) * a, sy: 1 - 0.05 * Math.max(0, a) };
  };
  const bob = m.bob * (run ? 1.6 : 1);
  const parts = {
    legL: leg(p), legR: leg(p + 0.5),
    torso: { dy: bob * Math.cos(2 * TAU * (p - 0.06)), rot: m.sway * Math.sin(TAU * p) * (view === "back" ? -1 : 1) + (run ? -s * 2.5 : 0), dx: Math.sin(TAU * p) * 0.8 },
    head: { rot: -0.5 * m.sway * Math.sin(TAU * (p - 0.08)), dy: 0.5 * Math.cos(2 * TAU * (p - 0.12)) },
  };
  const [same, opposite] = armsByLeg(rig, view);
  if (same) parts[same] = arm(p + 0.5);
  if (opposite) parts[opposite] = arm(p);
  for (const e of rig.front.parts.filter((x) => x.role === "cloth")) parts[e.name] = { rot: s * (2 + 2.5 * Math.sin(TAU * (p + 0.2))) * (run ? 1.6 : 1) };
  return merge({ view, parts }, extra);
}

/**
 * The walk cycle proper (v2): eight frames at phase p = i / 8 that read as contact (0), down (1), passing (2), up (3), then
 * the other leg. Per leg: a swing about the hip of about twice the old amplitude; the swinging leg is lifted clear of the
 * ground (a translate up plus a shortening, the knee tucking) so the foot visibly leaves the floor between toe-off and
 * contact, while the stance leg stays planted; the leading leg is drawn in front of the body in the front views (behind it
 * in the back views); the forward leg is a little longer (nearer the camera). Arms counter-swing the legs by at least 6
 * degrees (rigs with their hands in pockets get the same minimum). The torso bobs 3 px twice a cycle (lowest after each
 * contact, highest after passing), leans 3 degrees into the direction of travel with the head counter-rotating, and the
 * torso and head are squeezed a few per cent horizontally and shifted towards the direction of travel (a yaw cue), so left
 * and right differ in more than the leg order. Nothing is a mirror of the other direction. Pure motion over the rig's
 * parts: every pixel still comes from the approved art.
 */
export function walkPose(rig, { view, s }, p) {
  const m = motionOf(rig);
  const swing = Math.max(2 * m.legSwing, 13);
  const armSwing = m.armSwing > 0 ? Math.max(2 * m.armSwing, 6) : 0;
  const bob = Math.max(m.bob, 3);
  const frontView = view !== "back";
  const leg = (q) => {
    const a = Math.cos(TAU * q);
    const air = Math.max(0, Math.sin(TAU * (q - 0.5)));
    const ahead = a > 0.15;
    return {
      rot: -s * swing * a,
      dy: -7 * air,
      sy: 1 + (frontView ? 0.05 : -0.03) * a - 0.15 * air,
      z: ahead === frontView ? 2.6 : 1,
    };
  };
  const arm = (q) => {
    const a = Math.cos(TAU * q);
    return { rot: -s * armSwing * a, sy: 1 - 0.05 * Math.max(0, a) };
  };
  const down = bob * Math.cos(2 * TAU * (p - 0.125));
  const parts = {
    legL: leg(p), legR: leg(p + 0.5),
    torso: { dy: down, rot: s * 3 + m.sway * Math.sin(TAU * p) * (frontView ? 1 : -1), dx: s * 1.5 + Math.sin(TAU * p) * 0.8, sx: 0.95 },
    head: { rot: -s * 1.2 - 0.5 * m.sway * Math.sin(TAU * (p - 0.08)), dy: 0.5 * Math.cos(2 * TAU * (p - 0.25)), dx: s * 1.5, sx: 0.96 },
  };
  const [same, opposite] = armsByLeg(rig, view);
  if (same) parts[same] = arm(p + 0.5);
  if (opposite) parts[opposite] = arm(p);
  for (const e of rig.front.parts.filter((x) => x.role === "cloth")) parts[e.name] = { rot: s * (3 + 5 * Math.sin(TAU * (p + 0.2))) };
  return { view, parts };
}

/** Merges extra per-part channels (adding rotations and offsets, multiplying scales) into a pose. */
function merge(pose, extra) {
  for (const [name, ch] of Object.entries(extra.parts ?? {})) {
    const b = pose.parts[name] ?? {};
    pose.parts[name] = { ...b, ...ch, rot: (b.rot ?? 0) + (ch.rot ?? 0), dx: (b.dx ?? 0) + (ch.dx ?? 0), dy: (b.dy ?? 0) + (ch.dy ?? 0), sx: (b.sx ?? 1) * (ch.sx ?? 1), sy: (b.sy ?? 1) * (ch.sy ?? 1) };
  }
  const { parts, ...rest } = extra;
  return { ...pose, ...rest };
}

const restPose = (view) => ({ view, parts: {} });

// ---------------------------------------------------------------------------------------------------------------------
// The workstation (rear views): sit, seated, type, stand up.
// ---------------------------------------------------------------------------------------------------------------------
/**
 * Sitting seen from behind: the upper body lowers onto the (separately drawn) chair, so its hips cover the thighs, which
 * point away from the camera; the shins and feet stay planted; the knees part a little; the arms come forward (shorter,
 * as seen end-on). `e` runs from 0 (standing) to 1 (seated).
 */
export function sitPose(rig, { s }, e) {
  const m = motionOf(rig);
  const [a0, a1] = arms(rig, "back");
  const parts = {
    // Lowered and settled: the drop plus a 10% squash about the hips keeps the seat clear of the floor.
    torso: { dy: m.sitDrop * e, sx: 1 + m.sitWiden * e, sy: 1 - 0.1 * e, rot: 0 },
    legL: { rot: 3 * e }, legR: { rot: -3 * e },
    head: { dy: -1 * e },
  };
  if (a0) parts[a0] = { rot: -8 * e, sy: 1 - 0.12 * e };
  if (a1) parts[a1] = { rot: 8 * e, sy: 1 - 0.12 * e };
  void s;
  return { view: "back", parts };
}

/**
 * Typing at the desk, seen from behind: seated, both forearms forward on the desk (foreshortened), the arm on the
 * desk's side reaching out towards the keyboard, small alternating key strokes and a slight nod.
 */
export function typePose(rig, { s }, p) {
  const m = motionOf(rig);
  const base = sitPose(rig, { s }, 1);
  const [a0, a1] = arms(rig, "back"); // a0 is screen-left in the back view after the mirror, a1 screen-right
  const side = s > 0 ? a1 : a0, other = s > 0 ? a0 : a1;
  const tap = (q) => Math.sin(TAU * q);
  if (side) base.parts[side] = { rot: -s * m.typeReach + 3 * tap(p), sy: 0.78, dy: -1 + tap(p) };
  if (other) base.parts[other] = { rot: -s * 18 - 3 * tap(p + 0.5), sy: 0.72, dy: -1 - tap(p), z: 1.5 };
  base.parts.head = { dy: -1 + 0.6 * Math.max(0, tap(p)), rot: s * 1.5 };
  return base;
}

// ---------------------------------------------------------------------------------------------------------------------
// Front-facing actions.
// ---------------------------------------------------------------------------------------------------------------------
const breath = (p) => (1 - Math.cos(TAU * p)) / 2;
export function idlePose(rig, p) {
  const b = breath(p);
  const [a0, a1] = arms(rig, "front");
  const parts = { torso: { sy: 1 + 0.012 * b }, head: { dy: -0.6 * b, rot: 0.4 * Math.sin(TAU * p) } };
  if (a0) parts[a0] = { rot: 0.8 * b };
  if (a1) parts[a1] = { rot: -0.8 * b };
  return { view: "front", parts };
}

/** Celebration: both arms thrown up and pumped twice, a bounce through the knees (feet stay planted), head back. */
export function celebratePose(rig, i) {
  const m = motionOf(rig);
  const up = [0, 0.8, 1, 0.9, 1, 0.9, 1, 0.8, 0.3, 0][i];
  const bounce = [0, 2, -2, 0, -2, 0, -2, 0, 1, 0][i];
  const [a0, a1] = arms(rig, "front");
  const parts = { torso: { dy: bounce, sy: 1 + 0.015 * up }, head: { rot: 0, dy: -1.5 * up } };
  if (a0) parts[a0] = { rot: m.celebrateArm * up };
  if (a1) parts[a1] = { rot: -m.celebrateArm * up };
  for (const e of rig.front.parts.filter((x) => x.role === "cloth")) parts[e.name] = { rot: 4 * up * Math.sin(i * 1.3) };
  return { view: "front", parts };
}

// ---------------------------------------------------------------------------------------------------------------------
// The clip list.
// ---------------------------------------------------------------------------------------------------------------------
const DIRS = { SE: { view: "front", s: 1 }, SW: { view: "front", s: -1 }, NE: { view: "back", s: 1 }, NW: { view: "back", s: -1 } };
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i, n));
const ms = (n, d) => Array(n).fill(d);

/**
 * Every clip for a rig: name -> { poses, durationMs, loop, kind, note }. `kind` is one of "rigged-animation",
 * "procedural-effect" (an effect painted or squeezed rather than a moved part), as the owner asked every clip to be
 * labelled. Back-view clips are "derived" when the rig has no approved back art.
 */
export function clipsFor(rig) {
  const out = {};
  const m = motionOf(rig);
  const backNote = rig.back?.mode === "derived" ? "back view derived from the front art (no approved back art)" : "back view rigged from approved back art";
  for (const [d, cfg] of Object.entries(DIRS)) {
    const note = cfg.view === "back" ? backNote : "front art; west-facing walks have their own phase, lean and yaw cue; the art itself is the front still";
    out[`walk_${d}`] = { poses: range(8, (i) => walkPose(rig, cfg, i / 8)), durationMs: ms(8, 110), loop: true, kind: "rigged-animation", note };
    out[`run_${d}`] = { poses: range(6, (i) => locomotionPose(rig, { ...cfg, run: true }, i / 6)), durationMs: ms(6, 75), loop: true, kind: "rigged-animation", note };
    out[`stand_${d}`] = { poses: [restPose(cfg.view)], durationMs: [1000], loop: false, kind: "rigged-animation", note: cfg.view === "back" ? backNote : "the approved still itself" };
  }
  for (const d of ["NE", "NW"]) {
    const cfg = DIRS[d];
    const sit = range(4, (i) => sitPose(rig, cfg, ease((i + 1) / 4)));
    out[`sit_${d}`] = { poses: sit, durationMs: ms(4, 125), loop: false, kind: "rigged-animation", note: backNote };
    out[`seated_${d}`] = { poses: [sit[3]], durationMs: [1000], loop: false, kind: "rigged-animation", note: backNote };
    out[`type_${d}`] = { poses: range(4, (i) => typePose(rig, cfg, i / 4)), durationMs: ms(4, 140), loop: true, kind: "rigged-animation", note: backNote };
    out[`standup_${d}`] = { poses: [...sit].reverse().slice(1).concat([restPose("back")]), durationMs: ms(4, 125), loop: false, kind: "rigged-animation", note: "the sit in reverse, ending standing" };
  }
  // Turns: a short transition between two headings. Front <-> back has no side-view art, so it is a squeeze through the
  // edge-on moment (a procedural effect, said so); east <-> west in the same view is a weight shift with the head leading.
  const squeeze = (from, to) => [
    { ...restPose(DIRS[from].view), rootSx: 0.82 },
    { ...restPose(DIRS[to].view), rootSx: 0.62 },
    { ...restPose(DIRS[to].view), rootSx: 0.88 },
  ];
  const shiftTurn = (from, to) => {
    const { view } = DIRS[from], s = DIRS[to].s;
    return [
      { view, parts: { torso: { rot: s * 1.5, dx: -s }, head: { dx: s * 1.5, rot: s * 1 } } },
      { view, parts: { torso: { rot: s * 2.5, dx: s * 0.5 }, head: { dx: s * 2.5, rot: s * 2 }, legL: { rot: -s * 3 }, legR: { rot: -s * 3, sy: 0.92 } } },
      { view, parts: { torso: { rot: s * 1, dx: s * 0.5 }, head: { dx: s * 1, rot: s * 0.5 } } },
    ];
  };
  for (const [a, b] of [["SE", "SW"], ["SW", "SE"], ["NE", "NW"], ["NW", "NE"]])
    out[`turn_${a}_${b}`] = { poses: shiftTurn(a, b), durationMs: ms(3, 90), loop: false, kind: "rigged-animation", note: "weight shift towards the new heading" };
  for (const [a, b] of [["SE", "NE"], ["NE", "SE"], ["SW", "NW"], ["NW", "SW"]])
    out[`turn_${a}_${b}`] = { poses: squeeze(a, b), durationMs: ms(3, 80), loop: false, kind: "procedural-effect", note: "front/back swap through a horizontal squeeze; no side-view art exists" };

  out.idle_front = { poses: range(12, (i) => idlePose(rig, i / 12)), durationMs: ms(12, 150), loop: true, kind: "rigged-animation", note: "breathing; frame 0 is the approved still" };
  out.blink = { poses: [0, 0.55, 1, 1, 0.55, 0].map((e) => ({ ...idlePose(rig, 0), eyes: e })), durationMs: [60, 50, 60, 60, 50, 60], loop: false, kind: "procedural-effect", note: rig.front.eyeStyle === "visor" ? "visor eyes dim and return" : "eyelids painted in the skin colour from the rig file" };
  const talkOpen = [0, 0.6, 1, 0.3, 0.8, 0.15, 0.9, 0];
  out.talk = { poses: talkOpen.map((o, i) => ({ ...merge(idlePose(rig, i / 8), { parts: { head: { rot: Math.sin((TAU * i) / 8) * 1.2 * m.headNod, dy: (o > 0.5 ? 0.6 : 0) * m.headNod } } }), mouth: rig.front.mouth ? o : 0 })), durationMs: ms(8, 110), loop: true, kind: rig.front.mouth ? "procedural-effect" : "rigged-animation", note: rig.front.mouth ? "jaw opening painted inside the mouth; head nods" : "no mouth in the design: head nods and tilts only" };
  const tilt = [0, 1.5, 3, 3.5, 3.5, 3, 1.5, 0.5];
  out.listen = { poses: tilt.map((t, i) => merge(idlePose(rig, i / 8), { parts: { head: { rot: -t, dy: i === 4 || i === 5 ? 1.2 : 0 } } })), durationMs: ms(8, 200), loop: true, kind: "rigged-animation", note: "head tilts and nods" };
  out.sleep = {
    poses: range(8, (i) => {
      const b = breath(i / 8);
      const [a0, a1] = arms(rig, "front");
      const parts = { torso: { sy: 1 + 0.02 * b, dy: 1 }, head: { rot: 7, dy: 3 + 1.2 * b, dx: -1 } };
      if (a0) parts[a0] = { rot: 1.5 }; if (a1) parts[a1] = { rot: -1.5 };
      return { view: "front", parts, eyes: rig.front.eyes?.length ? 1 : 0 };
    }),
    durationMs: ms(8, 250), loop: true, kind: "rigged-animation", note: "head drops, slow breathing, eyes closed (painted lids)",
  };
  out.celebrate = { poses: range(10, (i) => celebratePose(rig, i)), durationMs: ms(10, 90), loop: false, kind: "rigged-animation", note: "arms up and pumped twice; feet stay planted" };

  // Character-specific behaviour: Sys patrols (a slower walk with the head scanning) and inspects (stops, scans left and
  // right, leans in and nods).
  if (rig.behaviours?.includes("patrol")) for (const [d, cfg] of Object.entries(DIRS)) {
    const scan = (i) => (cfg.view === "front" ? { head: { dx: 2 * Math.sin((TAU * i) / 8), rot: 2 * Math.sin((TAU * i) / 8) } } : {});
    out[`patrol_${d}`] = { poses: range(8, (i) => locomotionPose({ ...rig, motion: { ...rig.motion, legSwing: m.legSwing * 0.8, armSwing: m.armSwing * 0.6 } }, cfg, i / 8, { parts: scan(i) })), durationMs: ms(8, 150), loop: true, kind: "rigged-animation", note: "a slower walk with the head scanning" };
  }
  if (rig.behaviours?.includes("inspect")) {
    const look = [0, -2, -3, -3, -1, 1, 3, 3, 1, 0];
    out.inspect = {
      poses: look.map((l, i) => merge(idlePose(rig, i / 10), { parts: { head: { dx: l, rot: l * 0.8, dy: i === 8 ? 1.5 : 0 }, torso: { rot: l * 0.3 } } })),
      durationMs: [200, 140, 140, 260, 140, 140, 140, 260, 160, 200], loop: true, kind: "rigged-animation", note: "stops, scans left and right, nods",
    };
  }
  return out;
}

/** The clips every rigged character must have (the brief's list); patrol and inspect are Sys's own. */
export const REQUIRED_CLIPS = [
  ...["SE", "SW", "NE", "NW"].flatMap((d) => [`walk_${d}`, `run_${d}`, `stand_${d}`]),
  ...["NE", "NW"].flatMap((d) => [`sit_${d}`, `seated_${d}`, `type_${d}`, `standup_${d}`]),
  "idle_front", "blink", "talk", "listen", "sleep", "celebrate",
  "turn_SE_SW", "turn_SW_SE", "turn_NE_NW", "turn_NW_NE", "turn_SE_NE", "turn_NE_SE", "turn_SW_NW", "turn_NW_SW",
];
