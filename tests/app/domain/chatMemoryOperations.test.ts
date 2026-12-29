import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import type { CakeOperationOptions } from "../../../src/contracts/agent/cake-operation-options";
import { cakeChatControlTools } from "../../../src/contracts/application/window-control-definitions";
import type { ProjectTodoControl } from "../../../src/contracts/projects/project-todos";
import type { JsonObject, JsonValue } from "../../../src/contracts/serialization/json-contract";
import { setUtilityModel } from "../../../src/domain/application/application";
import { makeChatMemoryControl } from "../../../src/domain/cake-chats/chatMemoryControl";
import * as todos from "../../../src/domain/projects/projectTodos";
import { coordinatorCakeOperations } from "../../../src/layers/AgentOperations";
import { createIntegrationTools } from "../../../src/layers/IntegrationTools";
import { CakeOperationRegistry } from "../../../src/services/agent/runtime/cake-operation-registry";
import type { CakeSessionRuntimes } from "../../../src/services/integrations/CakeSessionRuntimes";
import type { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ChatMemoryStorage, type ChatScope } from "../../../src/services/storage/ChatMemoryStorage";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import {
  answer,
  ask,
  cakeChat,
  chat,
  otherProject,
  project,
  topicNamed,
  withPermanentChats,
} from "../helpers/permanentChatFixture";
import { shortId } from "../../../src/contracts/project-sessions/session-reference";
import { unusedTemplate } from "../helpers/unusedTemplate";

const signal = new AbortController().signal;
const model = { provider: "p", modelId: "m", thinkingLevel: "off", fastMode: false } as const;
const unused = async (): Promise<never> => {
  throw new Error("Not used here");
};
const RegistryResult = Schema.Struct({ result: Schema.Json });
type Invoke = (command: string, input: JsonObject) => Promise<JsonValue>;

/** How each kind of agent reaches the same operations. */
const agents: Record<string, (options: CakeOperationOptions) => Invoke> = {
  Pi: (options) => {
    const registry = new CakeOperationRegistry(
      coordinatorCakeOperations(options)({
        sessionId: chat.chatId,
        resolveModel: () => model,
        setModel: unused,
        info: unused,
        usage: unused,
        contextStatus: unused,
        resolveWidgetTemplate: unusedTemplate,
      }),
    );
    return async (command, input) =>
      (
        await registry.invoke(
          { command, input },
          {
            runtime: { sessionId: chat.chatId, assistantEntryId: "entry-1" },
            toolCallId: "call",
            signal,
          },
        )
      ).json;
  },
  "another integration": (options) => {
    const { tools } = createIntegrationTools({
      options: { ...options, sessionId: chat.chatId, resolveModelSelection: () => model },
      lifetime: signal,
      selectionNow: () => undefined,
      session: () => undefined,
      templateSkills: async () => [],
      execute: unused,
    });
    const cake = tools.find(({ name }) => name === "cake");
    if (!cake) throw new Error("The cake tool is missing");
    return async (command, input) =>
      Schema.decodeUnknownSync(Schema.Json)(await cake.execute({ command, input }, signal));
  },
};

const sessionReceipt = (command: string, text: JsonValue | undefined): JsonValue => {
  if (command !== "sessions.send") return { sessionId: "worker" };
  if (text === "Refused") return { ok: false, command, error: "No such session" };
  return {
    ok: true,
    command,
    target: { sessionId: "worker" },
    targetTitle: "Toolbar worker",
    messageId: "sent-1",
  };
};

const Created = Schema.Struct({
  workspacePath: Schema.String,
  name: Schema.String,
  todoId: Schema.optionalKey(Schema.String),
});
/** Tracks the started session as Cake does. */
const track = Effect.fnUntraced(function* (given: JsonObject) {
  const { workspacePath, name, todoId } = yield* Schema.decodeUnknownEffect(Created)(given);
  if (!todoId) return yield* todos.ensureSession(workspacePath, "worker", name, "");
  const list = yield* todos.existingTaskScope(workspacePath, todoId);
  yield* todos.attachExisting(list, todoId, {
    kind: "session",
    sessionId: "worker",
    title: name,
  });
});

