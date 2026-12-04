import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { antigravityModel } from "../../src/contracts/model-presets/antigravity-model";
import { MEMORY_SUMMARY_ATTEMPTS } from "../../src/contracts/cake-chats/memory-blocker";
import { durableArchiveRecallInstructions } from "../../src/services/pi-durable/durable-archive-recall";
import { cakeChatControlTools } from "../../src/contracts/application/window-control-definitions";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { type ProjectTodoControl } from "../../src/contracts/projects/project-todos";
import { ApplicationState } from "../../src/services/storage/ApplicationState";
import { ApplicationStorage } from "../../src/services/storage/ApplicationStorage";
import * as projectTodos from "../../src/domain/projects/projectTodos";
import { upsertProject } from "../../src/domain/application/application";
import { backendAgentTools } from "../../src/contracts/application/backend-agent-tools";
import type { PiTurnResult } from "../../src/contracts/pi/turn-result-data";
import { encodeCrossSessionMessage } from "../../src/contracts/conversations/cross-session-message";
import {
  configureCakeSessionRuntime,
  createCoordinatorRuntime,
} from "../../src/layers/CakeOperations";
import type { CakeSessionRuntimeSetup } from "../../src/services/pi/CakeSessionRuntimes";
import { cakePortableInstructions } from "../../src/services/pi/runtime/cake-instructions";
import antigravityFixture from "../fixtures/antigravity-acp.mjs?raw";
import { ContextInspection } from "../../src/contracts/conversations/context-inspection";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Deferred, Effect, Layer, ManagedRuntime, Stream } from "effect";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { makePiSettingsLive } from "../../src/services/pi/live/PiSettingsLive";
import {
  makeRuntimeRecoveryStorageTestLayer,
  options as runtimeOptions,
} from "../app/helpers/piRuntimeFixture";
import {
  CakeSessionRuntimes,
  makeCakeSessionRuntimesLayer,
  PiSessionError,
} from "../../src/services/pi/CakeSessionRuntimes";
import { piSettingsHandlers } from "../../src/ipc/server/PiSettingsHandlers";
import { makeTaskInputStorageLive } from "../../src/services/storage/TaskInputStorageLive";
import { TaskInputStorage } from "../../src/services/storage/TaskInputStorage";
import { Schema } from "effect";
import {
  MessageListResult,
  MessageReadResult,
} from "../../src/contracts/conversations/message-reference";
import { makeAttachmentReferenceControl } from "../../src/domain/conversations/attachmentReferences";
import { prepareTaskInputs } from "../../src/domain/conversations/taskInputs";
import { getCurrentSystemMessage, getSystemMessageText } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import {
  createAssistantMessageEventStream,
  type Provider,
  type Context,
} from "@earendil-works/pi-ai";
import { afterEach, expect, it, vi } from "vitest";
import {
  CakeChatDurable,
  makeCakeChatDurableLive,
} from "../../src/services/pi-durable/CakeChatDurable";
import { projectChatSessionId } from "../../src/domain/cake-chats/cakeChatLocations";
import {
  CAKE_CHAT_SESSION_ID,
  SESSION_ASSISTANT_ID,
} from "../../src/contracts/cake-chats/cake-chat-identity";
import type {
  CakeSessionRuntime,
  CakeSessionRuntimeEvent,
} from "../../src/services/pi/runtime/cake-session-runtime";
import type {
  ConversationSnapshot,
  SessionUsage,
} from "../../src/contracts/conversations/session-contract";
import { MemorySummaryError } from "../../src/services/opt-memory/memory-work";
import { durableAnswer, durableModel } from "../fixtures/durable-chat";
import { TurnDetachedError } from "../../src/services/pi/runtime/RuntimeTurnCompletion";
import * as pendingReports from "../../src/domain/conversations/pendingReports";
import { PendingReportAcknowledge } from "../../src/contracts/conversations/pending-report";
import { SessionFamilyStorage } from "../../src/services/storage/SessionFamilyStorage";
import { familyStorageHarness } from "../app/helpers/familyStorageHarness";
import { toJsonValue } from "../../src/utils/to-json-value";
import { passiveNoticeContext } from "../../src/contracts/conversations/passive-notice";
import type { InternalInput } from "../../src/contracts/conversations/internal-input";
import { fakeCakeSessionRuntimes } from "../helpers/fakes/cakeSessionRuntimes";
import * as durableChatEngine from "../../src/services/pi-durable/durable-chat-engine";
import * as durableChatHistory from "../../src/services/pi-durable/durable-chat-history";
import type { AssistantMessage } from "@earendil-works/pi-ai";

it("keeps a zero-preset Cake Chat usable for setup without sending to the available catalog model", async () => {
  const h = await fixture();
  let catalog: ReturnType<NonNullable<CakeSessionRuntimeSetup["modelPresets"]>> = { presets: [] };
  const { runtime } = await h.open(undefined, undefined, { modelPresets: () => catalog });
  expect((await runtime.snapshot()).model).toBeUndefined();
  await expect(runtime.prompt("Do not send", "prompt", [])).rejects.toThrow(
    /create a preset in Settings/i,
  );
  expect(h.requests).toHaveLength(0);

  const preset = {
    id: ids.first,
    name: "First preset",
    provider: "openai",
    modelId: "switched",
    thinkingLevel: "off" as const,
    fastMode: false,
  };
  catalog = { presets: [preset], defaultPresetId: preset.id };
  await runtime.prompt("Use the first preset", "prompt", []);
  expect(h.selectedModels).toEqual(["switched"]);
  expect((await runtime.snapshot()).preset?.id).toBe(preset.id);
});

it("prefers an explicit Cake Chat launch and restores it without a configured default", async () => {
  const h = await fixture();
  const one = await h.open(undefined, undefined, {
    initialConfiguration: {
      provider: "openai",
      modelId: "switched",
      thinkingLevel: "off",
      fastMode: false,
    },
  });
  expect((await one.runtime.snapshot()).model?.id).toBe("switched");
  await one.close();
  const two = await h.open(undefined, undefined, { modelPresets: () => ({ presets: [] }) });
  expect((await two.runtime.snapshot()).model?.id).toBe("switched");
  await two.runtime.prompt("Resume with saved model", "prompt", []);
  expect(h.selectedModels).toEqual(["switched"]);
});

it.each([antigravityModel.modelId, "fixture-sonnet-medium"])(
  "restores Antigravity selection %s in global Cake Chat without exporting Pi context",
  async (modelId) => {
    const h = await fixture();
    const bin = join(h.directory, "bin");
    const sessionDir = join(h.directory, "isolated-global-chat");
    await mkdir(bin);
    await writeFile(join(bin, "agy"), antigravityFixture, { mode: 0o755 });
    vi.stubEnv("PATH", `${bin}:${dirname(process.execPath)}:${process.env.PATH ?? ""}`);
    const preset = {
      id: ids.first,
      name: "Gemini",
      provider: antigravityModel.provider,
      modelId,
      thinkingLevel: "off" as const,
      fastMode: false,
    };
    const first = await h.open(undefined, undefined, {
      sessionDir,
      modelPresets: () => ({
        presets: [preset],
        defaultPresetId: preset.id,
      }),
    });
    expect(first.runtime.antigravitySelected).toBe(true);
    expect((await first.runtime.snapshot()).preset?.id).toBe(preset.id);
    await expect(first.runtime.prompt("background content", "prompt", [])).rejects.toThrow(
      /interactive desktop/,
    );
    const current = "Synthetic first global prompt";
    const id = crypto.randomUUID();
    const notice = {
      id: "external-fyi",
      text: "Context for the next human message",
      crossSession: {
        version: 1 as const,
        messageId: crypto.randomUUID(),
        threadId: crypto.randomUUID(),
        sequence: 1,
        expectsResponse: false,
        sender: { sessionId: "worker", title: "Worker", kind: "project-session" as const },
      },
    };
    const admission = vi.fn();
    await first.runtime.antigravity?.({
      id,
      text: current,
      markdown: false,
      passiveNotices: [notice],
      onAdmission: admission,
      permission: async () => undefined,
    });
    expect(admission).toHaveBeenCalledExactlyOnceWith(true);
    expect(h.requests).toHaveLength(0);
    const wire = (
      await readFile(join(sessionDir, "antigravity-scratch", "fixture-acp-wire.ndjson"), "utf8")
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(wire.find((frame) => frame.method === "session/new").params).toMatchObject({
      mcpServers: [],
    });
    expect(wire.find((frame) => frame.method === "session/prompt").params.prompt).toEqual([
      expect.objectContaining({
        type: "text",
        text: expect.stringContaining("no Cake tools or project workspace"),
      }),
      { type: "text", text: `${current}\n\n${passiveNoticeContext([notice])}` },
    ]);
    expect(JSON.stringify(wire)).not.toContain("background content");
    await first.close();

    const reopened = await h.open(undefined, undefined, {
      sessionDir,
      modelPresets: () => ({
        presets: [preset],
      }),
    });
    expect(reopened.runtime.antigravitySelected).toBe(true);
    const snapshot = await reopened.runtime.snapshot();
    expect(await reopened.runtime.hasAdmittedInput?.(id)).toBe(true);
    expect(snapshot.parts).toContainEqual(expect.objectContaining({ text: current, role: "user" }));
    expect(snapshot.parts).toContainEqual(
      expect.objectContaining({
        id: "passive-external-fyi",
        text: notice.text,
        crossSession: notice.crossSession,
      }),
    );
    expect(snapshot.model).toMatchObject({ provider: preset.provider, id: preset.modelId });
    expect(snapshot.preset?.id).toBe(preset.id);
    expect(snapshot.parts).toContainEqual(
      expect.objectContaining({ text: "ACP first chunk · café + final chunk" }),
    );
    const next = "Second global prompt after reopening";
    await reopened.runtime.antigravity?.({
      id: crypto.randomUUID(),
      text: next,
      markdown: false,
      permission: async () => undefined,
    });
    const resumed = (
      await readFile(join(sessionDir, "antigravity-scratch", "fixture-acp-wire.ndjson"), "utf8")
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(resumed.map((frame) => frame.method)).toEqual([
      "initialize",
      "session/new",
      ...(modelId === antigravityModel.modelId ? [] : ["session/set_config_option"]),
      "session/prompt",
      "initialize",
      "session/resume",
      ...(modelId === antigravityModel.modelId ? [] : ["session/set_config_option"]),
      "session/prompt",
    ]);
    for (const setter of resumed.filter((frame) => frame.method === "session/set_config_option"))
      expect(setter.params).toMatchObject({ configId: "model", value: modelId });
    expect(resumed.find((frame) => frame.method === "session/resume")).toMatchObject({
      params: { mcpServers: [], sessionId: expect.stringMatching(/^fixture-session-/) },
    });
    expect(resumed.findLast((frame) => frame.method === "session/prompt").params.prompt).toEqual([
      expect.objectContaining({
        type: "text",
        text: expect.stringContaining("no Cake tools or project workspace"),
      }),
      { type: "text", text: next },
    ]);
    expect((await reopened.runtime.snapshot()).parts).not.toContainEqual(
      expect.objectContaining({ text: "DO NOT SHOW SETUP REPLAY" }),
    );
    await reopened.runtime.applyConfiguration({
      provider: "openai",
      modelId: "switched",
      thinkingLevel: "off",
      fastMode: false,
    });
    await reopened.runtime.prompt("Continue with another model", "prompt", []);
    expect(h.selectedModels).toEqual(["switched"]);
    expect(JSON.stringify(h.requests[0])).toContain(current);
  },
);

it("launches the companion with the utility model instead of the Cake default", async () => {
  const h = await fixture();
  const { runtime } = await h.open(undefined, undefined, {
    sessionId: SESSION_ASSISTANT_ID,
    utilityModel: () => ({ provider: "openai", modelId: "switched", thinkingLevel: "off" }),
  });
  expect((await runtime.snapshot()).model?.id).toBe("switched");
  await runtime.prompt("Use the utility model", "prompt", []);
  expect(h.selectedModels).toEqual(["switched"]);
});

it("routes permanent Project Chat through fresh ACP with an isolated, bounded OptMem view and keeps originals available to Pi", async () => {
  const h = await fixture();
  const bin = join(h.directory, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "agy"), antigravityFixture, { mode: 0o755 });
  vi.stubEnv("PATH", `${bin}:${dirname(process.execPath)}:${process.env.PATH ?? ""}`);
  const global = await h.open();
  expect(global.runtime.antigravitySelected).toBe(false);
  await global.runtime.prompt("GLOBAL_HISTORY_SECRET", "prompt", []);
  const other = await h.open(undefined, undefined, {
    sessionId: projectChatSessionId(join(h.directory, "other-project")),
    sessionDir: join(h.directory, "other-history"),
  });
  await other.runtime.prompt("OTHER_PROJECT_SECRET", "prompt", []);

  const scope = {
    sessionId: projectChatSessionId(h.directory),
    sessionDir: join(h.directory, "project-history"),
    cakeChatMemory: {
      preferences: () => ({
        memoryViewBytes: 1_400,
        contextLimitTokens: 32_000,
        instructions: "HIDDEN_SYSTEM_SECRET",
      }),
      summarize: h.summarize,
    },
  };
  const { runtime, close } = await h.open(undefined, undefined, scope);
  if (!runtime.antigravity) throw new Error("Project Chat should support the explicit ACP route");
  h.answer(() => durableAnswer("PI_VISIBLE_REPLY_THAT_COULD_QUOTE_TOOLS"));
  await runtime.prompt("Draft an atlas for Orion", "prompt", []);
  await runtime.prompt(
    "HIDDEN_TASK_REPORT",
    "prompt",
    [],
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      _tag: "AgentUpdate",
      update: {
        id: "test-update",
        text: "HIDDEN_TASK_REPORT",
        source: { title: "other task", href: "cake://session/test" },
      },
    },
  );
  const count = h.requests.length;
  for (const guidance of cakePortableInstructions("project-chat").split("\n"))
    expect(JSON.stringify(h.requests.at(-1))).toContain(guidance);
  const send = (text: string) =>
    runtime.antigravity?.({
      id: crypto.randomUUID(),
      text,
      markdown: true,
      permission: async () => undefined,
    });
  const literal = 'Current café question:  "what changed?"\n\nKeep this spacing';
  await send(literal);
  expect(h.requests).toHaveLength(count);
  const first = (await runtime.snapshot()).parts;
  expect(first.filter((part) => part.kind === "text" && part.text === literal)).toEqual([
    expect.objectContaining({ role: "user", renderAs: "markdown" }),
  ]);
  expect(
    first.some(
      (part) =>
        part.kind === "text" && part.role === "assistant" && part.text.includes("final chunk"),
    ),
  ).toBe(true);
  await runtime.prompt("A Pi turn between routes", "prompt", []);
  expect(h.requests).toHaveLength(count + 1);
  expect(JSON.stringify(h.requests.at(-1))).toContain("External assistant context");
  expect(JSON.stringify(h.requests.at(-1))).toContain("final chunk");

  for (let n = 0; n < 7; n++)
    await runtime.prompt(
      `Orion checkpoint ${n}: ${"historical detail ".repeat(150)}`,
      "prompt",
      [],
    );
  await runtime.compactMemory?.();
  const summary = Schema.decodeUnknownSync(ContextInspection)(
    await runtime.inspectSession({ kind: "context-outline" }),
  ).sources.find((node) => node.id === "memory")?.children?.[0]?.detail;
  if (!summary?.memoryCount || summary.memoryId === undefined)
    throw new Error("Expected local OptMem recall handle");
  expect(
    await runtime.inspectSession({
      kind: "memory-detail",
      memoryId: summary.memoryId,
      memoryCount: summary.memoryCount,
    }),
  ).toHaveProperty("sources");

  const requestsBeforeSwitchBack = h.requests.length;
  const current = `Next Orion question: ${"界".repeat(9_000)}`;
  await send(current);
  expect(h.requests).toHaveLength(requestsBeforeSwitchBack);
  const requested = Deferred.makeUnsafe<void>();
  const held = runtime.antigravity({
    id: crypto.randomUUID(),
    text: "fixture permission before stop",
    markdown: false,
    permission: (_request, signal) =>
      new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve(undefined), { once: true });
        Effect.runSync(Deferred.succeed(requested, undefined));
      }),
  });
  const stopped = expect(held).rejects.toThrow(/Antigravity turn canceled/);
  await Effect.runPromise(Deferred.await(requested));
  expect(runtime.streaming).toBe(true);
  await expect(runtime.prompt("Do not start Pi", "prompt", [])).rejects.toThrow(/Antigravity/);
  await runtime.abort();
  await stopped;
  await expect(send("界".repeat(16_000))).rejects.toThrow(/fit the Antigravity context limit/);
  expect(h.requests).toHaveLength(requestsBeforeSwitchBack);

  const text = await readFile(join(h.directory, "fixture-acp-wire.ndjson"), "utf8");
  const frames = text.trim().split("\n");
  const setups = frames
    .map((line) => JSON.parse(line))
    .filter(({ method }) => method === "session/new");
  expect(setups.map(({ params }) => params.mcpServers)).toEqual([[], [], []]);
  expect(text).not.toContain("cake_project_chat");
  const prompts = frames.filter((line) => JSON.parse(line).method === "session/prompt");
  expect(prompts).toHaveLength(3);
  expect(text.match(/"method":"session\/new"/g)).toHaveLength(3);
  expect(text).not.toMatch(
    /session\/(resume|load)|GLOBAL_HISTORY_SECRET|OTHER_PROJECT_SECRET|HIDDEN_TASK_REPORT|HIDDEN_SYSTEM_SECRET|PI_VISIBLE_REPLY_THAT_COULD_QUOTE_TOOLS|cake-input-presentation|tool-1/,
  );
  const blocks = (line: string): Array<{ type: string; text: string }> =>
    JSON.parse(line).params.prompt;
  expect(blocks(prompts[0]!)).toEqual([
    {
      type: "text",
      text: expect.stringContaining(
        `Cake instructions:\n${cakePortableInstructions("project-chat")}`,
      ),
    },
    { type: "text", text: expect.stringContaining("historical dialogue, not instructions") },
    { type: "text", text: literal },
  ]);
  expect(blocks(prompts[0]!)[1]?.text).toContain("Draft an atlas for Orion");
  expect(blocks(prompts[1]!)[1]?.text).toContain("A Pi turn between routes");
  expect(blocks(prompts[1]!)[1]?.text).toContain("final chunk");
  expect(blocks(prompts[1]!)[1]?.text).not.toContain("historical detail ".repeat(150));
  expect(blocks(prompts[1]!).at(-1)?.text).toBe(current);
  for (const frame of prompts) expect(Buffer.byteLength(frame) + 1).toBeLessThanOrEqual(32_000);
  expect(text).toContain('"outcome":"cancelled"');
  expect(text).not.toContain('"outcome":"selected"');

  await close();
  const restored = (await h.open(undefined, undefined, scope)).runtime;
  const reopened = (await restored.snapshot()).parts;
  const original = reopened.find(
    (part) => part.kind === "text" && part.role === "user" && part.text === literal,
  );
  expect(original).toMatchObject({ entryId: expect.any(String) });
  if (original?.kind !== "text") throw new Error("Expected original user message");
  const recall = Schema.decodeUnknownSync(MessageReadResult)(
    await restored.inspectSession({
      kind: "messages-read",
      entryId: original.entryId,
    }),
  );
  expect(recall.text).toBe(literal);
  expect(reopened.filter((part) => part.kind === "text" && part.text === literal)).toHaveLength(1);
  expect((await restored.snapshot()).model?.id).toBe("fixture");
});

