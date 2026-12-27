import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import type { MemorySearchResult } from "../../../src/contracts/cake-chats/chat-memory-operations";
import * as recall from "../../../src/domain/cake-chats/chatMemoryRecall";
import * as todos from "../../../src/domain/projects/projectTodos";
import { ChatMemoryStorage, type ChatScope } from "../../../src/services/storage/ChatMemoryStorage";
import {
  answer,
  ask,
  cakeChat,
  chat,
  otherChat,
  otherProject,
  project,
  sideChat,
  topicNamed,
  withPermanentChats,
} from "../helpers/permanentChatFixture";

const at = (value: string) => Date.parse(value);
const from = (scope: ChatScope, ...turnIds: string[]): recall.RecallContext => ({
  scope,
  executingTurnIds: () => Effect.succeed(turnIds),
  timeZone: "America/New_York",
});
const titles = (subjects: readonly { readonly title: string }[]) =>
  subjects.map(({ title }) => title);
const matchesOf = (subjects: MemorySearchResult["subjects"]) =>
  subjects.flatMap(({ matches }) => matches);
const failure = <A, E extends { readonly message: string }, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.message),
  );

/** The same word in every chat, so that a result shows where it was searched. */
const everywhere = Effect.gen(function* () {
  yield* TestClock.setTime(at("2026-12-23T22:00:00-05:00"));
  const yesterday = at("2026-12-22T23:30:00-05:00");
  yield* ask(chat, "t1", yesterday, { text: "cake toolbar", subject: topicNamed("cake") });
  yield* ask(otherChat, "o1", yesterday, { text: "bakery toolbar", subject: topicNamed("bakery") });
  yield* ask(cakeChat, "g1", yesterday, { text: "global toolbar", subject: topicNamed("global") });
});

describe("finding past dialogue", () => {
  it.effect("uses the current project, or another one by name or path", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* everywhere;
        const searched = Effect.fnUntraced(function* (scope: ChatScope, named?: string) {
          const input = named ? { project: named } : {};
          const { subjects, searched } = yield* recall.search(from(scope), {
            query: "toolbar",
            ...input,
          });
          const days = yield* recall.discussed(from(scope), { on: "yesterday", ...input });
          expect(days.searched).toBe(searched);
          expect(titles(days.subjects)).toEqual(titles(subjects));
          return matchesOf(subjects).map(({ excerpt, chat }) => [excerpt, chat]);
        });
        expect(yield* searched(chat)).toEqual([["cake toolbar", undefined]]);
        for (const named of ["Bakery", "bakery", otherProject, otherChat.chatId])
          expect(yield* searched(chat, named)).toEqual([["bakery toolbar", "Bakery"]]);
        expect(yield* searched(chat, "cake-chat")).toEqual([["global toolbar", "Cake Chat"]]);
        expect(yield* searched(cakeChat, project)).toEqual([["cake toolbar", "Cake"]]);
        expect(yield* searched(cakeChat, "cake-chat")).toEqual([["global toolbar", undefined]]);
      }),
    ),
  );

  it.effect("asks global Cake Chat which project it means, and lists the choices", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* everywhere;
        for (const message of [
          yield* failure(recall.search(from(cakeChat), { query: "toolbar" })),
          yield* failure(
            recall.search(from(cakeChat), { query: "toolbar", subjectId: "topic-bakery" }),
          ),
          yield* failure(recall.discussed(from(cakeChat), { on: "yesterday" })),
          yield* failure(recall.search(from(chat), { query: "toolbar", project: "Nothing" })),
        ])
          for (const choice of ['"Cake" (/work/cake)', '"Bakery" (/work/bakery)', "cake-chat"])
            expect(message).toContain(choice);
        // In a Project Chat a subject says which project it is.
        const { subjects } = yield* recall.search(from(chat), {
          query: "toolbar",
          subjectId: "topic-bakery",
        });
        expect(matchesOf(subjects)).toHaveLength(1);
      }),
    ),
  );

  it.effect("searches one subject or period, and never finds the question itself", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* TestClock.setTime(at("2026-12-23T12:00:00-05:00"));
        const day = (date: string) => at(`${date}T12:00:00-05:00`);
        yield* ask(chat, "t1", day("2026-12-01"), {
          text: "old toolbar",
          subject: topicNamed("a"),
        });
        yield* ask(chat, "t2", day("2026-12-20"), {
          text: "new toolbar",
          subject: topicNamed("b"),
        });
        yield* ask(chat, "t3", day("2026-12-23"), { text: "what about the toolbar?" });
        const found = Effect.fnUntraced(function* (input: object) {
          const { subjects } = yield* recall.search(from(chat, "t3"), {
            query: "toolbar",
            ...input,
          });
          return matchesOf(subjects)
            .map(({ excerpt }) => excerpt)
            .toSorted();
        });
        expect(yield* found({})).toEqual(["new toolbar", "old toolbar"]);
        expect(yield* found({ subjectId: "topic-a" })).toEqual(["old toolbar"]);
        expect(yield* found({ from: "2026-12-15" })).toEqual(["new toolbar"]);
        expect(yield* found({ on: "2026-12-02" })).toEqual([]);
        expect(yield* failure(found({ subjectId: "topic-none" }))).toContain("topic-none");
      }),
    ),
  );

  it.effect("lists what was discussed on a day, even if it was also discussed later", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* TestClock.setTime(at("2026-12-23T22:00:00-05:00"));
        const todo = yield* todos.create(project, { title: "Fix toolbar", description: "" });
        const subject = { _tag: "Todo", id: todo.id, chatId: chat.chatId } as const;
        yield* ask(chat, "t1", at("2026-12-22T00:00:00-05:00"), { subject });
        yield* answer(chat, "t1", at("2026-12-22T00:01:00-05:00"));
        yield* ask(chat, "t2", at("2026-12-21T23:59:59-05:00"), { subject: topicNamed("before") });
        yield* ask(chat, "t3", at("2026-12-23T00:00:00-05:00"), { subject });
        const { subjects, timeZone } = yield* recall.discussed(from(chat), { on: "yesterday" });
        expect(timeZone).toBe("America/New_York");
        expect(subjects).toEqual([
          expect.objectContaining({
            id: todo.id,
            title: "Fix toolbar",
            state: "open",
            messagesInPeriod: 2,
            lastInPeriod: "Tue 2026-12-22 00:01",
            lastDiscussed: "Wed 2026-12-23 00:00",
          }),
        ]);
        expect(yield* failure(recall.discussed(from(chat), {}))).toContain("Pass on");
      }),
    ),
  );
});

