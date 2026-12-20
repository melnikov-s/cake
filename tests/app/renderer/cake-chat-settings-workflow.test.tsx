/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { defaultAssistantPreferences } from "../../../src/contracts/cake-chats/cake-chat-preferences";
import { defaultCakeChatPreferences } from "../../../src/contracts/cake-chats/cake-chat-preferences";
import type { Client } from "../../../src/renderer/client/Client";
import { SettingsPage } from "../../../src/renderer/components/settings-page";
import { createRendererStoreFixture, unmountOnDispose } from "./renderer-store-fixture";
import { configurationModel } from "./chat-configuration-workflow-fixture";

afterEach(cleanup);
it("persists the active context limit, memory budget and dedicated instructions through the real Settings workflow", async () => {
  let revision = 0;
  const save = vi.fn<Client["workspaces"]["setCakeChatPreferences"]>(async (preferences) => {
    const state = { ...defaultApplicationState(), cakeChatPreferences: preferences };
    fixture.root.settingsStore.applyApplicationState(++revision, state);
    return state;
  });
  using fixture = createRendererStoreFixture({
    client: { workspaces: { setCakeChatPreferences: save } },
  });
  fixture.root.settingsStore.applyApplicationState(0, defaultApplicationState());
  fixture.root.settingsStore.selectPage("cake-chat");
  const view = render(<SettingsPage settings={fixture.root.settingsStore} />);
  try {
    const user = userEvent.setup();
    const budget = screen.getByRole("combobox", { name: "Cake Chat history-view budget" });
    expect(budget).toHaveProperty("value", "40000");
    expect(within(budget).getByRole("option", { name: "40 KB (default)" })).toHaveProperty(
      "selected",
      true,
    );
    await user.selectOptions(budget, "10000");
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        { ...defaultCakeChatPreferences(), memoryViewBytes: 10_000 },
        expect.anything(),
      ),
    );
    const limit = screen.getByRole("combobox", { name: "Cake Chat active context limit" });
    expect(limit).toHaveProperty("value", "300000");
    await user.selectOptions(limit, "64000");
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith(
        { ...defaultCakeChatPreferences(), memoryViewBytes: 10_000, contextLimitTokens: 64_000 },
        expect.anything(),
      ),
    );
    await user.selectOptions(screen.getByRole("combobox", { name: "Settings section" }), "prompts");
    expect(screen.getByText(/Existing Cake Chat instructions are preserved here/)).toBeDefined();
    const instructions = screen.getByRole("textbox", { name: "Durable-chat instructions" });
    await user.type(instructions, "Always create worktrees.");
    await user.tab();
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith(
        {
          instructions: "Always create worktrees.",
          memoryViewBytes: 10_000,
          contextLimitTokens: 64_000,
        },
        expect.anything(),
      ),
    );
    expect(screen.getByDisplayValue("Always create worktrees.")).toBe(instructions);
  } finally {
    view.unmount();
  }
});