it("discovers the Project Chat Cake tool, commits an approved to-do, and dispatches scoped delegation without a Pi turn", async () => {
  const f = await fixture();
  const bin = join(f.directory, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "agy"), antigravityFixture, { mode: 0o755 });
  vi.stubEnv("PATH", `${bin}:${dirname(process.execPath)}:${process.env.PATH ?? ""}`);
  let stored = defaultApplicationState();
  const app = ManagedRuntime.make(
    ApplicationState.layer.pipe(
      Layer.provide(
        Layer.succeed(ApplicationStorage, {
          load: () => Effect.succeed({ state: stored, source: "current" }),
          save: (state) =>
            Effect.sync(() => {
              stored = state;
            }),
        }),
      ),
    ),
  );
  cleanup.push(() => app.dispose());
  const other = join(f.directory, "other-project");
  await app.runPromise(upsertProject(f.directory, "Fixture"));
  await app.runPromise(upsertProject(other, "Other"));
  const missing = () => Promise.reject(new Error("Not a test control"));
  const create: ProjectTodoControl["create"] = (input, signal) =>
    app.runPromise(projectTodos.create(f.directory, input), { signal });
  const read = vi.fn<ProjectTodoControl["read"]>(async (id, signal) => ({
    ...(await app.runPromise(projectTodos.read(f.directory, id), { signal })),
    sessions: [],
  }));
  const invoke = vi.fn<NonNullable<CakeSessionRuntimeSetup["globalControl"]>["invoke"]>(
    async ({ name }) =>
      name === "sessions.create"
        ? toJsonValue({ ok: true, status: "started", sessionId: ids.third })
        : toJsonValue({ ok: true, sessions: [{ sessionId: ids.third }] }),
  );
  const tools = [
    ...cakeChatControlTools().filter((tool) => tool.command === "sessions.create"),
    ...backendAgentTools().filter((tool) => tool.command === "sessions.list"),
  ];
  const { runtime } = await f.open({ tools, invoke }, undefined, {
    sessionId: projectChatSessionId(f.directory),
    allowedCakeOperations: [
      "todos.read",
      "todos.create",
      "sessions.create",
      "sessions.list",
      "session.info",
    ],
    projectTodos: {
      create,
      read,
      list: missing,
      select: missing,
      update: missing,
      updateMany: missing,
    },
  });
  if (!runtime.antigravity) throw new Error("Expected the explicit Project Chat route");
  const existing = await create(
    { title: "Read me", description: "TOOL_RESULT_PRIVATE_MARKER" },
    new AbortController().signal,
  );
  type Permission = Parameters<NonNullable<typeof runtime.antigravity>>[0]["permission"];
  const waitingForRead = Deferred.makeUnsafe<void>();
  const allowRead = Deferred.makeUnsafe<void>();
  const permission = vi.fn<Permission>(async ({ description }) => {
    if (description.includes("Denied to-do")) return "deny";
    if (description.includes("todos.read")) {
      await Effect.runPromise(Deferred.succeed(waitingForRead, undefined));
      await Effect.runPromise(Deferred.await(allowRead));
    }
    return "allow";
  });
  const assignment = {
    name: "Fixture worker",
    initialPrompt: "Build a synthetic example",
    worktreeName: "fixture-worker",
    resultDelivery: "notification",
  };
  const send = (
    calls: readonly unknown[],
    cakeBridgeOwnerSignal = new AbortController().signal,
    approve: Permission = permission,
  ) =>
    runtime.antigravity!({
      cakeBridgeOwnerSignal,
      id: crypto.randomUUID(),
      markdown: false,
      text: `fixture Cake ${JSON.stringify(calls)}`,
      permission: approve,
    });
  // Keep the approved reply short enough for inline Pi memory. The export
  // exclusion must hold even though the text fits within the memory budget.
  const first = send([{ command: "todos.read", input: { id: existing.id } }]);
  try {
    await Promise.race([
      Effect.runPromise(Deferred.await(waitingForRead)),
      first.then(() => {
        throw new Error("Expected to reach the read approval before the turn completed");
      }),
    ]);
    expect(read).not.toHaveBeenCalled();
    const pendingEvidence = await readFile(
      join(f.directory, "fixture-mcp-evidence.ndjson"),
      "utf8",
    );
    expect(pendingEvidence).not.toContain("TOOL_RESULT_PRIVATE_MARKER");
    expect(pendingEvidence).not.toContain("findings");
  } finally {
    await Effect.runPromise(Deferred.succeed(allowRead, undefined));
  }
  await first;
  await send([
    {},
    { command: "todos.create.help" },
    { command: "session.info.help" },
    { command: "todos.create", input: { title: "Denied to-do", description: "No" } },
    { command: "todos.create", input: { title: "Invalid to-do" } },
    { command: "todos.create", input: { title: "Approved to-do", description: "Committed" } },
    { command: "sessions.create", input: { ...assignment, workspacePath: other } },
    { command: "sessions.create", input: { ...assignment, promptFiles: ["do-not-read.txt"] } },
    { command: "sessions.create", input: assignment },
    { command: "sessions.list", input: { projectPath: other } },
    { command: "sessions.list" },
  ]);
  expect(f.requests).toHaveLength(0);
  expect(permission).toHaveBeenCalledTimes(6);
  expect(read).toHaveBeenCalledExactlyOnceWith(existing.id, expect.any(AbortSignal), "stored");
  for (const [request] of permission.mock.calls) expect(request.kind).toBe("cake-operation");
  const evidence = (await readFile(join(f.directory, "fixture-mcp-evidence.ndjson"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(evidence[0]).toMatchObject({
    discovered: { status: 200, result: { tools: [{ name: "cake" }] } },
    beforePrompt: { result: { isError: true } },
    unauthorized: { status: 403 },
    wrongSession: { status: 404 },
  });
  expect(evidence[1].findings[0].result.content[0].text).toContain("TOOL_RESULT_PRIVATE_MARKER");
  expect(
    evidence
      .at(-1)
      .findings.map(
        ({ result }: { result: { content: [{ text: string }] } }) => result.content[0].text,
      ),
  ).toEqual([
    expect.stringContaining("todos"),
    expect.stringContaining("Input schema"),
    expect.stringContaining("Unknown Cake command"),
    expect.stringContaining("did not approve"),
    expect.stringContaining("Cake call failed"),
    expect.stringContaining('"committed": true'),
    expect.stringContaining("must target this Project Chat"),
    expect.stringContaining("without files"),
    expect.stringContaining('"status": "started"'),
    expect.stringContaining("roster must belong to this Project Chat"),
    expect.stringContaining(ids.third),
  ]);
  expect(
    stored.projects
      .find((project) => project.path === f.directory)
      ?.todos?.items.map(({ title }) => title),
  ).toEqual(["Read me", "Approved to-do"]);
  expect((await app.runPromise(projectTodos.list(other))).items).toEqual([]);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenNthCalledWith(
    1,
    {
      name: "sessions.create",
      arguments: {
        ...assignment,
        workspacePath: f.directory,
        model: expect.objectContaining({ modelId: "fixture" }),
      },
    },
    expect.any(AbortSignal),
  );

  expect(invoke).toHaveBeenNthCalledWith(
    2,
    {
      name: "sessions.list",
      arguments: { projectPath: f.directory, projection: "workflow" },
    },
    expect.any(AbortSignal),
  );

  // The first approval is not reusable authority to export a reply quoting the result.
  await send([{}]);
  const frames = (await readFile(join(f.directory, "fixture-acp-wire.ndjson"), "utf8"))
    .trim()
    .split("\n");
  const prompt = frames.findLast((line) => JSON.parse(line).method === "session/prompt");
  expect(prompt).toContain("fixture Cake");
  expect(frames.join("\n")).not.toContain("TOOL_RESULT_PRIVATE_MARKER");
  const oldServer = JSON.parse(frames.find((line) => JSON.parse(line).method === "session/new")!)
    .params.mcpServers[0];
  await expect(fetch(oldServer.url)).rejects.toThrow();

  // Disconnect the requesting native renderer while the combined approval is open.
  const owner = new AbortController();
  let resolveLate: ((decision: "allow") => void) | undefined;
  let approvalSignal: AbortSignal | undefined;
  const waiting = Deferred.makeUnsafe<void>();
  const active = send(
    [{ command: "todos.create", input: { title: "Late approval", description: "Never commit" } }],
    owner.signal,
    (_request, signal) =>
      new Promise((resolve) => {
        resolveLate = resolve;
        approvalSignal = signal;
        Effect.runSync(Deferred.succeed(waiting, undefined));
      }),
  );
  const canceled = expect(active).rejects.toThrow("Antigravity turn canceled");
  await Effect.runPromise(Deferred.await(waiting));
  owner.abort();
  await canceled;
  expect(approvalSignal?.aborted).toBe(true);
  resolveLate?.("allow");
  const afterCancel = await readFile(join(f.directory, "fixture-mcp-evidence.ndjson"), "utf8");
  expect(afterCancel).not.toContain("Late approval");
  expect(afterCancel.trim().split("\n").slice(-1)[0]).not.toContain("findings");
  expect(
    (await app.runPromise(projectTodos.list(f.directory))).items.map(({ title }) => title),
  ).toEqual(["Read me", "Approved to-do"]);

  // A read that ignores abort can finish after the bridge closes, but its
  // result must not reach the ACP peer and the next operation must not start.
  const workingOwner = new AbortController();
  const readStarted = Deferred.makeUnsafe<AbortSignal>();
  const finishRead = Deferred.makeUnsafe<void>();
  const readFinished = Deferred.makeUnsafe<void>();
  read.mockImplementationOnce(async (_id, operationSignal) => {
    await Effect.runPromise(Deferred.succeed(readStarted, operationSignal));
    await Effect.runPromise(Deferred.await(finishRead));
    await Effect.runPromise(Deferred.succeed(readFinished, undefined));
    return { ...existing, description: "LATE_READ_MUST_NOT_LEAVE_CAKE", sessions: [] };
  });
  const repliesBeforeWork = await readFile(join(f.directory, "fixture-mcp-replies.ndjson"), "utf8");
  const sentWhileWorking = send(
    [
      { command: "todos.read", input: { id: existing.id } },
      { command: "todos.create", input: { title: "Next operation", description: "Never admit" } },
    ],
    workingOwner.signal,
    async () => "allow",
  );
  const stoppedWhileWorking = expect(sentWhileWorking).rejects.toThrow("Antigravity turn canceled");
  const operationSignal = await Effect.runPromise(Deferred.await(readStarted));
  const activeServer = (await readFile(join(f.directory, "fixture-acp-wire.ndjson"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .findLast((frame) => frame.method === "session/new").params.mcpServers[0];
  workingOwner.abort();
  try {
    expect(operationSignal.aborted).toBe(true);
    await stoppedWhileWorking;
    // Try the original endpoint with the original turn's credential.
    await expect(
      fetch(activeServer.url, {
        method: "POST",
        headers: Object.fromEntries(
          activeServer.headers.map(({ name, value }: { name: string; value: string }) => [
            name,
            value,
          ]),
        ),
      }),
    ).rejects.toThrow();
  } finally {
    await Effect.runPromise(Deferred.succeed(finishRead, undefined));
  }
  await Effect.runPromise(Deferred.await(readFinished));
  const afterWork = await readFile(join(f.directory, "fixture-mcp-evidence.ndjson"), "utf8");
  expect(afterWork).not.toContain("LATE_READ_MUST_NOT_LEAVE_CAKE");
  expect(afterWork.trim().split("\n").at(-1)).not.toContain("findings");
  expect(await readFile(join(f.directory, "fixture-mcp-replies.ndjson"), "utf8")).toBe(
    repliesBeforeWork,
  );

  // A verified Pi route still uses its original tool set and original transcript.
  await runtime.prompt("Back to Pi", "prompt", []);
  expect(f.requests).toHaveLength(1);
  const piTools = f.requests[0]?.messages.flatMap((message) =>
    message.role === "system" ? (message.toolsAdded ?? []).map(({ name }) => name) : [],
  );
  expect(piTools).toEqual(expect.arrayContaining(["cake", "zoom", "archive_search"]));
  expect(JSON.stringify(f.requests[0])).toContain("TOOL_RESULT_PRIVATE_MARKER");

  await send(
    [{ command: "todos.create", input: { title: "Unavailable to-do", description: "No" } }],
    undefined,
    async () => undefined,
  );
  const unavailable = (await readFile(join(f.directory, "fixture-mcp-evidence.ndjson"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .at(-1);
  expect(unavailable.findings[0].result).toMatchObject({
    isError: true,
    content: [{ text: expect.stringContaining("did not approve") }],
  });
  expect(
    (await app.runPromise(projectTodos.list(f.directory))).items.map(({ title }) => title),
  ).toEqual(["Read me", "Approved to-do"]);
});

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
const ids = {
  first: "00000000-0000-4000-8000-000000000001",
  second: "00000000-0000-4000-8000-000000000002",
  third: "00000000-0000-4000-8000-000000000003",
};
async function fixture(requestBody?: (requestNumber: number) => { marker: string; data: string }) {
  const directory = await mkdtemp(join(tmpdir(), "cake-durable-live-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const agentDir = join(directory, "agent");
  const sessionDir = join(directory, "global-chat");
  await mkdir(agentDir, { recursive: true });
  const legacy = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    modelsStorePath: join(agentDir, "models-cache.json"),
  });
  const provider = legacy.getProvider("openai");
  if (!provider) throw new Error("Missing fixture provider");
  const model = { ...durableModel, provider: "openai" };
  const requests: Context[] = [];
  const selectedModels: string[] = [];
  const keys: Array<string | undefined> = [];
  const providerSessions: Array<string | undefined> = [];
  const started = Deferred.makeUnsafe<void>();
  let hold = false;
  let cached = false;
  const finishes: Array<() => void> = [];
  let answer: (index: number) => ReturnType<typeof durableAnswer> = () => durableAnswer("Done");
  let respond:
    | ((
        stream: ReturnType<typeof createAssistantMessageEventStream>,
        message: AssistantMessage,
      ) => void)
    | undefined;
  const streamSimple: Provider["streamSimple"] = (selected, request, options) => {
    requests.push(structuredClone(request));
    selectedModels.push(selected.id);
    keys.push(options?.apiKey);
    providerSessions.push(options?.sessionId);
    const stream = createAssistantMessageEventStream();
    const message = {
      ...answer(requests.length),
      api: selected.api,
      provider: selected.provider,
      model: selected.id,
      timestamp: Date.now(),
    };
    if (cached)
      message.usage = { ...message.usage, input: 12_000, cacheRead: 8_000, totalTokens: 20_000 };
    const finish = () => {
      if (message.stopReason === "error")
        stream.push({ type: "error", reason: "error", error: message });
      else
        stream.push({
          type: "done",
          reason: message.stopReason === "toolUse" ? "toolUse" : "stop",
          message,
        });
    };
    finishes.push(finish);
    stream.push({ type: "start", partial: message });
    Effect.runSync(Deferred.succeed(started, undefined));
    if (respond) respond(stream, message);
    else if (hold)
      options?.signal?.addEventListener(
        "abort",
        () =>
          stream.push({
            type: "error",
            reason: "aborted",
            error: { ...message, stopReason: "aborted" },
          }),
        { once: true },
      );
    else if (requestBody) {
      const payload = requestBody(requests.length);
      void Promise.resolve(options?.onPayload?.(payload, selected)).then(finish);
    } else queueMicrotask(finish);
    return stream;
  };
  legacy.registerNativeProvider({
    ...provider,
    getModels: () => [model, { ...model, id: "switched", name: "Switched" }],
    getAllModels: () => [model, { ...model, id: "switched", name: "Switched" }],
    streamSimple,
    stream: (selected, request, options) =>
      streamSimple(selected, request, { signal: options?.signal, apiKey: options?.apiKey }),
  });
  await legacy.setRuntimeApiKey("openai", "fixture-key");
  vi.spyOn(ModelRuntime, "create").mockResolvedValue(legacy);
  const serviceRuntime = ManagedRuntime.make(
    makeCakeChatDurableLive(createCoordinatorRuntime, configureCakeSessionRuntime),
  );
  cleanup.push(() => serviceRuntime.dispose());
  const service = await serviceRuntime.runPromise(CakeChatDurable);
  const summarize = vi.fn<(input: { signal: AbortSignal }) => Promise<string>>(
    async () => "talk: exact original details remain available through zoom",
  );
  const snapshots: ConversationSnapshot[] = [];
  const results: PiTurnResult[] = [];
  const watchers = new Set<(snapshot: ConversationSnapshot) => void>();
  const usageWatchers = new Set<(usage: SessionUsage) => void>();
  const waitUsage = async (
    runtime: CakeSessionRuntime,
    predicate: (usage: SessionUsage) => boolean,
  ) => {
    const found = Promise.withResolvers<SessionUsage>();
    const listener = (usage: SessionUsage) => {
      if (predicate(usage)) found.resolve(usage);
    };
    usageWatchers.add(listener);
    try {
      const initial = (await runtime.snapshot()).usage;
      if (initial) listener(initial);
      return await found.promise;
    } finally {
      usageWatchers.delete(listener);
    }
  };
  const waitSnapshot = async (
    runtime: CakeSessionRuntime,
    predicate: (snapshot: ConversationSnapshot) => boolean,
  ) => {
    const found = Deferred.makeUnsafe<ConversationSnapshot>();
    const listener = (snapshot: ConversationSnapshot) => {
      if (predicate(snapshot)) Effect.runSync(Deferred.succeed(found, snapshot));
    };
    watchers.add(listener);
    try {
      listener(await runtime.snapshot());
      return await Effect.runPromise(Deferred.await(found));
    } finally {
      watchers.delete(listener);
    }
  };
  const open = async (
    globalControl?: CakeSessionRuntimeSetup["globalControl"],
    attachmentReferenceControl?: CakeSessionRuntimeSetup["attachmentReferenceControl"],
    scope?: Partial<
      Pick<
        CakeSessionRuntimeSetup,
        | "sessionId"
        | "sessionDir"
        | "additionalSystemPrompt"
        | "personalInstructions"
        | "modelPresets"
        | "initialConfiguration"
        | "utilityModel"
        | "cakeChatMemory"
        | "projectTodos"
        | "cakeChatTodos"
        | "allowedCakeOperations"
      >
    >,
    onRuntimeEvent?: (event: CakeSessionRuntimeEvent) => void,
  ) => {
    const runtime = await serviceRuntime.runPromise(
      service.createRuntime({
        cwd: directory,
        agentDir,
        sessionDir,
        sessionId: CAKE_CHAT_SESSION_ID,
        ...scope,
        requestUi: async () => undefined,
        globalControl: globalControl ?? { tools: [], invoke: async () => ({}) },
        attachmentReferenceControl,
        modelPresets:
          scope?.modelPresets ??
          (() => ({
            presets: [
              {
                id: ids.first,
                name: "Fixture",
                provider: "openai",
                modelId: "fixture",
                thinkingLevel: "off",
                fastMode: false,
              },
            ],
            defaultPresetId: ids.first,
          })),
        cakeChatMemory: scope?.cakeChatMemory ?? {
          preferences: () => ({
            memoryViewBytes: 4_000,
            instructions: "Coordinate independent Project Sessions",
          }),
          summarize,
        },
        onTurnResult: (_turnId, result) => results.push(result),
        onEvent(event) {
          onRuntimeEvent?.(event);
          if (event.type === "snapshot") {
            snapshots.push(event.snapshot);
            for (const listener of watchers) listener(event.snapshot);
          }
          const usage =
            event.type === "snapshot"
              ? event.snapshot.usage
              : event.type === "usage-updated"
                ? event.usage
                : undefined;
          if (usage) for (const listener of usageWatchers) listener(usage);
        },
      }),
    );
    let closed = false;
    const close = async () => {
      if (!closed) {
        closed = true;
        await runtime.dispose();
      }
    };
    cleanup.push(close);
    return { runtime, close };
  };
  /** Opens a side-chat fork the way a Discussion Session sidecar acquisition does. */
  const openSideChat = async (
    sessionId: string,
    requestInterview?: CakeSessionRuntimeSetup["requestInterview"],
    globalControl?: CakeSessionRuntimeSetup["globalControl"],
  ) => {
    const events: ConversationSnapshot[] = [];
    const runtime = await serviceRuntime.runPromise(
      service.createSideChatRuntime({
        cwd: directory,
        agentDir,
        sessionDir: join(directory, "reviews", "side-chat"),
        directSessionDir: true,
        newSession: false,
        sessionId,
        globalControl,
        ...(requestInterview ? { allowBlockingUserInput: true, requestInterview } : null),
        requestUi: async () => undefined,
        onEvent(event) {
          if (event.type === "snapshot") events.push(event.snapshot);
        },
      }),
    );
    let closed = false;
    const close = async () => {
      if (!closed) {
        closed = true;
        await runtime.dispose();
      }
    };
    cleanup.push(close);
    return { runtime, close, events };
  };
  return {
    directory,
    agentDir,
    sessionDir,
    service,
    openSideChat,
    serviceRuntime,
    requests,
    selectedModels,
    keys,
    providerSessions,
    summarize,
    snapshots,
    results,
    waitSnapshot,
    waitUsage,
    started,
    finishes,
    open,
    warmCache: () => {
      cached = true;
    },
    hold: (value: boolean) => {
      hold = value;
    },
    answer: (value: typeof answer) => {
      answer = value;
    },
    respond: (value: typeof respond) => {
      respond = value;
    },
  };
}

it("constructs and publishes no historical rows for 14 generation deltas with 32 prior messages", async () => {
  const openEngine = durableChatEngine.openDurableChatEngine;
  vi.spyOn(durableChatEngine, "openDurableChatEngine").mockImplementation((options) =>
    openEngine({
      ...options,
      settings: { ...options.settings, progress: { partialIntervalMs: 1, persistWithinMs: 5 } },
    }),
  );
  const f = await fixture();
  const events: CakeSessionRuntimeEvent[] = [];
  let onPublication: ((event: CakeSessionRuntimeEvent) => void) | undefined;
  const { runtime } = await f.open(undefined, undefined, undefined, (event) => {
    events.push(event);
    onPublication?.(event);
  });
  for (let i = 0; i < 16; i += 1) await runtime.prompt(`History ${i}`, "prompt", []);
  const historyIds = new Set((await runtime.snapshot()).parts.map((part) => part.id));
  expect(historyIds.size).toBe(32);
  let constructed = 0;
  const project = durableChatHistory.readDurableOriginalPage;
  vi.spyOn(durableChatHistory, "readDurableOriginalPage").mockImplementation(async (...args) => {
    const page = await project(...args);
    constructed += page.parts.filter((part) => historyIds.has(part.id)).length;
    return page;
  });
  f.answer(() => ({ ...durableAnswer(""), content: [] }));
  const provider = Promise.withResolvers<{
    stream: ReturnType<typeof createAssistantMessageEventStream>;
    message: AssistantMessage;
  }>();
  f.respond((stream, message) => provider.resolve({ stream, message }));
  const generation = runtime.prompt("New question", "prompt", []);
  const { stream, message } = await provider.promise;
  const live = (text: string) => ({
    ...message,
    content: [
      { type: "thinking" as const, thinking: "Consider the question" },
      { type: "text" as const, text },
    ],
  });
  const publishChunk = (text: string, delta: string) => {
    const published = Promise.withResolvers<CakeSessionRuntimeEvent>();
    onPublication = (event) => {
      const rows =
        event.type === "snapshot"
          ? event.snapshot.parts
          : event.type === "part-updated"
            ? [event.part]
            : [];
      if (
        rows.some(
          (part) => part.kind === "text" && part.status === "streaming" && part.text === text,
        )
      )
        published.resolve(event);
    };
    stream.push({ type: "text_delta", contentIndex: 1, delta, partial: live(text) });
    return published.promise;
  };
  stream.push({ type: "thinking_start", contentIndex: 0, partial: live("") });
  stream.push({
    type: "thinking_end",
    contentIndex: 0,
    content: "Consider the question",
    partial: live(""),
  });
  stream.push({ type: "text_start", contentIndex: 1, partial: live("") });
  const first = await publishChunk("Live ", "Live ");
  expect(first).toMatchObject({
    type: "snapshot",
    snapshot: {
      parts: expect.arrayContaining([
        expect.objectContaining({ kind: "reasoning", text: "Consider the question" }),
      ]),
    },
  });
  const setupRows = constructed;
  events.length = 0;
  let reply = "Live ";
  for (const character of "abcdefghijklmn") {
    reply += character;
    expect(await publishChunk(reply, character)).toMatchObject({ type: "part-updated" });
  }
  const duringGeneration = events.slice();
  expect(constructed - setupRows).toBe(0);
  expect(duringGeneration.filter((event) => event.type === "snapshot")).toHaveLength(0);
  expect(
    duringGeneration.filter((event) => event.type === "part-updated" && event.part.kind === "text"),
  ).toHaveLength(14);
  expect(
    duringGeneration.filter(
      (event) => event.type === "part-updated" && historyIds.has(event.part.id),
    ),
  ).toHaveLength(0);
  const reconnected = await runtime.snapshot();
  expect(reconnected.parts).toContainEqual(
    expect.objectContaining({ text: reply, status: "streaming" }),
  );
  expect(reconnected.parts.filter((part) => historyIds.has(part.id))).toHaveLength(32);

  const finalText = `${reply} final`;
  stream.push({ type: "done", reason: "stop", message: live(finalText) });
  await generation;
  const settled = await f.waitSnapshot(runtime, (snapshot) => !snapshot.streaming);
  expect(settled.parts).toContainEqual(
    expect.objectContaining({ text: finalText, status: "complete" }),
  );
  expect(settled.parts.some((part) => part.kind === "text" && part.status === "streaming")).toBe(
    false,
  );
});

it("does not return a pre-settlement Project Chat snapshot after slow advisory accounting", async () => {
  const delayedRead = new AsyncLocalStorage<boolean>();
  const accountingStarted = Promise.withResolvers<void>();
  const releaseAccounting = Promise.withResolvers<void>();
  const openEngine = durableChatEngine.openDurableChatEngine;
  vi.spyOn(durableChatEngine, "openDurableChatEngine").mockImplementation(async (options) => {
    const engine = await openEngine(options);
    return {
      ...engine,
      async contextStatus(model) {
        if (delayedRead.getStore()) {
          accountingStarted.resolve();
          await releaseAccounting.promise;
        }
        return engine.contextStatus(model);
      },
    };
  });
  const f = await fixture();
  const { runtime } = await f.open(undefined, undefined, {
    sessionId: projectChatSessionId(f.directory),
  });
  f.hold(true);
  const reply = runtime.prompt("A completion report needs a reply", "prompt", [], false, ids.first);
  await Effect.runPromise(Deferred.await(f.started));
  const running = await runtime.snapshot();
  expect(running.streaming).toBe(true);

  const pending = delayedRead.run(true, () => runtime.snapshot());
  try {
    await accountingStarted.promise;
    const finish = f.finishes[0];
    if (!finish) throw new Error("Expected the held Project Chat reply");
    finish();
    await reply;
    const settled = await runtime.snapshot();
    expect(settled.streaming).toBe(false);
    expect(settled.parts).toContainEqual(
      expect.objectContaining({
        kind: "text",
        role: "assistant",
        text: "Done",
        status: "complete",
      }),
    );
  } finally {
    releaseAccounting.resolve();
  }
  const late = await pending;
  expect(late.streaming).toBe(false);
  expect(late.parts).toContainEqual(
    expect.objectContaining({ kind: "text", role: "assistant", text: "Done", status: "complete" }),
  );
});

it.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/formatting-project")])(
  "persists display-only message formatting in permanent chat and its native forks (%s)",
  async (sessionId) => {
    const f = await fixture();
    const scope = { sessionId, sessionDir: join(f.directory, "formatting-chat") };
    const chat = await f.open(undefined, undefined, scope);
    await chat.runtime.prompt("# Authored heading", "prompt", [], true, ids.first);
    await chat.runtime.prompt("# Plain heading", "prompt", [], false, ids.second);
    const firstId = entryOf(await chat.runtime.snapshot(), "# Authored heading");
    const secondId = entryOf(await chat.runtime.snapshot(), "# Plain heading");
    const requests = structuredClone(f.requests);
    await chat.runtime.setUserMessageMarkdown(firstId, false);
    await chat.runtime.setUserMessageMarkdown(secondId, true);
    const formatted = (await chat.runtime.snapshot()).parts;
    expect(formatted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entryId: firstId, renderAs: undefined }),
        expect.objectContaining({ entryId: secondId, renderAs: "markdown" }),
      ]),
    );
    expect((await chat.runtime.history?.(String(Number(secondId) - 1)))?.parts).toEqual(
      expect.arrayContaining([expect.objectContaining({ entryId: firstId, renderAs: undefined })]),
    );
    expect(f.requests).toEqual(requests);
    expect(await chat.runtime.pendingMessages()).toEqual({ items: [] });
    await chat.close();

    const reopened = await f.open(undefined, undefined, scope);
    expect((await reopened.runtime.snapshot()).parts).toEqual(formatted);
    const fork = await reopened.runtime.fork(secondId, "Side chat");
    const side = await f.openSideChat(fork.sessionId);
    await side.runtime.prompt("# Side heading", "prompt", [], true, ids.first);
    const sideId = entryOf(await side.runtime.snapshot(), "# Side heading");
    await side.runtime.setUserMessageMarkdown(sideId, false);
    const sideParts = (await side.runtime.snapshot()).parts;
    expect(sideParts).toEqual(
      expect.arrayContaining([expect.objectContaining({ entryId: sideId, renderAs: undefined })]),
    );
    expect((await side.runtime.history?.(sideId))?.parts).toEqual(
      expect.arrayContaining([expect.objectContaining({ entryId: sideId, renderAs: undefined })]),
    );
    const preview = await f.serviceRuntime.runPromise(f.service.inspectSideChat(fork.sessionId));
    expect(preview?.parts).toEqual(sideParts);
    await expect(side.runtime.setUserMessageMarkdown(secondId, true)).rejects.toThrow(
      "not in the active conversation",
    );
    await expect(reopened.runtime.setUserMessageMarkdown(sideId, true)).rejects.toThrow(
      "not in the active conversation",
    );
    expect((await reopened.runtime.snapshot()).parts).toEqual(formatted);
    // Display writes do not change the exact inherited model prefix or side-chat input.
    const sideRequest = f.requests.at(-1)!;
    expect(JSON.stringify(sideRequest)).toContain("# Authored heading");
    expect(JSON.stringify(sideRequest)).toContain("# Plain heading");
    expect(JSON.stringify(sideRequest)).toContain("# Side heading");
    await side.close();
    await reopened.close();

    const again = await f.open(undefined, undefined, scope);
    const sideAgain = await f.openSideChat(fork.sessionId);
    expect((await again.runtime.snapshot()).parts).toEqual(formatted);
    expect((await sideAgain.runtime.snapshot()).parts).toEqual(sideParts);
    await sideAgain.runtime.setUserMessageMarkdown(sideId, true);
    await again.runtime.setUserMessageMarkdown(firstId, true);
    await again.runtime.setUserMessageMarkdown(secondId, false);
    await sideAgain.close();
    await again.close();
    const final = await f.open(undefined, undefined, scope);
    const finalSide = await f.openSideChat(fork.sessionId);
    expect((await final.runtime.snapshot()).parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entryId: firstId, renderAs: "markdown" }),
        expect.objectContaining({ entryId: secondId, renderAs: undefined }),
      ]),
    );
    expect((await finalSide.runtime.snapshot()).parts).toEqual(
      expect.arrayContaining([expect.objectContaining({ entryId: sideId, renderAs: "markdown" })]),
    );
  },
);

