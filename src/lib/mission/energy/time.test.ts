import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { addDays, dayInfo, daySlots, londonDate, londonOffsetMinutes, londonParts, londonToUtc, localHHMM, monthBounds, HOUR_MS } from "./time.ts";

describe("Europe/London time", () => {
  it("uses GMT in winter and BST in summer", () => {
    assert.equal(londonOffsetMinutes(Date.parse("2026-01-15T12:00:00Z")), 0);
    assert.equal(londonOffsetMinutes(Date.parse("2026-07-15T12:00:00Z")), 60);
    assert.equal(londonParts(Date.parse("2026-07-15T23:30:00Z")).date, "2026-07-16", "23:30 UTC is already tomorrow in BST");
    assert.equal(londonParts(Date.parse("2026-01-15T23:30:00Z")).date, "2026-01-15");
  });

  it("changes offset exactly at 01:00 UTC on the last Sundays of March and October (2026)", () => {
    assert.equal(londonOffsetMinutes(Date.parse("2026-03-29T00:59:59Z")), 0);
    assert.equal(londonOffsetMinutes(Date.parse("2026-03-29T01:00:00Z")), 60);
    assert.equal(londonOffsetMinutes(Date.parse("2026-10-25T00:59:59Z")), 60);
    assert.equal(londonOffsetMinutes(Date.parse("2026-10-25T01:00:00Z")), 0);
  });

  it("the spring day has 23 hours and 46 half-hour slots", () => {
    const d = dayInfo("2026-03-29");
    assert.equal(d.hours, 23);
    assert.equal(d.slots, 46);
    assert.equal(d.startMs, Date.parse("2026-03-29T00:00:00Z"));
    assert.equal(d.endMs, Date.parse("2026-03-29T23:00:00Z"));
    assert.equal(daySlots("2026-03-29").length, 46);
    const labels = daySlots("2026-03-29").map(localHHMM);
    assert.ok(!labels.includes("01:00") && !labels.includes("01:30"), "the skipped hour has no slots");
    assert.equal(labels[1], "00:30");
    assert.equal(labels[2], "02:00");
  });

  it("the autumn day has 25 hours and 50 half-hour slots, with 01:00 and 01:30 twice", () => {
    const d = dayInfo("2026-10-25");
    assert.equal(d.hours, 25);
    assert.equal(d.slots, 50);
    assert.equal(d.startMs, Date.parse("2026-10-24T23:00:00Z"));
    assert.equal(d.endMs, Date.parse("2026-10-26T00:00:00Z"));
    const labels = daySlots("2026-10-25").map(localHHMM);
    assert.equal(labels.filter((l) => l === "01:00").length, 2);
    assert.equal(labels.filter((l) => l === "01:30").length, 2);
    assert.equal(labels.length, 50);
  });

  it("an ordinary day has 24 hours, and the days either side of a change are normal", () => {
    for (const date of ["2026-03-28", "2026-03-30", "2026-10-24", "2026-10-26", "2026-06-21", "2026-12-25"]) assert.equal(dayInfo(date).hours, 24, date);
  });

  it("days chain with no gap or overlap across both changes", () => {
    for (const start of ["2026-03-27", "2026-10-23"]) {
      let date = start;
      let prevEnd = dayInfo(date).startMs;
      for (let i = 0; i < 6; i++) {
        const d = dayInfo(date);
        assert.equal(d.startMs, prevEnd, date);
        prevEnd = d.endMs;
        date = addDays(date, 1);
      }
    }
  });

  it("a London wall time in the skipped hour does not exist; one in the repeated hour has two instants", () => {
    assert.equal(londonToUtc(2026, 3, 29, 1, 30), null);
    assert.equal(londonToUtc(2026, 3, 29, 2, 0), Date.parse("2026-03-29T01:00:00Z"));
    const first = londonToUtc(2026, 10, 25, 1, 30)!;
    const second = londonToUtc(2026, 10, 25, 1, 30, true)!;
    assert.equal(second - first, HOUR_MS);
    assert.equal(first, Date.parse("2026-10-25T00:30:00Z"));
    assert.equal(londonToUtc(2026, 10, 25, 12, 0), Date.parse("2026-10-25T12:00:00Z"));
    assert.equal(londonToUtc(2026, 7, 1, 12, 0), Date.parse("2026-07-01T11:00:00Z"), "noon BST is 11:00 UTC");
  });

  it("also handles other years' changes (2025 and 2027)", () => {
    assert.equal(dayInfo("2025-03-30").hours, 23);
    assert.equal(dayInfo("2025-10-26").hours, 25);
    assert.equal(dayInfo("2027-03-28").hours, 23);
    assert.equal(dayInfo("2027-10-31").hours, 25);
  });

  it("works out which London day an instant belongs to around midnight", () => {
    assert.equal(londonDate(Date.parse("2026-06-30T22:59:59Z")), "2026-06-30");
    assert.equal(londonDate(Date.parse("2026-06-30T23:00:00Z")), "2026-07-01");
    assert.equal(londonDate(Date.parse("2026-03-29T23:00:00Z")), "2026-03-30");
  });

  it("month bounds are real instants and know the day count", () => {
    const march = monthBounds(Date.parse("2026-03-15T12:00:00Z"));
    assert.equal(march.days, 31);
    assert.equal(march.endMs - march.startMs, (31 * 24 - 1) * HOUR_MS, "March 2026 is one hour short");
    const oct = monthBounds(Date.parse("2026-10-15T12:00:00Z"));
    assert.equal(oct.endMs - oct.startMs, (31 * 24 + 1) * HOUR_MS, "October 2026 is one hour long");
    assert.equal(monthBounds(Date.parse("2026-02-10T12:00:00Z")).days, 28);
    assert.equal(monthBounds(Date.parse("2028-02-10T12:00:00Z")).days, 29);
    assert.equal(monthBounds(Date.parse("2026-12-31T12:00:00Z")).days, 31);
  });

  it("rejects bad dates", () => {
    assert.throws(() => dayInfo("2026-02-30"), RangeError);
    assert.throws(() => dayInfo("26-1-1"), RangeError);
  });
});
