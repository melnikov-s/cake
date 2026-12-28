import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import type { ChatConfiguration } from "../../../src/contracts/conversations/session-contract";
import type { CakeIntegration } from "../../../src/integration-sdk";
import * as filing from "../../../src/domain/cake-chats/chatMemoryFiling";
import * as chatForks from "../../../src/domain/cake-chats/chatForks";
import * as todos from "../../../src/domain/projects/projectTodos";
import { ChatMemoryStorage } from "../../../src/services/storage/ChatMemoryStorage";
import { configuration, forkServices, instructions } from "../helpers/chatForkFixture";
import {
  answer,
  ask,
  chat,
  project,
  sideChat as savedSideChat,
  topicNamed,
  withPermanentChats,
} from "../helpers/permanentChatFixture";

const sideChat = { chatId: chat.chatId, sideChatId: savedSideChat.sideChatId ?? "" };
const place = { workingDirectory: "/home", sessionDirectory: "/cake/chat" };
const destination = { workingDirectory: "/checkout", sessionDirectory: "/cake/workers" };

/** The chat runs on "running", with one finished exchange and one that still waits. */
const withChat = <A, E, R>(
  use: (services: ReturnType<typeof forkServices>) => Effect.Effect<A, E, R>,
  integration = "pi",
  capabilities?: CakeIntegration["capabilities"],
) => {
  const services = forkServices(capabilities);
  return withPermanentChats(
    Effect.gen(function* () {
      const memory = yield* ChatMemoryStorage;
      yield* memory.startSource(
        { ...chat, sessionId: "running", integration, startedAt: 2, reason: "context-limit" },
        { instructions, configuration: { ...configuration, integration } },
      );
      const said = { sourceSessionId: "running", subject: topicNamed("main") };
      yield* ask(chat, "t1", 10, said);
      yield* answer(chat, "t1", 11, said);
      yield* ask(chat, "t2", 20, said);
      if (integration !== "pi")
        services.bindings.set("running", {
          sessionId: "running",
          integration,
          nativeRef: "running",
          ...place,
          createdAt: 1,
          configuration: { ...configuration, integration },
        });
      return yield* use(services);
    }),
  ).pipe(Effect.provide(services.layer));
};
const fork = (request: Partial<chatForks.ChatForkRequest> = {}) =>
  chatForks.forkChat({
    parent: chat,
    place,
    destination,
    configuration,
    title: "Fork",
    readOnly: true,
    ...request,
  });

it.effect("forks the running session after its last finished reply", () =>
  withChat(({ forks, bindings }) =>
    Effect.gen(function* () {
      expect(yield* fork()).toEqual({
        _tag: "Forked",
        sessionId: "running-fork-1",
        integration: "pi",
        messageId: "reply-t1",
        instructions,
        from: { sessionId: "running", until: 11 },
      });
      expect(forks).toEqual([
        {
          nativeRef: "running",
          workingDirectory: "/home",
          messageId: "reply-t1",
          title: "Fork",
          destinationWorkingDirectory: "/checkout",
          sessionDirectory: "/cake/workers",
        },
      ]);
      expect(bindings.get("running-fork-1")).toMatchObject({
        ...destination,
        fork: { readOnly: true, instructions, through: "last-row" },
      });
    }),
  ),
);

it.effect("forks on the integration that the chat runs on", () =>
  withChat(
    ({ bindings }) =>
      Effect.gen(function* () {
        const forked = yield* fork({
          configuration: { ...configuration, integration: "cake.other" },
        });
        if (forked._tag !== "Forked") throw new Error(forked.reason);
        expect(bindings.get(forked.sessionId)).toMatchObject({
          integration: "cake.other",
          nativeRef: "running-fork-1",
          configuration: { integration: "cake.other", modelId: "model" },
        });
      }),
    "cake.other",
  ),
);

const otherModel: ChatConfiguration = { ...configuration, modelId: "other" };
const otherIntegration: ChatConfiguration = { ...configuration, integration: "cake.other" };
it.effect.each([
  { why: "another model", request: { configuration: otherModel }, reason: "another model" },
  { why: "another integration", request: { configuration: otherIntegration }, reason: "ran on pi" },
  { why: "no fork", capabilities: { fork: false }, reason: "cannot fork" },
  { why: "no read-only fork", capabilities: { readOnly: false }, reason: "read-only" },
])("starts from chat memory with $why", ({ request, capabilities, reason }) =>
  withChat(
    ({ forks }) =>
      Effect.gen(function* () {
        expect(yield* fork(request)).toEqual({
          _tag: "Baseline",
          reason: expect.stringContaining(reason),
        });
        expect(forks).toEqual([]);
        const baseline = yield* chatForks.forkBaseline(chat, "reply-t1");
        expect(baseline).toContain("Topic main");
        expect(baseline).toContain("answer t1");
      }),
    "pi",
    capabilities,
  ),
);