/** The current message is turn t1, filed under topic-start with a saved reply. */
const withAgent = <A, E>(
  agent: (options: CakeOperationOptions) => Invoke,
  use: (
    invoke: (command: string, input: JsonObject) => Effect.Effect<JsonValue, Error>,
    created: JsonObject[],
  ) => Effect.Effect<A, E, ApplicationState | ChatMemoryStorage>,
  { spoken = false, scope = chat }: { spoken?: boolean; scope?: ChatScope } = {},
) =>
  withPermanentChats(
    Effect.gen(function* () {
      yield* ask(scope, "t0", 5, { text: "toolbar history", subject: topicNamed("old") });
      yield* ask(scope, "t1", 10, { subject: topicNamed("start") });
      yield* answer(scope, "t1", 11);
      const services = yield* Effect.context<
        ApplicationState | CakeSessionRuntimes | ChatMemoryStorage
      >();
      const run = Effect.runPromiseWith(services);
      const created: JsonObject[] = [];
      const projectTodos: ProjectTodoControl = {
        select: unused,
        list: unused,
        read: unused,
        update: unused,
        updateMany: unused,
        create: (input) => run(todos.create(project, input)),
      };
      const invoke = agent({
        cwd: project,
        projectTodos,
        globalControl: {
          tools: cakeChatControlTools(),
          async invoke({ name, arguments: input }) {
            const given = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))(
              input,
            );
            created.push(given);
            if (name === "sessions.create") await run(track(given));
            return sessionReceipt(name, given.text);
          },
        },
        snapshotPromptFiles: async (text, files) => `${text}\n[${files.join()}] Icons are 16 px.`,
        chatMemory: {
          ...makeChatMemoryControl({
            scope,
            executingTurnIds: () => Effect.succeed(["t1"]),
            timeZone: () => "America/New_York",
            runAgent: async ({ tools }) => {
              const findings = { answer: "Yes.", quotes: [], changed: "", unsure: "" };
              await tools.find(({ name }) => name === "answer")?.execute(findings, signal);
              return { tokens: 0, costUsd: 0 };
            },
            run,
          }),
          voiceTurn: () => spoken,
        },
      });
      return yield* use(
        (command, input) =>
          Effect.tryPromise({
            try: async () => {
              const json = await invoke(command, input);
              const wrapped = Schema.is(RegistryResult)(json);
              return wrapped ? json.result : json;
            },
            catch: (error) => (error instanceof Error ? error : new Error(String(error))),
          }),
        created,
      );
    }),
  ).pipe(Effect.provide(fakeCakeSessionRuntimes()));

const said = Effect.fnUntraced(function* (subjectId: string) {
  const page = yield* (yield* ChatMemoryStorage).subjectMessages({ subjectId, limit: 10 });
  return page.messages.map(({ text }) => text);
});

const sentRecords = Effect.fnUntraced(function* (subjectId: string) {
  const page = yield* (yield* ChatMemoryStorage).subjectRecords({ subjectId, limit: 10 });
  return page.records.flatMap(({ _tag, message }) => (_tag === "Agent" ? [message] : []));
});