describe("reading a subject", () => {
  it.effect("opens just the source chosen from an outline and keeps its own cursor", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const memory = yield* ChatMemoryStorage;
        const subject = topicNamed("garden");
        const subjectId = "topic-garden";
        yield* ask(chat, "t1", 10, { subject, text: "Parent request" });
        for (const sessionId of ["child", "sibling"]) {
          yield* memory.capture({
            ...chat,
            sessionId,
            title: "Plant inventory",
            integration: "pi",
            subject,
            messages: [
              { messageId: "question", createdAt: 20, role: "user", text: "Count the plants" },
              {
                messageId: "answer",
                createdAt: 30,
                role: "assistant",
                text: `Count from ${sessionId}`,
              },
            ],
          });
        }
        const context = from({ ...chat, projectChatId: chat.chatId });
        const { subjects } = yield* recall.outline(context, { subjectId });
        const sourceRef = subjects[0]?.refs.find((ref) => ref === "cake://session/child");
        if (!sourceRef) throw new Error("No child source in outline");
        const page = yield* recall.read(context, { subjectId, sourceRef, limit: 1 });
        expect(page.messages).toMatchObject([
          { text: "Count from child", ref: "cake://session/child?message=answer" },
        ]);
        if (!page.before) throw new Error("No cursor for the child's earlier message");
        const first = yield* recall.read(context, {
          subjectId,
          sessionId: "child",
          before: page.before,
        });
        expect(first.messages).toMatchObject([
          { text: "Count the plants", ref: "cake://session/child?message=question" },
        ]);
        expect(first.before).toBeUndefined();
        expect(
          yield* failure(recall.read(context, { subjectId, sourceRef, project: otherProject })),
        ).toContain("own project");
      }),
    ),
  );
  it.effect("starts with the latest messages and pages back to the first", () =>
    withPermanentChats(
      Effect.gen(function* () {
        for (let index = 0; index < 7; index++)
          yield* ask(chat, `t${index}`, index * 60_000, {
            text: `message ${index}`,
            messageId: `m${index}`,
            subject: topicNamed("long"),
          });
        const pages: string[][] = [];
        let before: string | undefined;
        do {
          const page = yield* recall.read(from(cakeChat), {
            subjectId: "topic-long",
            limit: 3,
            ...(before ? { before } : null),
          });
          expect(page.subject.title).toBe("Topic long");
          pages.push(page.messages.map(({ text }) => text));
          before = page.before;
        } while (before);
        expect(pages).toEqual([
          ["message 4", "message 5", "message 6"],
          ["message 1", "message 2", "message 3"],
          ["message 0"],
        ]);
        const [last] = (yield* recall.read(from(chat), { subjectId: "topic-long", limit: 1 }))
          .messages;
        expect(last).toMatchObject({
          turnId: "t6",
          ref: `cake://session/${encodeURIComponent(chat.chatId)}?message=m6`,
        });
      }),
    ),
  );

  it.effect("cuts long messages and loses none between pages", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const letters = [..."abcdefghijkl"];
        for (const [index, letter] of letters.entries())
          yield* ask(chat, `t${index}`, index, {
            text: `${letter}${"x".repeat(9_999)}`,
            subject: topicNamed("long"),
          });
        const seen: string[] = [];
        let before: string | undefined;
        do {
          const page = yield* recall.read(from(chat), {
            subjectId: "topic-long",
            ...(before ? { before } : null),
          });
          expect(page.messages.length).toBeLessThan(letters.length);
          for (const { text, totalChars } of page.messages) {
            expect(text.length).toBeLessThan(totalChars ?? 0);
            expect(totalChars).toBe(10_000);
          }
          seen.unshift(...page.messages.map(({ text }) => text[0] ?? ""));
          before = page.before;
        } while (before);
        expect(seen).toEqual(letters);
      }),
    ),
  );

  it.effect("shows the user's comments after a text that is too long to show", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const attached = "Comment on “the header”: too tall";
        yield* ask(chat, "t1", 1, { text: "x".repeat(10_000), attached, subject: topicNamed("a") });
        const { messages } = yield* recall.read(from(chat), { subjectId: "topic-a" });
        expect(messages).toMatchObject([{ attached, totalChars: 10_000 + attached.length }]);
        expect(messages[0]?.text.length).toBeLessThan(10_000);
      }),
    ),
  );

  it.effect("shows a side chat's messages only to that side chat", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* ask(chat, "t1", 10, { subject: topicNamed("shared") });
        yield* ask(sideChat, "s1", 20, { subject: { _tag: "Topic", id: "topic-shared" } });
        const read = Effect.fnUntraced(function* (scope: ChatScope) {
          const page = yield* recall.read(from(scope), { subjectId: "topic-shared" });
          return page.messages.map(({ turnId }) => turnId);
        });
        expect(yield* read(sideChat)).toEqual(["t1", "s1"]);
        expect(yield* read(chat)).toEqual(["t1"]);
        expect(yield* read(cakeChat)).toEqual(["t1"]);
      }),
    ),
  );
});

