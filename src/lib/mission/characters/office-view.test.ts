import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { DEFAULT_OFFICE_VIEW, officeViewFrom, validateOfficeSearch } from "./office-view.ts";

const source = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

it("the office is the DOM office unless the address explicitly asks for the isometric prototype", () => {
  assert.equal(DEFAULT_OFFICE_VIEW, "dom");
  assert.equal(officeViewFrom(validateOfficeSearch({})), "dom");
  assert.equal(officeViewFrom(validateOfficeSearch({ view: "full" })), "dom");
  for (const other of ["pixi", "canvas", "ISO", "3d", 1, true, null]) assert.equal(officeViewFrom(validateOfficeSearch({ renderer: other })), "dom", String(other));
  assert.equal(officeViewFrom(validateOfficeSearch({ renderer: "iso" })), "iso");
  assert.deepEqual(validateOfficeSearch({ renderer: "pixi", view: "wide", extra: 1 }), {});
  assert.deepEqual(validateOfficeSearch({ renderer: "iso", view: "full" }), { view: "full", renderer: "iso" });
});

it("the office route, page and scene default to the DOM office, and load the isometric code only on request", () => {
  const route = source("routes/office.tsx");
  assert.match(route, /validateSearch: validateOfficeSearch/);
  assert.match(route, /renderer=\{officeViewFrom\(search\)\}/);
  const page = source("components/mission/characters/office-page.tsx");
  assert.match(page, /export function OfficePage\(\{ full = false, renderer = DEFAULT_OFFICE_VIEW \}/);
  assert.match(page, /function FlatOfficeScene\([^)]*renderer = "dom"/);
  // The isometric renderer (and PixiJS with it) is only reachable through a lazy import.
  assert.match(page, /lazy\(\(\) => import\("\.\/office-iso"\)\)/);
  assert.doesNotMatch(page, /from "\.\/office-iso"/);
  assert.doesNotMatch(page, /from "pixi\.js"/);
  const iso = source("components/mission/characters/office-iso.tsx");
  assert.doesNotMatch(iso, /^import [^t][^\n]*from "pixi\.js"/m, "PixiJS itself is loaded dynamically, never at import time");
});
