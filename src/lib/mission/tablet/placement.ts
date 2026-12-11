/**
 * Where the tablet's sprite characters stand. Pure geometry, so it can be tested without a browser.
 *
 * The Command Centre reserves a lane (a column at the right in landscape, a strip along the bottom in portrait) that no
 * card is drawn in. Characters stand in the lane, level with the card they belong to, and never anywhere else. This
 * function enforces that rather than trusting the layout: a character is placed only if its box lies wholly inside the
 * lane and overlaps no reserved reading area and no other character. When there is not room for someone, that character
 * is left out (`placed: false`); it is never squeezed on top of a reading.
 */
export type Rect = { x: number; y: number; w: number; h: number };
export type CharacterSlot = { id: string; anchor: string; size: { w: number; h: number } };
export type Placement = { id: string; anchor: string; placed: boolean; x: number; y: number; w: number; h: number; displaced: boolean };

export const intersects = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inside = (inner: Rect, outer: Rect): boolean => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

export type PlacementInput = {
  /** The lane characters may stand in. */
  lane: Rect;
  /** Which way the lane runs: "y" is a column (landscape), "x" is a strip (portrait). */
  axis: "x" | "y";
  /** Every area that holds a reading. Nothing may overlap these. */
  reserved: Rect[];
  /** The card each anchor name refers to. */
  anchors: Record<string, Rect>;
  /** In priority order: earlier characters keep their place. */
  characters: CharacterSlot[];
  /** The least space left between two characters. */
  gap?: number;
};

export function placeCharacters(input: PlacementInput): Placement[] {
  const gap = input.gap ?? 6;
  const { lane, axis } = input;
  const placed: Rect[] = [];
  const out: Placement[] = [];
  for (const c of input.characters) {
    const anchor = input.anchors[c.anchor];
    const w = Math.min(c.size.w, lane.w);
    const h = Math.min(c.size.h, lane.h);
    const miss = (): Placement => ({ id: c.id, anchor: c.anchor, placed: false, x: lane.x, y: lane.y, w, h, displaced: false });
    if (w <= 0 || h <= 0 || c.size.w > lane.w || c.size.h > lane.h) { out.push(miss()); continue; }
    // Level with the anchor card along the lane, centred across it. No anchor: start of the lane.
    const wantAlong = anchor ? (axis === "y" ? anchor.y + anchor.h / 2 - h / 2 : anchor.x + anchor.w / 2 - w / 2) : axis === "y" ? lane.y : lane.x;
    const along0 = axis === "y" ? lane.y : lane.x;
    const alongMax = axis === "y" ? lane.y + lane.h - h : lane.x + lane.w - w;
    const across = axis === "y" ? lane.x + (lane.w - w) / 2 : lane.y + (lane.h - h) / 2;
    const box = (along: number): Rect => (axis === "y" ? { x: across, y: along, w, h } : { x: along, y: across, w, h });
    const clash = (r: Rect) => placed.some((p) => intersects(grow(p, gap), r)) || input.reserved.some((p) => intersects(p, r));
    // Try the wanted spot, then nearby spots in growing steps either side, within the lane.
    const start = Math.min(Math.max(wantAlong, along0), alongMax);
    let found: Rect | null = null;
    const step = 4;
    const reach = Math.ceil((axis === "y" ? lane.h : lane.w) / step);
    for (let i = 0; i <= reach && !found; i += 1) {
      for (const along of i === 0 ? [start] : [start + i * step, start - i * step]) {
        if (along < along0 || along > alongMax) continue;
        const r = box(along);
        if (inside(r, lane) && !clash(r)) { found = r; break; }
      }
    }
    if (!found) { out.push(miss()); continue; }
    placed.push(found);
    const moved = Math.abs((axis === "y" ? found.y : found.x) - wantAlong) > 1;
    out.push({ id: c.id, anchor: c.anchor, placed: true, x: found.x, y: found.y, w: found.w, h: found.h, displaced: moved });
  }
  return out;
}
const grow = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, w: r.w + 2 * by, h: r.h + 2 * by });

/** The check the tests (and a development build) use: nothing placed touches a reading or another character, and all stay in the lane. */
export function violations(placements: Placement[], input: Pick<PlacementInput, "lane" | "reserved">): string[] {
  const problems: string[] = [];
  const ok = placements.filter((p) => p.placed);
  for (const p of ok) {
    if (!inside(p, input.lane)) problems.push(`${p.id} is outside the lane`);
    if (input.reserved.some((r) => intersects(p, r))) problems.push(`${p.id} covers a reading`);
  }
  for (let i = 0; i < ok.length; i += 1) for (let j = i + 1; j < ok.length; j += 1) if (intersects(ok[i]!, ok[j]!)) problems.push(`${ok[i]!.id} overlaps ${ok[j]!.id}`);
  return problems;
}
