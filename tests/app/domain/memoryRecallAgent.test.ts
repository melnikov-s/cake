import { assert, describe, expect, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import type { AgentMessageSave } from "../../../src/contracts/cake-chats/chat-memory";
import type {
  ChatMemoryControl,
  MemoryLookup,
  MemoryRecall,
  MemoryFindings,
} from "../../../src/contracts/cake-chats/chat-memory-operations";
import type {
  RunTemporaryAgent,
  TemporaryAgentTask,
} from "../../../src/contracts/pi/temporary-agent";
import type { JsonObject } from "../../../src/contracts/serialization/json-contract";
import { setMemoryRecallModel, setUtilityModel } from "../../../src/domain/application/application";
import { makeChatMemoryControl } from "../../../src/domain/cake-chats/chatMemoryControl";
import { verbatim } from "../../../src/domain/cake-chats/memoryRecallAgent";
import type { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { ChatMemoryStorage, type ChatScope } from "../../../src/services/storage/ChatMemoryStorage";
import {
  answer,
  ask,
  cakeChat,
  chat,
  otherChat,
  sideChat,
  topicNamed,
  withPermanentChats,
} from "../helpers/permanentChatFixture";

const now = Date.parse("2026-12-23T22:00:00-05:00");
const day = 86_400_000;
const never = new AbortController().signal;
const usage = { tokens: 10, costUsd: 0.001 };

type Call = (tool: string, input: JsonObject) => Promise<{ text: string; done?: boolean }>;
/** A searcher that makes these calls. */
const searcher =
  (work: (call: Call, task: TemporaryAgentTask) => Promise<unknown>): RunTemporaryAgent =>
  async (task) => {
    await work(async (name, input) => {
      const tool = task.tools.find((tool) => tool.name === name);
      if (!tool) throw new Error(`No tool ${name}`);
      return tool.execute(input, task.signal);
    }, task);
    return usage;
  };
const found = (findings: Partial<MemoryFindings> = {}): JsonObject => ({
  answer: "16 px.",
  changed: "",
  unsure: "",
  quotes: [],
  ...findings,
});

const askAs = Effect.fnUntraced(function* (
  scope: ChatScope,
  runAgent: RunTemporaryAgent,
  input: Partial<MemoryRecall> = {},
  signal = never,
  startLookup?: Parameters<typeof makeChatMemoryControl>[0]["startLookup"],
) {
  const services = yield* Effect.context<ApplicationState | ChatMemoryStorage>();
  const control: ChatMemoryControl = makeChatMemoryControl({
    scope,
    executingTurnIds: () => Effect.succeed(["now"]),
    timeZone: () => "America/New_York",
    runAgent,
    ...(startLookup ? { startLookup } : null),
    run: Effect.runPromiseWith(services),
  });
  return yield* Effect.tryPromise({
    try: () => control.recall({ question: "How large are icons?", ...input }, signal, "call"),
    catch: (error) => (error instanceof Error ? error : new Error(String(error))),
  });
});
/** The answer to a question that the chat waited for. */
const answerAs = (...input: Parameters<typeof askAs>) =>
  askAs(...input).pipe(
    Effect.map((outcome) => {
      assert("answer" in outcome);
      return outcome;
    }),
  );
const refusal = (...input: Parameters<typeof askAs>) =>
  askAs(...input).pipe(
    Effect.flip,
    Effect.map(({ message }) => message),
  );

const withMemory = <A, E>(use: Effect.Effect<A, E, ApplicationState | ChatMemoryStorage>) =>
  withPermanentChats(
    Effect.gen(function* () {
      yield* TestClock.setTime(now);
      yield* setUtilityModel({ provider: "p", modelId: "small", thinkingLevel: "off" });
      yield* ask(chat, "t1", now - 3 * day, {
        text: "Make the **icons** 24 px,\nplease.",
        subject: topicNamed("icons"),
      });
      yield* answer(chat, "t1", now - 3 * day + 1, { text: "Icons are 24 px." });
      yield* ask(chat, "t2", now - day, { text: "No, icons should be 16 px." });
      yield* ask(chat, "now", now, { text: "How large are icons?" });
      return yield* use;
    }),
  );

describe("recalling past dialogue", () => {
  it.effect("returns the answer with checked quotes, oldest first", () =>
    withMemory(
      Effect.gen(function* () {
        const tasks: TemporaryAgentTask[] = [];
        const result = yield* answerAs(
          chat,
          searcher(async (call, task) => {
            tasks.push(task);
            expect((await call("memory_search", { query: "icons" })).text).toContain("m3 user");
            const { done } = await call(
              "answer",
              found({
                changed: "First 24 px.",
                quotes: [
                  { messageId: "m3", quote: "icons should be 16 px" },
                  { messageId: "m1", quote: "Make the icons 24 px, please" },
                ],
              }),
            );
            expect(done).toBe(true);
          }),
          { context: "The user wants to change them." },
        );
        expect(result).toMatchObject({
          searched: "Cake",
          answer: "16 px.",
          changed: "First 24 px.",
          lookups: 1,
          quotes: [
            {
              id: "m1",
              role: "user",
              at: "Sun 2026-12-20 22:00",
              subject: "Topic icons",
              quote: "Make the **icons** 24 px,\nplease",
            },
            { id: "m3", role: "user", quote: "icons should be 16 px" },
          ],
        });
        expect(result).not.toHaveProperty("unsure");
        expect(tasks[0]?.selection).toMatchObject({ provider: "p", modelId: "small" });
        expect(tasks[0]?.prompt).toContain("The user wants to change them.");
        expect(tasks[0]?.tools.map(({ name }) => name).toSorted()).toEqual([
          "answer",
          "memory_discussed",
          "memory_query",
          "memory_read",
          "memory_search",
        ]);
        for (const { parameters } of tasks[0]?.tools ?? [])
          expect(JSON.stringify(parameters)).not.toContain('"project"');
      }),
    ),
  );

  it.effect("sends wrong quotes back, and leaves out those that stay wrong", () =>
    withMemory(
      Effect.gen(function* () {
        const quotes = [
          { messageId: "m3", quote: "icons should be 16 px" },
          { messageId: "m3", quote: "icons should be 32 px" },
          // Said in another message, by a message that does not exist, and in the question.
          { messageId: "m2", quote: "icons should be 16 px" },
          { messageId: "m99", quote: "16 px" },
          { messageId: "m4", quote: "How large are icons?" },
        ];
        const replies: string[] = [];
        const result = yield* answerAs(
          chat,
          searcher(async (call) => {
            for (let attempt = 0; attempt < 3; attempt++)
              replies.push((await call("answer", found({ quotes }))).text);
          }),
        );
        expect(replies).toHaveLength(3);
        expect(replies[0]).toContain('m3: "icons should be 32 px"');
        expect(replies[0]).not.toContain('m3: "icons should be 16 px"');
        expect(replies[2]).toBe("Accepted.");
        expect(result).toMatchObject({ rejected: 4, quotes: [{ id: "m3" }] });
        expect(result.quotes).toHaveLength(1);
      }),
    ),
  );

  it.effect("shows the searcher later messages that a search left out", () =>
    withMemory(
      Effect.gen(function* () {
        const texts: string[] = [];
        yield* askAs(
          chat,
          searcher(async (call) => {
            texts.push((await call("memory_search", { query: "24 px icons", limit: 1 })).text);
            texts.push((await call("memory_search", { query: "icons" })).text);
            await call("answer", found());
          }),
        );
        const [first = "", later = ""] = (texts[0] ?? "").split("Said later");
        expect(first).not.toContain("16 px");
        expect(later).toContain("No, icons should be 16 px.");
        expect(texts[1]).not.toContain("Said later");
      }),
    ),
  );
});

/** The word secret in other projects and in a side chat, and a report that Cake withheld. */
const secrets = Effect.gen(function* () {
  yield* ask(otherChat, "o1", now - day, { text: "secret bakery", subject: topicNamed("bakery") });
  yield* ask(cakeChat, "g1", now - day, { text: "secret global", subject: topicNamed("global") });
  yield* ask(sideChat, "s1", now - day, {
    text: "secret aside",
    subject: { _tag: "Topic", id: "topic-icons" },
  });
  const withheld: AgentMessageSave = {
    ...chat,
    key: "withheld",
    direction: "received",
    agent: "cake://session/worker",
    agentTitle: "Worker",
    text: "",
    missing: "withheld",
    createdAt: now - day,
    turnId: "t1",
    sourceSessionId: "session",
    ref: "cake://session/worker?message=e1",
    otherwise: topicNamed("icons"),
  };
  yield* (yield* ChatMemoryStorage).saveAgentMessages([withheld]);
});

/** What the searcher gets from every tool. m7 is the side chat's message, a1 the withheld one. */
const look = async (call: Call) => {
  const calls: [string, JsonObject][] = [
    ["memory_search", { query: "secret" }],
    ["memory_query", { sql: "SELECT text, attached FROM messages" }],
    ["memory_query", { sql: "SELECT title FROM subjects" }],
    ["memory_discussed", { from: "2026-12-01" }],
    ["memory_read", { subjectId: "topic-icons" }],
    ["memory_read", { messageId: "m7" }],
    ["memory_read", { messageId: "a1" }],
  ];
  const texts = await Promise.all(
    calls.map(([tool, input]) =>
      call(tool, input).then(
        ({ text }) => text,
        (error: Error) => error.message,
      ),
    ),
  );
  return texts.join("\n");
};

describe("what the searcher can see", () => {
  const lookAs = Effect.fnUntraced(function* (scope: ChatScope, project?: string) {
    let seen = "";
    const result = yield* answerAs(
      scope,
      searcher(async (call) => {
        seen = await look(call);
        const quotes = ["m7", "a1"].map((messageId) => ({ messageId, quote: "secret" }));
        for (let attempt = 0; attempt < 3; attempt++) await call("answer", found({ quotes }));
      }),
      project ? { project } : {},
    );
    const secretsIn = (text: string) =>
      ["bakery", "global", "aside"].filter((name) => text.includes(`secret ${name}`));
    return { seen: secretsIn(seen), quoted: result.quotes.map(({ id }) => id) };
  });

  it.effect("is what the chat that asks can see", () =>
    withMemory(
      Effect.gen(function* () {
        yield* secrets;
        expect((yield* lookAs(chat)).seen).toEqual([]);
        expect((yield* lookAs(sideChat)).seen).toEqual(["aside"]);
        expect((yield* lookAs(chat, "Bakery")).seen).toEqual(["bakery"]);
        expect(yield* refusal(cakeChat, searcher(look))).toContain("Which project?");
      }),
    ),
  );

  it.effect("limits quotes too: none from a side chat or a withheld message", () =>
    withMemory(
      Effect.gen(function* () {
        yield* secrets;
        expect((yield* lookAs(chat)).quoted).toEqual([]);
        expect((yield* lookAs(sideChat)).quoted).toEqual(["m7"]);
      }),
    ),
  );
});

describe("limits of a question", () => {
  it.effect("tells the searcher to answer after 16 lookups", () =>
    withMemory(
      Effect.gen(function* () {
        const texts: string[] = [];
        const result = yield* answerAs(
          chat,
          searcher(async (call) => {
            for (let lookup = 0; lookup < 18; lookup++)
              texts.push((await call("memory_read", { messageId: "m1" })).text);
            await call("answer", found());
          }),
        );
        expect(texts[15]).toContain("24 px");
        expect(texts.slice(16)).toEqual([
          expect.stringContaining("Call answer now"),
          expect.stringContaining("Call answer now"),
        ]);
        expect(result.lookups).toBe(16);
      }),
    ),
  );

  it.effect("stops after two minutes, and stops the searcher", () =>
    withMemory(
      Effect.gen(function* () {
        const signals: AbortSignal[] = [];
        const started = Promise.withResolvers<void>();
        const asking = yield* refusal(chat, ({ signal }) => {
          signals.push(signal);
          started.resolve();
          return new Promise(() => {});
        }).pipe(Effect.forkChild);
        yield* Effect.promise(() => started.promise);
        yield* TestClock.adjust("2 minutes");
        expect(yield* Fiber.join(asking)).toContain("no answer in 120 seconds");
        expect(signals[0]?.aborted).toBe(true);
      }),
    ),
  );

  it.effect("stops the searcher when the call is cancelled", () =>
    withMemory(
      Effect.gen(function* () {
        const cancel = new AbortController();
        const signals: AbortSignal[] = [];
        yield* refusal(
          chat,
          ({ signal }) => {
            signals.push(signal);
            cancel.abort();
            return new Promise(() => {});
          },
          {},
          cancel.signal,
        );
        expect(signals[0]?.aborted).toBe(true);
      }),
    ),
  );
});

describe("a question that cannot be answered", () => {
  it.effect("says why, and what to do instead", () =>
    withMemory(
      Effect.gen(function* () {
        const failures = {
          "The searcher ended without an answer": searcher(async () => {}),
          "The searcher failed: rate limit": async () => ({ ...usage, error: "rate limit" }),
          "The searcher failed: the utility model p/small has no sign-in": () =>
            Promise.reject(new Error("the utility model p/small has no sign-in")),
        };
        for (const [message, runAgent] of Object.entries(failures)) {
          const text = yield* refusal(chat, runAgent);
          expect(text).toContain(message);
          expect(text).toContain("Use memory.search instead.");
        }
        yield* setUtilityModel(undefined);
        expect(
          yield* refusal(chat, () => Promise.reject(new Error("Started without a model"))),
        ).toContain("No memory recall or utility model is set");
      }),
    ),
  );
});

describe("the model that looks things up", () => {
  const model = { provider: "p", modelId: "recall", thinkingLevel: "low" } as const;
  it.effect("is the utility model until the user chooses one", () =>
    withMemory(
      Effect.gen(function* () {
        const used: string[] = [];
        const look = searcher(async (call, task) => {
          used.push(task.selection.modelId);
          await call("answer", found());
        });
        yield* askAs(chat, look);
        yield* setMemoryRecallModel(model);
        yield* askAs(chat, look);
        yield* setMemoryRecallModel(undefined);
        yield* askAs(chat, look);
        expect(used).toEqual(["small", "recall", "small"]);
      }),
    ),
  );

  it.effect("gets a background question at once, with the turns that asked it", () =>
    withMemory(
      Effect.gen(function* () {
        const started: { lookup: MemoryLookup; modelId: string; toolCallId: string }[] = [];
        const start = async (
          lookup: MemoryLookup,
          { modelId }: { readonly modelId: string },
          _signal: AbortSignal,
          toolCallId: string,
        ) => {
          started.push({ lookup, modelId, toolCallId });
          return { status: "started", handleId: "handle" } as const;
        };
        const idle: RunTemporaryAgent = () => Promise.reject(new Error("Searched before it began"));
        const input = { background: true, context: "Toolbar" };
        expect(yield* askAs(chat, idle, input, never, start)).toEqual({
          status: "started",
          handleId: "handle",
        });
        expect(started).toEqual([
          {
            lookup: {
              question: { question: "How large are icons?", context: "Toolbar" },
              turnIds: ["now"],
            },
            modelId: "small",
            toolCallId: "call",
          },
        ]);
        // Without a model the call fails now, not later.
        yield* setUtilityModel(undefined);
        expect(yield* refusal(chat, idle, input, never, start)).toContain("model is set");
        expect(started).toHaveLength(1);
      }),
    ),
  );
});

it.effect("saves nothing", () =>
  withMemory(
    Effect.gen(function* () {
      const records = Effect.gen(function* () {
        const memory = yield* ChatMemoryStorage;
        return yield* memory.subjectRecords({ subjectId: "topic-icons", limit: 50 });
      });
      const before = yield* records;
      yield* askAs(
        chat,
        searcher(async (call) => {
          await call("memory_search", { query: "icons" });
          await call("answer", found());
        }),
      );
      expect(yield* records).toEqual(before);
    }),
  ),
);

describe("verbatim", () => {
  const text = "I said: “don’t” move the **big** icon — it’s 16\npx wide.";
  it("finds a quote in spite of spacing, emphasis and typographic marks, as the message has it", () => {
    expect(verbatim(text, "\"don't\" move the big icon - it's 16 px")).toBe(
      "“don’t” move the **big** icon — it’s 16\npx",
    );
  });
  it.each(["the icon", "move the small icon", "Move the big icon", "he big icon", "16 p", " * "])(
    "refuses %j",
    (quote) => {
      expect(verbatim(text, quote)).toBeUndefined();
    },
  );
  it("finds a whole word after the same letters inside another one", () => {
    expect(verbatim("Unset it, then set it.", "set it.")).toBe("set it.");
  });
});
