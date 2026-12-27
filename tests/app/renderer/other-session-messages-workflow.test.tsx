/** @vitest-environment jsdom */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it } from "vitest";
import {
  CAKE_CHAT_SESSION_ID,
  cakeChatSideChatSessionId,
} from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { ConversationSnapshot } from "../../../src/contracts/conversations/conversation-data";
import { emptyProjectTodos, type ProjectTodo } from "../../../src/contracts/projects/project-todos";
import { CakeChatSurface } from "../../../src/renderer/components/cake-chat-surface";
import { ProjectConversationSurface } from "../../../src/renderer/components/project-conversation-surface";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { applyDiscussionCatalogUpdate } from "../../../src/renderer/reducers/DiscussionReducer";
import { applyScheduledMessageUpdate } from "../../../src/renderer/reducers/ScheduledMessageReducer";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { applySubagentUpdate } from "./fixtures/subagent-projection-fixture";
import { queuePart, type QueuePart } from "./prompt-queue-workflow-fixture";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { workerActivity } from "./subagent-activity-workflow-fixture";

/*
 * Acceptance test for messages from other sessions, workers and Cake that wait in a chat. They
 * leave the queue above the message box and appear in the bar above it. Do not change this file
 * to make an implementation pass.
 *
 * jsdom has no layout, so these agreed points need a look at the real app instead:
 * - The bar always stays as wide as the message box, and text that doesn't fit ends in an ellipsis.
 * - Needs attention takes most of the bar, the count beside it has an icon, and the running count
 *   is small. "Left" and "right" are tested here as the order of the buttons.
 * - The opened list is above the bar.
 */

afterEach(cleanup);

const projectSessionId = "10000000-0000-4000-8000-000000000010";
const projectChatId = `project-chat:${"a".repeat(64)}`;
const sideChatId = cakeChatSideChatSessionId(2, CAKE_CHAT_SESSION_ID);
const barTitle = "Messages from other sessions";
const attention: ProjectTodo = {
  id: "00000000-0000-4000-8000-000000000011",
  title: "Choose the export shortcut",
  description: "",
  status: "",
  state: "open",
  revision: 0,
  associations: [],
  needsAttention: true,
};
type ChatKind = "Project Session" | "Project Chat" | "Cake Chat" | "side chat" | "worker chat";

const fromSession = (index: number, text: string, lane?: "queued" | "steering") =>
  queuePart(index, text, { agent: true, lane });
const fromWorker = (index: number, text: string, lane?: "queued" | "steering") =>
  queuePart(index, text, { report: true, lane });
function fromCake(
  index: number,
  text: string,
  internal: "UpdateBatch" | "WorkboardDelivery" | "AttentionItem",
) {
  const part = queuePart(index, text);
  return { ...part, queuedInput: { ...part.queuedInput!, internal } };
}

