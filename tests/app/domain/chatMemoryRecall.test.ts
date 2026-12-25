import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import * as recall from "../../../src/domain/cake-chats/chatMemoryRecall";
import * as todos from "../../../src/domain/projects/projectTodos";
import type { ChatScope } from "../../../src/services/storage/ChatMemoryStorage";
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
          const { matches, subjects, searched } = yield* recall.search(from(scope), {
            query: "toolbar",
            ...input,
          });
          const days = yield* recall.discussed(from(scope), { on: "yesterday", ...input });
          expect(days.searched).toBe(searched);
          expect(titles(days.subjects)).toEqual(titles(subjects));
          return matches.map(({ excerpt, chat }) => [excerpt.replace(/[^a-z ]/gi, ""), chat]);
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
        const { matches } = yield* recall.search(from(chat), {
          query: "toolbar",
          subjectId: "topic-bakery",
        });
        expect(matches).toHaveLength(1);
      }),
    ),
  );

  it.effect("searches one subject or period, and never finds the question itself", () =>
    withPermanentChats(
      Effect.gen(function* () {
        yield* TestClock.setTime(at("2026-12-23T12:00:00-05:00"));
        const day = (date: string) => at(`${date}T12:00:00-05:00`);
        yield* ask(chat, "t1", day("2026-12-01"), { text: "toolbar", subject: topicNamed("a") });
        yield* ask(chat, "t2", day("2026-12-20"), { text: "toolbar", subject: topicNamed("b") });
        yield* ask(chat, "t3", day("2026-12-23"), { text: "what about the toolbar?" });
        const found = Effect.fnUntraced(function* (input: object) {
          const { matches } = yield* recall.search(from(chat, "t3"), {
            query: "toolbar",
            ...input,
          });
          return matches.map(({ turnId }) => turnId).toSorted();
        });
        expect(yield* found({})).toEqual(["t1", "t2"]);
        expect(yield* found({ subjectId: "topic-a" })).toEqual(["t1"]);
        expect(yield* found({ from: "2026-12-15" })).toEqual(["t2"]);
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
        for (let index = 0; index < 6; index++)
          yield* ask(chat, `t${index}`, index, {
            text: `${index}${"x".repeat(9_999)}`,
            subject: topicNamed("long"),
          });
        const seen: string[] = [];
        let before: string | undefined;
        do {
          const page = yield* recall.read(from(chat), {
            subjectId: "topic-long",
            ...(before ? { before } : null),
          });
          expect(page.messages.length).toBeLessThan(6);
          for (const { text, totalChars } of page.messages) {
            expect(text.length).toBeLessThan(totalChars ?? 0);
            expect(totalChars).toBe(10_000);
          }
          seen.unshift(...page.messages.map(({ text }) => text[0] ?? ""));
          before = page.before;
        } while (before);
        expect(seen).toEqual(["0", "1", "2", "3", "4", "5"]);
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
