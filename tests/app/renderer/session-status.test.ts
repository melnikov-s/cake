import { describe, expect, it } from "vitest";
import { fittingStatusCount, sessionStatusLabel } from "../../../src/renderer/lib/session-status";

describe("sessionStatusLabel", () => {
  const names = ["acme-cloud", "Acme"];

  it.each([
    ["acme.env", "env"],
    ["ACME:build.state", "build.state"],
    ["acme-cloud/region", "region"],
    ["acmeology.env", "acmeology.env"],
    ["other.env", "other.env"],
  ])("reads %s as %s", (key, label) => {
    expect(sessionStatusLabel(key, names)).toBe(label);
  });

  it("has no label when the key only repeats the integration's name", () => {
    expect(sessionStatusLabel("acme", names)).toBeUndefined();
    expect(sessionStatusLabel("acme.", names)).toBeUndefined();
  });

  it("keeps the whole key when no integration is named", () => {
    expect(sessionStatusLabel("pi-lens", [])).toBe("pi-lens");
  });
});

describe("fittingStatusCount", () => {
  const badge = 30;

  it("shows everything that fits exactly, without reserving room for the count", () => {
    expect(fittingStatusCount(300, [100, 100, 100], badge)).toBe(3);
  });

  it("makes room for the count once something is hidden", () => {
    expect(fittingStatusCount(299, [100, 100, 100], badge)).toBe(2);
    expect(fittingStatusCount(229, [100, 100, 100], badge)).toBe(1);
  });

  it("truncates the next status only while a readable part of it fits", () => {
    expect(fittingStatusCount(100 + 120, [100, 256], badge)).toBe(2);
    expect(fittingStatusCount(100 + 119, [100, 256], badge)).toBe(1);
    // A third, still hidden status needs its count as well.
    expect(fittingStatusCount(100 + 120, [100, 256, 50], badge)).toBe(1);
    expect(fittingStatusCount(100 + 120 + badge, [100, 256, 50], badge)).toBe(2);
  });

  it("leaves only the count in the narrowest panes", () => {
    expect(fittingStatusCount(32, [100, 100], badge)).toBe(0);
  });

  it("does not collapse a pane that has not been laid out", () => {
    expect(fittingStatusCount(0, [100, 100], badge)).toBe(2);
  });
});
