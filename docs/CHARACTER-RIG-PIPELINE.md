# Character rig pipeline (pack v0.3)

Added 7 December 2026. Gives ChatGPT, Gemini, Grok, Qwen, Meta (Muse) and Sys real limb animation in the same
conventions as the v0.2 pack's Ozo and Claude: 256 x 256 frames, ground anchor (128, 244), the same camera and scale.
**The result is provisional rigged animation, not artist-drawn frames.** Read "Known weaknesses" before judging it.

## Why a cut-out rig

Pack v0.2 gave these characters one approved front-facing still each (Sys: his reference sheet). An earlier attempt to
generate new frames with an image model changed the characters' identities and was rejected. So nothing here is
generated: every pixel in every frame comes from the approved art. The art is cut into parts (head, torso, arms, legs,
Grok's cape), and frames are made by turning, moving and squashing those parts about pivots along authored curves, the
way cut-out (layered) 2D animation works. At rest the rig redraws the approved still exactly (checked: difference 0).

CPU only, deterministic (the same rig and art always give the same bytes), no new dependency: PNG reading and writing
use the repository's own `src/lib/mission/characters/png.ts`.

## Commands

```bash
node scripts/character-rig/render.mjs [id ...] [--out <dir>]   # render atlases (all rigs by default)
node scripts/character-rig/qc.mjs [id ...] [--dir <dir>]       # quality checks; exits 1 on any failure
node scripts/character-rig/office-atlas.mjs [id ...]           # the office's trimmed atlases (run after render.mjs)
node --test scripts/character-rig/rig.test.mjs                 # rig maths and atlas packing (npm run test:rig)
node scripts/character-rig/sys-sources.mjs <decoded-sheet.png> # Sys's rig sources from his reference sheet
```

A full render of all six takes about 30 s and well under 1 GB; batch renders still go through the shared heavy-step
lock (`heavy.sh`) on the owner's desktop.

## The office atlas (`office-atlas.mjs`)

The full atlas holds every clip (runs, turns, blink, idle, sleep) in 256 x 256 cells, which the isometric office does not
play but a browser still holds as a texture: about 450 MB more Chrome memory across the six. `office-atlas.mjs` reads each
full atlas and writes `<id>/atlas-office.{json,png}` with only the clips the office can reach and each frame cut to its
non-transparent pixels (PixiJS `trimmed`, `spriteSourceSize`, `sourceSize`, so the 256 x 256 frame, scale and ground
anchor are unchanged). The clip list is not written by hand: `src/lib/mission/characters/office-clips.ts` finds it by
running `nextMotion` over every input the office can give it, and `office-clips.test.ts` checks the manifest's
`officeClips` against it, that the office frames are pixel-identical to the full atlas's once placed back in their frame,
and that office-iso.tsx asks for no action outside that vocabulary. Add a new office action in both places. The Character
lab keeps loading the full atlas.

## Files

| Path | What |
|---|---|
| `scripts/character-rig/rigs/<id>.json` | the hand-authored rig: part polygons, pivots, layer order, underlays, face points, back-view settings, motion amplitudes |
| `scripts/character-rig/lib/raster.mjs` | polygons and masks, inpainting, affine transforms, bilinear drawing in premultiplied alpha, measures |
| `scripts/character-rig/lib/rig.mjs` | cutting parts, the derived back view, face overlays, posing and ground snapping |
| `scripts/character-rig/lib/clips.mjs` | every clip as motion curves over the parts |
| `scripts/character-rig/lib/atlas.mjs` | atlas packing (v0.2 pack format) and the 8 x 3 source sheet |
| `scripts/character-rig/lib/contact.mjs` | review contact sheets |
| `public/characters/v0.3/manifest.json` | the pack manifest: every clip with frames, timing, loop, `kind`, `derived` |
| `public/characters/v0.3/<id>/atlas.json`, `atlas.png` | runtime atlas, transparent, PixiJS spritesheet format as v0.2 |
| `public/characters/v0.3/<id>/source-3x8.png` | the agreed 2048 x 768, 8 x 3 source layout on pure magenta (row 1 walk SE, row 2 walk NE, row 3 sit NE then type NE) |
| `docs/art/character-rig-v0.3/<id>-contact.png` | contact sheet: every clip, one row each, half size, ground line in red |
| `docs/art/character-rig-v0.3/frame-qc.json`, `qc-summary.json` | per-frame bounds and ground rows (as the v0.2 pack's frame-qc), and the checks |
| `docs/art/sys/rig-source/` | Sys's front and back turnarounds cut from his reference sheet (see its README) |
| `src/lib/mission/characters/pack-v03.ts` | registry: manifest schema, atlas URLs, clips in v0.2's shape, a Character Lab listing |

v0.1 and v0.2 are never written (`render.mjs` refuses).

## The rig file

Coordinates are pixels of the 256 x 256 source (pack v0.2's `approved-still.png`, or Sys's rig sources).

- `root`: the source point that lands on the ground point (128, 243). For most it is (128, ground). Grok's is (106, 242):
  his still is off-centre because of his cape, and this puts his feet near the anchor while keeping the cape inside the
  frame.
- `parts`, in claiming order: each has a `polygon` (or `polygons`), a `pivot`, a `parent` (head and arms hang from the
  torso; legs from the root), a layer order `z`, and a `role` (head, arm, leg, torso, cloth). Every opaque pixel goes
  to the first part whose polygon holds it; the `default` part (the torso) takes the rest. So the parts add up to the
  still exactly.
- `underlay`: polygons painted under a part where another part covers it completely (inpainted outwards from the part's
  own pixels), so moving a limb shows cloth, not a hole: the torso behind each arm and up under the chin, the top of
  each leg up under the torso or coat. Only fully covered pixels are painted, so the rest pose is unchanged.
- `eyes` (centres and radii), `skin` (a sample point), `lash`, `mouth`: for blink, sleep and talk. Grok has `eyeStyle:
  "visor"`: his visor slits dim instead of lids closing.
- `back`: `{ mode: "art", source, parts }` (Sys) or `{ mode: "derived", ... }` (everyone else); see below.
- `motion`: per-character amplitudes (leg and arm swing, bob, lift, sit drop, celebration arm angle). Characters with
  hands in pockets (ChatGPT, Gemini) swing their arms by 2 to 3 degrees, not 6 to 7.
- `behaviours`: `["patrol", "inspect"]` for Sys.

## Clips

All frames 256 x 256, anchor (128, 244). Every clip is labelled in the manifest with `kind`, as the owner asked:
`original-frames`, `rigged-animation`, `procedural-effect` or `missing` (none is missing; the list is empty).

| Clip | Frames | ms each | Loop | Kind | How |
|---|---|---|---|---|---|
| `walk_SE/SW/NE/NW` | 8 | 110 | yes | rigged | legs swing about the hips in opposition, the passing leg shortens (knee lift), the forward foot sits nearer the camera, arms counter-swing, torso bobs twice and shifts its weight, head lags |
| `run_SE/SW/NE/NW` | 6 | 75 | yes | rigged | the walk with 1.7x leg swing, more lift and bob, a forward lean |
| `stand_*` | 1 | 1000 | no | rigged | the rest pose (SE and SW: the approved still itself) |
| `sit_NE/NW` | 4 | 125 | once | rigged | seen from behind: the upper body lowers onto the (separately drawn) chair, so its hips cover the thighs; knees part; arms come forward |
| `seated_NE/NW` | 1 | 1000 | no | rigged | the sit's last frame |
| `type_NE/NW` | 4 | 140 | yes | rigged | seated; both forearms forward (foreshortened), the desk-side arm reaching out, alternating key strokes, a small nod |
| `standup_NE/NW` | 4 | 125 | once | rigged | the sit reversed, ending standing |
| `turn_SE_SW` and back, `turn_NE_NW` and back | 3 | 90 | once | rigged | weight shift towards the new heading, head leading |
| `turn_SE_NE` and back, `turn_SW_NW` and back | 3 | 80 | once | **procedural** | front/back swap through a horizontal squeeze: there is no side-view art |
| `idle_front` | 12 | 150 | yes | rigged | breathing; frame 0 is the approved still |
| `blink` | 6 | 50-60 | once | **procedural** | eyelids painted in the character's sampled skin colour with a lash line (Grok: visor dims) |
| `talk` | 8 | 110 | yes | **procedural** | a jaw opening painted inside the mouth, with head nods (Grok has no mouth: nods only, so `rigged`) |
| `listen` | 8 | 200 | yes | rigged | head tilts and nods |
| `sleep` | 8 | 250 | yes | rigged | head drops, slow breathing, eyes closed (painted lids) |
| `celebrate` | 10 | 90 | once | rigged | arms thrown up and pumped twice, bounce through the knees, feet planted |
| `patrol_*` (Sys) | 8 | 150 | yes | rigged | a slower walk, the head scanning side to side in the front views |
| `inspect` (Sys) | 10 | 140-260 | yes | rigged | stops, scans left and right, leans, nods |

Directions: SE and SW both use the front art. **SW is not a mirror of the art**: the motion is mirrored (the swing goes
the other way), so asymmetric details (Gemini's bag, Grok's cape) stay on their true side; `mirrored` is false
throughout. NE and NW are the back view with mirrored motion.

Identical frames are stored once and named twice in the atlas (a seated pose is the sit's last frame; a stand-up is the
sit reversed), which PixiJS allows. Atlases are eight cells wide like v0.2, or sixteen when eight would exceed 4096 px
(Sys: 4096 x 2560), so every atlas fits a 4096 px texture.

## Back views

- **Sys:** rigged from his approved back turnaround (the SECURITY patch, cap and belt as drawn). Not derived.
- **Everyone else: derived**, marked `derived: true` on every NE/NW clip and `backView.kind: "derived"`. There is no
  approved back art, so the back is made conservatively from the front, with nothing invented:
  - head: inside an authored face region the pixels are replaced by the character's own hair (a band of real hair
    from the top of the head, stretched down at reduced texture strength over the character's hair colour), shaded
    towards the nape and blurred; no face survives. Hats, headphones, goggles and the hair outline stay as drawn.
  - body: each region of the torso is flattened to its own dominant colour (or an authored one, e.g. Muse's jacket),
    keeping a little of the front's light and shade; logos, zips, badges and the face are gone.
  - limbs are darkened slightly; then the whole view is mirrored left to right (the bag and cape swap sides, as they
    would from behind).

## Quality checks (`qc.mjs`)

Every frame of every clip, against the limits below. Results are in `docs/art/character-rig-v0.3/qc-summary.json`.

- **Ground anchor:** the lowest solid row (alpha >= 128) is row 243 in every frame (drift 0; the limit is 2 px). Each
  frame is snapped so the lowest foot carries the weight. For clips that stay in place, the feet's centre moves <= 2 px.
- **Scale:** `stand_SE`'s solid height within +-5% of the v0.2 Ozo and Claude standing frames' mean (212 and 223 px,
  mean 217.5).
- **Background:** the outer two pixels of every frame are fully transparent (nothing cropped); no magenta fringe: edge
  pixels that read as magenta may not exceed the approved art's own count by more than 25% + 20 (Muse's pink hair is
  real pink, not fringe). The runtime pipeline never composites over magenta; only the review source sheet does.
- **Nothing detaches:** no frame has more pieces of 20+ px than the approved still (1), and the largest piece holds >=
  98% of the solid pixels.
- **Identity:** `stand_SE` against the approved still on the same ground point: mean absolute difference per channel
  over the figure, limit 2.0 (measured 0 for all six: the rest pose is the art). Every front-facing frame's 64-bin
  colour histogram against the still's (L1, 0 identical, 2 disjoint): limit 0.20. Why 0.20: the closest two different
  cast members (ChatGPT and Sys, both in dark clothes) measure 0.39 against each other and the furthest 0.87, so 0.20
  rejects any palette drift towards another character; the rigged frames measure 0.03 to 0.08 (the pack's own legacy
  idle loops measure 0.016 to 0.085 against their stills). Back views are not histogram-checked: the derived ones are
  deliberately different (no face, flattened body).

## Known weaknesses (honest assessment)

- **This is cut-out animation of front-facing stills.** The walk reads as walking (alternating legs, lifted passing
  foot, counter-swinging arms, bob), but it is a 2D rig: limbs bend at one joint only (no knees or elbows), and the
  three-quarter turn of Ozo and Claude's art cannot be matched; these characters walk facing the camera in SE/SW.
- **Back views (all but Sys) are derived** and the weakest part: the back of each head is the character's own hair
  colour and texture with no detail, and bodies are flattened colour. They are recognisable by silhouette, colour and
  accessories, not by drawn detail. Muse's back reads as a flat jacket panel; Qwen's hair can look like a dark panel
  under the beanie.
- **Front/back turns are a squeeze**, labelled `procedural-effect`.
- **Hands-in-pockets characters** (ChatGPT, Gemini) celebrate by swinging bent arms up and out; it reads as a cheer,
  but the arms are the pocketed arms rotated, and the torso under them shows inpainted cloth.
- **Grok's arms are folded** in his design and stay folded (they are part of the torso): no arm swing; typing is a lean
  and nod only.
- **Eyes already closed** in the approved art (ChatGPT, Muse, both smiling): blink paints lids over the closed eyes, a
  small squint rather than a clear blink.
- Talk paints a dark jaw opening under the mouth line; at office size it reads as speech, close up it is visibly
  painted.
- Sitting is the body lowered onto a chair the office draws; no chair is in the frames. The seated and typing clips are
  the standing figure seen from behind, lowered by the rig's sit drop (8 to 16 px of 256) and not bent, so at a desk
  these six look as if they stand at the chair. The office already uses sit, seated, type and stand-up at every desk and
  places the figure where its hands reach the desk (`reachSeat`); the fault is in the art, which the rig cannot fix
  without inventing a seated body. Real seated art would replace `sit_*`, `seated_*` and `type_*`.

None of this replaces bespoke art. The 8 x 3 source sheets are in the agreed format, so drawn frames can replace any
row later and pass through the existing `scripts/character-frames.mjs` pipeline.

## Integration

`src/lib/mission/characters/pack-v03.ts` registers the pack (schema, `atlasUrl`, `asPackClips` in v0.2's clip shape so
`nextMotion`/`chooseClip` work unchanged, and `labClips` for a Character Lab). The office behaviour code is owned by
another workstream and was not changed: switching the office to v0.3 for these six characters means loading
`atlasUrl(m, id)` alongside the v0.2 atlases. Sys's patrol and inspect clips are there for the office to tie to genuine
security events.
