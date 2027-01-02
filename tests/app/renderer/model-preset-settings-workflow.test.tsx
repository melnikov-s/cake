/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import type {
  ModelOption,
  ModelPreset,
} from "../../../src/contracts/conversations/session-contract";
import type { Client } from "../../../src/renderer/client/Client";
import { SettingsPage } from "../../../src/renderer/components/settings-page";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { applyConversationSnapshot } from "../../../src/renderer/reducers/ConversationReducer";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";
import { withTooltip } from "./tooltip-query";

const preset: ModelPreset = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Deep review",
  provider: "openai-codex",
  modelId: "gpt-5.6-sol",
  thinkingLevel: "high",
  fastMode: true,
};
const model: ModelOption = {
  provider: preset.provider,
  providerName: "OpenAI Codex",
  id: preset.modelId,
  name: "GPT-5.6 Sol",
  reasoning: true,
  availableThinkingLevels: ["off", "high"],
  fastMode: true,
  input: ["text"],
  authenticated: true,
  available: true,
  authTypes: ["oauth"],
};
const secondId = "00000000-0000-4000-8000-000000000002";
type Projection = Awaited<ReturnType<Client["modelPresets"]["create"]>>;

async function renderSettings(client: TestClientOverrides = {}, presets: ModelPreset[] = [preset]) {
  const fixture = createRendererStoreFixture({
    client: {
      ...client,
      models: { list: async () => [model], ...client.models },
      modelPresets: { readPrompt: async () => ({ prompt: "" }), ...client.modelPresets },
    },
  });
  fixture.root.settingsStore.applyApplicationState(0, {
    ...defaultApplicationState(),
    modelPresets: presets,
  });
  await fixture.root.modelCatalogStore.ensureLoaded();
  const view = render(<SettingsPage settings={fixture.root.settingsStore} />);
  let applicationRevision = 0;
  return {
    user: userEvent.setup(),
    reloadIntegrations: () => act(async () => fixture.root.modelCatalogStore.integrations.load()),
    async publishPresets(projection: Projection) {
      await act(async () => {
        fixture.root.settingsStore.applyApplicationState(++applicationRevision, {
          ...defaultApplicationState(),
          modelPresets: projection.presets,
          defaultModelPresetId: projection.defaultPresetId,
        });
      });
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}
function row(name: string) {
  const article = screen.getByText(name, { ignore: "option" }).closest("article");
  if (!article) throw new Error(`Missing preset row: ${name}`);
  return within(article);
}
async function rename(user: ReturnType<typeof userEvent.setup>, name: string, next: string) {
  await user.click(row(name).getByRole("button", { name: "Edit" }));
  await user.clear(screen.getByRole("textbox", { name: "Name" }));
  await user.type(screen.getByRole("textbox", { name: "Name" }), next);
  await user.click(screen.getByRole("button", { name: "Save preset" }));
}
afterEach(cleanup);

describe("Model preset settings workflow", () => {
  it("keeps eligibility, defaults and colliding models attached to the chosen owner", async () => {
    const remote = {
      ...preset,
      id: "00000000-0000-4000-8000-000000000002",
      name: "Remote",
      integration: "remote",
    };
    using fixture = await renderSettings(
      {
        integrationPlugins: {
          list: async () => [
            { id: "pi", name: "Pi", builtin: true },
            { id: "remote", name: "Remote engine", builtin: false },
          ],
        },
        models: {
          list: async () => [model, { ...model, integration: "remote", name: "Other model" }],
        },
      },
      [remote, preset],
    );
    await fixture.publishPresets({ presets: [remote, preset], defaultPresetId: remote.id });
    expect(row(remote.name).getByText("Remote engine")).toBeDefined();
    expect(row(preset.name).getByText("Pi")).toBeDefined();
    await fixture.user.click(row(remote.name).getByRole("button", { name: "Edit" }));
    const inForm = (text: string) =>
      screen.getAllByText(text, { ignore: "option" }).filter((label) => label.closest("form"));
    expect(inForm("Remote engine")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Preset model" }).textContent).toContain(
      "Other model",
    );
    await fixture.user.selectOptions(screen.getByLabelText("Integration"), "pi");
    expect(inForm("Pi")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Save preset" })).toHaveProperty("disabled", true);
    await fixture.user.click(screen.getByRole("button", { name: "Cancel" }));
    await fixture.user.click(screen.getByRole("button", { name: "Utility model" }));
    expect(screen.getByRole("button", { name: /GPT-5.6 Sol/ })).toBeDefined();
    expect(screen.queryByRole("button", { name: /Other model/ })).toBeNull();
  });

  it("states what follows an integration default, what stays on Pi, and when sessions cannot use it", async () => {
    const remote = { ...preset, id: secondId, name: "Remote", integration: "remote" };
    let entries = [
      { id: "pi", name: "Pi", builtin: true },
      { id: "remote", name: "Remote engine", builtin: false },
    ];
    const setDefault = vi.fn<Client["modelPresets"]["setDefault"]>(async (id) => ({
      presets: [preset, remote],
      defaultPresetId: id,
    }));
    using fixture = await renderSettings(
      {
        integrationPlugins: { list: async () => entries },
        models: { list: async () => [model, { ...model, integration: "remote" }] },
        modelPresets: { setDefault },
      },
      [preset, remote],
    );
    await fixture.publishPresets({ presets: [preset, remote], defaultPresetId: preset.id });
    expect(screen.queryByText(/need a Pi model/)).toBeNull();

    await fixture.user.click(row(remote.name).getByRole("button", { name: "Set default" }));
    expect(setDefault).toHaveBeenCalledWith(remote.id, expect.anything());
    const scope = await screen.findByText(/need a Pi model/);
    expect(scope.textContent).toContain(
      "“Remote” runs Global Chat, Project Chats, new sessions and their subagents on Remote engine.",
    );
    expect(scope.textContent).toContain(`they start on “${preset.name}”`);
    expect(screen.queryByText(/can’t be used right now/)).toBeNull();

    await fixture.publishPresets({ presets: [remote], defaultPresetId: remote.id });
    expect(screen.getByText(/add a Pi preset for them/)).toBeDefined();

    entries = entries.slice(0, 1);
    await fixture.reloadIntegrations();
    expect(screen.getByText(/can’t be used right now/)).toBeDefined();
    expect(row(remote.name).getByText("Integration unavailable: remote")).toBeDefined();
    expect(row(remote.name).getByRole("button", { name: "Default" })).toBeDefined();
  });

  it("disambiguates plugins with identical display names in the editor", async () => {
    using fixture = await renderSettings({
      integrationPlugins: {
        list: async () => [
          { id: "pi", name: "Pi", builtin: true },
          { id: "first", name: "Shared", builtin: false },
          { id: "second", name: "Shared", builtin: false },
          { id: "third", name: "Pi", builtin: false },
        ],
      },
    });
    await fixture.user.click(screen.getByRole("button", { name: "New preset" }));
    const choice = screen.getByLabelText("Integration");
    expect(within(choice).getByRole("option", { name: "Shared (first)" })).toBeDefined();
    expect(within(choice).getByRole("option", { name: "Pi (third)" })).toBeDefined();
    await fixture.user.selectOptions(choice, "Shared (second)");
    expect(screen.getByText("Shared (second)", { ignore: "option" })).toBeDefined();
  });

  it("shows only the saved preset name while its owner is still loading", async () => {
    using fixture = createRendererStoreFixture();
    fixture.root.settingsStore.applyApplicationState(0, {
      ...defaultApplicationState(),
      modelPresets: [{ ...preset, provider: "", modelId: "", integration: "pending-owner" }],
    });
    const view = render(<SettingsPage settings={fixture.root.settingsStore} />);
    try {
      await userEvent.setup().click(row(preset.name).getByRole("button", { name: "Edit" }));
      expect(screen.getByRole("region", { name: "Model Presets" }).textContent).not.toMatch(
        /pending-owner|integration|sessions only/i,
      );
      expect(screen.getByRole("button", { name: "Save preset" })).toHaveProperty("disabled", true);
    } finally {
      view.unmount();
    }
  });

  it("keeps a removed integration distinct from an identical Pi model until explicitly changed", async () => {
    using fixture = await renderSettings(
      { integrationPlugins: { list: async () => [{ id: "pi", name: "Pi", builtin: true }] } },
      [{ ...preset, integration: "removed" }],
    );
    expect(screen.queryByText("Pi")).toBeNull();
    expect(row(preset.name).getByText("Integration unavailable: removed")).toBeDefined();
    expect(row(preset.name).getByRole("button", { name: "Set default" })).toHaveProperty(
      "disabled",
      true,
    );
    await fixture.user.click(row(preset.name).getByRole("button", { name: "Edit" }));
    expect(screen.getByLabelText("Integration")).toHaveProperty("value", "removed");
    expect(screen.getByRole("button", { name: "Save preset" })).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: "Preset model" })).toBeNull();
  });

  it("edits, copies, preserves on rename, and clears a preset prompt", async () => {
    const original = { ...preset, promptFile: "/cake/prompts/review.md" };
    let prompt = "Be concise.";
    const readPrompt = vi.fn<Client["modelPresets"]["readPrompt"]>(async () => ({
      promptFile: original.promptFile,
      prompt,
    }));
    const update = vi.fn<Client["modelPresets"]["update"]>(async ({ prompt: next, ...value }) => {
      if (next !== undefined) prompt = next;
      return { presets: [value] };
    });
    const create = vi.fn<Client["modelPresets"]["create"]>(async (input) => {
      const value = { ...input };
      delete value.prompt;
      return {
        presets: [
          original,
          {
            ...value,
            promptFile: "/cake/prompts/copy.md",
            id: "00000000-0000-4000-8000-000000000002",
          },
        ],
      };
    });
    using fixture = await renderSettings({ modelPresets: { update, create, readPrompt } }, [
      original,
    ]);
    await fixture.user.click(row(original.name).getByRole("button", { name: "Duplicate" }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: "Be concise." }),
        expect.anything(),
      ),
    );
    await rename(fixture.user, original.name, "Renamed");
    expect(update).toHaveBeenLastCalledWith(
      expect.objectContaining({ prompt: "Be concise." }),
      expect.anything(),
    );
    await fixture.user.click(row("Renamed").getByRole("button", { name: "Edit" }));
    const field = screen.getByRole("textbox", { name: /Prompt \(optional/ });
    expect(field).toHaveProperty("value", "Be concise.");
    expect(screen.getByText(original.promptFile)).toBeDefined();
    expect(readPrompt).toHaveBeenCalledWith({ id: original.id }, expect.anything());
    await fixture.user.clear(field);
    await fixture.user.type(field, "Explain deeply.");
    await fixture.user.click(screen.getByRole("button", { name: "Save preset" }));
    await waitFor(() =>
      expect(update).toHaveBeenLastCalledWith(
        expect.objectContaining({ prompt: "Explain deeply." }),
        expect.anything(),
      ),
    );
    await fixture.user.click(row("Renamed").getByRole("button", { name: "Edit" }));
    await fixture.user.clear(screen.getByRole("textbox", { name: /Prompt \(optional/ }));
    await fixture.user.click(screen.getByRole("button", { name: "Save preset" }));
    await waitFor(() =>
      expect(update).toHaveBeenLastCalledWith(
        expect.objectContaining({ prompt: "" }),
        expect.anything(),
      ),
    );
  });
  it("reports a missing prompt file rather than opening an empty editor", async () => {
    const readPrompt = vi.fn<Client["modelPresets"]["readPrompt"]>(async () => {
      throw new Error("Could not read preset prompt /cake/prompts/missing.md");
    });
    using fixture = await renderSettings({ modelPresets: { readPrompt } }, [
      { ...preset, promptFile: "/cake/prompts/missing.md" },
    ]);
    await fixture.user.click(row(preset.name).getByRole("button", { name: "Edit" }));
    await screen.findByText("Could not read preset prompt /cake/prompts/missing.md");
    expect(screen.queryByRole("textbox", { name: /Prompt \(optional/ })).toBeNull();
  });

  it("creates a named model configuration and edits its authoritative identity", async () => {
    const created = {
      ...preset,
      name: "Focused review",
      thinkingLevel: "off" as const,
      fastMode: false,
    };
    const create = vi.fn<Client["modelPresets"]["create"]>(async () => ({
      presets: [created],
      defaultPresetId: created.id,
    }));
    const update = vi.fn<Client["modelPresets"]["update"]>(async (value) => ({
      presets: [value],
      defaultPresetId: value.id,
    }));
    using fixture = await renderSettings({ modelPresets: { create, update } }, []);
    expect(
      screen.getByText("Your first preset becomes the default model for new chats and sessions."),
    ).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "New preset" }));
    expect(screen.queryByLabelText("Integration")).toBeNull();
    expect(screen.queryByText("Pi")).toBeNull();
    expect(
      screen.getByText(
        "Runs lightweight background tasks such as naming sessions, and answers questions in Settings.",
      ),
    ).toBeDefined();
    await fixture.user.type(screen.getByRole("textbox", { name: "Name" }), "  Focused review  ");
    await fixture.user.click(screen.getByRole("button", { name: "Preset model" }));
    await fixture.user.click(screen.getByRole("button", { name: /GPT-5.6 Sol/ }));
    await fixture.user.click(screen.getByRole("button", { name: "Apply" }));
    await fixture.user.click(screen.getByRole("button", { name: "Save preset" }));
    await screen.findByText("Focused review", { ignore: "option" });
    expect(
      row("Focused review").getByRole("button", { name: "Default", pressed: true }),
    ).toBeDefined();
    expect(create).toHaveBeenCalledWith(
      {
        name: "Focused review",
        provider: preset.provider,
        modelId: preset.modelId,
        thinkingLevel: "off",
        fastMode: false,
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    await rename(fixture.user, "Focused review", "Final review");
    await screen.findByText("Final review", { ignore: "option" });
    expect(update).toHaveBeenCalledWith(
      { ...created, name: "Final review" },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("uses the preset as the only default and hides the empty Current chat section", async () => {
    const setDefault = vi.fn<Client["modelPresets"]["setDefault"]>(async (id) => ({
      presets: [preset],
      defaultPresetId: id,
    }));
    const remove = vi.fn<Client["modelPresets"]["remove"]>(async () => ({ presets: [] }));
    using fixture = await renderSettings({ modelPresets: { setDefault, remove } });
    expect(withTooltip("Use for new conversations")).not.toHaveLength(0);
    expect(screen.queryByText("Pi")).toBeNull();
    await fixture.user.click(row(preset.name).getByRole("button", { name: "Set default" }));
    expect(await screen.findByRole("button", { name: "Default", pressed: true })).toBeDefined();
    await waitFor(() =>
      expect(setDefault).toHaveBeenCalledWith(
        preset.id,
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    expect(screen.queryByRole("heading", { name: "Current chat" })).toBeNull();
    expect(screen.queryByText("Default agent model")).toBeNull();
    expect(screen.queryByText(/Open a project or start a one-off chat/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear default" })).toBeNull();
    await fixture.user.click(row(preset.name).getByRole("button", { name: "Delete" }));
    await screen.findByText(
      "Your first preset becomes the default model for new chats and sessions.",
    );
    expect(remove).toHaveBeenCalledWith(
      preset.id,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("keeps the current permanent chat's model configuration unchanged even with plugins", async () => {
    using fixture = createRendererStoreFixture({
      client: {
        integrationPlugins: {
          list: async () => [
            { id: "pi", name: "Pi", builtin: true },
            { id: "extra", name: "Extra", builtin: false },
          ],
        },
      },
    });
    await fixture.root.modelCatalogStore.integrations.load();
    await fixture.root.navigationStore.openCakeChat(CAKE_CHAT_SESSION_ID);
    const chat = fixture.root.cakeChatCollectionStore.activeSession!;
    applyConversationSnapshot(chat.model, {
      sessionId: CAKE_CHAT_SESSION_ID,
      sessionFile: "/cake/coordinator.sqlite",
      model: { provider: model.provider, id: model.id, name: model.name },
      models: [model],
      parts: [],
      thinkingLevel: "high",
      availableThinkingLevels: ["off", "high"],
      streaming: false,
      diagnostics: [],
      commands: [],
      compatibility: { resources: [], diagnostics: [] },
      extensionUi: { statuses: [] },
      tree: [],
    });
    const view = render(<SettingsPage settings={fixture.root.settingsStore} />);
    try {
      const current = screen.getByRole("region", { name: "Current chat" });
      expect(within(current).getByText("Model configuration")).toBeDefined();
      expect(
        within(current).getByText("Model, reasoning effort, and priority mode for this chat."),
      ).toBeDefined();
      expect(within(current).getByText(model.name)).toBeDefined();
    } finally {
      view.unmount();
    }
  });

  it("queues deletion of a pending duplicate against the server-assigned identity", async () => {
    let complete!: (value: Projection) => void;
    const pending = new Promise<Projection>((resolve) => {
      complete = resolve;
    });
    const copy = {
      ...preset,
      id: "00000000-0000-4000-8000-000000000002",
      name: "Deep review copy",
    };
    const create = vi.fn<Client["modelPresets"]["create"]>(() => pending);
    const remove = vi.fn<Client["modelPresets"]["remove"]>(async () => ({ presets: [preset] }));
    using fixture = await renderSettings({ modelPresets: { create, remove } });
    await fixture.user.click(row(preset.name).getByRole("button", { name: "Duplicate" }));
    await screen.findByText(copy.name, { ignore: "option" });
    await fixture.user.click(row(copy.name).getByRole("button", { name: "Delete" }));
    expect(screen.queryByText(copy.name, { ignore: "option" })).toBeNull();
    expect(remove).not.toHaveBeenCalled();
    await act(async () => complete({ presets: [preset, copy] }));
    await waitFor(() =>
      expect(remove).toHaveBeenCalledWith(
        copy.id,
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      ),
    );
    expect(screen.queryByText(copy.name, { ignore: "option" })).toBeNull();
    expect(screen.getByText(preset.name, { ignore: "option" })).toBeDefined();
  });

  it("preserves another window's newer name and default when a pending save returns stale data", async () => {
    let complete!: (value: Projection) => void;
    const pending = new Promise<Projection>((resolve) => {
      complete = resolve;
    });
    const update = vi.fn<Client["modelPresets"]["update"]>(() => pending);
    using fixture = await renderSettings({ modelPresets: { update } });

    await rename(fixture.user, preset.name, "Local edit");
    await waitFor(() => expect(update).toHaveBeenCalledOnce());
    expect(screen.getByText("Local edit", { ignore: "option" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Set default", pressed: false })).toBeDefined();

    await fixture.publishPresets({
      presets: [{ ...preset, name: "Changed in another window" }],
      defaultPresetId: preset.id,
    });
    // The in-flight local edit remains visible until its command settles.
    expect(screen.getByText("Local edit", { ignore: "option" })).toBeDefined();
    await act(async () => complete({ presets: [{ ...preset, name: "Local edit" }] }));

    await screen.findByText("Changed in another window", { ignore: "option" });
    expect(screen.queryByText("Local edit", { ignore: "option" })).toBeNull();
    expect(
      row("Changed in another window").getByRole("button", { name: "Default", pressed: true }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: "Clear default" })).toBeNull();
  });

  it("keeps unavailable presets editable and restores their saved name after failure, allowing retry", async () => {
    const unavailable = { ...preset, provider: "missing", modelId: "gone" };
    let fail!: (reason: Error) => void;
    const pending = new Promise<Projection>((_resolve, reject) => {
      fail = reject;
    });
    const update = vi
      .fn<Client["modelPresets"]["update"]>()
      .mockImplementationOnce(() => pending)
      .mockImplementation(async (value) => ({ presets: [value] }));
    using fixture = await renderSettings(
      {
        modelPresets: { update },
        models: {
          list: async () => {
            throw new Error("Catalog offline");
          },
        },
      },
      [unavailable],
    );
    expect(screen.getByText("Catalog offline", { exact: true })).toBeDefined();
    expect(row(preset.name).getByText("Model unavailable")).toBeDefined();
    await rename(fixture.user, preset.name, "Local edit");
    expect(screen.getByText("Local edit", { ignore: "option" })).toBeDefined();
    await act(async () => fail(new Error("Save failed")));
    await screen.findByText(/Save failed/);
    expect(screen.queryByText("Local edit", { ignore: "option" })).toBeNull();
    expect(screen.getByText(preset.name, { ignore: "option" })).toBeDefined();
    await rename(fixture.user, preset.name, "Recovered review");
    await screen.findByText("Recovered review", { ignore: "option" });
    await waitFor(() => expect(screen.queryByText(/Save failed/)).toBeNull());
    expect(update).toHaveBeenLastCalledWith(
      { ...unavailable, name: "Recovered review" },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });
});
