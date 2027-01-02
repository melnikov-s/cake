import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Effect, Stream } from "effect";
import { describe, expect, it, vi } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";
import { ChatSubjectId } from "../../src/contracts/cake-chats/project-chat-topic";
import { ChatMemoryStorage } from "../../src/services/storage/ChatMemoryStorage";
import { SessionFamilyStorage } from "../../src/services/storage/SessionFamilyStorage";
import { findLocation } from "../../src/domain/project-sessions/projectSessionMetadata";
import { acquireMaintenanceTarget } from "../../src/domain/project-sessions/projectSessionOperations";
import { discussionHandlers } from "../../src/ipc/server/DiscussionHandlers";
import { promoteTopic } from "../../src/domain/cake-chats/chatMemoryFiling";
import { projectTodoHandlers } from "../../src/ipc/server/ProjectTodoHandlers";
import { projectSessionHandlers } from "../../src/ipc/server/ProjectSessionHandlers";
import { sessionChatHandlers } from "../../src/ipc/server/SessionChatHandlers";
import { remoteBrowser } from "./fixtures/remote-browser";

type Cake = Effect.Success<ReturnType<typeof remoteBrowser>>;

const withCake = (use: (cake: Cake) => Promise<void>) => () =>
  Effect.runPromise(
    remoteBrowser().pipe(
      Effect.flatMap((cake) => Effect.promise(() => use(cake))),
      Effect.scoped,
    ),
  );

const sessionAnchor = {
  path: "session:test",
  view: "session" as const,
  start: { diffLine: 0 },
  end: { diffLine: 0 },
  selectedText: "",
  contextBefore: "",
  contextAfter: "",
  diff: "",
};
const message = (question: string, sessionId: string = randomUUID()) => ({
  sessionId,
  text: `Question ${question}`,
  attachments: [],
  renderUserMessageAsMarkdown: false,
  clientId: randomUUID(),
});

const questions = async (cake: Cake, sessionId: string) =>
  (await cake.transcript(sessionId))
    .filter(({ role, text }) => role === "user" && text.startsWith("Question "))
    .map(({ text }) => text.slice("Question ".length));

const answered = (cake: Cake, sessionId: string, question: string) =>
  vi.waitFor(
    async () =>
      expect((await cake.transcript(sessionId)).map(({ text }) => text)).toContain(
        `Answering ${question}. Done ${question}.`,
      ),
    { timeout: 15_000, interval: 100 },
  );

/** Cake stops after an agent accepted messages, but before it recorded them, and starts again. */
const crash = async (cake: Cake) => {
  const start = await cake.stop();
  cake.forgetDeliveries();
  await start();
};

const startSession = async (cake: Cake, question: string) => {
  const input = { ...message(question), workingDirectory: cake.project };
  const send = () => cake.request(projectSessionHandlers["projectSessions.start"](input));
  expect(await send()).toBe(input.clientId);
  await answered(cake, input.sessionId, question);
  return { ...input, send };
};

