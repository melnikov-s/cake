import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { execFileSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { vi } from "vitest";
import historyGuide from "../../../docs/agent/session-history.md?raw";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import type { SessionRead } from "../../../src/contracts/conversations/session-read";
import { messageReference } from "../../../src/contracts/conversations/message-reference";
import { projectLocation } from "../../../src/domain/cake-chats/cakeChatLocations";
import { page as transcriptPage } from "../../../src/domain/cake-chats/chatTranscript";
import {
  handoffs,
  read as readSession,
} from "../../../src/domain/conversations/sessionTranscripts";
import type { IntegrationHistory } from "../../../src/integration-sdk";
import { CakeChatConfiguration } from "../../../src/services/cake-chats/CakeChatConfiguration";
import { DurableChatImports } from "../../../src/services/cake-chats/DurableChatImports";
import { claudeHistory } from "../../../src/services/integrations/builtin/claude/history";
import { sessionNotes } from "../../../src/services/integrations/builtin/claude/store";
import { CakeSessionRuntimes } from "../../../src/services/integrations/CakeSessionRuntimes";
import { makeIntegrationHistory, sessionOrigin } from "../../../src/services/integrations/history";
import {
  IntegrationRegistry,
  type IntegrationUnavailable,
  makeIntegrationRegistry,
} from "../../../src/services/integrations/IntegrationRegistry";
import { makeCakeSessionRuntimesLive } from "../../../src/services/pi/CakeSessionRuntimes";
import { makePiHistory } from "../../../src/services/pi/integration-history";
import { cakeWorkspaceSessionDirectory } from "../../../src/services/pi/runtime/session-discovery";
import { appendToolPrunedBranch } from "../../../src/services/pi/runtime/session-tool-prune";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import { ChatMemoryStorage, type ChatScope } from "../../../src/services/storage/ChatMemoryStorage";
import {
  SessionBindingStorage,
  type SessionBindingError,
} from "../../../src/services/storage/SessionBindingStorage";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { familyStorageHarness } from "../helpers/familyStorageHarness";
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
  throw new Error("Reading a session must not open it");
};
const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const refOf = (messageId: string, { chatId }: ChatScope = chat) =>
  messageReference(chatId, messageId);
/** A Project Session that asks. */
const worker = "11111111-1111-4111-8111-111111111111";
const everything = ["messages", "tools", "reasoning"] as const;

interface Computer {
  readonly root: string;
  /** Of the project's own sessions, and of its chat's. */
  readonly sessionDirectory: string;
  readonly chatDirectory: string;
  /** Registers an integration that only has saved sessions, with one of them. */
  readonly saved: (
    id: string,
    history: IntegrationHistory,
  ) => Effect.Effect<
    string,
    SessionBindingError | IntegrationUnavailable,
    IntegrationRegistry | SessionBindingStorage
  >;
  readonly read: (input: SessionRead, readerId?: string) => ReturnType<typeof readSession>;
}

/** The real history readers of Pi and Claude, over files in a temporary directory. */
const onComputer = <A, E, R>(use: (computer: Computer) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
    const sessionDirectory = join(root, "sessions");
    const chats = { workingDirectory: root, sessionDirectory: join(root, "chats") };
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
          history: makePiHistory(
            yield* Effect.context<never>(),
            yield* CakeSessionRuntimes,
            sessionDirectory,
          ),
        });
        // Claude is off: only its saved sessions can be read.
        yield* integrations.keepReadable("claude", () => Promise.resolve(claude));
        return integrations;
      }),
    ).pipe(Layer.provideMerge(native));
    const claude = claudeHistory({ CLAUDE_CONFIG_DIR: join(root, "claude") }, () => root);
    const services = Layer.mergeAll(
      registry,
      makeIntegrationStorageLive(root),
      DurableChatImports.layer,
      Layer.succeed(CakeChatConfiguration, { agentDirectory: root, location: chats }),
      Layer.succeed(ProjectSessionConfiguration, {
        agentDirectory: root,
        sessionDirectory,
        resolvedSessionDirectory: join(root, "resolved"),
      }),
      fakeManagedWorktrees({ records: () => Effect.succeed([]) }),
      fakeSessionArchiveStorage({
        resolvedProjectEntry: () => Effect.succeed(undefined),
        locate: (_id, { cwd }) => Effect.succeed(cwd === project ? "active" : undefined),
      }),
      familyStorageHarness().layer,
    );
    return yield* Effect.gen(function* () {
      const sessions = yield* makeIntegrationHistory(yield* CakeSessionRuntimes);
      return yield* withPermanentChats(
        use({
          root,
          sessionDirectory,
          chatDirectory: projectLocation(chats, project).sessionDirectory,
          saved: Effect.fnUntraced(function* (id, history) {
            yield* (yield* IntegrationRegistry).register({ id, name: id, open: noOpen, history });
            const sessionId = "22222222-2222-4222-8222-222222222222";
            yield* (yield* SessionBindingStorage).bind({
              sessionId,
              integration: id,
              nativeRef: "native",
              workingDirectory: project,
              sessionDirectory,
              createdAt: 1,
            });
            return sessionId;
          }),
          read: (input, readerId = chat.chatId) => readSession(input, readerId),
        }),
      ).pipe(Effect.provideService(CakeSessionRuntimes, sessions));
    }).pipe(Effect.provide(services));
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
  return {
    sessionId: manager.getSessionId(),
    file: manager.getSessionFile() ?? "",
    question,
    reply,
  };
});