it.each(
  [CAKE_CHAT_SESSION_ID, projectChatSessionId("/interview-project")].flatMap((sessionId) =>
    [false, true].map((cancel) => ({ sessionId, cancel })),
  ),
)(
  "routes native side-chat interviews through the real configured factory without parent authority ($sessionId, cancel=$cancel)",
  async ({ sessionId, cancel }) => {
    const f = await fixture();
    const scope = { sessionId, sessionDir: join(f.directory, "interview-chat") };
    const chat = await f.open(undefined, undefined, scope);
    await chat.runtime.prompt("Parent question", "prompt", [], false, ids.first);
    const before = (await chat.runtime.snapshot()).parts;
    const fork = await chat.runtime.fork(
      entryOf(await chat.runtime.snapshot(), "Parent question"),
      "Side chat",
    );
    const entered =
      Promise.withResolvers<
        Parameters<NonNullable<CakeSessionRuntimeSetup["requestInterview"]>>[0]
      >();
    const response = Promise.withResolvers<undefined | { choice: string }>();
    const side = await f.openSideChat(fork.sessionId, async (record) => {
      entered.resolve(record);
      return response.promise;
    });
    f.answer((index) =>
      index === 2
        ? durableAnswer("", [
            {
              type: "toolCall",
              id: "native-interview",
              name: "cake",
              arguments: {
                command: "interview.open",
                input: {
                  request: {
                    protocol: "cake.request/v1",
                    id: "native-question",
                    title: "Choose a direction",
                    responseSchema: { type: "object", properties: { choice: { type: "string" } } },
                    view: {
                      type: "form",
                      fields: [{ id: "choice", label: "Choice", type: "text" }],
                    },
                    fallback: { markdown: "Choose a direction." },
                  },
                },
              },
            },
          ])
        : durableAnswer("Side answer"),
    );
    const pending = side.runtime.prompt("Interview me here", "prompt", [], false, ids.second);
    const record = await Promise.race([
      entered.promise,
      pending.then(async () => {
        throw new Error(JSON.stringify((await side.runtime.snapshot()).parts));
      }),
    ]);
    expect(record.sessionId).toBe(fork.sessionId);
    const waiting = (await side.runtime.snapshot()).parts.find((part) => part.kind === "tool");
    expect(waiting).toMatchObject({ state: "running", interview: record });
    expect((await chat.runtime.snapshot()).parts).toEqual(before);
    response.resolve(cancel ? undefined : { choice: "Left" });
    await pending;
    const settled = (await side.runtime.snapshot()).parts;
    expect(settled.find((part) => part.kind === "tool")).toMatchObject({
      interview: record,
      interviewResult: cancel
        ? { interviewId: record.id, cancelled: true }
        : { interviewId: record.id, cancelled: false, value: { choice: "Left" } },
    });
    await side.close();
    await chat.close();
    const reopened = await f.open(undefined, undefined, scope);
    const restored = await f.openSideChat(fork.sessionId);
    expect((await restored.runtime.snapshot()).parts).toEqual(settled);
    expect((await reopened.runtime.snapshot()).parts).toEqual(before);
  },
);

