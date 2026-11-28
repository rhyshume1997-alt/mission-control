import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PHASE1_INTEGRATION_LIVE,
  VRAM_TOTAL_GB,
  applyPreset,
  backupDraftSchema,
  capabilityRegister,
  canRemoveDevice,
  classifyFreshness,
  commandAllowed,
  cpuAlert,
  cycleSpan,
  defaultDevices,
  defaultLayout,
  demoAutomations,
  demoHealth,
  demoWorkstation,
  endpointReminderOk,
  markLabel,
  moveItem,
  registerInvariantErrors,
  safeHttpUrl,
  sanitizeLayout,
  toggleVisible,
} from "./model.ts";

describe("capability register", () => {
  it("has no live infrastructure integrations in phase 1", () => {
    assert.equal(PHASE1_INTEGRATION_LIVE, false);
    assert.deepEqual(registerInvariantErrors(capabilityRegister), []);
    assert.ok(capabilityRegister.length >= 30);
    const connected = capabilityRegister.filter((entry) => entry.status === "live_browser");
    assert.deepEqual(
      connected.map((entry) => entry.id).sort(),
      ["browser-link", "wake-lock"],
    );
  });
});

describe("demonstration telemetry", () => {
  it("stays inside the published ranges and never exceeds VRAM", () => {
    for (let tick = 0; tick < 48; tick += 1) {
      const sample = demoWorkstation(tick);
      assert.ok(sample.cpu >= 18 && sample.cpu <= 62);
      assert.ok(sample.cpuTemp >= 48 && sample.cpuTemp <= 70);
      assert.ok(sample.gpu >= 6 && sample.gpu <= 48);
      assert.ok(sample.gpuTemp >= 42 && sample.gpuTemp <= 66);
      assert.ok(sample.vram >= 5.1 && sample.vram <= 9.7);
      assert.ok(sample.vram < VRAM_TOTAL_GB);
      assert.ok(sample.ram >= 28 && sample.ram <= 52);
      assert.ok(sample.netIn >= 0 && sample.netIn <= 80);
      assert.ok(sample.netOut >= 0 && sample.netOut <= 18);
    }
  });

  it("is deterministic and labels sample automations", () => {
    assert.deepEqual(demoWorkstation(3), demoWorkstation(3));
    assert.equal(demoHealth(1).length, 24);
    for (const row of demoAutomations(2)) {
      assert.ok(row.name.startsWith("sample:"));
    }
  });
});

describe("freshness and commands", () => {
  const now = 1_700_000_000_000;

  it("classifies missing, current, and stale readings", () => {
    assert.equal(classifyFreshness(null, now), "none");
    assert.equal(classifyFreshness(now - 60_000, now), "current");
    assert.equal(classifyFreshness(now - 11 * 60_000, now), "stale");
    assert.equal(markLabel("demonstration", "stale"), "Stale · simulated");
    assert.equal(markLabel("none", "none"), "Unavailable");
    assert.equal(markLabel("browser", "current"), "Live");
    assert.equal(markLabel("collector", "current"), "Collector");
    assert.equal(markLabel("collector", "stale"), "Stale · collector");
    assert.equal(markLabel("record", "current"), "Recorded");
  });

  it("refuses commands unless every gate is open, which phase 1 never is", () => {
    assert.equal(
      commandAllowed({
        adminUnlocked: true,
        integrationLive: PHASE1_INTEGRATION_LIVE,
        explicitlyConfirmed: true,
      }),
      false,
    );
    assert.equal(
      commandAllowed({
        adminUnlocked: true,
        integrationLive: true,
        explicitlyConfirmed: true,
      }),
      true,
    );
    assert.equal(
      commandAllowed({
        adminUnlocked: false,
        integrationLive: true,
        explicitlyConfirmed: true,
      }),
      false,
    );
  });

  it("does not fire CPU alerts without a signal", () => {
    assert.equal(cpuAlert(null, 80, "none").fired, false);
    assert.equal(cpuAlert(91, 80, "demonstration").fired, true);
    assert.match(cpuAlert(91, 80, "demonstration").message, /Demonstration only/);
    assert.equal(cpuAlert(20, 80, "demonstration").fired, false);
  });
});

describe("layout", () => {
  it("reorders, hides, widens, and restores presets", () => {
    const start = defaultLayout();
    const moved = moveItem(start, "compute", -1);
    assert.equal(moved[0]?.id, "compute");
    assert.equal(moveItem(start, "fleet", -1)[0]?.id, "fleet");
    const hidden = toggleVisible(start, "github");
    assert.equal(hidden.find((item) => item.id === "github")?.visible, false);
    const wide = cycleSpan(start, "memory");
    assert.equal(wide.find((item) => item.id === "memory")?.span, 2);
    const compact = applyPreset("compact");
    assert.deepEqual(
      compact.filter((item) => item.visible).map((item) => item.id),
      ["fleet", "alerts", "models", "health"],
    );
  });

  it("drops unknown widgets and appends missing ones", () => {
    const sanitized = sanitizeLayout([
      { id: "alerts", visible: true, span: 1 },
      { id: "not-real", visible: true, span: 2 },
      { id: "alerts", visible: false, span: 1 },
    ]);
    assert.equal(sanitized[0]?.id, "alerts");
    assert.equal(sanitized.length, defaultLayout().length);
    assert.ok(sanitized.every((item) => defaultLayout().some((row) => row.id === item.id)));
  });
});

describe("input boundaries", () => {
  it("rejects unsafe links, secrets, and protected deletes", () => {
    assert.equal(safeHttpUrl("javascript:alert(1)"), null);
    assert.equal(safeHttpUrl("https://user:pass@example.com"), null);
    assert.equal(safeHttpUrl("https://example.com/path"), "https://example.com/path");
    assert.equal(endpointReminderOk("http://127.0.0.1:11434"), true);
    assert.equal(endpointReminderOk("http://host/token=abc"), false);
    assert.equal(endpointReminderOk(""), true);
    assert.equal(canRemoveDevice({ protected: true }), false);
    assert.equal(canRemoveDevice({ protected: false }), true);
    assert.equal(backupDraftSchema.safeParse({ target: "", result: "success", note: "" }).success, false);
    assert.equal(
      backupDraftSchema.safeParse({ target: "Lenovo SSD", result: "untested", note: "manual" }).success,
      true,
    );
  });

  it("keeps the known machines in the default registry", () => {
    const ids = defaultDevices().map((device) => device.id);
    assert.deepEqual(ids, ["workstation", "lenovo", "tab-a8", "iphone"]);
    assert.equal(defaultDevices().find((device) => device.id === "lenovo")?.provision, "not_provisioned");
  });
});