it("persists companion customization separately from shared chats and restores it on reopen", async () => {
  let state = {
    ...defaultApplicationState(),
    cakeChatPreferences: { ...defaultCakeChatPreferences(), instructions: "Only main chats" },
  };
  const save = vi.fn<Client["workspaces"]["setCakeChatPreferences"]>(
    async (preferences, _options, companion) => {
      expect(companion).toBe(true);
      state = { ...state, assistantPreferences: preferences };
      return state;
    },
  );
  {
    using fixture = createRendererStoreFixture({
      client: { workspaces: { setCakeChatPreferences: save } },
    });
    fixture.root.settingsStore.applyApplicationState(1, state);
    fixture.root.settingsStore.selectPage("cake-chat");
    const view = render(<SettingsPage settings={fixture.root.settingsStore} />);
    try {
      const user = userEvent.setup();
      const budget = screen.getByRole("combobox", { name: "Companion history-view budget" });
      expect(budget).toHaveProperty("value", "10000");
      expect(
        screen.getByRole("combobox", { name: "Companion active context limit" }),
      ).toHaveProperty("value", "32000");
      await user.selectOptions(budget, "5000");
      const instructions = screen.getByRole("textbox", { name: "Companion instructions" });
      await user.type(instructions, "Be brief.");
      await user.tab();
      await waitFor(() =>
        expect(state.assistantPreferences).toEqual({
          ...defaultAssistantPreferences(),
          memoryViewBytes: 5_000,
          instructions: "Be brief.",
        }),
      );
      expect(state.cakeChatPreferences.instructions).toBe("Only main chats");
    } finally {
      view.unmount();
    }
  }
  using reopened = createRendererStoreFixture();
  reopened.root.settingsStore.applyApplicationState(1, state);
  reopened.root.settingsStore.selectPage("cake-chat");
  const view = render(<SettingsPage settings={reopened.root.settingsStore} />);
  try {
    expect(screen.getByRole("textbox", { name: "Companion instructions" })).toHaveProperty(
      "value",
      "Be brief.",
    );
    expect(screen.getByRole("combobox", { name: "Companion history-view budget" })).toHaveProperty(
      "value",
      "5000",
    );
    expect(screen.getByRole("combobox", { name: "Cake Chat history-view budget" })).toHaveProperty(
      "value",
      "40000",
    );
  } finally {
    view.unmount();
  }
});

it("shows a failed preference save and permits retry without discarding persisted instructions", async () => {
  const save = vi
    .fn<Client["workspaces"]["setCakeChatPreferences"]>()
    .mockRejectedValueOnce(new Error("Could not save memory settings"))
    .mockImplementation(async (preferences) => ({
      ...defaultApplicationState(),
      cakeChatPreferences: preferences,
    }));
  using fixture = createRendererStoreFixture({
    client: { workspaces: { setCakeChatPreferences: save } },
  });
  fixture.root.settingsStore.applyApplicationState(0, defaultApplicationState());
  fixture.root.settingsStore.selectPage("cake-chat");
  const view = render(<SettingsPage settings={fixture.root.settingsStore} />);
  try {
    const user = userEvent.setup();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Cake Chat history-view budget" }),
      "10000",
    );
    expect(await screen.findByText("Could not save memory settings")).toBeDefined();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Cake Chat history-view budget" }),
      "20000",
    );
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("Could not save memory settings")).toBeNull());
  } finally {
    view.unmount();
  }
});

it("limits summaries to permanent-chat presets while allowing named integrations for subagents", async () => {
  const local = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Local",
    provider: "same",
    modelId: "same",
    thinkingLevel: "off" as const,
    fastMode: false,
  };
  const remote = {
    ...local,
    id: "00000000-0000-4000-8000-000000000002",
    name: "Remote",
    integration: "other",
  };
  const save = vi.fn<Client["workspaces"]["setCakeChatPreferences"]>(
    async (cakeChatPreferences) => ({ ...defaultApplicationState(), cakeChatPreferences }),
  );
  using fixture = createRendererStoreFixture({
    client: {
      integrationPlugins: {
        list: async () => [
          { id: "pi", name: "Pi", builtin: true },
          { id: "other", name: "Other engine", builtin: false },
        ],
      },
      workspaces: { setCakeChatPreferences: save },
    },
  });
  fixture.root.settingsStore.applyApplicationState(0, {
    ...defaultApplicationState(),
    modelPresets: [remote, local],
    defaultModelPresetId: remote.id,
  });
  fixture.root.settingsStore.selectPage("cake-chat");
  const view = render(<SettingsPage settings={fixture.root.settingsStore} />);
  try {
    const summary = within(screen.getByLabelText("Summarization model"));
    expect(summary.getByRole("option", { name: "Default preset (Local)" })).toBeDefined();
    expect(summary.queryByRole("option", { name: /Remote/ })).toBeNull();
    const worker = screen.getByLabelText("Subagent default model");
    expect(within(worker).getByRole("option", { name: "Default preset (Remote)" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(worker.textContent).not.toContain("other");
    fixture.root.navigationStore.showSettings();
    expect(
      await within(worker).findByRole("option", { name: "Default preset (Remote — Other engine)" }),
    ).toHaveProperty("disabled", false);
    await userEvent.setup().selectOptions(worker, "Remote — Other engine");
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({
          subagentDefaultModel: { source: "preset", presetId: remote.id },
        }),
        expect.anything(),
      ),
    );
  } finally {
    view.unmount();
  }
});

