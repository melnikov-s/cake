import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { MemorySource } from "../../../src/contracts/cake-chats/chat-memory-operations";
import { messageReference } from "../../../src/contracts/conversations/message-reference";
import { source, type SourceContext } from "../../../src/domain/cake-chats/chatMemorySources";
import { page as transcriptPage } from "../../../src/domain/cake-chats/chatTranscript";
import { claudeHistory } from "../../../src/services/integrations/builtin/claude/history";
import { sessionNotes } from "../../../src/services/integrations/builtin/claude/store";
import { CakeSessionRuntimes } from "../../../src/services/integrations/CakeSessionRuntimes";
import { makeIntegrationHistory } from "../../../src/services/integrations/history";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../src/services/integrations/IntegrationRegistry";
import { makeCakeSessionRuntimesLive } from "../../../src/services/pi/CakeSessionRuntimes";
import { makePiHistory } from "../../../src/services/pi/integration-history";
import { cakeWorkspaceSessionDirectory } from "../../../src/services/pi/runtime/session-discovery";
import { ChatMemoryStorage, type ChatScope } from "../../../src/services/storage/ChatMemoryStorage";
import { SessionBindingStorage } from "../../../src/services/storage/SessionBindingStorage";
import { makeIntegrationStorageLive } from "../helpers/integrationStorage";
import {
  answer,
  ask,
  chat,
  project,
  sideChat,
  topicNamed,
  withPermanentChats,
} from "../helpers/permanentChatFixture";
import { makeRuntimeRecoveryStorageTestLayer } from "../helpers/piRuntimeFixture";

const noOpen = async () => {
  throw new Error("Reading a source must not open it");
};
const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const refOf = (messageId: string, { chatId }: ChatScope = chat) =>
  messageReference(chatId, messageId);

interface Computer {
  readonly root: string;
  readonly sessionDirectory: string;
  readonly read: (input: MemorySource, scope?: ChatScope) => ReturnType<typeof source>;
}

/** The real history readers of Pi and Claude, over files in a temporary directory. */
const onComputer = <A, E, R>(use: (computer: Computer) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const sessionDirectory = join(root, "sessions");
    const native = makeCakeSessionRuntimesLive(noOpen).pipe(
      Layer.provide(makeRuntimeRecoveryStorageTestLayer()),
    );
    const registry = Layer.effect(
      IntegrationRegistry,
      Effect.gen(function* () {
        const integrations = makeIntegrationRegistry({
          id: "pi",
          name: "Pi",
          open: noOpen,
          history: makePiHistory(yield* CakeSessionRuntimes, sessionDirectory),
        });
        yield* integrations.register({
          id: "claude",
          name: "Claude",
          open: noOpen,
          history: claudeHistory({ CLAUDE_CONFIG_DIR: join(root, "claude") }, () => root),
        });
        return integrations;
      }),
    ).pipe(Layer.provideMerge(native));
    return yield* Effect.gen(function* () {
      const sessions = yield* makeIntegrationHistory(yield* CakeSessionRuntimes);
      const context = (scope: ChatScope): SourceContext => ({
        scope,
        executingTurnIds: () => Effect.succeed([]),
        timeZone: "America/New_York",
        sourceLocation: () => Effect.succeed({ workingDirectory: project, sessionDirectory }),
      });
      return yield* withPermanentChats(
        use({
          root,
          sessionDirectory,
          read: (input, scope = chat) => source(context(scope), input),
        }),
      ).pipe(Effect.provideService(CakeSessionRuntimes, sessions));
    }).pipe(Effect.provide(Layer.merge(registry, makeIntegrationStorageLive(root))));
  }).pipe(Effect.provide(platform), Effect.scoped);

const usage = {
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 2,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
type PiContent = Extract<
  Parameters<SessionManager["appendMessage"]>[0],
  { role: "assistant" }
>["content"];

/** A Pi session with one plain turn and one that ran a tool. */
const piSession = Effect.fnUntraced(function* (sessionDirectory: string) {
  const manager = SessionManager.create(
    project,
    cakeWorkspaceSessionDirectory(project, sessionDirectory),
  );
  const says = (content: PiContent, stopReason: "stop" | "toolUse" = "stop") =>
    manager.appendMessage({
      role: "assistant",
      content,
      api: "openai-responses",
      provider: "openai",
      model: "gpt",
      usage,
      stopReason,
      timestamp: 2,
    });
  manager.appendMessage({ role: "user", content: "Hello", timestamp: 1 });
  says([{ type: "text", text: "Hi" }]);
  const question = manager.appendMessage({ role: "user", content: "Why red?", timestamp: 3 });
  says(
    [
      { type: "thinking", thinking: "Look at the theme first" },
      { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "cat theme.css" } },
    ],
    "toolUse",
  );
  manager.appendMessage({
    role: "toolResult",
    toolCallId: "call-1",
    toolName: "bash",
    content: [{ type: "text", text: `color: red;${"x".repeat(30_000)}` }],
    isError: false,
    timestamp: 4,
  });
  const reply = says([{ type: "text", text: "The theme says so" }]);
  const sessionId = manager.getSessionId();
  yield* (yield* ChatMemoryStorage).startSource({
    ...chat,
    sessionId,
    integration: "pi",
    startedAt: 1,
    reason: "first",
  });
  yield* ask(chat, "t2", 3, {
    text: "Why red?",
    sourceSessionId: sessionId,
    messageId: question,
    subject: topicNamed("red"),
  });
  yield* answer(chat, "t2", 5, {
    text: "The theme says so",
    sourceSessionId: sessionId,
    messageId: reply,
  });
  return { sessionId, file: manager.getSessionFile() ?? "", question, reply };
});

