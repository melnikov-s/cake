/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelPicker, type ModelPickerProps } from "../../../src/renderer/components/model-picker";
import { configurationModel, effortLevels } from "./chat-configuration-workflow-fixture";

const levels = ["low", "medium", "high", "xhigh", "max"] as const;
const effort = { id: "effort", type: "select" as const, label: "Effort", choices: [...levels] };
const pi = configurationModel({ name: "Pi model", availableThinkingLevels: [...levels] });
const plain = configurationModel({
  id: "plain",
  name: "Plain model",
  availableThinkingLevels: ["off"],
});
const claude = configurationModel({
  integration: "claude",
  provider: "claude",
  id: "opus",
  name: "Claude model",
  availableThinkingLevels: [],
  options: [effort],
});
const names: Record<string, string> = { pi: "Pi", claude: "Claude" };

/** Both kinds of model in one dialog, as in a draft. */
function open(value: ModelPickerProps["value"], models = { pi, claude }) {
  const onSelect = vi.fn<ModelPickerProps["onSelect"]>();
  render(
    <ModelPicker
      open
      value={value}
      owner={(integration) => ({ name: names[integration] ?? integration })}
      groups={() => [
        { id: "openai", name: "OpenAI", models: [models.pi, plain] },
        { id: "claude", name: "Claude", integration: "claude", models: [models.claude] },
      ]}
      onSelect={onSelect}
    />,
  );
  return { onSelect, dialog: within(screen.getByRole("dialog")), user: userEvent.setup() };
}
const current = {
  pi: { provider: pi.provider, modelId: pi.id, thinkingLevel: "high" as const },
  claude: {
    integration: "claude",
    provider: claude.provider,
    modelId: claude.id,
    options: { effort: "high" },
  },
};

/** The dialog's markup without what may differ: generated IDs, names and the way back to Default. */
function anatomy() {
  const dialog = screen.getByRole("dialog").cloneNode(true) as HTMLElement;
  dialog.querySelector('option[value=""]')?.remove();
  for (const element of dialog.querySelectorAll("[id], [for]")) {
    element.removeAttribute("id");
    element.removeAttribute("for");
  }
  return dialog.innerHTML
    .replaceAll(/Pi model|Claude model/g, "MODEL")
    .replaceAll(/Pi: |Claude: /g, "OWNER: ")
    .replaceAll(/openai\/gpt-5|claude\/opus/g, "ID");
}
afterEach(cleanup);

describe("Model dialog for Pi and integration models", () => {
  it("renders the same effort levels the same way for a selected model", () => {
    open(current.pi);
    expect(effortLevels()).toEqual(["Low", "Medium", "High", "Xhigh", "Max"]);
    expect(screen.getByLabelText("Effort")).toHaveProperty("value", "high");
    const expected = anatomy();
    cleanup();
    open(current.claude);
    expect(effortLevels()).toEqual(["Default", "Low", "Medium", "High", "Xhigh", "Max"]);
    expect(screen.getByLabelText("Effort")).toHaveProperty("value", "high");
    expect(anatomy()).toBe(expected);
  });

  it("renders the same effort levels the same way for a newly picked model", async () => {
    const pick = async (name: RegExp) => {
      const { dialog, user } = open(undefined);
      await user.click(dialog.getByRole("button", { name }));
      await user.selectOptions(dialog.getByLabelText("Effort"), "Max");
      const result = anatomy();
      cleanup();
      return result;
    };
    expect(await pick(/^Claude model/)).toBe(await pick(/^Pi model/));
  });

  it.each([
    ["pi", { thinkingLevel: "low" }],
    ["claude", { options: { effort: "low" } }],
  ] as const)("changes nothing for %s until Apply", async (kind, changed) => {
    const { dialog, onSelect, user } = open(current[kind]);
    const apply = dialog.getByRole("button", { name: "Apply" });
    expect(apply).toHaveProperty("disabled", true);
    await user.selectOptions(dialog.getByLabelText("Effort"), "Low");
    expect(onSelect).not.toHaveBeenCalled();
    await user.click(apply);
    expect(onSelect).toHaveBeenCalledExactlyOnceWith({
      thinkingLevel: "off",
      fastMode: false,
      ...current[kind],
      ...changed,
    });
  });

  it("applies effort and Fast mode together", async () => {
    const { dialog, onSelect, user } = open(current.pi, { pi: { ...pi, fastMode: true }, claude });
    await user.selectOptions(dialog.getByLabelText("Effort"), "Max");
    await user.click(dialog.getByRole("switch", { name: "Fast mode" }));
    await user.click(dialog.getByRole("button", { name: "Apply" }));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith({
      ...current.pi,
      thinkingLevel: "max",
      fastMode: true,
    });
  });

  it("starts at the lowest level when a Pi model cannot turn reasoning off", async () => {
    const { dialog, onSelect, user } = open(undefined);
    await user.click(dialog.getByRole("button", { name: /^Pi model/ }));
    expect(dialog.getByLabelText("Effort")).toHaveProperty("value", "low");
    await user.click(dialog.getByRole("button", { name: "Apply" }));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ thinkingLevel: "low" }));
  });

  it("shows no settings and nothing to apply for a model without any", () => {
    const { dialog } = open({ provider: plain.provider, modelId: plain.id });
    expect(dialog.getByText("Plain model")).toBeTruthy();
    expect(dialog.queryByRole("region", { name: "Model settings" })).toBeNull();
    expect(dialog.queryByRole("button", { name: "Apply" })).toBeNull();
  });
});