it("picks an explicit worker integration and options without exposing it to summaries or reusing colliding model IDs", async () => {
  const user = userEvent.setup();
  const pi = { id: "pi", name: "Pi", builtin: true };
  const plugin = { id: "other", name: "Other engine", builtin: false };
  const local = configurationModel({ name: "Local model" });
  const remote = configurationModel({
    ...local,
    integration: plugin.id,
    name: "Remote model",
    options: [{ id: "tone", label: "Tone", type: "select", choices: ["brief", "long"] }],
  });
  const discover = vi.fn(async () => [pi, plugin]);
  const list = vi.fn(async () => [local, remote]);
  const save = vi.fn<Client["workspaces"]["setCakeChatPreferences"]>(
    async (cakeChatPreferences) => ({ ...defaultApplicationState(), cakeChatPreferences }),
  );
  using fixture = createRendererStoreFixture({
    client: {
      integrationPlugins: { list: discover, remove: async () => [pi] },
      models: { list, coordinatorList: async () => [local, remote] },
      workspaces: { setCakeChatPreferences: save },
    },
  });
  const settings = fixture.root.settingsStore;
  settings.applyApplicationState(0, defaultApplicationState());
  settings.selectPage("cake-chat");
  fixture.root.navigationStore.showSettings();
  using _view = unmountOnDispose(render(<SettingsPage settings={settings} />));
  await user.selectOptions(screen.getByLabelText("Summarization model"), "model");
  const summary = screen.getByRole("button", { name: "Summarization model configuration" });
  await user.click(summary);
  expect(await screen.findByRole("button", { name: /Local model/ })).toBeDefined();
  expect(screen.queryByLabelText("Integration")).toBeNull();
  expect(discover).not.toHaveBeenCalled();
  await user.keyboard("{Escape}");

  const worker = screen.getByLabelText("Subagent default model");
  await user.selectOptions(worker, "model");
  const trigger = screen.getByRole("button", { name: "Subagent default model configuration" });
  await user.click(trigger);
  expect(list).not.toHaveBeenCalled();
  await user.selectOptions(await screen.findByLabelText("Integration"), plugin.id);
  expect(await screen.findByRole("button", { name: /Remote model/ })).toBeDefined();
  expect(screen.queryByRole("button", { name: /Local model/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: /Remote model/ }));
  await user.selectOptions(screen.getByLabelText("Tone"), "brief");
  expect(save).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Apply" }));
  const model = {
    provider: remote.provider,
    modelId: remote.id,
    integration: plugin.id,
    options: { tone: "brief" },
    thinkingLevel: "off",
    fastMode: false,
  };
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      { ...defaultCakeChatPreferences(), subagentDefaultModel: { source: "model", model } },
      expect.anything(),
    ),
  );
  expect(trigger.textContent).toContain(plugin.name);
  await user.click(summary);
  expect(screen.queryByLabelText("Integration")).toBeNull();
  expect(screen.queryByRole("button", { name: /Remote model/ })).toBeNull();
  await user.keyboard("{Escape}");

  await user.click(trigger);
  await user.selectOptions(screen.getByLabelText("Integration"), "pi");
  await user.click(screen.getByRole("button", { name: /Local model/ }));
  expect(screen.queryByLabelText("Tone")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(trigger.textContent).toContain(plugin.name);
  expect(save).toHaveBeenCalledTimes(1);

  await act(async () => {
    await fixture.root.modelCatalogStore.integrations.change({ id: plugin.id });
  });
  expect(within(worker).getByRole("option", { selected: true })).toHaveProperty("disabled", true);
  expect(within(worker).getByRole("option", { selected: true }).textContent).toContain(
    "unavailable",
  );
  expect(save).toHaveBeenCalledTimes(1);
  await user.selectOptions(worker, "model");
  await user.click(screen.getByRole("button", { name: "Subagent default model configuration" }));
  expect(screen.queryByLabelText("Integration")).toBeNull();
  await user.click(screen.getByRole("button", { name: /Local model/ }));
  await user.click(screen.getByRole("button", { name: "Apply" }));
  await waitFor(() =>
    expect(save).toHaveBeenLastCalledWith(
      {
        ...defaultCakeChatPreferences(),
        subagentDefaultModel: {
          source: "model",
          model: {
            provider: local.provider,
            modelId: local.id,
            thinkingLevel: "off",
            fastMode: false,
          },
        },
      },
      expect.anything(),
    ),
  );
});

