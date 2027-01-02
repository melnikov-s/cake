/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot, createStore, mount } from "r-state-tree";
import { observer } from "r-state-tree/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { Client } from "../../../src/renderer/client/Client";
import { Chat } from "../../../src/renderer/components/chat";
import { WorktreePill } from "../../../src/renderer/components/worktree-pill";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { applySessionSignalsUpdate } from "../../../src/renderer/reducers/SessionSignalsReducer";
import {
  MessageOutboxStore,
  type MessageOutboxStoreProps,
} from "../../../src/renderer/stores/MessageOutboxStore";
import { browserStorage } from "../../helpers/browserStorage";
import { hostConnection } from "../../helpers/hostConnection";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";

type Commands = Awaited<ReturnType<Client["workspaces"]["loadStagedSlashCommands"]>>;
function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Value>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function mcp(): Commands[number] {
  return {
    name: "mcp",
    description: "MCP",
    source: "extension",
    sourceInfo: {
      path: "/native/mcp.ts",
      source: "Pi MCP",
      scope: "user",
      origin: "top-level",
    },
  };
}
function skill(name: string): Commands[number] {
  return {
    name: `skill:${name}`,
    description: `${name} skill`,
    source: "skill",
    sourceInfo: {
      path: `/skills/${name}/SKILL.md`,
      source: name,
      scope: "project",
      origin: "top-level",
    },
  };
}