/** The same Pi session, behind the project's chat. */
const piChatSession = Effect.fnUntraced(function* ({ chatDirectory }: Computer) {
  const saved = yield* piSession(chatDirectory);
  const { sessionId, question, reply } = saved;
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
  return saved;
});

const claudeId = "7dd3f172-03b7-4500-8548-4a83255c9e10";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const claudeFile = ({ root }: Computer, nativeRef: string) =>
  join(root, "claude/projects/-work-cake", `${nativeRef}.jsonl`);

interface ClaudeMessage {
  readonly type: "user" | "assistant";
  readonly content: unknown;
  readonly id: string;
}

const saveClaude = (computer: Computer, nativeRef: string, messages: readonly ClaudeMessage[]) =>
  Effect.promise(async () => {
    const lines = messages.map(({ type, content, id }, index) =>
      JSON.stringify({
        type,
        uuid: id,
        parentUuid: messages[index - 1]?.id ?? null,
        sessionId: nativeRef,
        timestamp: "2026-12-24T00:00:00.000Z",
        message: {
          role: type,
          ...(type === "assistant" ? { id: `message-${id}`, model: "claude-opus-5-6" } : null),
          content,
        },
      }),
    );
    const file = claudeFile(computer, nativeRef);
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, `${lines.join("\n")}\n`);
    return file;
  });

const bindClaude = Effect.fnUntraced(function* (sessionDirectory: string) {
  yield* (yield* SessionBindingStorage).bind({
    sessionId: claudeId,
    integration: "claude",
    nativeRef: claudeId,
    workingDirectory: project,
    sessionDirectory,
    createdAt: 1,
  });
});

