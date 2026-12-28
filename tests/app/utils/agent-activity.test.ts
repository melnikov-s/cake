import { describe, expect, it } from "vitest";
import {
  CAKE_CHAT_SESSION_ID,
  memorySideChatId,
} from "../../../src/contracts/cake-chats/cake-chat-identity";
import { formatSessionDigestReminder } from "../../../src/contracts/cake-chats/session-digest-reminder";
import { formatCrossSessionReportText } from "../../../src/contracts/conversations/cross-session-message";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { shortId } from "../../../src/contracts/project-sessions/session-reference";
import { splitAgentActivity } from "../../../src/utils/agent-activity";
import { researchOrigin } from "../../fixtures/subagent-report";

type TextPart = Extract<UiPart, { kind: "text" }>;
const projectChat = `project-chat:${"a".repeat(64)}`;
const text = (id: string, fields: Partial<TextPart> = {}): TextPart => ({
  id,
  kind: "text",
  role: "user",
  text: id,
  status: "complete",
  ...fields,
});
const answer = (id: string, fields: Partial<TextPart> = {}) =>
  text(id, { role: "assistant", ...fields });
const tool = (id: string, fields: Partial<Extract<UiPart, { kind: "tool" }>> = {}): UiPart => ({
  id,
  kind: "tool",
  name: "cake",
  input: "{}",
  state: "success",
  ...fields,
});
const show = tool("show", { command: "messages.show-result" });
const sideChat = memorySideChatId(projectChat, "33333333-3333-4333-8333-333333333333");
const crossSession = (
  fields: Partial<NonNullable<TextPart["crossSession"]>> = {},
): NonNullable<TextPart["crossSession"]> => ({
  version: 1,
  messageId: "10000000-0000-4000-8000-000000000001",
  threadId: "20000000-0000-4000-8000-000000000001",
  sequence: 1,
  expectsResponse: false,
  sender: { sessionId: "worker", title: "Worker", kind: "project-session" },
  ...fields,
});
const replyToMessageId = "30000000-0000-4000-8000-000000000001";
const report = text("report", { subagentReport: researchOrigin });
const update = (id: string, status: "completed" | "blocked" | "failed" | "stopped") => ({
  reference: id,
  sessionId: id,
  title: id,
  status,
  summary: "Update",
});
const digest = (...lines: ReturnType<typeof update>[]): UiPart => ({
  id: "digest",
  kind: "context",
  title: "Cake · session updates",
  text: formatSessionDigestReminder({ lines })!,
});

function split(parts: UiPart[], conversationId = projectChat) {
  const { conversation, entries } = splitAgentActivity(parts, conversationId);
  return {
    chat: conversation.map(({ id }) => id),
    activity: entries.map(({ parts }) => parts.map(({ id }) => id)),
  };
}