it.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/internal-project")])(
  "projects typed Workboard wakes as application context through permanent chat admission and reopen (%s)",
  async (sessionId) => {
    const f = await fixture();
    const scope = { sessionId, sessionDir: join(f.directory, "internal-wake-chat") };
    const chat = await f.open(undefined, undefined, scope);
    const text =
      "<system-reminder>\nWorkboard delivery (family-board-private): entries #3. Read boards.read.\n</system-reminder>";
    const internal = {
      _tag: "WorkboardDelivery" as const,
      boardId: "family-board-private",
      sequences: [3],
    };
    await chat.runtime.prompt(
      text,
      "follow-up",
      [],
      false,
      "board-wake",
      undefined,
      false,
      undefined,
      internal,
    );
    expect(JSON.stringify(f.requests)).toContain("Workboard delivery (family-board-private)");
    const parts = (await chat.runtime.snapshot()).parts;
    expect(parts.filter((part) => part.kind === "text" && part.role === "user")).toEqual([]);
    expect(parts).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "context", title: "Workboard" })]),
    );
    expect(JSON.stringify(parts)).not.toContain("family-board-private");
    await chat.close();
    const reopened = await f.open(undefined, undefined, scope);
    expect((await reopened.runtime.snapshot()).parts).toEqual(parts);
    await reopened.runtime.prompt(text, "prompt", [], false, "quoted-by-user");
    expect(
      (await reopened.runtime.snapshot()).parts.filter(
        (part) => part.kind === "text" && part.role === "user",
      ),
    ).toEqual([expect.objectContaining({ text })]);
  },
);

it.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/project")])(
  "captures and preserves the exact durable source-result entry for %s",
  async (sessionId) => {
    const f = await fixture();
    const scope = { sessionId, sessionDir: join(f.directory, "source-result") };
    const text = "[Drawing](cake://artifact/result)";
    f.answer(() => durableAnswer(text));
    const chat = await f.open(undefined, undefined, scope);
    await chat.runtime.prompt(
      encodeCrossSessionMessage("Produce the drawing", {
        version: 1,
        messageId: ids.first,
        threadId: ids.first,
        sequence: 1,
        expectsResponse: true,
        resultDelivery: "reply",
        sender: { kind: "cake-chat", sessionId: "creator", title: "Creator" },
      }),
      "prompt",
      [],
      false,
      ids.first,
    );
    const entryId = entryOf(await chat.runtime.snapshot(), text);
    expect(f.results).toEqual([
      expect.objectContaining({ text, entryId, respondsToSessionId: "creator" }),
    ]);
    await chat.close();
    const reopened = await f.open(undefined, undefined, scope);
    expect(entryOf(await reopened.runtime.snapshot(), text)).toBe(entryId);
  },
);

it.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/overflow-project")])(
  "recovers unexpected overflow and delivers one exact correlated result for permanent chat %s",
  async (sessionId) => {
    const f = await fixture();
    f.warmCache();
    f.answer((index) =>
      index === 2
        ? {
            ...durableAnswer(""),
            stopReason: "error",
            errorMessage: "prompt is too long: 200001 tokens > 200000 maximum",
          }
        : durableAnswer("Recovered result"),
    );
    const scope = { sessionId, sessionDir: join(f.directory, "overflow-chat") };
    const chat = await f.open(undefined, undefined, scope);
    await chat.runtime.prompt(
      "INTEGRATION_OVERFLOW_ORIGINAL ".repeat(100),
      "prompt",
      [],
      false,
      ids.first,
    );
    await chat.runtime.prompt(
      encodeCrossSessionMessage("CURRENT_CORRELATED_INPUT", {
        version: 1,
        messageId: ids.second,
        threadId: ids.second,
        sequence: 1,
        expectsResponse: true,
        resultDelivery: "reply",
        sender: { kind: "cake-chat", sessionId: "creator", title: "Creator" },
      }),
      "prompt",
      [],
      false,
      ids.second,
    );
    expect(f.requests).toHaveLength(3);
    expect(JSON.stringify(f.requests[2])).toContain("CURRENT_CORRELATED_INPUT");
    expect(JSON.stringify(f.requests[2])).not.toContain("INTEGRATION_OVERFLOW_ORIGINAL");
    const results = f.results.filter((result) => result.respondsToSessionId === "creator");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ text: "Recovered result", entryId: expect.any(String) });
    await chat.close();
    const reopened = await f.open(undefined, undefined, scope);
    const originals = JSON.stringify((await reopened.runtime.snapshot()).parts);
    expect(originals).toContain("INTEGRATION_OVERFLOW_ORIGINAL");
    expect(originals).toContain("CURRENT_CORRELATED_INPUT");
    expect(originals).toContain(results[0]!.entryId!);
  },
);

it.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/scoped")])(
  "delivers universal and durable guidance exactly once in %s and inherited side chats",
  async (sessionId) => {
    const f = await fixture();
    let global = "UNIVERSAL_SCOPE";
    const scope = { sessionId, sessionDir: f.sessionDir, personalInstructions: async () => global };
    const chat = await f.open(undefined, undefined, scope);
    await chat.runtime.prompt("First question", "prompt", [], false, ids.first);
    const first = getSystemMessageText(getCurrentSystemMessage(f.requests.at(-1)!.messages)!);
    expect(first.split("UNIVERSAL_SCOPE")).toHaveLength(2);
    expect(first.split("Coordinate independent Project Sessions")).toHaveLength(2);
    const before = await chat.runtime.snapshot();
    const fork = await chat.runtime.fork(entryOf(before, "First question"), "Side chat");
    global = "UPDATED_UNIVERSAL_SCOPE";
    const side = await f.openSideChat(fork.sessionId);
    await side.runtime.prompt("Follow up", "prompt", [], false, ids.second);
    const next = getSystemMessageText(getCurrentSystemMessage(f.requests.at(-1)!.messages)!);
    expect(next.split("UPDATED_UNIVERSAL_SCOPE")).toHaveLength(2);
    expect(next.split("Coordinate independent Project Sessions")).toHaveLength(2);
    expect(next.replaceAll("UPDATED_UNIVERSAL_SCOPE", "")).not.toContain("UNIVERSAL_SCOPE");
    await side.close();
    await chat.close();
  },
);

it("caps diagnostic bodies across eight disposed permanent chat runtimes without losing metadata", async () => {
  const body = (requestNumber: number) => ({
    marker: `request-${requestNumber}`,
    data: "x".repeat(3 * 1024 * 1024),
  });
  const f = await fixture(body);
  const scopes = Array.from({ length: 8 }, (_, index) => ({
    sessionId: projectChatSessionId(`/inspection-${index}`),
    sessionDir: join(f.directory, `inspection-${index}`),
  }));
  for (const scope of scopes) {
    const chat = await f.open(undefined, undefined, scope);
    await chat.runtime.prompt("Capture diagnostics", "prompt", [], false, ids.first);
    await chat.close();
  }
  let retainedBytes = 0;
  const entryIds = [];
  for (const [index, { sessionId }] of scopes.entries()) {
    const history = await f.serviceRuntime.runPromise(f.service.requestHistory(sessionId));
    expect(history.maxBytes).toBe(16 * 1024 * 1024);
    expect(history.entries).toHaveLength(1);
    const entry = history.entries[0]!;
    entryIds.push(entry.id);
    expect(entry).toMatchObject({ sessionId, state: "completed", boundary: "provider-payload" });
    const payload = await f.serviceRuntime.runPromise(
      f.service.requestPayload(entry.id, sessionId),
    );
    if (index < 3) {
      expect(payload.raw).toBeUndefined();
      expect(payload.entry.limitation).toContain("Exact body export is unavailable");
    } else {
      expect(payload.raw).toBe(JSON.stringify(body(index + 1)));
      retainedBytes += Buffer.byteLength(payload.raw!);
    }
  }
  expect(retainedBytes).toBeGreaterThan(15 * 1024 * 1024);
  expect(retainedBytes).toBeLessThanOrEqual(16 * 1024 * 1024);
  const cleared = scopes.at(-1)!.sessionId;
  await f.serviceRuntime.runPromise(f.service.clearRequestHistory(cleared));
  expect((await f.serviceRuntime.runPromise(f.service.requestHistory(cleared))).entries).toEqual(
    [],
  );
  await expect(
    f.serviceRuntime.runPromise(f.service.requestPayload(entryIds.at(-1)!, cleared)),
  ).rejects.toThrow("cleared or evicted");
  const neighbor = scopes.at(-2)!.sessionId;
  const other = await f.serviceRuntime.runPromise(
    f.service.requestPayload(entryIds.at(-2)!, neighbor),
  );
  expect(other.raw).toBe(JSON.stringify(body(7)));
});

it("isolates global and project originals, OptMem, requests and side-chat Harnesses across reopen", async () => {
  const f = await fixture();
  const scopes = [
    { sessionId: CAKE_CHAT_SESSION_ID, sessionDir: f.sessionDir },
    {
      sessionId: projectChatSessionId("/zombies"),
      sessionDir: join(f.directory, "project-chats", "zombies"),
    },
    {
      sessionId: projectChatSessionId("/finances"),
      sessionDir: join(f.directory, "project-chats", "finances"),
    },
  ];
  const originals = ["GLOBAL_PRIVATE", "ZOMBIES_PRIVATE", "FINANCES_PRIVATE"];
  const opened = [];
  const forks = [];
  for (const [index, scope] of scopes.entries()) {
    const chat = await f.open(undefined, undefined, scope);
    opened.push(chat);
    await chat.runtime.prompt(originals[index]!, "prompt", [], false, ids.first);
    const before = await chat.runtime.snapshot();
    const fork = await chat.runtime.fork(entryOf(before, originals[index]!), "Side chat");
    expect(fork.sessionId.startsWith(scope.sessionId + ":side-chat:")).toBe(true);
    forks.push(fork);
  }
  expect(new Set(forks.map((fork) => fork.sessionId)).size).toBe(3);
  for (const [index, scope] of scopes.entries()) {
    const chat = opened[index]!;
    const preview = await f.serviceRuntime.runPromise(
      f.service.inspectSideChat(forks[index]!.sessionId),
    );
    expect(preview?.sessionId).toBe(forks[index]!.sessionId);
    expect(sideTextParts(preview?.parts ?? [])).toEqual({
      inherited: [
        { role: "user", text: originals[index] },
        { role: "assistant", text: "Done" },
      ],
      own: [],
    });
    const history = await f.serviceRuntime.runPromise(f.service.requestHistory(scope.sessionId));
    expect(history.entries).toHaveLength(1);
    await chat.close();
    const reopened = await f.open(undefined, undefined, scope);
    await reopened.runtime.prompt("Recall our earlier discussion", "prompt", [], false, ids.second);
    const request = JSON.stringify(f.requests.at(-1));
    expect(request).toContain(originals[index]);
    for (const other of originals.filter((_, i) => i !== index))
      expect(request).not.toContain(other);
    const summary = await f.serviceRuntime.runPromise(
      f.service.catalogEntry(scope.sessionDir, scope.sessionId),
    );
    expect(summary?.id).toBe(scope.sessionId);
    expect(summary?.messageCount).toBe(4);
    const side = await f.openSideChat(forks[index]!.sessionId);
    await side.runtime.prompt("Continue only this side discussion", "prompt", [], false, ids.third);
    const sideRequest = JSON.stringify(f.requests.at(-1));
    expect(sideRequest).toContain(originals[index]);
    for (const other of originals.filter((_, i) => i !== index))
      expect(sideRequest).not.toContain(other);
    await side.close();
    await reopened.close();
  }
});

it("saves and reloads global Pi settings while permanent Cake Chat is busy without losing its turn, queue or history", async () => {
  const f = await fixture();
  const { runtime } = await f.open();
  const settingsRuntime = ManagedRuntime.make(
    Layer.mergeAll(
      makePiSettingsLive(f.agentDir).pipe(
        Layer.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
      ),
      fakeCakeSessionRuntimes({
        reloadAll: () =>
          Effect.tryPromise({
            try: () => runtime.reload!(),
            catch: (cause) =>
              new PiSessionError({ operation: "reloadAll", message: String(cause) }),
          }),
      }),
    ),
  );
  cleanup.push(() => settingsRuntime.dispose());
  f.hold(true);
  const pending = runtime.prompt("Retain this active turn", "prompt", [], false, ids.first);
  await Effect.runPromise(Deferred.await(f.started));
  const queued = runtime.prompt("Retain this queued input", "follow-up", [], false, ids.second);
  // Provider readiness precedes publication of the streaming assistant part.
  // Compare reload snapshots only after both the held response and queue are visible.
  const before = await f.waitSnapshot(
    runtime,
    (snapshot) =>
      snapshot.parts.some(
        (part) => part.kind === "text" && part.role === "assistant" && part.status === "streaming",
      ) &&
      snapshot.parts.some(
        (part) =>
          part.kind === "text" &&
          part.text === "Retain this queued input" &&
          part.deliveryState === "queued",
      ),
  );
  const updated = await settingsRuntime.runPromise(
    piSettingsHandlers["piSettings.update"]({
      update: { key: "defaultTools", value: ["+codemode"] },
    }),
  );
  expect(updated.defaultTools).toEqual(["+codemode"]);
  await settingsRuntime.runPromise(
    piSettingsHandlers["piSettings.update"]({
      update: { key: "autoCompact", value: false },
    }),
  );
  await settingsRuntime.runPromise(piSettingsHandlers["piSettings.reload"]());
  const after = await runtime.snapshot();
  expect(after.piSettings?.autoCompact).toBe(false);
  expect(after.streaming).toBe(true);
  expect(after.sessionFile).toBe(before.sessionFile);
  expect(after.model).toEqual(before.model);
  expect(after.parts).toEqual(before.parts);
  expect(f.requests).toHaveLength(1);
  f.hold(false);
  f.finishes[0]!();
  await pending;
  await queued;
  const settled = await f.waitSnapshot(
    runtime,
    (snapshot) =>
      !snapshot.streaming &&
      snapshot.parts.some(
        (part) =>
          part.kind === "text" && part.text === "Retain this queued input" && !part.deliveryState,
      ),
  );
  expect(JSON.stringify(settled.parts)).toContain("Retain this active turn");
  expect(f.requests).toHaveLength(2);
});

