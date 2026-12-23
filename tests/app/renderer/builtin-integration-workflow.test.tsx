/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IntegrationPluginInfo } from "../../../src/contracts/integrations/plugins";
import type { IntegrationCatalogInfo } from "../../../src/contracts/models/catalog";
import type { Client } from "../../../src/renderer/client/Client";
import { ChatConfigurationSelector } from "../../../src/renderer/components/chat-configuration-selector";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { ProjectConversationSurface } from "../../../src/renderer/components/project-conversation-surface";
import { SettingsPage } from "../../../src/renderer/components/settings-page";
import { configurationModel } from "./chat-configuration-workflow-fixture";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture, unmountOnDispose } from "./renderer-store-fixture";

const pi = { id: "pi", name: "Pi", builtin: true };
const off: IntegrationPluginInfo = {
  id: "cake.fixture",
  name: "Fixture",
  description: "Runs the fixture agent",
  builtin: true,
  enabled: false,
};
const on = { ...off, enabled: true, capabilities: { tools: true } };
const project = projectRecord({ path: "/project" });
const base = configurationModel();
const model = configurationModel({ integration: off.id, name: "Fixture agent model" });
const bound = {
  ...sessionSummary({ sessionId: "bound", projectPath: project.path }),
  integration: off.id,
  integrationUnavailable: true,
};
afterEach(cleanup);

