import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { personalInstructions } from "../../src/contracts/application/personal-instructions";
import { projectSessionPurposePrompt } from "../../src/domain/project-sessions/projectSessionPurposePrompt";
import {
  projectInvestigationSystemPrompt,
  readOnlySubagentSystemPrompt,
} from "../../src/services/agent/subagent-system-prompt";
import mutationPolicy from "../../src/services/agent/runtime/prompts/worker-mutations.md?raw";
import investigationOnlyPolicy from "../../src/services/agent/runtime/prompts/worker-investigation-only.md?raw";
import { codexTurnReport } from "../../src/contracts/triggers/plan-limits";
import type { PiTurnResult } from "../../src/contracts/pi/turn-result-data";
import { encodeCrossSessionMessage } from "../../src/contracts/conversations/cross-session-message";
import type { AttachmentReferenceControl } from "../../src/contracts/conversations/attachment-reference-control";
import { cakeOperationImageResult } from "../../src/contracts/agent/cake-operation";
import type { CakeOperationOptions } from "../../src/contracts/agent/cake-operation-options";
import { createProjectSessionRuntime as createCakeSessionRuntime } from "../../src/layers/CakeOperations";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { Effect, Layer, ManagedRuntime, Schema, Stream } from "effect";
import { ArtifactLineageId } from "../../src/contracts/artifacts/artifact-lineage";
import { observe } from "../../src/domain/conversations/conversations";
import { expectPiProjection } from "../helpers/expectPiProjection";
import { familyStorageHarness } from "../app/helpers/familyStorageHarness";
import * as runtimeSnapshot from "../../src/services/pi/runtime/cake-session-runtime-snapshot";
import { makeCakeSessionRuntimesLayer } from "../../src/services/pi/CakeSessionRuntimes";
import {
  CakeSessionRuntimes,
  SessionRuntimeError,
} from "../../src/services/integrations/CakeSessionRuntimes";
import {
  makeRuntimeRecoveryStorageTestLayer,
  options as runtimeOptions,
} from "../app/helpers/piRuntimeFixture";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAgentSession,
  type AgentSession,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { resolveCakePaths } from "../../src/config/CakePaths";
import { piAgentDirectory } from "../../src/services/pi/PiPaths";
import {
  type CakeSessionRuntime,
  type CakeSessionRuntimeEvent,
  type CakeSessionRuntimeOptions,
} from "../../src/services/pi/runtime/cake-session-runtime";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { fixtureAnswer } from "../fixtures/pi-model";
import { piHistoryPages } from "../../src/services/pi/session-memory-history";
import type { DialogueEntry } from "../../src/services/integrations/dialogue";

const temporaryDirectories: string[] = [];
const servers: Server[] = [];
const runtimes: CakeSessionRuntime[] = [];
const nativeSessions: AgentSession[] = [];

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function sseChunk(delta: object, finishReason: string | null = null) {
  return `data: ${JSON.stringify({
    id: "fixture-completion",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1_000),
    model: "fixture-model",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`;
}

function finishTextResponse(response: ServerResponse, text: string, contextTokens?: number) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.write(sseChunk({ role: "assistant", content: text }));
  response.write(sseChunk({}, "stop"));
  if (contextTokens !== undefined)
    response.write(
      `data: ${JSON.stringify({
        id: "fixture-completion",
        object: "chat.completion.chunk",
        created: 0,
        model: "fixture-model",
        choices: [],
        usage: {
          prompt_tokens: contextTokens - 1,
          completion_tokens: 1,
          total_tokens: contextTokens,
        },
      })}\n\n`,
    );
  response.end("data: [DONE]\n\n");
}

async function createTemporaryDirectory() {
  const path = await mkdtemp(join(tmpdir(), "cake-session-runtime-characterization-"));
  temporaryDirectories.push(path);
  return path;
}

