import { strict as assert } from "node:assert";
import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { visibleGraph } from "../access.ts";
import { buildUniverse } from "../model.ts";
import { sampleFacts } from "../fixtures.ts";
import { planTravel } from "../travel.ts";
import { planShips } from "../ships.ts";
import {
  cloudDrift,
  Flight,
  lifetime,
  orbitalSlice,
  readingTime,
} from "../../../../components/mission/universe/real/real-scene.ts";

const facts = sampleFacts();
const graph = buildUniverse(facts);
const ships = planShips(graph, facts, planTravel(graph, facts));
const { trip } = orbitalSlice(graph, ships, facts.now);

test("only a current, matching Claude journey can move the station and courier", () => {
  assert.equal(trip?.recordId, "t-claude");
  assert.equal(trip?.at, "project:p1");
  const missing = { ...facts, office: null };
  for (const at of [
    readingTime(missing),
    readingTime({ ...facts, office: { ...facts.office!, at: facts.now - lifetime } }),
    readingTime({ ...facts, overview: { ...facts.overview!, at: facts.now - lifetime } }),
    NaN,
    facts.now + 1,
  ]) {
    assert.equal(orbitalSlice(graph, ships, facts.now, at).trip, undefined);
  }
  assert.equal(orbitalSlice(graph, ships, facts.now + lifetime).trip, undefined);
  assert.equal(
    orbitalSlice(graph, [{ ...trip!, recordId: "unrelated" }], facts.now).trip,
    undefined,
  );
  for (const options of [{ fixture: true }, { simulated: true }, { activity: "none" }] as const)
    assert.equal(
      orbitalSlice(buildUniverse(sampleFacts(options)), ships, facts.now).trip,
      undefined,
    );
  for (const role of ["none", "viewer"] as const) {
    const value = orbitalSlice(visibleGraph(graph, role), ships, facts.now);
    assert.equal(value.stationId, "agent:ozo");
    assert.equal(value.displayModel, false);
    assert.doesNotMatch(JSON.stringify(value), /claude|project|booking|Tolra/i);
  }
});

test("a courier stays above the surface, holds on reduced motion and vanishes on loss of evidence", () => {
  const flight = new Flight();
  flight.update(trip, false);
  const first = flight.sample(0)!;
  for (let i = 0; i < 720; i++) {
    const { pos } = flight.sample(1 / 30)!;
    assert.ok(Math.hypot(pos.x, pos.y, pos.z) > 107);
  }
  assert.notDeepEqual(flight.sample(0), first);
  flight.update(trip, true);
  assert.deepEqual(flight.sample(0), flight.sample(1));
  flight.update(undefined, false);
  assert.equal(flight.sample(1), null);
  flight.update({ ...trip!, demo: true }, false);
  assert.equal(flight.sample(1), null);
});

test("every orbital asset is local and under 500 KB, with self-contained 3D meshes", () => {
  const dir = new URL("../../../../../public/universe/orbit/", import.meta.url);
  assert.deepEqual(readdirSync(dir).sort(), [
    "courier.glb",
    "relief-1024.webp",
    "relief-2048.webp",
    "station.glb",
    "terrain-1024.webp",
    "terrain-2048.webp",
    "weather-1024.webp",
    "weather-2048.webp",
  ]);
  for (const name of readdirSync(dir)) {
    const bytes = readFileSync(new URL(name, dir));
    assert.ok(bytes.length > 0 && bytes.length < 500000, name);
    if (name.endsWith(".webp")) {
      const width = Number(name.split("-")[1]!.split(".")[0]);
      assert.equal(bytes.toString("ascii", 12, 16), "VP8 ");
      assert.equal(bytes.readUInt16LE(26) & 0x3fff, width);
      assert.equal(bytes.readUInt16LE(28) & 0x3fff, width / 2);
    }
    if (name.endsWith(".glb")) {
      assert.equal(bytes.toString("ascii", 0, 4), "glTF");
      const gltf = JSON.parse(bytes.toString("utf8", 20, 20 + bytes.readUInt32LE(12)));
      assert.ok(gltf.meshes.length > 0);
      const meshes = gltf.nodes.filter((node: { mesh?: number }) => node.mesh !== undefined);
      assert.ok(meshes.some((n: { extras: { fine?: boolean } }) => n.extras.fine));
      assert.ok(meshes.some((n: { extras: { ao: number } }) => n.extras.ao < 230));
      assert.ok(
        gltf.materials.some(
          (m: { name: string }) =>
            m.name === (name === "station.glb" ? "port-lamp" : "approach-lamp"),
        ),
      );
      assert.equal(gltf.buffers.length, 1);
      assert.equal(gltf.buffers[0].uri, undefined);
      assert.equal(gltf.images, undefined);
    }
  }
});

test("the main drives fire only under acceleration during a verified departure", () => {
  const f = new Flight();
  f.update(trip, false);
  assert.equal(f.sample(0)?.thrusting, false);
  assert.equal(f.sample(1 / 30)?.thrusting, true);
  assert.equal(f.sample(0)?.thrusting, false);
  assert.equal(f.sample(1 / 30)?.thrusting, true);
  for (let i = 0; i < 150; i++) f.sample(1 / 30);
  for (let i = 0; i < 600; i++) assert.equal(f.sample(1 / 30)?.thrusting, false);
  f.update(undefined, false);
  assert.equal(f.sample(1 / 30), null);
  f.update(trip, true);
  assert.equal(f.sample(1 / 30)?.thrusting, false);
  f.update({ ...trip!, demo: true }, false);
  assert.equal(f.sample(1 / 30), null);
});

test("cloud offsets freeze during idle frames and wrap at the date line", () => {
  assert.equal(cloudDrift(0.32, false, 60), 0.32);
  assert.ok(cloudDrift(0.32, true, 60) > 0.32);
  assert.ok(cloudDrift(0.999999, true, 60) < 0.001);
});

test("courier approach lighting is confined to final approach", () => {
  const f = new Flight();
  f.update(trip, false);
  assert.equal(f.sample(0)?.docking, false);
  let lit = 0;
  for (let i = 0; i < 1080; i++) {
    const pose = f.sample(1 / 30)!;
    if (pose.docking) {
      lit++;
      assert.equal(pose.thrusting, false);
    }
  }
  assert.ok(lit > 0);
  assert.equal(f.sample(0)?.docking, false);
  f.update(undefined, false);
  assert.equal(f.sample(0), null);
});
