/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Effect, Queue, Schema, Stream } from "effect";
import { applySnapshot } from "r-state-tree";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import {
  ConversationUpdate,
  TurnId,
  type ConversationSnapshot,
} from "../../../src/contracts/conversations/conversation-data";
import { RendererRoot } from "../../../src/renderer/components/renderer-root";
import { problemReports } from "../../../src/renderer/diagnostics/problem-reports";
import { observeModels } from "../../../src/renderer/observers";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { observerClient, observerRuntime } from "./observers/observer-test-runtime";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { Client } from "../../../src/renderer/client/Client";

// The fault for a part that is valid and still throws while it renders.
const faults = vi.hoisted(() => ({ skill: "", transcript: false }));
vi.mock("../../../src/renderer/components/skill-message", async (original) => {
  const actual = await original<typeof import("../../../src/renderer/components/skill-message")>();
  return {
    ...actual,
    SkillMessage(props: Parameters<typeof actual.SkillMessage>[0]) {
      if (props.part.content === faults.skill) throw new Error("The skill row is broken");
      return <actual.SkillMessage {...props} />;
    },
  };
});
vi.mock("../../../src/renderer/components/chat-transcript", async (original) => {
  const actual =
    await original<typeof import("../../../src/renderer/components/chat-transcript")>();
  return {
    ...actual,
    ChatTranscript(props: Parameters<typeof actual.ChatTranscript>[0]) {
      if (faults.transcript) throw new Error("The transcript is broken");
      return <actual.ChatTranscript {...props} />;
    },
  };
});

const projectChatId = `project-chat:${"a".repeat(64)}`;
const kinds = [
  ["Project Chat", projectChatId],
  ["Cake Chat", CAKE_CHAT_SESSION_ID],
  ["Project Session", "task"],
] as const;

