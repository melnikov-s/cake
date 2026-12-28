/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import type { Client } from "../../../src/renderer/client/Client";
import { ChatConfigurationSelector } from "../../../src/renderer/components/chat-configuration-selector";
import { SettingsPage } from "../../../src/renderer/components/settings-page";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { configurationModel, configurationSnapshot } from "./chat-configuration-workflow-fixture";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture, unmountOnDispose } from "./renderer-store-fixture";

const pi = { id: "pi", name: "Pi", builtin: true };
const plugin = { id: "scripted", name: "Scripted", builtin: false, capabilities: { tools: true } };
const tone = { id: "tone", type: "select" as const, label: "Tone", choices: ["brief", "long"] };
const environment = { id: "environment", type: "string" as const, label: "Environment" };
const base = configurationModel();
const model = configurationModel({
  integration: plugin.id,
  name: "Scripted model",
  options: [tone, environment],
});
const project = projectRecord({ path: "/project" });
const bound = {
  ...sessionSummary({ sessionId: "bound", projectPath: project.path }),
  integration: plugin.id,
};
const list = async () => [pi, plugin];
const modelButton = () => screen.getByRole("button", { name: /^Model configuration/ });
const iconOf = (element: HTMLElement) =>
  element.querySelector('[data-slot="integration-icon"]')?.getAttribute("data-icon");
afterEach(cleanup);

function renderBound(
  options: Record<string, string | boolean>,
  capabilities: { configure?: boolean; tools?: boolean },
  client: { applyConfiguration?: Client["sessionChats"]["applyConfiguration"] } = {},
) {
  const fixture = createRendererStoreFixture({
    projects: [project],
    sessions: [bound],
    client: {
      integrationPlugins: { list },
      models: { list: async () => [model] },
      ...(client.applyConfiguration
        ? { sessionChats: { applyConfiguration: client.applyConfiguration } }
        : null),
    },
  });
  const session = fixture.root.sessionRegistry.load(bound.sessionId, project.path);
  applyConversationUpdate(session.model, {
    _tag: "Snapshot",
    revision: 1,
    snapshot: {
      ...configurationSnapshot(bound.sessionId, [model]),
      integration: plugin.id,
      integrationCapabilities: capabilities,
      options,
    },
  });
  return { fixture, session, config: session.conversationSessionStore.configurationStore };
}

