import { describe, expect, it } from "@effect/vitest";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import {
  encodeCrossSessionMessage,
  formatCrossSessionReportText,
  type CrossSessionMessageMetadata,
} from "../../../src/contracts/conversations/cross-session-message";
import type { InternalInput } from "../../../src/contracts/conversations/internal-input";
import { messageReference } from "../../../src/contracts/conversations/message-reference";
import { appendMessageReferences } from "../../../src/contracts/conversations/message-reference-forwarding";
import { protectedResponseNotice } from "../../../src/contracts/conversations/reference-notification";
import type { ProjectTodoAssociation } from "../../../src/contracts/projects/project-todos";
import { subagentLink } from "../../../src/contracts/subagents/subagent-reference";
import { subagentCompletionInput } from "../../../src/contracts/subagents/subagent-report";
import {
  receivedMessages,
  rememberReceived,
} from "../../../src/domain/cake-chats/chatAgentMessages";
import { baselineSubjects } from "../../../src/domain/cake-chats/chatMemory";
import type { MemorySearchResult } from "../../../src/contracts/cake-chats/chat-memory-operations";
import * as recall from "../../../src/domain/cake-chats/chatMemoryRecall";
import * as todos from "../../../src/domain/projects/projectTodos";
import { ChatMemoryStorage } from "../../../src/services/storage/ChatMemoryStorage";
import { researchOrigin } from "../../fixtures/subagent-report";
import {
  answer,
  ask,
  chat,
  project,
  topicNamed,
  withPermanentChats,
} from "../helpers/permanentChatFixture";

const worker = "2b7e6c1a-0000-4000-8000-000000000001";
const messageId = "2b7e6c1a-0000-4000-8000-000000000002";
const original = messageReference(worker, "entry-9");
const metadata = (
  extra: Partial<CrossSessionMessageMetadata> = {},
): CrossSessionMessageMetadata => ({
  version: 1,
  messageId,
  threadId: "2b7e6c1a-0000-4000-8000-000000000003",
  sequence: 1,
  expectsResponse: false,
  sender: { sessionId: worker, title: `Session ${worker}`, kind: "project-session" },
  ...extra,
});
/** An automatic report as Cake delivers it in a turn of its own. */
const ownTurn = (text: string, turnId = messageId) => ({
  turnId,
  text: encodeCrossSessionMessage(
    formatCrossSessionReportText(worker, "completed", appendMessageReferences(text, [original])),
    metadata({ sourceMessageRef: original }),
  ),
});
/** The same report, summed up in one line of the digest. */
const inBatch = (text: string, turnId = "batch") => ({
  turnId,
  text: "Cake session updates",
  internal: {
    _tag: "UpdateBatch",
    notices: [],
    sessionReports: [
      { id: messageId, sessionId: worker, title: `Session ${worker}`, text, ref: original },
    ],
  } satisfies InternalInput,
});
const context: recall.RecallContext = {
  scope: chat,
  executingTurnIds: () => Effect.succeed([]),
  timeZone: "UTC",
};
const todoFor = (association: ProjectTodoAssociation) =>
  todos.create(project, { title: "Fix toolbar", description: "", associations: [association] });
const session: ProjectTodoAssociation = {
  kind: "session",
  sessionId: worker,
  title: "Toolbar worker",
};
const receive = (input: Parameters<typeof receivedMessages>[1]) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) => rememberReceived(chat, "session", input, now));

