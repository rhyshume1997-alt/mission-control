import assert from "node:assert/strict";
import { it } from "node:test";
import { ownerProjects, projectContext, projectsNamed, resolveProject, newSessionNote, contextLimits } from "./projects.ts";
import { imageKind, manualPrompt, parseManual } from "./manual.ts";

const projects = ownerProjects.map((name, i) => ({ id: `p${i}`, name }));
const id = (name: string) => projects.find((p) => p.name === name)!.id;

it("a project named in plain words is found, by name or its short name, as whole words only", () => {
  assert.deepEqual(projectsNamed("look at the Tolra homepage", projects).map((p) => p.name), ["Tolra"]);
  assert.deepEqual(projectsNamed("ask Claude about RDH pricing", projects).map((p) => p.name), ["RDH Coaching"]);
  assert.deepEqual(projectsNamed("fix the marpet quote form", projects).map((p) => p.name), ["Marpet Fabrications"]);
  assert.deepEqual(projectsNamed("Website-Studio needs a check", projects).map((p) => p.name), ["Website Studio"]);
  assert.deepEqual(projectsNamed("a tolrance of 2mm", projects), [], "part of a longer word is not a name");
  assert.deepEqual(projectsNamed("review the code", projects), []);
});

it("the open project is used first; a named project replaces it; two named means ask", () => {
  assert.deepEqual(resolveProject({ openProjectId: id("Tolra"), text: "review the code", projects }), { kind: "open", projectId: id("Tolra") });
  assert.deepEqual(resolveProject({ openProjectId: id("Tolra"), text: "ask Codex about the Tolra header", projects }), { kind: "open", projectId: id("Tolra") });
  assert.deepEqual(resolveProject({ openProjectId: id("Tolra"), text: "ask Codex about JNR quotes", projects }), { kind: "named", projectId: id("JNR Engineering"), name: "JNR Engineering" });
  const ask = resolveProject({ openProjectId: id("Tolra"), text: "compare the Tolra and Marpet sites", projects });
  assert.equal(ask.kind, "ask");
  assert.deepEqual(ask.kind === "ask" ? ask.candidates.map((c) => c.name).sort() : [], ["Marpet Fabrications", "Tolra"]);
  assert.deepEqual(resolveProject({ openProjectId: null, text: "hello", projects }), { kind: "open", projectId: null });
});

it("a project named inside a longer matching name does not make the text ambiguous", () => {
  const two = [{ id: "a", name: "Tolra" }, { id: "b", name: "Tolra Blog" }];
  assert.deepEqual(projectsNamed("fix the tolra blog footer", two).map((p) => p.id), ["b"]);
});

it("the context is short and labelled: instructions, preferences, recent summary, and nothing else", () => {
  const long = "word ".repeat(2000);
  const text = projectContext({ name: "Tolra", instructions: "Warm, plain English.", preferences: ["Prefers short answers"], recent: [{ who: "Claude Code", asked: "explain lowStock", reply: "It returns items under five." }] })!;
  assert.match(text, /^PROJECT CONTEXT: Tolra/);
  assert.match(text, /Project instructions from the owner:\nWarm, plain English\./);
  assert.match(text, /Project preferences the owner has shared:\n- Prefers short answers/);
  assert.match(text, /Recent in this project \(summary/);
  assert.match(text, /You asked Claude Code: "explain lowStock"/);
  assert.match(text, /END OF PROJECT CONTEXT$/);
  const big = projectContext({ name: "Tolra", instructions: long, preferences: Array(30).fill(long), recent: Array(10).fill({ who: "Codex", asked: long, reply: long }) })!;
  assert.ok(big.length <= contextLimits.total, `bounded (${big.length})`);
  assert.equal(projectContext({ name: "Tolra", instructions: "  ", preferences: [], recent: [] }), null, "nothing to share means nothing is sent");
});

it("a later hand-off is never described as a continued session", () => {
  assert.match(newSessionNote("Claude Code", "abc12345", true), /^New session, with a summary\./);
  assert.match(newSessionNote("Claude Code", "abc12345", true), /not continued/);
  assert.doesNotMatch(newSessionNote("Codex", null, false), /summary|resum|continu(ed|ing) the/i);
});

it("manual hand-overs are recognised in plain words and the prompt carries only the project's name and notes", () => {
  assert.deepEqual(parseManual("Get Muse to write a short bio for the coach"), { target: "muse", task: "write a short bio for the coach" });
  assert.deepEqual(parseManual("Make an image of a sage green kettle on cream"), { target: "chatgpt_image", task: "a sage green kettle on cream" });
  assert.equal(parseManual("hand this to Codex: review src/stock.js"), null);
  const p = manualPrompt({ target: "chatgpt_image", task: "a kettle", project: "Tolra", instructions: "Sage and cream." });
  assert.equal(p, "Project: Tolra\nProject notes: Sage and cream.\n\nMake an image of a kettle");
});

it("images are recognised by their bytes, and only images", () => {
  assert.equal(imageKind(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])), "image/png");
  assert.equal(imageKind(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0])), "image/jpeg");
  assert.equal(imageKind(Uint8Array.from([..."RIFF"].map((c) => c.charCodeAt(0)).concat([0, 0, 0, 0], [..."WEBP"].map((c) => c.charCodeAt(0)), [0]))), "image/webp");
  assert.equal(imageKind(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>")), null);
  assert.equal(imageKind(new TextEncoder().encode("MZ executable")), null);
});