async function renderStaged(
  load: Client["workspaces"]["loadStagedSlashCommands"],
  client: Pick<TestClientOverrides, "outbox" | "sessionChats"> = {},
) {
  const started = deferred<TurnId>();
  const start = vi.fn<Client["projectSessions"]["start"]>(() => started.promise);
  const loadCommands = vi.fn(load);
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project", name: "Project" })],
    client: {
      ...client,
      workspaces: {
        loadStagedSlashCommands: loadCommands,
        generateSessionTitle: async () => undefined,
      },
      projectSessions: { start, open: async () => undefined },
      managedWorktrees: {
        create: async () => ({
          projectPath: "/project",
          worktreePath: "/worktree",
          branch: "agent/task",
          baseBranch: "main",
          state: "active",
          createdAt: "2026-01-01T00:00:00.000Z",
        }),
        landing: async () => ({}),
      },
    },
  });
  fixture.root.projectWorkbenchStore.projectOpenStore.activate("/project");
  await fixture.root.projectWorkbenchStore.startNewSession("/project");
  const session = fixture.root.projectWorkbenchStore.activeSession;
  if (!session) throw new Error("Expected an unsent Project Session");
  const Surface = observer(function Surface() {
    if (!fixture.root.sessionRegistry.findSession(session!.sessionId)) return null;
    return (
      <Chat
        store={session!.conversationSessionStore.chatStore}
        embedded
        composerFocusEnabled={false}
        composerHeader={
          <WorktreePill
            creation={fixture.root.projectSessionCreationStore.worktrees}
            actions={session!.worktreeStore}
            sessionId={session!.sessionId}
            projectPath="/project"
            configuring={fixture.root.sessionRegistry.pendingSessions.isTemporary(
              session!.sessionId,
            )}
            record={fixture.root.sessionCatalogStore.managedWorktree(session!.workspacePath)}
            onConfigured={() =>
              session!.conversationSessionStore.composerStore.draftStore.requestFocus()
            }
          />
        }
      />
    );
  });
  const view = render(<Surface />);
  return {
    fixture,
    session,
    user: userEvent.setup(),
    start,
    loadCommands,
    failStart() {
      act(() => started.reject(new Error("Start cancelled")));
    },
    observeRuntime() {
      act(() =>
        applyConversationUpdate(session.model, {
          _tag: "Snapshot",
          revision: 1,
          snapshot: {
            sessionId: session.sessionId,
            sessionFile: "/worktree/session.jsonl",
            parts: [],
            models: [],
            thinkingLevel: "off",
            availableThinkingLevels: ["off"],
            streaming: false,
            diagnostics: [],
            commands: [mcp()],
            compatibility: { resources: [], diagnostics: [] },
            extensionUi: { statuses: [] },
            tree: [],
          },
        }),
      );
    },
    async materialize(workspacePath = "/worktree") {
      await act(async () => {
        started.resolve(TurnId.make("10000000-0000-4000-8000-000000000001"));
        await started.promise;
      });
      act(() =>
        applyConversationUpdate(
          fixture.models.projectConversation(session.sessionId, workspacePath),
          {
            _tag: "Snapshot",
            revision: 1,
            snapshot: {
              sessionId: session.sessionId,
              sessionFile: "/worktree/session.jsonl",
              parts: [],
              models: [],
              thinkingLevel: "off",
              availableThinkingLevels: ["off"],
              streaming: false,
              diagnostics: [],
              commands: [skill("runtime")],
              compatibility: { resources: [], diagnostics: [] },
              extensionUi: { statuses: [] },
              tree: [],
            },
          },
        ),
      );
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

async function showCommands(user: ReturnType<typeof userEvent.setup>) {
  await user.clear(screen.getByRole("combobox", { name: "Message" }));
  await user.type(screen.getByRole("combobox", { name: "Message" }), "/");
}
async function startInWorktree(user: ReturnType<typeof userEvent.setup>) {
  await user.clear(screen.getByRole("combobox", { name: "Message" }));
  await user.click(screen.getByRole("button", { name: "New worktree" }));
  await user.type(screen.getByRole("combobox", { name: "Message" }), "Implement the task");
  await user.click(screen.getByRole("button", { name: "Send" }));
}
function command(name: string) {
  return screen.queryByRole("option", { name: new RegExp(name) });
}
afterEach(cleanup);

describe("Staged session command workflow", () => {
  it("completes a staged skill with Enter without starting a runtime, then sends it with the first prompt", async () => {
    using staged = await renderStaged(async () => [skill("review")]);
    const input = screen.getByRole("combobox", { name: "Message" });
    await staged.user.type(input, "/skill:rev");
    expect(await screen.findByRole("option", { name: /review skill/ })).toBeDefined();
    await staged.user.keyboard("{Enter}");

    expect(input).toHaveProperty("value", "/skill:review ");
    expect(staged.fixture.root.projectSessionObservationTargets).toEqual([]);
    expect(staged.start).not.toHaveBeenCalled();
    await staged.user.type(input, "Review the plan{Enter}");
    await waitFor(() =>
      expect(staged.start).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          sessionId: staged.session.sessionId,
          text: "/skill:review Review the plan",
          workingDirectory: "/project",
        }),
        expect.anything(),
      ),
    );
    await staged.materialize("/project");
  });

  it("adds skills to the open slash menu when discovery started on entry finishes", async () => {
    const first = deferred<Commands>();
    using staged = await renderStaged(() => first.promise);
    const input = screen.getByRole("combobox", { name: "Message" });
    expect(staged.loadCommands).toHaveBeenCalledExactlyOnceWith(
      "/project",
      "pi",
      expect.anything(),
    );
    expect(screen.queryByRole("button", { name: "Skills" })).toBeNull();
    await staged.user.type(input, "/");
    const menu = screen.getByRole("listbox", { name: "Slash commands" });
    expect(within(menu).getByRole("option", { name: /\/model/ })).toBeDefined();
    expect(within(menu).queryByRole("option", { name: /review skill/ })).toBeNull();
    await act(async () => first.resolve([skill("review")]));
    expect(within(menu).getByRole("option", { name: /\/model/ })).toBeDefined();
    expect(within(menu).getByRole("option", { name: /review skill/ })).toBeDefined();
    await staged.user.keyboard("{ArrowUp}{Enter}");
    expect(input).toHaveProperty("value", "/skill:review ");
    expect(staged.start).not.toHaveBeenCalled();
  });

  it("keeps the draft when the prepared checkout does not have the selected skill", async () => {
    using staged = await renderStaged(async (path) =>
      path === "/project" ? [skill("review")] : [skill("worktree")],
    );
    const input = screen.getByRole("combobox", { name: "Message" });
    await staged.user.type(input, "/skill:review Review the plan");
    await staged.user.click(screen.getByRole("button", { name: "New worktree" }));
    await staged.user.click(screen.getByRole("button", { name: "Send" }));
    expect(
      await screen.findByText("/skill:review is not available in the selected working directory."),
    ).toBeDefined();
    expect(input).toHaveProperty("value", "/skill:review Review the plan");
    expect(staged.start).not.toHaveBeenCalled();
    expect(staged.fixture.root.projectSessionObservationTargets).toEqual([]);
  });

  it("rejects /sidechat before a conversation exists without starting a session", async () => {
    using staged = await renderStaged(async () => []);
    await staged.user.type(screen.getByRole("combobox", { name: "Message" }), "/sidechat");
    await staged.user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Side chats require an existing conversation")).toBeDefined();
    expect(screen.getByRole("combobox", { name: "Message" })).toHaveProperty("value", "/sidechat");
    expect(staged.start).not.toHaveBeenCalled();
  });

  it("attaches command-only runtime observation before accepting the first command without projecting a user message", async () => {
    using staged = await renderStaged(async () => [mcp()]);
    await staged.user.type(screen.getByRole("combobox", { name: "Message" }), "/mcp");
    await staged.user.keyboard("{Escape}");
    await staged.user.click(screen.getByRole("button", { name: "Send" }));
    expect(staged.start).not.toHaveBeenCalled();
    expect(staged.fixture.root.projectSessionObservationTargets).toEqual([
      { sessionId: staged.session.sessionId, workingDirectory: "/project", allowCreate: true },
    ]);
    expect(screen.queryByText("/mcp", { exact: true })).toBeNull();
    staged.observeRuntime();
    await waitFor(() =>
      expect(staged.start).toHaveBeenCalledWith(
        expect.objectContaining({ text: "/mcp", sessionId: staged.session.sessionId }),
        expect.anything(),
      ),
    );
    await staged.materialize();
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Message" })).toHaveProperty("value", ""),
    );
    expect(screen.queryByText("/mcp", { exact: true })).toBeNull();
  });

  it("reopens a command-only session after its runtime is released, recreating it with the chosen model", async () => {
    using staged = await renderStaged(async () => [mcp()]);
    const { root, models } = staged.fixture;
    const sessionId = staged.session.sessionId;
    const fixtureModel = {
      provider: "mcp-fixture",
      modelId: "fixture",
      thinkingLevel: "off",
      fastMode: false,
    } as const;
    await act(() => root.sessionRegistry.pendingSessions.setConfiguration(sessionId, fixtureModel));
    await staged.user.type(screen.getByRole("combobox", { name: "Message" }), "/mcp");
    await staged.user.keyboard("{Escape}");
    await staged.user.click(screen.getByRole("button", { name: "Send" }));
    staged.observeRuntime();
    await waitFor(() => expect(staged.start).toHaveBeenCalled());
    // The live runtime is reported in background signals while it runs; no transcript exists.
    const signal = {
      sessionId,
      projectPath: "/project",
      workingDirectory: "/project",
      running: false,
      unread: false,
    };
    act(() =>
      applySessionSignalsUpdate(models.sessionCatalog, { _tag: "Upserted", session: signal }),
    );
    await staged.materialize("/project");

    // The user moves on; the idle runtime is released and its signal disappears.
    await act(() => root.projectWorkbenchStore.startNewSession("/project"));
    expect(root.projectWorkbenchStore.activeSessionId).not.toBe(sessionId);
    act(() => applySessionSignalsUpdate(models.sessionCatalog, { _tag: "Removed", sessionId }));

    // Going back must reopen it, not ask the disk catalog for a transcript that never existed.
    await act(() => root.projectWorkbenchStore.openSession(sessionId));
    expect(root.projectWorkbenchStore.error).toBeUndefined();
    expect(root.projectWorkbenchStore.activeSessionId).toBe(sessionId);
    expect(root.projectSessionObservationTargets).toContainEqual({
      sessionId,
      workingDirectory: "/project",
      allowCreate: true,
      configuration: fixtureModel,
    });
  });

  it("sends to a reopened command-only session from a remote window only after its runtime is back", async () => {
    // The server knows this session only while a window observes it.
    let running = false;
    const send = vi.fn<MessageOutboxStoreProps["send"]>(async (id) => {
      if (!running) throw new Error("This session no longer exists.");
      return TurnId.make(id);
    });
    const outbox = mount(
      createStore(MessageOutboxStore, {
        connection: hostConnection(),
        storage: browserStorage().storage,
        send,
        check: async () => "unknown",
        withdraw: async () => "withdrawn",
        connectionLost: () => false,
      }),
    );
    const prompt: Client["sessionChats"]["prompt"] = async (input, options) => {
      const message = {
        operation: "sessionChats.prompt",
        sessionId: input.sessionId,
        input,
      } as const;
      return TurnId.make(String(await outbox.deliver(message, options?.signal)));
    };
    using staged = await renderStaged(async () => [mcp()], { outbox, sessionChats: { prompt } });
    const { root, models } = staged.fixture;
    const { sessionId } = staged.session;
    const composer = () => screen.getByRole<HTMLTextAreaElement>("combobox", { name: "Message" });
    await staged.user.type(composer(), "/mcp");
    await staged.user.keyboard("{Escape}");
    await staged.user.click(screen.getByRole("button", { name: "Send" }));
    staged.observeRuntime();
    await waitFor(() => expect(staged.start).toHaveBeenCalled());
    await staged.materialize("/project");

    // The runtime was released and is observed again, but the server has not answered yet.
    const conversation = models.projectConversation(sessionId, "/project");
    act(() => {
      conversation.lifecycleObserved = true;
      conversation.runtimeReady = false;
    });
    expect(root.sessionRegistry.pendingSessions.isTemporary(sessionId)).toBe(false);
    await staged.user.type(composer(), "/mcp login");
    await staged.user.keyboard("{Escape}");
    await staged.user.click(screen.getByRole("button", { name: "Send" }));
    await act(async () => undefined);
    expect(composer().value).toBe("");
    expect(send).not.toHaveBeenCalled();
    running = true;
    act(() => {
      conversation.runtimeReady = true;
    });
    await waitFor(() =>
      expect(send.mock.calls).toMatchObject([
        [expect.any(String), { sessionId, input: { text: "/mcp login" } }],
      ]),
    );
    expect(composer().value).toBe("");
    outbox[Symbol.dispose]();
  });

  it("releases prepared observation after failed command start and retains the unsent draft for retry", async () => {
    using staged = await renderStaged(async () => [mcp()]);
    await staged.user.type(screen.getByRole("combobox", { name: "Message" }), "/mcp");
    await staged.user.keyboard("{Escape}");
    await staged.user.click(screen.getByRole("button", { name: "Send" }));
    staged.observeRuntime();
    await waitFor(() => expect(staged.start).toHaveBeenCalled());
    staged.failStart();
    expect(await screen.findByText("Start cancelled", { exact: true })).toBeDefined();
    expect(screen.getByRole("combobox", { name: "Message" })).toHaveProperty("value", "/mcp");
    expect(staged.fixture.root.projectSessionObservationTargets).toEqual([]);
  });

  it("cancels a removed command-only draft before runtime readiness without submitting or retaining observation", async () => {
    using staged = await renderStaged(async () => [mcp()]);
    await staged.user.type(screen.getByRole("combobox", { name: "Message" }), "/mcp");
    await staged.user.keyboard("{Escape}");
    await staged.user.click(screen.getByRole("button", { name: "Send" }));
    act(() => staged.fixture.root.sessionRegistry.removeSession(staged.session.sessionId));
    await act(async () => {
      await Promise.resolve();
    });
    expect(staged.start).not.toHaveBeenCalled();
    expect(staged.fixture.root.projectSessionObservationTargets).toEqual([]);
  });

  it("offers staged commands and clears the previous directory's skills while checkout discovery is pending", async () => {
    const replacement = deferred<Commands>();
    using fixture = await renderStaged(async (path) =>
      path === "/project" ? [skill("previous")] : replacement.promise,
    );
    await showCommands(fixture.user);
    expect(command("model")).not.toBeNull();
    expect(command("name")).not.toBeNull();
    expect(command("previous")).not.toBeNull();
    expect(command("compact")).toBeNull();
    act(() =>
      applySnapshot(fixture.fixture.models.worktrees, {
        worktrees: [
          {
            projectPath: "/project",
            worktreePath: "/worktree",
            branch: "agent/task",
            baseBranch: "main",
            state: "active",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      }),
    );
    await fixture.user.click(screen.getByRole("button", { name: "Choose existing worktree" }));
    await fixture.user.click(
      within(screen.getByRole("dialog", { name: "Existing worktrees" })).getByRole("option", {
        name: /task/,
      }),
    );
    await showCommands(fixture.user);
    expect(fixture.start).not.toHaveBeenCalled();
    expect(command("previous")).toBeNull();
    expect(command("model")).not.toBeNull();
    await act(async () => replacement.resolve([skill("replacement")]));
    expect(await screen.findByRole("option", { name: /replacement/ })).toBeDefined();
    expect(fixture.loadCommands.mock.calls.map(([path]) => path)).toEqual([
      "/project",
      "/worktree",
    ]);
  });

  it("ignores a superseded project discovery when its response arrives after the worktree's skills", async () => {
    const project = deferred<Commands>();
    const worktree = deferred<Commands>();
    using fixture = await renderStaged((path) =>
      path === "/project" ? project.promise : worktree.promise,
    );
    await startInWorktree(fixture.user);
    await waitFor(() => expect(fixture.start).toHaveBeenCalled());
    await showCommands(fixture.user);
    await act(async () => worktree.resolve([skill("latest")]));
    expect(await screen.findByRole("option", { name: /latest/ })).toBeDefined();
    await act(async () => project.resolve([skill("stale")]));
    expect(command("latest")).not.toBeNull();
    expect(command("stale")).toBeNull();
    expect(fixture.loadCommands.mock.calls[0]?.[2]?.signal?.aborted).toBe(true);
  });

  it("switches to authoritative runtime commands after first send and ignores late staged discovery", async () => {
    const worktree = deferred<Commands>();
    using fixture = await renderStaged(async (path) =>
      path === "/project" ? [] : worktree.promise,
    );
    await startInWorktree(fixture.user);
    await waitFor(() => expect(fixture.start).toHaveBeenCalled());
    await fixture.materialize();
    await showCommands(fixture.user);
    expect(await screen.findByRole("option", { name: /runtime/ })).toBeDefined();
    await act(async () => worktree.resolve([skill("too-late")]));
    expect(command("runtime")).not.toBeNull();
    expect(command("too-late")).toBeNull();
    expect(fixture.loadCommands.mock.calls[1]?.[2]?.signal?.aborted).toBe(true);
  });
});