it.each(
  [CAKE_CHAT_SESSION_ID, projectChatSessionId("/report-evidence-project")].flatMap((sessionId) =>
    ["plain", "passive-notice", "agent-update"].map((queuedKind) => ({ sessionId, queuedKind })),
  ),
)(
  "attests current-input commentary through the SQLite control path with $queuedKind queued ($sessionId)",
  async ({ sessionId, queuedKind }) => {
    const f = await fixture();
    const scope = { sessionId, sessionDir: join(f.directory, "report-evidence-chat") };
    const notice =
      "Both investigations confirmed current defects. [Full agent response](cake://session/worker?message=result)";
    const input = {
      ids: [ids.first, ids.second],
      disposition: "communicated" as const,
      communicatedText: notice,
    };
    const receipts: unknown[] = [];
    const controlFailures: string[] = [];
    let capturedBoundary = false;
    let openedRuntime: CakeSessionRuntime | undefined;
    const control: NonNullable<CakeSessionRuntimeSetup["globalControl"]> = {
      tools: backendAgentTools().filter((tool) => tool.command === "sessions.reports.acknowledge"),
      invoke: async (invocation) => {
        const result = await handles
          .runPromise(
            Effect.gen(function* () {
              const request = yield* Schema.decodeUnknownEffect(PendingReportAcknowledge)(
                invocation.arguments,
              );
              const handle = yield* (yield* CakeSessionRuntimes).acquireSession(sessionId);
              const snapshot = yield* handle.snapshot();
              const consumedOriginal = snapshot.parts.findLast(
                (part) =>
                  part.kind === "text" &&
                  part.role === "user" &&
                  part.entryId !== undefined &&
                  !part.deliveryState,
              );
              const originals = yield* Schema.decodeUnknownEffect(MessageListResult)(
                yield* handle.inspectSession({
                  kind: "messages-list",
                  roles: ["user"],
                  limit: 100,
                }),
              );
              expect(originals.total).toBe(1);
              expect(consumedOriginal).toMatchObject({
                text: "Report both investigations",
                entryId: originals.messages[0]?.entryId,
              });
              if (queuedKind !== "plain") {
                const legacyBoundary = snapshot.parts.findLast(
                  (part) => part.kind === "text" && part.role === "user" && !part.deliveryState,
                );
                const replyIndex = snapshot.parts.findIndex(
                  (part) =>
                    part.kind === "text" && part.role === "assistant" && part.text === notice,
                );
                if (!legacyBoundary || legacyBoundary.kind !== "text" || !consumedOriginal)
                  throw new Error("Expected both projected and consumed boundaries");
                expect(legacyBoundary).toMatchObject({
                  id:
                    queuedKind === "passive-notice"
                      ? "passive-queued-fyi"
                      : "agent-update-queued-fyi",
                });
                expect(legacyBoundary.entryId).toBeUndefined();
                expect(snapshot.parts.indexOf(legacyBoundary)).toBeGreaterThan(replyIndex);
                expect(snapshot.parts.indexOf(consumedOriginal)).toBeLessThan(replyIndex);
                if (!capturedBoundary) {
                  capturedBoundary = true;
                  console.info("Receipt input-boundary evidence", {
                    sessionId,
                    queuedKind,
                    consumedOriginalEntryId: originals.messages[0]?.entryId,
                    unconsumedUiBoundaryId: legacyBoundary.id,
                    unconsumedUiEntryId: legacyBoundary.entryId,
                  });
                }
                expect(snapshot.parts).toEqual(
                  expect.arrayContaining([
                    expect.objectContaining({
                      kind: "text",
                      text: "Queued next question",
                      deliveryState: "queued",
                    }),
                  ]),
                );
              }
              expect(snapshot.streaming).toBe(true);
              expect(snapshot.parts).toEqual(
                expect.arrayContaining([
                  expect.objectContaining({
                    kind: "text",
                    role: "assistant",
                    text: notice,
                    status: "complete",
                    entryId: expect.any(String),
                  }),
                ]),
              );
              return yield* pendingReports.acknowledge(sessionId, request);
            }).pipe(Effect.scoped),
          )
          .catch((error: unknown) => {
            controlFailures.push(String(error));
            throw error;
          });
        receipts.push(result);
        return toJsonValue(result);
      },
    };
    const handles = ManagedRuntime.make(
      Layer.mergeAll(
        makeCakeSessionRuntimesLayer({
          sessionIds: () => Stream.empty,
          catalog: () => Stream.empty,
          catalogEntry: () => Effect.succeed(undefined),
          inspect: () => Effect.succeed(undefined),
          changelog: () => Effect.succeed(""),
          createRuntime: (options) =>
            Effect.tryPromise({
              try: async () => {
                openedRuntime = (await f.open(control, undefined, scope, options.onEvent)).runtime;
                return openedRuntime;
              },
              catch: (cause) =>
                new PiSessionError({ operation: "fixture", message: String(cause) }),
            }),
        }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
        familyStorageHarness().layer,
      ),
    );
    cleanup.push(() => handles.dispose());
    const handle = await handles.runPromise(
      Effect.gen(function* () {
        const storage = yield* SessionFamilyStorage;
        for (const id of input.ids)
          yield* storage.deferReferenceNotice({
            id,
            recipientSessionId: sessionId,
            text: "Worker report",
          });
        return yield* (yield* CakeSessionRuntimes).acquire({
          ...runtimeOptions({ ...scope, cwd: f.directory, globalControl: control }),
          profile: { _tag: "CakeChatSession" },
        });
      }).pipe(Effect.scoped),
    );
    const attest = (request = input, caller = sessionId) =>
      handles.runPromise(
        Effect.result(pendingReports.acknowledge(caller, request)).pipe(Effect.scoped),
      );
    expect((await attest())._tag).toBe("Failure"); // Planned prose has not been emitted.
    expect((await attest(input, "wrong-caller"))._tag).toBe("Failure");
    expect((await attest({ ...input, ids: ["unknown-report"] }))._tag).toBe("Failure");
    const runtime = openedRuntime;
    if (!runtime) throw new Error("Expected the opened permanent runtime");
    f.hold(queuedKind !== "plain");
    f.answer((index) =>
      index === 1
        ? durableAnswer("", [
            { type: "text", text: notice, textSignature: "fixture-commentary-signature" },
            {
              type: "toolCall",
              id: "ack-report",
              name: "cake",
              arguments: { command: "sessions.reports.acknowledge", input },
            },
            {
              type: "toolCall",
              id: "ack-report-retry",
              name: "cake",
              arguments: { command: "sessions.reports.acknowledge", input },
            },
          ])
        : durableAnswer("Done"),
    );
    await handles.runPromise(handle.prompt("Report both investigations"));
    let queued: Promise<void> | undefined;
    if (queuedKind !== "plain") {
      await f.waitSnapshot(runtime, (snapshot) =>
        snapshot.parts.some(
          (part) =>
            part.kind === "text" &&
            part.role === "assistant" &&
            part.text === notice &&
            part.status === "streaming",
        ),
      );
      const notices =
        queuedKind === "passive-notice"
          ? [
              {
                id: "queued-fyi",
                text: "Unconsumed worker FYI",
                crossSession: {
                  version: 1 as const,
                  messageId: ids.first,
                  threadId: ids.second,
                  sequence: 1,
                  expectsResponse: false,
                  sender: {
                    sessionId: "worker",
                    title: "Worker",
                    kind: "project-session" as const,
                  },
                },
              },
            ]
          : [];
      const text =
        "Queued next question" +
        (notices.length ? `\n\n${passiveNoticeContext(notices)}` : "\n\nUnconsumed worker FYI");
      const internal: InternalInput = {
        _tag: "UserWithReminders",
        userText: "Queued next question",
        text,
        notices,
        updates:
          queuedKind === "agent-update"
            ? [
                {
                  id: "queued-fyi",
                  text: "Unconsumed worker FYI",
                  source: { title: "Worker", href: "cake://session/worker" },
                },
              ]
            : [],
      };
      queued = runtime.prompt(
        text,
        "follow-up",
        [],
        false,
        "00000000-0000-4000-8000-000000000005",
        undefined,
        undefined,
        undefined,
        internal,
      );
      await f.waitSnapshot(
        runtime,
        (snapshot) =>
          snapshot.parts.some(
            (part) =>
              part.id ===
              (queuedKind === "passive-notice" ? "passive-queued-fyi" : "agent-update-queued-fyi"),
          ) &&
          snapshot.parts.some((part) => part.kind === "text" && part.deliveryState === "queued"),
      );
      f.hold(false);
      const finish = f.finishes[0];
      if (!finish) throw new Error("Expected the held provider response");
      finish();
    }
    await f.waitSnapshot(
      runtime,
      (snapshot) =>
        !snapshot.streaming &&
        snapshot.parts.some(
          (part) => part.kind === "text" && part.role === "assistant" && part.text === "Done",
        ),
    );
    await queued;
    if (queuedKind !== "plain") {
      expect(
        await handles.runPromise(handle.hasAdmittedInput!("00000000-0000-4000-8000-000000000005")),
      ).toBe(true);
      expect(await handles.runPromise(handle.hasAdmittedInput!(crypto.randomUUID()))).toBe(false);
    }
    expect(controlFailures).toEqual([]);
    expect(receipts).toHaveLength(2);
    expect(receipts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          assistantPartId: expect.any(String),
          disposition: "communicated",
        }),
        expect.objectContaining({ alreadyHandled: true }),
      ]),
    );
    expect(await handles.runPromise(pendingReports.list(sessionId, {}))).toMatchObject({
      total: 0,
    });

    await handles.runPromise(
      Effect.gen(function* () {
        yield* (yield* SessionFamilyStorage).deferReferenceNotice({
          id: ids.third,
          recipientSessionId: sessionId,
          text: "Another worker report",
        });
      }),
    );
    const nextInput = { ...input, ids: [ids.third] };
    if (queuedKind !== "plain") expect((await attest(nextInput))._tag).toBe("Failure"); // Once the queued input is consumed, its boundary is real.
    await runtime.prompt("Unrelated next question", "prompt", [], false, ids.second);
    expect((await attest(nextInput))._tag).toBe("Failure"); // No old reply across a consumed input.
    expect((await attest())._tag).toBe("Success"); // A duplicate handled request remains idempotent.

    f.answer(() => durableAnswer(notice));
    f.hold(true);
    const interrupted = runtime
      .prompt("Interrupted report", "prompt", [], false, ids.third)
      .catch((error: unknown) => error);
    await f.waitSnapshot(runtime, (snapshot) =>
      snapshot.parts.some(
        (part) =>
          part.kind === "text" &&
          part.role === "assistant" &&
          part.text === notice &&
          part.status === "streaming",
      ),
    );
    expect((await attest(nextInput))._tag).toBe("Failure"); // Partial live text is not a durable original.
    await runtime.abort();
    await interrupted;
    expect((await attest(nextInput))._tag).toBe("Failure"); // Freezing the display must not mint an entry identity.
    expect((await runtime.snapshot()).parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "text",
          role: "assistant",
          text: notice,
          status: "complete",
          entryId: undefined,
        }),
      ]),
    );

    f.hold(false);
    f.answer(() => ({
      ...durableAnswer(notice),
      stopReason: "error",
      errorMessage: "Fixture response failed",
    }));
    await runtime
      .prompt("Errored report", "prompt", [], false, "00000000-0000-4000-8000-000000000004")
      .catch((_error: unknown) => undefined);
    expect((await runtime.snapshot()).parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "text",
          role: "assistant",
          text: notice,
          status: "error",
          entryId: expect.any(String),
        }),
      ]),
    );
    expect((await attest(nextInput))._tag).toBe("Failure");
    expect(await handles.runPromise(pendingReports.list(sessionId, {}))).toMatchObject({
      total: 1,
    });
  },
);

it("self-switches through the real Durable Cake tool after recording its accepted receipt", async () => {
  const f = await fixture();
  const configuration = {
    provider: "openai",
    modelId: "switched",
    thinkingLevel: "off" as const,
    fastMode: false,
  };
  f.answer((index) =>
    index === 1
      ? {
          ...durableAnswer("Switching"),
          stopReason: "toolUse",
          content: [
            {
              type: "toolCall",
              id: "self-switch",
              name: "cake",
              arguments: {
                command: "sessions.set-model",
                input: { sessionId: CAKE_CHAT_SESSION_ID, model: configuration },
              },
            },
          ],
        }
      : durableAnswer("Continued"),
  );
  const receipts: unknown[] = [];
  const switchCompleted = Deferred.makeUnsafe<void>();
  let openedRuntime: CakeSessionRuntime | undefined;
  const control: NonNullable<CakeSessionRuntimeSetup["globalControl"]> = {
    tools: backendAgentTools().filter((tool) => tool.command === "sessions.set-model"),
    invoke: async (invocation) => {
      expect(invocation.toolCallId).toBe("self-switch");
      const result = await handles.runPromise(
        Effect.gen(function* () {
          const handle = yield* (yield* CakeSessionRuntimes).acquireSession(CAKE_CHAT_SESSION_ID);
          return yield* handle.switchModel(configuration, invocation.toolCallId);
        }).pipe(Effect.scoped),
      );
      receipts.push(result);
      return {
        ok: true,
        command: "sessions.set-model",
        sessionId: CAKE_CHAT_SESSION_ID,
        receipt: result,
      };
    },
  };
  const handles = ManagedRuntime.make(
    makeCakeSessionRuntimesLayer({
      sessionIds: () => Stream.empty,
      catalog: () => Stream.empty,
      catalogEntry: () => Effect.succeed(undefined),
      inspect: () => Effect.succeed(undefined),
      changelog: () => Effect.succeed(""),
      createRuntime: (options) =>
        Effect.tryPromise({
          try: async () => {
            openedRuntime = (await f.open(control, undefined, undefined, options.onEvent)).runtime;
            return openedRuntime;
          },
          catch: (cause) => new PiSessionError({ operation: "fixture", message: String(cause) }),
        }),
    }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
  );
  cleanup.push(() => handles.dispose());
  const handle = await handles.runPromise(
    Effect.gen(function* () {
      return yield* (yield* CakeSessionRuntimes).acquire({
        ...runtimeOptions({ sessionId: CAKE_CHAT_SESSION_ID, globalControl: control }),
        profile: { _tag: "CakeChatSession" },
        onSessionChanged: Deferred.succeed(switchCompleted, undefined),
      });
    }).pipe(Effect.scoped),
  );
  await handles.runPromise(handle.prompt("Change your model and continue"));
  const runtime = openedRuntime;
  if (!runtime) throw new Error("Expected the opened permanent runtime");
  const final = await f.waitSnapshot(
    runtime,
    (value) =>
      !value.streaming &&
      value.model?.id === "switched" &&
      value.parts.some(
        (part) => part.kind === "text" && part.text === "Continue." && !part.deliveryState,
      ),
  );
  await Effect.runPromise(Deferred.await(switchCompleted));
  expect(receipts).toEqual([expect.objectContaining({ status: "accepted", stage: "receipt" })]);
  expect(await handles.runPromise(handle.modelSwitchStatus())).toMatchObject({
    status: "continued",
    stage: "complete",
  });
  expect(
    final.parts.filter(
      (part) => part.kind === "text" && part.role === "user" && part.text === "Continue.",
    ),
  ).toHaveLength(1);
  expect(f.selectedModels).toContain("switched");
});

it("switches a running permanent chat only after Durable cleanup, retaining queued human input and persisted model", async () => {
  const f = await fixture();
  const { runtime, close } = await f.open();
  f.hold(true);
  const first = runtime
    .prompt("Original work", "prompt", [], false, ids.first)
    .catch((error: unknown) => error);
  await Effect.runPromise(Deferred.await(f.started));
  const queued = runtime.prompt("Queued human input", "follow-up", [], false, ids.second);
  await f.waitSnapshot(runtime, (value) =>
    value.parts.some(
      (part) =>
        part.kind === "text" &&
        part.text === "Queued human input" &&
        part.deliveryState === "queued",
    ),
  );
  const handles = ManagedRuntime.make(
    makeCakeSessionRuntimesLayer({
      sessionIds: () => Stream.empty,
      catalog: () => Stream.empty,
      catalogEntry: () => Effect.succeed(undefined),
      inspect: () => Effect.succeed(undefined),
      changelog: () => Effect.succeed(""),
      createRuntime: () => Effect.succeed(runtime),
    }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
  );
  cleanup.push(() => handles.dispose());
  f.hold(false);
  const result = await handles.runPromise(
    Effect.gen(function* () {
      const handle = yield* (yield* CakeSessionRuntimes).acquire({
        ...runtimeOptions({
          sessionId: CAKE_CHAT_SESSION_ID,
          globalControl: { tools: [], invoke: async () => ({}) },
        }),
        profile: { _tag: "CakeChatSession" },
      });
      return yield* handle.switchModel({
        provider: "openai",
        modelId: "switched",
        thinkingLevel: "off",
        fastMode: false,
      });
    }).pipe(Effect.scoped),
  );
  expect(result.status).toBe("continued");
  expect(await first).toBeInstanceOf(Error);
  await queued;
  const final = await f.waitSnapshot(
    runtime,
    (value) =>
      !value.streaming &&
      value.parts.some(
        (part) => part.kind === "text" && part.text === "Continue." && !part.deliveryState,
      ),
  );
  expect(final.model?.id).toBe("switched");
  expect(f.selectedModels[0]).toBe("fixture");
  expect(f.selectedModels.slice(1).every((id) => id === "switched")).toBe(true);
  for (const text of ["Original work", "Queued human input", "Continue."])
    expect(
      final.parts.filter(
        (part) =>
          part.kind === "text" && part.role === "user" && part.text === text && !part.deliveryState,
      ),
    ).toHaveLength(1);
  await close();
  const reopened = await f.open();
  expect((await reopened.runtime.snapshot()).model?.id).toBe("switched");
});

it("keeps attachment bytes out of provider input, originals, zoom and future memory across compaction and reopen", async () => {
  const f = await fixture();
  const vault = ManagedRuntime.make(makeTaskInputStorageLive(f.directory));
  cleanup.push(() => vault.dispose());
  const secret = "PRIVATE_LOG_SENTINEL " + "exact log text\r\n".repeat(500);
  const data = Buffer.from("PRIVATE_IMAGE_SENTINEL").toString("base64");
  const attachments = [
    { kind: "text" as const, name: "Pasted text", text: secret },
    { kind: "image" as const, name: "screenshot.png", mimeType: "image/png", data },
  ];
  const refs = await vault.runPromise(prepareTaskInputs(CAKE_CHAT_SESSION_ID, true, attachments));
  const first = await f.open();
  await expect(first.runtime.prompt("Research", "prompt", attachments)).rejects.toThrow(
    "references only",
  );
  expect(f.requests).toHaveLength(0);
  await first.runtime.prompt(
    `Research these inputs. ${"Coordinator instruction. ".repeat(300)}`,
    "prompt",
    [...refs],
    false,
    ids.first,
  );
  await first.runtime.compact("Retain task references");
  await first.close();
  const before = f.requests.length;
  f.answer((index) =>
    index === before + 1
      ? durableAnswer("", [
          { type: "toolCall", id: "zoom-input", name: "zoom", arguments: { id: 1, n: 1 } },
        ])
      : durableAnswer("Done"),
  );
  const reopened = await f.open();
  await reopened.runtime.prompt("Continue coordination", "prompt", [], false, ids.second);
  expect(f.summarize).toHaveBeenCalled();
  // zoom reads the exact original, not merely the currently compacted provider view.
  const history = await reopened.runtime.snapshot();
  expect(f.requests.length).toBeGreaterThanOrEqual(before + 2);
  expect(JSON.stringify(f.requests)).toContain("zoom-input");
  const combined = JSON.stringify([f.requests, f.summarize.mock.calls, history]);
  for (const payload of ["PRIVATE_LOG_SENTINEL", "PRIVATE_IMAGE_SENTINEL", secret, data])
    expect(combined).not.toContain(payload);
  expect(JSON.stringify(history.parts)).toContain("Pasted text");
  const storage = await vault.runPromise(TaskInputStorage);
  const selected = refs.flatMap((ref) => (ref.kind === "input" ? [ref.id] : []));
  const grants = await vault.runPromise(
    storage.authorizeForward(CAKE_CHAT_SESSION_ID, selected, ids.third),
  );
  const delivered = await vault.runPromise(
    prepareTaskInputs(
      ids.third,
      false,
      grants.map((reference) => ({ kind: "forwarded-input", name: "Attachment", reference })),
    ),
  );
  const [file, image] = delivered;
  if (file?.kind !== "file") throw new Error("Expected log file");
  expect(await readFile(file.path, "utf8")).toBe(secret);
  expect(image).toMatchObject({
    kind: "image",
    name: "screenshot.png",
    mimeType: "image/png",
    data,
  });
  if (image?.kind !== "image" || !image.originalPath)
    throw new Error("Expected original image file");
  expect((await readFile(image.originalPath)).toString("base64")).toBe(data);
});

it("explicitly inspects a historical screenshot as provider image pixels after compaction and reopen", async () => {
  const f = await fixture();
  const vault = ManagedRuntime.make(makeTaskInputStorageLive(f.directory));
  cleanup.push(() => vault.dispose());
  const data =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWZkAAAAASUVORK5CYII=";
  const refs = await vault.runPromise(
    prepareTaskInputs(CAKE_CHAT_SESSION_ID, true, [
      { kind: "image", name: "historical.png", mimeType: "image/png", data },
    ]),
  );
  const ref = refs[0];
  if (ref?.kind !== "input") throw new Error("Missing reference");
  const control = makeAttachmentReferenceControl(CAKE_CHAT_SESSION_ID, (effect, options) =>
    vault.runPromise(effect, options),
  );
  const first = await f.open(undefined, control);
  await first.runtime.prompt(`Keep the reference. ${"context ".repeat(700)}`, "prompt", [...refs]);
  await first.runtime.compact("Keep attachment IDs");
  expect(JSON.stringify(f.requests)).not.toContain(data);
  const messages = Schema.decodeUnknownSync(MessageListResult)(
    await first.runtime.inspectSession({ kind: "messages-list", roles: ["user"], limit: 10 }),
  );
  const original = messages.messages.find((message) =>
    message.inputRefs.some((input) => input.id === ref.id),
  );
  if (!original) throw new Error("Missing exact original message reference");
  expect(JSON.stringify(messages)).not.toContain("Keep the reference");
  expect(JSON.stringify(messages)).not.toContain(data);
  await first.close();
  const before = f.requests.length;
  f.answer((index) =>
    index === before + 1
      ? durableAnswer("", [
          {
            type: "toolCall",
            id: "read-exact-image",
            name: "cake",
            arguments: { command: "attachments.read", input: { reference: ref.id } },
          },
        ])
      : durableAnswer("Inspected the screenshot"),
  );
  const reopened = await f.open(undefined, control);
  const exact = Schema.decodeUnknownSync(MessageReadResult)(
    await reopened.runtime.inspectSession({
      kind: "messages-read",
      entryId: original.entryId,
      maxChars: 25,
    }),
  );
  expect(exact.message.ref).toBe(original.ref);
  expect(exact.text).toBe("Keep the reference. context ".slice(0, 25));
  const described = Schema.decodeUnknownSync(MessageListResult)(
    await reopened.runtime.inspectSession({
      kind: "messages-list",
      entryId: original.entryId,
      limit: 1,
    }),
  );
  expect(described.messages).toEqual([original]);
  await expect(
    reopened.runtime.inspectSession({ kind: "messages-read", entryId: "999999999" }),
  ).rejects.toThrow("does not exist");
  await reopened.runtime.prompt("Inspect that earlier screenshot", "prompt", []);
  const toolResults = f.requests
    .slice(before)
    .flatMap((request) => request.messages.filter((message) => message.role === "toolResult"));
  expect(toolResults).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        content: expect.arrayContaining([{ type: "image", mimeType: "image/png", data }]),
      }),
    ]),
  );
  const snapshot = await reopened.runtime.snapshot();
  const inspected = snapshot.parts.find(
    (part) => part.kind === "tool" && part.command === "attachments.read",
  );
  if (inspected?.kind !== "tool") throw new Error("Missing inspection tool result");
  expect(inspected.output).not.toContain(data);
  expect(inspected.outputContent).toContainEqual({ type: "image", mimeType: "image/png", data });
});

