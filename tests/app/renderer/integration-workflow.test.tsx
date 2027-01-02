/** @vitest-environment jsdom */
import { StoreProvider } from "r-state-tree/react";
import { ProjectConversationSurface } from "../../../src/renderer/components/project-conversation-surface";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import { Conversation as ClaudeConversation } from "../../../src/services/integrations/builtin/claude/conversation";
import { projectSnapshot } from "../../../src/services/integrations/projection";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { ClientError, type Client } from "../../../src/renderer/client/Client";
import { SettingsPage } from "../../../src/renderer/components/settings-page";
import { ChatConfigurationSelector } from "../../../src/renderer/components/chat-configuration-selector";
import { ChatSubmitAction } from "../../../src/renderer/components/chat-submit-action";
import {
  applyConversationLifecycle,
  applyConversationSnapshot,
  applyConversationUpdate,
} from "../../../src/renderer/reducers/ConversationReducer";
import { chatSessionId, renderChatSurface } from "./chat-surface-workflow-fixture";
import { configurationModel, configurationSnapshot } from "./chat-configuration-workflow-fixture";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture, unmountOnDispose } from "./renderer-store-fixture";

const pi = { id: "pi", name: "Pi", builtin: true };
const plugin = { id: "scripted", name: "Scripted", builtin: false, capabilities: { tools: true } };
const base = configurationModel();
const model = configurationModel({
  ...base,
  integration: plugin.id,
  name: "Scripted model",
  options: [{ id: "tone", type: "select", label: "Tone", choices: ["brief", "long"] }],
});
const preset = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Scripted preset",
  integration: plugin.id,
  options: { tone: "brief" },
  provider: base.provider,
  modelId: base.id,
  thinkingLevel: "high" as const,
  fastMode: false,
};
const localPreset = {
  id: "00000000-0000-4000-8000-000000000003",
  name: "Use my model",
  provider: base.provider,
  modelId: base.id,
  thinkingLevel: "medium" as const,
  fastMode: false,
};
const project = projectRecord({ path: "/project" });
const bound = {
  ...sessionSummary({ sessionId: "bound", projectPath: project.path }),
  integration: plugin.id,
};
const list = async () => [pi, plugin];
/** The picker focuses its search field in the frame after a view opens. */
const focusSettled = () =>
  act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
afterEach(cleanup);

/** A visible, unsent draft while the integration's preset is the default for new sessions. */
async function defaultDraft(client: Parameters<typeof createRendererStoreFixture>[0] = {}) {
  const f = createRendererStoreFixture({
    projects: [project],
    ...client,
    client: {
      models: { list: async () => [base, model] },
      workspaces: {
        loadStagedSlashCommands: async () => [],
        generateSessionTitle: async () => undefined,
      },
      ...client.client,
    },
  });
  const { root } = f;
  const setDefault = (revision: number, id: string, modelPresets = [preset, localPreset]) =>
    root.settingsStore.applyApplicationState(revision, {
      ...defaultApplicationState(),
      modelPresets,
      defaultModelPresetId: id,
    });
  setDefault(1, preset.id);
  const session = root.sessionRegistry.pendingSessions.prepareStaged(project.path, "fresh");
  root.navigationStore.selectProjectSession("fresh");
  root.projectWorkbenchStore.showLoadedSession("fresh");
  const conversation = session.conversationSessionStore;
  conversation.chatStore.setDraft("hello");
  const view = render(
    <StoreProvider store={root}>
      <ProjectConversationSurface />
    </StoreProvider>,
  );
  await waitFor(() => expect(root.modelCatalogStore.integrations.loaded).toBe(true));
  return {
    root,
    conversation,
    setDefault,
    user: userEvent.setup(),
    configuration: () => root.projectSessionCreationStore.request("fresh")?.configuration,
    [Symbol.dispose]() {
      view.unmount();
      f[Symbol.dispose]();
    },
  };
}

const queuedSnapshot = (actions: Parameters<typeof projectSnapshot>[2]) =>
  projectSnapshot(
    { sessionId: chatSessionId, integrationId: plugin.id, nativeRef: "external:thread" },
    { messages: [], streaming: true },
    { queue: true, ...actions },
    project.path,
    ["First", "Second"].map((text, index) => ({
      turnId: `40000000-0000-4000-8000-00000000000${index}`,
      text,
      delivery: "follow-up",
    })),
  );