describe("messages from agents", () => {
  it.each<[string, TextPart]>([
    ["a finished subagent", report],
    [
      "a stopped subagent",
      text("report", { subagentReport: { ...researchOrigin, status: "aborted" } }),
    ],
    [
      "a subagent's update",
      text("report", {
        agentSource: {
          title: "Audit",
          href: "cake://subagent/parent/10000000-0000-4000-8000-000000000002",
        },
      }),
    ],
    ["a session's reply", text("report", { crossSession: crossSession({ replyToMessageId }) })],
    [
      "a session's result",
      text("report", {
        text: formatCrossSessionReportText("worker", "completed", "Done"),
        crossSession: crossSession({ replyToMessageId }),
      }),
    ],
    [
      "a worker's question to its coordinator",
      text("report", { crossSession: crossSession({ expectsResponse: true }) }),
    ],
    [
      "a waiting preview",
      text("report", { crossSession: crossSession({ replyToMessageId }), pendingIncoming: true }),
    ],
  ])("moves %s to activity", (_name, part) => {
    expect(split([text("question"), answer("answer"), part])).toEqual({
      chat: ["question", "answer"],
      activity: [["report"]],
    });
  });

  describe("the tool row before a report whose start is not loaded", () => {
    const completion = tool("completion", { command: "subagents.completion" });
    const start = (output: string) => tool("start", { command: "subagents.start", output });

    it("goes away with the routine report that repeats it", () => {
      expect(split([text("question"), answer("answer"), completion, report])).toEqual({
        chat: ["question", "answer"],
        activity: [["report"]],
      });
    });

    it("stays with a failed report where that is in the chat", () => {
      const failed = text("report", { subagentReport: { ...researchOrigin, status: "error" } });
      expect(split([completion, failed], sideChat).chat).toEqual(["completion", "report"]);
      expect(split([completion, failed])).toEqual({ chat: [], activity: [["report"]] });
    });

    it.each([researchOrigin.handleId, shortId(researchOrigin.handleId)])(
      "stays when it completes a loaded start (%s)",
      (handleId) => {
        const parts = [start(JSON.stringify({ handleId })), completion, report];
        expect(split([text("question"), ...parts]).chat).toEqual([
          "question",
          "start",
          "completion",
        ]);
      },
    );
  });

  it.each<[string, TextPart]>([
    [
      "a failed subagent",
      text("report", { subagentReport: { ...researchOrigin, status: "error" } }),
    ],
    ...(["blocked", "failed"] as const).map((outcome): [string, TextPart] => [
      `a ${outcome} session`,
      text("report", {
        text: formatCrossSessionReportText("worker", outcome, "Needs a decision"),
        crossSession: crossSession({ replyToMessageId }),
      }),
    ]),
  ])("shows %s only where no Needs attention list can hold it", (_name, part) => {
    expect(split([part])).toEqual({ chat: [], activity: [["report"]] });
    for (const id of [sideChat, "session"])
      expect(split([part], id)).toEqual({ chat: ["report"], activity: [] });
  });

  it.each<[string, TextPart, string?]>([
    [
      "the assignment of a Project Session",
      text("report", { crossSession: crossSession({ expectsResponse: true }) }),
      "session",
    ],
    [
      "a request between permanent chats",
      text("report", {
        crossSession: crossSession({
          sender: { sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat", kind: "cake-chat" },
        }),
      }),
    ],
    [
      "a message the user sent from a widget",
      text("report", { agentSource: { title: "Chart", href: "cake://artifact/chart" } }),
    ],
    ["the user's own message about a blocked worker", text("report")],
  ])("keeps %s in the chat", (_name, part, conversationId) => {
    expect(split([part], conversationId)).toEqual({ chat: ["report"], activity: [] });
  });

  it("keeps the reports of an opened to-do with it", () => {
    const opened: UiPart = {
      id: "opened",
      kind: "context",
      title: "You opened Needs attention",
      text: "Review",
      taskTodoId: "40000000-0000-4000-8000-000000000001",
      openedFrom: "attention",
    };
    expect(split([report, opened, answer("answer")])).toEqual({
      chat: ["report", "opened", "answer"],
      activity: [],
    });
  });

  it("shows a digest wherever one of its updates belongs", () => {
    const completed = digest(update("a", "completed"));
    const blocked = digest(update("a", "blocked"), update("b", "failed"));
    const mixed = digest(update("a", "completed"), update("b", "blocked"));
    for (const part of [completed, blocked, mixed])
      expect(split([part])).toEqual({ chat: [], activity: [["digest"]] });
    expect(split([completed], sideChat)).toEqual({ chat: [], activity: [["digest"]] });
    expect(split([blocked], sideChat)).toEqual({ chat: ["digest"], activity: [] });
    expect(split([mixed], sideChat)).toEqual({ chat: ["digest"], activity: [["digest"]] });
  });
});

it("moves an FYI to a Project Session to activity: it is not what the session works on", () => {
  const notice = text("passive-fyi", { crossSession: crossSession() });
  expect(split([notice, text("question")], "session")).toEqual({
    chat: ["question"],
    activity: [["passive-fyi"]],
  });
});

describe("turns that agents start", () => {
  const asked = [text("question"), answer("answer")];

  it("stay out of the chat, also when the user asked for the result earlier", () => {
    expect(
      split([...asked, report, tool("read"), answer("recap"), text("next"), answer("reply")]),
    ).toEqual({
      chat: ["question", "answer", "next", "reply"],
      activity: [["report"], ["read", "recap"]],
    });
  });

  it("show the answer after the agent's call, and nothing before it", () => {
    expect(
      split([...asked, report, answer("checking"), show, answer("result"), tool("todo")]),
    ).toEqual({
      chat: ["question", "answer", "result"],
      activity: [["report"], ["checking", "show", "todo"]],
    });
  });

  it("leave no entry when the call was their only other work", () => {
    expect(split([...asked, report, show, answer("result")])).toEqual({
      chat: ["question", "answer", "result"],
      activity: [["report"]],
    });
  });

  it("find the call inside another tool, and show what follows a published artifact", () => {
    const script = tool("script", {
      nestedCalls: {
        calls: [
          {
            id: "nested",
            name: "cake",
            command: "messages.show-result",
            input: "{}",
            state: "success",
            outputAvailability: "live",
          },
        ],
      },
    });
    const chart = tool("chart", { artifactId: "chart" });
    expect(split([report, script, chart, answer("result")]).chat).toEqual(["chart", "result"]);
    expect(split([report, chart, answer("recap")]).chat).toEqual([]);
  });

  it("show nothing when Cake refused the call", () => {
    const refused = tool("show", { command: "messages.show-result", state: "error" });
    expect(split([report, refused, answer("recap")]).chat).toEqual([]);
  });

  it("keep errors in the chat", () => {
    const error: UiPart = {
      id: "error",
      kind: "notice",
      tone: "error",
      title: "Model request failed",
    };
    expect(split([report, error, answer("recap")])).toEqual({
      chat: ["error"],
      activity: [["report"], ["recap"]],
    });
  });

  it("stay in the chat of a side chat and a Project Session", () => {
    for (const id of [sideChat, "session"])
      expect(split([report, answer("recap")], id)).toEqual({
        chat: ["recap"],
        activity: [["report"]],
      });
  });

  it("are in the background until they show something", () => {
    const inBackground = (parts: UiPart[]) => splitAgentActivity(parts, projectChat).inBackground;
    expect(inBackground([...asked, report])).toBe(true);
    expect(inBackground([...asked, report, answer("recap")])).toBe(true);
    expect(inBackground([...asked, report, show])).toBe(false);
    expect(inBackground([...asked, report, answer("recap"), text("next")])).toBe(false);
    expect(inBackground([text("question"), tool("read"), report])).toBe(false);
  });
});

describe("answers to the user", () => {
  it.each<[string, UiPart[]]>([
    ["came with updates", [report, text("question"), answer("answer")]],
    [
      "was scheduled",
      [
        text("scheduled", {
          scheduled: {
            version: 1,
            id: "50000000-0000-4000-8000-000000000001",
            createdAt: "2026-01-01T00:00:00Z",
            sendAt: "2026-01-02T00:00:00Z",
          },
        }),
        answer("answer"),
      ],
    ],
    [
      "came while the agent handled a report",
      [report, tool("read"), text("question"), answer("answer")],
    ],
    [
      "is named by an answer that a report preceded",
      [
        text("question", { turnId: "turn" }),
        answer("interim"),
        report,
        answer("answer", { responseToTurnIds: ["turn"] }),
      ],
    ],
    [
      "is from another chat",
      [
        text("request", {
          crossSession: crossSession({
            expectsResponse: true,
            sender: { sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat", kind: "cake-chat" },
          }),
        }),
        answer("answer"),
      ],
    ],
    ["is on a page that is not loaded", [answer("answer")]],
  ])("stay in the chat when the message %s", (_name, parts) => {
    expect(split(parts).chat).toContain("answer");
  });

  it("stay in the chat when a report or its preview arrives during the work", () => {
    const completion = tool("completion", { command: "subagents.completion" });
    for (const arrival of [
      [report],
      [completion, report],
      [{ ...report, pendingIncoming: true as const }],
    ])
      expect(split([text("question"), tool("read"), ...arrival, answer("answer")])).toEqual({
        chat: ["question", "read", "answer"],
        activity: [["report"]],
      });
  });
});

it("keeps saved replies of background turns in activity", () => {
  const recap = answer("recap", { quietTurn: true, responseToTurnIds: ["report-turn"] });
  expect(split([text("question"), answer("answer"), recap, answer("shown")])).toEqual({
    chat: ["question", "answer", "shown"],
    activity: [["recap"]],
  });
});