describe("searching precisely", () => {
  it.effect("requires phrases and +words, leaves out -words, and says how it read them", () =>
    withPermanentChats(
      Effect.gen(function* () {
        for (const [index, text] of [
          "Build an iOS app",
          "This app has no iOS version",
          "The app is slow",
          "An iOS app for Android users",
        ].entries())
          yield* ask(chat, `t${index}`, index, { text, subject: topicNamed("apps") });
        const found = Effect.fnUntraced(function* (query: string) {
          const result = yield* recall.search(from(chat), { query });
          return matchesOf(result.subjects)
            .map(({ id }) => id)
            .toSorted();
        });
        expect(yield* found("iOS app")).toHaveLength(4);
        expect(yield* found('"iOS app"')).toEqual(["m1", "m4"]);
        expect(yield* found("+ios app")).toEqual(["m1", "m2", "m4"]);
        expect(yield* found('"iOS app" -android')).toEqual(["m1"]);
        expect(yield* found("vers*")).toEqual(["m2"]);
        expect(yield* recall.search(from(chat), { query: '"iOS app" -android' })).toMatchObject({
          required: ["ios app"],
          excluded: ["android"],
        });
        expect(yield* failure(found("-android"))).toContain("Add a word");
        expect(yield* failure(found("?!"))).toContain("no words");
      }),
    ),
  );

  it.effect("finds only what the user said, or only what the assistant said", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* ask(chat, "t1", 1, { text: "toolbar please", subject: topicNamed("a") });
        yield* answer(chat, "t1", 2, { text: "toolbar done" });
        const said = Effect.fnUntraced(function* (
          roles?: readonly ["user"] | readonly ["assistant"],
        ) {
          const input = roles ? { roles } : {};
          const { subjects } = yield* recall.search(from(chat), { query: "toolbar", ...input });
          const page = yield* recall.read(from(chat), { subjectId: "topic-a", ...input });
          expect(page.messages.map(({ role }) => role)).toEqual(
            matchesOf(subjects)
              .map(({ role }) => role)
              .toSorted()
              .toReversed(),
          );
          return page.messages.map(({ role }) => role);
        });
        expect(yield* said()).toEqual(["user", "assistant"]);
        expect(yield* said(["user"])).toEqual(["user"]);
        expect(yield* said(["assistant"])).toEqual(["assistant"]);
      }),
    ),
  );

  it.effect("lists messages that say the same once", () =>
    withPermanentChats(
      Effect.gen(function* () {
        for (const turn of [1, 2, 3])
          yield* ask(chat, `t${turn}`, turn, {
            text: turn === 2 ? "The build  is\nred" : "The build is red",
            subject: topicNamed("a"),
          });
        yield* ask(chat, "t4", 4, { text: "The build is green" });
        const { subjects } = yield* recall.search(from(chat), { query: "build" });
        const repeats = matchesOf(subjects).map(({ repeats = 0 }) => repeats);
        expect(repeats.toSorted()).toEqual([0, 2]);
      }),
    ),
  );
});