describe("Built-in integrations", () => {
  it("lists one that is off with a switch, and offers it in pickers only while it is on", async () => {
    const user = userEvent.setup();
    const setEnabled = vi
      .fn<Client["integrationPlugins"]["setEnabled"]>()
      .mockRejectedValueOnce(new Error("Fixture could not start"))
      .mockImplementation(async ({ enabled }) => [pi, enabled ? on : off]);
    using f = createRendererStoreFixture({
      projects: [project],
      client: {
        integrationPlugins: { list: async () => [pi, off], setEnabled },
        models: { list: async () => [base, model] },
      },
    });
    const { root } = f;
    const session = root.sessionRegistry.pendingSessions.prepareStaged(project.path, "staged");
    const config = session.conversationSessionStore.configurationStore;
    await config.selectModel("openai/gpt-5");
    await root.modelCatalogStore.ensureLoaded();
    const directory = root.modelCatalogStore.integrations;
    using _view = unmountOnDispose(
      render(
        <>
          <SettingsPage settings={root.settingsStore} />
          <ChatConfigurationSelector configuration={config} />
        </>,
      ),
    );
    // Unlike user-installed ones, it must be findable before anything is turned on.
    const nav = within(screen.getByRole("navigation", { name: "Settings pages" }));
    await user.click(nav.getByRole("button", { name: /^Integrations\b/ }));
    const row = within(
      screen.getByText("Runs the fixture agent").closest("article") ?? document.body,
    );
    const toggle = row.getByRole("switch", { name: "Fixture" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(row.getByText("Off")).toBeTruthy();
    expect(row.queryByRole("button", { name: /Remove|Update/ })).toBeNull();

    const picker = screen.getByRole("button", { name: "Model configuration" });
    await user.click(picker);
    expect(screen.queryByLabelText("Integration")).toBeNull();
    expect(root.projectSessionAttachStore.integrations).toEqual([]);
    await user.keyboard("{Escape}");

    await user.click(toggle);
    expect(await screen.findByText("Fixture could not start")).toBeTruthy();
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await user.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(setEnabled).toHaveBeenLastCalledWith(
      { id: off.id, enabled: true },
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(row.getByText("On")).toBeTruthy();
    expect(root.projectSessionAttachStore.integrations.map((entry) => entry.id)).toEqual([off.id]);
    await user.click(picker);
    // The picker focuses its search field in the frame after it opens.
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    await user.click(screen.getByRole("combobox", { name: "Integration" }));
    expect(
      within(screen.getByRole("listbox", { name: "Integration" }))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["All", "Pi", "Fixture"]);
    await user.keyboard("{Escape}{Escape}");

    await user.click(toggle);
    await waitFor(() => expect(directory.available(off.id)).toBeUndefined());
    expect(directory.hasCustom).toBe(false);
    // The page stays reachable, so it can be turned on again.
    expect(nav.getByRole("button", { name: /^Integrations\b/ })).toBeTruthy();
  });

  it("keeps a session of a turned-off integration, says how to reopen it, and reopens it", async () => {
    const open = vi.fn<Client["projectSessions"]["open"]>();
    let entries: IntegrationPluginInfo[] = [pi, off];
    using f = createRendererStoreFixture({
      projects: [project],
      sessions: [bound],
      client: { projectSessions: { open }, integrationPlugins: { list: async () => entries } },
    });
    const { root } = f;
    await root.navigationStore.openSession(bound.sessionId);
    using _view = unmountOnDispose(
      render(
        <StoreProvider store={root}>
          <ProjectConversationSurface browserMode={false} />
        </StoreProvider>,
      ),
    );
    // A restored window lists integrations by itself, so it never suggests reinstalling.
    expect(await screen.findByText("Fixture is turned off")).toBeTruthy();
    expect(screen.getByText("Turn on Fixture to reopen this session.")).toBeTruthy();
    expect(screen.queryByText(/Reinstall/)).toBeNull();
    expect(open).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Open Integrations" }));
    expect(root.settingsStore.activePage).toBe("integrations");
    entries = [pi, on];
    await act(async () => root.modelCatalogStore.integrations.load());
    expect(screen.queryByText("Fixture is turned off")).toBeNull();
    expect(root.projectSessionObservationTargets.map((entry) => entry.sessionId)).toEqual([
      bound.sessionId,
    ]);
  });

  it("shows a session that can be read while its integration is off, and turns it on there", async () => {
    let entries: IntegrationPluginInfo[] = [pi, { ...off, readable: true }];
    const setEnabled = vi.fn<Client["integrationPlugins"]["setEnabled"]>(async () => {
      entries = [pi, { ...on, readable: true }];
      return entries;
    });
    using f = createRendererStoreFixture({
      projects: [project],
      sessions: [bound],
      client: { integrationPlugins: { list: async () => entries, setEnabled } },
    });
    const { root } = f;
    await root.navigationStore.openSession(bound.sessionId);
    using _view = unmountOnDispose(
      render(
        <StoreProvider store={root}>
          <ProjectConversationSurface browserMode={false} />
        </StoreProvider>,
      ),
    );
    const notice = await screen.findByText(
      "Fixture is turned off. Turn it on to continue this session.",
    );
    // The conversation itself is on screen and is read, but nothing can be sent.
    expect(screen.queryByText("Turn on Fixture to reopen this session.")).toBeNull();
    expect(root.projectSessionObservationTargets.map((entry) => entry.sessionId)).toEqual([
      bound.sessionId,
    ]);
    const { conversationSessionStore } = root.sessionRegistry.findSession(bound.sessionId)!;
    conversationSessionStore.chatStore.setDraft("hello");
    expect(conversationSessionStore.canSubmit).toBe(false);

    entries = [pi, { ...on, readable: true, error: "No permission" }];
    await act(async () => root.modelCatalogStore.integrations.load());
    expect(screen.getByText("Fixture could not start: No permission")).toBeTruthy();
    entries = [pi, { ...off, readable: true }];
    await act(async () => root.modelCatalogStore.integrations.load());
    await userEvent.click(screen.getByRole("button", { name: "Turn on Fixture" }));
    expect(setEnabled).toHaveBeenCalledWith({ id: off.id, enabled: true }, expect.anything());
    await waitFor(() => expect(notice.isConnected).toBe(false));
  });

  it("names the account an integration uses, or says why it cannot run and checks again", async () => {
    const user = userEvent.setup();
    const signedIn = {
      integration: off.id,
      name: "Fixture",
      providers: [
        { id: "fixture", name: "Fixture", authenticated: true, authLabel: "Max plan · a@b.c" },
      ],
    };
    let directory: IntegrationCatalogInfo = {
      integration: off.id,
      name: "Fixture",
      providers: [],
      error: `${off.id}: Fixture agent is signed out. Run fixture login.`,
    };
    using f = createRendererStoreFixture({
      client: {
        integrationPlugins: { list: async () => [pi, on] },
        models: {
          list: async (options) => {
            options?.onIntegrations?.([directory]);
            return [base];
          },
        },
      },
    });
    const { root } = f;
    await root.modelCatalogStore.integrations.load();
    root.settingsStore.selectPage("integrations");
    using _view = unmountOnDispose(render(<SettingsPage settings={root.settingsStore} />));
    expect(await screen.findByText("Fixture agent is signed out. Run fixture login.")).toBeTruthy();
    directory = signedIn;
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Account: Max plan · a@b.c")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
  });

  it("says whether a default built-in is off or failed to start, and starts on it once it works", async () => {
    let entries: IntegrationPluginInfo[] = [pi, off];
    const preset = {
      id: "00000000-0000-4000-8000-000000000001",
      name: "Everyday",
      integration: off.id,
      provider: model.provider,
      modelId: model.id,
      thinkingLevel: "off" as const,
      fastMode: false,
    };
    using f = createRendererStoreFixture({
      projects: [project],
      client: {
        integrationPlugins: { list: async () => entries },
        models: { list: async () => [base, model] },
        modelPresets: { resolve: async () => preset },
        workspaces: { loadStagedSlashCommands: async () => [] },
      },
    });
    const { root } = f;
    root.settingsStore.applyApplicationState(1, {
      ...defaultApplicationState(),
      modelPresets: [preset],
      defaultModelPresetId: preset.id,
    });
    const session = root.sessionRegistry.pendingSessions.prepareStaged(project.path, "fresh");
    root.navigationStore.selectProjectSession("fresh");
    root.projectWorkbenchStore.showLoadedSession("fresh");
    const conversation = session.conversationSessionStore;
    conversation.chatStore.setDraft("hello");
    using _view = unmountOnDispose(
      render(
        <StoreProvider store={root}>
          <ProjectConversationSurface browserMode={false} />
        </StoreProvider>,
      ),
    );
    const show = (next: IntegrationPluginInfo[]) =>
      act(async () => {
        entries = next;
        await root.modelCatalogStore.integrations.load();
      });
    expect(
      await screen.findByText(
        "The default preset “Everyday” needs Fixture, which is turned off. Turn it on in Settings → Integrations, or choose another model.",
      ),
    ).toBeTruthy();
    expect(conversation.canSubmit).toBe(false);
    await show([pi, { ...on, error: "Fixture agent was not found." }]);
    expect(
      screen.getByText(
        "The default preset “Everyday” needs Fixture, which could not start: Fixture agent was not found. Check it in Settings → Integrations, or choose another model.",
      ),
    ).toBeTruthy();
    expect(conversation.canSubmit).toBe(false);
    await show([pi, on]);
    expect(screen.queryByText(/default preset “Everyday”/)).toBeNull();
    expect(conversation.canSubmit).toBe(true);
    expect(root.projectSessionCreationStore.request("fresh")?.configuration?.integration).toBe(
      off.id,
    );
  });

  it("explains an ID clash on the installed integration, and is read-only in the browser", async () => {
    const mine = { id: "cake.mine", name: "Mine", builtin: false, replacesBuiltin: "Official" };
    using f = createRendererStoreFixture({
      client: { integrationPlugins: { list: async () => [pi, off, mine] } },
    });
    const { root } = f;
    await root.modelCatalogStore.integrations.load();
    root.settingsStore.selectPage("integrations");
    using _view = unmountOnDispose(
      render(<SettingsPage settings={root.settingsStore} browserMode />),
    );
    expect(
      screen.getByText("Cake includes its own Official with this ID. Remove this one to use it."),
    ).toBeTruthy();
    expect(screen.getByText("Off")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "Fixture" })).toBeNull();
  });
});