describe("Integration settings and project sessions", () => {
  it.each([CAKE_CHAT_SESSION_ID, `project-chat:${"a".repeat(64)}`])(
    "lets permanent chat %s choose any integration, before its first message and later",
    async (sessionId) => {
      const user = userEvent.setup();
      const applyConfiguration = vi.fn<Client["sessionChats"]["applyConfiguration"]>();
      using f = createRendererStoreFixture({
        projects: [project],
        client: {
          integrationPlugins: { list },
          models: { list: async () => [base, model], coordinatorList: async () => [base] },
          sessionChats: { applyConfiguration },
        },
      });
      const { root } = f;
      root.settingsStore.applyApplicationState(1, {
        ...defaultApplicationState(),
        modelPresets: [preset, localPreset],
        defaultModelPresetId: preset.id,
      });
      const chats = root.cakeChatCollectionStore;
      await chats.initialize();
      chats.pendingSessions.create(sessionId);
      const owner = chats.registry.load(sessionId);
      const config = owner.conversationSessionStore.configurationStore;
      const request = () => chats.pendingSessions.newSessionRequest(sessionId)?.configuration;
      // The default applies as it is, and the backend looks it up when the chat starts.
      expect(config.integration).toBe(plugin.id);
      expect(request()).toBeUndefined();
      using _view = unmountOnDispose(render(<ChatConfigurationSelector configuration={config} />));
      const choose = async (integration: string, name: string) => {
        await user.click(screen.getByRole("button", { name: "Model configuration" }));
        await user.click(await screen.findByRole("combobox", { name: /Integration/ }));
        await user.click(screen.getByRole("option", { name: integration }));
        await user.click(await screen.findByRole("button", { name: new RegExp(name) }));
        await user.click(screen.getByRole("button", { name: "Apply" }));
      };
      await choose(pi.name, base.name);
      expect(request()).toMatchObject({ provider: base.provider, modelId: base.id });
      expect(config.integration).toBe("pi");
      await choose(plugin.name, model.name);
      expect(request()).toMatchObject({ integration: plugin.id, modelId: model.id });

      act(() => {
        chats.pendingSessions.markMaterialized(sessionId);
        applyConversationSnapshot(owner.model, {
          ...configurationSnapshot(sessionId, [base]),
          model: { provider: base.provider, id: base.id, name: base.name },
        });
        applyConversationLifecycle(owner.model, {
          _tag: "Runtime",
          sessionId,
          ready: true,
          streaming: false,
          activeTurnIds: [],
        });
      });
      expect(config.integration).toBe("pi");
      await choose(plugin.name, model.name);
      expect(applyConfiguration).toHaveBeenCalledExactlyOnceWith(
        {
          sessionId,
          configuration: expect.objectContaining({ integration: plugin.id, modelId: model.id }),
        },
        expect.anything(),
      );
      expect(config.error).toBeUndefined();
      // Cake's own queue and the context meter stay, whatever the chat runs on next.
      act(() =>
        applyConversationSnapshot(owner.model, {
          ...configurationSnapshot(sessionId, []),
          integration: plugin.id,
          model: { provider: model.provider, id: model.id, name: model.id },
        }),
      );
      const { chatStore } = owner.conversationSessionStore;
      expect(screen.getByRole("button", { name: /^Model configuration/ }).textContent).toContain(
        model.name,
      );
      expect(config.supportsQueue).toBe(true);
      expect(config.canConfigure).toBe(true);
      expect(chatStore.nativeControls).toBe(true);
      expect(chatStore.contextInspector).toBeTruthy();
    },
  );
  it("uses projected turn identities to edit, move, pause, promote and send through the owner's queue", async () => {
    const snapshot = queuedSnapshot({
      queueSteer: true,
      queueEdit: true,
      queuePause: true,
      queueMove: true,
      queueSendNow: true,
    });
    const update = vi.fn<Client["sessionChats"]["updateQueuedMessage"]>(async () => ({
      followUp: ["First revised", "Second"],
      steering: [],
    }));
    const move = vi.fn<Client["sessionChats"]["reorderQueuedMessage"]>();
    const pause = vi.fn<Client["sessionChats"]["setQueuePaused"]>();
    const promote = vi.fn<Client["sessionChats"]["steerQueuedMessage"]>();
    const sendNow = vi.fn<Client["sessionChats"]["sendQueuedMessageNow"]>();
    const steer = vi.fn<Client["sessionChats"]["steer"]>();
    using f = renderChatSurface({
      snapshot,
      client: {
        sessionChats: {
          updateQueuedMessage: update,
          reorderQueuedMessage: move,
          setQueuePaused: pause,
          steerQueuedMessage: promote,
          sendQueuedMessageNow: sendNow,
          steer,
        },
      },
    });
    const click = (name: string) => f.user.click(screen.getByRole("button", { name }));
    const first = { sessionId: chatSessionId, partId: "40000000-0000-4000-8000-000000000000" };
    await click("Edit queued prompt: First");
    const editor = within(screen.getByRole("dialog", { name: "Queued message" }));
    await f.user.type(editor.getByRole("textbox"), " revised");
    await f.user.click(editor.getByRole("button", { name: "Save" }));
    expect(update).toHaveBeenCalledWith({ ...first, text: "First revised" }, expect.anything());
    await f.user.keyboard("{Escape}");
    await click("Move up: Second");
    expect(move).toHaveBeenCalledWith(
      { sessionId: chatSessionId, itemId: "40000000-0000-4000-8000-000000000001", position: 1 },
      expect.anything(),
    );
    await click("Send now as steering: First");
    expect(promote).toHaveBeenCalledWith(first, expect.anything());
    expect(steer).not.toHaveBeenCalled();
    await click("Send now: First");
    expect(sendNow).toHaveBeenCalledWith(first, expect.anything());
    await f.user.pointer({
      keys: "[MouseRight]",
      target: screen.getByRole("button", { name: "Stop" }),
    });
    await f.user.click(screen.getByRole("menuitem", { name: "Pause queue" }));
    expect(pause).toHaveBeenCalledWith(
      { sessionId: chatSessionId, paused: true },
      expect.anything(),
    );
    f.publish([...snapshot.parts], true, true);
    expect(screen.queryByRole("button", { name: "Send now as steering: First" })).toBeNull();
    await click("Resume queue");
    expect(pause).toHaveBeenLastCalledWith(
      { sessionId: chatSessionId, paused: false },
      expect.anything(),
    );
  });

  it("does not infer queued promotion or other optional actions from direct steering and an editable queue", () => {
    using f = renderChatSurface({ snapshot: queuedSnapshot({ queueEdit: true, steer: true }) });
    expect(screen.getByRole("button", { name: "Edit queued prompt: First" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Send now/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Move up/ })).toBeNull();
    expect(f.chat.canPauseQueue).toBe(false);
    expect(f.chat.canSteerDraft).toBe(true);
  });
  it("opens unavailable metadata without acquiring a runtime and resumes the same ID on reinstallation", async () => {
    const open = vi.fn<Client["projectSessions"]["open"]>();
    const missing = { ...bound, integrationUnavailable: true };
    using f = createRendererStoreFixture({
      projects: [project],
      sessions: [missing],
      client: { projectSessions: { open }, integrationPlugins: { list } },
    });
    const { root } = f;
    await root.navigationStore.openSession(bound.sessionId);
    expect(open).not.toHaveBeenCalled();
    expect(root.projectSessionObservationTargets).toEqual([]);
    using _view = unmountOnDispose(
      render(
        <StoreProvider store={root}>
          <ProjectConversationSurface />
        </StoreProvider>,
      ),
    );
    expect(screen.getByText("Integration unavailable")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    await act(async () => root.modelCatalogStore.integrations.load());
    expect(screen.queryByText("Integration unavailable")).toBeNull();
    expect(root.projectSessionObservationTargets.map((entry) => entry.sessionId)).toEqual([
      bound.sessionId,
    ]);
  });

  it("offers a handoff on the latest Claude plan refusal, not an unrelated error or a past refusal", async () => {
    const claude = { id: "cake.claude", name: "Claude Code", builtin: true };
    const conversation = new ClaudeConversation();
    const refusal = {
      uuid: "limit",
      role: "assistant" as const,
      content: "You’ve hit your limit",
      apiError: true,
    };
    conversation.add(refusal);
    const snapshot = projectSnapshot(
      { sessionId: chatSessionId, integrationId: claude.id, nativeRef: "offline" },
      { messages: [], streaming: false, parts: conversation.parts },
      { configure: true },
    );
    using f = renderChatSurface({
      snapshot,
      client: {
        integrationPlugins: { list: async () => [pi, claude] },
        models: { list: async () => [base] },
      },
    });
    const action = { name: "Hand off to another integration…" };
    const notice = screen.getByRole("alert");
    expect(notice.textContent).toContain(refusal.content);
    await f.user.click(within(notice).getByRole("button", action));
    expect(await screen.findByRole("region", { name: "OpenAI" })).toBeTruthy();
    await f.user.keyboard("{Escape}");
    f.publish([...snapshot.parts], true);
    expect(screen.queryByRole("button", action)).toBeNull();
    f.publish([
      ...snapshot.parts,
      {
        id: "unrelated",
        kind: "notice",
        title: "Claude couldn’t reply",
        detail: "Check your sign-in",
        tone: "error",
      },
    ]);
    expect(screen.queryByRole("button", action)).toBeNull();
    f.publish([
      {
        id: "context",
        kind: "notice",
        title: "Claude couldn’t reply",
        detail: "Prompt is too long",
        tone: "error",
      },
    ]);
    expect(screen.getByRole("button", action)).toBeTruthy();
  });

  it("confirms a linked handoff from the picker or failed compaction without reconfiguring the original", async () => {
    const handoff = vi.fn<Client["projectSessions"]["handoff"]>(async () => ({
      sessionId: "bound",
    }));
    const open = vi.fn<Client["projectSessions"]["open"]>(async () => undefined);
    const apply = vi.fn<Client["sessionChats"]["applyConfiguration"]>();
    using f = renderChatSurface({
      snapshot: {
        ...configurationSnapshot(chatSessionId, [base]),
        parts: [{ id: "compact", kind: "compaction", summary: "Earlier work", tokensBefore: 5000 }],
      },
      client: {
        projectSessions: { handoff, open, lookup: async () => bound },
        sessionChats: { applyConfiguration: apply },
        integrationPlugins: { list },
        models: { list: async () => [base, model] },
      },
    });
    const { user } = f;
    act(() =>
      f.root.settingsStore.applyApplicationState(1, {
        ...defaultApplicationState(),
        modelPresets: [localPreset, preset],
      }),
    );
    await act(async () => f.root.modelCatalogStore.integrations.ensureLoaded());
    expect(screen.getByText("Context compacted")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Hand off to another integration…" })).toBeNull();
    f.publish([
      { id: "active-compaction", kind: "notice", title: "Compaction cancelled", tone: "warning" },
    ]);
    expect(screen.queryByRole("button", { name: "Hand off to another integration…" })).toBeNull();
    f.publish([
      { id: "active-compaction", kind: "notice", title: "Compaction failed", tone: "error" },
    ]);
    await user.click(
      await screen.findByRole("button", { name: "Hand off to another integration…" }),
    );
    await user.click(await screen.findByText(preset.name));
    const confirm = () => screen.getByRole("alertdialog", { name: "Hand off to Scripted?" });
    await user.click(within(confirm()).getByRole("button", { name: "Cancel" }));
    expect(handoff).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Model configuration" }));
    await user.click(screen.getByRole("button", { name: "Hand off…" }));
    expect(screen.queryByText(localPreset.name)).toBeNull();
    expect(screen.queryByRole("region", { name: "OpenAI" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Scripted model/ }));
    await user.selectOptions(screen.getByLabelText("Tone"), "long");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(handoff).not.toHaveBeenCalled();
    await user.click(within(confirm()).getByRole("button", { name: "Hand off" }));
    expect(handoff).toHaveBeenCalledWith(
      {
        sessionId: chatSessionId,
        configuration: {
          integration: plugin.id,
          provider: base.provider,
          modelId: base.id,
          options: { tone: "long" },
          thinkingLevel: "off",
          fastMode: false,
        },
      },
      expect.anything(),
    );
    expect(apply).not.toHaveBeenCalled();
    await waitFor(() => expect(f.root.projectWorkbenchStore.activeSessionId).toBe("bound"));
  });

  it("offers a fixed local agent a handoff to Pi only when idle, and surfaces rejection", async () => {
    const handoff = vi
      .fn<Client["projectSessions"]["handoff"]>()
      .mockRejectedValue(new Error("Queued messages must finish first"));
    const remote = {
      id: "remote",
      name: "Remote",
      builtin: false,
      capabilities: { remoteWorkspace: true },
    };
    using f = renderChatSurface({
      snapshot: {
        ...configurationSnapshot(chatSessionId, [model]),
        integration: plugin.id,
        integrationCapabilities: plugin.capabilities,
        streaming: true,
      },
      client: {
        projectSessions: { handoff },
        integrationPlugins: { list: async () => [pi, plugin, remote] },
        models: { list: async () => [base, model] },
      },
    });
    const { user } = f;
    expect(screen.queryByRole("button", { name: "Hand off…" })).toBeNull();
    f.publish([]);
    await user.click(screen.getByRole("button", { name: "Hand off…" }));
    const group = await screen.findByRole("region", { name: "OpenAI" });
    expect(screen.queryByRole("region", { name: remote.name })).toBeNull();
    expect(screen.queryByRole("region", { name: plugin.name })).toBeNull();
    await user.click(within(group).getByRole("button", { name: /^GPT-5/ }));
    await user.click(screen.getByRole("button", { name: "Apply" }));
    const confirm = screen.getByRole("alertdialog", { name: "Hand off to Pi?" });
    await user.click(within(confirm).getByRole("button", { name: "Hand off" }));
    expect(await screen.findByText("Queued messages must finish first")).toBeTruthy();
    expect(f.root.projectWorkbenchStore.activeSessionId).toBe(chatSessionId);
    expect(handoff).toHaveBeenCalledTimes(1);
  });

  it.each(["draft", "bound"])(
    "shows owner UI only while custom integrations are installed for an ordinary Pi %s",
    async (kind) => {
      const user = userEvent.setup();
      using f = createRendererStoreFixture({
        projects: [project],
        sessions: [sessionSummary({ sessionId: "ordinary", projectPath: project.path })],
        client: {
          integrationPlugins: { list: async () => [pi], install: list, remove: async () => [pi] },
          models: { list: async () => [base, model] },
        },
      });
      const { root } = f;
      const session =
        kind === "draft"
          ? root.sessionRegistry.pendingSessions.prepareStaged(project.path, "staged")
          : root.sessionRegistry.load("ordinary", project.path);
      const config = session.conversationSessionStore.configurationStore;
      if (kind === "draft") await config.selectModel("openai/gpt-5");
      else
        applyConversationUpdate(session.model, {
          _tag: "Snapshot",
          revision: 1,
          snapshot: configurationSnapshot("ordinary", [base]),
        });
      using _view = unmountOnDispose(render(<ChatConfigurationSelector configuration={config} />));
      const trigger = screen.getByRole("button", { name: "Model configuration" });
      expect(trigger.hasAttribute("aria-description")).toBe(false);
      expect(trigger.textContent).not.toContain("Pi");
      const directory = root.modelCatalogStore.integrations;
      await root.modelCatalogStore.ensureLoaded();
      await user.click(trigger);
      const dialog = screen.getByRole("dialog");
      expect(dialog.textContent).not.toMatch(/Integration|Session integration|Pi Durable/);
      const plain = [trigger.innerHTML, dialog.innerHTML];
      await act(async () => {
        await directory.change({ path: "/trusted.ts" });
      });
      // No icon on the button means Pi, also when there is a choice.
      expect(trigger.hasAttribute("aria-description")).toBe(false);
      expect(trigger.innerHTML).toBe(plain[0]);
      if (kind === "draft") expect(screen.getByLabelText("Integration")).toBeTruthy();
      else {
        expect(screen.queryByLabelText("Integration")).toBeNull();
        expect(within(dialog).getByText("Session integration")).toBeTruthy();
      }
      await act(async () => {
        await directory.change({ id: plugin.id });
      });
      expect(trigger.hasAttribute("aria-description")).toBe(false);
      expect([trigger.innerHTML, dialog.innerHTML]).toEqual(plain);
    },
  );

  it("keeps an unavailable draft editable and leaves a Pi-only picker after an explicit switch", async () => {
    const user = userEvent.setup();
    using f = createRendererStoreFixture({
      projects: [project],
      client: {
        integrationPlugins: { list: async () => [pi] },
        models: { list: async () => [base] },
        workspaces: { loadStagedSlashCommands: async () => [] },
      },
    });
    const { root } = f;
    const session = root.sessionRegistry.pendingSessions.prepareStaged(project.path, "staged");
    await root.sessionRegistry.pendingSessions.setConfiguration("staged", preset);
    root.navigationStore.selectProjectSession("staged");
    root.projectWorkbenchStore.showLoadedSession("staged");
    const conversation = session.conversationSessionStore;
    conversation.chatStore.setDraft("ready");
    expect(conversation.canSubmit).toBe(false);
    using _view = unmountOnDispose(
      render(
        <StoreProvider store={root}>
          <ProjectConversationSurface />
        </StoreProvider>,
      ),
    );
    const trigger = screen.getByRole("button", { name: "Model configuration" });
    await waitFor(() => expect(trigger.textContent).toContain("Unavailable"));
    expect(trigger.textContent).not.toContain(preset.modelId);
    await user.click(trigger);
    expect(screen.getByRole("alert").textContent).toContain("scripted is unavailable");
    expect(conversation.configurationStore.integration).toBe(plugin.id);
    // With only Pi left there is nothing to narrow, and its models are the way out.
    expect(screen.queryByLabelText("Integration")).toBeNull();
    await user.click(screen.getByRole("button", { name: new RegExp(`^${base.name}`) }));
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(conversation.configurationStore.integration).toBe("pi");
    expect(conversation.canSubmit).toBe(true);
    await user.click(trigger);
    expect(screen.queryByLabelText("Integration")).toBeNull();
    expect(within(screen.getByRole("dialog")).queryByText("Pi")).toBeNull();
    expect(trigger.hasAttribute("aria-description")).toBe(false);
  });

  it("keeps unverified drafts blocked and reports why", async () => {
    const user = userEvent.setup();
    using f = createRendererStoreFixture({
      projects: [project],
      client: {
        integrationPlugins: {
          list: async () => {
            throw new Error("Descriptor lookup failed");
          },
        },
        models: { list: async () => [{ ...base, authenticated: false }] },
      },
    });
    const { root } = f;
    const session = root.sessionRegistry.pendingSessions.prepareStaged(project.path, "unverified");
    await root.sessionRegistry.pendingSessions.setConfiguration("unverified", preset);
    root.navigationStore.selectProjectSession("unverified");
    const conversation = session.conversationSessionStore;
    conversation.chatStore.setDraft("ready");
    using _view = unmountOnDispose(
      render(<ChatConfigurationSelector configuration={conversation.configurationStore} />),
    );
    const trigger = screen.getByRole("button", { name: "Model configuration" });
    await waitFor(() => expect(trigger.textContent).toContain("Not verified"));
    expect(conversation.canSubmit).toBe(false);
    await user.click(trigger);
    expect(screen.getByRole("alert").textContent).toContain("Descriptor lookup failed");
    expect(screen.queryByRole("button", { name: new RegExp(`^${base.name}`) })).toBeNull();
    expect(conversation.configurationStore.integration).toBe(plugin.id);
    expect(conversation.canSubmit).toBe(false);
  });

  it.each(["preset", "last used"])(
    "requires a fresh choice for a missing implicit %s without changing the stored preference",
    async (source) => {
      const user = userEvent.setup();
      const local = {
        id: "00000000-0000-4000-8000-000000000003",
        name: "Use my model",
        provider: base.provider,
        modelId: base.id,
        thinkingLevel: "medium" as const,
        fastMode: false,
      };
      using f = createRendererStoreFixture({
        projects: [project],
        client: {
          integrationPlugins: { list: async () => [pi] },
          models: { list: async () => [base] },
        },
      });
      const { root } = f;
      root.settingsStore.applyApplicationState(1, {
        ...defaultApplicationState(),
        modelPresets: [preset, local],
        defaultModelPresetId: source === "preset" ? preset.id : undefined,
      });
      if (source !== "preset") root.settingsStore.modelPresets.recordUsage(preset);
      const session = root.sessionRegistry.pendingSessions.prepareStaged(project.path, "fresh");
      root.navigationStore.selectProjectSession("fresh");
      root.projectWorkbenchStore.showLoadedSession("fresh");
      const conversation = session.conversationSessionStore;
      conversation.chatStore.setDraft("hello");
      using _view = unmountOnDispose(
        render(<ChatConfigurationSelector configuration={conversation.configurationStore} />),
      );
      const trigger = screen.getByRole("button", { name: "Model configuration" });
      expect(trigger.textContent).toBe("Choose model");
      await waitFor(() => expect(root.modelCatalogStore.integrations.loaded).toBe(true));
      expect(trigger.textContent).toBe("Choose model");
      expect(conversation.canSubmit).toBe(false);
      expect(root.projectSessionCreationStore.request("fresh")?.configuration).toBeUndefined();
      await user.click(trigger);
      expect(screen.queryByLabelText("Integration")).toBeNull();
      expect(screen.queryByText(preset.name)).toBeNull();
      await user.click(screen.getByText(local.name));
      expect(conversation.canSubmit).toBe(true);
      expect(root.projectSessionCreationStore.request("fresh")?.configuration?.preset?.id).toBe(
        local.id,
      );
      expect(root.settingsStore.modelPresets.defaultConfiguration?.integration).toBe(plugin.id);
    },
  );

  it("starts a new session on the default integration and model without another choice", async () => {
    const start = vi.fn<Client["projectSessions"]["start"]>(async () =>
      TurnId.make("40000000-0000-4000-8000-000000000009"),
    );
    const resolve = vi.fn<Client["modelPresets"]["resolve"]>(async () => preset);
    using f = await defaultDraft({
      client: {
        integrationPlugins: { list },
        modelPresets: { resolve },
        projectSessions: { start },
        workspaces: {
          loadStagedSlashCommands: async () => [],
          generateSessionTitle: async () => undefined,
        },
      },
    });
    await waitFor(() => expect(resolve).toHaveBeenCalledWith(preset.id, expect.anything()));
    expect(screen.queryByText(/default preset/)).toBeNull();
    await f.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    expect(start.mock.calls[0]?.[0].configuration).toEqual({
      integration: plugin.id,
      options: preset.options,
      provider: preset.provider,
      modelId: preset.modelId,
      thinkingLevel: preset.thinkingLevel,
      fastMode: false,
      preset: { id: preset.id },
    });
    // The answer to the check must not make the open draft ask again.
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("explains a withdrawn default model before sending, retries it, and accepts another choice", async () => {
    const start = vi.fn<Client["projectSessions"]["start"]>();
    const message =
      "Scripted can’t use openai/gpt-5 from the default preset “Scripted preset”: Unknown model.";
    let withdrawn = true;
    const events: string[] = [];
    const resolve = vi.fn<Client["modelPresets"]["resolve"]>(async () => {
      events.push("resolve");
      if (withdrawn) throw new ClientError("rejected", "modelPresets.resolve", message, message);
      return preset;
    });
    const saved = Promise.withResolvers<void>();
    const update = vi.fn<Client["modelPresets"]["update"]>(async (input) => {
      await saved.promise;
      withdrawn = false;
      events.push("saved");
      return { presets: [input, localPreset], defaultPresetId: preset.id };
    });
    using f = await defaultDraft({
      client: {
        integrationPlugins: { list },
        modelPresets: { resolve, update },
        projectSessions: { start },
      },
    });
    expect(await screen.findByText(message)).toBeTruthy();
    const trigger = screen.getByRole("button", { name: "Model configuration" });
    expect(trigger.textContent).toBe("Choose model");
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
    expect(f.configuration()).toBeUndefined();
    await expect(f.conversation.sendMessage("Send anyway")).rejects.toThrow(message);
    expect(start).not.toHaveBeenCalled();

    // The same default is what the user configured, so it may start once it works again.
    withdrawn = false;
    await f.user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText(message)).toBeNull());
    expect(f.configuration()).toMatchObject({ integration: plugin.id, preset: { id: preset.id } });
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", false);

    withdrawn = true;
    const edited = { ...preset, modelId: "older" };
    act(() => f.setDefault(2, preset.id, [edited, localPreset]));
    expect(await screen.findByText(message)).toBeTruthy();

    // Fixing the preset in Settings is checked after it is saved, never against the old model.
    events.length = 0;
    act(() => void f.root.settingsStore.modelPresets.updatePreset({ ...preset, modelId: "new" }));
    await act(async () => saved.resolve());
    await waitFor(() => expect(events).toEqual(["saved", "resolve"]));
    await waitFor(() => expect(f.configuration()).toMatchObject({ modelId: "new" }));
    expect(screen.queryByText(message)).toBeNull();

    withdrawn = true;
    act(() => f.setDefault(3, preset.id, [edited, localPreset]));
    expect(await screen.findByText(message)).toBeTruthy();
    await f.user.click(trigger);
    await f.user.click(screen.getByText(localPreset.name));
    expect(screen.queryByText(message)).toBeNull();
    expect(f.configuration()?.integration).toBeUndefined();
    expect(f.configuration()?.preset?.id).toBe(localPreset.id);
    expect(f.root.settingsStore.modelPresets.defaultConfiguration?.integration).toBe(plugin.id);
  });

  it("does not block a draft when the default could not be checked", async () => {
    const resolve = vi.fn<Client["modelPresets"]["resolve"]>(async () => {
      throw new ClientError("transport", "modelPresets.resolve", "Connection lost", "");
    });
    using f = await defaultDraft({
      client: { integrationPlugins: { list }, modelPresets: { resolve } },
    });
    await waitFor(() => expect(resolve).toHaveBeenCalled());
    expect(f.conversation.canSubmit).toBe(true);
    expect(f.configuration()?.integration).toBe(plugin.id);
  });

  it("names an integration turned off after it became the default, and resumes only that default", async () => {
    let entries = [pi, plugin];
    const resolve = vi.fn<Client["modelPresets"]["resolve"]>(async () => preset);
    using f = await defaultDraft({
      client: { integrationPlugins: { list: async () => entries }, modelPresets: { resolve } },
    });
    const { root } = f;
    const reload = () => act(async () => root.modelCatalogStore.integrations.load());
    await waitFor(() => expect(f.conversation.canSubmit).toBe(true));
    entries = [pi];
    await reload();
    const notice =
      /default preset “Scripted preset” needs the scripted integration, which is not installed/;
    expect(screen.getByText(notice)).toBeTruthy();
    expect(f.conversation.canSubmit).toBe(false);
    expect(f.configuration()).toBeUndefined();

    // Another default may bill elsewhere. This draft must not adopt it on its own.
    act(() => f.setDefault(2, localPreset.id));
    expect(screen.getByText(/default model changed after this draft was opened/)).toBeTruthy();
    expect(f.configuration()).toBeUndefined();

    act(() => f.setDefault(3, preset.id));
    await f.user.click(screen.getByRole("button", { name: "Open Integrations" }));
    expect(root.settingsStore.activePage).toBe("integrations");
    act(() => root.navigationStore.selectProjectSession("fresh"));
    entries = [pi, plugin];
    await reload();
    expect(screen.queryByText(notice)).toBeNull();
    expect(f.configuration()?.integration).toBe(plugin.id);
    expect(f.conversation.canSubmit).toBe(true);
  });

  it("does not assign an owner when an unrelated plugin exists or the missing default changes", async () => {
    const user = userEvent.setup();
    const other = { ...plugin, id: "other", name: "Other" };
    using f = createRendererStoreFixture({
      projects: [project],
      client: {
        integrationPlugins: { list: async () => [pi, other] },
        models: { list: async () => [base] },
      },
    });
    const { root } = f;
    root.settingsStore.applyApplicationState(1, {
      ...defaultApplicationState(),
      modelPresets: [preset],
      defaultModelPresetId: preset.id,
    });
    const session = root.sessionRegistry.pendingSessions.prepareStaged(project.path, "empty");
    root.navigationStore.selectProjectSession("empty");
    root.projectWorkbenchStore.showLoadedSession("empty");
    const conversation = session.conversationSessionStore;
    conversation.chatStore.setDraft("hello");
    using _view = unmountOnDispose(
      render(<ChatConfigurationSelector configuration={conversation.configurationStore} />),
    );
    await waitFor(() => expect(root.modelCatalogStore.integrations.loaded).toBe(true));
    const trigger = screen.getByRole("button", { name: "Model configuration" });
    expect(trigger.textContent).toBe("Choose model");
    expect(trigger.hasAttribute("aria-description")).toBe(false);
    act(() => root.settingsStore.applyApplicationState(2, defaultApplicationState()));
    expect(conversation.canSubmit).toBe(false);
    await user.click(trigger);
    const choice = screen.getByRole("combobox", { name: "Integration" });
    expect(choice.textContent).toBe("All");
    await focusSettled();
    // Narrowing the list is not a choice of owner.
    for (const name of ["Pi", other.name]) {
      await user.click(choice);
      await user.click(screen.getByRole("option", { name }));
      expect(choice.textContent).toBe(name);
      expect(conversation.canSubmit).toBe(false);
    }
    await user.click(screen.getByRole("button", { name: /^Default model/ }));
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(conversation.canSubmit).toBe(true);
    expect(root.projectSessionCreationStore.request("empty")?.configuration?.integration).toBe(
      other.id,
    );
  });

  it("offers the chosen integration's commands in a draft, also after it moves or changes model", async () => {
    const loadStagedSlashCommands = vi.fn<Client["workspaces"]["loadStagedSlashCommands"]>(
      async (path, integration) => [
        {
          name: `skill:${integration}-${path.slice(1)}`,
          source: "skill",
          sourceInfo: { path, source: integration, scope: "user", origin: "top-level" },
        },
      ],
    );
    using f = createRendererStoreFixture({
      projects: [project],
      client: {
        integrationPlugins: { list: async () => [pi, plugin] },
        workspaces: { loadStagedSlashCommands },
      },
    });
    const { root } = f;
    await root.modelCatalogStore.integrations.load();
    root.settingsStore.applyApplicationState(0, {
      ...defaultApplicationState(),
      modelPresets: [preset],
      defaultModelPresetId: preset.id,
    });
    const session = root.sessionRegistry.pendingSessions.prepareStaged(project.path, "staged");
    const skills = () =>
      session.conversationSessionStore.chatStore.commands.flatMap(({ name, source }) =>
        source === "skill" ? [name] : [],
      );
    root.navigationStore.selectProjectSession("staged");
    await root.projectSessionCreationStore.loadStagedCommands("staged");
    expect(skills()).toEqual([`skill:${plugin.id}-${project.path.slice(1)}`]);
    root.sessionRegistry.pendingSessions.relocate("staged", "/other");
    await waitFor(() => expect(skills()).toEqual([`skill:${plugin.id}-other`]));
    root.sessionRegistry.pendingSessions.setConfiguration("staged", {
      provider: base.provider,
      modelId: base.id,
      thinkingLevel: "off",
      fastMode: false,
    });
    await waitFor(() => expect(skills()).toEqual(["skill:pi-other"]));
  });

  it("keeps management actions on desktop when viewing integrations in the browser", async () => {
    using f = createRendererStoreFixture({ client: { integrationPlugins: { list } } });
    const { root } = f;
    await root.modelCatalogStore.integrations.load();
    root.settingsStore.selectPage("integrations");
    using _view = unmountOnDispose(
      render(<SettingsPage settings={root.settingsStore} browserMode />),
    );
    expect(screen.getByText("Scripted")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove scripted" })).toBeNull();
    expect(screen.queryByLabelText("Integration path")).toBeNull();
  });

  it("queues input sent while a queue owner is busy as a native follow-up, but past a paused queue as a prompt", async () => {
    const turnId = TurnId.make("10000000-0000-4000-8000-000000000001");
    const followUp = vi.fn<Client["sessionChats"]["followUp"]>(async () => turnId);
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () => turnId);
    const snapshot = queuedSnapshot({ queuePause: true });
    using f = renderChatSurface({ snapshot, client: { sessionChats: { followUp, prompt } } });
    const send = async (text: string) => {
      await f.user.type(screen.getByRole("combobox"), text);
      await f.user.keyboard("{Enter}");
    };
    await send("Later");
    await waitFor(() => expect(followUp).toHaveBeenCalledOnce());
    expect(followUp.mock.calls[0]?.[0]).toMatchObject({ text: "Later" });
    expect(followUp.mock.calls[0]?.[0].skipPausedQueue).toBeUndefined();
    expect(prompt).not.toHaveBeenCalled();

    f.publish([...snapshot.parts], true, true);
    await send("Ahead of held");
    await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
    expect(prompt.mock.calls[0]?.[0]).toMatchObject({
      text: "Ahead of held",
      skipPausedQueue: true,
    });

    f.publish([], false);
    await send("Idle");
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
    expect(prompt.mock.calls[1]?.[0]).toMatchObject({ text: "Idle" });
    expect(followUp).toHaveBeenCalledOnce();
  });

  it("uses the native steering command for a steer-only integration, never queued promotion", async () => {
    const steer = vi.fn<Client["sessionChats"]["steer"]>(async () =>
      TurnId.make("10000000-0000-4000-8000-000000000001"),
    );
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>();
    using fixture = renderChatSurface({
      snapshot: {
        streaming: true,
        integration: plugin.id,
        integrationCapabilities: { steer: true },
      },
      client: { sessionChats: { steer, prompt } },
    });
    await fixture.user.type(screen.getByRole("combobox"), "change direction");
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(fixture.chat.canSteerQueuedPrompt).toBe(false);
    await fixture.user.click(screen.getByRole("button", { name: "Steer" }));
    await waitFor(() =>
      expect(steer).toHaveBeenCalledWith(
        expect.objectContaining({ text: "change direction" }),
        expect.anything(),
      ),
    );
    expect(prompt).not.toHaveBeenCalled();
  });

  it("shows auth-only accounts and isolates catalog errors", async () => {
    const user = userEvent.setup();
    const login = vi.fn<Client["models"]["login"]>(async () => {});
    using f = createRendererStoreFixture({
      client: {
        integrationPlugins: { list },
        models: {
          login,
          list: async (options) => {
            options?.onIntegrations?.([
              { integration: "disabled", name: "Offline", providers: [], error: "Catalog failed" },
              {
                integration: "scripted",
                name: "Scripted",
                providers: [
                  { id: "openai", name: "OpenAI", authTypes: ["oauth"], authenticated: false },
                ],
              },
            ]);
            return [base];
          },
        },
      },
    });
    const { root } = f;
    await root.modelCatalogStore.ensureLoaded();
    root.settingsStore.selectPage("providers");
    using _view = unmountOnDispose(render(<SettingsPage settings={root.settingsStore} />));
    expect(screen.getByText("Catalog failed")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Connect" }));
    expect(login).toHaveBeenCalledWith(
      { provider: "openai", integration: "scripted", authType: "oauth" },
      expect.anything(),
    );
  });

  it("routes sign-in codes to their integration and requesting dialog despite a Pi provider collision", async () => {
    using fixture = createRendererStoreFixture({
      client: { models: { list: async () => [base, model] }, integrationPlugins: { list } },
    });
    const { root } = fixture;
    await root.modelCatalogStore.ensureLoaded();
    const settings = root.settingsStore;
    settings.selectPage("providers");
    const notice = {
      type: "device_code" as const,
      verificationUri: "https://example.com",
      userCode: "123456",
    };
    settings.providers.receiveAuthNotice({
      provider: base.provider,
      integration: plugin.id,
      notice,
    });
    expect(
      settings.providers.authNoticeForRequest({
        sessionId: "provider-settings:2:a",
        title: "Provider authentication · openai",
      }),
    ).toBeUndefined();
    expect(
      settings.providers.authNoticeForRequest({
        sessionId: "provider-settings:2:b",
        title: "Provider authentication · scripted · openai",
      }),
    ).toEqual(notice);
    using _view = unmountOnDispose(render(<SettingsPage settings={settings} />));
    expect(screen.getByText("123456").closest("article")?.textContent).toContain("scripted");
  });

  it("restores live plugin options without offering Pi reasoning or speed controls", async () => {
    const user = userEvent.setup();
    using f = createRendererStoreFixture({
      projects: [project],
      sessions: [bound],
      client: { integrationPlugins: { list }, models: { list: async () => [model] } },
    });
    const session = f.root.sessionRegistry.load(bound.sessionId, project.path);
    applyConversationUpdate(session.model, {
      _tag: "Snapshot",
      revision: 1,
      snapshot: {
        ...configurationSnapshot(bound.sessionId, [model]),
        integration: plugin.id,
        integrationCapabilities: { configure: true },
        options: { tone: "long" },
      },
    });
    const config = session.conversationSessionStore.configurationStore;
    using _view = unmountOnDispose(render(<ChatConfigurationSelector configuration={config} />));
    await user.click(screen.getByRole("button", { name: "Model configuration" }));
    expect(await within(screen.getByRole("dialog")).findByText(plugin.name)).toBeTruthy();
    expect(screen.queryByLabelText("Effort")).toBeNull();
    await user.click(screen.getByText("Change model"));
    expect(screen.queryByLabelText("Integration")).toBeNull();
    await user.click(await screen.findByRole("button", { name: /Scripted model.*gpt-5/ }));
    expect(screen.getByLabelText("Tone")).toHaveProperty("value", "long");
  });

  it("does not fetch a catalog on startup, waits for approval, and only changes availability from authority", async () => {
    const user = userEvent.setup();
    const models = vi.fn(async () => [model]);
    const remove = vi
      .fn<Client["integrationPlugins"]["remove"]>()
      .mockRejectedValueOnce(new Error("Removal declined"))
      .mockResolvedValueOnce([pi]);
    const install = vi.fn<Client["integrationPlugins"]["install"]>(list);
    using f = createRendererStoreFixture({
      projects: [project],
      sessions: [bound],
      client: { integrationPlugins: { list, remove, install }, models: { list: models } },
    });
    const { root } = f;
    await root.initialize();
    const directory = root.modelCatalogStore.integrations;
    root.settingsStore.selectPage("integrations");
    root.navigationStore.showSettings();
    using _view = unmountOnDispose(render(<SettingsPage settings={root.settingsStore} />));
    expect(models).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Remove pi" })).toBeNull();
    const button = await screen.findByRole("button", { name: "Remove scripted" });
    await user.click(button);
    expect(await screen.findByText("Removal declined")).toBeTruthy();
    expect(root.projectWorkbenchStore.integrationUnavailable(bound.sessionId)).toBe(false);
    await user.click(button);
    await waitFor(() =>
      expect(root.projectWorkbenchStore.integrationUnavailable(bound.sessionId)).toBe(true),
    );
    expect(root.sessionCatalogStore.find(bound.sessionId)?.integration).toEqual(plugin.id);
    await user.type(screen.getByLabelText("Integration path"), "/trusted.ts");
    await user.click(screen.getByRole("button", { name: "Install integration" }));
    expect(install).toHaveBeenCalledWith(
      { path: "/trusted.ts" },
      expect.objectContaining({ signal: expect.anything() }),
    );
    await waitFor(() => expect(directory.available(plugin.id)?.name).toBe("Scripted"));
    expect(root.projectWorkbenchStore.integrationUnavailable(bound.sessionId)).toBe(false);
    expect(models).not.toHaveBeenCalled();
  });

  it("updates an installed integration in place from its recorded source without making sessions unavailable", async () => {
    const user = userEvent.setup();
    const installed = { ...plugin, path: "/trusted.ts" };
    const update = vi
      .fn<Client["integrationPlugins"]["update"]>()
      .mockRejectedValueOnce(new Error("Integration update was not approved."))
      .mockResolvedValueOnce([pi, { ...installed, name: "Scripted v2" }]);
    using f = createRendererStoreFixture({
      projects: [project],
      sessions: [bound],
      client: { integrationPlugins: { list: async () => [pi, installed], update } },
    });
    const { root } = f;
    await root.initialize();
    const directory = root.modelCatalogStore.integrations;
    root.settingsStore.selectPage("integrations");
    root.navigationStore.showSettings();
    using _view = unmountOnDispose(render(<SettingsPage settings={root.settingsStore} />));
    const button = await screen.findByRole("button", { name: "Update scripted" });
    expect(screen.queryByRole("button", { name: "Update pi" })).toBeNull();
    await user.click(button);
    expect(await screen.findByText("Integration update was not approved.")).toBeTruthy();
    expect(update).toHaveBeenCalledWith(
      { id: plugin.id },
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(directory.available(plugin.id)?.name).toBe("Scripted");
    await user.click(button);
    await waitFor(() => expect(directory.available(plugin.id)?.name).toBe("Scripted v2"));
    expect(screen.queryByText("Integration update was not approved.")).toBeNull();
    expect(root.projectWorkbenchStore.integrationUnavailable(bound.sessionId)).toBe(false);
  });

  it("keeps model identities and capabilities separate, refuses in-place switches and leaves Stop available", async () => {
    const apply = vi.fn<Client["sessionChats"]["applyConfiguration"]>();
    using f = createRendererStoreFixture({
      projects: [project],
      sessions: [bound],
      client: {
        integrationPlugins: { list },
        models: { list: async () => [base, model] },
        sessionChats: { applyConfiguration: apply },
      },
    });
    const { root, models } = f;
    await root.modelCatalogStore.ensureLoaded();
    const accountGroups = root.modelCatalogStore.providerAccounts;
    expect(accountGroups.map((group) => group.models.map((entry) => entry.name))).toEqual([
      [base.name],
      [model.name],
    ]);
    const owner = root.sessionRegistry.load(bound.sessionId, project.path);
    const other = root.sessionRegistry.load("other", project.path);
    applyConversationUpdate(models.projectConversation(bound.sessionId, project.path), {
      _tag: "Snapshot",
      revision: 1,
      snapshot: {
        ...configurationSnapshot(bound.sessionId, [model]),
        integration: plugin.id,
        integrationCapabilities: plugin.capabilities,
        streaming: true,
      },
    });
    applyConversationUpdate(models.projectConversation("other", project.path), {
      _tag: "Snapshot",
      revision: 1,
      snapshot: configurationSnapshot("other", [base]),
    });
    expect(other.model.model?.name).toEqual(base.name);
    expect(owner.model.model?.name).toEqual(model.name);
    const { chatStore: chat, configurationStore: config } = owner.conversationSessionStore;
    expect(chat.canPasteImages).toBe(false);
    expect(chat.canSteerQueuedPrompt).toBe(false);
    expect(chat.canEditQueuedPrompt).toBe(false);
    expect(config.canConfigure).toBe(false);
    using _summary = unmountOnDispose(
      render(<ChatConfigurationSelector configuration={chat.composerConfiguration!} />),
    );
    expect(screen.queryByRole("button", { name: /^Model configuration/ })).toBeNull();
    expect(await screen.findByRole("img", { name: plugin.name })).toBeTruthy();
    await config.selectConfiguration({
      provider: base.provider,
      modelId: base.id,
      thinkingLevel: "off",
      fastMode: false,
    });
    expect(apply).not.toHaveBeenCalled();
    expect(config.error).toMatch(/cannot be changed/);
    await config.selectModel("openai/gpt-5");
    expect(config.error).toMatch(/does not support changing models/);
    chat.setDraft("wait for idle");
    using _view = unmountOnDispose(render(<ChatSubmitAction store={chat} />));
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(other.conversationSessionStore.chatStore.canSteerQueuedPrompt).toBe(true);
  });

  it("allows choosing an integration only before first send and keeps preset options in the pending request", async () => {
    const user = userEvent.setup();
    using f = createRendererStoreFixture({
      projects: [project],
      client: { integrationPlugins: { list }, models: { list: async () => [base, model] } },
    });
    const { root } = f;
    root.settingsStore.applyApplicationState(0, {
      ...defaultApplicationState(),
      modelPresets: [preset],
    });
    const session = root.sessionRegistry.pendingSessions.prepareStaged(project.path, "draft");
    await session.conversationSessionStore.configurationStore.selectModel("openai/gpt-5");
    const config = session.conversationSessionStore.configurationStore;
    using _view = unmountOnDispose(render(<ChatConfigurationSelector configuration={config} />));
    await user.click(screen.getByRole("button", { name: "Model configuration" }));
    const trigger = screen.getByRole("button", { name: "Model configuration" });
    const choice = () => screen.getByRole("combobox", { name: "Integration" });
    const sections = () =>
      screen.getAllByRole("region").map((region) => region.getAttribute("aria-label"));
    const show = async (name: string) => {
      await focusSettled();
      await user.click(choice());
      await user.click(screen.getByRole("option", { name }));
    };
    await waitFor(() => expect(choice().textContent).toBe("All"));
    await user.click(screen.getByText("Change model"));
    await waitFor(() => expect(sections()).toEqual(["Model presets", "OpenAI", plugin.name]));

    // Narrowing the list leaves the draft as it is, and lasts until the picker closes.
    const before = root.projectSessionCreationStore.request("draft")?.configuration;
    await show(plugin.name);
    expect(sections()).toEqual(["Model presets", plugin.name]);
    await show("Pi");
    expect(sections()).toEqual(["OpenAI"]);
    expect(root.projectSessionCreationStore.request("draft")?.configuration).toEqual(before);
    await user.keyboard("{Escape}");
    await user.click(trigger);
    expect(choice().textContent).toBe("All");

    // Both owners offer openai/gpt-5; the row decides which one runs it.
    await user.click(screen.getByText("Change model"));
    await user.click(screen.getByRole("button", { name: /^Scripted model/ }));
    await user.selectOptions(screen.getByLabelText("Tone"), "long");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(root.projectSessionCreationStore.request("draft")?.configuration).toEqual({
      integration: plugin.id,
      options: { tone: "long" },
      provider: model.provider,
      modelId: model.id,
      thinkingLevel: "off",
      fastMode: false,
    });
    expect(trigger.getAttribute("aria-label")).toBe(`Model configuration, ${plugin.name}`);
    expect(trigger.querySelector('[data-slot="integration-icon"]')).toBeTruthy();
    await user.click(trigger);
    expect(choice().textContent).toBe("All");
    await user.click(screen.getByText("Change model"));
    await user.click(
      within(screen.getByRole("region", { name: "OpenAI" })).getByRole("button", {
        name: /^GPT-5/,
      }),
    );
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(config.integration).toBe("pi");

    await user.click(trigger);
    await user.click(screen.getByText("Change model"));
    await user.click(screen.getByText(preset.name));
    expect(root.projectSessionCreationStore.request("draft")?.configuration).toEqual({
      integration: plugin.id,
      options: preset.options,
      provider: base.provider,
      modelId: base.id,
      thinkingLevel: "high",
      fastMode: false,
      preset: { id: preset.id },
    });
  });

  it("creates a default-model preset with instructions and integration options without changing Pi-only defaults", async () => {
    const user = userEvent.setup();
    const create = vi.fn<Client["modelPresets"]["create"]>(async (input) => ({
      presets: [{ ...input, id: preset.id }],
    }));
    using f = createRendererStoreFixture({
      client: {
        integrationPlugins: { list },
        models: {
          list: async () => [
            base,
            { ...model, defaults: { provider: base.provider, modelId: base.id } },
          ],
        },
        modelPresets: { create },
      },
    });
    const { root } = f;
    await root.modelCatalogStore.ensureLoaded();
    using _view = unmountOnDispose(render(<SettingsPage settings={root.settingsStore} />));
    await user.click(screen.getByRole("button", { name: "New preset" }));
    await user.type(screen.getByLabelText("Name"), "Custom");
    await user.selectOptions(screen.getByLabelText("Integration"), plugin.id);
    await user.click(screen.getByRole("button", { name: "Preset model" }));
    await user.selectOptions(screen.getByLabelText("Tone"), "brief");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    await user.type(screen.getByLabelText(/^Prompt/), "Respond briefly.");
    await user.click(screen.getByRole("button", { name: "Save preset" }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          integration: plugin.id,
          provider: "",
          modelId: "",
          options: { tone: "brief" },
          prompt: "Respond briefly.",
        }),
        expect.anything(),
      ),
    );
    expect(root.settingsStore.modelPresets.piPresets).toHaveLength(0);
  });
});