describe("querying with the short ID of a to-do", () => {
  /** What reaches the database, which only newer Node versions can query. */
  const sentFor = Effect.fnUntraced(function* (sql: string) {
    const memory = yield* ChatMemoryStorage;
    let sent = "";
    yield* recall.query(from(chat), { sql }).pipe(
      Effect.provideService(ChatMemoryStorage, {
        ...memory,
        query: (_scope, request) => {
          sent = request.sql;
          return Effect.succeed({ columns: [], rows: [], cut: false });
        },
      }),
    );
    return sent;
  });

  it.effect("compares with the full ID, and leaves text and unknown IDs alone", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const todo = yield* todos.create(project, { title: "Fix toolbar", description: "" });
        yield* ask(chat, "t1", 1, { subject: { _tag: "Todo", id: todo.id, chatId: chat.chatId } });
        const short = todo.id.slice(-8);
        for (const [written, sent] of [
          [`subject_id = '${short}'`, `subject_id = '${todo.id}'`],
          [`subject_id in ('topic-a', '${short}')`, `subject_id in ('topic-a', '${todo.id}')`],
          [`subject_id <> '${todo.id}'`, `subject_id <> '${todo.id}'`],
          [`text like '${short}'`, `text like '${short}'`],
          ["subject_id = 'ffffffff'", "subject_id = 'ffffffff'"],
        ])
          expect(yield* sentFor(`select id from messages where ${written}`)).toBe(
            `select id from messages where ${sent}`,
          );
      }),
    ),
  );

  it.effect("fails if the short ID could mean two to-dos", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const ids = [
          "5c9e3267-19ed-4e44-8a9b-3c44dd8f790c",
          "6d0f4378-2afe-4f55-9bac-4d55dd8f790c",
        ];
        for (const [index, id] of ids.entries())
          yield* ask(chat, `t${index}`, index + 1, {
            subject: { _tag: "Todo", id, chatId: chat.chatId },
          });
        const message = yield* failure(sentFor("select 1 where subject_id = 'dd8f790c'"));
        for (const id of ids) expect(message).toContain(id);
      }),
    ),
  );
});

describe("reading one message", () => {
  it.effect("continues through a long message into what was attached to it", () =>
    withPermanentChats(
      Effect.gen(function* () {
        const text = "x".repeat(300);
        const attached = "Comment on “the header”: too tall";
        yield* ask(chat, "t1", 1, { text, attached, messageId: "e1", subject: topicNamed("a") });
        yield* ask(chat, "t2", 2, { text: "something else" });
        const read = (offset: number, maxChars: number) =>
          recall.read(from(chat), { messageId: "m1", offset, maxChars });
        const whole = yield* read(0, 1_000);
        expect(whole).toMatchObject({
          subject: { id: "topic-a" },
          messages: [
            {
              id: "m1",
              text,
              attached,
              turnId: "t1",
              ref: `cake://session/${encodeURIComponent(chat.chatId)}?message=e1`,
            },
          ],
        });
        expect(whole.messages).toHaveLength(1);
        expect(whole).not.toHaveProperty("nextOffset");
        const seen: string[] = [];
        let offset: number | undefined = 0;
        while (offset !== undefined) {
          const page: Effect.Success<ReturnType<typeof read>> = yield* read(offset, 90);
          for (const message of page.messages)
            seen.push(message.text, message.role === "agent" ? "" : (message.attached ?? ""));
          offset = page.nextOffset;
        }
        expect(seen.join("")).toBe(text + attached);
      }),
    ),
  );

  it.effect("does not open a side chat's message for others", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* ask(sideChat, "s1", 1, { text: "aside", subject: topicNamed("a") });
        const read = (scope: ChatScope) => recall.read(from(scope), { messageId: "m1" });
        expect((yield* read(sideChat)).messages).toMatchObject([{ text: "aside" }]);
        for (const scope of [chat, cakeChat, otherChat])
          expect(yield* failure(read(scope))).toBe("There is no message m1");
        expect(yield* failure(recall.read(from(chat), { messageId: "a1" }))).toContain("a1");
      }),
    ),
  );
});
