import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Effect, Queue, Schema, Stream } from "effect";
import { applySnapshot } from "r-state-tree";
import { expect, vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import {
  ConversationUpdate,
  SessionChatError,
  TurnId,
  type ConversationSnapshot,
} from "../../../src/contracts/conversations/conversation-data";
import type { Client } from "../../../src/renderer/client/Client";
import { RendererRoot } from "../../../src/renderer/components/renderer-root";
import { observeModels } from "../../../src/renderer/observers";
import type { ConnectionStore } from "../../../src/renderer/stores/ConnectionStore";
import type { RootStore } from "../../../src/renderer/stores/RootStore";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { observerClient, observerRuntime } from "./observers/observer-test-runtime";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";

export const projectChatId = `project-chat:${"a".repeat(64)}`;

export const message = (id: string, text: string, role = "assistant") => ({
  id,
  entryId: id,
  kind: "text",
  role,
  text,
  status: "complete",
});
export const snapshot = (
  sessionId: string,
  parts: ConversationSnapshot["parts"],
  changed: Partial<ConversationSnapshot> = {},
): ConversationSnapshot => ({
  sessionId,
  sessionFile: `/sessions/${sessionId}.jsonl`,
  parts,
  models: [],
  thinkingLevel: "off",
  availableThinkingLevels: ["off"],
  streaming: false,
  diagnostics: [],
  commands: [],
  compatibility: { resources: [], diagnostics: [] },
  extensionUi: { statuses: [] },
  tree: [],
  ...changed,
});

/** The whole window over its real Stores and observers. Only the backend is made up. */
export async function openConversationWindow(
  sessionId: string,
  options: {
    browserHost?: boolean;
    connection?: ConnectionStore;
    client?: TestClientOverrides;
    /** Prepares the Stores before the window is drawn, as its saved state does. */
    prepare?(root: RootStore): void;
  } = {},
) {
  const queues = new Map<string, Queue.Queue<ConversationUpdate, SessionChatError>>();
  const updates = (id: string) => {
    const queue =
      queues.get(id) ?? Effect.runSync(Queue.unbounded<ConversationUpdate, SessionChatError>());
    queues.set(id, queue);
    return queue;
  };
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make("00000000-0000-4000-8000-000000000001"),
  );
  const fixture = createRendererStoreFixture({
    browserHost: options.browserHost,
    connection: options.connection,
    projects: [projectRecord({ path: "/project", name: "Project" })],
    sessions: ["task", "other"].map((id) =>
      sessionSummary({ sessionId: id, projectPath: "/project", title: `Session ${id}` }),
    ),
    client: {
      projectSessions: { open: async () => {}, ...options.client?.projectSessions },
      sessionChats: { prompt },
      application: { getHomeDirectory: async () => "/home/user" },
      workspaces: {
        inspect: async (request) => ({ ...request }),
        registerProject: async () => defaultApplicationState(),
        loadStagedSlashCommands: async () => [],
      },
      cakeChats: {
        open: async () => undefined,
        setUnread: async () => undefined,
        ...options.client?.cakeChats,
      },
    },
  });
  const { root, models } = fixture;
  applySnapshot(models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      { sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat" },
      { sessionId: projectChatId, title: "Project Chat", projectPath: "/project" },
    ],
  });
  const failure = (text: string) =>
    new SessionChatError({ operation: "observeProjectSession", message: text });
  let refusal: string | undefined;
  const observe = vi.fn(({ sessionId: id }: { sessionId: string }) =>
    Stream.suspend(() =>
      refusal === undefined ? Stream.fromQueue(updates(id)) : Stream.fail(failure(refusal)),
    ),
  );
  const runtime = observerRuntime(
    observerClient({
      projects: { observeCatalog: () => Stream.never },
      automations: { observe: () => Stream.never },
      projectSessions: { observeCatalog: () => Stream.never, observeSignals: () => Stream.never },
      cakeChats: {
        observeCatalog: () => Stream.never,
        observeEphemeralInstructions: () => Stream.never,
        observeControls: () => Stream.never,
        observeSideChats: () => Stream.never,
        observeSideChatMetadata: () => Stream.never,
      },
      managedWorktrees: {
        observeCatalog: () => Stream.never,
        observeOperations: () => Stream.never,
      },
      conversations: {
        observe,
        observeLifecycle: ({ sessionId: id }) =>
          Stream.make({
            _tag: "Runtime" as const,
            sessionId: id,
            ready: true,
            streaming: false,
            activeTurnIds: [],
          }).pipe(Stream.concat(Stream.never)),
      },
      discussionSessions: {
        observeCatalog: () => Stream.never,
        observeMetadata: () => Stream.never,
      },
      subagents: { observeMetadata: () => Stream.never },
      scheduledMessages: { observe: () => Stream.never },
    }),
  );
  await root.cakeChatCollectionStore.initialize();
  root.sessionRegistry.load("task", "/project");
  const show = async (id: string) => {
    if (id === "task") {
      root.navigationStore.selectProjectSession(id);
      root.projectWorkbenchStore.showLoadedSession(id);
    } else await root.navigationStore.openCakeChat(id);
  };
  await show(sessionId);
  options.prepare?.(root);
  const stop = observeModels(runtime, models, root);
  const user = userEvent.setup();
  const nothing = () => undefined;
  const view = render(
    <RendererRoot
      rootStore={root}
      connection={options.connection}
      openExternalUrl={nothing}
      openSession={nothing}
      openSubagent={nothing}
      openTodo={nothing}
    />,
  );
  let revision = 0;
  type Published =
    | { snapshot: ConversationSnapshot }
    | { event: Extract<ConversationUpdate, { _tag: "Event" }>["event"] };
  return {
    root,
    models,
    user,
    observe,
    /** What every new subscription to messages answers, until it is set to undefined. */
    refuseMessages(message: string | undefined) {
      refusal = message;
    },
    /** Ends the current subscription, as a lost connection does. */
    async loseMessages(id = sessionId) {
      const lost = updates(id);
      queues.delete(id);
      await act(async () => void (await Effect.runPromise(Queue.fail(lost, failure("Lost")))));
    },
    show: (id: string) => act(() => show(id)),
    /** Everything passes the transport's own schema, as it does between processes. */
    async publish(published: Published, id = sessionId) {
      const update = Schema.decodeUnknownSync(ConversationUpdate)(
        "snapshot" in published
          ? { _tag: "Snapshot", revision: ++revision, snapshot: published.snapshot }
          : { _tag: "Event", revision: ++revision, event: published.event },
      );
      await act(async () => {
        Queue.offerUnsafe(updates(id), update);
        await Effect.runPromise(Queue.take(runtime.consumed));
      });
    },
    async sendsMessages() {
      const input = screen.getByRole("combobox", { name: /^Message/ });
      const text = `Message ${prompt.mock.calls.length + 1}`;
      await user.type(input, text);
      await user.click(screen.getByRole("button", { name: "Send" }));
      await waitFor(() => expect(prompt.mock.lastCall?.[0]).toMatchObject({ sessionId, text }));
    },
    [Symbol.dispose]() {
      view.unmount();
      stop();
      fixture[Symbol.dispose]();
    },
  };
}