/** Opens one chat of the app. The Client stands in for the backend that holds the queue. */
async function openChat(
  kind: ChatKind,
  options: { running?: boolean; needsAttention?: boolean; scheduled?: string } = {},
) {
  let waiting: QueuePart[] = [];
  const change = async (next: QueuePart[]) => {
    publish(next);
    return { steering: [], followUp: [] };
  };
  const inCake = kind === "Cake Chat" || kind === "Project Chat" || kind === "side chat";
  const ownerId = !inCake
    ? projectSessionId
    : kind === "Project Chat"
      ? projectChatId
      : CAKE_CHAT_SESSION_ID;
  const fixture = createRendererStoreFixture({
    projects: [
      {
        ...projectRecord({ path: "/project", name: "Project" }),
        todos: { ...emptyProjectTodos(), items: options.needsAttention ? [attention] : [] },
      },
    ],
    sessions: [
      sessionSummary({ sessionId: projectSessionId, projectPath: "/project" }),
      ...(options.running
        ? [
            sessionSummary({
              sessionId: "10000000-0000-4000-8000-000000000011",
              title: "Running child",
              projectPath: "/project",
              familyId: "family",
              familyParentSessionId: projectSessionId,
              cakeChatLaunch: { requesterSessionId: projectChatId },
              running: true,
            }),
          ]
        : []),
    ],
    client: {
      projectSessions: { open: async () => undefined },
      sessionChats: {
        steerQueuedMessage: ({ partId }) =>
          change(
            waiting.map((part) =>
              part.id === partId ? { ...part, deliveryState: "steering" } : part,
            ),
          ),
        sendQueuedMessageNow: ({ partId }) => change(waiting.filter((part) => part.id !== partId)),
        removeQueuedMessage: ({ partId }) => change(waiting.filter((part) => part.id !== partId)),
        updateQueuedMessage: ({ partId, text }) =>
          change(waiting.map((part) => (part.id === partId ? { ...part, text } : part))),
        reorderQueuedMessage: ({ itemId, position }) => {
          const moved = waiting.find((part) => part.queuedInput!.itemId === itemId)!;
          const inLane = (part: QueuePart) => part.deliveryState === moved.deliveryState;
          const lane = waiting.filter((part) => inLane(part) && part !== moved);
          lane.splice(position - 1, 0, moved);
          return change([...waiting.filter((part) => !inLane(part)), ...lane]);
        },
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
  const snapshot = (sessionId: string, parts: QueuePart[]): ConversationSnapshot => ({
    sessionId,
    sessionFile: `/project/${sessionId}.jsonl`,
    parts,
    models: [],
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    streaming: true,
    diagnostics: [],
    commands: [],
    compatibility: { resources: [], diagnostics: [] },
    extensionUi: { statuses: [] },
    tree: [],
  });
  let revision = 0;
  const publish = (parts: QueuePart[]) => {
    waiting = parts;
    act(() => {
      if (kind === "worker chat")
        applySubagentUpdate(models.subagentCatalog(ownerId), ownerId, {
          _tag: "Snapshot",
          revision: ++revision,
          parentSessionId: ownerId,
          activities: [workerActivity({ parentSessionId: ownerId, revision, parts })],
          backgroundActive: true,
        });
      else
        applyConversationUpdate(
          kind === "side chat"
            ? models.discussionConversation(sideChatId, "/project", ownerId)
            : inCake
              ? models.cakeChatConversation(ownerId)
              : models.projectConversation(ownerId, "/project"),
          {
            _tag: "Snapshot",
            revision: ++revision,
            snapshot: snapshot(kind === "side chat" ? sideChatId : ownerId, parts),
          },
        );
    });
  };

  if (kind === "side chat")
    applyDiscussionCatalogUpdate(models.discussionCatalog(ownerId), ownerId, {
      _tag: "Snapshot",
      revision: 1,
      parentSessionId: ownerId,
      threads: [
        {
          id: "side-thread",
          parentSessionId: ownerId,
          sidecarSessionId: sideChatId,
          workingDirectory: "/project",
          anchor: {
            path: `session:${ownerId}`,
            view: "session",
            start: { diffLine: 0 },
            end: { diffLine: 0 },
            selectedText: "",
            contextBefore: "",
            contextAfter: "",
            diff: "",
          },
          parts: [],
          status: "open",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
  if (inCake) {
    const chat = root.cakeChatCollectionStore.registry.load(ownerId);
    root.navigationStore.selectCakeChat(ownerId);
    root.cakeChatCollectionStore.layoutFor(ownerId).showSession(ownerId);
    publish([]);
    if (kind === "side chat") {
      root.cakeChatCollectionStore.pendingSessions.markMaterialized(ownerId);
      chat.openSideChat("side-thread");
    }
  } else {
    root.sessionRegistry.load(ownerId, "/project");
    root.navigationStore.selectProjectSession(ownerId);
    root.projectWorkbenchStore.showLoadedSession(ownerId);
    root.sessionLayoutStore.showSession(ownerId);
    publish([]);
  }
  if (options.scheduled)
    applyScheduledMessageUpdate(models.scheduledMessageCatalog(ownerId), {
      _tag: "Snapshot",
      revision: 1,
      messages: [
        {
          id: "8de1a807-dc99-49ee-8d35-7a3ed20bef06",
          targetSessionId: ownerId,
          text: options.scheduled,
          sendAt: "2099-01-01T00:00:00.000Z",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
  const view = render(
    <StoreProvider store={root}>
      {inCake ? <CakeChatSurface /> : <ProjectConversationSurface browserMode={false} />}
    </StoreProvider>,
  );
  const user = userEvent.setup();
  if (kind === "worker chat") {
    await user.click(screen.getByRole("button", { name: "Activity, 1 running" }));
    await user.click(screen.getByRole("button", { name: /^Inspect subagent:/ }));
  }
  const panel = { "side chat": "Side chat", "worker chat": "Subagent" }[kind as string];
  return {
    user,
    /** Everything in this chat, without the chat it was opened from. */
    chat: within(panel ? screen.getByRole("complementary", { name: panel }) : view.container),
    publish,
    /** What the backend would deliver, in its order. */
    waiting: () => waiting.map((part) => part.text),
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

type Chat = Awaited<ReturnType<typeof openChat>>["chat"];

/** The texts in the queue above the message box, in order. */
function queued(chat: Chat) {
  const queue = chat.queryByRole("list", { name: "Queued prompts" });
  return queue
    ? within(queue)
        .queryAllByRole("button", { name: /^View queued message:/ })
        .map((row) => row.textContent)
    : [];
}
const waitingName = (count: number) =>
  new RegExp(`^${count} message${count === 1 ? "" : "s"} from other sessions`);
const messagesButton = (chat: Chat, count: number) =>
  chat.getByRole("button", { name: waitingName(count) });

/** Where these buttons are among all buttons of the chat, first to last. */
function expectLeftToRight(chat: Chat, buttons: HTMLElement[]) {
  const all = chat.getAllByRole("button");
  const places = buttons.map((button) => all.indexOf(button));
  expect(places).toEqual([...places].sort((left, right) => left - right));
}

it("keeps admitted messages in the queue and future schedules beside incoming messages", async () => {
  using view = await openChat("Project Session", { scheduled: "Check the build tomorrow" });
  view.publish([
    fromSession(1, "Steering from a session", "steering"),
    fromWorker(2, "Steering from a worker", "steering"),
    queuePart(3, "My steering message", { lane: "steering" }),
    fromSession(4, "Queued by a session"),
    fromWorker(5, "Background subagent complete: Audit"),
    queuePart(6, "My queued message"),
    fromCake(7, "Batched updates", "UpdateBatch"),
    fromCake(8, "Workboard entries #1", "WorkboardDelivery"),
    fromCake(9, "Needs attention: Review merge fix", "AttentionItem"),
    {
      ...queuePart(10, "My scheduled message"),
      scheduled: {
        version: 1,
        id: "10000000-0000-4000-8000-000000000001",
        createdAt: "2026-01-01T00:00:00Z",
        sendAt: "2026-01-02T00:00:00Z",
      },
    },
  ]);
  expect(queued(view.chat)).toEqual([
    "My steering message",
    "My queued message",
    "Needs attention: Review merge fix",
    "My scheduled message",
  ]);
  const queue = within(view.chat.getByRole("list", { name: "Queued prompts" }));
  expect(queue.queryByRole("button", { name: /1 scheduled/ })).toBeNull();
  const scheduled = view.chat.getByRole("button", { name: "1 scheduled message" });
  const incoming = messagesButton(view.chat, 6);
  await view.user.click(incoming);
  expect(incoming.ariaExpanded).toBe("true");
  await view.user.click(scheduled);
  expect(incoming.ariaExpanded).toBe("false");
  expect(view.chat.getByText("Check the build tomorrow")).toBeDefined();
  await view.user.keyboard("{Escape}");
  expect(scheduled.ariaExpanded).toBe("false");
  expect(document.activeElement).toBe(scheduled);
});

it.each(["Project Session", "Project Chat", "Cake Chat", "side chat", "worker chat"] as const)(
  "shows the messages in the bar of a %s",
  async (kind) => {
    using view = await openChat(kind);
    view.publish([fromSession(1, "Review the API"), fromWorker(2, "Audit is complete")]);
    expect(view.chat.getByRole("combobox")).toBeDefined();
    expect(messagesButton(view.chat, 2).textContent).toContain("Review the API");
    expect(queued(view.chat)).toEqual([]);
  },
);

it("shrinks the messages to a count at the right end while something needs attention", async () => {
  using view = await openChat("Project Chat", { needsAttention: true });
  view.publish([fromSession(1, "Review the API"), fromWorker(2, "Audit is complete")]);
  const messages = messagesButton(view.chat, 2);
  expect(messages.textContent).toContain("2");
  expect(messages.textContent).not.toContain("Review the API");
  const open = view.chat.getByRole("button", { name: `Open attention: ${attention.title}` });
  expect(open.textContent).toContain(attention.title);
  const clear = view.chat.getByRole("button", { name: `Clear attention: ${attention.title}` });
  expectLeftToRight(view.chat, [open, clear, messages]);
});

it("shows the title of the message delivered next, and a count only for several", async () => {
  using view = await openChat("Project Session");
  const own = queuePart(1, "My own task");
  const first = fromSession(2, "Review the API");
  const second = fromWorker(3, "Audit is complete");
  // Steering is delivered before anything queued.
  const steering = fromSession(4, "Stop the release", "steering");
  view.publish([own, first, second, steering]);
  expect(messagesButton(view.chat, 3).textContent).toContain("Stop the release");
  expect(messagesButton(view.chat, 3).textContent).toContain("3");
  view.publish([own, first, second]);
  expect(messagesButton(view.chat, 2).textContent).toContain("Review the API");
  expect(messagesButton(view.chat, 2).textContent).toContain("2");
  view.publish([own, second]);
  const last = messagesButton(view.chat, 1);
  expect(last.textContent).toContain("Audit is complete");
  expect(within(last).queryByText("1")).toBeNull();
});

it("opens a list of every waiting message with the actions of the queue", async () => {
  using view = await openChat("Project Session");
  const { user, chat } = view;
  const long = `Review ${"every caller of the message queue and ".repeat(8)}report back`;
  const result = "API review — completed: All checks pass";
  const resultText = "Session source-session — completed\n\nAll checks pass";
  view.publish([
    queuePart(1, "My own task"),
    fromSession(2, long),
    fromSession(3, resultText),
    fromWorker(4, "Worker is blocked", "steering"),
  ]);
  const messages = messagesButton(chat, 3);
  expect(chat.queryByRole("region", { name: barTitle })).toBeNull();
  await user.click(messages);
  const list = () => within(chat.getByRole("region", { name: barTitle }));
  const titles = () =>
    list()
      .getAllByRole("listitem")
      .map((row) => within(row).getByRole("button", { name: /^View queued message:/ }).textContent);
  expect(titles()).toEqual(["Worker is blocked", long, result]);

  await user.click(list().getByRole("button", { name: `View queued message: ${long}` }));
  const message = within(screen.getByRole("dialog", { name: "Queued message" }));
  expect(message.getByText(long)).toBeDefined();
  await user.click(message.getByRole("button", { name: "Close queued message" }));

  // One place up is one place in the real order, which also holds the user's own message.
  await user.click(list().getByRole("button", { name: `Move up: ${result}` }));
  expect(titles()).toEqual(["Worker is blocked", result, long]);
  expect(view.waiting()).toEqual(["Worker is blocked", "My own task", resultText, long]);

  await user.click(list().getByRole("button", { name: "Stop and send now: Worker is blocked" }));
  expect(titles()).toEqual([result, long]);

  await user.click(list().getByRole("button", { name: `Send now as steering: ${long}` }));
  expect(titles()).toEqual([long, result]);

  await user.click(list().getByRole("button", { name: `Cancel queued message: ${result}` }));
  expect(titles()).toEqual([long]);
  expect(list().getByRole("button", { name: `Cancel steering: ${long}` })).toBeDefined();
  expect(queued(chat)).toEqual(["My own task"]);
});

it.each(["delivered", "canceled"])(
  "removes the messages part when the last message is %s",
  async (ending) => {
    using view = await openChat("Project Session");
    const own = queuePart(1, "My own task");
    view.publish([own, fromSession(2, "Review the API")]);
    await view.user.click(messagesButton(view.chat, 1));
    const list = within(view.chat.getByRole("region", { name: barTitle }));
    if (ending === "delivered") view.publish([own]);
    else
      await view.user.click(
        list.getByRole("button", { name: "Cancel queued message: Review the API" }),
      );
    expect(view.chat.queryByRole("button", { name: /from other sessions/ })).toBeNull();
    expect(view.chat.queryByRole("region", { name: barTitle })).toBeNull();
    expect(queued(view.chat)).toEqual(["My own task"]);
  },
);

it.each(["Project Session", "Project Chat"] as const)(
  "keeps the running count at the left end in a %s",
  async (kind) => {
    using view = await openChat(kind, { running: true, needsAttention: kind === "Project Chat" });
    view.publish([fromSession(1, "Review the API"), fromWorker(2, "Audit is complete")]);
    const running = view.chat.getByRole("button", { name: "Activity, 1 running" });
    expect(running.textContent).toMatch(/1\s*running/);
    expectLeftToRight(view.chat, [
      running,
      ...view.chat.queryAllByRole("button", { name: /^Open attention:/ }),
      messagesButton(view.chat, 2),
    ]);
    await view.user.click(running);
    const activity = within(view.chat.getByRole("region", { name: "Conversation activity" }));
    expect(activity.getByRole("button", { name: "Open session: Running child" })).toBeDefined();
  },
);

// This one describes today's behavior and must pass before, during and after the change.
it("lets the user edit, steer and cancel their own message in the queue", async () => {
  using view = await openChat("Project Session");
  const { user, chat } = view;
  view.publish([queuePart(1, "My task")]);
  expect(queued(chat)).toEqual(["My task"]);
  await user.click(chat.getByRole("button", { name: "Edit queued prompt: My task" }));
  const message = within(screen.getByRole("dialog", { name: "Queued message" }));
  await user.type(message.getByRole("textbox"), " revised");
  await user.click(message.getByRole("button", { name: "Save" }));
  await user.click(message.getByRole("button", { name: "Close queued message" }));
  expect(queued(chat)).toEqual(["My task revised"]);
  await user.click(chat.getByRole("button", { name: "Send now as steering: My task revised" }));
  await user.click(chat.getByRole("button", { name: "Cancel steering: My task revised" }));
  expect(queued(chat)).toEqual([]);
  expect(view.waiting()).toEqual([]);
});
