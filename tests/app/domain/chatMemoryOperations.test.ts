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
import { ChatMemoryStorage } from "../../../src/services/storage/ChatMemoryStorage";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import {
  answer,
  ask,
  chat,
  project,
  topicNamed,
  withPermanentChats,
} from "../helpers/permanentChatFixture";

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
      skills: async () => [],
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

/** The current message is turn t1, filed under topic-start with a saved reply. */
const withAgent = <A, E>(
  agent: (options: CakeOperationOptions) => Invoke,
  use: (
    invoke: (command: string, input: JsonObject) => Effect.Effect<JsonValue, Error>,
    created: JsonObject[],
  ) => Effect.Effect<A, E, ApplicationState | ChatMemoryStorage>,
  spoken = false,
) =>
  withPermanentChats(
    Effect.gen(function* () {
      yield* ask(chat, "t0", 5, { text: "toolbar history", subject: topicNamed("old") });
      yield* ask(chat, "t1", 10, { subject: topicNamed("start") });
      yield* answer(chat, "t1", 11);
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
            return sessionReceipt(name, given.text);
          },
        },
        snapshotPromptFiles: async (text, files) => `${text}\n[${files.join()}] Icons are 16 px.`,
        chatMemory: {
          ...makeChatMemoryControl({
            scope: chat,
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
        // Here the control is a stand-in, so nothing links the session to the to-do.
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
        expect(yield* invoke("memory.ask", { question: "Did we discuss icons?" })).toMatchObject({
          answer: "Yes.",
          quotes: [],
        });
        expect(
          yield* invoke("memory.rename-topic", { topicId: "topic-old", title: "History" }),
        ).toMatchObject({ title: "History" });
        expect(yield* invoke("todos.promote-topic", { title: "Fix spacing" })).toMatchObject({
          messages: 2,
        });
      }),
    ),
  );

  it.effect("files the message under the to-do it creates, and starts work on that one", () =>
    withAgent(agent, (invoke, created) =>
      Effect.gen(function* () {
        const receipt = yield* invoke("todos.create", { title: "Fix toolbar", description: "" });
        const { id } = yield* Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }))(
          receipt,
        );
        expect(yield* said(id)).toEqual(["question t1", "answer t1"]);
        yield* invoke("sessions.create", {
          workspacePath: project,
          name: "Toolbar",
          initialPrompt: "Fix it",
        });
        expect(created).toEqual([expect.objectContaining({ todoId: id })]);
        expect(yield* said(id)).toEqual(["question t1", "answer t1"]);
      }),
    ),
  );

  it.effect.each([true, false])("work started by a spoken message (%s) reports back", (spoken) =>
    withAgent(
      agent,
      (invoke, created) =>
        Effect.gen(function* () {
          const work = { workspacePath: project, name: "Toolbar", initialPrompt: "Fix it" };
          yield* invoke("sessions.create", work);
          yield* invoke("sessions.create", { ...work, resultDelivery: "notification" });
          expect(created.map(({ resultDelivery }) => resultDelivery)).toEqual([
            spoken ? "reply" : undefined,
            "notification",
          ]);
        }),
      spoken,
    ),
  );
});
