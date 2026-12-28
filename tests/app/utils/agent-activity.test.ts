import { describe, expect, it } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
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
const quiet = tool("quiet", { command: "messages.quiet" });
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

    it("stays with a failed report", () => {
      const failed = text("report", { subagentReport: { ...researchOrigin, status: "error" } });
      expect(split([completion, failed]).chat).toEqual(["completion", "report"]);
    });

    it.each([researchOrigin.handleId, shortId(researchOrigin.handleId)])(
      "stays when it completes a loaded start (%s)",
      (handleId) => {
        const parts = [start(JSON.stringify({ handleId })), completion, report];
        expect(split(parts).chat).toEqual(["start", "completion"]);
      },
    );
  });

  it.each<[string, TextPart, string?]>([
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
    expect(split([digest(update("a", "completed"))])).toEqual({
      chat: [],
      activity: [["digest"]],
    });
    expect(split([digest(update("a", "blocked"), update("b", "failed"))])).toEqual({
      chat: ["digest"],
      activity: [],
    });
    expect(split([digest(update("a", "completed"), update("b", "blocked"))])).toEqual({
      chat: ["digest"],
      activity: [["digest"]],
    });
  });
});

it("moves an FYI to a Project Session to activity: it is not what the session works on", () => {
  const notice = text("passive-fyi", { crossSession: crossSession() });
  expect(split([notice, text("question")], "session")).toEqual({
    chat: ["question"],
    activity: [["passive-fyi"]],
  });
});

describe("quiet turns", () => {
  it("moves the text and work of an automatic turn to activity as one entry", () => {
    expect(
      split([
        text("question"),
        answer("answer"),
        report,
        tool("read"),
        quiet,
        answer("recap"),
        text("next"),
        answer("reply"),
      ]),
    ).toEqual({
      chat: ["question", "answer", "next", "reply"],
      activity: [["report"], ["read", "quiet", "recap"]],
    });
  });

  it("finds the call inside another tool", () => {
    const script = tool("script", {
      nestedCalls: {
        calls: [
          {
            id: "nested",
            name: "cake",
            command: "messages.quiet",
            input: "{}",
            state: "success",
            outputAvailability: "live",
          },
        ],
      },
    });
    expect(split([report, script, answer("recap")]).chat).toEqual([]);
  });

  it("keeps questions, artifacts and errors of the turn in the chat", () => {
    const error: UiPart = {
      id: "error",
      kind: "notice",
      tone: "error",
      title: "Model request failed",
    };
    expect(
      split([report, quiet, tool("chart", { artifactId: "chart" }), error, answer("recap")]),
    ).toEqual({ chat: ["chart", "error"], activity: [["report"], ["quiet", "recap"]] });
  });

  it.each<[string, UiPart[]]>([
    ["the user asked", [text("question"), quiet, answer("answer")]],
    ["the user sent it with updates", [report, text("question"), quiet, answer("answer")]],
    [
      "the user scheduled it",
      [
        text("scheduled", {
          scheduled: {
            version: 1,
            id: "50000000-0000-4000-8000-000000000001",
            createdAt: "2026-01-01T00:00:00Z",
            sendAt: "2026-01-02T00:00:00Z",
          },
        }),
        quiet,
        answer("answer"),
      ],
    ],
    [
      "it also answers the user's earlier message",
      [
        text("question", { turnId: "turn" }),
        tool("read"),
        report,
        quiet,
        answer("answer", { responseToTurnIds: ["turn"] }),
      ],
    ],
    ["the call failed", [report, { ...quiet, state: "error" } as UiPart, answer("answer")]],
    ["the agent did not say so", [report, answer("answer")]],
    ["its start is not loaded", [quiet, answer("answer")]],
  ])("stays in the chat when %s", (_name, parts) => {
    expect(split(parts).chat).toContain("answer");
  });

  it("keeps a running answer to the user when a worker's preview arrives", () => {
    const preview = text("preview", { subagentReport: researchOrigin, pendingIncoming: true });
    expect(split([text("question"), tool("read"), preview, quiet, answer("answer")]).chat).toEqual([
      "question",
      "read",
      "quiet",
      "answer",
    ]);
  });
});
