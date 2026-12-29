import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { ipcRenderer } from "./harness/electron";
import { chooseModel, newSession, openCakeChat, openSettings } from "./harness/navigation";
import { type RunningCake, startCake } from "./harness/start-cake";

const settings = () => within(screen.getByRole("region", { name: "Model Presets" }));
const card = (name: string) => within(settings().getByText(name).closest("article")!);
const shownNames = () =>
  settings()
    .getAllByRole("article")
    .map((article) => article.querySelector("strong")!.textContent);
const promptField = () => settings().getByRole<HTMLTextAreaElement>("textbox", { name: /^Prompt/ });

async function submitPreset(cake: RunningCake, name: string, prompt?: string) {
  const { user } = cake;
  await user.click(settings().getByRole("button", { name: "New preset" }));
  await user.type(settings().getByRole("textbox", { name: "Name" }), name);
  await user.click(settings().getByRole("button", { name: "Preset model" }));
  await chooseModel(cake, "Fixture model");
  if (prompt) await user.type(promptField(), prompt);
  await user.click(settings().getByRole("button", { name: "Save preset" }));
  await settings().findByText(name);
}

async function createPreset(cake: RunningCake, name: string, prompt?: string) {
  await submitPreset(cake, name, prompt);
  // The row appears at once and gets its lasting id when the preset is saved.
  await waitFor(async () => {
    const saved = (await cake.savedState()).modelPresets.map(({ id }) => id);
    expect(saved).toContain(settings().getByText(name).closest("article")!.dataset.presetId);
  });
}

it("saves model presets and keeps them when their model is gone", async () => {
  const cake = await startCake({ defaultModel: false });
  const { user } = cake;
  expect((await cake.savedState()).modelPresets).toEqual([]);

  await openSettings(cake);
  await createPreset(cake, "Plain");
  await createPreset(cake, "Concise", "Keep answers concise.");
  await createPreset(cake, "Temporary");
  await user.click(card("Temporary").getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(shownNames()).toEqual(["Plain", "Concise"]));

  await user.click(card("Concise").getByRole("button", { name: "Edit" }));
  const name = await settings().findByRole("textbox", { name: "Name" });
  await user.clear(name);
  await user.type(name, "Concise and calm");
  await user.click(settings().getByRole("button", { name: "Save preset" }));
  await settings().findByText("Concise and calm");
  // The first preset became the default by itself.
  await card("Plain").findByRole("button", { name: "Default", pressed: true });
  await user.click(card("Concise and calm").getByRole("button", { name: "Set default" }));
  await card("Concise and calm").findByRole("button", { name: "Default", pressed: true });

  // Choices show at once and are saved right after.
  await waitFor(async () => {
    const { modelPresets, defaultModelPresetId } = await cake.savedState();
    expect(modelPresets.find(({ id }) => id === defaultModelPresetId)?.name).toBe(
      "Concise and calm",
    );
  });
  const before = await cake.savedState();
  const [plain, concise] = before.modelPresets;
  expect(before.modelPresets).toHaveLength(2);
  expect(concise).toMatchObject({
    id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    name: "Concise and calm",
    provider: "fixture",
    modelId: "fixture-model",
  });
  expect(before.defaultModelPresetId).toBe(concise!.id);
  expect(await readFile(concise!.promptFile!, "utf8")).toBe("Keep answers concise.");

  // The provider disappears, as when its extension or sign-in is removed.
  await rm(join(cake.folders.piAgent, "models.json"));
  await cake.restart();
  expect(await cake.savedState()).toMatchObject({
    modelPresets: before.modelPresets,
    defaultModelPresetId: concise!.id,
  });

  await newSession(cake);
  const chosenModel = () => screen.getByRole("button", { name: "Model configuration" });
  await waitFor(() => expect(chosenModel().textContent).toContain("Concise and calm"));
  await openCakeChat(cake);
  await screen.findByRole("combobox", { name: "Message Cake Chat" });
  await waitFor(() => expect(chosenModel().textContent).toContain("Concise and calm"));

  await openSettings(cake);
  await waitFor(() => card("Concise and calm").getByText("Model unavailable"));
  await user.click(card("Concise and calm").getByRole("button", { name: "Edit" }));
  await waitFor(() => expect(promptField().value).toBe("Keep answers concise."));
  await user.clear(promptField());
  await user.type(promptField(), "Explain deeply.");
  await user.click(settings().getByRole("button", { name: "Save preset" }));
  await waitFor(async () =>
    expect(await readFile(concise!.promptFile!, "utf8")).toBe("Explain deeply."),
  );

  const grip = card("Concise and calm").getByRole("button", {
    name: "Drag to reorder Concise and calm",
  });
  expect(grip.draggable).toBe(true);
  const carried = new Map<string, string>();
  const dataTransfer = {
    get types() {
      return [...carried.keys()];
    },
    setData: (type: string, value: string) => carried.set(type, value),
    getData: (type: string) => carried.get(type) ?? "",
  };
  const target = settings().getByText("Plain").closest("article")!;
  fireEvent.dragStart(grip, { dataTransfer });
  expect(fireEvent.dragOver(target, { dataTransfer }), "the row refuses the drop").toBe(false);
  fireEvent.drop(target, { dataTransfer });
  await waitFor(() => expect(shownNames()).toEqual(["Concise and calm", "Plain"]));
  await waitFor(async () =>
    expect((await cake.savedState()).modelPresets.map(({ id }) => id)).toEqual([
      concise!.id,
      plain!.id,
    ]),
  );
});

const savedDefault = async (cake: RunningCake) => {
  const { modelPresets, defaultModelPresetId } = await cake.savedState();
  return modelPresets.find(({ id }) => id === defaultModelPresetId)?.name;
};

/** Keeps the window's next request of this kind from reaching the main process until released. */
function holdRequest(method: string) {
  const send = ipcRenderer.send;
  let held: (() => void) | undefined;
  const spy = vi.spyOn(ipcRenderer, "send").mockImplementation((channel, message) => {
    if (!held && JSON.stringify(message).includes(`"${method}"`))
      held = () => send(channel, message);
    else send(channel, message);
  });
  onTestFinished(() => spy.mockRestore());
  return {
    async release() {
      await waitFor(() => expect(held, `the window sends ${method}`).toBeDefined());
      held!();
    },
  };
}

it("keeps a press on a new preset that gets its lasting id before the release", async () => {
  const cake = await startCake();
  await openSettings(cake);
  const save = holdRequest("modelPresets.create");
  await submitPreset(cake, "Fresh");
  const shownId = () => settings().getByText("Fresh").closest("article")!.dataset.presetId;
  const button = () => card("Fresh").getByRole("button", { name: "Set default" });
  const firstId = shownId();
  await cake.user.pointer({ keys: "[MouseLeft>]", target: button() });
  await save.release();
  await waitFor(() => expect(shownId()).not.toBe(firstId));
  await cake.user.pointer({ keys: "[/MouseLeft]", target: button() });
  await waitFor(async () => expect(await savedDefault(cake)).toBe("Fresh"));
});

it("saves every preset change made right before quitting", async () => {
  const cake = await startCake();
  await openSettings(cake);
  await submitPreset(cake, "Late");
  // Without waiting: this change is queued behind the creation.
  card("Late").getByRole("button", { name: "Set default" }).click();
  await cake.restart();
  expect(await savedDefault(cake)).toBe("Late");
});