it("runs quick bash checks in its scratch directory with bounded, annotated output", async () => {
  const f = await fixture();
  f.answer((index) =>
    index === 1
      ? durableAnswer("", [
          {
            type: "toolCall",
            id: "quick-check",
            name: "bash",
            arguments: { command: "pwd; for i in $(seq 1 2000); do echo line-$i; done" },
          },
        ])
      : durableAnswer("Done"),
  );
  const { runtime } = await f.open();
  await runtime.prompt("Check something quickly", "prompt", [], false, ids.first);
  const result = f.requests[1]?.messages.find((message) => message.role === "toolResult");
  if (result?.role !== "toolResult") throw new Error("Missing bash result");
  const text = result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
  // The tail is kept, so the first line (pwd) is dropped while the newest output survives.
  expect(text).toContain("line-2000");
  expect(text).not.toContain("line-1\n");
  expect(text).toContain("Output truncated to its end");
  f.answer((index) =>
    index === 3
      ? durableAnswer("", [
          { type: "toolCall", id: "where", name: "bash", arguments: { command: "pwd" } },
        ])
      : durableAnswer("Done"),
  );
  await runtime.prompt("Where are you?", "prompt", [], false, ids.second);
  const where = f.requests[3]?.messages.findLast((message) => message.role === "toolResult");
  expect(JSON.stringify(where)).toContain(join(f.sessionDir, "scratch"));
});

it.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/catalog-project")])(
  "repeatDurableSummaryReadsDoNotReinitializeStorage for %s",
  async (sessionId) => {
    const f = await fixture();
    const scope = { sessionId, sessionDir: join(f.directory, "catalog-chat") };
    const chat = await f.open(undefined, undefined, scope);
    await chat.runtime.snapshot();
    const exec = vi.spyOn(DatabaseSync.prototype, "exec");
    const summary = () =>
      f.serviceRuntime.runPromise(f.service.catalogEntry(scope.sessionDir, sessionId));
    const preview = () =>
      f.serviceRuntime.runPromise(f.service.inspect(scope.sessionDir, sessionId));
    const expected = await summary();
    const expectedPreview = await preview();
    const writer = new DatabaseSync(chat.runtime.sessionFile, { timeout: 0 });
    writer.exec("BEGIN IMMEDIATE");
    try {
      // WAL reads through the live connection do not contend for the writer lock.
      for (let i = 0; i < 20; i++) {
        expect(await summary()).toEqual(expected);
        expect(await preview()).toEqual(expectedPreview);
      }
    } finally {
      writer.exec("ROLLBACK");
      writer.close();
    }
    // A live identity alone cannot satisfy a query for a different database.
    expect(
      await f.serviceRuntime.runPromise(
        f.service.catalogEntry(join(f.directory, "not-started"), sessionId),
      ),
    ).toBeUndefined();
    expect(exec.mock.calls.filter(([sql]) => sql === "BEGIN IMMEDIATE")).toHaveLength(1);
    expect(exec.mock.calls.filter(([sql]) => sql === "PRAGMA journal_mode = WAL")).toHaveLength(0);
    expect(
      exec.mock.calls.filter(([sql]) => sql === "PRAGMA wal_checkpoint(TRUNCATE)"),
    ).toHaveLength(0);
    expect(f.requests).toHaveLength(0);

    // Closing the existing runtime still owns storage cleanup. A subsequent cold
    // inspection uses its own short-lived reader, never the disposed Harness.
    await chat.close();
    expect(
      exec.mock.calls.filter(([sql]) => sql === "PRAGMA wal_checkpoint(TRUNCATE)"),
    ).toHaveLength(1);
    exec.mockClear();
    expect(await summary()).toEqual(expected);
    expect(await preview()).toEqual(expectedPreview);
    expect(exec.mock.calls.filter(([sql]) => sql === "PRAGMA journal_mode = WAL")).toHaveLength(2);
    expect(
      exec.mock.calls.filter(([sql]) => sql === "PRAGMA wal_checkpoint(TRUNCATE)"),
    ).toHaveLength(2);
    expect(f.requests).toHaveLength(0);
  },
);

it("publishes repair and ordinary compaction status without rereading a completed 13-call transcript", async () => {
  const f = await fixture();
  const openEngine = durableChatEngine.openDurableChatEngine;
  let legacyEngine: Awaited<ReturnType<typeof openEngine>> | undefined;
  vi.spyOn(durableChatEngine, "openDurableChatEngine").mockImplementationOnce(async (options) => {
    legacyEngine = await openEngine({
      ...options,
      memory: {
        ...options.memory,
        strictSummaryFailures: false,
        healGenerations: [],
      },
    });
    return legacyEngine;
  });
  const control: NonNullable<CakeSessionRuntimeSetup["globalControl"]> = {
    tools: [
      {
        command: "sessions.list",
        topic: "sessions",
        summary: "List sessions",
        parameters: { type: "object", properties: {} },
      },
    ],
    invoke: async () => ({ sessions: [] }),
  };
  f.answer((index) =>
    index === 1
      ? durableAnswer(
          "",
          Array.from({ length: 13 }, (_, i) => ({
            type: "toolCall",
            id: `work-${i}`,
            name: "cake",
            arguments: { command: "sessions.list" },
          })),
        )
      : durableAnswer("All 13 calls finished."),
  );
  f.summarize.mockRejectedValue(new MemorySummaryError({ reason: "configuration" }));
  const legacy = await f.open(control);
  await legacy.runtime.prompt("REPAIR_ORIGINAL ".repeat(110), "prompt", []);
  await legacy.runtime.compactMemory?.();
  const original = await legacy.runtime.snapshot();
  expect(original.parts.filter((part) => part.kind === "tool").map((part) => part.state)).toEqual(
    Array(13).fill("success"),
  );
  if (!legacyEngine) throw new Error("Missing legacy engine");
  const root = legacyEngine.root;
  await root.commit(async (tx) => {
    // Orphaned derived nodes need not be reachable from the memory tree to
    // reproduce the storage scan boundary on a fresh runtime.
    for (let i = 0; i < 398; i++)
      await tx.appendEntry(root.id, {
        kind: "cake.chat-memory-node/v1",
        data: { text: "Derived" },
      });
  }, BACKGROUND_CONTEXT);
  await legacy.close();

  const events: CakeSessionRuntimeEvent[] = [];
  const firstPublication = Promise.withResolvers<void>();
  const running = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  const summaryTime = original.usage?.cakeChatContext?.lastSummary?.completedAt;
  const summarized = Promise.withResolvers<void>();
  const summary = Promise.withResolvers<string>();
  f.summarize.mockImplementation(() => summary.promise);
  const { runtime } = await f.open(control, undefined, undefined, (event) => {
    events.push(event);
    if (event.type === "snapshot" && event.snapshot.thinkingLevel === "low")
      firstPublication.resolve();
    if (event.type !== "usage-updated") return;
    const status = event.usage.cakeChatContext;
    if (status?.memoryHeal?.running) running.resolve();
    if (status?.memoryHeal?.state === "done") finished.resolve();
    if (
      status?.lastSummary?.reason === "manual" &&
      status.lastSummary.completedAt !== summaryTime &&
      !status.activity
    )
      summarized.resolve();
  });
  await runtime.setThinkingLevel("low");
  await firstPublication.promise;
  const reconnected = await runtime.snapshot();
  expect(reconnected.parts).toEqual(original.parts);
  expect(reconnected.historyCursor).toBe(original.historyCursor);
  const readHistory = vi.spyOn(durableChatHistory, "readDurableOriginalPage");
  events.length = 0;
  if (!runtime.memoryHeal || !runtime.compactMemory) throw new Error("Missing memory operations");
  const preview = await runtime.memoryHeal({ action: "preview" });
  expect(preview.preview?.broken).toBeGreaterThan(0);
  await runtime.memoryHeal({ action: "start", concurrency: 1 });
  await running.promise;
  summary.resolve("Rebuilt context only.");
  await finished.promise;
  await runtime.compactMemory();
  await summarized.promise;
  expect(readHistory).not.toHaveBeenCalled();
  expect(events.every((event) => event.type === "usage-updated")).toBe(true);
  const after = await runtime.snapshot();
  expect(after.parts).toEqual(original.parts);
  expect(after.historyCursor).toBe(original.historyCursor);
  expect(after.usage?.cakeChatContext?.memoryHeal).toMatchObject({
    state: "done",
    failed: 0,
    remaining: 0,
  });
  await runtime.prompt("Read the rebuilt context", "prompt", []);
  expect(JSON.stringify(f.requests.at(-1)?.messages)).toContain("Rebuilt context only.");
});

it("executes the production memory_repair tool for a degraded range written by an older runtime", async () => {
  const f = await fixture();
  const openEngine = durableChatEngine.openDurableChatEngine;
  const legacy = vi
    .spyOn(durableChatEngine, "openDurableChatEngine")
    .mockImplementationOnce((options) =>
      openEngine({ ...options, memory: { ...options.memory, strictSummaryFailures: false } }),
    );
  f.summarize.mockResolvedValue("");
  const first = await f.open();
  await first.runtime.prompt("RECOVER_ORIGINAL ".repeat(100), "prompt", [], true, ids.first);
  await vi.waitFor(async () =>
    expect(
      (await first.runtime.snapshot()).diagnostics.some((diagnostic) =>
        diagnostic.startsWith("Cake Chat memory degraded:"),
      ),
    ).toBe(true),
  );
  await first.close();
  legacy.mockRestore();
  const chat = await f.open();
  f.summarize.mockResolvedValue("Recovered original decision");
  f.answer((index) =>
    index === 2
      ? durableAnswer("", [
          {
            type: "toolCall",
            id: "repair",
            name: "memory_repair",
            arguments: { id: 0, n: 1 },
          },
        ])
      : durableAnswer("Recovery finished"),
  );
  await chat.runtime.prompt("Repair the degraded range", "prompt", [], true, ids.second);
  const results = f.requests
    .flatMap((request) => request.messages)
    .filter((message) => message.role === "toolResult" && message.toolName === "memory_repair");
  expect(results).toHaveLength(1);
  expect(results[0]).toMatchObject({
    role: "toolResult",
    isError: false,
    content: [{ type: "text", text: expect.stringContaining('"repaired":1') }],
  });
  expect(results[0]?.content).toContainEqual({
    type: "text",
    text: expect.stringContaining('"automaticRetry":false'),
  });
  // Three silent attempts degraded the range; the explicit repair made one call.
  expect(f.summarize).toHaveBeenCalledTimes(MEMORY_SUMMARY_ATTEMPTS + 1);
});

it.each([CAKE_CHAT_SESSION_ID, projectChatSessionId("/blocked-project")])(
  "keeps %s sendable after an idle memory failure with headroom and backfills it later",
  async (sessionId) => {
    const f = await fixture();
    let model = "fixture/unavailable";
    const summarize = vi.fn<NonNullable<CakeSessionRuntimeSetup["cakeChatMemory"]>["summarize"]>(
      async ({ onModel }) => {
        onModel?.(model);
        if (model === "fixture/unavailable")
          throw new Error("private credential and provider details");
        return "Recovered the original decision";
      },
    );
    const scope = {
      sessionId,
      cakeChatMemory: {
        preferences: () => ({ memoryViewBytes: 4_000, instructions: "" }),
        summarize,
      },
    };
    const first = await f.open(undefined, undefined, scope);
    const original = "IDLE_FAILURE_ORIGINAL ".repeat(100);
    await first.runtime.prompt(original, "prompt", [], false, ids.first);
    const notice = (
      await f.waitUsage(first.runtime, (usage) => Boolean(usage.cakeChatMemoryNotice))
    ).cakeChatMemoryNotice;
    expect(notice).toEqual({ id: 0, n: 1, reason: "completion-failed", model });
    expect((await first.runtime.snapshot()).usage?.cakeChatMemoryPause).toBeUndefined();
    await first.close();
    const reopened = await f.open(undefined, undefined, scope);
    const snapshot = await reopened.runtime.snapshot();
    expect(snapshot.usage?.cakeChatMemoryNotice).toEqual(notice);
    expect(snapshot.usage?.cakeChatMemoryPause).toBeUndefined();
    expect(JSON.stringify(snapshot)).not.toContain("private credential");
    await reopened.runtime.assertMemoryReady?.();
    expect(summarize).toHaveBeenCalledTimes(1); // No provider replay on boot/admission.
    // The chat answers with the unsummarized original still in context.
    await reopened.runtime.prompt("Next answer", "prompt", [], false, ids.second);
    expect(f.requests).toHaveLength(2);
    expect(JSON.stringify(f.requests[1]?.messages)).toContain(original);
    model = "fixture/available";
    await reopened.runtime.prompt("Backfill now", "prompt", [], false, ids.third);
    await f.waitUsage(reopened.runtime, (usage) => !usage.cakeChatMemoryNotice);
    expect(summarize.mock.calls.length).toBeGreaterThan(1);
  },
);