describe("Model picker integration options", () => {
  it("edits the current model's options without changing models", async () => {
    const user = userEvent.setup();
    const apply = vi.fn<Client["sessionChats"]["applyConfiguration"]>(async () => {});
    const { fixture, config } = renderBound(
      { tone: "long" },
      { configure: true },
      { applyConfiguration: apply },
    );
    using _fixture = fixture;
    await fixture.root.modelCatalogStore.ensureLoaded();
    using _view = unmountOnDispose(render(<ChatConfigurationSelector configuration={config} />));
    await user.click(modelButton());
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("Change model")).toBeTruthy();
    expect(dialog.queryByLabelText("Effort")).toBeNull();
    const select = await dialog.findByLabelText("Tone");
    expect(select).toHaveProperty("value", "long");
    expect(dialog.getByRole("button", { name: "Apply" })).toHaveProperty("disabled", true);

    await user.selectOptions(select, "brief");
    await user.type(dialog.getByLabelText("Environment"), "staging");
    await user.click(dialog.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    expect(apply.mock.calls[0]![0]).toEqual({
      sessionId: bound.sessionId,
      configuration: {
        integration: plugin.id,
        options: { tone: "brief", environment: "staging" },
        provider: model.provider,
        modelId: model.id,
        thinkingLevel: "high",
        fastMode: false,
      },
    });
  });

  it("edits catalog options while the integration default is selected", async () => {
    const user = userEvent.setup();
    using f = createRendererStoreFixture({
      projects: [project],
      client: {
        integrationPlugins: { list },
        models: {
          list: async (options) => {
            options?.onIntegrations?.([
              { integration: plugin.id, name: plugin.name, providers: [], options: [tone] },
            ]);
            return [base, model];
          },
        },
      },
    });
    const { root } = f;
    await root.modelCatalogStore.ensureLoaded();
    const session = root.sessionRegistry.pendingSessions.prepareStaged(project.path, "draft");
    const config = session.conversationSessionStore.configurationStore;
    await act(() =>
      config.selectConfiguration({
        integration: plugin.id,
        provider: "",
        modelId: "",
        thinkingLevel: "off",
        fastMode: false,
      }),
    );
    const request = () => root.projectSessionCreationStore.request("draft")?.configuration;
    expect(request()).toMatchObject({ integration: plugin.id, provider: "", modelId: "" });

    using _view = unmountOnDispose(render(<ChatConfigurationSelector configuration={config} />));
    await user.click(modelButton());
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("Default model")).toBeTruthy();
    expect(dialog.getByText("Scripted: Integration default")).toBeTruthy();
    expect(dialog.getByText("Change model")).toBeTruthy();
    // Catalog-level fields, not the first model's own fields.
    expect(dialog.queryByLabelText("Environment")).toBeNull();
    await user.selectOptions(dialog.getByLabelText("Tone"), "brief");
    await user.click(dialog.getByRole("button", { name: "Apply" }));
    await waitFor(() =>
      expect(request()).toEqual({
        integration: plugin.id,
        options: { tone: "brief" },
        provider: "",
        modelId: "",
        thinkingLevel: "off",
        fastMode: false,
      }),
    );

    await user.click(modelButton());
    expect(within(screen.getByRole("dialog")).getByLabelText("Tone")).toHaveProperty(
      "value",
      "brief",
    );
  });

  it("shows short bound options inline on a fixed configuration", async () => {
    const user = userEvent.setup();
    const { fixture, config } = renderBound({ tone: "brief", environment: "staging" }, {});
    using _fixture = fixture;
    await fixture.root.modelCatalogStore.ensureLoaded();
    expect(config.canConfigure).toBe(false);
    using _view = unmountOnDispose(render(<ChatConfigurationSelector configuration={config} />));
    expect(screen.queryByRole("button", { name: /^Model configuration/ })).toBeNull();
    const chip = screen.getByText("Scripted model", { exact: false }).parentElement!;
    expect(chip.textContent).toBe("Scripted modelbriefstaging");
    expect(within(chip).getByRole("img", { name: "Scripted" })).toBeTruthy();
    expect(chip.getAttribute("aria-description")).toBe(
      "Integration: Scripted\nTone: brief\nEnvironment: staging",
    );
    await user.hover(chip);
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "Integration: Scripted\nTone: brief\nEnvironment: staging",
    );
  });

  it("summarizes many or long bound options and keeps raw keys without a catalog", async () => {
    const { fixture, config } = renderBound(
      { tone: "brief", environment: "staging", verbose: true },
      {},
    );
    using _fixture = fixture;
    using _view = unmountOnDispose(render(<ChatConfigurationSelector configuration={config} />));
    const chip = screen.getByText("Scripted model", { exact: false }).parentElement!;
    // Without a catalog, the option labels fall back to their IDs.
    expect(chip.textContent).toBe("Scripted model3 options");
    expect(iconOf(chip)).toBeUndefined();
    expect(chip.getAttribute("aria-description")).toBe(
      "tone: brief\nenvironment: staging\nverbose: On",
    );
    // The integration is named once the directory answers.
    expect(await within(chip).findByRole("img", { name: "Scripted" })).toBeTruthy();
  });

  describe("names what a session runs on, its model and its effort", () => {
    const agent = { ...plugin, agentName: "Scripted Agent", icon: "lake" as const };
    const effort = {
      id: "effort",
      type: "select" as const,
      label: "Effort",
      choices: ["low", "high"],
    };
    const thinker = configurationModel({
      integration: plugin.id,
      name: "Thinker",
      options: [effort],
    });
    const boundTo = (
      row: typeof thinker,
      snapshot: {
        options?: Record<string, string>;
        effectiveOptions?: Record<string, string | null>;
      },
      { configure = true, entry = agent }: { configure?: boolean; entry?: typeof plugin } = {},
    ) => {
      const models = vi.fn(async () => [row]);
      const fixture = createRendererStoreFixture({
        projects: [project],
        sessions: [bound],
        client: { integrationPlugins: { list: async () => [pi, entry] }, models: { list: models } },
      });
      const session = fixture.root.sessionRegistry.load(bound.sessionId, project.path);
      applyConversationUpdate(session.model, {
        _tag: "Snapshot",
        revision: 1,
        snapshot: {
          ...configurationSnapshot(bound.sessionId, [row]),
          integration: plugin.id,
          integrationCapabilities: { configure },
          ...snapshot,
        },
      });
      return { fixture, models, config: session.conversationSessionStore.configurationStore };
    };

    it.each([
      ["chosen", { options: { effort: "high" } }, "High"],
      ["left on default", {}, "Default effort"],
      ["on default, and reported", { effectiveOptions: { effort: "medium" } }, "Medium"],
      ["on default, and not told", { effectiveOptions: { effort: null } }, "Default effort"],
      [
        "chosen, but another is in force",
        { options: { effort: "high" }, effectiveOptions: { effort: "low" } },
        "Low",
      ],
    ])("%s", async (_case, snapshot, shown) => {
      const { fixture, config } = boundTo(thinker, snapshot);
      using _fixture = fixture;
      await fixture.root.modelCatalogStore.integrations.load();
      using _view = unmountOnDispose(render(<ChatConfigurationSelector configuration={config} />));
      const button = modelButton();
      await waitFor(() => expect(button.textContent).toBe(`Thinker${shown}`));
      expect(iconOf(button)).toBe("lake");
      expect(button.getAttribute("aria-label")).toBe("Model configuration, Scripted Agent");
      expect(button.getAttribute("aria-description")).toBe(
        `Integration: Scripted Agent\nModel: Thinker\nEffort: ${shown}`,
      );
      await userEvent.setup().hover(button);
      expect((await screen.findByRole("tooltip")).textContent).toBe(
        `Integration: Scripted Agent\nModel: Thinker\nEffort: ${shown}`,
      );
    });

    it("shows no effort for a model without that setting", async () => {
      const { fixture, config } = boundTo(model, { options: { tone: "brief" } }, { entry: plugin });
      using _fixture = fixture;
      await fixture.root.modelCatalogStore.ensureLoaded();
      using _view = unmountOnDispose(render(<ChatConfigurationSelector configuration={config} />));
      expect(modelButton().textContent).toBe("Scripted model");
      // An integration without an icon of its own gets the plug.
      expect(iconOf(modelButton())).toBe("fallback");
    });

    it("reads the model catalog only if the agent does not report its options", async () => {
      for (const [snapshot, reads] of [
        [{ effectiveOptions: {} }, 0],
        [{}, 1],
      ] as const) {
        const { fixture, models, config } = boundTo(thinker, snapshot);
        using _fixture = fixture;
        await fixture.root.modelCatalogStore.integrations.load();
        using _view = unmountOnDispose(
          render(<ChatConfigurationSelector configuration={config} />),
        );
        await act(async () => {});
        expect(models).toHaveBeenCalledTimes(reads);
      }
    });

    it("shows it in a draft, and names the model rather than a preset", async () => {
      const preset = {
        id: "deep",
        name: "Deep work",
        integration: plugin.id,
        provider: thinker.provider,
        modelId: thinker.id,
        options: { effort: "high" },
        thinkingLevel: "off" as const,
        fastMode: false,
      };
      using f = createRendererStoreFixture({
        projects: [project],
        client: {
          integrationPlugins: { list: async () => [pi, agent] },
          models: { list: async () => [base, thinker] },
        },
      });
      const { root } = f;
      root.settingsStore.applyApplicationState(1, {
        ...defaultApplicationState(),
        projects: [project],
        modelPresets: [preset],
      });
      await root.modelCatalogStore.ensureLoaded();
      const session = root.sessionRegistry.pendingSessions.prepareStaged(project.path, "draft");
      const config = session.conversationSessionStore.configurationStore;
      await act(() =>
        config.selectConfiguration({
          integration: plugin.id,
          provider: thinker.provider,
          modelId: thinker.id,
          thinkingLevel: "off",
          fastMode: false,
        }),
      );
      using _view = unmountOnDispose(render(<ChatConfigurationSelector configuration={config} />));
      const button = modelButton();
      expect(button.textContent).toBe("ThinkerDefault effort");
      await act(() => config.selectPreset(preset));
      expect(button.textContent).toBe("ThinkerHigh");
      expect(button.getAttribute("aria-description")).toContain("Preset: Deep work");
    });

    it("shows it when the configuration is fixed, beside the other options", async () => {
      const fixed = configurationModel({
        integration: plugin.id,
        name: "Thinker",
        options: [tone, effort],
      });
      const { fixture, config } = boundTo(
        fixed,
        { options: { tone: "brief" }, effectiveOptions: { effort: "medium" } },
        { configure: false },
      );
      using _fixture = fixture;
      await fixture.root.modelCatalogStore.ensureLoaded();
      using _view = unmountOnDispose(render(<ChatConfigurationSelector configuration={config} />));
      const chip = screen.getByText("Thinker", { exact: false }).parentElement!;
      expect(chip.textContent).toBe("ThinkerMediumbrief");
      expect(within(chip).getByRole("img", { name: "Scripted Agent" })).toBeTruthy();
      expect(chip.getAttribute("aria-description")).toBe(
        "Integration: Scripted Agent\nEffort: Medium\nTone: brief",
      );
    });
  });

  it("sets a preset's options in the preset model picker, like Pi's", async () => {
    const user = userEvent.setup();
    const create = vi.fn<Client["modelPresets"]["create"]>(async (input) => ({
      presets: [{ ...input, id: "brief" }],
    }));
    using f = createRendererStoreFixture({
      client: {
        integrationPlugins: { list },
        models: { list: async () => [base, model] },
        modelPresets: { create },
      },
    });
    const { root } = f;
    await root.modelCatalogStore.ensureLoaded();
    using _view = unmountOnDispose(render(<SettingsPage settings={root.settingsStore} />));
    await user.click(screen.getByRole("button", { name: "New preset" }));
    await user.type(screen.getByLabelText("Name"), "Brief");
    await user.selectOptions(screen.getByLabelText("Integration"), plugin.id);
    const picker = screen.getByRole("button", { name: "Preset model" });
    await user.click(picker);
    await user.click(screen.getByRole("button", { name: /Scripted model.*gpt-5/ }));
    await user.selectOptions(screen.getByLabelText("Tone"), "brief");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.queryByLabelText("Tone")).toBeNull();
    expect(picker.textContent).toBe("Scripted model");

    await user.click(picker);
    expect(screen.getByLabelText("Tone")).toHaveProperty("value", "brief");
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Save preset" }));
    await waitFor(() =>
      expect(create.mock.calls[0]?.[0]).toMatchObject({
        integration: plugin.id,
        modelId: model.id,
        options: { tone: "brief" },
      }),
    );
  });
});
