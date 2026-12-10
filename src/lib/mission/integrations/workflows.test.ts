import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../../deploy/n8n/workflows", import.meta.url));
const list = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(join(dir, e.name)) : e.name.endsWith(".json") ? [join(dir, e.name)] : []));
const files = list(root);
const load = (f: string) => ({ file: f, text: readFileSync(f, "utf8"), json: JSON.parse(readFileSync(f, "utf8")) as Record<string, any> });
const SAFE_NODES = new Set(["n8n-nodes-base.manualTrigger", "n8n-nodes-base.set", "n8n-nodes-base.noOp", "n8n-nodes-base.stickyNote"]);

describe("example n8n workflows are dry-run only", () => {
  it("includes the four safe examples and the four business examples", () => {
    const names = files.map((f) => f.replace(/\\/g, "/").split("/workflows/")[1]).sort();
    assert.deepEqual(names, [
      "backup-verification-dry-run.json", "business/build-ai-here-dry-run.json", "business/other-projects-dry-run.json", "business/rdh-coaching-dry-run.json", "business/tolra-dry-run.json",
      "hardware-alerts-dry-run.json", "ozo-notifications-dry-run.json", "scheduled-report-dry-run.json",
    ]);
  });

  for (const file of files) {
    const { json, text } = load(file);
    const business = file.replace(/\\/g, "/").includes("/business/");
    it(`${json.name}: inactive, fixture only, no credentials, nothing that can reach outside`, () => {
      assert.equal(json.active, false);
      assert.equal(json.meta.missionControl.dryRun, true);
      assert.equal(json.meta.missionControl.sendsExternally, false);
      assert.equal(json.meta.missionControl.usesCredentials, false);
      for (const node of json.nodes) {
        assert.ok(SAFE_NODES.has(node.type), `${node.name} uses ${node.type}`);
        assert.equal(node.credentials, undefined, `${node.name} has credentials`);
      }
      assert.ok(!/https?:\/\//i.test(text), "no web addresses");
      assert.ok(!/@[a-z0-9-]+\.[a-z]{2,}/i.test(text), "no email addresses");
      assert.ok(!/(api[_-]?key|token|password|secret|bearer)\s*["':=]/i.test(text), "nothing secret-shaped");
      const result = json.nodes.find((n: any) => n.name === "What it would do");
      const sent = result.parameters.assignments.assignments.find((a: any) => a.name === "sent");
      assert.equal(sent.value, false);
      assert.ok(json.nodes.some((n: any) => n.type === "n8n-nodes-base.noOp"));
    });
    if (business) {
      it(`${json.name}: marked not authorised for live use`, () => {
        assert.equal(json.meta.missionControl.authorisedForLiveUse, false);
        assert.match(json.name, /not authorised for live use/);
        assert.match(text, /NOT AUTHORISED FOR LIVE USE/);
      });
    }
  }
});
