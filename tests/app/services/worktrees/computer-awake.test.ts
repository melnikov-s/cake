import { expect, it } from "vitest";
import { isFullyAwake } from "../../../../src/services/worktrees/computer-awake";

it.each([
  ["a real wake", "CPU Graphics Audio Network ", true],
  ["a dark wake", "CPU Network ", false],
  ["a dark wake without network", "CPU ", false],
])("tells from what macOS has turned on whether it is %s", (_what, capabilities, awake) => {
  expect(
    isFullyAwake(`Current System Capabilities are: ${capabilities}\nCurrent Power State: 4\n`),
  ).toBe(awake);
});

it("does not guess from output that it does not know", () => {
  expect(isFullyAwake("Usage: pmset <options>\n")).toBeUndefined();
});