it("restores an explicit worker owner without presets and never implies an empty catalog changed the default", async () => {
  const user = userEvent.setup();
  const pi = { id: "pi", name: "Pi", builtin: true };
  const plugin = { id: "other", name: "Other engine", builtin: false };
  const save = vi.fn<Client["workspaces"]["setCakeChatPreferences"]>();
  const list = vi.fn(async () => [configurationModel()]);
  using fixture = createRendererStoreFixture({
    client: {
      integrationPlugins: { list: async () => [pi, plugin] },
      models: { list },
      workspaces: { setCakeChatPreferences: save },
    },
  });
  const settings = fixture.root.settingsStore;
  settings.applyApplicationState(0, {
    ...defaultApplicationState(),
    cakeChatPreferences: {
      ...defaultCakeChatPreferences(),
      subagentDefaultModel: {
        source: "model",
        model: {
          integration: plugin.id,
          provider: "custom",
          modelId: "saved",
          thinkingLevel: "off",
          fastMode: false,
        },
      },
    },
  });
  settings.selectPage("cake-chat");
  fixture.root.navigationStore.showSettings();
  using _view = unmountOnDispose(render(<SettingsPage settings={settings} />));
  const trigger = await screen.findByRole("button", {
    name: "Subagent default model configuration",
  });
  expect(trigger.textContent).toContain(plugin.name);
  expect(trigger.textContent).toContain("saved");
  expect(list).not.toHaveBeenCalled();
  await user.click(trigger);
  await user.click(screen.getByRole("button", { name: "Change model" }));
  expect(screen.getByText("No matching models")).toBeDefined();
  expect(screen.queryByText("Using the integration default")).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it("never shows a reassigned summary model as Pi or offers a removed owner's preset to subagents", async () => {
  const remote = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Remote",
    integration: "other",
    provider: "same",
    modelId: "same",
    thinkingLevel: "off" as const,
    fastMode: false,
  };
  using fixture = createRendererStoreFixture({
    client: { integrationPlugins: { list: async () => [{ id: "pi", name: "Pi", builtin: true }] } },
  });
  fixture.root.settingsStore.applyApplicationState(0, {
    ...defaultApplicationState(),
    modelPresets: [remote],
    defaultModelPresetId: remote.id,
    cakeChatPreferences: {
      ...defaultCakeChatPreferences(),
      summarizationModel: {
        source: "model",
        model: {
          provider: "same",
          modelId: "same",
          thinkingLevel: "off",
          fastMode: false,
          preset: { id: remote.id },
        },
      },
    },
  });
  fixture.root.settingsStore.selectPage("cake-chat");
  const view = render(<SettingsPage settings={fixture.root.settingsStore} />);
  try {
    const summary = within(screen.getByLabelText("Summarization model"));
    expect(
      summary.getByRole("option", {
        name: "Model unavailable for permanent chats",
        selected: true,
      }),
    ).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: "Summarization model configuration" })).toBeNull();
    const worker = within(screen.getByLabelText("Subagent default model"));
    fixture.root.navigationStore.showSettings();
    expect(
      await worker.findByRole("option", { name: "Remote — other (unavailable)" }),
    ).toHaveProperty("disabled", true);
    expect(
      worker.getByRole("option", { name: "Default preset (Remote — other (unavailable))" }),
    ).toHaveProperty("disabled", true);
  } finally {
    view.unmount();
  }
});

