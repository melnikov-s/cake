/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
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
    await user.click(screen.getByRole("button", { name: "Model configuration" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("Change model")).toBeTruthy();
    expect(dialog.queryByLabelText("Reasoning effort")).toBeNull();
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
    await act(() => config.selectIntegration(plugin.id));
    const request = () => root.projectSessionCreationStore.request("draft")?.configuration;
    expect(request()).toMatchObject({ integration: plugin.id, provider: "", modelId: "" });

    using _view = unmountOnDispose(render(<ChatConfigurationSelector configuration={config} />));
    await user.click(screen.getByRole("button", { name: "Model configuration" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("Integration default")).toBeTruthy();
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

    await user.click(screen.getByRole("button", { name: "Model configuration" }));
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
    expect(screen.queryByRole("button", { name: "Model configuration" })).toBeNull();
    const chip = screen.getByText("Scripted model", { exact: false }).parentElement!;
    expect(chip.textContent).toBe("Scripted· Scripted model· brief· staging");
    expect(chip.getAttribute("aria-description")).toBe("Tone: brief\nEnvironment: staging");
    await user.hover(chip);
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "Tone: brief\nEnvironment: staging",
    );
  });

  it("summarizes many or long bound options and keeps raw keys without a catalog", () => {
    const { fixture, config } = renderBound(
      { tone: "brief", environment: "staging", verbose: true },
      {},
    );
    using _fixture = fixture;
    using _view = unmountOnDispose(render(<ChatConfigurationSelector configuration={config} />));
    const chip = screen.getByText("Scripted model", { exact: false }).parentElement!;
    // Without a loaded directory, the owner and option labels fall back to their IDs.
    expect(chip.textContent).toBe("scripted· Scripted model· 3 options");
    expect(chip.getAttribute("aria-description")).toBe(
      "tone: brief\nenvironment: staging\nverbose: On",
    );
  });

  it("keeps preset option fields outside the preset model picker", async () => {
    const user = userEvent.setup();
    using f = createRendererStoreFixture({
      client: { integrationPlugins: { list }, models: { list: async () => [base, model] } },
    });
    const { root } = f;
    await root.modelCatalogStore.ensureLoaded();
    using _view = unmountOnDispose(render(<SettingsPage settings={root.settingsStore} />));
    await user.click(screen.getByRole("button", { name: "New preset" }));
    await user.selectOptions(screen.getByLabelText("Integration"), plugin.id);
    await user.click(screen.getByRole("button", { name: "Preset model" }));
    await user.click(screen.getByRole("button", { name: /Scripted model.*gpt-5/ }));
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getAllByLabelText("Tone")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Preset model" }));
    const dialog = within(screen.getByRole("dialog", { name: "Preset model" }));
    expect(dialog.getByText("Change model")).toBeTruthy();
    expect(dialog.queryByLabelText("Tone")).toBeNull();
    expect(screen.getAllByLabelText("Tone")).toHaveLength(1);
  });
});
