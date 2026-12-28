/** @vitest-environment jsdom */
import { act, cleanup, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { formatSessionDigestReminder } from "../../../src/contracts/cake-chats/session-digest-reminder";
import { formatCrossSessionReportText } from "../../../src/contracts/conversations/cross-session-message";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { researchOrigin } from "../../fixtures/subagent-report";
import { renderChatSurface } from "./chat-surface-workflow-fixture";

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
const quietTurn: UiPart[] = [
  {
    id: "quiet",
    kind: "tool",
    name: "cake",
    command: "messages.quiet",
    input: "{}",
    state: "success",
  },
  text("recap", "Two workers are still running.", { role: "assistant" }),
];

const transcript = () => within(document.querySelector<HTMLElement>(".transcript")!);
const pill = () => screen.getByRole("button", { name: /^Agent activity/ });
const sheet = () => within(screen.getByRole("region", { name: "Agent activity" }));

it("shows restored reports and quiet turns only in the pill, newest first, with full details", async () => {
  using view = renderChatSurface({
    parts: [
      question,
      answer,
      report,
      ...quietTurn,
      sessionReport("done", "completed", "Merged the fix."),
    ],
  });
  expect(transcript().getByText("Three.js fits the web better.")).toBeDefined();
  expect(transcript().queryByRole("region", { name: /another session|Subagent/ })).toBeNull();
  expect(transcript().queryByText(/still running/)).toBeNull();
  expect(pill().getAttribute("aria-label")).toBe("Agent activity: Session completed · Completed");

  await view.user.click(pill());
  const rows = sheet().getAllByRole("listitem");
  expect(rows).toHaveLength(3);
  expect(within(rows[0]!).getByRole("button", { name: "Session completed" })).toBeDefined();
  const recap = within(rows[1]!).getByRole("button", {
    name: "Two workers are still running.",
  });
  await view.user.click(recap);
  expect(within(rows[1]!).getAllByText("Two workers are still running.").length).toBeGreaterThan(0);
  await view.user.click(within(rows[2]!).getByRole("button", { name: /^Compare Godot/ }));
  expect(within(rows[2]!).getByRole("link", { name: "Notes" }).getAttribute("href")).toBe(
    "https://example.com/notes",
  );
});

it("keeps blocked work in the chat and routine updates of the same digest in the pill", async () => {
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

it("never hides a turn that answers the user", () => {
  using _view = renderChatSurface({ parts: [question, ...quietTurn] });
  expect(transcript().getByText("Two workers are still running.")).toBeDefined();
  expect(screen.queryByRole("button", { name: /^Agent activity/ })).toBeNull();
});
