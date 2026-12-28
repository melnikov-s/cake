/** @vitest-environment jsdom */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import { formatSessionDigestReminder } from "../../../src/contracts/cake-chats/session-digest-reminder";
import { formatCrossSessionReportText } from "../../../src/contracts/conversations/cross-session-message";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { emptyProjectTodos, type ProjectTodo } from "../../../src/contracts/projects/project-todos";
import { CakeChatComposerHeader } from "../../../src/renderer/components/cake-chat-composer-header";
import { ChatTranscript } from "../../../src/renderer/components/chat-transcript";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { researchOrigin } from "../../fixtures/subagent-report";
import { snapshot } from "../helpers/piRuntimeFixture";
import { renderChatSurface } from "./chat-surface-workflow-fixture";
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

/** A Project Chat with its composer header, which has Needs attention and the activity pill. */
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
    act(() =>
      applyConversationUpdate(session.model, {
        _tag: "Snapshot",
        revision: ++revision,
        snapshot: { ...snapshot, sessionId: permanentChat, streaming, parts },
      }),
    );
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
    setTodos: (items: ProjectTodo[]) =>
      act(() => applySnapshot(fixture.models.projects, { projects: [project(items)] })),
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

const transcript = () => within(document.querySelector<HTMLElement>(".transcript")!);
const pill = () => screen.getByRole("button", { name: /^Agent activity/ });
const sheet = () => within(screen.getByRole("region", { name: "Agent activity" }));

it("shows restored reports and background turns only in the pill, newest first, with full details", async () => {
  using view = renderPermanentChat([
    question,
    answer,
    report,
    recap,
    sessionReport("done", "completed", "Merged the fix."),
  ]);
  expect(transcript().getByText("Three.js fits the web better.")).toBeDefined();
  expect(transcript().queryByRole("region", { name: /another session|Subagent/ })).toBeNull();
  expect(transcript().queryByText(/still running/)).toBeNull();
  expect(pill().getAttribute("aria-label")).toBe("Agent activity: Session completed · Completed");

  await view.user.click(pill());
  const rows = sheet().getAllByRole("listitem");
  expect(rows).toHaveLength(3);
  expect(within(rows[0]!).getByRole("button", { name: "Session completed" })).toBeDefined();
  const turn = within(rows[1]!).getByRole("button", {
    name: "Two workers are still running.",
  });
  await view.user.click(turn);
  expect(within(rows[1]!).getAllByText("Two workers are still running.").length).toBeGreaterThan(0);
  await view.user.click(within(rows[2]!).getByRole("button", { name: /^Compare Godot/ }));
  expect(within(rows[2]!).getByRole("link", { name: "Notes" }).getAttribute("href")).toBe(
    "https://example.com/notes",
  );
});

it("keeps blocked work in a Project Session's chat and routine updates of the same digest in the pill", async () => {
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
  await view.user.click(pill());
  expect(sheet().getByRole("button", { name: "Digest completed" })).toBeDefined();
  expect(sheet().queryByRole("button", { name: /blocked$/ })).toBeNull();
});

it("keeps the sheet and an opened report open while more activity arrives", async () => {
  using view = renderChatSurface({ parts: [question, answer, report] });
  await view.user.click(pill());
  await view.user.click(sheet().getByRole("button", { name: /^Compare Godot/ }));
  view.publish([question, answer, report, sessionReport("done", "completed", "Merged.")], true);
  expect(sheet().getAllByRole("listitem")).toHaveLength(2);
  expect(sheet().getByRole("link", { name: "Notes" })).toBeDefined();
});

it("opens the pill at a linked report, and skips reports when selecting messages with keys", () => {
  using view = renderChatSurface({ parts: [question, answer, report] });
  act(() => {
    view.chat.transcriptInteraction.selectPreviousMessage();
  });
  expect(view.chat.transcriptInteraction.selectedMessageId).toBe("answer");
  act(() => view.chat.transcriptInteraction.navigateToMessage("report"));
  expect(pill().ariaExpanded).toBe("true");
  expect(sheet().getByRole("link", { name: "Notes" })).toBeDefined();
  // The link is handled once: closing the sheet does not open it again.
  act(() => pill().click());
  view.publish([question, answer, report, text("next", "Thanks")]);
  expect(pill().ariaExpanded).toBe("false");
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
  expect(screen.queryByRole("button", { name: /^Agent activity/ })).toBeNull();
  expect(transcript().getByText("Please fix the build.")).toBeDefined();
  const toggle = () => transcript().getByRole("button", { expanded: false });
  await view.user.click(transcript().getByRole("button", { expanded: true }));
  expect(toggle()).toBeDefined();
  view.publish([request, answer]);
  expect(toggle()).toBeDefined();
});

it("quotes a report from the pill in the next message", async () => {
  using view = renderChatSurface({ parts: [question, answer, report], canReplyToMessage: true });
  await view.user.click(pill());
  await view.user.click(sheet().getByRole("button", { name: "Reply to message" }));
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

it("leaves the discussion alone when another subject's result arrives, and shows it on request", async () => {
  using view = renderPermanentChat(live);
  const before = document.querySelector(".transcript")!.textContent;
  view.publish([...live, ...timingWork], true);
  expect(transcript().queryByText(/Startup waits for the font|I put it in Needs/)).toBeNull();
  view.publish([...live, ...timingWork]);
  view.setTodos([timingTodo]);
  expect(document.querySelector(".transcript")!.textContent).toBe(before);
  expect(view.chat.transcriptInteraction.transcriptScrollPosition).toEqual({ kind: "top" });

  // The user decides when to read it. The click is a turn of theirs in the same chat.
  await view.user.click(screen.getByRole("button", { name: "Open attention: Slow startup" }));
  expect(view.activated).toHaveBeenCalledOnce();
  view.setTodos([{ ...timingTodo, needsAttention: false }]);
  const result = text("timing-answer", "Loading the font later saves two seconds.", {
    role: "assistant",
  });
  view.publish([...live, ...timingWork, opened, result]);
  expect(transcript().getByText("Loading the font later saves two seconds.")).toBeDefined();
  expect(transcript().queryByText(/I put it in Needs attention/)).toBeNull();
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
});

it("shows that the agent works for the whole of a background turn, without the work", () => {
  using view = renderPermanentChat(live);
  const loading = () => document.querySelector('.transcript [data-slot="loading-state"]');
  expect(loading()).toBeNull();
  view.publish([...live, timingReport], true);
  expect(loading()).not.toBeNull();
  const work = text("work", "Reading the startup trace.", { role: "assistant" });
  view.publish([...live, timingReport, work], true);
  expect(loading()).not.toBeNull();
  expect(transcript().queryByText("Reading the startup trace.")).toBeNull();
  view.publish([...live, timingReport, work]);
  expect(loading()).toBeNull();
});

it("never hides a turn that answers the user", () => {
  using _view = renderPermanentChat([report, question, recap]);
  expect(transcript().getByText("Two workers are still running.")).toBeDefined();
});