describe("Project Chat subject sessions", () => {
  const replay = async (cake: Cake, sessionId: string) => {
    const start = await cake.stop();
    cake.resetMemoryCheckpoint(sessionId);
    await start();
    await vi.waitFor(
      async () => {
        const [health] = await cake.request(
          Effect.flatMap(ChatMemoryStorage, (m) =>
            m.health({ chatId: cake.projectChatId }, sessionId),
          ),
        );
        expect(health?.status).toBe("verified");
      },
      { timeout: 15000 },
    );
  };
  for (const [conversion, eraseMemories] of [
    ["none", false],
    ["none", true],
    ["new", false],
    ["existing", true],
    ["interrupted", true],
  ] as const)
    it(
      "reopens continuations after to-do deletion, conversion=" +
        conversion +
        ", erase=" +
        eraseMemories,
      withCake(async (cake) => {
        const chatId = cake.projectChatId;
        let id = "00000000-0000-4000-8000-000000000001";
        const original =
          conversion === "none" ? id : (await linked(cake, "continue")).input.subject.subjectId;
        const start = async (subjectId: string, question: string) => {
          const input = message(question);
          await cake.request(
            projectSessionHandlers["projectSessions.start"]({
              ...input,
              subject: { chatId, subjectId },
              workingDirectory: cake.project,
              name: "linked",
            }),
          );
          await answered(cake, input.sessionId, question);
          return input.sessionId;
        };
        const records = async (subjectId: string) =>
          (
            await cake.request(
              Effect.flatMap(ChatMemoryStorage, (m) =>
                m.subjectMessages({ chatId, subjectId, limit: 100 }),
              ),
            )
          ).messages;
        const pair = async (subjectId: string, source: string, q: string) =>
          vi.waitFor(
            async () => {
              const texts = (await records(subjectId))
                .filter((m) => m.sourceSessionId === source)
                .map((m) => m.text);
              for (const expected of ["Question " + q, "Answering " + q + ". Done " + q + "."])
                expect(texts.filter((t) => t === expected)).toHaveLength(1);
            },
            { timeout: 10000 },
          );
        const sessionId = await start(original, "original");
        const secondId = await start(original, "temporary");
        await pair(original, sessionId, "original");
        await pair(original, secondId, "temporary");
        if (conversion !== "none") {
          const thirdId = await start(original, "converted");
          await pair(original, thirdId, "converted");
          const before = await records(original);
          await expect(
            cake.request(
              Effect.flatMap(ChatMemoryStorage, (m) =>
                m.moveTopic(original, {
                  _tag: "Todo",
                  id: randomUUID(),
                  chatId: CAKE_CHAT_SESSION_ID,
                }),
              ),
            ),
          ).rejects.toThrow();
          expect(await records(original)).toEqual(before);
          if (conversion === "new") {
            id = await cake.request(
              projectTodoHandlers["projectTodos.convertTopic"]({
                scope: cake.project,
                topicId: original,
                title: "Converted",
              }),
            );
          } else if (conversion === "existing") {
            await cake.request(
              promoteTopic(
                { scope: { chatId }, executingTurnIds: () => Effect.succeed([]) },
                { topicId: original, todoId: id },
              ),
            );
          } else {
            // Crash between committing the SQLite move and updating the family document.
            await cake.request(
              Effect.flatMap(ChatMemoryStorage, (m) =>
                m.moveTopic(original, { _tag: "Todo", chatId, id }),
              ),
            );
            await crash(cake);
          }
          const links = await cake.request(Effect.flatMap(SessionFamilyStorage, (f) => f.state()));
          for (const source of [sessionId, secondId])
            expect(
              links.sessionPurposes?.find((row) => row.sessionId === source)?.subject?.subjectId,
            ).toBe(id);
          const currentPage = await cake.request(
            sessionChatHandlers["sessionChats.subjectMessages"]({
              sessionId: chatId,
              linkedSessionId: secondId,
              subjectId: original,
              before: "stale",
            }),
          );
          expect(currentPage.redirectedSubjectId).toBe(id);
          expect(currentPage.messages.some((m) => m.text === "Question original")).toBe(true);
          const moved = await records(id);
          for (const row of before)
            expect(
              moved.filter(
                (m) =>
                  m.id === row.id &&
                  m.messageId === row.messageId &&
                  m.sourceSessionId === row.sourceSessionId,
              ),
            ).toHaveLength(1);
          for (const [source, q] of [
            [secondId, "second"],
            [sessionId, "continued"],
          ] as const) {
            await cake.request(sessionChatHandlers["sessionChats.prompt"](message(q, source)));
            await answered(cake, source, q);
            await pair(id, source, q);
          }
          await replay(cake, sessionId);
          await pair(id, sessionId, "original");
          await pair(id, sessionId, "continued");
          await pair(id, secondId, "second");
          await pair(id, thirdId, "converted");
          expect(await records(original)).toEqual([]);
        }
        await cake.request(
          projectTodoHandlers["projectTodos.mutateUser"]({
            scope: cake.project,
            mutation: { _tag: "Delete", id, expectedRevision: 0, eraseMemories },
          }),
        );
        const live = await cake.request(
          projectSessionHandlers["projectSessions.lookup"]({ sessionId }),
        );
        const liveId = live.subject?.subjectId;
        if (!liveId || liveId === id)
          throw new Error("Live session still points to the deleted to-do");
        const history = await cake.request(
          sessionChatHandlers["sessionChats.subjectMessages"]({
            sessionId: chatId,
            subjectId: liveId,
          }),
        );
        if (eraseMemories) expect(history.messages).toEqual([]);
        else expect(history.messages.some((m) => m.text === "Question original")).toBe(true);
        await crash(cake);
        const reopen = async () =>
          cake.request(projectSessionHandlers["projectSessions.lookup"]({ sessionId }));
        const replacement = (await reopen())?.subject?.subjectId;
        expect(replacement).toBe(liveId);
        if (!replacement) throw new Error("Missing subject after restart");
        await cake.request(
          sessionChatHandlers["sessionChats.prompt"](message("afterdelete", sessionId)),
        );
        await answered(cake, sessionId, "afterdelete");
        await pair(replacement, sessionId, "afterdelete");
        await replay(cake, sessionId);
        expect((await reopen())?.subject?.subjectId).toBe(replacement);
        await pair(replacement, sessionId, "afterdelete");
        const visit = await start(replacement, "later");
        await pair(replacement, visit, "later");
        const prompt = cake.model.requests.at(-1)!;
        expect(prompt.split("Done afterdelete.")).toHaveLength(2);
        for (const text of [
          "Done original.",
          "Done temporary.",
          conversion === "none" ? "Earlier answer 281" : "Earlier answer 298",
          ...(conversion === "none" ? [] : ["Done continued.", "Done second."]),
        ])
          expect(prompt.split(text)).toHaveLength(eraseMemories ? 1 : 2);
        if (!eraseMemories) {
          await pair(replacement, sessionId, "original");
          await pair(replacement, secondId, "temporary");
        } else {
          const ids = await cake.request(
            Effect.flatMap(ChatMemoryStorage, (m) => m.subjectIds({ chatId })),
          );
          expect(ids).not.toContain(id);
          for (const topic of ids) {
            const text = (await records(topic)).map((m) => m.text).join("\n");
            expect(text).not.toMatch(
              /Done (original|temporary|second|continued|converted)\.|Earlier answer 281/,
            );
            if (conversion !== "none") expect(text).not.toContain("Earlier answer 298");
          }
        }
      }),
      60000,
    );

  const linked = async (cake: Cake, question: string) => {
    const chatId = cake.projectChatId;
    const { subjects } = await cake.request(
      sessionChatHandlers["sessionChats.chatSubjects"]({ sessionId: chatId, limit: 50 }),
    );
    const topic = subjects.find((item) => item.title === "Topic 298");
    if (!topic) throw new Error("Missing seeded subject");
    const subject = { chatId, subjectId: topic.id };
    const input = {
      ...message(question),
      name: topic.title,
      subject,
      workingDirectory: cake.project,
    };
    const send = () => cake.request(projectSessionHandlers["projectSessions.start"](input));
    const lookup = () =>
      cake.request(
        projectSessionHandlers["projectSessions.lookup"]({ sessionId: input.sessionId }),
      );
    return { input, send, lookup };
  };
  for (const destination of ["new", "existing"] as const)
    it(
      "binds unsent and restored continuations on first send after conversion to " + destination,
      withCake(async (cake) => {
        const persistent = await linked(cake, "continue");
        const draft = structuredClone({
          ...persistent.input,
          configuration: {
            provider: "openai",
            modelId: "test",
            thinkingLevel: "off" as const,
            fastMode: false,
          },
        });
        const submitRestored = () =>
          cake.request(projectSessionHandlers["projectSessions.start"](draft));
        const visit = await linked(cake, "visit");
        const erased = await linked(cake, "continue");
        const { chatId, subjectId: topicId } = persistent.input.subject;
        const existing = "00000000-0000-4000-8000-000000000001";
        const id =
          destination === "new"
            ? await cake.request(
                projectTodoHandlers["projectTodos.convertTopic"]({
                  scope: cake.project,
                  topicId,
                  title: "Converted pending visit",
                }),
              )
            : (
                await cake.request(
                  promoteTopic(
                    { scope: { chatId }, executingTurnIds: () => Effect.succeed([]) },
                    { topicId, todoId: existing },
                  ),
                )
              ).todoId;
        const history = (sessionId: string) =>
          cake.request(
            sessionChatHandlers["sessionChats.subjectMessages"]({
              sessionId: chatId,
              subjectId: topicId,
              linkedSessionId: sessionId,
              before: "obsolete",
            }),
          );
        const state = () => cake.request(Effect.flatMap(SessionFamilyStorage, (f) => f.state()));
        expect((await state()).sessionPurposes ?? []).toEqual([]);
        expect(cake.model.questions).toEqual([]);
        expect(
          await cake.request(
            Effect.flatMap(ChatMemoryStorage, (m) =>
              m.convertedTopic(CAKE_CHAT_SESSION_ID, topicId),
            ),
          ),
        ).toBeUndefined();
        const page = await history(visit.input.sessionId);
        expect(page.redirectedSubjectId).toBe(id);
        expect(page.messages.filter((m) => m.text === "Earlier answer 298")).toHaveLength(1);
        await expect(
          cake.request(
            projectSessionHandlers["projectSessions.start"]({
              ...visit.input,
              subject: { ...visit.input.subject, chatId: CAKE_CHAT_SESSION_ID },
            }),
          ),
        ).rejects.toThrow();
        expect(cake.model.questions).toEqual([]);
        expect(await visit.send()).toBe(visit.input.clientId);
        await answered(cake, visit.input.sessionId, "visit");
        await crash(cake);
        expect((await history(persistent.input.sessionId)).redirectedSubjectId).toBe(id);
        expect(await submitRestored()).toBe(persistent.input.clientId);
        await answered(cake, persistent.input.sessionId, "continue");
        expect(await submitRestored()).toBe(persistent.input.clientId);
        expect(cake.model.questions).toEqual(["visit", "continue"]);
        expect(cake.model.requests.at(-1)?.split("Earlier answer 298")).toHaveLength(2);
        expect(cake.model.requests.at(-1)?.split("Done visit.")).toHaveLength(2);
        await replay(cake, persistent.input.sessionId);
        const moved = await history(persistent.input.sessionId);
        for (const session of [visit, persistent]) {
          const source = session.input.sessionId;
          expect(
            (await state()).sessionPurposes?.find((row) => row.sessionId === source)?.subject,
          ).toEqual({ ...session.input.subject, subjectId: id });
          expect(moved.messages.filter((m) => m.sourceSessionId === source)).toHaveLength(2);
        }
        if (destination === "new") {
          await cake.request(
            projectTodoHandlers["projectTodos.mutateUser"]({
              scope: cake.project,
              mutation: { _tag: "Delete", id, expectedRevision: 0, eraseMemories: false },
            }),
          );
          await crash(cake);
          const kept = (await history(erased.input.sessionId)).redirectedSubjectId;
          if (!kept || kept === topicId || kept === id) throw new Error("Missing retained subject");
          await cake.request(
            promoteTopic(
              { scope: { chatId }, executingTurnIds: () => Effect.succeed([]) },
              { topicId: kept, todoId: existing },
            ),
          );
          expect((await history(erased.input.sessionId)).redirectedSubjectId).toBe(existing);
        }
        await cake.request(
          projectTodoHandlers["projectTodos.mutateUser"]({
            scope: cake.project,
            mutation: { _tag: "Delete", id: existing, expectedRevision: 0, eraseMemories: true },
          }),
        );
        await crash(cake);
        await expect(history(erased.input.sessionId)).rejects.toThrow();
        await expect(erased.send()).rejects.toThrow();
        expect(
          (await state()).sessionPurposes?.some((row) => row.sessionId === erased.input.sessionId),
        ).toBe(false);
        expect(cake.model.questions).toEqual(["visit", "continue"]);
      }),
      60000,
    );
  it(
    "keeps a continuation's live entries through replay and a later continuation",
    withCake(async (cake) => {
      const { send, input } = await linked(cake, "visit");
      const { sessionId, subject } = input;
      const read = async () =>
        (
          await cake.request(
            sessionChatHandlers["sessionChats.subjectMessages"]({
              sessionId: subject.chatId,
              subjectId: subject.subjectId,
            }),
          )
        ).messages.filter((m) => m.sourceSessionId === sessionId);
      await send();
      await answered(cake, sessionId, "visit");
      await vi.waitFor(async () =>
        expect((await read()).map((m) => m.text)).toEqual([
          "Question visit",
          "Answering visit. Done visit.",
        ]),
      );
      await cake.request(sessionChatHandlers["sessionChats.prompt"](message("later", sessionId)));
      await answered(cake, sessionId, "later");
      await vi.waitFor(async () =>
        expect((await read()).map((m) => m.text)).toEqual([
          "Question visit",
          "Answering visit. Done visit.",
          "Question later",
          "Answering later. Done later.",
        ]),
      );
      const live = await read();
      expect(new Set(live.map((m) => m.messageId).filter(Boolean)).size).toBe(4);
      await replay(cake, sessionId);
      expect(await read()).toEqual(live);
      const visit = await linked(cake, "visit");
      await visit.send();
      await answered(cake, visit.input.sessionId, "visit");
      for (const text of ["Done visit.", "Done later."])
        expect(cake.model.requests.at(-1)?.split(text)).toHaveLength(2);
      expect(await read()).toEqual(live);
    }),
    60000,
  );
  it(
    "binds once, excludes unrelated context and keeps the user-owned link across restart",
    withCake(async (cake) => {
      const { send, input, lookup } = await linked(cake, "continue");
      expect(cake.model.questions).toEqual([]);
      await expect(
        cake.request(
          projectSessionHandlers["projectSessions.start"]({
            ...input,
            subject: { ...input.subject, chatId: CAKE_CHAT_SESSION_ID },
            clientId: randomUUID(),
          }),
        ),
      ).rejects.toThrow();
      expect(await Promise.all([send(), send()])).toEqual([input.clientId, input.clientId]);
      await answered(cake, input.sessionId, "continue");
      expect(cake.model.questions).toEqual(["continue"]);
      expect(cake.model.requests[0]).toContain("Earlier answer 298");
      expect(cake.model.requests[0]).not.toContain("Earlier answer 299");
      await crash(cake);
      expect(await send()).toBe(input.clientId);
      expect(await lookup()).toMatchObject({ purpose: "user", subject: input.subject });
      expect(await questions(cake, input.sessionId)).toEqual(["continue"]);
    }),
    60000,
  );
  it(
    "opens what an earlier Cake left of its Focus sessions, and resolves the closed ones once",
    withCake(async (cake) => {
      const listed = async (resolved: boolean) => {
        const [catalog] = await cake.request(
          projectSessionHandlers["projectSessions.observeCatalog"]({
            projectPath: cake.project,
            resolved,
          }).pipe(Stream.take(1), Stream.runCollect),
        );
        if (catalog?._tag !== "Snapshot") throw new Error("Missing session catalog");
        return catalog.sessions.map((item) => item.sessionId).sort();
      };
      const visit = async (question: string) => {
        const { input, send } = await linked(cake, question);
        await send();
        return input;
      };
      const open = await visit("open");
      const closed = await visit("closed");
      for (const { sessionId, text } of [open, closed])
        await answered(cake, sessionId, text.slice("Question ".length));
      cake.model.hold();
      const working = await visit("working");
      const closedWorking = await visit("closedworking");
      const asked = [open, closed, working, closedWorking];
      await vi.waitFor(() => expect(cake.model.questions).toHaveLength(4));
      const start = await cake.stop();
      cake.editFamilies((document) => {
        for (const row of document.sessionPurposes) {
          if (!row.subject) continue;
          row.subject.mode = "focus";
          if ([closed.sessionId, closedWorking.sessionId].includes(row.sessionId))
            row.focusExited = true;
        }
      });
      // Both interrupted replies run again, and the closed one is still working at the check.
      await start();
      const purposes = async () =>
        (await cake.request(Effect.flatMap(SessionFamilyStorage, (f) => f.state())))
          .sessionPurposes ?? [];
      await vi.waitFor(
        async () => {
          expect((await purposes()).filter((row) => row.focusExited)).toEqual([]);
          expect(cake.model.questions).toHaveLength(6);
        },
        { timeout: 15_000 },
      );
      cake.model.release();
      const visible = [open, working, closedWorking].map(({ sessionId }) => sessionId).sort();
      expect(await listed(false)).toEqual(visible);
      expect(await listed(true)).toEqual([closed.sessionId]);
      for (const { sessionId, text } of [open, working, closedWorking])
        await answered(cake, sessionId, text.slice("Question ".length));
      await vi.waitFor(async () => {
        const { messages } = await cake.request(
          sessionChatHandlers["sessionChats.subjectMessages"]({
            sessionId: cake.projectChatId,
            subjectId: open.subject.subjectId,
          }),
        );
        for (const { text } of asked) {
          const question = text.slice("Question ".length);
          for (const expected of [text, `Answering ${question}. Done ${question}.`])
            expect(messages.filter((item) => item.text === expected)).toHaveLength(1);
        }
      });
      // The user reopens a resolved one. The next start leaves it alone.
      await cake.request(
        projectSessionHandlers["projectSessions.restore"]({ sessionId: closed.sessionId }),
      );
      await crash(cake);
      expect(await listed(false)).toEqual([...visible, closed.sessionId].sort());
      for (const { sessionId } of [open, closed]) {
        await cake.request(sessionChatHandlers["sessionChats.prompt"](message("later", sessionId)));
        await answered(cake, sessionId, "later");
      }
    }),
    60000,
  );
  it(
    "serializes distinct first sends on the same Project to-do",
    withCake(async (cake) => {
      const subject = {
        chatId: cake.projectChatId,
        subjectId: "00000000-0000-4000-8000-000000000001",
      };
      const sessionId = randomUUID();
      const send = (text: string) =>
        cake.request(
          projectSessionHandlers["projectSessions.start"]({
            ...message(text, sessionId),
            subject,
            workingDirectory: cake.project,
            name: "To-do 1",
          }),
        );
      cake.model.hold();
      try {
        const [a, b] = await Promise.all([send("first"), send("second")]);
        expect(a).not.toEqual(b);
      } finally {
        cake.model.release();
      }
      await vi.waitFor(
        async () => expect((await questions(cake, sessionId)).sort()).toEqual(["first", "second"]),
        { timeout: 15000 },
      );
      expect(cake.model.requests[0]).toContain("Earlier answer 281");
      expect(cake.model.requests[0]).not.toContain("Earlier answer 282");
    }),
    60000,
  );
});