const claudeId = "7dd3f172-03b7-4500-8548-4a83255c9e10";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** A Claude session whose first turn ran a tool, followed by any number of plain turns. */
const claudeSession = Effect.fnUntraced(function* (
  { root, sessionDirectory }: Computer,
  laterTurns = 0,
) {
  const messages: { type: "user" | "assistant"; content: unknown }[] = [
    { type: "user", content: "Why blue?" },
    { type: "assistant", content: [{ type: "thinking", thinking: "Check the palette" }] },
    {
      type: "assistant",
      content: [{ type: "tool_use", id: "tool-1", name: "Bash", input: { command: "cat blue" } }],
    },
    {
      type: "user",
      content: [{ type: "tool_result", tool_use_id: "tool-1", content: "color: blue" }],
    },
    { type: "assistant", content: [{ type: "text", text: "The palette says so" }] },
  ];
  for (let turn = 1; turn <= laterTurns; turn++)
    messages.push(
      { type: "user", content: `Later question ${turn}` },
      { type: "assistant", content: [{ type: "text", text: `Later answer ${turn}` }] },
    );
  const lines = messages.map(({ type, content }, index) =>
    JSON.stringify({
      type,
      uuid: uuid(index + 1),
      parentUuid: index ? uuid(index) : null,
      sessionId: claudeId,
      timestamp: "2026-12-24T00:00:00.000Z",
      message: {
        role: type,
        ...(type === "assistant" ? { id: `message-${index}`, model: "claude-opus-5-6" } : null),
        content,
      },
    }),
  );
  const directory = join(root, "claude/projects/-work-cake");
  const file = join(directory, `${claudeId}.jsonl`);
  yield* Effect.promise(async () => {
    await mkdir(directory, { recursive: true });
    await writeFile(file, `${lines.join("\n")}\n`);
  });
  yield* (yield* SessionBindingStorage).bind({
    sessionId: claudeId,
    integration: "claude",
    nativeRef: claudeId,
    workingDirectory: project,
    sessionDirectory,
    createdAt: 1,
  });
  yield* (yield* ChatMemoryStorage).startSource({
    ...chat,
    sessionId: claudeId,
    integration: "claude",
    startedAt: 1,
    reason: "model-changed",
  });
  yield* ask(chat, "c1", 10, {
    text: "Why blue?",
    sourceSessionId: claudeId,
    messageId: uuid(1),
    subject: topicNamed("blue"),
  });
  yield* answer(chat, "c1", 11, {
    text: "The palette says so",
    sourceSessionId: claudeId,
    messageId: uuid(5),
  });
  return file;
});

