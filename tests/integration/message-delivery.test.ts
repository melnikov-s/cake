import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Effect, Stream } from "effect";
import { describe, expect, it, vi } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";
import { CakeSessionRuntimes } from "../../src/services/integrations/CakeSessionRuntimes";
import { ChatMemoryStorage } from "../../src/services/storage/ChatMemoryStorage";
import { SessionFamilyStorage } from "../../src/services/storage/SessionFamilyStorage";
import { acquireOptions } from "../../src/domain/project-sessions/projectSessionRuntime";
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
      "reopens a continuation and exits Focus after to-do deletion, conversion=" +
        conversion +
        ", erase=" +
        eraseMemories,
      withCake(async (cake) => {
        const chatId = cake.projectChatId;
        let id = "00000000-0000-4000-8000-000000000001";
        const original =
          conversion === "none" ? id : (await linked(cake, "continue")).input.subject.subjectId;
        const start = async (mode: "continue" | "focus", subjectId: string, question: string) => {
          const input = message(question);
          await cake.request(
            projectSessionHandlers["projectSessions.start"]({
              ...input,
              subject: { mode, chatId, subjectId },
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
        const sessionId = await start("continue", original, "original");
        const focusId = await start("focus", original, "temporary");
        await pair(original, sessionId, "original");
        await pair(original, focusId, "temporary");
        if (conversion !== "none") {
          const exitId = await start("focus", original, "converted");
          await pair(original, exitId, "converted");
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
          for (const source of [sessionId, focusId])
            expect(
              links.sessionPurposes?.find((row) => row.sessionId === source)?.subject?.subjectId,
            ).toBe(id);
          const currentPage = await cake.request(
            sessionChatHandlers["sessionChats.subjectMessages"]({
              sessionId: chatId,
              linkedSessionId: focusId,
              subjectId: original,
              before: "stale",
            }),
          );
          expect(currentPage.redirectedSubjectId).toBe(id);
          expect(currentPage.messages.some((m) => m.text === "Question original")).toBe(true);
          await cake.request(
            projectSessionHandlers["projectSessions.finishFocus"]({
              sessionId: exitId,
              action: "exit",
            }),
          );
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
            [focusId, "focused"],
            [sessionId, "continued"],
          ] as const) {
            await cake.request(sessionChatHandlers["sessionChats.prompt"](message(q, source)));
            await answered(cake, source, q);
            await pair(id, source, q);
          }
          await replay(cake, sessionId);
          await pair(id, sessionId, "original");
          await pair(id, sessionId, "continued");
          await pair(id, focusId, "focused");
          await pair(id, exitId, "converted");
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
        await cake.request(
          projectSessionHandlers["projectSessions.finishFocus"]({
            sessionId: focusId,
            action: "exit",
          }),
        );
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
        const visit = await start("focus", replacement, "later");
        await pair(replacement, visit, "later");
        const prompt = cake.model.requests.at(-1)!;
        expect(prompt.split("Done afterdelete.")).toHaveLength(2);
        for (const text of [
          "Done original.",
          "Done temporary.",
          conversion === "none" ? "Earlier answer 281" : "Earlier answer 298",
          ...(conversion === "none" ? [] : ["Done continued.", "Done focused."]),
        ])
          expect(prompt.split(text)).toHaveLength(eraseMemories ? 1 : 2);
        if (!eraseMemories) {
          await pair(replacement, sessionId, "original");
          await pair(replacement, focusId, "temporary");
        } else {
          const ids = await cake.request(
            Effect.flatMap(ChatMemoryStorage, (m) => m.subjectIds({ chatId })),
          );
          expect(ids).not.toContain(id);
          for (const topic of ids) {
            const text = (await records(topic)).map((m) => m.text).join("\n");
            expect(text).not.toMatch(
              /Done (original|temporary|focused|continued|converted)\.|Earlier answer 281/,
            );
            if (conversion !== "none") expect(text).not.toContain("Earlier answer 298");
          }
        }
        await cake.request(
          projectSessionHandlers["projectSessions.finishFocus"]({
            sessionId: visit,
            action: "exit",
          }),
        );
      }),
      60000,
    );

  const linked = async (cake: Cake, mode: "continue" | "focus") => {
    const chatId = cake.projectChatId;
    const { subjects } = await cake.request(
      sessionChatHandlers["sessionChats.chatSubjects"]({ sessionId: chatId, limit: 50 }),
    );
    const topic = subjects.find((item) => item.title === "Topic 298");
    if (!topic) throw new Error("Missing seeded subject");
    const subject = { chatId, subjectId: topic.id, mode };
    const input = { ...message(mode), name: topic.title, subject, workingDirectory: cake.project };
    const send = () => cake.request(projectSessionHandlers["projectSessions.start"](input));
    const finish = (action: "exit" | "promote") =>
      cake.request(
        projectSessionHandlers["projectSessions.finishFocus"]({
          sessionId: input.sessionId,
          action,
        }),
      );
    const lookup = () =>
      cake.request(
        projectSessionHandlers["projectSessions.lookup"]({ sessionId: input.sessionId }),
      );
    return { input, send, finish, lookup };
  };
  for (const destination of ["new", "existing"] as const)
    it(
      "binds unsent Focus and restored Continue on first send after conversion to " + destination,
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
        const focus = await linked(cake, "focus");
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
        const page = await history(focus.input.sessionId);
        expect(page.redirectedSubjectId).toBe(id);
        expect(page.messages.filter((m) => m.text === "Earlier answer 298")).toHaveLength(1);
        await expect(
          cake.request(
            projectSessionHandlers["projectSessions.start"]({
              ...focus.input,
              subject: { ...focus.input.subject, chatId: CAKE_CHAT_SESSION_ID },
            }),
          ),
        ).rejects.toThrow();
        expect(cake.model.questions).toEqual([]);
        expect(await focus.send()).toBe(focus.input.clientId);
        await answered(cake, focus.input.sessionId, "focus");
        await focus.finish("exit");
        await crash(cake);
        expect((await history(persistent.input.sessionId)).redirectedSubjectId).toBe(id);
        expect(await submitRestored()).toBe(persistent.input.clientId);
        await answered(cake, persistent.input.sessionId, "continue");
        expect(await submitRestored()).toBe(persistent.input.clientId);
        expect(cake.model.questions).toEqual(["focus", "continue"]);
        expect(cake.model.requests.at(-1)?.split("Earlier answer 298")).toHaveLength(2);
        expect(cake.model.requests.at(-1)?.split("Done focus.")).toHaveLength(2);
        await replay(cake, persistent.input.sessionId);
        const moved = await history(persistent.input.sessionId);
        for (const visit of [focus, persistent]) {
          const source = visit.input.sessionId;
          expect(
            (await state()).sessionPurposes?.find((row) => row.sessionId === source)?.subject,
          ).toEqual({ ...visit.input.subject, subjectId: id });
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
        expect(cake.model.questions).toEqual(["focus", "continue"]);
      }),
      60000,
    );
  it(
    "preserves a promoted visit's live entries through replay and a later Focus",
    withCake(async (cake) => {
      const { send, input, finish } = await linked(cake, "focus");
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
      await answered(cake, sessionId, "focus");
      await vi.waitFor(async () =>
        expect((await read()).map((m) => m.text)).toEqual([
          "Question focus",
          "Answering focus. Done focus.",
        ]),
      );
      await finish("promote");
      await cake.request(
        sessionChatHandlers["sessionChats.prompt"](message("promoted", sessionId)),
      );
      await answered(cake, sessionId, "promoted");
      await vi.waitFor(async () =>
        expect((await read()).map((m) => m.text)).toEqual([
          "Question focus",
          "Answering focus. Done focus.",
          "Question promoted",
          "Answering promoted. Done promoted.",
        ]),
      );
      const live = await read();
      expect(new Set(live.map((m) => m.messageId).filter(Boolean)).size).toBe(4);
      await replay(cake, sessionId);
      expect(await read()).toEqual(live);
      const visit = await linked(cake, "focus");
      await visit.send();
      await answered(cake, visit.input.sessionId, "focus");
      for (const text of ["Done focus.", "Done promoted."])
        expect(cake.model.requests.at(-1)?.split(text)).toHaveLength(2);
      await visit.finish("exit");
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
    "keeps a Focus family out of catalogs and signals across exit and restart until promotion",
    withCake(async (cake) => {
      const members = async () => {
        const [catalog] = await cake.request(
          projectSessionHandlers["projectSessions.observeCatalog"]({
            projectPath: cake.project,
            resolved: false,
          }).pipe(Stream.take(1), Stream.runCollect),
        );
        const [signals] = await cake.request(
          projectSessionHandlers["projectSessions.observeSignals"]().pipe(
            Stream.take(1),
            Stream.runCollect,
          ),
        );
        if (catalog?._tag !== "Snapshot" || signals?._tag !== "Snapshot")
          throw new Error("Missing session projection");
        return [
          catalog.sessions.map((item) => item.sessionId),
          signals.sessions.map((item) => item.sessionId),
          Object.keys(signals.purposes ?? {}),
        ];
      };
      const hidden: string[] = [];
      for (const action of ["exit", "promote"] as const) {
        const { input, send, finish } = await linked(cake, "focus");
        const { sessionId } = input;
        await send();
        await answered(cake, sessionId, "focus");
        const child = await cake.request(
          Effect.gen(function* () {
            const location = yield* findLocation({ sessionId });
            const options = yield* acquireOptions({ location, sessionId, newSession: false });
            const create = options.runtime.currentSessionControl?.createChildSession;
            if (!create) throw new Error("Child creation missing");
            const receipt = yield* Effect.promise((signal) =>
              create(
                {
                  requestId: randomUUID(),
                  title: "Focus helper",
                  assignment: { description: "Check", body: "Question helper" },
                  model: {
                    provider: "openai",
                    modelId: "test",
                    thinkingLevel: "off",
                    fastMode: false,
                  },
                  resultDelivery: "ignore",
                  open: false,
                  senderContext: { usedTokens: 100, windowTokens: 1000 },
                },
                signal,
              ),
            );
            expect(receipt).toMatchObject({ launch: { status: "accepted" } });
            const family = yield* (yield* SessionFamilyStorage).familyForMember(sessionId);
            return family?.children[0]?.sessionId;
          }),
        );
        if (!child) throw new Error("Child missing");
        await answered(cake, child, "helper");
        for (const ids of await members()) expect(ids).toEqual([]);
        await finish(action);
        if (action === "exit") hidden.push(sessionId, child);
        for (const ids of await members())
          expect(ids.sort()).toEqual(action === "promote" ? [sessionId, child].sort() : []);
        await crash(cake);
        for (const ids of await members()) {
          expect(ids.sort()).toEqual(action === "promote" ? [sessionId, child].sort() : []);
          for (const id of hidden) expect(ids).not.toContain(id);
        }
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
        mode: "continue" as const,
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
  it(
    "exits during streaming without waking main, or promotes the live visit in place",
    withCake(async (cake) => {
      const notes = () =>
        cake.request(
          Effect.flatMap(ChatMemoryStorage, (memory) => memory.notes(cake.projectChatId)),
        );
      const listed = async (id: string) => {
        const changes = await cake.request(
          projectSessionHandlers["projectSessions.observeCatalog"]({
            projectPath: cake.project,
            resolved: false,
          }).pipe(Stream.take(1), Stream.runCollect),
        );
        const batch = changes[0];
        if (batch?._tag !== "Snapshot") throw new Error("Missing initial catalog");
        return batch.sessions.some((item) => item.sessionId === id);
      };
      for (const action of ["exit", "promote"] as const) {
        const { send, input, finish, lookup } = await linked(cake, "focus");
        cake.model.hold();
        try {
          await send();
          await vi.waitFor(() => expect(cake.model.questions.at(-1)).toBe("focus"));
          expect(await listed(input.sessionId)).toBe(false);
          await finish(action);
          await finish(action);
        } finally {
          cake.model.release();
        }
        await answered(cake, input.sessionId, "focus");
        expect(await listed(input.sessionId)).toBe(action === "promote");
        if (action === "promote")
          expect(await lookup()).toMatchObject({ subject: { ...input.subject, mode: "continue" } });
        expect(await questions(cake, input.sessionId)).toEqual(["focus"]);
        if (action === "exit") {
          const current = Effect.gen(function* () {
            const location = yield* findLocation({ sessionId: input.sessionId });
            return yield* (yield* CakeSessionRuntimes).hasCurrent({
              ...location,
              sessionId: input.sessionId,
            });
          });
          await vi.waitFor(async () => expect(await cake.request(current)).toBe(false));
        }
      }
      expect(cake.model.questions).toEqual(["focus", "focus"]);
      expect((await notes()).filter((note) => note.text.includes("topic-"))).toHaveLength(1);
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
      const takeBack = (messageId: string) =>
        cake.request(sessionChatHandlers["sessionChats.withdrawMessage"]({ sessionId, messageId }));
      expect(await check(clientId)).toBe("delivered");
      expect(await takeBack(clientId)).toBe("delivered");
      const unsent = randomUUID();
      expect(await check(unsent)).toBe("unknown");
      expect(await takeBack(unsent)).toBe("withdrawn");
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