describe("A to-do or topic open in Project Chat", () => {
  const todoId = "00000000-0000-4000-8000-000000000001";
  const topicOf = async (cake: Cake, title: string) => {
    const { subjects } = await cake.request(
      sessionChatHandlers["sessionChats.chatSubjects"]({
        sessionId: cake.projectChatId,
        limit: 50,
      }),
    );
    const topic = subjects.find((item) => item.title === title);
    if (!topic) throw new Error("Missing seeded topic");
    return topic.id;
  };
  const read = async (cake: Cake, id: string) =>
    cake.request(
      projectTodoHandlers["projectTodos.focus"]({
        sessionId: cake.projectChatId,
        scope: cake.project,
        id: ChatSubjectId.make(id),
      }),
    );
  /** What the open to-do or topic shows. */
  const shown = async (cake: Cake, id: string) =>
    (await read(cake, id)).ranges.flatMap(({ parts }) =>
      parts.flatMap((part) => (part.kind === "text" ? [part.text] : [])),
    );
  const ask = (cake: Cake, question: string, openSubjectId?: string) =>
    cake.request(
      sessionChatHandlers["sessionChats.prompt"]({
        ...message(question, cake.projectChatId),
        ...(openSubjectId && { openSubjectId: ChatSubjectId.make(openSubjectId) }),
      }),
    );
  /** The newest note that the agent got when it was asked this. */
  const note = (cake: Cake, question: string) => {
    const at = cake.model.questions.lastIndexOf(question);
    expect(at).toBeGreaterThanOrEqual(0);
    return cake.model.requests[at]!.match(/<cake-subject>[\s\S]*?<\/cake-subject>/g)?.at(-1) ?? "";
  };
  const isOpen = "The user has it open";
  const hasLeft = "The user is back in the full chat";

  it(
    "sends to the chat itself, shows the turn in both views and tells the agent what is open",
    withCake(async (cake) => {
      const chatId = cake.projectChatId;
      const topicId = await topicOf(cake, "Topic 298");
      await ask(cake, "todo", todoId);
      await answered(cake, chatId, "todo");
      expect(note(cake, "todo")).toContain(isOpen);
      expect(note(cake, "todo")).toContain("To-do 1");
      expect(note(cake, "todo")).toContain(todoId.slice(0, 8));

      // A restart changes neither what is filed nor what the agent was told.
      await crash(cake);
      await ask(cake, "topic", topicId);
      await answered(cake, chatId, "topic");
      expect(note(cake, "topic")).toContain(isOpen);
      expect(note(cake, "topic")).toContain("Topic 298");
      await crash(cake);
      await ask(cake, "full");
      await answered(cake, chatId, "full");
      expect(note(cake, "full")).toContain(hasLeft);
      expect(note(cake, "full")).not.toContain(isOpen);
      await ask(cake, "again");
      await answered(cake, chatId, "again");
      expect(note(cake, "again")).not.toMatch(/has it open|back in the full chat/);

      // Looking at a to-do and leaving without a message is nothing to tell, and wakes no agent.
      const asked = cake.model.questions.length;
      await read(cake, todoId);
      await ask(cake, "after");
      await answered(cake, chatId, "after");
      expect(note(cake, "after")).not.toMatch(/has it open|back in the full chat/);
      expect(cake.model.questions).toHaveLength(asked + 1);

      expect(await questions(cake, chatId)).toEqual(["todo", "topic", "full", "again", "after"]);
      for (const [id, question] of [
        [todoId, "todo"],
        [topicId, "topic"],
      ] as const)
        await vi.waitFor(async () => {
          const texts = await shown(cake, id);
          for (const text of [`Question ${question}`, `Answering ${question}. Done ${question}.`])
            expect(texts.filter((item) => item === text)).toHaveLength(1);
        });
      expect(await shown(cake, todoId)).not.toContain("Question topic");
      const visible = [
        ...(await cake.transcript(chatId)).map(({ text }) => text),
        ...(await shown(cake, todoId)),
        ...(await shown(cake, topicId)),
      ].join("\n");
      expect(visible).not.toMatch(/cake-subject|has it open|back in the full chat/);
      const { sessionPurposes = [] } = await cake.request(
        Effect.flatMap(SessionFamilyStorage, (f) => f.state()),
      );
      expect(sessionPurposes).toEqual([]);
    }),
    60000,
  );

  it(
    "queues and steers while the chat works, and files each message where it was written",
    withCake(async (cake) => {
      const chatId = cake.projectChatId;
      const topicId = await topicOf(cake, "Topic 298");
      const otherTopicId = await topicOf(cake, "Topic 296");
      cake.model.hold();
      try {
        await ask(cake, "running");
        await vi.waitFor(() => expect(cake.model.questions).toEqual(["running"]));
        await cake.request(
          sessionChatHandlers["sessionChats.followUp"]({
            ...message("queued", chatId),
            openSubjectId: ChatSubjectId.make(topicId),
          }),
        );
        // The topic becomes a to-do while its message waits.
        await cake.request(
          projectTodoHandlers["projectTodos.convertTopic"]({
            scope: cake.project,
            topicId,
            title: "Converted",
          }),
        );
        await cake.request(
          sessionChatHandlers["sessionChats.steer"]({
            ...message("steered", chatId),
            openSubjectId: ChatSubjectId.make(otherTopicId),
          }),
        );
        expect(cake.model.questions).toEqual(["running"]);
      } finally {
        cake.model.release();
      }
      await answered(cake, chatId, "queued");
      expect(note(cake, "steered")).toContain("Topic 296");
      expect(note(cake, "queued")).toContain("Converted");
      for (const question of ["steered", "queued"]) expect(note(cake, question)).toContain(isOpen);

      const page = await read(cake, topicId);
      expect(page.ranges).toEqual([]);
      if (!page.movedTo) throw new Error("The open topic does not say where it went");
      await vi.waitFor(async () => {
        expect(await shown(cake, page.movedTo!)).toEqual(
          expect.arrayContaining(["Question queued", "Answering queued. Done queued."]),
        );
        expect(await shown(cake, otherTopicId)).toEqual(
          expect.arrayContaining(["Question steered", "Answering steered. Done steered."]),
        );
      });
    }),
    60000,
  );

  it(
    "keeps a topic to its own chat, and takes only the user's messages from it",
    withCake(async (cake) => {
      const topicId = ChatSubjectId.make(await topicOf(cake, "Topic 298"));
      const page = (sessionId: string, scope: string, id: typeof ChatSubjectId.Type = topicId) =>
        cake.request(projectTodoHandlers["projectTodos.focus"]({ sessionId, scope, id }));
      expect((await page(cake.projectChatId, cake.project)).ranges).not.toEqual([]);
      for (const [caller, scope, id] of [
        ["project-chat:other", cake.project, topicId],
        [cake.projectChatId, "/other", topicId],
        [cake.projectChatId, cake.project, ChatSubjectId.make("topic-000000000000")],
      ] as const)
        await expect(page(caller, scope, id)).rejects.toThrow(/not available/);
      await expect(
        cake.request(
          sessionChatHandlers["sessionChats.prompt"]({
            ...message("generated", cake.projectChatId),
            openSubjectId: topicId,
            applicationGenerated: true,
          }),
        ),
      ).rejects.toThrow(/require a human message/);
      expect(cake.model.questions).toEqual([]);
    }),
    60000,
  );
});

