/** @vitest-environment jsdom */
import { act, cleanup, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import { formatSessionDigestReminder } from "../../../src/contracts/cake-chats/session-digest-reminder";
import { formatCrossSessionReportText } from "../../../src/contracts/conversations/cross-session-message";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { emptyProjectTodos, type ProjectTodo } from "../../../src/contracts/projects/project-todos";
import { CakeChatComposerHeader } from "../../../src/renderer/components/cake-chat-composer-header";
import { ChatTranscript } from "../../../src/renderer/components/chat-transcript";
import {
  applyConversationLifecycle,
  applyConversationUpdate,
} from "../../../src/renderer/reducers/ConversationReducer";
import { researchOrigin } from "../../fixtures/subagent-report";
import { snapshot } from "../helpers/piRuntimeFixture";
import { renderChatSurface } from "./chat-surface-workflow-fixture";
import { openBackgroundWork } from "./open-background-work";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(cleanup);

type TextPart = Extract<UiPart, { kind: "text" }>;
const text = (id: string, body: string, fields: Partial<TextPart> = {}): TextPart => ({
  id,
  entryId: id,
  kind: "text",
  role: "user",
  text: body,
  status: "complete",
  ...fields,
});
const assignment: TextPart["crossSession"] = {
  version: 1,
  messageId: "40000000-0000-4000-8000-000000000001",
  threadId: "20000000-0000-4000-8000-000000000001",
  sequence: 1,
  expectsResponse: true,
  sender: { sessionId: "coordinator", title: "Coordinator", kind: "cake-chat" },
};
const question = text("question", "Compare the engines");
const answer = text("answer", "Three.js fits the web better.", { role: "assistant" });
const report = text("report", "Godot exports to the web. [Notes](https://example.com/notes)", {
  renderAs: "markdown",
  subagentReport: researchOrigin,
});
const sessionReport = (id: string, outcome: "completed" | "blocked", body: string) =>
  text(id, formatCrossSessionReportText(id, outcome, body), {
    renderAs: "markdown",
    crossSession: {
      version: 1,
      messageId: `10000000-0000-4000-8000-00000000000${outcome === "blocked" ? 1 : 2}`,
      threadId: "20000000-0000-4000-8000-000000000001",
      replyToMessageId: "30000000-0000-4000-8000-000000000001",
      sequence: 1,
      expectsResponse: false,
      sender: { sessionId: id, title: `Session ${outcome}`, kind: "project-session" },
    },
  });
const recap = text("recap", "Two workers are still running.", { role: "assistant" });
const unity = text("unity", "Unity needs a plugin.", { role: "assistant" });

const permanentChat = `project-chat:${"a".repeat(64)}`;
const attachmentsTodo = "00000000-0000-4000-8000-000000000011";
const timingTodo: ProjectTodo = {
  id: "00000000-0000-4000-8000-000000000012",
  title: "Slow startup",
  description: "Startup waits for the font. Loading it later saves two seconds.",
  status: "",
  state: "open",
  revision: 0,
  associations: [],
  needsAttention: true,
  attentionReason: "Read why startup is slow",
};

/** A Project Chat with its composer header, which has Needs attention. */
function renderPermanentChat(initial: UiPart[]) {
  const activated = vi.fn();
  const project = (items: ProjectTodo[]) => ({
    ...projectRecord({ path: "/project" }),
    todos: { ...emptyProjectTodos(), items },
  });
  const fixture = createRendererStoreFixture({
    projects: [project([])],
    client: {
      projectTodos: {
        activateAttention: async (input) => {
          activated(input);
          return {
            todos: emptyProjectTodos(),
            resultPartIds: [],
            responseTurnId: "10000000-0000-4000-8000-000000000002",
            resultSource: "incoming",
          };
        },
      },
    },
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId: permanentChat, title: "Project Chat", projectPath: "/project" }],
  });
  const session = fixture.root.cakeChatCollectionStore.registry.load(permanentChat);
  const chat = session.conversationSessionStore.chatStore;
  let revision = 0;
  const publish = (parts: UiPart[], streaming = false) =>
    act(() => {
      applyConversationUpdate(session.model, {
        _tag: "Snapshot",
        revision: ++revision,
        snapshot: { ...snapshot, sessionId: permanentChat, streaming, parts },
      });
      runtime(streaming);
    });
  /** Every turn has an ID while it runs, also one that no user message started. */
  const runtime = (streaming: boolean, active = streaming) =>
    applyConversationLifecycle(session.model, {
      _tag: "Runtime",
      sessionId: permanentChat,
      ready: true,
      streaming,
      activeTurnIds: active ? [TurnId.make("10000000-0000-4000-8000-000000000009")] : [],
    });
  publish(initial);
  chat.transcriptInteraction.setTranscriptScrollPosition({ kind: "top" });
  const view = render(
    <StoreProvider store={fixture.root}>
      <ChatTranscript store={chat} />
      <CakeChatComposerHeader session={session} />
    </StoreProvider>,
  );
  return {
    user: userEvent.setup(),
    chat,
    activated,
    publish,
    /** The agent has accepted the turn, but sends nothing yet. */
    accept: () => act(() => runtime(false, true)),
    setTodos: (items: ProjectTodo[]) =>
      act(() => applySnapshot(fixture.models.projects, { projects: [project(items)] })),
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

const transcript = () => within(document.querySelector<HTMLElement>(".transcript")!);
const rows = () => transcript().queryAllByRole("button", { name: /^Background work/ });
const row = () => transcript().getByRole("button", { name: /^Background work/ });
/** What the chat shows from top to bottom: message ids, and each row's name while it is closed. */
const shown = () => {
  // The list reuses its elements, so only the index of an item tells its place.
  const index = (element: Element) =>
    [...document.querySelectorAll<HTMLElement>("[data-transcript-item-index]")].find((item) =>
      item.contains(element),
    )!.dataset.transcriptItemIndex;
  return [
    ...document.querySelectorAll<HTMLElement>(
      '.transcript [data-part-id], .transcript [data-slot="background-work"]',
    ),
  ]
    .sort((left, right) => Number(index(left)) - Number(index(right)))
    .map(
      (element) =>
        element.dataset.partId ?? element.querySelector("button")!.getAttribute("aria-label"),
    );
};

it("shows a background turn as one minimized row between the turns around it", async () => {
  using view = renderPermanentChat([question, answer, report, recap, text("next", "And Unity?")]);
  const name = `Background work, done: ${researchOrigin.task}`;
  expect(shown()).toEqual(["question", "answer", name, "next"]);
  expect(row().ariaExpanded).toBe("false");
  expect(screen.getAllByRole("button", { name: /^Background work/ })).toHaveLength(1);

  await view.user.click(row());
  expect(shown()).toEqual(["question", "answer", name, "report", "recap", "next"]);
  const work = within(transcript().getByRole("group", { name: "Background work" }));
  expect(work.getByText("Two workers are still running.")).toBeDefined();
  await view.user.click(work.getByRole("button", { name: /^Compare Godot/ }));
  expect(work.getByRole("link", { name: "Notes" }).getAttribute("href")).toBe(
    "https://example.com/notes",
  );
});

it("keeps blocked work in a Project Session's chat and minimizes routine updates of the same digest", async () => {
  const line = (id: string, status: "completed" | "blocked") => ({
    reference: id,
    sessionId: id,
    title: `Digest ${status}`,
    status,
    summary: "Update",
  });
  using view = renderChatSurface({
    parts: [
      question,
      answer,
      sessionReport("stuck", "blocked", "Which key should sign the build?"),
      {
        id: "digest",
        kind: "context",
        title: "Cake · session updates",
        text: formatSessionDigestReminder({
          lines: [line("one", "completed"), line("two", "blocked")],
        })!,
      },
    ],
  });
  expect(transcript().getByRole("button", { name: "Session blocked" })).toBeDefined();
  expect(transcript().getByRole("button", { name: "Digest blocked" })).toBeDefined();
  expect(transcript().queryByRole("button", { name: "Digest completed" })).toBeNull();
  const work = await openBackgroundWork(view.user);
  expect(work.getByRole("button", { name: "Digest completed" })).toBeDefined();
  expect(work.queryByRole("button", { name: /blocked$/ })).toBeNull();
});

it("keeps an open row and an opened report open while more work arrives", async () => {
  using view = renderChatSurface({ parts: [question, answer, report] });
  const work = await openBackgroundWork(view.user);
  await view.user.click(work.getByRole("button", { name: /^Compare Godot/ }));
  view.publish([question, answer, report, sessionReport("done", "completed", "Merged.")], true);
  expect(rows()).toHaveLength(1);
  expect(work.getByRole("button", { name: "Session completed" })).toBeDefined();
  expect(work.getByRole("link", { name: "Notes" })).toBeDefined();
});

it("opens the row at a linked report, and skips reports when selecting messages with keys", () => {
  using view = renderChatSurface({ parts: [question, answer, report] });
  act(() => {
    view.chat.transcriptInteraction.selectPreviousMessage();
  });
  expect(view.chat.transcriptInteraction.selectedMessageId).toBe("answer");
  act(() => view.chat.transcriptInteraction.navigateToMessage("report"));
  expect(row().ariaExpanded).toBe("true");
  expect(transcript().getByRole("link", { name: "Notes" })).toBeDefined();
  // The link is handled once: a row the reader closes stays closed.
  act(() => row().click());
  view.publish([question, answer, report, text("next", "Thanks")]);
  expect(row().ariaExpanded).toBe("false");
});

it.each<[string, Partial<TextPart>]>([
  ["its assignment", { crossSession: assignment }],
  [
    "a message from a widget",
    { agentSource: { title: "Chart", href: "cake://artifact/chart" }, renderAs: "markdown" },
  ],
])("shows %s in the chat, open until the reader closes it", async (_name, fields) => {
  const request = text("request", "Please fix the build.", fields);
  using view = renderChatSurface({ parts: [request] });
  expect(screen.queryByRole("button", { name: /^Background work/ })).toBeNull();
  expect(transcript().getByText("Please fix the build.")).toBeDefined();
  const toggle = () => transcript().getByRole("button", { expanded: false });
  await view.user.click(transcript().getByRole("button", { expanded: true }));
  expect(toggle()).toBeDefined();
  view.publish([request, answer]);
  expect(toggle()).toBeDefined();
});

it("quotes a report from the row in the next message", async () => {
  using view = renderChatSurface({ parts: [question, answer, report], canReplyToMessage: true });
  const work = await openBackgroundWork(view.user);
  await view.user.click(work.getByRole("button", { name: "Reply to message" }));
  expect(
    screen.getByRole("button", { name: /^Preview quoted message: Godot exports to the web/ }),
  ).toBeDefined();
});

/** The user discusses attachments while a timing investigation they asked for returns. */
const live = [
  text("timing-question", "Find out why startup is slow."),
  text("timing-started", "I started an investigation.", { role: "assistant" }),
  text("attachments-question", "Why are attachments duplicated?"),
  text("attachments-answer", "Two uploads share one key.", { role: "assistant" }),
];
const timingReport = sessionReport("timing", "completed", "Startup waits for the font.");
const timingWork: UiPart[] = [
  timingReport,
  text("timing-recap", "The font blocks startup. I put it in Needs attention.", {
    role: "assistant",
  }),
];
const opened: UiPart = {
  id: "opened",
  kind: "context",
  title: "You opened Needs attention",
  text: "Slow startup",
  taskTodoId: timingTodo.id,
  openedFrom: "attention",
};

const liveIds = live.map((part) => part.id);

it("minimizes another subject's result from its start to its end, and shows it on request", async () => {
  using view = renderPermanentChat(live);
  const loading = () => document.querySelectorAll('.transcript [data-slot="loading-state"]');
  view.publish([...live, timingReport]);
  view.accept();
  expect(shown()).toEqual([...liveIds, "Background work, running: Session completed"]);
  view.publish([...live, timingReport], true);
  expect(shown()).toEqual([...liveIds, "Background work, running: Session completed"]);
  // The row is the only sign of work, and it does not grow with it.
  expect(loading()).toHaveLength(1);
  expect(row().contains(loading()[0]!)).toBe(true);
  view.publish([...live, ...timingWork], true);
  expect(shown()).toEqual([...liveIds, "Background work, running: Session completed"]);
  view.publish([...live, ...timingWork]);
  view.setTodos([timingTodo]);
  expect(shown()).toEqual([...liveIds, "Background work, done: Session completed"]);
  expect(loading()).toHaveLength(0);
  expect(row().ariaExpanded).toBe("false");
  expect(view.chat.transcriptInteraction.transcriptScrollPosition).toEqual({ kind: "top" });

  // The user decides when to read it. The click is a turn of theirs in the same chat.
  const open = screen.getByRole("button", { name: "Open attention: Slow startup" });
  await waitFor(() => expect(open.ariaDisabled).not.toBe("true"));
  await view.user.click(open);
  expect(view.activated).toHaveBeenCalledOnce();
  view.setTodos([{ ...timingTodo, needsAttention: false }]);
  const result = text("timing-answer", "Loading the font later saves two seconds.", {
    role: "assistant",
  });
  view.publish([...live, ...timingWork, opened, result]);
  expect(transcript().getByText("Loading the font later saves two seconds.")).toBeDefined();
  expect(transcript().queryByText(/I put it in Needs attention/)).toBeNull();
});

it("shares a row between turns directly after each other, until the user writes", () => {
  const first = [report, recap];
  const second = [
    sessionReport("done", "completed", "Merged the fix."),
    text("noted", "Noted.", { role: "assistant" }),
  ];
  using view = renderPermanentChat([question, answer, ...first]);
  expect(shown()).toEqual(["question", "answer", `Background work, done: ${researchOrigin.task}`]);
  view.publish([question, answer, ...first, ...second]);
  expect(shown()).toEqual([
    "question",
    "answer",
    "Background work, done: Session completed and 1 more",
  ]);
  view.publish([question, answer, ...first, text("next", "And Unity?"), unity, ...second]);
  expect(shown()).toEqual([
    "question",
    "answer",
    `Background work, done: ${researchOrigin.task}`,
    "next",
    "unity",
    "Background work, done: Session completed",
  ]);
});

it("says on the row that a background turn failed", async () => {
  using view = renderPermanentChat([
    question,
    answer,
    report,
    { id: "limit", kind: "notice", tone: "error", title: "Error", detail: "The model is busy." },
  ]);
  expect(row().getAttribute("aria-label")).toBe(`Background work, failed: ${researchOrigin.task}`);
  expect(within(row()).getByText("Failed")).toBeDefined();
  expect(transcript().queryByText("The model is busy.")).toBeNull();
  await openBackgroundWork(view.user);
  expect(transcript().getByText("The model is busy.")).toBeDefined();
});

it("has the same rows after a reload, and keeps an open one while earlier history joins it", async () => {
  const whole = [question, answer, report, recap, ...timingWork, text("next", "And Unity?")];
  const page = whole.slice(4);
  let continuous: (string | null)[];
  {
    using view = renderPermanentChat([question]);
    for (let end = 2; end <= whole.length; end++) view.publish(whole.slice(0, end), true);
    view.publish(whole);
    continuous = shown();
  }
  using view = renderPermanentChat(page);
  expect(shown()).toEqual(["Background work, done: Session completed", "next"]);
  await view.user.click(row());
  view.publish(whole);
  expect(row().ariaExpanded).toBe("true");
  expect(document.querySelector('[data-part-id="report"]')).not.toBeNull();
  await view.user.click(row());
  expect(shown()).toEqual(continuous);
  expect(continuous).toEqual([
    "question",
    "answer",
    "Background work, done: Session completed and 1 more",
    "next",
  ]);
});

it("shows the result of the to-do under discussion once, without its preparation", () => {
  using view = renderPermanentChat(live);
  view.publish([
    ...live,
    sessionReport("attachments", "completed", "The key misses the file size."),
    text("checking", "Checking the report.", { role: "assistant" }),
    {
      id: "show",
      kind: "tool",
      name: "cake",
      command: "messages.show-result",
      input: JSON.stringify({ todoId: attachmentsTodo }),
      state: "success",
    },
    text("attachments-result", "The key misses the file size, so equal names collide.", {
      role: "assistant",
    }),
  ]);
  expect(transcript().getAllByText(/^The key misses the file size, so/)).toHaveLength(1);
  expect(transcript().queryByText("Checking the report.")).toBeNull();
  expect(transcript().queryByRole("region", { name: /another session/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Open attention/ })).toBeNull();
  expect(shown()).toEqual([
    ...liveIds,
    "Background work, done: Session completed",
    "attachments-result",
  ]);
});

it("answers a message sent during background work after that message", () => {
  using view = renderPermanentChat(live);
  const next = text("next", "And the thumbnails?");
  const work = "Background work, done: Session completed";
  view.publish([...live, timingReport, next], true);
  expect(shown()).toEqual([...liveIds, work, "next"]);
  expect(row().querySelector('[data-slot="loading-state"]')).toBeNull();
  expect(document.querySelectorAll('.transcript [data-slot="loading-state"]')).toHaveLength(1);
  view.publish([...live, timingReport, next, unity]);
  expect(shown()).toEqual([...liveIds, work, "next", "unity"]);
});

it("never hides a turn that answers the user", () => {
  using _view = renderPermanentChat([report, question, recap]);
  expect(transcript().getByText("Two workers are still running.")).toBeDefined();
});
