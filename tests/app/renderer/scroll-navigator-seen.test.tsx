/** @vitest-environment jsdom */
import { act, render, screen } from "@testing-library/react";
import { applySnapshot, toSnapshot, type StoreSnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { ChatSectionMessage } from "../../../src/contracts/cake-chats/chat-sections";
import type {
  ConversationSnapshot,
  UiPart,
} from "../../../src/contracts/conversations/session-contract";
import { emptyProjectTodos, type ProjectTodo } from "../../../src/contracts/projects/project-todos";
import { ChatTranscript } from "../../../src/renderer/components/chat-transcript";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { activeProjection } from "./fixtures/todo-archive";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { settleListLayout } from "./settle-list-layout";

const chatId = `project-chat:${"a".repeat(64)}`;
const todoId = "00000000-0000-4000-8000-000000000011";
const topic = (id: string) => ({ topic: { id, title: `Topic ${id}` }, taskTodoId: null });
const task = { taskTodoId: todoId };
const message = (
  id: string,
  subject: Partial<Extract<UiPart, { kind: "text" }>>,
): Extract<UiPart, { kind: "text" }> => ({
  id,
  entryId: id,
  kind: "text",
  role: "user",
  text: `Message ${id}`,
  status: "complete",
  ...subject,
});

/** Stands in for the browser's layout, which jsdom has none of: which rows are on screen. */
let onScreen = new Set<string>();
const observers = new Set<{ notify(): void }>();
beforeEach(() => {
  onScreen = new Set();
  observers.clear();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private target: Element | undefined;
      constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe(target: Element) {
        this.target = target;
        observers.add(this);
        queueMicrotask(() => this.notify());
      }
      disconnect() {
        observers.delete(this);
      }
      notify() {
        const id = this.target?.getAttribute("data-transcript-anchor-id");
        if (observers.has(this))
          this.callback([{ isIntersecting: id != null && onScreen.has(id) }]);
      }
    },
  );
  const rect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.dataset.slot === "scroll-navigator-stops") return new DOMRect(0, 0, 24, 400);
      if (this.parentElement?.dataset.slot === "scroll-navigator-stops")
        return new DOMRect(0, 0, 24, 20);
      return rect.call(this);
    },
  );
  return () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  };
});

/** The reader scrolls so that exactly these messages are on screen. */
const look = (...ids: string[]) =>
  act(async () => {
    onScreen = new Set(ids);
    for (const observer of observers) observer.notify();
  });
const setWindowVisible = (visible: boolean) =>
  act(async () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(visible ? "visible" : "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });

const working: ProjectTodo = {
  id: todoId,
  title: "Fix startup",
  description: "",
  status: "",
  state: "open",
  revision: 0,
  needsAttention: true,
  associations: [{ kind: "session", sessionId: "worker", title: "Worker" }],
};

async function open(
  parts: UiPart[],
  options: { saved?: StoreSnapshot; index?: ChatSectionMessage[]; running?: boolean } = {},
) {
  const fixture = createRendererStoreFixture({
    snapshot: options.saved,
    projects: [
      {
        ...projectRecord({ path: "/cake" }),
        todos: activeProjection({ ...emptyProjectTodos(), items: [working] }),
      },
    ],
    sessions: [
      sessionSummary({ sessionId: "worker", projectPath: "/cake", running: options.running }),
    ],
    client: {
      sessionChats: { chatSections: async () => ({ messages: options.index ?? [] }) },
    },
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId: chatId, title: "Chat", projectPath: "/cake" }],
  });
  const session = fixture.root.cakeChatCollectionStore.registry.load(chatId);
  let revision = 0;
  const publish = (next: UiPart[]) => {
    const snapshot: ConversationSnapshot = {
      sessionId: chatId,
      workspacePath: "/cake",
      sessionFile: "/cake/chat",
      parts: next,
      ...(options.index ? { historyCursor: "earlier" } : null),
      models: [],
      thinkingLevel: "off",
      availableThinkingLevels: ["off"],
      streaming: false,
      diagnostics: [],
      commands: [],
      compatibility: { resources: [], diagnostics: [] },
      extensionUi: { statuses: [] },
      tree: [],
    };
    applyConversationUpdate(session.model, { _tag: "Snapshot", revision: ++revision, snapshot });
  };
  publish(parts);
  const view = render(
    <StoreProvider store={fixture.root}>
      <ChatTranscript
        store={session.conversationSessionStore.chatStore}
        behavior={{ todos: session.todos }}
      />
    </StoreProvider>,
  );
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    view.unmount();
    fixture[Symbol.dispose]();
  };
  onTestFinished(close);
  await settleListLayout();
  return {
    fixture,
    async arrive(next: UiPart[]) {
      act(() => publish(next));
      await settleListLayout();
    },
    /** What the window saved, as the next start reads it. */
    close(): StoreSnapshot {
      const saved = JSON.parse(JSON.stringify(toSnapshot(fixture.root)));
      close();
      return saved;
    },
  };
}