describe("Messages that reach Cake more than once", () => {
  it(
    "edits a message once, and answers before the new reply is finished",
    withCake(async (cake) => {
      const { sessionId } = await startSession(cake, "original");
      const entryId = await cake.lastUserEntry(sessionId);
      const edit = { ...message("edited", sessionId), entryId };
      const send = () => cake.request(sessionChatHandlers["sessionChats.editMessage"](edit));
      cake.model.hold();
      expect(await send()).toBe(edit.clientId);
      expect(await send()).toBe(edit.clientId);
      cake.model.release();
      await answered(cake, sessionId, "edited");
      expect(await questions(cake, sessionId)).toEqual(["edited"]);
      await crash(cake);
      expect(await send()).toBe(edit.clientId);
      expect(await questions(cake, sessionId)).toEqual(["edited"]);
      const replies = (await cake.transcript(sessionId)).filter(({ role }) => role === "assistant");
      expect(replies.map(({ text }) => text)).toEqual(["Answering edited. Done edited."]);
    }),
    60_000,
  );

  it(
    "recognises a message after a crash between accepting and recording it",
    withCake(async (cake) => {
      const prompt = message("prompted", CAKE_CHAT_SESSION_ID);
      const chat = { ...message("chat", cake.projectChatId), newSession: {} };
      const session = { ...message("session"), workingDirectory: cake.project };
      const sends = [
        [prompt, () => cake.request(sessionChatHandlers["sessionChats.prompt"](prompt))],
        [chat, () => cake.request(cake.cakeChats["cakeChats.start"](chat))],
        [session, () => cake.request(projectSessionHandlers["projectSessions.start"](session))],
      ] as const;
      for (const [{ clientId }, send] of sends) expect(await send()).toBe(clientId);
      for (const [{ sessionId }] of sends)
        await vi.waitFor(async () => expect(await questions(cake, sessionId)).toHaveLength(1));
      await crash(cake);
      for (const [{ clientId, sessionId, text }, send] of sends) {
        expect(await send()).toBe(clientId);
        expect(await questions(cake, sessionId)).toEqual([text.slice("Question ".length)]);
      }
    }),
    60_000,
  );

  it(
    "starts one side chat for a first message that is sent again after a crash",
    withCake(async (cake) => {
      const { sessionId } = await startSession(cake, "parent");
      const selectedText = "A quoted passage";
      const input = {
        parentSessionId: sessionId,
        workingDirectory: cake.project,
        anchor: { ...sessionAnchor, selectedText },
        text: "Question aside",
        clientId: randomUUID(),
      };
      const send = () => cake.request(discussionHandlers["discussionSessions.start"](input));
      const first = await send();
      expect(first.turnId).toBe(input.clientId);
      const repeated = await send();
      expect(repeated.turnId).toBe(first.turnId);
      expect(repeated.thread.id).toBe(first.thread.id);
      expect(cake.recordedDeliveries()).not.toContain(selectedText);
      await crash(cake);
      const second = await send();
      expect(second.turnId).toBe(input.clientId);
      expect(second.thread.id).toBe(first.thread.id);
      expect(await questions(cake, first.thread.sidecarSessionId!)).toEqual(["aside"]);

      const chatInput = {
        anchor: sessionAnchor,
        text: "Question branch",
        clientId: randomUUID(),
      };
      const branch = () => cake.request(cake.cakeChats["cakeChats.startSideChat"](chatInput));
      // A side chat needs a model, which a chat has after its first message.
      const opening = message("opening", CAKE_CHAT_SESSION_ID);
      await cake.request(sessionChatHandlers["sessionChats.prompt"](opening));
      await answered(cake, CAKE_CHAT_SESSION_ID, "opening");
      const branched = await branch();
      expect((await branch()).thread.id).toBe(branched.thread.id);
      await crash(cake);
      const again = await branch();
      expect(again.thread.id).toBe(branched.thread.id);
      expect(await questions(cake, branched.thread.sidecarSessionId!)).toEqual(
        expect.arrayContaining(["branch"]),
      );
      expect(cake.model.questions.filter((item) => item === "branch")).toHaveLength(1);
    }),
    90_000,
  );

  it.each(["Cake Chat", "Project Chat", "Project Session"] as const)(
    "delivers later messages to a side chat of a %s once, open or closed",
    (parent) =>
      withCake(async (cake) => {
        const text = "Question aside";
        let sideChat: { readonly sidecarSessionId?: string | undefined };
        if (parent === "Project Session") {
          const { sessionId } = await startSession(cake, "opening");
          const input = {
            parentSessionId: sessionId,
            workingDirectory: cake.project,
            anchor: sessionAnchor,
            text,
            clientId: randomUUID(),
          };
          sideChat = (await cake.request(discussionHandlers["discussionSessions.start"](input)))
            .thread;
        } else {
          const parentSessionId =
            parent === "Cake Chat" ? CAKE_CHAT_SESSION_ID : cake.projectChatId;
          const opening = { ...message("opening", parentSessionId), newSession: {} };
          await cake.request(cake.cakeChats["cakeChats.start"](opening));
          await answered(cake, parentSessionId, "opening");
          const input = { parentSessionId, anchor: sessionAnchor, text, clientId: randomUUID() };
          sideChat = (await cake.request(cake.cakeChats["cakeChats.startSideChat"](input))).thread;
        }
        const sessionId = sideChat.sidecarSessionId!;
        await answered(cake, sessionId, "aside");
        const annotation = {
          id: randomUUID(),
          messageId: "reply",
          selectedText: "Answering aside",
          startOffset: 0,
          endOffset: 15,
          contextBefore: "",
          contextAfter: "",
          comment: "Question annotated",
        };
        const annotated = {
          ...message("annotated", sessionId),
          text: "",
          attachments: [{ kind: "annotation" as const, annotations: [annotation] }],
        };
        const times = (question: string) =>
          cake.model.questions.filter((item) => item === question).length;
        const sendOnce = async (input: ReturnType<typeof message>, question: string) => {
          const send = () => cake.request(sessionChatHandlers["sessionChats.prompt"](input));
          expect(await send()).toBe(input.clientId);
          await vi.waitFor(() => expect(times(question)).toBe(1), { timeout: 15_000 });
          // The agent's own history answers when Cake lost its record.
          cake.forgetDeliveries();
          expect(await send()).toBe(input.clientId);
          expect(times(question)).toBe(1);
        };
        await sendOnce(message("second", sessionId), "second");
        await answered(cake, sessionId, "second");
        expect(await cake.request(sessionChatHandlers["sessionChats.prompt"](annotated))).toBe(
          annotated.clientId,
        );
        await answered(cake, sessionId, "annotated");
        await crash(cake);
        await sendOnce(message("third", sessionId), "third");
      })(),
    90_000,
  );

  it(
    "delivers a second message that was sent before the session had started",
    withCake(async (cake) => {
      const first = { ...message("one"), workingDirectory: cake.project };
      const second = { ...first, text: "Question two", clientId: randomUUID() };
      const send = (input: typeof first) =>
        cake.request(projectSessionHandlers["projectSessions.start"](input));
      cake.model.hold();
      expect(await send(first)).toBe(first.clientId);
      expect(await send(second)).toBe(second.clientId);
      cake.model.release();
      await answered(cake, first.sessionId, "two");
      expect(await questions(cake, first.sessionId)).toEqual(["one", "two"]);
    }),
    60_000,
  );

  const takeBack = (cake: Cake, sessionId: string, messageId: string) =>
    cake.request(sessionChatHandlers["sessionChats.withdrawMessage"]({ sessionId, messageId }));
  const openChat = {
    "Cake Chat": async () => CAKE_CHAT_SESSION_ID,
    "a Project Session": async (cake: Cake) => (await startSession(cake, "opening")).sessionId,
  };

  for (const [name, open] of Object.entries(openChat)) {
    it(
      `removes a message from the queue of ${name} when its sender cancels it`,
      withCake(async (cake) => {
        const sessionId = await open(cake);
        const before = await questions(cake, sessionId);
        const queue = async () =>
          (
            await cake.request(
              sessionChatHandlers["sessionChats.listQueuedMessages"]({ sessionId }),
            )
          ).followUp;
        const sendLater = (input: ReturnType<typeof message>) =>
          cake.request(sessionChatHandlers["sessionChats.followUp"](input));
        cake.model.hold();
        const running = message("running", sessionId);
        await cake.request(sessionChatHandlers["sessionChats.prompt"](running));
        await vi.waitFor(() => expect(cake.model.questions).toContain("running"));
        const cancelled = message("cancelled", sessionId);
        const kept = message("kept", sessionId);
        expect(await sendLater(cancelled)).toBe(cancelled.clientId);
        expect(await sendLater(kept)).toBe(kept.clientId);
        expect(await queue()).toHaveLength(2);
        // The second one is the repeat of a page that lost the answer.
        expect(
          await Promise.all([
            takeBack(cake, sessionId, cancelled.clientId),
            takeBack(cake, sessionId, cancelled.clientId),
          ]),
        ).toEqual(["withdrawn", "withdrawn"]);
        expect(await queue()).toEqual(["Question kept"]);
        // A copy that was still on its way does not bring it back.
        await expect(sendLater(cancelled)).rejects.toThrow(/taken back/);
        expect(await takeBack(cake, sessionId, running.clientId)).toBe("delivered");
        cake.model.release();
        await answered(cake, sessionId, "kept");
        expect(await takeBack(cake, sessionId, kept.clientId)).toBe("delivered");
        expect(await questions(cake, sessionId)).toEqual([...before, "running", "kept"]);
        expect(cake.model.questions).not.toContain("cancelled");
      }),
      60_000,
    );

    it(
      `gives a cancel that meets the agent in ${name} exactly one outcome`,
      withCake(async (cake) => {
        const sessionId = await open(cake);
        const outcomes = new Set<string>();
        // How long after the answer ends the cancel leaves. Each round halves the time between a
        // cancel that came first and an agent that did, so the last ones meet.
        let [early, late] = [-100, 1_500];
        const expected = await questions(cake, sessionId);
        for (let round = 0; round < 10; round++) {
          cake.model.hold();
          const running = message(`running${round}`, sessionId);
          await cake.request(sessionChatHandlers["sessionChats.prompt"](running));
          await vi.waitFor(() => expect(cake.model.questions).toContain(`running${round}`));
          const raced = message(`raced${round}`, sessionId);
          await cake.request(sessionChatHandlers["sessionChats.followUp"](raced));
          const delay = (early + late) / 2;
          // test-time: measurement — Move the cancel to the moment when the agent takes the message.
          const wait = (ms: number) => new Promise((done) => setTimeout(done, Math.max(0, ms)));
          const [outcome] = await Promise.all([
            wait(delay).then(() => takeBack(cake, sessionId, raced.clientId)),
            wait(-delay).then(() => cake.model.release()),
          ]);
          outcomes.add(outcome);
          if (outcome === "withdrawn") early = delay;
          else late = delay;
          expected.push(`running${round}`);
          if (outcome === "delivered") {
            expected.push(`raced${round}`);
            await answered(cake, sessionId, `raced${round}`);
          } else await answered(cake, sessionId, `running${round}`);
          expect(await takeBack(cake, sessionId, raced.clientId)).toBe(outcome);
          const last = message(`after${round}`, sessionId);
          await cake.request(sessionChatHandlers["sessionChats.prompt"](last));
          await answered(cake, sessionId, `after${round}`);
          expected.push(`after${round}`);
          expect(await questions(cake, sessionId)).toEqual(expected);
        }
        expect([...outcomes].toSorted()).toEqual(["delivered", "withdrawn"]);
      }),
      120_000,
    );
  }

  for (const [name, open] of Object.entries(openChat))
    it(
      `cancels a message that is just entering the queue of ${name}`,
      withCake(async (cake) => {
        const sessionId = await open(cake);
        cake.model.hold();
        await cake.request(
          sessionChatHandlers["sessionChats.prompt"](message("running", sessionId)),
        );
        await vi.waitFor(() => expect(cake.model.questions).toContain("running"));
        for (let round = 0; round < 20; round++) {
          const entering = message(`entering${round}`, sessionId);
          const sent = cake
            .request(sessionChatHandlers["sessionChats.prompt"](entering))
            .catch(() => undefined);
          // test-time: measurement — Move the cancel across the delivery of the message.
          await new Promise((done) => setTimeout(done, round * 6));
          expect(await takeBack(cake, sessionId, entering.clientId)).toBe("withdrawn");
          await sent;
        }
        expect(
          await cake.request(sessionChatHandlers["sessionChats.listQueuedMessages"]({ sessionId })),
        ).toEqual({ steering: [], followUp: [] });
        cake.model.release();
        await answered(cake, sessionId, "running");
        expect(cake.model.questions.filter((item) => item.startsWith("entering"))).toEqual([]);
      }),
      120_000,
    );

  it(
    "leaves a resolved session resolved when a message is checked or taken back",
    withCake(async (cake) => {
      const { sessionId, clientId } = await startSession(cake, "resolved");
      await cake.request(projectSessionHandlers["projectSessions.resolve"]({ sessionId }));
      const resolved = async () =>
        (await cake.request(projectSessionHandlers["projectSessions.lookup"]({ sessionId })))
          .resolved;
      expect(await resolved()).toBe(true);
      cake.forgetDeliveries();
      const check = (messageId: string) =>
        cake.request(sessionChatHandlers["sessionChats.checkMessage"]({ sessionId, messageId }));
      expect(await check(clientId)).toBe("delivered");
      expect(await takeBack(cake, sessionId, clientId)).toBe("delivered");
      const unsent = randomUUID();
      expect(await check(unsent)).toBe("unknown");
      expect(await takeBack(cake, sessionId, unsent)).toBe("withdrawn");
      expect(await resolved()).toBe(true);
    }),
    60_000,
  );

  it(
    "restores a resolved session for a message or an edit, also while it is open to read",
    withCake(async (cake) => {
      const { sessionId } = await startSession(cake, "first");
      const isResolved = async () =>
        (await cake.request(projectSessionHandlers["projectSessions.lookup"]({ sessionId })))
          .resolved;
      const resolve = async () => {
        await cake.request(projectSessionHandlers["projectSessions.resolve"]({ sessionId }));
        expect(await isResolved()).toBe(true);
      };
      const whileOpenToRead = (send: () => Promise<unknown>) =>
        cake.request(
          Effect.gen(function* () {
            yield* acquireMaintenanceTarget(yield* findLocation({ sessionId }), sessionId);
            return yield* Effect.promise(send);
          }),
        );
      for (const [question, open] of [
        ["closed", (send: () => Promise<unknown>) => send()],
        ["open", whileOpenToRead],
      ] as const) {
        await resolve();
        const prompt = message(`${question}prompt`, sessionId);
        const send = () => cake.request(sessionChatHandlers["sessionChats.prompt"](prompt));
        expect(await open(send)).toBe(prompt.clientId);
        expect(await isResolved()).toBe(false);
        await answered(cake, sessionId, `${question}prompt`);

        const entryId = await cake.lastUserEntry(sessionId);
        await resolve();
        const edit = { ...message(`${question}edit`, sessionId), entryId };
        const sendEdit = () => cake.request(sessionChatHandlers["sessionChats.editMessage"](edit));
        expect(await open(sendEdit)).toBe(edit.clientId);
        expect(await isResolved()).toBe(false);
        await answered(cake, sessionId, `${question}edit`);
      }
      expect(await questions(cake, sessionId)).toEqual(["first", "closededit", "openedit"]);
    }),
    60_000,
  );

  it(
    "says in plain words that the session of a message no longer exists",
    withCake(async (cake) => {
      const prompt = message("lost");
      await expect(
        cake.request(sessionChatHandlers["sessionChats.prompt"](prompt)),
      ).rejects.toThrow(/^This session no longer exists\.$/);
      const edit = { ...message("lost"), entryId: "entry" };
      await expect(
        cake.request(sessionChatHandlers["sessionChats.editMessage"](edit)),
      ).rejects.toThrow(/^This session no longer exists\.$/);
    }),
    60_000,
  );

  it(
    "sends an edit to the model as text, also when it looks like a command",
    withCake(async (cake) => {
      const { sessionId } = await startSession(cake, "original");
      for (const [question, text] of [
        ["shell", "!touch ran-by-edit # Question shell"],
        ["compact", "/compact Question compact"],
      ] as const) {
        const entryId = await cake.lastUserEntry(sessionId);
        const edit = { ...message(question, sessionId), text, entryId };
        expect(await cake.request(sessionChatHandlers["sessionChats.editMessage"](edit))).toBe(
          edit.clientId,
        );
        await answered(cake, sessionId, question);
        const asked = (await cake.transcript(sessionId)).filter(({ role }) => role === "user");
        expect(asked.map((item) => item.text)).toEqual([text]);
      }
      expect(existsSync(join(cake.project, "ran-by-edit"))).toBe(false);
    }),
    60_000,
  );
});