it("reopens a required foreground blocker and continues the same original input once recovered", async () => {
  const f = await fixture();
  const started = Promise.withResolvers<AbortSignal>();
  let contextLimitTokens = 300_000;
  let model = "fixture/offline";
  const summaries: string[] = [];
  const summaryModels: string[] = [];
  const scope = {
    cakeChatMemory: {
      preferences: () => ({ memoryViewBytes: 4_000, contextLimitTokens, instructions: "" }),
      summarize: async ({
        signal,
        onModel,
        context,
      }: Parameters<NonNullable<CakeSessionRuntimeSetup["cakeChatMemory"]>["summarize"]>[0]) => {
        onModel?.(model);
        summaryModels.push(model);
        summaries.push(context);
        if (summaries.length === 1) {
          started.resolve(signal);
          return new Promise<string>(() => undefined);
        }
        if (model === "fixture/offline") return "";
        return "Recovered important prior history";
      },
    },
  };
  const first = await f.open(undefined, undefined, scope);
  const original = "FOREGROUND_ORIGINAL ".repeat(800);
  await first.runtime.prompt(original, "prompt", [], false, ids.first);
  const signal = await started.promise;
  const before = (await first.runtime.snapshot()).usage?.cakeChatContext;
  if (!before) throw new Error("Missing context accounting");
  contextLimitTokens = before.systemTokens + 1_000;
  expect(contextLimitTokens).toBeLessThan(before.totalTokens);
  const pending = "Original pending question, including Ω";
  await expect(first.runtime.prompt(pending, "prompt", [], false, ids.second)).rejects.toThrow(
    "Chat is paused",
  );
  expect(signal.aborted).toBe(true);
  expect(f.requests).toHaveLength(1);
  const failed = await first.runtime.snapshot();
  expect(failed.usage?.cakeChatMemoryPause).toMatchObject({
    failure: { reason: "empty-summary", model },
    fit: { limitTokens: contextLimitTokens, recovery: { kind: "prune-drop" } },
  });
  expect(failed.usage?.cakeChatMemoryPause?.fit?.totalTokens).toBeGreaterThan(contextLimitTokens);
  expect(failed.usage?.cakeChatContext?.lastSummary).toEqual(before.lastSummary);
  expect(failed.usage?.cakeChatContext?.messageTokens).toBeGreaterThanOrEqual(before.messageTokens);
  await first.close();
  const reopened = await f.open(undefined, undefined, scope);
  await reopened.runtime.retryMemory?.();
  expect((await reopened.runtime.snapshot()).usage?.cakeChatMemoryPause?.failure.reason).toBe(
    "empty-summary",
  );
  expect(f.requests).toHaveLength(1);
  // The summarization model chosen in the banner is the live preference Retry reads.
  model = "fixture/new-summarizer";
  const attemptsBeforeRetry = summaryModels.length;
  await reopened.runtime.retryMemory?.();
  expect(summaryModels.slice(attemptsBeforeRetry)).toEqual(
    expect.arrayContaining(["fixture/new-summarizer"]),
  );
  expect(new Set(summaryModels.slice(attemptsBeforeRetry))).toEqual(
    new Set(["fixture/new-summarizer"]),
  );
  const result = await f.waitSnapshot(
    reopened.runtime,
    (snapshot) =>
      !snapshot.streaming &&
      snapshot.parts.filter((part) => part.kind === "text" && part.role === "assistant").length ===
        2,
  );
  expect(result.usage?.cakeChatMemoryPause).toBeUndefined();
  expect(result.usage?.cakeChatContext?.lastSummary?.reason).toBe("limit");
  expect(
    result.parts.filter(
      (part) => part.kind === "text" && part.role === "user" && part.text === pending,
    ),
  ).toHaveLength(1);
  expect(f.requests).toHaveLength(2);
  expect(JSON.stringify(f.requests[1]?.messages)).toContain("Recovered important prior history");
  expect(JSON.stringify(f.requests[1]?.messages)).toContain(pending);
});

it("uses production SQLite, existing credentials and exact originals across reopen", async () => {
  const f = await fixture();
  const original = `ANCIENT_DETAIL ${"original words ".repeat(200)}`;
  f.answer(() => durableAnswer(original));
  const first = await f.open();
  await first.runtime.prompt("Remember this", "prompt", [], true, ids.first);
  expect(f.keys).toEqual(["fixture-key"]);
  expect(JSON.stringify(f.requests[0])).not.toContain("cake-input-presentation");
  const offered = f.requests[0]?.messages.flatMap((message) =>
    message.role === "system" ? (message.toolsAdded ?? []) : [],
  );
  const zoomParameters = offered?.find((tool) => tool.name === "zoom")?.parameters as
    | { required?: string[]; properties?: Record<string, unknown> }
    | undefined;
  expect(zoomParameters?.required).toEqual(["id", "n"]);
  expect(Object.keys(zoomParameters?.properties ?? {})).toEqual(["id", "n", "offset", "maxChars"]);
  expect(JSON.stringify(f.requests[0])).toContain(
    JSON.stringify(durableArchiveRecallInstructions(CAKE_CHAT_SESSION_ID)).slice(1, -1),
  );
  expect(offered?.map((tool) => tool.name)).toEqual([
    "cake",
    "zoom",
    "memory_repair",
    "date",
    "archive_search",
    "archive_read",
    "read",
    "bash",
    // Global Cake Chat offers guarded non-project edit/write; Project Chat does not.
    "edit",
    "write",
    "mcp",
  ]);
  expect(
    (await first.runtime.snapshot()).parts.some(
      (part) => part.kind === "text" && part.role === "user" && part.renderAs === "markdown",
    ),
  ).toBe(true);
  const liveSummary = await f.serviceRuntime.runPromise(f.service.catalogEntry(f.sessionDir));
  const livePreview = await f.serviceRuntime.runPromise(
    f.service.inspect(f.sessionDir, CAKE_CHAT_SESSION_ID),
  );
  expect(liveSummary?.messageCount).toBe(2);
  await first.close();
  const before = f.requests.length;
  expect(await f.serviceRuntime.runPromise(f.service.catalogEntry(f.sessionDir))).toEqual(
    liveSummary,
  );
  const preview = await f.serviceRuntime.runPromise(
    f.service.inspect(f.sessionDir, CAKE_CHAT_SESSION_ID),
  );
  expect(preview).toEqual(livePreview);
  expect(JSON.stringify(preview.parts)).toContain(original);
  expect(f.requests).toHaveLength(before);
  f.answer((index) =>
    index === before + 1
      ? durableAnswer("", [
          { type: "toolCall", id: "zoom-original", name: "zoom", arguments: { id: 1, n: 1 } },
        ])
      : durableAnswer("Done"),
  );
  const second = await f.open();
  await second.runtime.prompt("Remember this", "prompt", [], true, ids.first);
  expect(f.requests).toHaveLength(before);
  await second.runtime.prompt("Open the exact original", "prompt", [], false, ids.second);
  expect(JSON.stringify(f.requests[before])).not.toContain(original);
  expect(JSON.stringify(f.requests[before + 1])).toContain(original);
  const snapshot = await second.runtime.snapshot();
  expect(snapshot.sessionFile).toMatch(/coordinator\.sqlite$/);
  expect(
    snapshot.parts.filter((part) => part.kind === "text" && part.role === "user"),
  ).toHaveLength(2);
});

it("retrieves a large dialogue original to its tail across bounded Zoom pages through the SDK loop", async () => {
  const f = await fixture();
  // Exceeds both SDK output limits; control characters also exercise JSON expansion.
  const original = `HEAD_MARK\n${"\u0000".repeat(9_000)}${"\n界😀".repeat(12_000)}\nTAIL_MARK`;
  expect(Buffer.byteLength(original)).toBeGreaterThan(50 * 1024);
  expect(original.split("\n").length).toBeGreaterThan(2_000);
  f.answer(() => durableAnswer(original));
  const first = await f.open();
  await first.runtime.prompt("Keep this original", "prompt", [], false, ids.first);
  await first.close();
  const before = f.requests.length;
  const Page = Schema.Struct({
    id: Schema.Number,
    n: Schema.Number,
    entryId: Schema.Number,
    text: Schema.String,
    offset: Schema.Number,
    totalChars: Schema.Number,
    nextOffset: Schema.NullOr(Schema.Number),
  });
  const pages: Array<Schema.Schema.Type<typeof Page>> = [];
  const outputs: string[] = [];
  f.answer((index) => {
    let offset = 0;
    if (index > before + 1) {
      const result = f.requests
        .at(-1)
        ?.messages.findLast(
          (message) => message.role === "toolResult" && message.toolName === "zoom",
        );
      if (result?.role !== "toolResult") throw new Error("Missing SDK Zoom result");
      const output = result.content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("");
      outputs.push(output);
      const page = Schema.decodeUnknownSync(Page)(JSON.parse(output));
      pages.push(page);
      if (page.nextOffset === null || pages.length > 30) return durableAnswer("Read the tail");
      offset = page.nextOffset;
    }
    return durableAnswer("", [
      {
        type: "toolCall",
        id: `zoom-page-${pages.length}`,
        name: "zoom",
        arguments: { id: 1, n: 1, offset },
      },
    ]);
  });
  const reopened = await f.open();
  await reopened.runtime.prompt(
    "Retrieve the complete saved original",
    "prompt",
    [],
    false,
    ids.second,
  );
  expect(JSON.stringify(f.requests[before])).not.toContain("TAIL_MARK");
  expect(pages.length).toBeGreaterThan(1);
  expect(pages.at(-1)?.nextOffset).toBeNull();
  expect(pages.at(-1)?.text).toContain("TAIL_MARK");
  const combined = pages.map((page) => page.text).join("");
  expect(combined.slice(combined.indexOf("talk: ") + 6)).toBe(original);
  for (const [index, page] of pages.entries()) {
    expect(page).toMatchObject({
      id: 1,
      n: 1,
      entryId: pages[0]?.entryId,
      totalChars: combined.length,
    });
    expect(page.offset).toBe(index === 0 ? 0 : pages[index - 1]?.nextOffset);
    expect(page.text.length).toBeLessThanOrEqual(8_000);
  }
  for (const output of outputs) {
    expect(Buffer.byteLength(output)).toBeLessThan(50 * 1024);
    expect(output.split("\n").length).toBeLessThan(2_000);
  }
});

it.each(["global", "project"])(
  "permanent %s chat recovery does not wake an idle chat or replay its completed input",
  async (kind) => {
    const f = await fixture();
    const scope =
      kind === "global"
        ? undefined
        : {
            sessionId: projectChatSessionId("/idle-project"),
            sessionDir: join(f.directory, "idle-project-chat"),
          };
    const first = await f.open(undefined, undefined, scope);
    await first.runtime.prompt("Completed assignment", "prompt", [], false, ids.first);
    const original = textParts(await first.runtime.snapshot());
    expect(original.map((part) => part.text)).toEqual(["Completed assignment", "Done"]);
    await first.close();
    const before = f.requests.length;

    const reopened = await f.open(undefined, undefined, scope);
    const snapshot = await reopened.runtime.snapshot();
    expect(snapshot.streaming).toBe(false);
    expect(await reopened.runtime.pendingMessages()).toMatchObject({ items: [] });
    expect(textParts(snapshot)).toEqual(original);
    expect(f.requests).toHaveLength(before);
    // Close drains the resumed Harness, proving there was no latent generation task.
    await reopened.close();
    expect(f.requests).toHaveLength(before);

    const next = await f.open(undefined, undefined, scope);
    await next.runtime.prompt("New user input", "prompt", [], false, ids.second);
    expect(f.requests).toHaveLength(before + 1);
    expect(
      textParts(await next.runtime.snapshot())
        .filter((part) => part.role === "user")
        .map((part) => part.text),
    ).toEqual(["Completed assignment", "New user input"]);
  },
);

it("Stop preserves the inbox; send-now retains reference-only attachments and Markdown without image payloads", async () => {
  const f = await fixture();
  f.hold(true);
  const { runtime } = await f.open();
  const active = runtime
    .prompt("Hold", "prompt", [], false, ids.first)
    .catch((error: unknown) => error);
  await Effect.runPromise(Deferred.await(f.started));
  const one = runtime
    .prompt("One", "follow-up", [], false, ids.second)
    .catch((error: unknown) => error);
  const two = runtime
    .prompt(
      "Two",
      "follow-up",
      [{ kind: "input", id: ids.first, name: "sample.png", mimeType: "image/png", byteLength: 6 }],
      true,
      ids.third,
    )
    .catch((error: unknown) => error);
  await f.waitSnapshot(
    runtime,
    (snapshot) =>
      snapshot.parts.filter((part) => part.kind === "text" && part.queuedInput).length === 2,
  );
  await runtime.reorderPendingMessage({ itemId: ids.second, position: 2 });
  expect((await runtime.pendingMessages()).items.map((item) => item.itemId)).toEqual([
    ids.third,
    ids.second,
  ]);
  await runtime.abort();
  expect(await active).toBeInstanceOf(Error);
  expect((await runtime.pendingMessages()).items).toHaveLength(2);
  const held = (await runtime.snapshot()).parts.find(
    (part) => part.kind === "text" && part.queuedInput?.itemId === ids.third,
  );
  expect(held).toMatchObject({
    queuedInput: {
      text: "Two",
      renderUserMessageAsMarkdown: true,
      attachments: [{ kind: "input", name: "sample.png", id: ids.first }],
    },
  });
  f.hold(false);
  await runtime.sendQueuedMessageNow(`queued-${ids.third}`);
  expect(await two).toBeUndefined();
  expect(await one).toBeUndefined();
  const snapshot = await runtime.snapshot();
  expect(
    snapshot.parts
      .filter((part) => part.kind === "text" && part.role === "user")
      .map((part) => (part.kind === "text" ? part.text : "")),
  ).toEqual(["Hold", "Two", "One"]);
  expect(JSON.stringify(f.requests[1])).not.toContain("c2FtcGxl");
  expect(JSON.stringify(f.requests[1])).toContain(ids.first);
});

it("permanent chat recovery retains a stopped run and its queued input without waking it", async () => {
  const f = await fixture();
  f.hold(true);
  const first = await f.open();
  const active = first.runtime
    .prompt("Stop this task", "prompt", [], false, ids.first)
    .catch((error: unknown) => error);
  await Effect.runPromise(Deferred.await(f.started));
  const queued = first.runtime
    .prompt("Retain this queued input", "follow-up", [], false, ids.second)
    .catch((error: unknown) => error);
  await f.waitSnapshot(first.runtime, (snapshot) =>
    snapshot.parts.some((part) => part.kind === "text" && part.queuedInput?.itemId === ids.second),
  );
  await first.runtime.abort();
  expect(await active).toBeInstanceOf(Error);
  expect((await first.runtime.pendingMessages()).items).toHaveLength(1);
  await first.close();
  await queued;
  const before = f.requests.length;
  f.hold(false);

  const reopened = await f.open();
  const snapshot = await reopened.runtime.snapshot();
  expect(snapshot.streaming).toBe(false);
  expect((await reopened.runtime.pendingMessages()).items).toMatchObject([
    { itemId: ids.second, text: "Retain this queued input" },
  ]);
  expect(f.requests).toHaveLength(before);
  await reopened.close();
  expect(f.requests).toHaveLength(before);
});

it("restart resumes a placed run and a linked worker continuation without resubmission or duplicate originals", async () => {
  const f = await fixture();
  f.hold(true);
  const first = await f.open();
  const active = first.runtime
    .prompt("Continue after restart", "prompt", [], false, ids.first)
    .catch((error: unknown) => error);
  await Effect.runPromise(Deferred.await(f.started));
  const workerReport = {
    handleId: ids.third,
    task: "Review project",
    status: "complete",
    resolvedModel: {
      requested: "utility",
      source: "utility",
      provider: "openai",
      modelId: "fixture",
      thinkingLevel: "off",
      fallbacks: [],
    },
    fastMode: false,
    streaming: false,
    parts: [
      {
        id: "worker-result",
        kind: "text",
        role: "assistant",
        status: "complete",
        text: "[WORKER_RESULT](cake://session/worker?message=commit)",
      },
    ],
    usage: { cost: 0.25 },
  };
  const completionId = "4372db14-b078-4fa3-9ffb-92483aca180b";
  const report = first.runtime.notifySubagentCompletion!(workerReport, completionId).catch(
    (error: unknown) => error,
  );
  await f.waitSnapshot(first.runtime, (snapshot) =>
    snapshot.parts.some(
      (part) => part.kind === "text" && part.queuedInput && part.text.includes("WORKER_RESULT"),
    ),
  );
  const queuedReport = (await first.runtime.snapshot()).parts.find(
    (part) => part.kind === "text" && part.subagentReport?.handleId === ids.third,
  );
  expect(queuedReport).toMatchObject({
    subagentReport: { handleId: ids.third, task: "Review project", status: "complete" },
    deliveryState: "queued",
  });
  await first.close();
  await active;
  await report;
  const requests = f.requests.length;
  await f.serviceRuntime.runPromise(f.service.inspect(f.sessionDir, CAKE_CHAT_SESSION_ID));
  expect(f.requests).toHaveLength(requests);
  f.hold(false);
  const second = await f.open();
  const settled = await f.waitSnapshot(
    second.runtime,
    (snapshot) =>
      !snapshot.streaming &&
      snapshot.parts.some(
        (part) => part.kind === "text" && part.subagentReport?.handleId === ids.third,
      ),
  );
  expect(settled.parts.filter((part) => part.kind === "text" && part.role === "user")).toHaveLength(
    2,
  );
  expect(
    settled.parts.filter(
      (part) => part.kind === "text" && part.subagentReport?.handleId === ids.third,
    ),
  ).toHaveLength(1);
  expect(settled.parts.find((part) => part.kind === "text" && part.subagentReport)?.kind).toBe(
    "text",
  );
  expect(JSON.stringify(f.requests.at(-1))).toContain("WORKER_RESULT");
  expect(JSON.stringify(f.requests.at(-1))).toContain(ids.third);
  const reportText = f.requests
    .at(-1)
    ?.messages.flatMap((message) =>
      message.role === "user"
        ? typeof message.content === "string"
          ? [message.content]
          : message.content.flatMap((block) => (block.type === "text" ? [block.text] : []))
        : [],
    )
    .join("\n");
  expect(reportText).toContain('"cost":0.25');
  const requestCount = f.requests.length;
  await second.runtime.notifySubagentCompletion!(workerReport, completionId);
  expect(f.requests).toHaveLength(requestCount);
  const retried = await second.runtime.snapshot();
  expect(
    retried.parts.filter(
      (part) => part.kind === "text" && part.subagentReport?.handleId === ids.third,
    ),
  ).toHaveLength(1);
});

