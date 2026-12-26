import { describe, expect, it } from "vitest";
import {
  describeModelSettings,
  type ModelCapabilities,
  type ModelSettingValues,
} from "../../../src/renderer/lib/model-settings";

const none: ModelSettingValues = { thinkingLevel: "off", fastMode: false };
const rows = (capabilities: ModelCapabilities, values = none) =>
  describeModelSettings(capabilities, values).settings.map(
    ({ label, control, value, unset, unavailable }) => ({
      label,
      control,
      value,
      unset,
      unavailable,
    }),
  );
const field = { id: "field", label: "Field" };
const effort = { id: "reasoning_effort", label: "Reasoning", type: "select" as const };

describe("describeModelSettings", () => {
  it("puts effort first under one label, then Fast mode, then the other options", () => {
    const options = [
      { ...field, type: "string" as const },
      { ...effort, choices: ["low", "high"], default: "high" },
    ];
    expect(rows({ options }).map(({ label }) => label)).toEqual(["Effort", "Field"]);
    expect(rows({ options })[0]).toMatchObject({ value: "", unset: "Default (High)" });
    expect(
      rows({ thinkingLevels: ["off", "high"], fastMode: true }).map(({ label }) => label),
    ).toEqual(["Effort", "Fast mode"]);
  });

  it("does not guess the level behind an unset effort", () => {
    expect(rows({ options: [{ ...effort, choices: ["low"] }] })[0]?.unset).toBe("Default");
  });

  it.each([
    ["a Pi model that cannot reason", { thinkingLevels: ["off"] }],
    ["an integration model without levels", { options: [{ ...effort, choices: [] }] }],
    ["a model that says nothing", {}],
  ] satisfies [string, ModelCapabilities][])("has no effort for %s", (_case, capabilities) => {
    expect(describeModelSettings(capabilities, none)).toEqual({ effort: undefined, settings: [] });
  });

  it("keeps an effort that is not a list of levels as an ordinary option", () => {
    const thinking = { id: "thinking", label: "Thinking", type: "boolean" as const };
    const levels = { ...effort, choices: ["low"] };
    expect(rows({ options: [thinking, levels] }).map(({ label }) => label)).toEqual([
      "Effort",
      "Thinking",
    ]);
  });

  it("names a chosen level that is no longer offered", () => {
    expect(rows({ thinkingLevels: ["low"] }, { ...none, thinkingLevel: "max" })[0]).toMatchObject({
      value: "max",
      unavailable: "Max",
    });
    expect(
      rows(
        { options: [{ ...effort, choices: ["low"] }] },
        { ...none, options: { [effort.id]: "max" } },
      )[0],
    ).toMatchObject({ value: "max", unavailable: "Max" });
  });

  it.each([
    ["string", "text", "staging", "staging"],
    ["number", "number", "1.5", 1.5],
    ["boolean", "choice", "false", false],
  ] as const)("reads and writes a %s option", (type, control, text, stored) => {
    const [setting] = describeModelSettings({ options: [{ ...field, type }] }, none).settings;
    expect(setting?.control).toBe(control);
    expect(setting?.change(text).options).toEqual({ field: stored });
    const [filled] = describeModelSettings(
      { options: [{ ...field, type }] },
      { ...none, options: { field: stored, other: 1 } },
    ).settings;
    expect(filled?.value).toBe(text);
    expect(filled?.change("").options).toEqual({ other: 1 });
  });

  it("masks a credential", () => {
    expect(rows({ options: [{ ...field, type: "string", secret: true }] })[0]?.control).toBe(
      "secret",
    );
  });
});