const preset = (promptFile: string) => ({
  id: "7c0a5f0e-53f1-4d1c-9d34-0a7b8d0c1e11",
  promptFile,
});
it.effect("keeps the parent's preset, but starts over for one with another prompt", () =>
  withChat(() =>
    Effect.gen(function* () {
      const memory = yield* ChatMemoryStorage;
      yield* memory.startSource(
        { ...chat, sessionId: "with-preset", integration: "pi", startedAt: 30, reason: "first" },
        { instructions, configuration: { ...configuration, preset: preset("careful.md") } },
      );
      const said = { sourceSessionId: "with-preset", subject: topicNamed("main") };
      yield* ask(chat, "t3", 31, said);
      yield* answer(chat, "t3", 32, said);
      const outcome = (request: ChatConfiguration) =>
        Effect.map(fork({ configuration: request }), ({ _tag }) => _tag);
      expect(yield* outcome(configuration)).toBe("Forked");
      expect(yield* outcome({ ...configuration, preset: preset("careful.md") })).toBe("Forked");
      expect(yield* outcome({ ...configuration, preset: preset("brief.md") })).toBe("Baseline");
    }),
  ),
);

it.effect("never forks the dialogue imported from Pi Durable", () =>
  withChat(({ forks }) =>
    Effect.gen(function* () {
      const memory = yield* ChatMemoryStorage;
      const imported = { chatId: "project-chat:imported" };
      yield* memory.startSource({
        ...imported,
        sessionId: "durable:imported",
        integration: "pi-durable",
        startedAt: 1,
        reason: "import",
      });
      const said = { sourceSessionId: "durable:imported", subject: topicNamed("old") };
      yield* ask(imported, "t1", 1, said);
      yield* answer(imported, "t1", 2, said);
      expect(yield* fork({ parent: imported })).toMatchObject({ _tag: "Baseline" });
      expect(forks).toEqual([]);
    }),
  ),
);

it.effect("gives a side chat its own address and the chat's prompt", () =>
  withChat(() =>
    Effect.gen(function* () {
      const memory = yield* ChatMemoryStorage;
      const started = yield* chatForks.startSideChat({
        chatId: chat.chatId,
        place,
        configuration,
        title: "Side chat",
      });
      const scope = { chatId: chat.chatId, sideChatId: started.sideChatId };
      expect(yield* memory.sources(scope)).toMatchObject([
        { sessionId: "running-fork-1", reason: "fork" },
      ]);
      expect(yield* memory.sourceSetup("running-fork-1")).toEqual({ instructions, configuration });
      expect(yield* memory.chosenConfiguration(scope)).toEqual(configuration);
      // The chat itself still runs on its own session.
      expect((yield* memory.sources(chat)).at(-1)?.sessionId).toBe("running");
    }),
  ),
);

it.effect("gives a side chat what was active in the context it has, and its own list", () =>
  withChat(() =>
    Effect.gen(function* () {
      const memory = yield* ChatMemoryStorage;
      const item = (text: string, addedAt: number, sourceSessionId?: string) => ({
        id: crypto.randomUUID(),
        kind: "instruction" as const,
        text,
        addedBy: "user" as const,
        addedAt,
        ...(sourceSessionId ? { sourceSessionId } : null),
      });
      yield* memory.changeEphemeralInstructions(chat, () => [
        item("Known", 5, "running"),
        item("After the reply", 15, "running"),
        item("Waits for the next message", 5),
      ]);
      const { sideChatId } = yield* chatForks.startSideChat({
        chatId: chat.chatId,
        place,
        configuration,
        title: "Side chat",
      });
      const scope = { chatId: chat.chatId, sideChatId };
      expect(yield* memory.ephemeralInstructions(scope)).toMatchObject([
        { text: "Known", sourceSessionId: "running-fork-1" },
      ]);
      yield* memory.changeEphemeralInstructions(scope, () => []);
      expect(yield* memory.ephemeralInstructions(chat)).toHaveLength(3);
    }),
  ),
);