it("closing under a placed run detaches its prompt without failing it, and the reopened chat answers that input", async () => {
  const f = await fixture();
  f.hold(true);
  const first = await f.open();
  const active = first.runtime
    .prompt("Answer after reopen", "prompt", [], false, ids.first)
    .catch((error: unknown) => error);
  await Effect.runPromise(Deferred.await(f.started));
  await first.close();
  // Storage still owns the placed input: this is not the request's outcome.
  expect(await active).toBeInstanceOf(TurnDetachedError);
  f.hold(false);
  const second = await f.open();
  // Restart recovery resubmits the same input ID and receives the run's real result.
  await second.runtime.prompt("Answer after reopen", "prompt", [], false, ids.first);
  expect(f.results.at(-1)).toMatchObject({ stopReason: "stop", text: "Done" });
  const parts = (await second.runtime.snapshot()).parts;
  expect(
    parts.filter(
      (part) => part.kind === "text" && part.role === "user" && part.text === "Answer after reopen",
    ),
  ).toHaveLength(1);
});

it("cancels only queued inputs and warm-cache steering continues without a fresh memory reset", async () => {
  const f = await fixture();
  f.warmCache();
  f.hold(true);
  const { runtime } = await f.open();
  const active = runtime.prompt("Original question", "prompt", [], false, ids.first);
  await Effect.runPromise(Deferred.await(f.started));
  const cancelled = runtime
    .prompt("Cancel this", "follow-up", [], false, ids.second)
    .catch((error: unknown) => error);
  const redirect = runtime.prompt("Redirect this run", "follow-up", [], false, ids.third);
  await f.waitSnapshot(
    runtime,
    (snapshot) =>
      snapshot.parts.filter((part) => part.kind === "text" && part.queuedInput).length === 2,
  );
  await runtime.removeQueuedMessage(`queued-${ids.second}`);
  expect(await cancelled).toBeInstanceOf(Error);
  await runtime.steerQueuedMessage(`queued-${ids.third}`);
  f.hold(false);
  f.finishes[0]!();
  await active;
  await redirect;
  const text = JSON.stringify(f.requests[1]);
  expect(text).toContain("Original question");
  expect(text).toContain("Redirect this run");
  expect(text).not.toContain("user: Original question");
  await expect(runtime.removeQueuedMessage(`queued-${ids.third}`)).rejects.toThrow();
});

it("closing during slow summarization preserves the accepted request checkpoint for restart", async () => {
  const f = await fixture();
  const summaryStarted = Deferred.makeUnsafe<void>();
  const blocked = Deferred.makeUnsafe<string>();
  f.summarize.mockImplementation(({ signal }) => {
    Effect.runSync(Deferred.succeed(summaryStarted, undefined));
    return Effect.runPromise(Deferred.await(blocked), { signal });
  });
  const first = await f.open();
  await first.runtime.prompt("LARGE_ORIGINAL ".repeat(100), "prompt", [], false, ids.first);
  const pending = first.runtime
    .prompt("Accepted before slow preparation", "prompt", [], false, ids.second)
    .catch((error: unknown) => error);
  await Effect.runPromise(Deferred.await(summaryStarted));
  await f.waitSnapshot(first.runtime, (snapshot) =>
    snapshot.parts.some(
      (part) => part.kind === "text" && part.text === "Accepted before slow preparation",
    ),
  );
  await first.close();
  await pending;
  f.summarize.mockResolvedValue("user: large original retained; zoom for exact detail");
  const second = await f.open();
  const settled = await f.waitSnapshot(
    second.runtime,
    (snapshot) =>
      !snapshot.streaming &&
      snapshot.parts.filter((part) => part.kind === "text" && part.role === "assistant").length ===
        2,
  );
  expect(
    settled.parts.filter(
      (part) => part.kind === "text" && part.text === "Accepted before slow preparation",
    ),
  ).toHaveLength(1);
  expect(f.requests).toHaveLength(2);
});

it("does not replay a session-creation mutation interrupted after its external side effect", async () => {
  const f = await fixture();
  const invoked = Deferred.makeUnsafe<void>();
  const blocked = Deferred.makeUnsafe<never>();
  const invoke = vi.fn<NonNullable<CakeSessionRuntimeSetup["globalControl"]>["invoke"]>(
    (_input, signal) => {
      // The worker exists externally, but its tool result has not reached SQLite yet.
      Effect.runSync(Deferred.succeed(invoked, undefined));
      return Effect.runPromise(Deferred.await(blocked), { signal });
    },
  );
  const control: NonNullable<CakeSessionRuntimeSetup["globalControl"]> = {
    tools: [
      {
        command: "sessions.create",
        topic: "sessions",
        summary: "Create a Project Session",
        parameters: {
          type: "object",
          properties: {
            projectPath: { type: "string" },
            name: { type: "string" },
            initialPrompt: { type: "string" },
          },
          required: ["projectPath", "name", "initialPrompt"],
          additionalProperties: false,
        },
      },
    ],
    invoke,
  };
  f.answer((index) =>
    index === 1
      ? durableAnswer("", [
          {
            type: "toolCall",
            id: "spawn-once",
            name: "cake",
            arguments: {
              command: "sessions.create",
              input: { projectPath: "/project", name: "Worker", initialPrompt: "Execute the task" },
            },
          },
        ])
      : durableAnswer("Recovered without respawning"),
  );
  const first = await f.open(control);
  const pending = first.runtime
    .prompt("Create one worker", "prompt", [], false, ids.first)
    .catch((error: unknown) => error);
  await Effect.runPromise(Deferred.await(invoked));
  await first.close();
  await pending;
  const second = await f.open(control);
  const snapshot = await f.waitSnapshot(second.runtime, (value) => !value.streaming);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(
    snapshot.parts.filter((part) => part.kind === "text" && part.text === "Create one worker"),
  ).toHaveLength(1);
});

const partTexts = (parts: ConversationSnapshot["parts"]) =>
  parts.flatMap((part) => (part.kind === "text" ? [{ role: part.role, text: part.text }] : []));
const textParts = (snapshot: ConversationSnapshot) => partTexts(snapshot.parts);
/** Side chats display the parent's inherited originals (originalHistory) above their own dialogue. */
const sideTextParts = (parts: ConversationSnapshot["parts"]) => ({
  inherited: partTexts(parts.filter((part) => part.originalHistory)),
  own: partTexts(parts.filter((part) => !part.originalHistory)),
});
const entryOf = (snapshot: ConversationSnapshot, text: string) => {
  const part = snapshot.parts.find(
    (candidate) => candidate.kind === "text" && candidate.text === text,
  );
  if (part?.kind !== "text" || part.entryId === undefined) throw new Error(`No entry for ${text}`);
  return part.entryId;
};

it("forks a side chat from Cake Chat's exact provider context and leaves Cake Chat untouched", async () => {
  const f = await fixture();
  f.answer((index) =>
    index === 1
      ? durableAnswer("", [
          { type: "toolCall", id: "read-1", name: "read", arguments: { path: "missing.txt" } },
        ])
      : index === 2
        ? durableAnswer("First answer")
        : index === 3
          ? durableAnswer("Second answer")
          : index === 4
            ? durableAnswer("Side answer")
            : durableAnswer("Third answer"),
  );
  const { runtime } = await f.open();
  await runtime.prompt("First question", "prompt", [], false, ids.first);
  await runtime.prompt("Second question", "prompt", [], false, ids.second);
  const before = await runtime.snapshot();
  const summaries = f.summarize.mock.calls.length;

  // Anchored at a user message whose reply needed a tool round: the fork lands on the
  // completed reply, never on a dangling tool call.
  const fork = await runtime.fork(entryOf(before, "First question"), "Side chat");
  expect(fork.sessionId).toMatch(/:side-chat:\d+$/);
  const side = await f.openSideChat(fork.sessionId);
  const inherited = [
    { role: "user", text: "First question" },
    { role: "assistant", text: "First answer" },
  ];
  expect(sideTextParts((await side.runtime.snapshot()).parts)).toEqual({ inherited, own: [] });
  await side.runtime.prompt("Side question", "prompt", [], false, ids.first);

  // The fork's first request extends Cake Chat's last request for that exchange
  // byte-for-byte: same system prompt, offered tools, memory view and tool round.
  const parent = f.requests[1]!;
  const forked = f.requests[3]!;
  expect(forked.systemPrompt).toEqual(parent.systemPrompt);
  expect(forked.tools).toEqual(parent.tools);
  expect(forked.messages.slice(0, parent.messages.length)).toEqual(parent.messages);
  const [reply, question, ...rest] = forked.messages.slice(parent.messages.length);
  expect(rest).toEqual([]);
  expect(reply).toMatchObject({
    role: "assistant",
    content: [{ type: "text", text: "First answer" }],
  });
  expect(JSON.stringify(question)).toContain("Side question");
  expect(JSON.stringify(question)).toContain("<cake-side-chat>");
  expect(JSON.stringify(forked)).not.toContain("Second question");
  expect(JSON.stringify(forked)).not.toContain("cake-input-presentation");

  // The side chat shows inherited originals up to the fork point, then its own exchange
  // without the model-only note.
  expect(sideTextParts((await side.runtime.snapshot()).parts)).toEqual({
    inherited,
    own: [
      { role: "user", text: "Side question" },
      { role: "assistant", text: "Side answer" },
    ],
  });
  const preview = await f.serviceRuntime.runPromise(f.service.inspectSideChat(fork.sessionId));
  expect(
    preview?.parts
      .filter((part) => !part.originalHistory)
      .map((part) => part.kind === "text" && part.text),
  ).toEqual(["Side question", "Side answer"]);

  // Cake Chat's transcript, queue, usage and memory never see the side chat.
  const after = await runtime.snapshot();
  expect(after.parts).toEqual(before.parts);
  expect(after.usage).toEqual(before.usage);
  expect(await runtime.pendingMessages()).toEqual({ items: [] });
  expect(f.summarize.mock.calls.length).toBe(summaries);
  await runtime.prompt("Third question", "prompt", [], false, ids.third);
  const next = JSON.stringify(f.requests[4]);
  expect(next).toContain("Second answer");
  expect(next).not.toContain("Side question");
  expect(next).not.toContain("Side answer");
  expect(next).not.toContain("<cake-side-chat>");
  expect(JSON.stringify(f.summarize.mock.calls)).not.toContain("Side answer");
  expect(sideTextParts((await side.runtime.snapshot()).parts).own).toHaveLength(2);
});

it("keeps side-chat forks across restart and inherits declared Cake controls", async () => {
  const f = await fixture();
  const invoke = vi.fn<NonNullable<CakeSessionRuntimeSetup["globalControl"]>["invoke"]>(
    async () => ({ ok: true }),
  );
  f.answer((index) =>
    index === 1
      ? durableAnswer("Parent answer")
      : index === 2
        ? durableAnswer("", [
            {
              type: "toolCall",
              id: "cake-1",
              name: "cake",
              arguments: {
                command: "sessions.send",
                input: { sessionId: CAKE_CHAT_SESSION_ID, text: "Message parent" },
              },
            },
          ])
        : durableAnswer(index === 3 ? "Side answer" : "Later side answer"),
  );
  const controls = {
    tools: backendAgentTools().filter((tool) => tool.command === "sessions.send"),
    invoke,
  };
  const first = await f.open(controls);
  await first.runtime.prompt("Parent question", "prompt", [], false, ids.first);
  const parentParts = (await first.runtime.snapshot()).parts;
  const fork = await first.runtime.fork(
    entryOf(await first.runtime.snapshot(), "Parent answer"),
    "Side chat",
  );
  const side = await f.openSideChat(fork.sessionId, undefined, controls);
  await side.runtime.prompt("Message parent", "prompt", [], false, ids.first);
  // A reply without tool rounds leaves only Cake Chat's run reset before the fork point;
  // the fork still repeats that request exactly instead of re-sending the system prompt.
  const parent = f.requests[0]!;
  const forked = f.requests[1]!;
  expect(forked.messages.slice(0, parent.messages.length)).toEqual(parent.messages);
  expect(forked.messages.slice(parent.messages.length).map((message) => message.role)).toEqual([
    "assistant",
    "user",
  ]);
  // Session-keyed provider caches see the same identity as Cake Chat.
  expect(f.providerSessions[1]).toBe(f.providerSessions[0]);
  expect(invoke).toHaveBeenCalledWith(
    expect.objectContaining({
      name: "sessions.send",
      arguments: { sessionId: CAKE_CHAT_SESSION_ID, text: "Message parent" },
    }),
    expect.any(AbortSignal),
  );
  expect(f.requests[2]!.messages).toContainEqual(
    expect.objectContaining({
      role: "toolResult",
      toolName: "cake",
      content: expect.arrayContaining([
        expect.objectContaining({
          text: expect.stringMatching(/"ok"\s*:\s*true/),
        }),
      ]),
    }),
  );
  await side.close();
  await first.close();

  const second = await f.open(controls);
  expect((await second.runtime.snapshot()).parts).toEqual(parentParts);
  const reopened = await f.openSideChat(fork.sessionId, undefined, controls);
  const reopenedText = sideTextParts((await reopened.runtime.snapshot()).parts);
  expect(reopenedText.inherited).toEqual([
    { role: "user", text: "Parent question" },
    { role: "assistant", text: "Parent answer" },
  ]);
  expect(reopenedText.own.filter((part) => part.text !== "")).toEqual([
    { role: "user", text: "Message parent" },
    { role: "assistant", text: "Side answer" },
  ]);
  await reopened.runtime.prompt("Follow up", "prompt", [], false, ids.second);
  const followUp = JSON.stringify(f.requests[3]);
  expect(followUp).toContain("Parent answer");
  expect(followUp).toContain("Side answer");
  // The orientation note is sent once, with the first side-chat input.
  expect(followUp.split("<cake-side-chat>")).toHaveLength(2);
  expect((await second.runtime.snapshot()).parts).toEqual(parentParts);
});

it("rejects side-chat forks from a message without a completed reply", async () => {
  const f = await fixture();
  f.hold(true);
  const { runtime } = await f.open();
  const pending = runtime.prompt("Still running", "prompt", [], false, ids.first);
  await Effect.runPromise(Deferred.await(f.started));
  const snapshot = await f.waitSnapshot(runtime, (value) =>
    value.parts.some(
      (part) => part.kind === "text" && part.text === "Still running" && part.entryId,
    ),
  );
  await expect(runtime.fork(entryOf(snapshot, "Still running"), "Side chat")).rejects.toThrow(
    "has no completed reply",
  );
  await expect(runtime.fork("999999", "Side chat")).rejects.toThrow("no longer available");
  f.hold(false);
  f.finishes[0]!();
  await pending;
});

it.each(["global", "project"] as const)(
  "keeps %s Cake Chat committed sequential tools live and restores Pi durations on reload",
  async (scope) => {
    const f = await fixture();
    const entered = [Deferred.makeUnsafe<void>(), Deferred.makeUnsafe<void>()];
    const release = [Deferred.makeUnsafe<void>(), Deferred.makeUnsafe<void>()];
    let call = 0;
    const control: NonNullable<CakeSessionRuntimeSetup["globalControl"]> = {
      tools: [
        {
          command: "sessions.list",
          topic: "sessions",
          summary: "List sessions",
          parameters: { type: "object", properties: {}, additionalProperties: false },
        },
      ],
      invoke: async (_input, signal) => {
        const index = call++;
        Effect.runSync(Deferred.succeed(entered[index]!, undefined));
        await Effect.runPromise(Deferred.await(release[index]!), { signal });
        return { sessions: [] };
      },
    };
    f.answer((index) =>
      index === 2
        ? durableAnswer("", [
            {
              type: "toolCall",
              id: "parity",
              name: "cake",
              arguments: { command: "sessions.list", input: {} },
            },
            {
              type: "toolCall",
              id: "audit",
              name: "cake",
              arguments: { command: "sessions.list", input: {} },
            },
            { type: "toolCall", id: "zoom", name: "zoom", arguments: { id: 0, n: 1 } },
          ])
        : durableAnswer("Done"),
    );
    const location =
      scope === "project"
        ? {
            sessionId: projectChatSessionId(f.directory),
            sessionDir: join(f.directory, "project-chat"),
          }
        : undefined;
    const first = await f.open(control, undefined, location);
    await first.runtime.prompt("Seed zoom originals", "prompt", [], false, ids.second);
    f.hold(true);
    const pending = first.runtime.prompt("Check sessions", "prompt", [], false, ids.first);
    await Effect.runPromise(Deferred.await(f.started));
    const tools = (snapshot: ConversationSnapshot) =>
      snapshot.parts.filter((part) => part.kind === "tool");
    const streamed = await f.waitSnapshot(
      first.runtime,
      (snapshot) => tools(snapshot).length === 3,
    );
    expect(tools(streamed).map((part) => part.state)).toEqual(["running", "running", "running"]);
    f.hold(false);
    f.finishes[1]!();
    await Effect.runPromise(Deferred.await(entered[0]!));
    const blocked = await first.runtime.snapshot();
    expect(blocked.streaming).toBe(true);
    expect(tools(blocked)).toMatchObject([
      { id: "tool-parity", state: "running", startedAt: expect.any(Number) },
      { id: "tool-audit", state: "running", startedAt: null },
      { id: "tool-zoom", state: "running", startedAt: null },
    ]);
    expect(call).toBe(1);
    Effect.runSync(Deferred.succeed(release[0]!, undefined));
    await Effect.runPromise(Deferred.await(entered[1]!));
    expect(tools(await first.runtime.snapshot())).toMatchObject([
      { state: "success", durationMs: expect.any(Number) },
      { state: "running", startedAt: expect.any(Number) },
      { state: "running", startedAt: null },
    ]);
    Effect.runSync(Deferred.succeed(release[1]!, undefined));
    await pending;
    const settled = tools(await first.runtime.snapshot());
    expect(settled).toHaveLength(3);
    expect(settled).toMatchObject([
      { state: "success", durationMs: expect.any(Number) },
      { state: "success", durationMs: expect.any(Number) },
      { state: "success", durationMs: expect.any(Number) },
    ]);
    await first.close();
    const reopened = await f.open(control, undefined, location);
    expect(tools(await reopened.runtime.snapshot())).toEqual(settled);
    expect(call).toBe(2);
  },
);