describe("reading the session behind a message", () => {
  it.effect("shows Pi's reasoning and tool calls, starting at the message's turn", () =>
    onComputer(({ sessionDirectory, read }) =>
      Effect.gen(function* () {
        const { sessionId, reply } = yield* piSession(sessionDirectory);
        const page = yield* read({ ref: refOf(reply) });
        expect(page).toMatchObject({ sessionId, integration: "pi", from: "session" });
        expect(page).not.toHaveProperty("note");
        expect(page.items.map(({ kind }) => kind)).toEqual([
          "user",
          "reasoning",
          "tool",
          "assistant",
        ]);
        const [question, reasoning, tool] = page.items;
        expect(question?.text).toBe("Why red?");
        expect(reasoning?.text).toBe("Look at the theme first");
        expect(tool).toMatchObject({ tool: "bash", state: "success" });
        expect(tool?.text).toContain("cat theme.css");
        expect(tool?.text).toContain("color: red;");

        // The page leads back to the turn before it, and its long output can be read in full.
        const earlier = yield* read({ sessionId, before: page.before ?? "" });
        expect(earlier.items.map(({ text }) => text)).toEqual(["Hello", "Hi"]);
        const whole: string[] = [];
        let offset: number | undefined = 0;
        while (offset !== undefined) {
          const part: Effect.Success<ReturnType<typeof read>> = yield* read({
            sessionId,
            itemId: tool?.id ?? "",
            offset,
          });
          whole.push(part.items[0]?.text ?? "");
          offset = part.nextOffset;
        }
        expect(whole.length).toBeGreaterThan(1);
        expect(whole.join("")).toHaveLength(tool?.totalChars ?? 0);
        expect(whole.join("")).toContain("x".repeat(30_000));
      }),
    ),
  );

  it.effect("shows Claude's reasoning and tool calls, however long ago they were", () =>
    onComputer((computer) =>
      Effect.gen(function* () {
        yield* claudeSession(computer, 400);
        const page = yield* computer.read({ ref: refOf(uuid(5)), limit: 4 });
        expect(page).toMatchObject({ sessionId: claudeId, integration: "claude", from: "session" });
        expect(page.items.map(({ kind }) => kind)).toEqual([
          "user",
          "reasoning",
          "tool",
          "assistant",
        ]);
        expect(page.items[2]).toMatchObject({ tool: "bash", state: "success" });
        expect(page.items[2]?.text).toContain("cat blue");
        expect(page.items[2]?.text).toContain("color: blue");
        expect(page.before).toBeUndefined();
        const next = yield* computer.read({
          sessionId: claudeId,
          after: page.after ?? "",
          limit: 2,
        });
        expect(next.items.map(({ text }) => text)).toEqual(["Later question 1", "Later answer 1"]);
        const latest = yield* computer.read({ sessionId: claudeId, limit: 1 });
        expect(latest.items.map(({ text }) => text)).toEqual(["Later answer 400"]);
      }),
    ),
  );

  it.effect("falls back to the saved dialogue when the session was deleted", () =>
    onComputer((computer) =>
      Effect.gen(function* () {
        const pi = yield* piSession(computer.sessionDirectory);
        const claude = yield* claudeSession(computer);
        yield* Effect.promise(() => Promise.all([rm(pi.file), rm(claude)]));
        for (const [ref, dialogue] of [
          [refOf(pi.reply), ["Why red?", "The theme says so"]],
          [refOf(uuid(5)), ["Why blue?", "The palette says so"]],
        ] as const) {
          const page = yield* computer.read({ ref });
          expect(page.from).toBe("saved-dialogue");
          expect(page.note).toContain("no longer has this session");
          expect(page.items.map(({ text }) => text)).toEqual(dialogue);
        }
      }),
    ),
  );

  it.effect("keeps a deleted session's dialogue in the transcript", () =>
    onComputer((computer) =>
      Effect.gen(function* () {
        const file = yield* claudeSession(computer);
        // Cake notes the turn it ran, so Claude's reader answers with a notice, not an error.
        yield* Effect.promise(() =>
          sessionNotes(computer.root, claudeId).write({ turn: { uuid: uuid(1), complete: true } }),
        );
        const transcript = transcriptPage({
          address: chat.chatId,
          scope: chat,
          workingDirectory: project,
          sessionDirectory: computer.sessionDirectory,
        });
        expect((yield* transcript).parts.map(({ kind }) => kind)).toContain("tool");
        yield* Effect.promise(() => rm(file));
        const { parts } = yield* transcript;
        expect(parts).toMatchObject([
          { kind: "notice", title: "Context compacted" },
          { kind: "text", role: "user", text: "Why blue?" },
          { kind: "text", role: "assistant", text: "The palette says so" },
        ]);
      }),
    ),
  );

  it.effect("says that a message is missing from a session that still exists", () =>
    onComputer(({ sessionDirectory, read }) =>
      Effect.gen(function* () {
        const { sessionId } = yield* piSession(sessionDirectory);
        yield* ask(chat, "t3", 9, { sourceSessionId: sessionId, messageId: "gone" });
        const page = yield* read({ ref: refOf("gone") });
        expect(page.from).toBe("saved-dialogue");
        expect(page.note).toContain("no longer contains this message");
        expect(page.items[0]?.text).toBe("question t3");
      }),
    ),
  );

  it.effect("has only the dialogue of an imported chat", () =>
    onComputer(({ read }) =>
      Effect.gen(function* () {
        const sessionId = `durable:${chat.chatId}`;
        yield* (yield* ChatMemoryStorage).startSource({
          ...chat,
          sessionId,
          integration: "pi-durable",
          startedAt: 0,
          reason: "import",
        });
        yield* ask(chat, "i1", 1, { sourceSessionId: sessionId, messageId: "imported" });
        const page = yield* read({ ref: refOf("imported") });
        expect(page.from).toBe("saved-dialogue");
        expect(page.note).toContain("imported");
        expect(page.items.map(({ text }) => text)).toEqual(["question i1"]);
      }),
    ),
  );

  it.effect("keeps a side chat's session from other chats", () =>
    onComputer(({ read }) =>
      Effect.gen(function* () {
        yield* ask(sideChat, "s1", 1, { messageId: "private", subject: topicNamed("side") });
        expect((yield* read({ ref: refOf("private") }, sideChat)).items).toHaveLength(1);
        for (const input of [{ ref: refOf("private") }, { sessionId: "side-session" }])
          expect((yield* Effect.flip(read(input))).message).toMatch(/No saved message|Unknown/);
      }),
    ),
  );
});