/** The user and agent of a side chat discuss an old and a new subject, and create a to-do. */
const discussAside = Effect.gen(function* () {
  yield* ask(sideChat, "s1", 30, { subject: { _tag: "Topic", id: "topic-main" } });
  yield* answer(sideChat, "s1", 31, { subject: { _tag: "Topic", id: "topic-main" } });
  yield* ask(sideChat, "s2", 40, { subject: topicNamed("aside", "New <topic>") });
  const { id } = yield* todos.create(project, { title: "Fix the toolbar", description: "" });
  const context = { scope: sideChat, executingTurnIds: () => Effect.succeed(["s2"]) };
  yield* filing.fileWork(context, { command: "todos.create", input: {}, result: { id } });
  // Work on a to-do that existed before is no news to the main agent.
  const old = yield* todos.create(project, { title: "Older", description: "" });
  yield* filing.fileWork(context, {
    command: "sessions.create",
    input: { todoId: old.id },
    result: { ok: true, sessionId: "started", todoId: old.id },
  });
  yield* ask(sideChat, "s3", 50, { subject: topicNamed("later", "New <topic>") });
  return id;
});
const textOf = Effect.fnUntraced(function* (subjectId: string) {
  const page = yield* (yield* ChatMemoryStorage).subjectMessages({ subjectId, limit: 100 });
  return page.messages.map(({ text }) => text);
});

it.effect("merges a side chat into old and new subjects, and tells the main agent", () =>
  withChat(() =>
    Effect.gen(function* () {
      const memory = yield* ChatMemoryStorage;
      const todoId = yield* discussAside;
      expect(yield* textOf("topic-main")).not.toContain("question s1");
      expect(yield* chatForks.mergeSideChat(sideChat, "Toolbar")).toEqual({ importedMessages: 4 });
      expect(yield* textOf("topic-main")).toEqual(expect.arrayContaining(["question s1"]));
      expect(yield* textOf("topic-later")).toEqual(["question s3"]);
      const [note, ...others] = yield* memory.pendingNotes(chat.chatId);
      expect(others).toEqual([]);
      if (!note) throw new Error("Expected a note");
      const text = chatForks.chatNotesText([note]);
      expect(text).toContain("topic-main");
      expect(text).toContain("topic-later");
      expect(text).toContain(`${todoId} | "Fix the toolbar"`);
      expect(text).not.toContain("question s");
      // A title cannot end the note.
      expect(text).not.toContain("<topic>");
      expect(chatForks.chatNotePart(note)).toMatchObject({
        kind: "notice",
        title: "Merged side chat: Toolbar",
        detail: expect.stringContaining("New to-dos: Fix the toolbar"),
      });
      yield* memory.notesCarried(chat.chatId, [note.key], "t3");
      expect(yield* memory.pendingNotes(chat.chatId)).toEqual([]);
      expect(yield* memory.notes(chat.chatId)).toMatchObject([{ key: note.key, turnId: "t3" }]);
      // The merge closes the side chat, and can be retried. Neither tells the agent twice.
      yield* chatForks.closeSideChat(sideChat, "Toolbar");
      expect(yield* chatForks.mergeSideChat(sideChat, "Toolbar")).toEqual({ importedMessages: 0 });
      expect(yield* memory.notes(chat.chatId)).toHaveLength(1);
    }),
  ),
);

it.effect("closes a side chat without its dialogue, but reports its new to-dos", () =>
  withChat(() =>
    Effect.gen(function* () {
      const memory = yield* ChatMemoryStorage;
      const todoId = yield* discussAside;
      yield* chatForks.closeSideChat(sideChat, "Toolbar");
      expect(yield* textOf("topic-main")).not.toContain("question s1");
      const notes = yield* memory.pendingNotes(chat.chatId);
      const text = chatForks.chatNotesText(notes);
      expect(text).toContain(todoId);
      expect(text).not.toContain("Older");
      expect(text).not.toContain("topic-later");
      yield* chatForks.closeSideChat(sideChat, "Toolbar");
      expect(yield* memory.notes(chat.chatId)).toHaveLength(1);
    }),
  ),
);

it.effect("says nothing about a closed side chat that created no to-do", () =>
  withChat(() =>
    Effect.gen(function* () {
      yield* ask(sideChat, "s1", 30, { subject: topicNamed("aside") });
      yield* chatForks.closeSideChat(sideChat, "Toolbar");
      expect(yield* (yield* ChatMemoryStorage).notes(chat.chatId)).toEqual([]);
    }),
  ),
);
