/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import type { ModelOption } from "../../../src/contracts/conversations/session-contract";
import type { SpeechEndModel, SpeechEndStatus } from "../../../src/contracts/dictation/speech-end";
import type { NonChatModel } from "../../../src/contracts/models/non-chat-model-catalog";
import type { Client } from "../../../src/renderer/client/Client";
import { SettingsPage } from "../../../src/renderer/components/settings-page";
import { createRendererStoreFixture } from "./renderer-store-fixture";

// One provider offers the same model as a classifier and for chat.
const both = {
  provider: "openai",
  providerName: "OpenAI",
  id: "quick",
  name: "Quick",
  authenticated: true,
  available: true,
};
const chatModel: ModelOption = {
  ...both,
  reasoning: true,
  availableThinkingLevels: ["off", "low"],
  input: ["text"],
  authTypes: ["api_key"],
};
const classifier: NonChatModel = {
  ...both,
  type: "classifier",
  input: ["text"],
  authTypes: ["api_key"],
};

async function renderSettings(
  saved?: SpeechEndModel,
  paused: SpeechEndStatus["paused"] = null,
  classifiers: readonly NonChatModel[] = [
    classifier,
    { ...classifier, id: "locked", name: "Locked", available: false },
    { ...classifier, id: "painter", name: "Painter", type: "image" },
  ],
) {
  const setSpeechEndModel = vi.fn<Client["workspaces"]["setSpeechEndModel"]>(async (model) => ({
    ...defaultApplicationState(),
    ...(model ? { speechEndModel: model } : null),
  }));
  const fixture = createRendererStoreFixture({
    client: {
      workspaces: {
        setSpeechEndModel,
        speechEndStatus: async () => ({ paused, episode: 1 }),
      },
      models: { list: async () => [chatModel], refresh: async () => undefined },
      nonChatModels: { list: async () => [...classifiers] },
    },
  });
  const { root } = fixture;
  root.settingsStore.applyApplicationState(0, {
    ...defaultApplicationState(),
    ...(saved ? { speechEndModel: saved } : null),
  });
  await root.modelCatalogStore.ensureLoaded();
  act(() => {
    root.settingsStore.selectPage("models");
    root.navigationStore.showSettings();
  });
  const view = render(<SettingsPage settings={root.settingsStore} />);
  return {
    user: userEvent.setup(),
    setSpeechEndModel,
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}
const button = () => screen.getByRole("button", { name: "End-of-speech model" });
const saves = (save: ReturnType<typeof vi.fn<Client["workspaces"]["setSpeechEndModel"]>>) =>
  save.mock.calls.map(([model]) => model);

afterEach(cleanup);

it("offers classifiers and chat models in one list, and can be turned off", async () => {
  using f = await renderSettings();
  expect(button().textContent).toContain("Off");
  await f.user.click(button());
  const picker = within(screen.getByRole("dialog", { name: "End-of-speech model" }));
  expect(picker.queryByText("Locked")).toBeNull();
  expect(picker.queryByText("Painter")).toBeNull();
  await f.user.click(picker.getByRole("button", { name: /Quick.*Classifier, openai\/quick/ }));
  await f.user.click(screen.getByRole("button", { name: "Apply" }));
  const judge: SpeechEndModel = { kind: "classifier", provider: "openai", modelId: "quick" };
  await waitFor(() => expect(saves(f.setSpeechEndModel)).toEqual([judge]));
  expect(button().textContent).toContain("Quick");

  await f.user.click(button());
  await f.user.click(screen.getByRole("button", { name: "Change model" }));
  await f.user.click(screen.getByRole("button", { name: /Quick.*Chat model, openai\/quick/ }));
  await f.user.click(screen.getByRole("button", { name: "Apply" }));
  await waitFor(() =>
    expect(saves(f.setSpeechEndModel)[1]).toEqual({
      ...judge,
      kind: "chat",
      thinkingLevel: "off",
    }),
  );

  await f.user.click(button());
  await f.user.click(screen.getByRole("button", { name: "Turn off" }));
  await waitFor(() => expect(saves(f.setSpeechEndModel)[2]).toBeUndefined());
  expect(button().textContent).toContain("Off");
});

it("says why the model is not used at the moment", async () => {
  using _f = await renderSettings(
    { kind: "classifier", provider: "openai", modelId: "quick" },
    "no-credit",
  );
  expect(await screen.findByText(/Its provider has no credit left/)).toBeTruthy();
});

it("says that the chosen model is gone", async () => {
  using _f = await renderSettings(
    { kind: "classifier", provider: "openai", modelId: "quick" },
    null,
    [],
  );
  expect(await screen.findByText(/It isn’t available any more/)).toBeTruthy();
});