const message = (id: string, text: string, role = "assistant") => ({
  id,
  entryId: id,
  kind: "text",
  role,
  text,
  status: "complete",
});
const snapshot = (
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

let logged: MockInstance<typeof console.error>;
let reported: MockInstance<typeof problemReports.report>;
beforeEach(() => {
  logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  reported = vi.spyOn(problemReports, "report");
  Object.defineProperty(SVGElement.prototype, "getBBox", {
    configurable: true,
    value: () => ({ x: 0, y: 0, width: 24, height: 24 }),
  });
});
afterEach(() => {
  cleanup();
  faults.skill = "";
  faults.transcript = false;
  vi.restoreAllMocks();
  Reflect.deleteProperty(SVGElement.prototype, "getBBox");
});

const problems = () =>
  reported.mock.calls.flatMap(([error, problem]) =>
    problem.kind === "conversation"
      ? [{ type: error instanceof Error ? error.name : "", ...problem }]
      : [],
  );

/** The whole window over its real Stores and observers. Only the backend is made up. */
async function open(sessionId: string) {
  const queues = new Map<string, Queue.Queue<ConversationUpdate>>();
  const updates = (id: string) => {
    const queue = queues.get(id) ?? Effect.runSync(Queue.unbounded<ConversationUpdate>());
    queues.set(id, queue);
    return queue;
  };
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make("00000000-0000-4000-8000-000000000001"),
  );
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project", name: "Project" })],
    sessions: ["task", "other"].map((id) =>
      sessionSummary({ sessionId: id, projectPath: "/project", title: `Session ${id}` }),
    ),
    client: {
      projectSessions: { open: async () => {} },
      sessionChats: { prompt },
      workspaces: { loadStagedSlashCommands: async () => [] },
      cakeChats: { open: async () => undefined, setUnread: async () => undefined },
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
  const observe = vi.fn(({ sessionId: id }: { sessionId: string }) =>
    Stream.fromQueue(updates(id)),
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
  const stop = observeModels(runtime, models, root);
  const user = userEvent.setup();
  const nothing = () => undefined;
  const view = render(
    <RendererRoot
      rootStore={root}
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

/** The list mounts rows in any DOM order; the index is their place in the transcript. */
const rowIndex = (element: Element) =>
  Number(
    element.closest("[data-transcript-item-index]")?.getAttribute("data-transcript-item-index"),
  );
const errorRows = () =>
  [...document.querySelectorAll<HTMLElement>('[data-slot="transcript-item-error"]')].toSorted(
    (left, right) => rowIndex(left) - rowIndex(right),
  );

describe.each(kinds)("%s", (_kind, sessionId) => {
  it("shows an error in place of a repeated or unreadable item and keeps the rest", async () => {
    using chat = await open(sessionId);
    const saved = snapshot(sessionId, [
      message("one", "The first question", "user"),
      message("two", "The first answer"),
      message("two", "Another answer under the same ID"),
      { ...message("three", "An answer with a broken status"), status: "bogus" },
      message("four", "The last answer"),
    ]);
    await chat.publish({ snapshot: saved });

    expect(await screen.findByText("The first answer")).toBeDefined();
    expect(screen.getByText("The first question")).toBeDefined();
    expect(screen.getByText("The last answer")).toBeDefined();
    const rows = errorRows();
    expect(rows.map((row) => row.querySelector("strong")?.textContent)).toEqual([
      "This message could not be shown",
      "This message could not be shown",
    ]);
    // Nothing is lost: the details name the item and hold what it says.
    expect(rows[0]!.textContent).toContain(`Conversation: ${sessionId}`);
    expect(rows[0]!.textContent).toContain("An earlier item has the same ID: two");
    expect(rows[0]!.textContent).toContain("Another answer under the same ID");
    expect(rows[1]!.textContent).toContain("An answer with a broken status");
    expect(
      [screen.getByText("The first answer"), ...rows, screen.getByText("The last answer")].map(
        rowIndex,
      ),
    ).toEqual([1, 2, 3, 4]);

    // Every later snapshot repeats the bad items. They are reported once.
    const expected = [
      { type: "RepeatedItemIdError", kind: "conversation", sessionId, partId: "two:repeat-2" },
      { type: "UnreadableItemError", kind: "conversation", sessionId, partId: "three" },
    ];
    expect(problems()).toEqual(expected);
    await chat.publish({ event: { _tag: "SnapshotUpdated", snapshot: saved } });
    expect(problems()).toEqual(expected);
    expect(errorRows()).toHaveLength(2);

    // A live update for the same item replaces the error.
    await chat.publish({
      event: { _tag: "PartUpdated", sessionId, part: message("three", "Now it is readable") },
    });
    expect(await screen.findByText("Now it is readable")).toBeDefined();
    expect(errorRows()).toHaveLength(1);
    await chat.sendsMessages();
  });

  it("contains an item that throws while it renders and shows its next version", async () => {
    faults.skill = "broken";
    using chat = await open(sessionId);
    const skill = (content: string) => ({
      id: "skill",
      entryId: "skill",
      kind: "skill",
      name: "review",
      content,
    });
    await chat.publish({
      snapshot: snapshot(sessionId, [
        message("one", "Before the broken row"),
        skill("broken"),
        message("two", "After the broken row"),
      ]),
    });

    expect(await screen.findByText("Before the broken row")).toBeDefined();
    expect(screen.getByText("After the broken row")).toBeDefined();
    const [row] = errorRows();
    expect(row!.textContent).toContain("This item could not be shown");
    expect(row!.textContent).toContain("The skill row is broken");
    expect(problems()).toEqual([
      { type: "Error", kind: "conversation", sessionId, partId: "skill" },
    ]);
    expect(screen.queryByText("The renderer crashed")).toBeNull();
    await chat.sendsMessages();

    await chat.publish({
      event: { _tag: "PartUpdated", sessionId, part: skill("fine") },
    });
    await waitFor(() => expect(errorRows()).toEqual([]));
  });

  it("keeps the last good chat when a snapshot fails and recovers with the next one", async () => {
    using chat = await open(sessionId);
    const good = [message("one", "The last good answer")];
    const broken = snapshot(sessionId, [...good, message("two", "Never applied")], {
      thinkingLevel: "impossible",
    });
    await chat.publish({ snapshot: snapshot(sessionId, good) });
    expect(await screen.findByText("The last good answer")).toBeDefined();

    // The same failure many times over: one notice, one report and no new subscription.
    for (let count = 0; count < 5; count++) {
      await chat.publish({ event: { _tag: "SnapshotUpdated", snapshot: broken } });
      await chat.publish({ event: { _tag: "StreamingChanged", sessionId, streaming: false } });
    }
    expect(screen.getByText("The last good answer")).toBeDefined();
    expect(screen.queryByText("Never applied")).toBeNull();
    expect(screen.getAllByText("This chat is not up to date")).toHaveLength(1);
    expect(chat.root.toastStore.toasts).toEqual([]);
    expect(problems()).toMatchObject([{ kind: "conversation", sessionId }]);
    expect(
      logged.mock.calls.filter(([text]) =>
        String(text).startsWith(`[cake] Conversation problem in ${sessionId}`),
      ),
    ).toHaveLength(1);
    expect(
      chat.observe.mock.calls.filter(([target]) => target.sessionId === sessionId),
    ).toHaveLength(1);
    await chat.sendsMessages();

    await chat.publish({
      event: {
        _tag: "SnapshotUpdated",
        snapshot: snapshot(sessionId, [...good, message("two", "Applied after all")]),
      },
    });
    expect(await screen.findByText("Applied after all")).toBeDefined();
    expect(screen.queryByText("This chat is not up to date")).toBeNull();
  });

  it("opens with the first snapshot that applies after one that failed", async () => {
    using chat = await open(sessionId);
    await chat.publish({ snapshot: snapshot(sessionId, [], { thinkingLevel: "impossible" }) });
    expect(await screen.findByText("Could not open chat")).toBeDefined();
    await chat.sendsMessages();
    await chat.publish({
      event: {
        _tag: "SnapshotUpdated",
        snapshot: snapshot(sessionId, [message("one", "Opened by itself")]),
      },
    });
    expect(await screen.findByText("Opened by itself")).toBeDefined();
    expect(screen.queryByText("Could not open chat")).toBeNull();
  });
});

it("keeps the composer when the whole transcript throws, and other chats work", async () => {
  using chat = await open(projectChatId);
  await chat.publish({ snapshot: snapshot(projectChatId, [message("one", "Project answer")]) });
  faults.transcript = true;
  await chat.show(CAKE_CHAT_SESSION_ID);
  await chat.show(projectChatId);
  expect(await screen.findByText("The messages could not be shown")).toBeDefined();
  expect(screen.queryByText("The renderer crashed")).toBeNull();
  await chat.sendsMessages();

  faults.transcript = false;
  await chat.show(CAKE_CHAT_SESSION_ID);
  await chat.publish(
    { snapshot: snapshot(CAKE_CHAT_SESSION_ID, [message("one", "Cake answer")]) },
    CAKE_CHAT_SESSION_ID,
  );
  expect(await screen.findByText("Cake answer")).toBeDefined();
  expect(screen.queryByText("The messages could not be shown")).toBeNull();
});

it("retries a transcript that threw when the user asks for it", async () => {
  faults.transcript = true;
  using chat = await open(projectChatId);
  const notice = (await screen.findByText("The messages could not be shown")).closest<HTMLElement>(
    '[role="alert"]',
  )!;
  faults.transcript = false;
  await chat.user.click(within(notice).getByRole("button", { name: "Try again" }));
  await chat.publish({ snapshot: snapshot(projectChatId, [message("one", "Back again")]) });
  expect(await screen.findByText("Back again")).toBeDefined();
});