async function registerFixtureProvider(
  directory: string,
  respond: (requestIndex: number, response: ServerResponse) => void,
  observeRequest?: (body: Record<string, unknown>) => void,
  secondModel = false,
) {
  let requestCount = 0;
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on("end", () => {
      observeRequest?.(JSON.parse(body) as Record<string, unknown>);
      requestCount += 1;
      respond(requestCount, response);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo | null;
  if (!address) throw new Error("Expected a TCP test server");
  await mkdir(join(directory, ".pi", "extensions"), { recursive: true });
  await writeFile(
    join(directory, ".pi", "extensions", "fixture-provider.ts"),
    `export default function (pi) { pi.registerProvider("fixture-provider", ${JSON.stringify({
      name: "Fixture provider",
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      apiKey: "fixture",
      api: "openai-completions",
      models: [
        ...(secondModel
          ? [
              {
                id: "fixture-switched",
                name: "Switched model",
                reasoning: false,
                input: ["text", "image"],
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                contextWindow: 4096,
                maxTokens: 1024,
              },
            ]
          : []),
        {
          id: "fixture-model",
          name: "Fixture model",
          reasoning: false,
          input: ["text", "image"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 4_096,
          maxTokens: 1_024,
        },
      ],
    })}); }\n`,
  );
  return { requestCount: () => requestCount };
}

async function createFixtureRuntime(
  directory: string,
  events: CakeSessionRuntimeEvent[],
  options: {
    sessionFile?: string;
    keepSavedModel?: boolean;
    sessionRelationshipPrompt?: CakeSessionRuntimeOptions["sessionRelationshipPrompt"];
    personalInstructions?: CakeSessionRuntimeOptions["personalInstructions"];
    isolatedSystemPrompt?: string;
    additionalSystemPrompt?: string;
    projectInvestigation?: boolean;
    allowMutations?: boolean;
    onDialogue?: CakeSessionRuntimeOptions["onDialogue"];
    onInitialTranscriptPersisted?(): void;
    onTurnResult?(turnId: string, result: PiTurnResult): void;
    attachmentReferenceControl?: AttachmentReferenceControl;
    messageParent?: CakeSessionRuntimeOptions["messageParent"];
    hasSharedInputs?: CakeSessionRuntimeOptions["hasSharedInputs"];
    projectReads?: CakeOperationOptions["projectReads"];
    widgets?: Pick<CakeOperationOptions, "readArtifactState" | "readWidgetGuide">;
    requestUi?: CakeSessionRuntimeOptions["requestUi"];
    onEvent?: CakeSessionRuntimeOptions["onEvent"];
  } = {},
) {
  vi.stubEnv("PI_CODING_AGENT_DIR", join(directory, "agent"));
  const runtime = await createCakeSessionRuntime({
    initialConfiguration:
      options.sessionFile && !options.projectInvestigation
        ? undefined
        : {
            provider: "fixture-provider",
            modelId: "fixture-model",
            thinkingLevel: "off",
            fastMode: false,
          },
    cwd: directory,
    agentDir: join(directory, "agent"),
    sessionDir: join(directory, "sessions"),
    newSession: options.sessionFile ? undefined : true,
    sessionFile: options.sessionFile,
    ...(options.projectInvestigation
      ? {
          auxiliary: true,
          ephemeral: !options.sessionFile,
          projectInvestigation: true,
          allowMutations: options.allowMutations,
        }
      : {}),
    attachmentReferenceControl: options.attachmentReferenceControl,
    messageParent: options.messageParent,
    hasSharedInputs: options.hasSharedInputs,
    ...(options.projectReads ? { projectReads: options.projectReads } : null),
    ...options.widgets,
    sessionRelationshipPrompt: options.sessionRelationshipPrompt,
    personalInstructions: options.personalInstructions,
    isolatedSystemPrompt: options.isolatedSystemPrompt,
    additionalSystemPrompt: options.additionalSystemPrompt,
    allowedCakeOperations:
      options.attachmentReferenceControl || options.projectReads
        ? ["attachments.list", "attachments.read"]
        : undefined,
    requestUi: options.requestUi ?? (async () => undefined),
    ...(options.onDialogue ? { onDialogue: options.onDialogue } : null),
    onInitialTranscriptPersisted: options.onInitialTranscriptPersisted,
    onTurnResult: options.onTurnResult,
    onEvent: (event) => {
      events.push(event);
      options.onEvent?.(event);
    },
  });
  runtimes.push(runtime);
  if (!options.keepSavedModel) await runtime.setModel("fixture-provider", "fixture-model");
  events.length = 0;
  return runtime;
}

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.dispose();
  for (const session of nativeSessions.splice(0)) session.dispose();
  vi.unstubAllEnvs();
  for (const server of servers.splice(0))
    await new Promise<void>((resolve) => server.close(() => resolve()));
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("CakeSessionRuntime characterization", () => {
  it("projects a 1,000-entry idle Project Session once before its empty inbox and reconnects to the new branch", async () => {
    const directory = await createTemporaryDirectory();
    const agentDir = join(directory, "agent");
    const sessionDir = join(directory, "sessions");
    vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
    await registerFixtureProvider(directory, (_index, response) =>
      finishTextResponse(response, "Unused"),
    );
    const manager = SessionManager.create(
      directory,
      cakeWorkspaceSessionDirectory(directory, sessionDir),
    );
    const sessionFile = manager.getSessionFile();
    if (!sessionFile) throw new Error("Fixture needs a transcript path");
    const entries = Array.from({ length: 1000 }, (_, i) => ({
      type: "message",
      id: `row-${i}`,
      parentId: i === 0 ? null : `row-${i - 1}`,
      timestamp: new Date(1_000 + i).toISOString(),
      message:
        i % 2 === 0
          ? { role: "user", content: `Entry ${i}`, timestamp: 1_000 + i }
          : {
              ...fixtureAnswer(`Entry ${i}`),
              provider: "fixture-provider",
              model: "fixture-model",
              timestamp: 1_000 + i,
            },
    }));
    await mkdir(dirname(sessionFile), { recursive: true });
    await writeFile(
      sessionFile,
      [manager.getHeader(), ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n",
    );
    const full = runtimeSnapshot.projectCakeSessionRuntimeSnapshot;
    const work: Array<{ parts: number; tree: number }> = [];
    const spy = vi
      .spyOn(runtimeSnapshot, "projectCakeSessionRuntimeSnapshot")
      .mockImplementation((input) => {
        const snapshot = full(input);
        work.push({
          parts: snapshot.parts.filter((part) => part.id.includes("row-")).length,
          tree: snapshot.tree.filter((entry) => entry.id.startsWith("row-")).length,
        });
        return snapshot;
      });
    const backend = ManagedRuntime.make(
      Layer.merge(
        familyStorageHarness().layer,
        makeCakeSessionRuntimesLayer({
          sessionIds: () => Stream.empty,
          catalog: () => Stream.empty,
          catalogEntry: () => Effect.succeed(undefined),
          inspect: () => Effect.succeed(undefined),
          changelog: () => Effect.succeed(""),
          createRuntime: (opts) =>
            Effect.tryPromise({
              try: () => createCakeSessionRuntime(opts),
              catch: (cause) =>
                new SessionRuntimeError({ operation: "createRuntime", message: String(cause) }),
            }),
        }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
      ),
    );
    try {
      await backend.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* (yield* CakeSessionRuntimes).acquire(
              runtimeOptions({
                cwd: directory,
                agentDir,
                sessionDir,
                sessionFile,
                sessionId: manager.getSessionId(),
              }),
            );
            const [initial, emptyInbox, branch] = yield* observe(handle).pipe(
              Stream.tap((update) =>
                update.revision === 2
                  ? Effect.sync(() => expect(work).toEqual([{ parts: 1000, tree: 1000 }])).pipe(
                      // Selecting a user entry returns its text for editing and leaves its parent active.
                      Effect.andThen(handle.navigate("row-98", { summarize: false })),
                    )
                  : Effect.void,
              ),
              Stream.take(3),
              Stream.runCollect,
            );
            expect(initial).toMatchObject({
              _tag: "Snapshot",
              revision: 1,
              snapshot: { streaming: false },
            });
            expect(emptyInbox).toMatchObject({
              _tag: "Event",
              revision: 2,
              event: { _tag: "IncomingUpdated", parts: [] },
            });
            const [reconnect] = yield* observe(handle).pipe(Stream.take(1), Stream.runCollect);
            if (reconnect?._tag !== "Snapshot") throw new Error("Missing reconnect snapshot");
            expect(branch).toMatchObject({
              _tag: "Event",
              revision: 3,
              event: {
                _tag: "SnapshotUpdated",
                snapshot: { parts: reconnect.snapshot.parts },
              },
            });
            expect(
              reconnect.snapshot.parts.filter(
                (part) => typeof part === "object" && part !== null && "entryId" in part,
              ),
            ).toHaveLength(98);
            expect(
              reconnect.snapshot.tree.filter(
                (entry) =>
                  typeof entry === "object" &&
                  entry !== null &&
                  "id" in entry &&
                  typeof entry.id === "string" &&
                  entry.id.startsWith("row-"),
              ),
            ).toHaveLength(1000);
          }),
        ),
      );
    } finally {
      await backend.dispose();
      spy.mockRestore();
    }
  });

  it("reopens a retired Antigravity model and history without sending until an explicit Pi model switch", async () => {
    const directory = await createTemporaryDirectory();
    const provider = await registerFixtureProvider(directory, (_index, response) =>
      finishTextResponse(response, "Pi continuation"),
    );
    const manager = SessionManager.create(
      directory,
      cakeWorkspaceSessionDirectory(directory, join(directory, "sessions")),
    );
    manager.appendModelChange("antigravity", "saved-variant");
    manager.appendMessage({ role: "user", content: "Original question", timestamp: 1 });
    const id = crypto.randomUUID();
    manager.appendCustomEntry("cake.antigravity.start/v1", { id });
    manager.appendCustomMessageEntry(
      "cake.antigravity.reply/v1",
      [
        { type: "text", text: "[External assistant context]" },
        { type: "text", text: "Historic reply" },
      ],
      true,
      { id, sessionId: manager.getSessionId(), cwd: directory, status: "new", segments: ["text"] },
    );
    const sessionFile = manager.getSessionFile();
    if (!sessionFile) throw new Error("Fixture needs a transcript path");
    const runtime = await createFixtureRuntime(directory, [], {
      sessionFile,
      keepSavedModel: true,
    });
    const snapshot = await runtime.snapshot();
    expect(snapshot.model).toEqual({
      provider: "antigravity",
      id: "saved-variant",
      name: "Antigravity (removed)",
    });
    expect(snapshot.models.some((model) => model.provider === "antigravity")).toBe(false);
    expect(snapshot.parts).toContainEqual(
      expect.objectContaining({ text: "Historic reply", role: "assistant" }),
    );
    await expect(runtime.prompt("Do not reroute", "prompt", [])).rejects.toThrow(
      /choose another model/i,
    );
    expect(provider.requestCount()).toBe(0);
    await runtime.setModel("fixture-provider", "fixture-model");
    await runtime.prompt("Explicit Pi continuation", "prompt", []);
    expect(provider.requestCount()).toBe(1);
    expect((await runtime.snapshot()).parts).toContainEqual(
      expect.objectContaining({ text: "Pi continuation" }),
    );
  });

  it("joins Pi cancellation before model handoff and continues once with queued input retained", async () => {
    const directory = await createTemporaryDirectory();
    const firstStarted = deferred();
    const requests: Record<string, unknown>[] = [];
    await registerFixtureProvider(
      directory,
      (index, response) => {
        if (index === 1) {
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.write(sseChunk({ role: "assistant", content: "Working" }));
          firstStarted.resolve();
        } else finishTextResponse(response, "Continued under switched model");
      },
      (body) => requests.push(body),
      true,
    );
    const continued = deferred();
    const queuedReady = deferred();
    const runtime = await createFixtureRuntime(directory, [], {
      onEvent: (event) => {
        if (event.type !== "part-updated" || event.part.kind !== "text") return;
        if (event.part.text === "Queued human input" && event.part.deliveryState === "queued")
          queuedReady.resolve();
        if (
          event.part.role === "assistant" &&
          event.part.status === "complete" &&
          event.part.text.includes("Continued under switched model")
        )
          continued.resolve();
      },
    });
    const pending = runtime
      .prompt("Original work", "prompt", [], false, "original")
      .catch((error: unknown) => error);
    await firstStarted.promise;
    void runtime
      .prompt("Queued human input", "follow-up", [], false, "queued")
      .catch(() => undefined);
    await queuedReady.promise;
    expect((await runtime.listQueuedMessages()).followUp).toContain("Queued human input");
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
    try {
      const result = await handles.runPromise(
        Effect.gen(function* () {
          const handle = yield* (yield* CakeSessionRuntimes).acquire(
            runtimeOptions({ sessionId: runtime.sessionId }),
          );
          return yield* handle.switchModel({
            provider: "fixture-provider",
            modelId: "fixture-switched",
            thinkingLevel: "off",
            fastMode: false,
          });
        }).pipe(Effect.scoped),
      );
      expect(result.status).toBe("continued");
      await pending;
      await continued.promise;
      expect(requests[0]?.model).toBe("fixture-model");
      expect(requests.slice(1).every((request) => request.model === "fixture-switched")).toBe(true);
      const final = await runtime.snapshot();
      expect(final.model?.id).toBe("fixture-switched");
      expect(
        final.parts.filter(
          (part) => part.kind === "text" && part.role === "user" && part.text === "Continue.",
        ),
      ).toHaveLength(1);
      expect(JSON.stringify(final.parts)).toContain("Queued human input");
    } finally {
      await handles.dispose();
    }
  });

  it("loads a subfolder Project's own and repository resources without asking for trust", async () => {
    const repository = await createTemporaryDirectory();
    const project = join(repository, "src", "system", "agents");
    await mkdir(project, { recursive: true });
    await registerFixtureProvider(project, (_index, response) =>
      finishTextResponse(response, "unused"),
    );
    await writeFile(
      join(project, ".pi", "extensions", "local-command.ts"),
      `export default function (pi) { pi.registerCommand("project-command", {
        description: "Project resource", handler: async () => {}
      }); }`,
    );
    // Pi gates ancestor .agents/skills by project trust too.
    await mkdir(join(repository, ".agents", "skills", "repo-skill"), { recursive: true });
    await writeFile(
      join(repository, ".agents", "skills", "repo-skill", "SKILL.md"),
      "---\nname: repo-skill\ndescription: Repository skill\n---\nRepository skill body.\n",
    );
    const requestUi = vi.fn<CakeSessionRuntimeOptions["requestUi"]>(async () => undefined);
    const runtime = await createFixtureRuntime(project, [], { requestUi });
    const commands = (await runtime.snapshot()).commands.map((command) => command.name);
    expect(commands).toContain("project-command");
    expect(commands).toContain("skill:repo-skill");
    expect(requestUi).not.toHaveBeenCalled();
  });

  it("idle-only targeted compaction completes through real Pi and preserves original history", async () => {
    const directory = await createTemporaryDirectory();
    await registerFixtureProvider(directory, (_index, response) =>
      finishTextResponse(response, "Settled response"),
    );
    await mkdir(join(directory, "agent"), { recursive: true });
    await writeFile(
      join(directory, "agent", "settings.json"),
      JSON.stringify({
        compaction: { enabled: false, keepRecentTokens: 1, reserveTokens: 128 },
      }),
    );
    await writeFile(
      join(directory, ".pi", "extensions", "compaction.ts"),
      `export default function (pi) {
      pi.on("session_before_compact", (event) => ({ compaction: {
        summary: "Summary: " + event.customInstructions,
        firstKeptEntryId: event.preparation.firstKeptEntryId,
        tokensBefore: event.preparation.tokensBefore,
      } }));
    }`,
    );
    const events: CakeSessionRuntimeEvent[] = [];
    const runtime = await createFixtureRuntime(directory, events);
    await runtime.prompt("ORIGINAL_TARGET_HISTORY", "prompt", []);
    await runtime.prompt("Keep the decision", "prompt", []);
    const identity = runtime.sessionId;
    const file = runtime.sessionFile;
    const originalIds = SessionManager.open(file)
      .getBranch()
      .map((entry) => entry.id);
    expect(runtime.compactIfIdle).toBeTypeOf("function");
    expect(await runtime.compactIfIdle?.("Preserve decisions")).toEqual({ status: "compacted" });
    expect(runtime.sessionId).toBe(identity);
    expect(runtime.sessionFile).toBe(file);
    const entries = SessionManager.open(file).getEntries();
    expect(entries.filter((entry) => originalIds.includes(entry.id))).toHaveLength(
      originalIds.length,
    );
    expect(entries).toContainEqual(
      expect.objectContaining({ type: "compaction", summary: "Summary: Preserve decisions" }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({ type: "part-removed", partId: "active-compaction" }),
    );
    const count = entries.length;
    expect(await runtime.compactIfIdle?.()).toEqual({ status: "unchanged" });
    expect(SessionManager.open(file).getEntries()).toHaveLength(count);
  });

  it("keeps a regular Project Session's prefix after elapsed cache lifetime without adding an expiry compaction trigger", async () => {
    const directory = await createTemporaryDirectory();
    const requests: Record<string, unknown>[] = [];
    await registerFixtureProvider(
      directory,
      (_index, response) => finishTextResponse(response, "Continued"),
      (body) => requests.push(body),
    );
    const runtime = await createFixtureRuntime(directory, []);
    const identity = runtime.sessionId;
    await runtime.prompt("REGULAR_EXPIRY_ORIGINAL", "prompt", []);
    const later = Date.now() + 2 * 60 * 60_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    try {
      await runtime.prompt("Continue after elapsed cache lifetime", "prompt", []);
      expect(runtime.sessionId).toBe(identity);
      expect(JSON.stringify(requests.at(-1))).toContain("REGULAR_EXPIRY_ORIGINAL");
      expect(
        SessionManager.open(runtime.sessionFile)
          .getBranch()
          .filter((entry) => entry.type === "compaction"),
      ).toHaveLength(0);
    } finally {
      clock.mockRestore();
    }
  });
  it("backpressures live dialogue at one entry and replays identical public prose", async () => {
    const directory = await createTemporaryDirectory();
    const provider = await registerFixtureProvider(directory, (_, response) =>
      finishTextResponse(
        response,
        '<cake-todo>{"turnId":"opaque","todoId":null}</cake-todo>[[cake:answer]] Seven.[[cake:display]] By the window.',
      ),
    );
    const entered = deferred();
    const release = deferred();
    const captured: DialogueEntry[] = [];
    let active = 0;
    let peak = 0;
    const runtime = await createFixtureRuntime(directory, [], {
      onDialogue: async ({ entries }) => {
        active += entries.length;
        peak = Math.max(active, peak);
        entered.resolve();
        await release.promise;
        captured.push(...entries);
        active -= entries.length;
      },
    });
    const first = runtime.prompt("How many?", "prompt", []);
    await entered.promise;
    try {
      expect(provider.requestCount()).toBe(0);
      expect(active).toBe(1);
    } finally {
      release.resolve();
    }
    await first;
    await runtime.prompt("How many?", "prompt", []);
    expect(peak).toBe(1);
    expect(captured.map((entry) => entry.text)).toEqual([
      "How many?",
      "Seven.\nBy the window.",
      "How many?",
      "Seven.\nBy the window.",
    ]);
    const pages = await Effect.runPromise(
      piHistoryPages(runtime.sessionFile, runtime.sessionId).pipe(Stream.runCollect),
    );
    const publicRow = ({ id, role, text }: DialogueEntry) => ({ id, role, text });
    expect(pages.flatMap((page) => page.entries).map(publicRow)).toEqual(captured.map(publicRow));
  });

  it("captures the exact persisted Pi result entry for an artifact-only correlated answer", async () => {
    const directory = await createTemporaryDirectory();
    const text = "[Drawing](cake://artifact/result)";
    await registerFixtureProvider(directory, (_index, response) =>
      finishTextResponse(response, text),
    );
    const results: PiTurnResult[] = [];
    const runtime = await createFixtureRuntime(directory, [], {
      onTurnResult: (_turnId, result) => results.push(result),
    });
    await runtime.prompt(
      encodeCrossSessionMessage("Produce the drawing", {
        version: 1,
        messageId: "00000000-0000-4000-8000-000000000001",
        threadId: "00000000-0000-4000-8000-000000000001",
        sequence: 1,
        expectsResponse: true,
        resultDelivery: "reply",
        sender: { kind: "cake-chat", sessionId: "creator", title: "Creator" },
      }),
      "prompt",
      [],
      false,
      "result-turn",
    );
    const entry = SessionManager.open(runtime.sessionFile)
      .getBranch()
      .findLast((entry) => entry.type === "message" && entry.message.role === "assistant");
    expect(entry?.id).toEqual(expect.any(String));
    expect(results).toEqual([
      expect.objectContaining({ text, entryId: entry?.id, respondsToSessionId: "creator" }),
    ]);
  });

  it("tells which turn ChatGPT's limit ended", async () => {
    const directory = await createTemporaryDirectory();
    await registerFixtureProvider(directory, (index, response) => {
      if (index === 1) return finishTextResponse(response, "Done");
      const message =
        index === 2
          ? "You have hit your ChatGPT usage limit (plus plan). Try again in ~42 min."
          : "Bad request";
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message } }));
    });
    const refused: unknown[] = [];
    const runtime = await createFixtureRuntime(directory, [], {
      onTurnResult: (turnId, result) => refused.push(codexTurnReport(turnId, result, Date.now())),
    });
    for (const turnId of ["answered", "refused", "broken"])
      await runtime.prompt("Go on", "prompt", [], false, turnId);
    expect(refused).toEqual([
      undefined,
      { planId: "openai-codex", refusedTurnId: "refused" },
      undefined,
    ]);
  });

  it("signals initial durability after Pi writes the user message, without waiting for the provider", async () => {
    const directory = await createTemporaryDirectory();
    const persisted = deferred();
    const release = deferred();
    let signals = 0;
    await registerFixtureProvider(directory, (_index, response) => {
      void release.promise.then(() => finishTextResponse(response, "Finished"));
    });
    const runtime = await createFixtureRuntime(directory, [], {
      onInitialTranscriptPersisted() {
        signals++;
        persisted.resolve();
      },
    });
    let finished = false;
    const turn = runtime
      .prompt("Read this assignment", "prompt", [
        {
          kind: "input",
          id: "10000000-0000-4000-8000-000000000001",
          name: "context.txt",
          mimeType: "text/plain",
          byteLength: 18,
        },
      ])
      .then(() => {
        finished = true;
      });
    try {
      await Promise.race([
        persisted.promise,
        turn.then(() => {
          throw new Error("Turn finished before persistence was signaled");
        }),
      ]);
      const sessions = await SessionManager.list(
        directory,
        cakeWorkspaceSessionDirectory(directory, join(directory, "sessions")),
      );
      expect(sessions.map((session) => session.id)).toContain(runtime.sessionId);
      const manager = SessionManager.open(runtime.sessionFile);
      expect(
        manager
          .getBranch()
          .some((entry) => entry.type === "message" && entry.message.role === "user"),
      ).toBe(true);
      expect(finished).toBe(false);
      expect(signals).toBe(1);
    } finally {
      release.resolve();
      await turn;
    }
    expect(signals).toBe(1);
  });
  it.each([false, true])(
    "resumes the same transcript from its configured directory (direct=%s)",
    async (directSessionDir) => {
      const directory = await createTemporaryDirectory();
      const agentDir = join(directory, "agent");
      vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
      const sessionRoot = join(directory, "sessions");
      const sessionDir = directSessionDir
        ? sessionRoot
        : cakeWorkspaceSessionDirectory(directory, sessionRoot);
      const manager = SessionManager.create(directory, sessionDir);
      manager.appendMessage({ role: "user", content: "Retain this discussion", timestamp: 1 });
      manager.appendMessage({
        role: "assistant",
        content: [{ type: "text", text: "Persisted discussion answer" }],
        api: "openai-completions",
        provider: "openai",
        model: "gpt-4o",
        usage: {
          input: 10,
          output: 5,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 15,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "stop",
        timestamp: 2,
      });
      const options = {
        cwd: directory,
        agentDir,
        sessionDir: sessionRoot,
        directSessionDir,
        auxiliary: directSessionDir,
        requestUi: async () => undefined,
        onEvent: () => {},
      };
      for (const target of [
        { sessionId: manager.getSessionId() },
        { sessionFile: manager.getSessionFile() ?? undefined },
      ]) {
        const runtime = await createCakeSessionRuntime({ ...options, ...target });
        runtimes.push(runtime);
        expect(runtime.sessionId).toBe(manager.getSessionId());
        expect(runtime.sessionFile).toBe(manager.getSessionFile());
        expect(JSON.stringify((await runtime.snapshot()).parts)).toContain(
          "Persisted discussion answer",
        );
        await runtime.dispose();
      }
      const fresh = await createCakeSessionRuntime({
        ...options,
        newSession: true,
        initialConfiguration: {
          provider: "openai",
          modelId: "gpt-4o",
          thinkingLevel: "off",
          fastMode: false,
        },
      });
      runtimes.push(fresh);
      expect(dirname(fresh.sessionFile)).toBe(sessionDir);
    },
  );

  it.each(["Project Session", "context fork without history"])(
    "delivers Cake's standing product ownership to a fresh %s, not an unrelated project",
    async (kind) => {
      const instructions = await readFile(new URL("../../AGENTS.md", import.meta.url), "utf8");
      // The whole standing section is delivered verbatim from the checkout's file.
      const heading = "## Own the product while dogfooding";
      const start = instructions.indexOf(heading);
      expect(start).toBeGreaterThanOrEqual(0);
      const end = instructions.indexOf("\n## ", start + heading.length);
      const required = [instructions.slice(start, end === -1 ? undefined : end).trim()];
      for (const cakeProject of [true, false]) {
        const directory = await createTemporaryDirectory();
        const bodies: Array<Record<string, unknown>> = [];
        await registerFixtureProvider(
          directory,
          (_index, response) => finishTextResponse(response, "Fixture reply, not compliance proof"),
          (body) => bodies.push(body),
        );
        await writeFile(
          join(directory, "AGENTS.md"),
          cakeProject ? instructions : "UNRELATED_PROJECT_POLICY",
        );
        const runtime = await createFixtureRuntime(directory, [], {
          projectInvestigation: kind !== "Project Session",
        });
        await runtime.prompt("Inspect only; do not change files", "prompt", []);
        expect(bodies).toHaveLength(1);
        const body = bodies[0];
        for (const fragment of required) {
          const systemInstruction = expect.arrayContaining([
            expect.objectContaining({ role: "system", content: expect.stringContaining(fragment) }),
          ]);
          if (cakeProject) expect(body?.messages).toEqual(systemInstruction);
          else expect(JSON.stringify(body)).not.toContain(fragment);
        }
        if (kind !== "Project Session")
          expect(body?.messages).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                role: "system",
                content: expect.stringContaining(
                  projectInvestigationSystemPrompt({ allowMutations: false }),
                ),
              }),
            ]),
          );
        await runtime.dispose();
      }
    },
  );

  it.each(["user", "delegated", "automation", "isolated subagent"] as const)(
    "delivers universal guidance exactly once with only the intended scope in %s",
    async (kind) => {
      const directory = await createTemporaryDirectory();
      const bodies: Array<Record<string, unknown>> = [];
      await registerFixtureProvider(
        directory,
        (_index, response) => finishTextResponse(response, "Done"),
        (body) => bodies.push(body),
      );
      await writeFile(join(directory, "AGENTS.md"), "PROJECT_POLICY_SENTINEL");
      const state = {
        ...defaultApplicationState(),
        globalCustomInstructions: "UNIVERSAL_SCOPE",
        userSessionInstructions: "USER_SCOPE",
        delegatedSessionInstructions: "DELEGATED_SCOPE",
        cakeChatPreferences: { instructions: "DURABLE_SCOPE" },
      };
      const scope = kind === "user" ? "user" : kind === "automation" ? "global" : "delegated";
      const runtime = await createFixtureRuntime(directory, [], {
        isolatedSystemPrompt: kind === "isolated subagent" ? "Isolated worker role" : undefined,
        personalInstructions: async () => personalInstructions(state, scope),
      });
      await runtime.prompt("Inspect this task", "prompt", []);
      const request = JSON.stringify(
        (bodies.at(-1)!.messages as Array<{ role: string }>).filter(
          (message) => message.role === "system",
        ),
      );
      expect(request.split("UNIVERSAL_SCOPE")).toHaveLength(2);
      expect(request.includes("USER_SCOPE")).toBe(scope === "user");
      expect(request.includes("DELEGATED_SCOPE")).toBe(scope === "delegated");
      expect(request).not.toContain("DURABLE_SCOPE");
      expect(request.includes("PROJECT_POLICY_SENTINEL")).toBe(kind !== "isolated subagent");
      state.globalCustomInstructions = "UPDATED_UNIVERSAL";
      await runtime.prompt("Continue with updated guidance", "prompt", []);
      expect(JSON.stringify(bodies.at(-1))).toContain("UPDATED_UNIVERSAL");
      await runtime.dispose();
    },
  );

  it.each(["current", "legacy"] as const)(
    "replaces the %s source scope on a real Pi history fork without duplicating global guidance",
    async (version) => {
      const directory = await createTemporaryDirectory();
      const bodies: Array<Record<string, unknown>> = [];
      await registerFixtureProvider(
        directory,
        (_index, response) => finishTextResponse(response, "Done"),
        (body) => bodies.push(body),
      );
      const state = {
        ...defaultApplicationState(),
        globalCustomInstructions: "FORK_UNIVERSAL",
        userSessionInstructions: "SOURCE_USER_SCOPE",
        delegatedSessionInstructions: "FORK_DELEGATED_SCOPE",
      };
      const source = await createFixtureRuntime(directory, [], {
        personalInstructions:
          version === "current" ? async () => personalInstructions(state, "user") : undefined,
        additionalSystemPrompt:
          version === "legacy" ? "## Personal global instructions\n\nFORK_UNIVERSAL" : undefined,
      });
      await source.prompt("Source discussion", "prompt", []);
      const snapshot = await source.snapshot();
      const manager = SessionManager.open(snapshot.sessionFile!, undefined, directory);
      const fork = await source.fork(manager.getLeafId()!, "Delegated fork");
      const child = await createFixtureRuntime(directory, [], {
        sessionFile: fork.sessionFile,
        personalInstructions: async () => personalInstructions(state, "delegated"),
      });
      await child.prompt("Delegated assignment", "prompt", []);
      const system = (bodies.at(-1)!.messages as Array<{ role: string; content: string }>)
        .filter((message) => message.role === "system")
        .map((message) => message.content)
        .join("\n");
      expect(system.split("FORK_UNIVERSAL")).toHaveLength(2);
      expect(system.split("FORK_DELEGATED_SCOPE")).toHaveLength(2);
      expect(system).not.toContain("SOURCE_USER_SCOPE");
      expect(JSON.stringify(bodies.at(-1))).toContain("Source discussion");
      await child.dispose();
      await source.dispose();
    },
  );

  it("refreshes effective relationship after takeover without losing shared instructions or conversation", async () => {
    const directory = await createTemporaryDirectory();
    const bodies: Array<Record<string, unknown>> = [];
    let purpose: "user" | "delegated" = "delegated";
    await registerFixtureProvider(
      directory,
      (index, response) => finishTextResponse(response, `answer-${index}`),
      (body) => bodies.push(body),
    );
    await writeFile(join(directory, "AGENTS.md"), "SHARED_PROJECT_POLICY_SENTINEL");
    const runtime = await createFixtureRuntime(directory, [], {
      sessionRelationshipPrompt: async () => projectSessionPurposePrompt(purpose),
    });
    const sessionId = runtime.sessionId;
    await runtime.prompt("Assigned design work", "prompt", []);
    const encoded = (text: string) => JSON.stringify(text).slice(1, -1);
    const delegated = encoded(projectSessionPurposePrompt("delegated"));
    const user = encoded(projectSessionPurposePrompt("user"));
    const originalSystem = JSON.stringify(bodies[0]);
    expect(originalSystem).toContain(delegated);
    expect(originalSystem).toContain("FYI is context only");
    expect(originalSystem).toContain(
      "never wakes the recipient and is read only with their next human message",
    );
    expect(originalSystem).toContain("Never use FYI to request action or a response");
    expect(originalSystem).toContain("use resultDelivery: reply when you need a response");
    purpose = "user";
    await runtime.prompt("Continue implementation directly with me", "prompt", []);
    const next = JSON.stringify(bodies[1]);
    expect(next).toContain(user);
    expect(next).not.toContain(delegated);
    expect(next).toContain("SHARED_PROJECT_POLICY_SENTINEL");
    expect(next).toContain("Assigned design work");
    expect(next).toContain("answer-1");
    expect(runtime.sessionId).toBe(sessionId);
    await runtime.dispose();
  });

  it("loads fresh project instructions, skills and extensions into a context fork without history, across follow-ups", async () => {
    const directory = await createTemporaryDirectory();
    const bodies: Array<Record<string, unknown>> = [];
    await registerFixtureProvider(
      directory,
      (index, response) =>
        finishTextResponse(response, `Evidence-backed report ${index}: config.ts:12`),
      (body) => bodies.push(body),
    );
    await mkdir(join(directory, "agent"), { recursive: true });
    await writeFile(join(directory, "AGENTS.md"), "PROJECT_INSTRUCTIONS_SENTINEL");
    await writeFile(join(directory, "agent", "AGENTS.md"), "SHARED_INSTRUCTIONS_SENTINEL");
    await mkdir(join(directory, ".agents", "skills", "investigate"), { recursive: true });
    await writeFile(
      join(directory, ".agents", "skills", "investigate", "SKILL.md"),
      "---\nname: investigate\ndescription: PROJECT_SKILL_SENTINEL\n---\nRead config.ts.\n",
    );
    await writeFile(
      join(directory, ".pi", "extensions", "context.ts"),
      `export default function(pi) {
      pi.on("before_agent_start", (event) => ({ systemPrompt: event.systemPrompt + "\\nPROJECT_EXTENSION_SENTINEL" }));
    }`,
    );
    const runtime = await createFixtureRuntime(directory, [], { projectInvestigation: true });
    expect(runtime.sessionFile).toBe("");
    await runtime.prompt("Explain config without changing it", "prompt", []);
    await runtime.prompt(
      "Follow up using earlier evidence and recheck current files",
      "prompt",
      [],
    );
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      const serialized = JSON.stringify(body);
      expect(serialized).toContain("PROJECT_INSTRUCTIONS_SENTINEL");
      expect(serialized).toContain("SHARED_INSTRUCTIONS_SENTINEL");
      expect(serialized).toContain("PROJECT_SKILL_SENTINEL");
      expect(serialized).toContain("PROJECT_EXTENSION_SENTINEL");
      expect(serialized).toContain(
        JSON.stringify(projectInvestigationSystemPrompt({ allowMutations: false })).slice(1, -1),
      );
      expect(serialized).not.toContain(JSON.stringify(mutationPolicy.trim()).slice(1, -1));
      expect(body.tools).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ function: expect.objectContaining({ name: "read" }) }),
          expect.objectContaining({ function: expect.objectContaining({ name: "bash" }) }),
        ]),
      );
      expect(body.tools).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ function: expect.objectContaining({ name: "edit" }) }),
        ]),
      );
      expect(body.tools).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ function: expect.objectContaining({ name: "write" }) }),
        ]),
      );
    }
    expect(JSON.stringify(bodies[1])).toContain("Evidence-backed report 1");
    expect((await runtime.snapshot()).sessionFile).toBe("");
    expect(await SessionManager.list(directory, join(directory, "sessions"))).toEqual([]);
    await runtime.dispose();
    expect(await SessionManager.list(directory, join(directory, "sessions"))).toEqual([]);
  });
  it("starts a read-only subagent with its own short instructions, and offers cake only once something is shared", async () => {
    const directory = await createTemporaryDirectory();
    const bodies: Array<{
      messages: Array<{ role: string; content: string }>;
      tools: Array<{ function: { name: string } }>;
    }> = [];
    await registerFixtureProvider(
      directory,
      (_index, response) => finishTextResponse(response, "Done"),
      (body) => bodies.push(body as (typeof bodies)[number]),
    );
    const agentDir = join(directory, "agent");
    await mkdir(agentDir, { recursive: true });
    await writeFile(join(directory, "AGENTS.md"), "PROJECT_INSTRUCTIONS_SENTINEL");
    await writeFile(join(agentDir, "AGENTS.md"), "SHARED_INSTRUCTIONS_SENTINEL");
    // Codemode costs more than all of Cake's part. Only a user with MCP servers has a use for it.
    await writeFile(join(agentDir, "settings.json"), '{"defaultTools":["+codemode"]}');
    for (const [skills, sentinel] of [
      [join(directory, ".agents", "skills"), "PROJECT_SKILL_SENTINEL"],
      [join(agentDir, "skills"), "USER_SKILL_SENTINEL"],
    ] as const) {
      await mkdir(join(skills, "investigate"), { recursive: true });
      await writeFile(
        join(skills, "investigate", "SKILL.md"),
        `---\nname: investigate\ndescription: ${sentinel}\n---\nRead config.ts.\n`,
      );
    }
    await writeFile(
      join(directory, ".pi", "extensions", "search.ts"),
      `export default function (pi) {
        pi.registerTool({ name: "web_search", label: "Search", description: "Search the web", parameters: { type: "object", properties: {} }, execute: async () => ({ content: [] }) });
      }`,
    );
    let shared = false;
    const runtime = await createFixtureRuntime(directory, [], {
      projectInvestigation: true,
      isolatedSystemPrompt: readOnlySubagentSystemPrompt(),
      messageParent: async () => undefined,
      hasSharedInputs: async () => shared,
      attachmentReferenceControl: {
        list: async () => ({ references: [], nextAfter: null }),
        read: async () => null,
      },
    });
    await runtime.prompt("Where is the limit set?", "prompt", []);
    shared = true;
    await runtime.prompt("Compare it with the attached file", "prompt", []);
    const names = bodies.map(({ tools }) => tools.map((tool) => tool.function.name).sort());
    // An extension of the user's can be the only way to search the web.
    expect(names[0]).toEqual(["bash", "message_parent", "read", "web_search"]);
    expect(names[1]).toEqual(["bash", "cake", "message_parent", "read", "web_search"]);
    expect(JSON.stringify(bodies)).not.toMatch(/_(?:INSTRUCTIONS|SKILL)_SENTINEL|cake:/);

    const system = bodies[0]!.messages.filter(({ role }) => role === "system");
    expect(system[0]?.content.startsWith(readOnlySubagentSystemPrompt())).toBe(true);
    // Every lookup pays for this. Before you raise the limit, name the task that fails without it.
    const cakePart = [
      ...system,
      ...bodies[0]!.tools.filter((tool) => tool.function.name === "message_parent"),
    ];
    expect(JSON.stringify(cakePart).length).toBeLessThan(2_000);
  });
  it("adds little to the start of a read-only subagent that can read its project's to-dos and memory", async () => {
    const directory = await createTemporaryDirectory();
    const bodies: Array<{
      messages: Array<{ role: string; content: string }>;
      tools: Array<{ function: { name: string } }>;
    }> = [];
    await registerFixtureProvider(
      directory,
      (_index, response) => finishTextResponse(response, "Done"),
      (body) => bodies.push(body as (typeof bodies)[number]),
    );
    const isolatedSystemPrompt = readOnlySubagentSystemPrompt({ projectReads: true });
    const runtime = await createFixtureRuntime(directory, [], {
      projectInvestigation: true,
      isolatedSystemPrompt,
      messageParent: async () => undefined,
      projectReads: {
        todos: {
          list: () => Promise.reject(new Error("Not read here")),
          read: () => Promise.reject(new Error("Not read here")),
        },
      },
    });
    await runtime.prompt("Which to-dos are done?", "prompt", []);
    const [{ messages, tools } = { messages: [], tools: [] }] = bodies;
    const system = messages.filter(({ role }) => role === "system");
    expect(system[0]?.content.startsWith(isolatedSystemPrompt)).toBe(true);
    const cakeTools = tools.filter(({ function: { name } }) =>
      /^(?:cake|message_parent)$/.test(name),
    );
    expect(cakeTools).toHaveLength(2);
    // The commands themselves are found through help, so they cost nothing here.
    expect(JSON.stringify([...system, ...cakeTools]).length).toBeLessThan(3_000);
  });
  it("offers cake to a read-only subagent when a follow-up shares something during its run", async () => {
    const directory = await createTemporaryDirectory();
    const bodies: Array<Record<string, unknown>> = [];
    const working = deferred();
    const release = deferred();
    await registerFixtureProvider(
      directory,
      (index, response) => {
        if (index > 1) return finishTextResponse(response, "Done");
        working.resolve();
        void release.promise.then(() => finishTextResponse(response, "First answer"));
      },
      (body) => bodies.push(body),
    );
    let shared = false;
    const runtime = await createFixtureRuntime(directory, [], {
      projectInvestigation: true,
      isolatedSystemPrompt: readOnlySubagentSystemPrompt(),
      hasSharedInputs: async () => shared,
      attachmentReferenceControl: {
        list: async () => ({ references: [], nextAfter: null }),
        read: async () => null,
      },
    });
    const first = runtime.prompt("Where is the limit set?", "prompt", []);
    await working.promise;
    shared = true;
    await runtime.prompt("Compare it with the attached file", "follow-up", []);
    release.resolve();
    await first;
    await vi.waitFor(() => expect(bodies).toHaveLength(2));
    expect(JSON.stringify(bodies[0])).not.toContain('"name":"cake"');
    expect(JSON.stringify(bodies[1])).toContain('"name":"cake"');
  });
  it("sends the scoped mutation policy to an investigator started with allowMutations", async () => {
    const directory = await createTemporaryDirectory();
    const bodies: Array<Record<string, unknown>> = [];
    await registerFixtureProvider(
      directory,
      (index, response) => finishTextResponse(response, `Killed nothing ${index}`),
      (body) => bodies.push(body),
    );
    const runtime = await createFixtureRuntime(directory, [], {
      projectInvestigation: true,
      allowMutations: true,
    });
    await runtime.prompt("Kill the orphaned fixture servers", "prompt", []);
    expect(bodies).toHaveLength(1);
    const serialized = JSON.stringify(bodies[0]);
    expect(serialized).toContain(
      JSON.stringify(projectInvestigationSystemPrompt({ allowMutations: true })).slice(1, -1),
    );
    expect(serialized).not.toContain(JSON.stringify(investigationOnlyPolicy.trim()).slice(1, -1));
    expect(bodies[0]!.tools).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ function: expect.objectContaining({ name: "edit" }) }),
      ]),
    );
    await runtime.dispose();
  });

  it("gives a widget's guide on first use and again after compaction and Tool Prune", async () => {
    const directory = await createTemporaryDirectory();
    const read = { command: "artifacts.state.read", input: { lineageId: "drawing" } };
    const script = `const { result } = await tools.cake(${JSON.stringify(read)}); return "script saw " + JSON.stringify(result);`;
    const steps: Array<{ name: string; input: object } | undefined> = [
      { name: "cake", input: read },
      undefined,
      { name: "cake", input: read },
      undefined,
      { name: "codemode", input: { code: script } },
      undefined,
      { name: "cake", input: read },
      undefined,
      { name: "cake", input: read },
      undefined,
    ];
    await registerFixtureProvider(directory, (index, response) => {
      const step = steps[index - 1];
      if (!step) return finishTextResponse(response, "Done");
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(
        sseChunk({
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: `call-${index}`,
              type: "function",
              function: { name: step.name, arguments: JSON.stringify(step.input) },
            },
          ],
        }),
      );
      response.write(sseChunk({}, "tool_calls"));
      response.end("data: [DONE]\n\n");
    });
    await mkdir(join(directory, "agent"), { recursive: true });
    await writeFile(
      join(directory, "agent", "settings.json"),
      JSON.stringify({
        defaultTools: ["cake", "codemode"],
        compaction: { enabled: false, keepRecentTokens: 1, reserveTokens: 128 },
      }),
    );
    await writeFile(
      join(directory, ".pi", "extensions", "compaction.ts"),
      `export default function (pi) {
      pi.on("session_before_compact", (event) => ({ compaction: {
        summary: "Fixed summary", firstKeptEntryId: event.preparation.firstKeptEntryId,
        tokensBefore: event.preparation.tokensBefore,
      } }));
    }`,
    );
    const lineageId = Schema.decodeUnknownSync(ArtifactLineageId)("drawing");
    const runtime = await createFixtureRuntime(directory, [], {
      widgets: {
        readArtifactState: async () => ({ lineageId, version: 1, value: { count: 1 } }),
        readWidgetGuide: async () => ({ exactRef: "cake://artifact/drawing@r1", text: "ADVICE" }),
      },
    });
    /** The text blocks of the newest tool result, as Pi keeps them for the model. */
    const use = async () => {
      await runtime.prompt("Use the drawing", "prompt", []);
      const entry = SessionManager.open(runtime.sessionFile)
        .getBranch()
        .findLast((item) => item.type === "message" && item.message.role === "toolResult");
      if (entry?.type !== "message" || entry.message.role !== "toolResult")
        throw new Error("Expected a tool result");
      return entry.message.content.map((block) => (block.type === "text" ? block.text : ""));
    };
    const guide = expect.stringMatching(/^<widget-guide from="cake:[^]*ADVICE\n<\/widget-guide>$/);
    expect(await use()).toEqual([expect.stringContaining('"count":1'), guide]);
    expect(await use()).toEqual([expect.stringContaining('"count":1')]);
    await runtime.compact();
    const scripted = await use();
    expect(scripted.at(-1)).toEqual(guide);
    expect(scripted.slice(0, -1).join("\n")).toContain("script saw");
    expect(scripted.slice(0, -1).join("\n")).not.toContain("ADVICE");
    expect(await use()).toHaveLength(1);
    const selectedId = SessionManager.open(runtime.sessionFile)
      .getBranch()
      .findLast((entry) => entry.type === "message" && entry.message.role === "assistant")!.id;
    await runtime.toolPrune(selectedId);
    expect(await use()).toEqual([expect.any(String), guide]);
  });

  it("exposes only scoped reference tools to a real investigator and sends explicitly read pixels to its provider", async () => {
    const directory = await createTemporaryDirectory();
    const bodies: Array<Record<string, unknown>> = [];
    const reference = "00000000-0000-4000-8000-000000000001";
    const data =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWZkAAAAASUVORK5CYII=";
    await registerFixtureProvider(
      directory,
      (index, response) => {
        if (index !== 1) {
          finishTextResponse(response, "Inspected exact pixels");
          return;
        }
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(
          sseChunk({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "inspect-image",
                type: "function",
                function: {
                  name: "cake",
                  arguments: JSON.stringify({ command: "attachments.read", input: { reference } }),
                },
              },
            ],
          }),
        );
        response.write(sseChunk({}, "tool_calls"));
        response.end("data: [DONE]\n\n");
      },
      (body) => bodies.push(body),
    );
    const runtime = await createFixtureRuntime(directory, [], {
      projectInvestigation: true,
      attachmentReferenceControl: {
        list: async () => ({
          references: [{ id: reference, name: "screen.png" }],
          nextAfter: null,
        }),
        read: async (input) => {
          if (input.reference !== reference) throw new Error("Unauthorized reference");
          return cakeOperationImageResult({ reference, name: "screen.png" }, [
            { type: "image", data, mimeType: "image/png" },
          ]);
        },
      },
    });
    await runtime.prompt(`Inspect explicitly forwarded attachment ${reference}`, "prompt", []);
    expect(bodies).toHaveLength(2);
    expect(JSON.stringify(bodies[0])).not.toContain(data);
    expect(JSON.stringify(bodies[1])).toContain(`data:image/png;base64,${data}`);
    if (!runtime.callCakeOperation) throw new Error("Missing Cake gateway");
    const help = await runtime.callCakeOperation("help", {}, new AbortController().signal);
    expect(JSON.stringify(help)).toContain("attachments");
    expect(JSON.stringify(help)).not.toContain("sessions");
    expect(runtime.sessionFile).toBe("");
  });
  it("delivers text, image pixels and input refs once when a send overlaps real Pi tool-prune navigation", async () => {
    const directory = await createTemporaryDirectory();
    const bodies: Array<Record<string, unknown>> = [];
    await registerFixtureProvider(
      directory,
      (index, response) => finishTextResponse(response, `Reply ${index}`),
      (body) => bodies.push(body),
    );
    await writeFile(
      join(directory, ".pi", "extensions", "hold-navigation.ts"),
      `export default function (pi) {
        pi.on("session_before_tree", async (_event, ctx) => {
          await ctx.ui.confirm("Hold navigation", "Release navigation");
        });
      }`,
    );
    const navigating = deferred();
    const navigation = deferred();
    const runtime = await createFixtureRuntime(directory, [], {
      requestUi: async () => {
        navigating.resolve();
        await navigation.promise;
        return "true";
      },
    });
    await runtime.prompt("First", "prompt", []);
    const selectedId = SessionManager.open(runtime.sessionFile)
      .getBranch()
      .findLast((entry) => entry.type === "message" && entry.message.role === "assistant")!.id;
    const compact = runtime.toolPrune(selectedId);
    await navigating.promise;
    const reference = {
      kind: "input" as const,
      id: "20000000-0000-4000-8000-000000000001",
      name: "log.txt",
      mimeType: "text/plain",
      byteLength: 42,
    };
    const data =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
    const sent = runtime.prompt(
      "Review both attachments",
      "prompt",
      [
        { kind: "image", name: "screenshot.png", mimeType: "image/png", data },
        { kind: "file", name: reference.name, path: "/inputs/log.txt", inputReference: reference },
      ],
      false,
      "attached-turn",
    );
    // Snapshot awaits the same resource preparation as the accepted prompt.
    const held = await runtime.snapshot();
    expect(runtime.streaming).toBe(true);
    expect(held.parts).toContainEqual(
      expect.objectContaining({
        text: "Review both attachments",
        queuedInput: expect.objectContaining({
          attachments: expect.arrayContaining([
            expect.objectContaining({ inputReference: reference }),
          ]),
        }),
      }),
    );
    expect(bodies).toHaveLength(1);
    navigation.resolve();
    await compact;
    await sent;
    expect(bodies).toHaveLength(2);
    expect(JSON.stringify(bodies[1])).toContain(`data:image/png;base64,${data}`);
    expect(JSON.stringify(bodies[1])).toContain(reference.id);
    const users = SessionManager.open(runtime.sessionFile)
      .getBranch()
      .filter(
        (entry) =>
          entry.type === "message" &&
          entry.message.role === "user" &&
          JSON.stringify(entry.message.content).includes("Review both attachments"),
      );
    expect(users).toHaveLength(1);
    expect(JSON.stringify(users[0])).toContain(data);
    expect(JSON.stringify(users[0])).toContain(reference.id);
  });

  it("sends a stored picture once while the agent sees it, and puts it back after compaction", async () => {
    const directory = await createTemporaryDirectory();
    const bodies: Array<Record<string, unknown>> = [];
    await registerFixtureProvider(
      directory,
      (index, response) => finishTextResponse(response, `Reply ${index}`),
      (body) => bodies.push(body),
    );
    await mkdir(join(directory, "agent"), { recursive: true });
    await writeFile(
      join(directory, "agent", "settings.json"),
      JSON.stringify({ compaction: { enabled: false, keepRecentTokens: 40, reserveTokens: 128 } }),
    );
    await writeFile(
      join(directory, ".pi", "extensions", "compaction.ts"),
      `export default function (pi) {
      pi.on("session_before_compact", (event) => ({ compaction: {
        summary: "Fixed summary", firstKeptEntryId: event.preparation.firstKeptEntryId,
        tokensBefore: event.preparation.tokensBefore,
      } }));
    }`,
    );
    const runtime = await createFixtureRuntime(directory, []);
    const data =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
    const board = {
      kind: "image" as const,
      name: "board.png",
      mimeType: "image/png",
      data,
      originalPath: "/inputs/board.png",
      inputReference: {
        kind: "input" as const,
        id: "20000000-0000-4000-8000-000000000002",
        name: "board.png",
        mimeType: "image/png",
        byteLength: 70,
      },
    };
    const changed = {
      ...board,
      inputReference: { ...board.inputReference, id: "20000000-0000-4000-8000-000000000003" },
    };
    const pictures = () => JSON.stringify(bodies.at(-1)).split(data).length - 1;

    await runtime.prompt("The board", "prompt", [board]);
    expect(pictures()).toBe(1);
    await runtime.prompt("What is the arrow for?", "prompt", [board]);
    expect(pictures()).toBe(1);
    const { parts } = await runtime.snapshot();
    expect(
      parts
        .filter((part) => part.kind === "attachment")
        .map(({ inputReference }) => inputReference),
    ).toEqual([board.inputReference, board.inputReference]);

    // The kept message has the picture only by name.
    await runtime.compact();
    await runtime.prompt("Go on", "prompt", []);
    expect(JSON.stringify(bodies.at(-1))).not.toContain("The board");
    expect(JSON.stringify(bodies.at(-1))).toContain("What is the arrow for?");
    expect(pictures()).toBe(1);

    await runtime.prompt("I moved it", "prompt", [changed]);
    expect(pictures()).toBe(2);
    await runtime.compact();
    await runtime.prompt("And this?", "prompt", [board]);
    const messages = bodies.at(-1)!.messages as { role: string; content: unknown }[];
    expect(JSON.stringify(messages.findLast(({ role }) => role === "user"))).toContain(data);
  });

  it("retains required system instructions across Tool Prune without re-emitting an unchanged system message", async () => {
    const directory = await createTemporaryDirectory();
    const bodies: Array<Record<string, unknown>> = [];
    await registerFixtureProvider(
      directory,
      (index, response) => finishTextResponse(response, `Reply ${index}`),
      (body) => bodies.push(body),
    );
    await mkdir(join(directory, "agent"), { recursive: true });
    await writeFile(
      join(directory, "agent", "settings.json"),
      JSON.stringify({
        compaction: { enabled: false, keepRecentTokens: 1, reserveTokens: 128 },
      }),
    );
    await writeFile(join(directory, ".pi", "APPEND_SYSTEM.md"), "REQUIRED_CANONICAL_INSTRUCTION");
    await writeFile(
      join(directory, ".pi", "extensions", "compaction.ts"),
      `export default function (pi) {
      pi.on("session_before_compact", (event) => ({ compaction: {
        summary: "Fixed summary", firstKeptEntryId: event.preparation.firstKeptEntryId,
        tokensBefore: event.preparation.tokensBefore,
      } }));
    }`,
    );
    const events: CakeSessionRuntimeEvent[] = [];
    const runtime = await createFixtureRuntime(directory, events);
    const systemEntries = () =>
      SessionManager.open(runtime.sessionFile)
        .getBranch()
        .filter((entry) => entry.type === "message" && entry.message.role === "system");
    const injections = () =>
      events.filter(
        (event) =>
          event.type === "part-updated" &&
          event.part.kind === "context" &&
          event.part.id.includes("-system-prompt") &&
          !event.part.id.startsWith("runtime-"),
      );
    const requestSystems = (body: Record<string, unknown>) =>
      (body.messages as Array<{ role: string; content: string }>).filter(
        (message) => message.role === "system",
      );

    await runtime.prompt("First", "prompt", []);
    const before = await runtime.snapshot();
    const selectedId = SessionManager.open(runtime.sessionFile)
      .getBranch()
      .findLast((entry) => entry.type === "message" && entry.message.role === "assistant")!.id;
    expect(systemEntries()).toHaveLength(1);
    events.length = 0;
    await runtime.toolPrune(selectedId);
    const compacted = await runtime.snapshot();
    expect(
      before.parts.filter((part) => part.kind === "context" && part.title === "System"),
    ).toHaveLength(1);
    expect(compacted.parts.filter((part) => part.kind === "context")).toEqual(
      before.parts.filter((part) => part.id.startsWith("runtime-system-prompt")),
    );
    expect(injections()).toHaveLength(0);
    expect(systemEntries()).toHaveLength(1);
    await runtime.prompt("Continue", "prompt", []);
    await runtime.prompt("Continue again", "prompt", []);
    expect(injections()).toHaveLength(0);
    expect(systemEntries()).toHaveLength(1);
    expect(requestSystems(bodies[0]!)[0]!.content).toContain("REQUIRED_CANONICAL_INSTRUCTION");
    expect(requestSystems(bodies[1]!)).toEqual(requestSystems(bodies[0]!));
    expect(requestSystems(bodies[2]!)).toEqual(requestSystems(bodies[0]!));

    events.length = 0;
    await runtime.compact();
    await runtime.prompt("After manual compaction", "prompt", []);
    expect(injections()).toHaveLength(0);
    expect(requestSystems(bodies[3]!)).toEqual(requestSystems(bodies[0]!));

    await runtime.setPiSetting({ key: "autoCompact", value: true });
    events.length = 0;
    // Cross the fixture model's 4k context threshold explicitly instead of
    // relying on the current size of Cake's system instructions.
    await runtime.prompt(
      `After enabling automatic compaction: ${"context padding ".repeat(2_000)}`,
      "prompt",
      [],
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "part-updated",
        part: expect.objectContaining({
          id: "active-compaction",
          title: "Compacting context",
          detail: "threshold",
        }),
      }),
    );
    expect(injections()).toHaveLength(0);
    expect(requestSystems(bodies[4]!)).toEqual(requestSystems(bodies[0]!));
    await runtime.setPiSetting({ key: "autoCompact", value: false });

    await writeFile(join(directory, ".pi", "APPEND_SYSTEM.md"), "CHANGED_CANONICAL_INSTRUCTION");
    await runtime.reload!();
    events.length = 0;
    await runtime.prompt("After an instruction change", "prompt", []);
    expect(injections()).toEqual([
      expect.objectContaining({
        part: expect.objectContaining({
          title: "System",
          text: expect.stringContaining("CHANGED_CANONICAL_INSTRUCTION"),
        }),
      }),
    ]);
    expect(requestSystems(bodies[5]!)[0]!.content).toContain("CHANGED_CANONICAL_INSTRUCTION");
    expect(requestSystems(bodies[5]!)[0]!.content).not.toContain("REQUIRED_CANONICAL_INSTRUCTION");
    const settled = await runtime.snapshot();
    expect(settled.parts).toContainEqual(
      expect.objectContaining({
        kind: "context",
        title: "System",
        text: expect.stringContaining("CHANGED_CANONICAL_INSTRUCTION"),
      }),
    );
  });

  it("continues Pi → Cake → Pi with the same shared file and session ID", async () => {
    const directory = await createTemporaryDirectory();
    const agent = join(directory, "shared-agent");
    vi.stubEnv("PI_CODING_AGENT_DIR", agent);
    vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", "");
    vi.stubEnv("PI_PROVIDER", "");
    vi.stubEnv("PI_MODEL", "");
    const paths = resolveCakePaths({
      env: { CAKE_HOME: join(directory, "cake") },
      piAgentDirectory: piAgentDirectory(),
    });
    await mkdir(agent);
    await writeFile(
      join(agent, "settings.json"),
      JSON.stringify({ defaultProvider: "fixture-provider", defaultModel: "fixture-model" }),
    );
    await registerFixtureProvider(directory, (index, response) =>
      finishTextResponse(response, `Shared reply ${index}`),
    );
    const terminal = await createAgentSession({ cwd: directory, agentDir: paths.piAgent });
    nativeSessions.push(terminal.session);
    const fixtureModel = terminal.session.modelRuntime.getModel(
      "fixture-provider",
      "fixture-model",
    );
    if (!fixtureModel) throw new Error("Fixture provider did not load; never use an ambient model");
    await terminal.session.setModel(fixtureModel);
    await terminal.session.prompt("Started in terminal");
    const manager = terminal.session.sessionManager;
    const id = manager.getSessionId();
    const file = manager.getSessionFile()!;
    expect(file.startsWith(paths.piSessions)).toBe(true);
    terminal.session.dispose();
    const runtime = await createCakeSessionRuntime({
      cwd: directory,
      agentDir: paths.piAgent,
      sessionDir: paths.piSessions,
      sessionId: id,
      requestUi: async () => undefined,
      onEvent: () => {},
    });
    runtimes.push(runtime);
    expect(runtime.sessionId).toBe(id);
    expect(runtime.sessionFile).toBe(file);
    expect(JSON.stringify((await runtime.snapshot()).parts)).toContain("Started in terminal");
    await runtime.setModel("fixture-provider", "fixture-model");
    await runtime.prompt("Continued in Cake", "prompt", [], false, undefined, undefined, false);
    await runtime.dispose();
    const continued = await createAgentSession({
      cwd: directory,
      agentDir: paths.piAgent,
      sessionManager: SessionManager.open(file),
    });
    nativeSessions.push(continued.session);
    const continuedModel = continued.session.modelRuntime.getModel(
      "fixture-provider",
      "fixture-model",
    );
    if (!continuedModel)
      throw new Error("Fixture provider did not load; never use an ambient model");
    await continued.session.setModel(continuedModel);
    expect(continued.session.sessionManager.getSessionId()).toBe(id);
    expect(JSON.stringify(continued.session.messages)).toContain("Continued in Cake");
    await continued.session.prompt("Returned to terminal");
    expect(continued.session.messages.filter((message) => message.role === "user")).toHaveLength(3);
    expect(JSON.stringify(continued.session.messages)).toContain("Shared reply 3");
  });
  it("projects streaming text and a tool lifecycle before the settled snapshot", async () => {
    const directory = await createTemporaryDirectory();
    const finalResponseStarted = deferred();
    const releaseFinalResponse = deferred();
    await registerFixtureProvider(directory, (requestIndex, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      if (requestIndex === 1) {
        response.write(sseChunk({ role: "assistant", content: "Inspecting." }));
        response.write(
          sseChunk({
            tool_calls: [
              {
                index: 0,
                id: "fixture-tool-call",
                type: "function",
                function: { name: "bash", arguments: '{"command":"printf tool-output"}' },
              },
            ],
          }),
        );
        response.write(sseChunk({}, "tool_calls"));
        response.end("data: [DONE]\n\n");
        return;
      }
      finalResponseStarted.resolve();
      response.write(sseChunk({ role: "assistant", content: "Finished." }));
      void releaseFinalResponse.promise.then(() => {
        response.write(sseChunk({}, "stop"));
        response.end("data: [DONE]\n\n");
      });
    });
    const events: CakeSessionRuntimeEvent[] = [];
    let toolReceipt: Promise<void> | undefined;
    const runtime = await createFixtureRuntime(directory, events, {
      onEvent: (event) => {
        if (
          !toolReceipt &&
          event.type === "part-updated" &&
          event.part.kind === "tool" &&
          event.part.id === "tool-fixture-tool-call" &&
          event.part.state === "running"
        )
          toolReceipt = runtime.waitForToolReceipt?.(
            "fixture-tool-call",
            new AbortController().signal,
          );
      },
    });

    const prompt = runtime.prompt("Inspect with a tool", "prompt", []);
    await finalResponseStarted.promise;
    expect(toolReceipt).toBeDefined();
    await toolReceipt;
    // A server write is not a client receipt; wait for Pi's projected delta.
    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "part-updated",
          part: expect.objectContaining({ kind: "text", text: "Finished.", status: "streaming" }),
        }),
      ),
    );

    const liveSnapshot = await runtime.snapshot();
    expect(runtime.streaming).toBe(true);
    expect(liveSnapshot.streaming).toBe(true);
    const streamingPart = events.findLast(
      (event) =>
        event.type === "part-updated" &&
        event.part.kind === "text" &&
        event.part.text === "Finished.",
    );
    expect(streamingPart?.type).toBe("part-updated");
    if (streamingPart?.type !== "part-updated") throw new Error("Missing streamed response");
    expect(liveSnapshot.parts).toContainEqual(streamingPart.part);
    expectPiProjection(liveSnapshot);
    expect(events).toEqual(
      expect.arrayContaining([
        { type: "streaming", sessionId: runtime.sessionId, streaming: true },
        expect.objectContaining({
          type: "part-updated",
          part: expect.objectContaining({ kind: "text", text: "Inspecting." }),
        }),
        expect.objectContaining({
          type: "part-updated",
          part: expect.objectContaining({
            id: "tool-fixture-tool-call",
            kind: "tool",
            name: "bash",
            input: "printf tool-output",
            state: "running",
          }),
        }),
        expect.objectContaining({
          type: "part-updated",
          part: expect.objectContaining({
            id: "tool-fixture-tool-call",
            kind: "tool",
            output: "tool-output",
            state: "success",
          }),
        }),
        expect.objectContaining({
          type: "part-updated",
          part: expect.objectContaining({ kind: "text", text: "Finished.", status: "streaming" }),
        }),
      ]),
    );

    releaseFinalResponse.resolve();
    await prompt;
    await vi.waitFor(() =>
      expect(events).toContainEqual({
        type: "streaming",
        sessionId: runtime.sessionId,
        streaming: false,
      }),
    );
    const settled = await runtime.snapshot();
    expect(settled.streaming).toBe(false);
    expectPiProjection(settled);
    expect(settled.parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "text", text: "Inspecting.", status: "complete" }),
        expect.objectContaining({ kind: "tool", name: "bash", state: "success" }),
        expect.objectContaining({ kind: "text", text: "Finished.", status: "complete" }),
      ]),
    );
  });

  it("tells Pi again that voice mode is on after compaction dropped it, once, and never when it is off", async () => {
    const directory = await createTemporaryDirectory();
    const compactionStarted = deferred();
    const releaseCompaction = deferred();
    const requests: string[] = [];
    let contextTokens = 100;
    await registerFixtureProvider(
      directory,
      (_index, response) => finishTextResponse(response, "Answer", contextTokens),
      (body) => requests.push(JSON.stringify(body.messages)),
    );
    const gate = createServer((_request, response) => {
      compactionStarted.resolve();
      void releaseCompaction.promise.then(() => response.end());
    });
    servers.push(gate);
    await new Promise<void>((resolve) => gate.listen(0, "127.0.0.1", resolve));
    await writeFile(
      join(directory, ".pi", "extensions", "controlled-compaction.ts"),
      `export default function (pi) {
  pi.on("session_before_compact", async (event) => {
    await fetch("http://127.0.0.1:${(gate.address() as AddressInfo).port}");
    return { compaction: { summary: "Compacted history", firstKeptEntryId: event.preparation.firstKeptEntryId, tokensBefore: event.preparation.tokensBefore } };
  });
}\n`,
    );
    await mkdir(join(directory, "agent"), { recursive: true });
    await writeFile(
      join(directory, "agent", "settings.json"),
      JSON.stringify({ compaction: { keepRecentTokens: 1, reserveTokens: 128 } }),
    );
    const runtime = await createFixtureRuntime(directory, []);
    const say = (text: string, mode: "voice" | "text") =>
      runtime.prompt(text, "prompt", [], false, crypto.randomUUID(), undefined, undefined, mode);
    /** What the last request says about the mode, oldest first. */
    const told = () =>
      [...(requests.at(-1) ?? "").matchAll(/Cake response mode: (voice|text)\./g)].map(
        ([, mode]) => mode,
      );
    const compactions = async () =>
      (await runtime.snapshot()).parts.filter(({ kind }) => kind === "compaction").length;

    await say("Start", "voice");
    await say("Go on", "voice");
    expect(told()).toEqual(["voice"]);
    // This session has no subagents.
    expect(requests.at(-1)).not.toMatch(/Cake response mode[^<]*subagent/);

    // The user goes on talking while a manual compaction runs.
    const compact = runtime.compact();
    await compactionStarted.promise;
    const held = say("Said meanwhile", "voice");
    releaseCompaction.resolve();
    await compact;
    await held;
    expect(requests.at(-1)).toContain("Compacted history");
    expect(requests.at(-1)).toContain("Said meanwhile");
    expect(told()).toEqual(["voice"]);
    expect((await runtime.snapshot()).parts).toContainEqual(
      expect.objectContaining({ kind: "context", title: "Cake · response mode" }),
    );

    // Pi compacts by itself once the context is full.
    const before = await compactions();
    contextTokens = 4_050;
    await say("Fill it", "voice");
    contextTokens = 100;
    await vi.waitFor(async () => expect(await compactions()).toBeGreaterThan(before));
    await say("After it", "voice");
    expect(told()).toEqual(["voice"]);

    await say("Typed", "text");
    expect(told()).toEqual(["voice", "text"]);
    await say("Typed again", "text");
    await runtime.compact();
    await say("Still typed", "text");
    expect(told()).toEqual([]);

    await say("Spoken again", "voice");
    expect(told()).toEqual(["voice"]);
    await say("Typed at last", "text");
    expect(told()).toEqual(["voice", "text"]);
  });

  it("queues input during compaction and flushes it after compaction settles", async () => {
    const directory = await createTemporaryDirectory();
    const compactionStarted = deferred();
    const releaseCompaction = deferred();
    await registerFixtureProvider(directory, (_requestIndex, response) =>
      finishTextResponse(response, "Queued response"),
    );
    const gate = createServer((_request, response) => {
      compactionStarted.resolve();
      void releaseCompaction.promise.then(() => {
        response.writeHead(200);
        response.end();
      });
    });
    servers.push(gate);
    await new Promise<void>((resolve, reject) => {
      gate.once("error", reject);
      gate.listen(0, "127.0.0.1", resolve);
    });
    const gateAddress = gate.address() as AddressInfo | null;
    if (!gateAddress) throw new Error("Expected a compaction gate server");
    await writeFile(
      join(directory, ".pi", "extensions", "controlled-compaction.ts"),
      `export default function (pi) {
  pi.on("session_before_compact", async (event) => {
    await fetch("http://127.0.0.1:${gateAddress.port}");
    return { compaction: { summary: "Compacted history", firstKeptEntryId: event.preparation.firstKeptEntryId, tokensBefore: event.preparation.tokensBefore } };
  });
}\n`,
    );

    await mkdir(join(directory, "agent"), { recursive: true });
    await writeFile(
      join(directory, "agent", "settings.json"),
      JSON.stringify({ compaction: { keepRecentTokens: 1, reserveTokens: 128 } }),
    );
    const sessionDir = cakeWorkspaceSessionDirectory(directory, join(directory, "sessions"));
    const manager = SessionManager.create(directory, sessionDir);
    manager.appendMessage({
      role: "user",
      content: "Earlier question that should be summarized",
      timestamp: Date.now(),
    });
    manager.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "Earlier answer that should be summarized" }],
      api: "openai-completions",
      provider: "fixture-provider",
      model: "fixture-model",
      usage: {
        input: 10,
        output: 5,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 15,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now(),
    });
    manager.appendMessage({ role: "user", content: "Existing question", timestamp: Date.now() });
    manager.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "Existing answer" }],
      api: "openai-completions",
      provider: "fixture-provider",
      model: "fixture-model",
      usage: {
        input: 10,
        output: 5,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 15,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now(),
    });
    const events: CakeSessionRuntimeEvent[] = [];
    const runtime = await createFixtureRuntime(directory, events, {
      sessionFile: manager.getSessionFile() ?? undefined,
    });

    const compact = runtime.compact();
    await compactionStarted.promise;
    await runtime.prompt("Run after compaction", "prompt", []);

    expect(await runtime.listQueuedMessages()).toEqual({
      steering: [],
      followUp: ["Run after compaction"],
    });
    const compacting = await runtime.snapshot();
    expect(compacting.parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "active-compaction", title: "Compacting context" }),
        expect.objectContaining({ text: "Run after compaction", deliveryState: "queued" }),
      ]),
    );

    releaseCompaction.resolve();
    await compact;
    await vi.waitFor(async () => expect((await runtime.listQueuedMessages()).followUp).toEqual([]));
    await vi.waitFor(async () =>
      expect((await runtime.snapshot()).parts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "compaction", summary: "Compacted history" }),
          expect.objectContaining({ kind: "text", role: "user", text: "Run after compaction" }),
          expect.objectContaining({ kind: "text", role: "assistant", text: "Queued response" }),
        ]),
      ),
    );
  });

  it("aborts an active turn and publishes an idle snapshot without continuing", async () => {
    const directory = await createTemporaryDirectory();
    const requestStarted = deferred();
    const provider = await registerFixtureProvider(directory, (_requestIndex, response) => {
      requestStarted.resolve();
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(sseChunk({ role: "assistant", content: "Still working" }));
    });
    const events: CakeSessionRuntimeEvent[] = [];
    const runtime = await createFixtureRuntime(directory, events);

    const prompt = runtime.prompt("Keep working", "prompt", []);
    await requestStarted.promise;
    await vi.waitFor(() => expect(runtime.streaming).toBe(true));
    await runtime.abort();
    await prompt.catch(() => undefined);

    await vi.waitFor(() => expect(runtime.streaming).toBe(false));
    expect(provider.requestCount()).toBe(1);
    expect((await runtime.snapshot()).streaming).toBe(false);
    expect(events).toContainEqual({
      type: "streaming",
      sessionId: runtime.sessionId,
      streaming: false,
    });
  });

  it("queues reload during a turn and drains it after the turn settles", async () => {
    const directory = await createTemporaryDirectory();
    const requestStarted = deferred();
    const releaseResponse = deferred();
    await registerFixtureProvider(directory, (_requestIndex, response) => {
      requestStarted.resolve();
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(sseChunk({ role: "assistant", content: "Before reload" }));
      void releaseResponse.promise.then(() => {
        response.write(sseChunk({}, "stop"));
        response.end("data: [DONE]\n\n");
      });
    });
    const events: CakeSessionRuntimeEvent[] = [];
    const runtime = await createFixtureRuntime(directory, events);

    const prompt = runtime.prompt("Reload afterward", "prompt", []);
    await requestStarted.promise;
    await runtime.reload?.();
    await runtime.reload?.();

    expect((await runtime.snapshot()).piSettings?.reloadPending).toBe(true);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "part-updated",
          part: expect.objectContaining({ id: "pi-reload-status", title: "Pi reload queued" }),
        }),
      ]),
    );

    releaseResponse.resolve();
    await prompt;
    await vi.waitFor(async () =>
      expect((await runtime.snapshot()).piSettings?.reloadPending).toBe(false),
    );
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "part-updated",
          part: expect.objectContaining({ id: "pi-reload-status", title: "Reloading Pi" }),
        }),
        { type: "part-removed", sessionId: runtime.sessionId, partId: "pi-reload-status" },
      ]),
    );
    expect(
      events.filter(
        (event) =>
          event.type === "part-updated" &&
          event.part.kind === "notice" &&
          event.part.title === "Reloading Pi",
      ),
    ).toHaveLength(1);
  });
});
