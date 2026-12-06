import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

/** Reads the colour tokens straight from styles.css, so a palette change cannot skip this check. */
const css = readFileSync(new URL("../../styles.css", import.meta.url), "utf8");
function block(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  assert.ok(start >= 0, `missing ${selector}`);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  return Object.fromEntries([...body.matchAll(/--mc-([a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map((m) => [m[1]!, m[2]!.toLowerCase()]));
}
const light = block(':root[data-theme="light"] {');
const dark = { ...light, ...block(':root[data-theme="dark"] {') };

const channel = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => channel(parseInt(hex.slice(i, i + 2), 16) / 255));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
export const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

const surfaces = ["bg", "surface", "surface-2", "nav", "nav-active"];
const texts = ["fg", "muted", "subtle", "accent", "ok", "warn", "bad", "sim"];

for (const [name, theme] of Object.entries({ light, dark })) {
  it(`${name} theme: every text colour reads at 4.5:1 or better on every surface`, () => {
    for (const s of surfaces) {
      for (const t of texts) {
        assert.ok(theme[s] && theme[t], `${name}: ${t} or ${s} is not a plain hex token`);
        const r = contrast(theme[t]!, theme[s]!);
        assert.ok(r >= 4.5, `${name}: ${t} on ${s} is ${r.toFixed(2)}:1`);
      }
    }
  });
  it(`${name} theme: status text reads on its own soft background, and primary buttons read`, () => {
    for (const k of ["ok", "warn", "bad", "sim"]) {
      const r = contrast(theme[k]!, theme[`${k}-soft`]!);
      assert.ok(r >= 4.5, `${name}: ${k} on ${k}-soft is ${r.toFixed(2)}:1`);
    }
    assert.ok(contrast(theme["accent-fg"]!, theme["accent-fill"]!) >= 4.5, `${name}: button text`);
  });
}

it("the light theme is built on the owner's cream, ivory, forest and charcoal", () => {
  assert.equal(light.bg, "#f5f1e8");
  assert.equal(light.surface, "#fffcf6");
  assert.equal(light["accent-fill"], "#354b41");
  assert.equal(light.fg, "#292f32");
});