/** A Claude session whose first turn ran a tool, followed by any number of plain turns. */
const claudeSession = Effect.fnUntraced(function* (
  computer: Computer,
  laterTurns = 0,
  sessionDirectory = computer.sessionDirectory,
) {
  const messages: Omit<ClaudeMessage, "id">[] = [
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
  const file = yield* saveClaude(
    computer,
    claudeId,
    messages.map((message, index) => ({ ...message, id: uuid(index + 1) })),
  );
  yield* bindClaude(sessionDirectory);
  return file;
});

/** The same Claude session, behind the project's chat. */
const claudeChatSession = Effect.fnUntraced(function* (computer: Computer, laterTurns = 0) {
  const file = yield* claudeSession(computer, laterTurns, computer.chatDirectory);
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

const texts = ({ items }: { readonly items: readonly { readonly text: string }[] }) =>
  items.map(({ text }) => text);
const kinds = ({ items }: { readonly items: readonly { readonly kind: string }[] }) =>
  items.map(({ kind }) => kind);

describe("reading a Project Session", () => {
  it.effect(
    "finds the current session from either ID and keeps evidence on the requested session",
    () =>
      onComputer(({ sessionDirectory, read }) =>
        Effect.gen(function* () {
          const { sessionId } = yield* piSession(sessionDirectory);
          const next = uuid(42);
          yield* (yield* SessionBindingStorage).bind({
            sessionId: next,
            handoffFrom: sessionId,
            integration: "pi",
            nativeRef: next,
            workingDirectory: project,
            sessionDirectory,
            createdAt: 2,
          });
          const chain = { currentSessionId: next, sessionIds: [sessionId, next] };
          for (const id of chain.sessionIds) expect(yield* handoffs(id, worker)).toEqual(chain);
          const original = yield* read({ sessionId }, worker);
          expect(original).toMatchObject({ sessionId, ...chain });
          expect(texts(original)).toEqual(["Hello", "Hi", "Why red?", "The theme says so"]);
        }),
      ),
  );

  it.effect("reads Pi's messages, and its tool calls and reasoning on request", () =>
    onComputer(({ sessionDirectory, read }) =>
      Effect.gen(function* () {
        const { sessionId, file } = yield* piSession(sessionDirectory);
        for (const reader of [worker, chat.chatId]) {
          const dialogue = yield* read({ sessionId }, reader);
          expect(dialogue).toMatchObject({ sessionId, integration: "pi", from: "session" });
          expect(texts(dialogue)).toEqual(["Hello", "Hi", "Why red?", "The theme says so"]);
          expect(dialogue).not.toHaveProperty("before");
          expect(dialogue).not.toHaveProperty("after");
        }
        const all = yield* read({ sessionId, include: everything }, worker);
        expect(all).not.toHaveProperty("unavailable");
        expect(kinds(all)).toEqual(["user", "assistant", "user", "reasoning", "tool", "assistant"]);
        expect(all.items[4]).toMatchObject({ tool: "bash", state: "success" });
        const tools = yield* read({ sessionId, include: ["tools"] }, worker);
        expect(kinds(tools)).toEqual(["tool"]);
        expect(
          yield* sessionOrigin({ sessionId, workingDirectory: project, sessionDirectory }),
        ).toEqual({ integration: "pi", nativeId: sessionId, transcriptFile: file });
      }),
    ),
  );

  it.effect("finds what the guide's commands promise in a Pi session's transcript", () =>
    onComputer(({ sessionDirectory }) =>
      Effect.gen(function* () {
        yield* Effect.acquireRelease(
          Effect.sync(() => vi.useFakeTimers({ toFake: ["Date"] })),
          () => Effect.sync(() => vi.useRealTimers()),
        );
        const manager = SessionManager.create(
          project,
          cakeWorkspaceSessionDirectory(project, sessionDirectory),
        );
        const at = (time: string) => vi.setSystemTime(`2026-12-26T${time}:00.000Z`);
        const says = (content: PiContent) =>
          manager.appendMessage({
            role: "assistant",
            content,
            api: "openai-responses",
            provider: "openai",
            model: "gpt",
            usage,
            stopReason: "stop",
            timestamp: 2,
          });
        const uses = (name: string) => {
          const call = says([{ type: "toolCall", id: `call-${name}`, name, arguments: {} }]);
          const result = manager.appendMessage({
            role: "toolResult",
            toolCallId: `call-${name}`,
            toolName: name,
            content: [{ type: "text", text: "bash is only named here" }],
            isError: false,
            timestamp: 3,
          });
          return [call, result];
        };
        at("08:59");
        const first = manager.appendMessage({ role: "user", content: "Use bash", timestamp: 1 });
        at("09:00");
        const bash = uses("bash");
        at("09:59");
        const read = uses("read");
        at("10:00");
        const answered = says([{ type: "text", text: "Done" }]);
        const abandonedQuestion = manager.appendMessage({
          role: "user",
          content: "Try the first way",
          timestamp: 4,
        });
        const abandonedAnswer = says([{ type: "text", text: "The first way fails" }]);
        // The user edits that question, then prunes the tools of the new branch.
        manager.branch(answered);
        const edited = manager.appendMessage({
          role: "user",
          content: "Try the second way",
          timestamp: 5,
        });
        const compaction = manager.appendCompaction("The second way", first, 10_000);
        const last = says([{ type: "text", text: "The second way works" }]);

        const sessionId = manager.getSessionId();
        const search = Effect.fnUntraced(function* () {
          const file = manager.getSessionFile();
          expect(
            yield* sessionOrigin({ sessionId, workingDirectory: project, sessionDirectory }),
          ).toMatchObject({ transcriptFile: file });
          return [...historyGuide.matchAll(/```bash\n(.+)\n```/g)].map(([, command]) =>
            execFileSync("bash", ["-c", command!], {
              encoding: "utf8",
              env: { ...process.env, f: file },
            })
              .split("\n")
              .filter(Boolean)
              .map((line): string => JSON.parse(line).id),
          );
        });
        const abandoned = [abandonedQuestion, abandonedAnswer];
        expect(yield* search()).toEqual([
          bash,
          [first, abandonedQuestion, edited],
          [...bash, ...read],
          abandoned,
          [compaction],
        ]);
        appendToolPrunedBranch(manager, last);
        const current = new Set(manager.getBranch().map(({ id }) => id));
        const pruned = manager.getEntries().flatMap(({ id }) => (current.has(id) ? [] : [id]));
        expect(pruned).toEqual(expect.arrayContaining([...bash, ...read, ...abandoned]));
        expect((yield* search())[3]).toEqual(pruned);
      }),
    ),
  );

  it.effect("reads a Claude session in the same format while Claude is off", () =>
    onComputer((computer) =>
      Effect.gen(function* () {
        const { read, sessionDirectory } = computer;
        const file = yield* claudeSession(computer);
        const target = { sessionId: claudeId };
        const dialogue = yield* read(target, worker);
        expect(dialogue).toMatchObject({ integration: "claude", from: "session" });
        expect(texts(dialogue)).toEqual(["Why blue?", "The palette says so"]);
        const all = yield* read({ ...target, include: everything }, worker);
        expect(kinds(all)).toEqual(["user", "reasoning", "tool", "assistant"]);
        expect(all.items[1]?.text).toBe("Check the palette");
        expect(all.items[2]?.text).toContain("color: blue");
        expect(
          yield* sessionOrigin({ ...target, workingDirectory: project, sessionDirectory }),
        ).toEqual({ integration: "claude", nativeId: claudeId, transcriptFile: file });
      }),
    ),
  );

  it.effect("pages back to the start and forward to the end without gaps", () =>
    onComputer((computer) =>
      Effect.gen(function* () {
        yield* claudeSession(computer, 130);
        const target = { sessionId: claudeId, include: everything, last: 60 };
        const expected = [
          "Why blue?",
          "Check the palette",
          expect.stringContaining("cat blue"),
          "The palette says so",
          ...Array.from({ length: 130 }, (_, index) => [
            `Later question ${index + 1}`,
            `Later answer ${index + 1}`,
          ]).flat(),
        ];
        let page = yield* computer.read(target, worker);
        expect(page.after).toBeUndefined();
        const back = [...page.items];
        while (page.before) {
          page = yield* computer.read({ ...target, before: page.before }, worker);
          back.unshift(...page.items);
        }
        expect(texts({ items: back })).toEqual(expected);
        const forward = [...page.items];
        while (page.after) {
          page = yield* computer.read({ ...target, after: page.after }, worker);
          forward.push(...page.items);
        }
        expect(texts({ items: forward })).toEqual(expected);
      }),
    ),
  );

  it.effect("reads a cut item in full", () =>
    onComputer(({ sessionDirectory, read }) =>
      Effect.gen(function* () {
        const { sessionId } = yield* piSession(sessionDirectory);
        const [tool] = (yield* read({ sessionId, include: ["tools"] }, worker)).items;
        expect(tool?.text.length).toBeLessThan(3_000);
        expect(tool?.totalChars).toBeGreaterThan(30_000);
        const itemId = tool?.id ?? "";
        const first = yield* read({ sessionId, itemId }, worker);
        const rest = yield* read({ sessionId, itemId, offset: first.nextOffset ?? 0 }, worker);
        expect(rest.nextOffset).toBeUndefined();
        const whole = [...texts(first), ...texts(rest)].join("");
        expect(whole).toHaveLength(tool?.totalChars ?? 0);
        expect(whole).toContain(`color: red;${"x".repeat(30_000)}`);
      }),
    ),
  );

  it.effect("reads what a tool prune took out of Claude's file, and names the new file", () =>
    onComputer((computer) =>
      Effect.gen(function* () {
        const original = yield* claudeSession(computer);
        const next = "8ee3f172-03b7-4500-8548-4a83255c9e11";
        const said = (id: string, type: "user" | "assistant", text: string) => ({
          id,
          type,
          content: type === "user" ? text : [{ type: "text", text }],
        });
        const file = yield* saveClaude(computer, next, [
          said(uuid(1), "user", "Why blue?"),
          said(uuid(5), "assistant", "The palette says so"),
          said(uuid(6), "user", "And green?"),
          said(uuid(7), "assistant", "That too"),
        ]);
        yield* Effect.promise(() =>
          sessionNotes(computer.root, next).write({
            prunedFrom: { sessionId: claudeId, through: uuid(5) },
          }),
        );
        yield* (yield* SessionBindingStorage).replaceNativeRef(claudeId, {
          from: claudeId,
          to: next,
        });
        const page = yield* computer.read({ sessionId: claudeId, include: everything }, worker);
        expect(kinds(page)).toEqual([
          "user",
          "reasoning",
          "tool",
          "assistant",
          "note",
          "user",
          "assistant",
        ]);
        expect(page.items[2]?.text).toContain("cat blue");
        expect(page.items.at(-1)?.text).toBe("That too");
        const { sessionDirectory } = computer;
        expect(file).not.toBe(original);
        expect(
          yield* sessionOrigin({
            sessionId: claudeId,
            workingDirectory: project,
            sessionDirectory,
          }),
        ).toEqual({ integration: "claude", nativeId: next, transcriptFile: file });
      }),
    ),
  );

  it.effect("says which activity an integration does not supply", () =>
    onComputer(({ saved, read, sessionDirectory }) =>
      Effect.gen(function* () {
        const sessionId = yield* saved("text-only", {
          inspect: async () => ({
            streaming: false,
            messages: [{ id: "m1", role: "user", text: "Hello" }],
          }),
          transcriptFile: async () => join(sessionDirectory, "missing.jsonl"),
        });
        expect(yield* read({ sessionId }, worker)).not.toHaveProperty("unavailable");
        const page = yield* read({ sessionId, include: everything }, worker);
        expect(page).toMatchObject({ integration: "text-only", from: "session" });
        expect(page.unavailable).toEqual(["tools", "reasoning"]);
        expect(texts(page)).toEqual(["Hello"]);
        expect(
          yield* sessionOrigin({ sessionId, workingDirectory: project, sessionDirectory }),
        ).toEqual({ integration: "text-only", nativeId: "native" });
      }),
    ),
  );

  it.effect("names only the part that an integration says it omits", () =>
    onComputer(({ saved, read }) =>
      Effect.gen(function* () {
        const parts: UiPart[] = [
          { id: "t1", kind: "tool", name: "bash", input: "ls", output: "a", state: "success" },
        ];
        const sessionId = yield* saved("no-reasoning", {
          omits: ["reasoning"],
          inspect: async () => ({ streaming: false, messages: [], parts }),
        });
        const page = yield* read({ sessionId, include: everything }, worker);
        expect(page.unavailable).toEqual(["reasoning"]);
        expect(kinds(page)).toEqual(["tool"]);
      }),
    ),
  );

  it.effect("rejects an unknown item and an unknown message", () =>
    onComputer(({ sessionDirectory, read }) =>
      Effect.gen(function* () {
        const { sessionId } = yield* piSession(sessionDirectory);
        for (const input of [{ before: "gone" }, { after: "gone" }, { itemId: "gone" }])
          expect((yield* Effect.flip(read({ sessionId, ...input }, worker))).message).toContain(
            "no item gone",
          );
        expect(
          (yield* Effect.flip(read({ ref: messageReference(sessionId, "gone") }, worker))).message,
        ).toContain("does not contain the message");
      }),
    ),
  );
});

describe("reading the session behind a message", () => {
  it.effect("shows Pi's reasoning and tool calls, starting at the message's turn", () =>
    onComputer((computer) =>
      Effect.gen(function* () {
        const { read } = computer;
        const { sessionId, reply } = yield* piChatSession(computer);
        const page = yield* read({ ref: refOf(reply), include: everything });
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
        const earlier = yield* read({ sessionId, include: everything, before: page.before ?? "" });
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

  it.effect("starts at the turn that sent a message to another agent", () =>
    onComputer((computer) =>
      Effect.gen(function* () {
        const { sessionId } = yield* piChatSession(computer);
        const call = { ref: refOf("tool-call-entry"), include: everything };
        expect((yield* Effect.flip(computer.read(call))).message).toContain("No saved message");
        yield* (yield* ChatMemoryStorage).saveAgentMessages([
          {
            ...chat,
            key: "sent:m1",
            direction: "sent",
            agent: `cake://session/${worker}`,
            agentTitle: "Theme worker",
            text: "Make it blue",
            createdAt: 4,
            turnId: "t2",
            sourceSessionId: sessionId,
            ref: call.ref,
            otherwise: topicNamed("red"),
          },
        ]);
        const page = yield* computer.read(call);
        expect(page).toMatchObject({ sessionId, from: "session" });
        expect(page.items[0]).toMatchObject({ kind: "user", text: "Why red?" });
        expect(page.items.map(({ kind }) => kind)).toContain("tool");
      }),
    ),
  );

  it.effect("shows Claude's reasoning and tool calls, however long ago they were", () =>
    onComputer((computer) =>
      Effect.gen(function* () {
        yield* claudeChatSession(computer, 400);
        const page = yield* computer.read({ ref: refOf(uuid(5)), include: everything, last: 4 });
        expect(page).toMatchObject({ sessionId: claudeId, integration: "claude", from: "session" });
        expect(page.items.map(({ kind }) => kind)).toEqual([
          "user",
          "reasoning",
          "tool",
          "assistant",
        ]);
        expect(page.items[2]).toMatchObject({ state: "success" });
        expect(page.items[2]?.text).toContain("cat blue");
        expect(page.items[2]?.text).toContain("color: blue");
        expect(page.before).toBeUndefined();
        const next = yield* computer.read({
          sessionId: claudeId,
          after: page.after ?? "",
          last: 2,
        });
        expect(next.items.map(({ text }) => text)).toEqual(["Later question 1", "Later answer 1"]);
        const latest = yield* computer.read({ sessionId: claudeId, last: 1 });
        expect(latest.items.map(({ text }) => text)).toEqual(["Later answer 400"]);
      }),
    ),
  );

  it.effect("falls back to the saved dialogue when the session was deleted", () =>
    onComputer((computer) =>
      Effect.gen(function* () {
        const pi = yield* piChatSession(computer);
        const claude = yield* claudeChatSession(computer);
        yield* Effect.promise(() => Promise.all([rm(pi.file), rm(claude)]));
        for (const [ref, dialogue] of [
          [refOf(pi.reply), ["Why red?", "The theme says so"]],
          [refOf(uuid(5)), ["Why blue?", "The palette says so"]],
        ] as const) {
          const page = yield* computer.read({ ref, include: everything });
          expect(page.unavailable).toEqual(["tools", "reasoning"]);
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
        const file = yield* claudeChatSession(computer);
        // Cake notes the turn it ran, so Claude's reader answers with a notice, not an error.
        yield* Effect.promise(() =>
          sessionNotes(computer.root, claudeId).write({ turn: { uuid: uuid(1), complete: true } }),
        );
        const transcript = transcriptPage({
          address: chat.chatId,
          scope: chat,
          workingDirectory: project,
          sessionDirectory: computer.chatDirectory,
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
    onComputer((computer) =>
      Effect.gen(function* () {
        const { read } = computer;
        const { sessionId } = yield* piChatSession(computer);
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
        const attached = "Comment on “red”: make it blue";
        yield* ask(chat, "i1", 1, { attached, sourceSessionId: sessionId, messageId: "imported" });
        const page = yield* read({ ref: refOf("imported") });
        expect(page.from).toBe("saved-dialogue");
        expect(page.note).toContain("imported");
        expect(page.items.map(({ text }) => text)).toEqual([`question i1\n\n${attached}`]);
      }),
    ),
  );

  it.effect("keeps a side chat's session from other chats", () =>
    onComputer(({ read }) =>
      Effect.gen(function* () {
        yield* ask(sideChat, "s1", 1, { messageId: "private", subject: topicNamed("side") });
        expect((yield* read({ ref: refOf("private") }, sideChat.sideChatId)).items).toHaveLength(1);
        for (const input of [{ ref: refOf("private") }, { sessionId: "side-session" }])
          expect((yield* Effect.flip(read(input))).message).toMatch(/No saved message|Unknown/);
      }),
    ),
  );

  it.effect("takes a chat's ID for the session it runs on now", () =>
    onComputer((computer) =>
      Effect.gen(function* () {
        yield* claudeChatSession(computer);
        const page = yield* computer.read({ sessionId: chat.chatId, include: ["tools"] });
        expect(page).toMatchObject({ sessionId: claudeId, integration: "claude" });
        expect(kinds(page)).toEqual(["tool"]);
      }),
    ),
  );

  it.effect("leaves the sessions behind chats to permanent chats", () =>
    onComputer((computer) =>
      Effect.gen(function* () {
        const { reply } = yield* piChatSession(computer);
        expect((yield* handoffs(chat.chatId, worker).pipe(Effect.flip)).message).toContain(
          "Only permanent chats",
        );
        for (const input of [{ sessionId: chat.chatId }, { ref: refOf(reply) }])
          expect((yield* Effect.flip(computer.read(input, worker))).message).toContain(
            "Only permanent chats",
          );
      }),
    ),
  );
});