describe.each(Object.entries(agents))("memory operations for %s", (name, agent) => {
  it.effect("remembers the assignment and the correction it sends, as the worker gets them", () =>
    withAgent(agent, (invoke, created) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(20);
        const { id } = yield* todos.create(project, { title: "Fix toolbar", description: "" });
        yield* invoke("sessions.create", {
          workspacePath: project,
          name: "Toolbar worker",
          initialPrompt: "Fix the spacing.",
          promptFiles: ["notes.md"],
          todoId: id,
        });
        yield* invoke("sessions.send", { sessionId: "worker", text: "Use 8 px instead." });
        yield* invoke("sessions.send", { sessionId: "worker", text: "Refused" });
        expect(created[0]).toMatchObject({
          initialPrompt: "Fix the spacing.\n[notes.md] Icons are 16 px.",
        });
        expect(created[0]).not.toHaveProperty("promptFiles");
        // Only Pi tells which message made the call.
        const ref =
          name === "Pi"
            ? `cake://session/${encodeURIComponent(chat.chatId)}?message=entry-1`
            : "cake://session/worker";
        const to = { direction: "sent", agent: "cake://session/worker", turnId: "t1", ref };
        expect(yield* sentRecords(id)).toMatchObject([
          { ...to, text: "Fix the spacing.\n[notes.md] Icons are 16 px." },
          { ...to, agentTitle: "Toolbar worker", text: "Use 8 px instead." },
        ]);
        expect(yield* invoke("memory.read", { subjectId: id })).toMatchObject({
          messages: [
            { role: "user", text: "question t1" },
            { role: "assistant" },
            { role: "agent", to: { link: "cake://session/worker" } },
            { role: "agent", to: { title: "Toolbar worker" }, text: "Use 8 px instead." },
          ],
        });
      }),
    ),
  );

  it.effect("files, finds and reads", () =>
    withAgent(agent, (invoke) =>
      Effect.gen(function* () {
        expect(
          yield* invoke("memory.set-subject", { newTopic: "Toolbar icon spacing" }),
        ).toMatchObject({ title: "Toolbar icon spacing" });
        expect(yield* said("topic-start")).toEqual([]);
        expect(yield* invoke("memory.search", { query: "toolbar" })).toMatchObject({
          subjects: [{ id: "topic-old", matches: [{ role: "user", excerpt: "toolbar history" }] }],
        });
        expect(
          yield* invoke("memory.query", { sql: "SELECT text, role FROM messages ORDER BY rowid" }),
        ).toMatchObject({ columns: ["text", "role"], rows: [["toolbar history", "user"]] });
        expect(yield* invoke("memory.discussed", { to: "today" })).toMatchObject({
          subjects: [{ title: "Toolbar icon spacing" }, { title: "Topic old" }],
        });
        expect(yield* invoke("memory.read", { subjectId: "topic-old" })).toMatchObject({
          messages: [{ text: "toolbar history" }],
        });
        yield* setUtilityModel({ provider: "p", modelId: "m", thinkingLevel: "off" });
        expect(yield* invoke("memory.recall", { question: "Did we discuss icons?" })).toMatchObject(
          {
            answer: "Yes.",
            quotes: [],
          },
        );
        expect(
          yield* invoke("memory.rename-topic", { topicId: "topic-old", title: "History" }),
        ).toMatchObject({ title: "History" });
        expect(yield* invoke("todos.promote-topic", { title: "Fix spacing" })).toMatchObject({
          messages: 2,
        });
      }),
    ),
  );

  it.effect("files the message under the to-do it creates", () =>
    withAgent(agent, (invoke) =>
      Effect.gen(function* () {
        const receipt = yield* invoke("todos.create", { title: "Fix toolbar", description: "" });
        const { id } = yield* Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }))(
          receipt,
        );
        expect(yield* said(id)).toEqual(["question t1", "answer t1"]);
      }),
    ),
  );

  describe("with a to-do as the current subject", () => {
    const work = { workspacePath: project, name: "Show more button", initialPrompt: "Fix it" };
    const passkeys = Effect.fnUntraced(function* (scope: ChatScope = chat) {
      const { id } = yield* todos.create(project, { title: "Passkeys", description: "" });
      const memory = yield* ChatMemoryStorage;
      yield* memory.file(scope, ["t1"], { _tag: "Todo", id, chatId: chat.chatId });
      return id;
    });
    const linked = Effect.fnUntraced(function* (list: string, id: string) {
      return (yield* todos.read(list, id)).associations.length;
    });

    it.effect("new work gets a to-do of its own, with the message", () =>
      withAgent(agent, (invoke) =>
        Effect.gen(function* () {
          const current = yield* passkeys();
          const result = yield* invoke("sessions.create", { ...work, newTodo: true });
          const own = yield* todos.ofSession("worker");
          if (!own) throw new Error("Expected a to-do");
          expect(own.id).not.toBe(current);
          expect(result).toMatchObject({
            todo: { id: own.id, title: "Show more button", isNew: true },
          });
          expect(yield* said(own.id)).toEqual(["question t1", "answer t1"]);
          expect(yield* said(current)).toEqual([]);
          expect(yield* linked(project, current)).toBe(0);
        }),
      ),
    );

    it.effect("asks which one is meant before it starts anything", () =>
      withAgent(agent, (invoke, created) =>
        Effect.gen(function* () {
          const current = yield* passkeys();
          const { message } = yield* Effect.flip(invoke("sessions.create", work));
          expect(message).toContain(
            `todoId: "${shortId(current)}" for the current one, "Passkeys"`,
          );
          expect(message).toContain("newTodo: true");
          const both = { ...work, todoId: current, newTodo: true };
          expect((yield* Effect.flip(invoke("sessions.create", both))).message).toContain(
            "not both",
          );
          expect(created).toEqual([]);
          expect(yield* said(current)).toEqual(["question t1", "answer t1"]);
        }),
      ),
    );

    it.effect("work for the current or another named to-do joins it, with the message", () =>
      withAgent(agent, (invoke) =>
        Effect.gen(function* () {
          const current = yield* passkeys();
          expect(yield* invoke("sessions.create", { ...work, todoId: current })).toMatchObject({
            todo: { id: current, title: "Passkeys", isNew: false },
          });
          expect(yield* said(current)).toEqual(["question t1", "answer t1"]);
          expect(yield* linked(project, current)).toBe(1);
          const other = yield* todos.create(project, { title: "Session list", description: "" });
          // Investigations follow the same rule once they name a to-do.
          expect(
            yield* invoke("sessions.fork", {
              ...work,
              worktreeName: "show-more",
              todoId: other.id,
            }),
          ).toMatchObject({ todo: { id: other.id, title: "Session list", isNew: false } });
          expect(yield* said(other.id)).toEqual(["question t1", "answer t1"]);
          expect(yield* said(current)).toEqual([]);
        }),
      ),
    );

    it.effect("an investigation that names none has none, and the message stays", () =>
      withAgent(agent, (invoke) =>
        Effect.gen(function* () {
          const current = yield* passkeys();
          expect(
            yield* invoke("sessions.fork", { ...work, worktreeName: "show-more" }),
          ).toMatchObject({ todo: null });
          expect(yield* said(current)).toEqual(["question t1", "answer t1"]);
        }),
      ),
    );

    it.effect("a session makes a new to-do if the current one is done", () =>
      withAgent(agent, (invoke) =>
        Effect.gen(function* () {
          const current = yield* passkeys();
          yield* todos.update(project, { id: current, expectedRevision: 0, state: "done" });
          expect(yield* invoke("sessions.create", work)).toMatchObject({
            todo: { title: "Show more button", isNew: true },
          });
          expect(yield* said(current)).toEqual([]);
          expect((yield* todos.read(project, current)).state).toBe("done");
        }),
      ),
    );

    it.effect("a session in another project makes a new to-do there", () =>
      withAgent(
        agent,
        (invoke) =>
          Effect.gen(function* () {
            const current = yield* passkeys(cakeChat);
            const result = yield* invoke("sessions.create", {
              ...work,
              workspacePath: otherProject,
            });
            const [own] = (yield* todos.list(otherProject)).items;
            if (!own) throw new Error("Expected a to-do");
            expect(result).toMatchObject({
              todo: { id: own.id, title: "Show more button", isNew: true },
            });
            expect(yield* said(own.id)).toEqual(["question t1", "answer t1"]);
            expect(yield* linked(project, current)).toBe(0);
          }),
        { scope: cakeChat },
      ),
    );
  });

  it.effect("a session makes a new to-do if the current subject is a topic", () =>
    withAgent(agent, (invoke) =>
      Effect.gen(function* () {
        const result = yield* invoke("sessions.create", {
          workspacePath: project,
          name: "Toolbar",
          initialPrompt: "Fix it",
        });
        const own = yield* todos.ofSession("worker");
        if (!own) throw new Error("Expected a to-do");
        expect(result).toMatchObject({ todo: { id: own.id, title: "Toolbar", isNew: true } });
        expect(yield* said(own.id)).toEqual(["question t1", "answer t1"]);
        expect(yield* said("topic-start")).toEqual([]);
      }),
    ),
  );

  it.effect.each([true, false])("work started by a spoken message (%s) reports back", (spoken) =>
    withAgent(
      agent,
      (invoke, created) =>
        Effect.gen(function* () {
          const work = {
            workspacePath: project,
            name: "Toolbar",
            initialPrompt: "Fix it",
            newTodo: true,
          };
          yield* invoke("sessions.create", work);
          yield* invoke("sessions.create", { ...work, resultDelivery: "notification" });
          expect(created.map(({ resultDelivery }) => resultDelivery)).toEqual([
            spoken ? "reply" : undefined,
            "notification",
          ]);
        }),
      { spoken },
    ),
  );
});