it.each([
  ["subagentDefaultModel", "Subagent default model", "inherit", "Inherit chat model (default)"],
  ["summarizationModel", "Summarization model", "utility", "Utility model (default, gpt-mini)"],
] as const)(
  "persists every %s choice through the shared Settings model-choice field",
  async (setting, label, defaultSource, defaultOption) => {
    const presets = [
      {
        id: "00000000-0000-4000-8000-000000000001",
        name: "Astra",
        provider: "anthropic",
        modelId: "claude-opus",
        thinkingLevel: "high" as const,
        fastMode: false,
      },
      {
        id: "00000000-0000-4000-8000-000000000002",
        name: "Flash",
        provider: "google",
        modelId: "gemini-flash",
        thinkingLevel: "low" as const,
        fastMode: false,
      },
    ];
    const base = {
      ...defaultApplicationState(),
      modelPresets: presets,
      defaultModelPresetId: presets[0]!.id,
      utilityModel: { provider: "openai", modelId: "gpt-mini", thinkingLevel: "off" as const },
    };
    let revision = 0;
    const save = vi.fn<Client["workspaces"]["setCakeChatPreferences"]>(async (preferences) => {
      const state = { ...base, cakeChatPreferences: preferences };
      fixture.root.settingsStore.applyApplicationState(++revision, state);
      return state;
    });
    using fixture = createRendererStoreFixture({
      client: { workspaces: { setCakeChatPreferences: save } },
    });
    fixture.root.settingsStore.applyApplicationState(0, base);
    fixture.root.settingsStore.selectPage("cake-chat");
    const view = render(<SettingsPage settings={fixture.root.settingsStore} />);
    try {
      const user = userEvent.setup();
      const select = screen.getByRole("combobox", { name: label });
      expect(select).toHaveProperty("value", defaultSource);
      const options = within(select);
      expect(options.getByRole("option", { name: defaultOption })).toBeDefined();
      expect(options.getByRole("option", { name: "Specific model…" })).toBeDefined();
      expect(view.container.textContent).not.toMatch(
        /Pi Durable|Specific Pi model|integration preset/,
      );
      expect(options.getByRole("option", { name: "Default preset (Astra)" })).toBeDefined();

      const choices = [
        ["inherit", { source: "inherit" }],
        ["default", { source: "default" }],
        ["utility", { source: "utility" }],
        [`preset:${presets[1]!.id}`, { source: "preset", presetId: presets[1]!.id }],
      ] as const;
      for (const [value, choice] of choices) {
        if (value === defaultSource) continue;
        await user.selectOptions(select, value);
        await waitFor(() =>
          expect(save).toHaveBeenLastCalledWith(
            { ...defaultCakeChatPreferences(), [setting]: choice },
            expect.anything(),
          ),
        );
        expect(select).toHaveProperty("value", value);
      }

      // Choosing the setting's default stores nothing, matching the out-of-the-box value.
      await user.selectOptions(select, defaultSource);
      await waitFor(() =>
        expect(save).toHaveBeenLastCalledWith(defaultCakeChatPreferences(), expect.anything()),
      );

      // A specific model needs a picked model before anything is saved.
      const saves = save.mock.calls.length;
      await user.selectOptions(select, "model");
      expect(screen.getByRole("button", { name: `${label} configuration` })).toBeDefined();
      expect(save).toHaveBeenCalledTimes(saves);

      // A saved freeform model shows as the specific-model choice with its model ID.
      const freeform = {
        provider: "custom",
        modelId: "not-a-preset",
        thinkingLevel: "medium" as const,
        fastMode: true,
      };
      await fixture.root.settingsStore.cakeChat.setModelChoice(setting, {
        source: "model",
        model: freeform,
      });
      expect(save).toHaveBeenLastCalledWith(
        { ...defaultCakeChatPreferences(), [setting]: { source: "model", model: freeform } },
        expect.anything(),
      );
      await waitFor(() => expect(select).toHaveProperty("value", "model"));
      expect(screen.getByRole("button", { name: `${label} configuration` }).textContent).toContain(
        "not-a-preset",
      );
    } finally {
      view.unmount();
    }
  },
);