describe("what other agents say to a permanent chat", () => {
  it("is found however it was delivered, with the same key", () => {
    const expected = [
      {
        key: messageId,
        agent: `cake://session/${worker}`,
        text: "Done.\n\nTwo files.",
        ref: original,
      },
    ];
    expect(receivedMessages(chat.chatId, ownTurn("Done.\n\nTwo files."))).toMatchObject(expected);
    expect(receivedMessages(chat.chatId, inBatch("Done.\n\nTwo files."))).toMatchObject(expected);
    // Held for the user, and carried by their next message.
    expect(
      receivedMessages(chat.chatId, {
        turnId: "t1",
        text: "My own words",
        internal: {
          _tag: "UserWithReminders",
          text: "My own words",
          notices: [
            {
              id: "notice",
              text: "For your information.",
              crossSession: metadata({ messageId: "2b7e6c1a-0000-4000-8000-000000000009" }),
            },
          ],
          reportNotices: [
            {
              id: messageId,
              text: formatCrossSessionReportText(worker, "completed", "Done.\n\nTwo files."),
              crossSession: metadata({ sourceMessageRef: original }),
            },
          ],
        },
      }),
    ).toMatchObject([
      { text: "For your information.", ref: `cake://session/${worker}` },
      ...expected,
    ]);
  });

  it("includes a subagent's question and its whole final report", () => {
    const { handleId } = researchOrigin;
    const link = subagentLink(chat.chatId, handleId);
    const question: InternalInput = {
      _tag: "AgentUpdate",
      update: { id: "u1", text: "Which one?", source: { title: "Research", href: link } },
    };
    expect(
      receivedMessages(chat.chatId, {
        turnId: "t1",
        text: "Message from subagent",
        internal: question,
      }),
    ).toEqual([{ key: "u1", agent: link, agentTitle: "Research", text: "Which one?", ref: link }]);

    const report = "A long answer. ".repeat(600).trim();
    const completion = subagentCompletionInput(
      {
        ...researchOrigin,
        projectPath: project,
        streaming: false,
        reportRef: `${link}?message=e1`,
        parts: [{ id: "p1", kind: "text", role: "assistant", text: report, status: "complete" }],
      },
      "completion-1",
    );
    expect(completion.text.length).toBeLessThan(report.length);
    expect(receivedMessages(chat.chatId, { turnId: "t2", ...completion })).toEqual([
      {
        key: "completion-1",
        agent: link,
        agentTitle: researchOrigin.task,
        text: report,
        ref: `${link}?message=e1`,
      },
    ]);
  });

  it("keeps every answer of a subagent that worked through follow-ups", () => {
    const link = subagentLink(chat.chatId, researchOrigin.handleId);
    const first = "A long answer. ".repeat(600).trim();
    const completion = subagentCompletionInput(
      {
        ...researchOrigin,
        projectPath: project,
        streaming: false,
        reportRef: `${link}?message=e2`,
        parts: [{ id: "p2", kind: "text", role: "assistant", text: "Second", status: "complete" }],
        earlierAnswers: [{ id: "p1", entryId: "e1", text: first, reportRef: `${link}?message=e1` }],
      },
      "completion-1",
    );
    const sender = { agent: link, agentTitle: researchOrigin.task };
    expect(receivedMessages(chat.chatId, { turnId: "t2", ...completion })).toEqual([
      { ...sender, key: "completion-1:p1", text: first, ref: `${link}?message=e1` },
      { ...sender, key: "completion-1", text: "Second", ref: `${link}?message=e2` },
    ]);
  });

  it("leaves out what no agent said", () => {
    const lifecycle = encodeCrossSessionMessage(
      `Session ${worker} was merged and resolved.`,
      metadata({ generatedNotice: true }),
    );
    const own = encodeCrossSessionMessage(
      "Check again",
      metadata({ sender: { sessionId: chat.chatId, title: "Chat", kind: "cake-chat" } }),
    );
    const widget: InternalInput = {
      _tag: "AgentUpdate",
      update: { id: "w", text: "Clicked", source: { title: "Widget", href: "cake://artifact/a" } },
    };
    for (const input of [
      { text: lifecycle },
      { text: own },
      { text: "Clicked", internal: widget },
      { text: "The user's own words" },
    ])
      expect(receivedMessages(chat.chatId, { turnId: "t1", ...input })).toEqual([]);
  });

  it.effect("is saved once and filed under the to-do of its session", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const memory = yield* ChatMemoryStorage;
        yield* TestClock.setTime(20);
        const { id } = yield* todoFor(session);
        yield* ask(chat, "t1", 10, { subject: topicNamed("holidays") });
        const before = yield* baselineSubjects(chat);
        yield* receive(inBatch("The toolbar is fixed."));
        yield* receive(ownTurn("The toolbar is fixed."));
        yield* receive(ownTurn("The toolbar is fixed.", "after-restart"));
        const { records } = yield* memory.subjectRecords({ subjectId: id, limit: 9 });
        // The report names its session only by ID, so the to-do says what it is called.
        expect(records).toMatchObject([
          { _tag: "Agent", message: { agentTitle: "Toolbar worker", turnId: "batch" } },
        ]);
        // A question of an agent without a to-do stays with the turn.
        yield* receive({
          turnId: "t1",
          text: encodeCrossSessionMessage(
            "Which icons?",
            metadata({
              messageId: "2b7e6c1a-0000-4000-8000-000000000010",
              expectsResponse: true,
              sender: { sessionId: "elsewhere", title: "Icon worker", kind: "project-session" },
            }),
          ),
        });
        expect(
          (yield* memory.subjectRecords({ subjectId: "topic-holidays", limit: 9 })).records,
        ).toMatchObject([{ _tag: "Dialogue" }, { message: { text: "Which icons?" } }]);
        // Nothing of it changes what a new session starts with, or the user's subject.
        expect(yield* baselineSubjects(chat)).toEqual(before);
        expect((yield* memory.currentSubject(chat))?.id).toBe("topic-holidays");
      }),
    ),
  );

  it.effect("keeps sender, time and link of a report from when Cake withheld its text", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-23T10:00:00Z"));
        const { id } = yield* todoFor(session);
        yield* receive({
          turnId: "t1",
          text: encodeCrossSessionMessage(
            appendMessageReferences(protectedResponseNotice, [original]),
            metadata({
              sender: { sessionId: worker, title: "Task session", kind: "project-session" },
            }),
          ),
        });
        const page = yield* recall.read(context, { subjectId: id });
        expect(page.messages).toMatchObject([
          {
            role: "agent",
            from: { title: "Toolbar worker", link: `cake://session/${worker}` },
            at: "Wed 2026-12-23 10:00",
            ref: original,
            missing: "withheld",
            text: "",
          },
        ]);
        // Later notices about the same withheld report say nothing new.
        const notice = page.messages[0];
        const memory = yield* ChatMemoryStorage;
        const [saved] = (yield* memory.subjectRecords({ subjectId: id, limit: 1 })).records;
        if (saved?._tag !== "Agent") throw new Error("The notice is missing");
        const { id: _, subjectId, ...again } = saved.message;
        yield* memory.saveAgentMessages(
          [1, 2, 3].map((turn) => ({
            ...again,
            key: `again-${turn}`,
            createdAt: again.createdAt + turn * 60_000,
            otherwise: { _tag: "Todo", id: subjectId, chatId: chat.chatId } as const,
          })),
        );
        const { messages } = yield* recall.read(context, { subjectId: id });
        expect(messages).toMatchObject([
          { ref: original, at: "Wed 2026-12-23 10:03", missing: "withheld", repeats: 3 },
        ]);
        expect(messages[0]?.id).not.toBe(notice?.id);
      }),
    ),
  );

  it.effect("reads as one conversation, and a long report in full", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const { id } = yield* todoFor(session);
        const at = Date.parse("2026-12-23T10:00:00Z");
        const todo = { _tag: "Todo", id, chatId: chat.chatId } as const;
        yield* ask(chat, "t1", at, { text: "The toolbar icons are uneven.", subject: todo });
        yield* answer(chat, "t1", at + 1, { text: "I started a worker." });
        const report = Array.from({ length: 4_000 }, (_, line) => `Line ${line}`).join("\n");
        yield* TestClock.setTime(at + 60_000);
        yield* receive(ownTurn(report));
        // The user went on to something else, and the answer was filed there.
        yield* ask(chat, "t2", at + 61_000, { subject: topicNamed("other") });
        yield* answer(chat, messageId, at + 62_000, { text: "The worker is done." });
        const { messages } = yield* recall.read(context, { subjectId: id });
        expect(messages).toMatchObject([
          { role: "user", text: "The toolbar icons are uneven." },
          { role: "assistant", text: "I started a worker." },
          {
            role: "agent",
            from: { title: "Toolbar worker" },
            totalChars: report.length,
            answer: { text: "The worker is done." },
          },
        ]);
        const [, , row] = messages;
        if (row?.role !== "agent") throw new Error("The report is missing");
        expect(row.text.length).toBe(600);
        let whole = "";
        let offset: number | undefined = 0;
        while (offset !== undefined) {
          const page: Effect.Success<ReturnType<typeof recall.read>> = yield* recall.read(context, {
            messageId: row.id,
            offset,
          });
          expect(page.messages).toMatchObject([{ role: "agent", totalChars: report.length }]);
          whole += page.messages[0]?.text ?? "";
          offset = page.nextOffset;
        }
        expect(whole).toBe(report);
      }),
    ),
  );

  it.effect("is found by its words, without taking the place of the user's", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const { id } = yield* todoFor(session);
        for (const turn of [1, 2, 3])
          yield* ask(chat, `t${turn}`, turn, {
            text: `The toolbar, thought ${turn}`,
            subject: topicNamed("thoughts"),
          });
        for (const turn of Array.from({ length: 8 }, (_, index) => index))
          yield* receive({
            turnId: `r${turn}`,
            text: encodeCrossSessionMessage(
              `toolbar toolbar toolbar misaligned baseline ${turn}`,
              metadata({ messageId: `2b7e6c1a-0000-4000-8000-00000000010${turn}` }),
            ),
          });
        const roles = ({ subjects }: MemorySearchResult) =>
          Object.fromEntries(
            Object.entries(
              Object.groupBy(
                subjects.flatMap(({ matches }) => matches),
                ({ role }) => role,
              ),
            ).map(([role, matches]) => [role, matches?.length]),
          );
        const both = yield* recall.search(context, { query: "toolbar", limit: 3 });
        expect(roles(both)).toEqual({ user: 3, agent: 3 });
        expect(both.more).toBe(true);
        const wide = yield* recall.search(context, { query: "toolbar" });
        expect(roles(wide)).toEqual({ user: 3, agent: 5 });
        const phrase = yield* recall.search(context, {
          query: "misaligned baseline",
          roles: ["agent"],
        });
        expect(roles(phrase)).toEqual({ agent: 8 });
        expect(phrase.more).toBeUndefined();
        expect(phrase.subjects).toMatchObject([{ id, title: "Fix toolbar" }]);
        expect(phrase.subjects[0]?.matches[0]).toMatchObject({
          role: "agent",
          from: { title: "Toolbar worker" },
        });
      }),
    ),
  );
});