const marks = () =>
  screen
    .getAllByRole("button", { name: /^(To-do|Topic): / })
    .filter((node) => node.dataset.scrollNavigatorMark);
const states = () => marks().map((mark) => mark.getAttribute("aria-description"));
const lines = () => marks().map((mark) => mark.firstElementChild!.className);

const a = message("1", topic("a"));
const b = message("2", topic("b"));

it("starts gray, turns green for what arrives off screen, and gray once its newest message is seen", async () => {
  const chat = await open([a, b]);
  expect(states()).toEqual(["Seen", "Seen"]);
  await look("2");

  const c = [message("3", topic("c")), message("4", topic("c"))];
  await chat.arrive([a, b, ...c]);
  expect(states()).toEqual(["Seen", "Seen", "New messages"]);
  expect(lines()[1]).not.toContain("bg-success");
  // The older of the two is not the end of the section.
  await look("3");
  expect(states()).toEqual(["Seen", "Seen", "New messages"]);
  await look("4");
  expect(states()).toEqual(["Seen", "Seen", "Seen"]);

  onScreen.add("5");
  await chat.arrive([a, b, ...c, message("5", topic("d"))]);
  expect(states()).toEqual(["Seen", "Seen", "Seen", "Seen"]);
});

it("counts messages as unseen while the window is hidden, until it is shown again", async () => {
  const chat = await open([a]);
  await setWindowVisible(false);
  onScreen.add("2");
  await chat.arrive([a, b]);
  expect(states()).toEqual(["Seen", "New messages"]);
  await setWindowVisible(true);
  expect(states()).toEqual(["Seen", "Seen"]);
});

it("needs focus in a desktop window, which never reports that it is hidden", async () => {
  const chat = await open([a]);
  vi.stubGlobal("cake", {});
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  onScreen.add("2");
  await chat.arrive([a, b]);
  expect(states()).toEqual(["Seen", "New messages"]);
  focus.mockReturnValue(true);
  act(() => void window.dispatchEvent(new Event("focus")));
  expect(states()).toEqual(["Seen", "Seen"]);
});

it("keeps unseen messages over a restart, and adds what arrived in between", async () => {
  const first = await open([a]);
  await first.arrive([a, b]);
  const saved = first.close();
  const second = await open([a, b, message("3", topic("c"))], { saved });
  expect(states()).toEqual(["Seen", "New messages", "New messages"]);
  await look("2", "3");
  const seen = second.close();
  await open([a, b, message("3", topic("c"))], { saved: seen });
  expect(states()).toEqual(["Seen", "Seen", "Seen"]);
});

it("finds what arrived beyond the loaded messages, and forgets sections that are gone", async () => {
  const first = await open([a, message("gone", topic("gone"))]);
  await first.arrive([a, message("gone", topic("gone")), message("gone-2", topic("gone-2"))]);
  const saved = first.close();
  const index = ["1", "2", "3", "4"].map((id) => ({
    id,
    topic: { id, title: `Topic ${id}` },
    cursor: id,
  }));
  await open([message("4", topic("4"))], { saved, index });
  await vi.waitFor(() =>
    expect(states()).toEqual(["Seen", "New messages", "New messages", "New messages"]),
  );
  await look("4");
  expect(states()).toEqual(["Seen", "New messages", "New messages", "Seen"]);
});

it("pulses only the newest mark of a to-do with a running session, and never tints attention", async () => {
  const parts = [message("1", task), b, message("3", task)];
  const chat = await open(parts, { running: true });
  expect(states()).toEqual(["Seen", "Seen", "Working"]);
  await chat.arrive([...parts, message("4", topic("d"))]);
  await chat.arrive([...parts, message("4", topic("d")), message("5", task)]);
  expect(states()).toEqual(["Seen", "Seen", "Seen", "New messages", "Working. New messages"]);
  expect(lines()[4]).toContain("bg-accent");
  expect(lines()[4]).toContain("motion-safe:animate-pulse");
  expect(lines()[4]).not.toContain("bg-success");
  expect(lines().filter((line) => line.includes("animate-pulse"))).toHaveLength(1);

  // The work ends: the mark says again whether it was seen.
  act(() =>
    applySnapshot(chat.fixture.models.sessionCatalog, {
      sessions: [sessionSummary({ sessionId: "worker", projectPath: "/cake" })],
    }),
  );
  expect(states().at(-1)).toBe("New messages");
  expect(lines().join(" ")).not.toMatch(/attention|animate-pulse/);
});
