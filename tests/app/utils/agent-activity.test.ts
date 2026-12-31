import { describe, expect, it } from "vitest";
import {
  CAKE_CHAT_SESSION_ID,
  memorySideChatId,
} from "../../../src/contracts/cake-chats/cake-chat-identity";
import { formatSessionDigestReminder } from "../../../src/contracts/cake-chats/session-digest-reminder";
import { chatProblemNoticeId } from "../../../src/contracts/conversations/conversation-notice";
import { formatCrossSessionReportText } from "../../../src/contracts/conversations/cross-session-message";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { shortId } from "../../../src/contracts/project-sessions/session-reference";
import { arrangeConversation } from "../../../src/utils/agent-activity";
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

/** The rows in order, with background work as the list of what is in it. */
const arrange = (parts: UiPart[], conversationId = projectChat) =>
  arrangeConversation(parts, conversationId).rows.map((row) =>
    row.kind === "background-work" ? row.parts.map(({ id }) => id) : row.id,
  );
const work = (parts: UiPart[]) =>
  arrangeConversation(parts, projectChat).rows.flatMap((row) =>
    row.kind === "background-work" ? [row] : [],
  );

describe("where exchanges start", () => {
  const starts = (parts: UiPart[], conversationId = projectChat) => [
    ...arrangeConversation(parts, conversationId).starts,
  ];
  const image: UiPart = {
    id: "image",
    kind: "attachment",
    name: "Image",
    mediaType: "image/png",
    attachmentKind: "image",
  };
  const widget = { title: "Chart", href: "cake://artifact/chart" };

  it("is the first row that a message shows", () => {
    const skill: UiPart = { id: "skill", entryId: "1", kind: "skill", name: "a", content: "b" };
    expect(starts([skill, text("words", { entryId: "1" })])).toEqual(["skill"]);
    expect(starts([skill, text("next", { entryId: "2" })])).toEqual(["skill", "next"]);
    expect(starts([text("words", { text: "" }), image])).toEqual(["words"]);
    // Codex has the images before the text.
    expect(starts([answer("before"), image, text("words", { text: "" })])).toEqual(["image"]);
    expect(starts([image, text("words")])).toEqual(["words"]);
  });

  it("is a message from a widget everywhere, and an agent's request only in a session", () => {
    const parts = [
      text("widget", { agentSource: widget }),
      text("request", { crossSession: crossSession({ expectsResponse: true }) }),
      text("passive-notice", { crossSession: crossSession() }),
      text("update", { agentSource: { title: "Worker", href: "cake://session/worker" } }),
      text("reply", { crossSession: crossSession({ replyToMessageId }) }),
      report,
    ];
    expect(starts(parts, "session")).toEqual(["widget", "request"]);
    expect(starts(parts)).toEqual(["widget"]);
    expect(starts(parts, sideChat)).toEqual(["widget"]);
  });

  it("is a shown result only if no question of the user leads to it", () => {
    const result = answer("result");
    const refused = tool("show", { command: "messages.show-result", state: "error" });
    expect(
      starts([report, answer("checking"), show, tool("read"), result, answer("more")]),
    ).toEqual(["result"]);
    const chart = tool("chart", { artifactId: "chart" });
    expect(starts([report, show, chart, result])).toEqual(["chart"]);
    expect(starts([report, refused, result])).toEqual([]);
    expect(starts([text("question"), show, result])).toEqual(["question"]);
    // The report came while the agent worked on the question.
    expect(starts([text("question"), tool("read"), report, show, result])).toEqual([
      "question",
      "result",
    ]);
  });
});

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
  ])("minimize %s where it arrived", (_name, part) => {
    const parts = [text("question"), answer("answer"), part, text("next"), answer("reply")];
    expect(arrange(parts)).toEqual(["question", "answer", ["report"], "next", "reply"]);
  });

  describe("the tool row before a report whose start is not loaded", () => {
    const completion = tool("completion", { command: "subagents.completion" });
    const start = (output: string) => tool("start", { command: "subagents.start", output });

    it("goes away with the routine report that repeats it", () => {
      expect(arrange([text("question"), answer("answer"), completion, report])).toEqual([
        "question",
        "answer",
        ["report"],
      ]);
    });

    it("goes away when the start is in an earlier work log, loaded or not", () => {
      const parts = [start(researchOrigin.handleId), answer("started"), completion, report];
      expect(arrange([text("question"), ...parts])).toEqual([
        "question",
        "start",
        "started",
        ["report"],
      ]);
      expect(arrange([text("question"), completion, report, answer("answer")])).toEqual([
        "question",
        ["report"],
        "answer",
      ]);
    });

    it("stays with a failed report where that is in the chat", () => {
      const failed = text("report", { subagentReport: { ...researchOrigin, status: "error" } });
      expect(arrange([completion, failed], sideChat)).toEqual(["completion", "report"]);
      expect(arrange([completion, failed])).toEqual([["report"]]);
    });

    it.each([researchOrigin.handleId, shortId(researchOrigin.handleId)])(
      "stays when it completes a start in the same work log (%s)",
      (handleId) => {
        const parts = [start(JSON.stringify({ handleId })), completion, report];
        expect(arrange([text("question"), ...parts])).toEqual([
          "question",
          "start",
          "completion",
          ["report"],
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
    expect(arrange([part])).toEqual([["report"]]);
    for (const id of [sideChat, "session"]) expect(arrange([part], id)).toEqual(["report"]);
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
    expect(arrange([part], conversationId)).toEqual(["report"]);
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
    expect(arrange([report, opened, answer("answer")])).toEqual(["report", "opened", "answer"]);
  });

  it("shows a digest wherever one of its updates belongs", () => {
    const completed = digest(update("a", "completed"));
    const blocked = digest(update("a", "blocked"), update("b", "failed"));
    const mixed = digest(update("a", "completed"), update("b", "blocked"));
    for (const part of [completed, blocked, mixed]) expect(arrange([part])).toEqual([["digest"]]);
    expect(arrange([completed], sideChat)).toEqual([["digest"]]);
    expect(arrange([blocked], sideChat)).toEqual(["digest"]);
    expect(arrange([mixed], sideChat)).toEqual([["digest"], "digest"]);
  });
});

it("minimizes an FYI to a Project Session: it is not what the session works on", () => {
  const notice = text("passive-fyi", { crossSession: crossSession() });
  expect(arrange([notice, text("question")], "session")).toEqual([["passive-fyi"], "question"]);
});

describe("turns that agents start", () => {
  const asked = [text("question"), answer("answer")];

  it("are one row at their place, also when the user asked for the result earlier", () => {
    expect(
      arrange([...asked, report, tool("read"), answer("recap"), text("next"), answer("reply")]),
    ).toEqual(["question", "answer", ["report", "read", "recap"], "next", "reply"]);
  });

  it("share a row until the user sends something", () => {
    const later = text("later", { subagentReport: researchOrigin });
    const turns = [report, answer("recap"), later, tool("read"), answer("recap-2")];
    expect(arrange([...asked, ...turns])).toEqual([
      "question",
      "answer",
      ["report", "recap", "later", "read", "recap-2"],
    ]);
    expect(
      arrange([report, answer("recap"), text("next"), answer("reply"), ...turns.slice(2)]),
    ).toEqual([["report", "recap"], "next", "reply", ["later", "read", "recap-2"]]);
  });

  it("keep their row's identity while it grows", () => {
    const [before] = work([...asked, report]);
    const [after] = work([...asked, report, answer("recap"), digest(update("a", "completed"))]);
    expect(after?.id).toBe(before?.id);
  });

  it("show the answer after the agent's call, and nothing before it", () => {
    expect(
      arrange([...asked, report, answer("checking"), show, answer("result"), tool("todo")]),
    ).toEqual(["question", "answer", ["report", "checking", "show", "todo"], "result"]);
  });

  it("start another row after a shown answer", () => {
    const later = text("later", { subagentReport: researchOrigin });
    expect(arrange([report, show, answer("result"), later, answer("recap")])).toEqual([
      ["report", "show"],
      "result",
      ["later", "recap"],
    ]);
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
    expect(arrange([report, script, chart, answer("result")])).toEqual([
      ["report", "script"],
      "chart",
      "result",
    ]);
    expect(arrange([report, chart, answer("recap")])).toEqual([["report", "chart", "recap"]]);
  });

  it("show nothing when Cake refused the call", () => {
    const refused = tool("show", { command: "messages.show-result", state: "error" });
    expect(arrange([report, refused, answer("recap")])).toEqual([["report", "show", "recap"]]);
  });

  const error = (id: string): UiPart => ({ id, kind: "notice", tone: "error", title: "Failed" });

  it("have failed when they end in an error, which is in their row", () => {
    expect(arrange([report, tool("read"), error("e1")])).toEqual([["report", "read", "e1"]]);
    const later = text("later", { subagentReport: researchOrigin });
    expect(work([report, tool("read"), error("e1"), later, answer("recap")])).toMatchObject([
      { turns: 2, failed: 1 },
    ]);
    expect(work([report, error("e1"), answer("recap")])).toMatchObject([{ turns: 1, failed: 0 }]);
  });

  it("leave errors about the chat or its queue in the chat", () => {
    expect(arrange([report, answer("recap"), error(chatProblemNoticeId)])).toEqual([
      ["report", "recap"],
      chatProblemNoticeId,
    ]);
  });

  it("show an error that ends an answer in the chat", () => {
    expect(arrange([report, show, answer("result"), error("e1")])).toEqual([
      ["report", "show"],
      "result",
      "e1",
    ]);
    expect(arrange([report, text("question"), error("e1")])).toEqual([
      ["report"],
      "question",
      "e1",
    ]);
  });

  it("leave a question for the user in the chat, and go on after its answer", () => {
    const interview = tool("interview", {
      interview: {
        id: "interview",
        sessionId: projectChat,
        request: {
          protocol: "cake.request/v1",
          id: "key",
          title: "Which key?",
          responseSchema: { type: "object", properties: { key: { type: "string" } } },
          view: { type: "form", fields: [{ id: "key", label: "Key", type: "text" }] },
          fallback: { markdown: "Which key?" },
        },
      },
    });
    expect(arrange([report, tool("read"), interview, tool("edit"), answer("recap")])).toEqual([
      ["report", "read"],
      "interview",
      ["edit", "recap"],
    ]);
  });

  it("stay in the chat of a side chat and a Project Session", () => {
    for (const id of [sideChat, "session"])
      expect(arrange([report, answer("recap")], id)).toEqual([["report"], "recap"]);
  });

  it("are the newest work until they show something or the user sends something", () => {
    const newest = (parts: UiPart[]) =>
      arrangeConversation(parts, projectChat).newest?.parts.map(({ id }) => id);
    expect(newest([...asked, report])).toEqual(["report"]);
    expect(newest([...asked, report, answer("recap")])).toEqual(["report", "recap"]);
    expect(newest([...asked, report, show])).toBeUndefined();
    expect(newest([...asked, report, answer("recap"), text("next")])).toBeUndefined();
    expect(newest([text("question"), tool("read"), report])).toBeUndefined();
  });
});

it("tells which replies a background turn shows, and which have no loaded input", () => {
  const arranged = (parts: UiPart[], conversationId = projectChat) => {
    const { surfaced, unplaced, lastInput } = arrangeConversation(parts, conversationId);
    return { surfaced: [...surfaced], unplaced: [...unplaced], lastInput };
  };
  expect(arranged([answer("late"), report, answer("quiet"), show, answer("result")])).toEqual({
    surfaced: [["result", "show"]],
    unplaced: [["late", undefined]],
    lastInput: "agent",
  });
  // Memory has marked the first reply of a long turn, but not the one that runs.
  const saved = answer("saved", { quietTurn: true });
  expect(arranged([saved, answer("live")])).toMatchObject({ unplaced: [["live", "agent"]] });
  expect(arranged([report, show, text("question"), answer("answer")])).toEqual({
    surfaced: [],
    unplaced: [],
    lastInput: "user",
  });
  // A Project Session has no minimized turns.
  expect(arranged([answer("late")], "session")).toMatchObject({ surfaced: [], unplaced: [] });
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
    expect(arrange(parts)).toContain("answer");
  });

  it("stay in the chat when a report or its preview arrives during the work", () => {
    const completion = tool("completion", { command: "subagents.completion" });
    for (const arrival of [
      [report],
      [completion, report],
      [{ ...report, pendingIncoming: true as const }],
    ])
      expect(arrange([text("question"), tool("read"), ...arrival, answer("answer")])).toEqual([
        "question",
        "read",
        ["report"],
        "answer",
      ]);
  });
});

it("minimizes saved replies of background turns", () => {
  const recap = answer("recap", { quietTurn: true, responseToTurnIds: ["report-turn"] });
  expect(arrange([text("question"), answer("answer"), recap, answer("shown")])).toEqual([
    "question",
    "answer",
    ["recap"],
    "shown",
  ]);
});

it("minimizes all of a background turn that began on an earlier page", () => {
  const checking = answer("checking", { quietTurn: true });
  const recap = answer("recap", { quietTurn: true, responseToTurnIds: ["report-turn"] });
  const page = [tool("read"), checking, tool("edit"), recap, text("next"), answer("reply")];
  expect(arrange(page)).toEqual([["read", "checking", "edit", "recap"], "next", "reply"]);
  expect(arrange([text("question"), answer("answer"), report, ...page])).toEqual([
    "question",
    "answer",
    ["report", "read", "checking", "edit", "recap"],
    "next",
    "reply",
  ]);
});
