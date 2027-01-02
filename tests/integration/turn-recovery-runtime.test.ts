import { Effect, Fiber, Layer, type Scope, Stream } from "effect";
import { NodeFileSystem, NodePath } from "@effect/platform-node";
import {
  makeRuntimeRecoveryStorageLive,
  RuntimeRecoveryStorage,
} from "../../src/services/storage/RuntimeRecoveryStorage";
import {
  CakeSessionRuntimes,
  type CakeSessionRuntimeAcquireOptions,
} from "../../src/services/integrations/CakeSessionRuntimes";
import { makeCakeSessionRuntimesLayer } from "../../src/services/pi/CakeSessionRuntimes";
import { createProjectSessionRuntime as createCakeSessionRuntime } from "../../src/layers/CakeOperations";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { createServer, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TaskInputStorage } from "../../src/services/storage/TaskInputStorage";
import { makeTaskInputStorageLive } from "../../src/services/storage/TaskInputStorageLive";
import { TURN_RECOVERY_NOTICE_PART_ID } from "../../src/services/pi/runtime/turn-recovery";
import {
  type CakeSessionRuntime,
  type CakeSessionRuntimeEvent,
} from "../../src/services/pi/runtime/cake-session-runtime";
import { subagentCompletionInput } from "../../src/contracts/subagents/subagent-report";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { CakeSessionRuntimeOptions } from "../../src/services/pi/runtime/cake-session-runtime";
import type { UiPart } from "../../src/contracts/conversations/session-contract";
import { encodeCrossSessionMessage } from "../../src/contracts/conversations/cross-session-message";
import { implicitTurnResultFor } from "../../src/contracts/pi/turn-result-data";

const temporaryDirectories: string[] = [];
const servers: Server[] = [];
const runtimes: CakeSessionRuntime[] = [];
const cleanupReleases: Array<() => void> = [];

afterEach(async () => {
  for (const release of cleanupReleases.splice(0)) release();
  for (const runtime of runtimes.splice(0)) await runtime.dispose();
  vi.unstubAllEnvs();
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function createTemporaryDirectory() {
  const path = await mkdtemp(join(tmpdir(), "cake-turn-recovery-"));
  temporaryDirectories.push(path);
  return path;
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

interface FixtureProvider {
  requestCount(): number;
  requestBodies(): readonly string[];
}

async function registerFixtureProvider(
  cwd: string,
  respond: (requestIndex: number, response: ServerResponse, body: string) => void | Promise<void>,
): Promise<FixtureProvider> {
  let requests = 0;
  const bodies: string[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (data: Buffer) => {
      body += data.toString();
    });
    request.on("end", () => {
      bodies.push(body);
      requests += 1;
      void respond(requests, response, body);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as AddressInfo | null;
  if (!address) throw new Error("Expected a TCP test server");
  await mkdir(join(cwd, ".pi", "extensions"), { recursive: true });
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture-provider.ts"),
    `export default function (pi) { pi.registerProvider("fixture-provider", ${JSON.stringify({
      name: "Fixture provider",
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      apiKey: "fixture",
      api: "openai-completions",
      models: [
        {
          id: "fixture-model",
          name: "Fixture model",
          reasoning: false,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 4_096,
          maxTokens: 1_024,
        },
      ],
    })}); }\n`,
  );
  return { requestCount: () => requests, requestBodies: () => bodies };
}

async function createFixtureRuntime(
  directory: string,
  onEvent = vi.fn(),
  customTools?: CakeSessionRuntimeOptions["customTools"],
) {
  vi.stubEnv("PI_CODING_AGENT_DIR", join(directory, "agent"));
  const runtime = await createCakeSessionRuntime({
    cwd: directory,
    agentDir: join(directory, "agent"),
    sessionDir: join(directory, "sessions"),
    newSession: true,
    initialConfiguration: {
      provider: "fixture-provider",
      modelId: "fixture-model",
      thinkingLevel: "off",
      fastMode: false,
    },
    requestUi: async () => undefined,
    onEvent,
    customTools,
  });
  runtimes.push(runtime);
  await runtime.setModel("fixture-provider", "fixture-model");
  return { runtime, onEvent };
}

type Settled = Parameters<NonNullable<CakeSessionRuntimeAcquireOptions["onTurnSettled"]>>[0];

const settles = (settled: readonly Settled[], turnId: string) =>
  Effect.promise(() =>
    vi.waitFor(() => {
      const event = settled.find((each) => each.turnId === turnId);
      if (!event) throw new Error(`${turnId} has not settled`);
      return event;
    }),
  );

/** Each call is one lifetime of Cake: it opens the session, recovers it, and closes at the end. */
function cakeLifetimes(
  cwd: string,
  sessionId: string,
  settled: Settled[],
  customTools?: CakeSessionRuntimeOptions["customTools"],
) {
  const layer = () =>
    makeCakeSessionRuntimesLayer({
      sessionIds: () => Stream.empty,
      catalog: () => Stream.empty,
      catalogEntry: () => Effect.succeed(undefined),
      inspect: () => Effect.succeed(undefined),
      changelog: () => Effect.succeed(""),
      createRuntime: (options) =>
        Effect.promise(async () => {
          const runtime = await createCakeSessionRuntime(options);
          await runtime.setModel("fixture-provider", "fixture-model");
          return runtime;
        }),
    }).pipe(
      Layer.provideMerge(
        makeRuntimeRecoveryStorageLive(join(cwd, "recovery")).pipe(
          Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
        ),
      ),
    );
  const open = Effect.gen(function* () {
    const record = yield* (yield* RuntimeRecoveryStorage).get(sessionId);
    const handle = yield* (yield* CakeSessionRuntimes).acquire({
      profile: { _tag: "ProjectSession" },
      runtime: {
        cwd,
        sessionId,
        sessionDir: join(cwd, "sessions"),
        agentDir: join(cwd, "agent"),
        newSession: record === undefined,
        initialConfiguration: {
          provider: "fixture-provider",
          modelId: "fixture-model",
          thinkingLevel: "off",
          fastMode: false,
        },
        requestUi: async () => undefined,
        ...(customTools ? { customTools } : null),
      },
      onTurnSettled: (event) => Effect.sync(() => void settled.push(event)),
    });
    // As at a start of Cake.
    if (record) yield* handle.recover(record.inputs, record.state === "stopped");
    return handle;
  });
  return <A, E>(use: (handle: Effect.Success<typeof open>) => Effect.Effect<A, E, Scope.Scope>) =>
    Effect.runPromise(Effect.scoped(Effect.flatMap(open, use).pipe(Effect.provide(layer()))));
}

describe("response retry and recovery", () => {
  it.each([
    "play",
    "play while busy",
    "send while busy",
    "send while idle",
    "stop while paused",
  ] as const)("holds Pi's native follow-ups across Pause, then %s", async (action) => {
    const directory = await createTemporaryDirectory();
    const started = Promise.withResolvers<void>();
    const finishActive = Promise.withResolvers<void>();
    cleanupReleases.push(finishActive.resolve);
    const provider = await registerFixtureProvider(directory, (index, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(sseChunk({ role: "assistant", content: `Answer ${index}` }));
      if (index === 1) started.resolve();
      void (index === 1 ? finishActive.promise : Promise.resolve()).then(() => {
        response.write(sseChunk({}, "stop"));
        response.end("data: [DONE]\n\n");
      });
    });
    const { runtime } = await createFixtureRuntime(directory);
    const active = runtime
      .prompt("Active", "prompt", [], false, "active")
      .catch((error: unknown) => error);
    await started.promise;
    const first = runtime.prompt("Old first", "prompt", [], false, "old-first");
    await vi.waitFor(async () =>
      expect((await runtime.listQueuedMessages()).followUp).toHaveLength(1),
    );
    const second = runtime.prompt("Old second", "prompt", [], false, "old-second");
    await vi.waitFor(async () =>
      expect((await runtime.listQueuedMessages()).followUp).toHaveLength(2),
    );
    await runtime.setQueuePaused(true);
    const waiting = (await runtime.snapshot()).parts.filter(
      (part) => part.kind === "text" && part.deliveryState,
    );
    expect(waiting.map((part) => part.kind === "text" && part.queuedInput?.turnId)).toEqual([
      "old-first",
      "old-second",
    ]);
    expect((await runtime.snapshot()).queuePaused).toBe(true);
    const send = () =>
      runtime.prompt(
        "New first",
        "prompt",
        [],
        false,
        "priority",
        undefined,
        false,
        undefined,
        undefined,
        true,
      );
    let priority: Promise<void> | undefined;
    if (action === "send while busy") {
      priority = send();
      await vi.waitFor(async () =>
        expect(await runtime.listQueuedMessages()).toEqual({
          steering: ["New first"],
          followUp: ["Old first", "Old second"],
        }),
      );
    }
    if (action === "play while busy") await runtime.setQueuePaused(false);
    if (action === "stop while paused") {
      await runtime.abort({ by: "user" });
      await runtime.waitForStop?.();
    }
    expect(provider.requestCount()).toBe(1);
    finishActive.resolve();
    await active;
    if (action !== "play while busy") {
      if (action === "send while idle") priority = send();
      await priority;
      expect(provider.requestCount()).toBe(priority ? 2 : 1);
      const { queuePaused } = await runtime.snapshot();
      expect(queuePaused).toBe(true);
      expect((await runtime.listQueuedMessages()).followUp).toEqual(["Old first", "Old second"]);
      await runtime.setQueuePaused(false);
    }
    await Promise.all([first, second, priority]);
    const snapshot = await runtime.snapshot();
    expect(snapshot.queuePaused).toBeFalsy();
    expect(
      snapshot.parts.flatMap((part) =>
        part.kind === "text" && part.role === "user" ? [part.text] : [],
      ),
    ).toEqual(["Active", ...(priority ? ["New first"] : []), "Old first", "Old second"]);
    expect(provider.requestCount()).toBe(priority ? 4 : 3);
  });

  describe("stop after the step", () => {
    /** `calls` tool calls and then answers, which all wait for `finish`. `cake` is one lifetime. */
    const setup = async (calls: number) => {
      const cwd = await createTemporaryDirectory();
      vi.stubEnv("PI_CODING_AGENT_DIR", join(cwd, "agent"));
      const answering = Promise.withResolvers<void>();
      const provider = await registerFixtureProvider(cwd, async (index, response) => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        if (index > calls) {
          answering.resolve();
          await finish.promise;
        }
        response.write(
          sseChunk(
            index <= calls
              ? {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: `call-${index}`,
                      type: "function",
                      function: { name: "held_tool", arguments: "{}" },
                    },
                  ],
                }
              : { role: "assistant", content: `Answer ${index}` },
          ),
        );
        response.write(sseChunk({}, index <= calls ? "tool_calls" : "stop"));
        response.end("data: [DONE]\n\n");
      });
      const started = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      cleanupReleases.push(finish.resolve);
      const interrupted = vi.fn();
      const sessionId = crypto.randomUUID();
      const settled: Settled[] = [];
      const cake = cakeLifetimes(cwd, sessionId, settled, [
        {
          name: "held_tool",
          label: "Held tool",
          description: "Runs until the test lets it finish",
          parameters: Type.Object({}),
          async execute(_id, _args, signal) {
            signal?.addEventListener("abort", interrupted);
            started.resolve();
            await finish.promise;
            return { content: [{ type: "text", text: "Tool result" }], details: {} };
          },
        },
      ]);
      return {
        provider,
        started: Effect.promise(() => started.promise),
        answering: Effect.promise(() => answering.promise),
        finish: Effect.sync(finish.resolve),
        interrupted,
        settles: (turnId: string) => settles(settled, turnId),
        cake,
      };
    };
    const typed = (turnId: string, text: string) => ({
      turnId,
      text,
      delivery: "prompt" as const,
      attachments: [],
      markdown: false,
      human: true,
      skipPausedQueue: true,
    });
    const users = (parts: readonly UiPart[]) =>
      parts.flatMap((part) =>
        part.kind === "text" && part.role === "user" && !part.queuedInput ? [part.text] : [],
      );

    it("keeps the tool's result, and holds the queue, also after a restart", async () => {
      const { provider, started, finish, interrupted, settles, cake } = await setup(3);
      await cake((handle) =>
        Effect.gen(function* () {
          const active = yield* handle.prompt("Do it");
          yield* started;
          yield* handle.followUp("Queued");
          expect(yield* handle.snapshot()).toMatchObject({ stopsAfterStep: false });
          yield* handle.stopAfterStep!(true);
          expect(yield* handle.snapshot()).toMatchObject({ streaming: true, stopsAfterStep: true });
          yield* finish;
          expect(yield* settles(active)).toMatchObject({
            outcome: "aborted",
            stop: { by: "user" },
            stoppedAfterStep: true,
          });
          expect(interrupted).not.toHaveBeenCalled();
          expect(provider.requestCount()).toBe(1);
          const stopped = yield* handle.snapshot();
          expect(stopped).toMatchObject({ streaming: false, queuePaused: true });
          expect(stopped.stopsAfterStep).toBeUndefined();
          expect(stopped.parts.filter((part) => part.kind === "tool")).toMatchObject([
            { state: "success", output: "Tool result" },
          ]);
          expect(yield* handle.listQueuedMessages()).toEqual({
            steering: [],
            followUp: ["Queued"],
          });
        }),
      );
      await cake((handle) =>
        Effect.gen(function* () {
          expect(yield* handle.snapshot()).toMatchObject({ streaming: false, queuePaused: true });
          expect(yield* handle.listQueuedMessages()).toEqual({
            steering: [],
            followUp: ["Queued"],
          });
          expect(provider.requestCount()).toBe(1);
          yield* handle.submit(typed("next", "Go on"));
          expect(yield* settles("next")).toMatchObject({ outcome: "complete" });
          // Two more calls and the answer: the request ended with the run it was for.
          expect(provider.requestCount()).toBe(4);
          expect(provider.requestBodies()[1]).toContain("Tool result");
          expect(yield* handle.snapshot()).toMatchObject({ queuePaused: true });
          expect(yield* handle.listQueuedMessages()).toEqual({
            steering: [],
            followUp: ["Queued"],
          });
        }),
      );
    }, 20_000);

    it("goes on when the user takes it back", async () => {
      const { provider, started, finish, settles, cake } = await setup(2);
      await cake((handle) =>
        Effect.gen(function* () {
          const active = yield* handle.prompt("Do it");
          yield* started;
          yield* handle.stopAfterStep!(true);
          yield* handle.stopAfterStep!(false);
          expect(yield* handle.snapshot()).toMatchObject({ stopsAfterStep: false });
          yield* finish;
          const event = yield* settles(active);
          expect(event).toMatchObject({ outcome: "complete" });
          expect(event.stoppedAfterStep).toBeUndefined();
          expect(provider.requestCount()).toBe(3);
        }),
      );
    }, 20_000);

    it("stops at once when the user stops during the wait, and only that run", async () => {
      const { provider, started, finish, interrupted, settles, cake } = await setup(2);
      await cake((handle) =>
        Effect.gen(function* () {
          const active = yield* handle.prompt("Do it");
          yield* started;
          yield* handle.stopAfterStep!(true);
          yield* handle.abort({ by: "user" });
          const event = yield* settles(active);
          expect(event).toMatchObject({ outcome: "aborted" });
          expect(event.stoppedAfterStep).toBeUndefined();
          expect(interrupted).toHaveBeenCalled();
          yield* finish;
          yield* handle.submit(typed("next", "Go on"));
          expect(yield* settles("next")).toMatchObject({ outcome: "complete" });
          expect(provider.requestCount()).toBe(3);
        }),
      );
    }, 20_000);

    it("changes nothing for an answer that ends first, except that the queue waits", async () => {
      const { provider, answering, finish, settles, cake } = await setup(0);
      await cake((handle) =>
        Effect.gen(function* () {
          const active = yield* handle.prompt("Say hello");
          yield* answering;
          yield* handle.followUp("Queued");
          yield* handle.stopAfterStep!(true);
          yield* finish;
          const event = yield* settles(active);
          expect(event).toMatchObject({ outcome: "complete" });
          expect(event.stop).toBeUndefined();
          expect(yield* handle.snapshot()).toMatchObject({ streaming: false, queuePaused: true });
          yield* Effect.flip(handle.stopAfterStep!(true));
          yield* handle.submit(typed("next", "And again"));
          expect(yield* settles("next")).toMatchObject({ outcome: "complete" });
          expect(provider.requestCount()).toBe(2);
          expect(yield* handle.listQueuedMessages()).toEqual({
            steering: [],
            followUp: ["Queued"],
          });
        }),
      );
    }, 20_000);

    it("sends what the user writes past a paused queue, and keeps the queue, also after a restart", async () => {
      const { started, finish, settles, cake } = await setup(1);
      const held = { steering: [], followUp: ["First", "Second"] };
      await cake((handle) =>
        Effect.gen(function* () {
          const active = yield* handle.prompt("Do it");
          yield* started;
          yield* handle.followUp("First");
          yield* handle.followUp("Second");
          yield* handle.setQueuePaused(true);
          yield* handle.submit(typed("busy", "While busy"));
          yield* finish;
          yield* settles("busy");
          yield* settles(active);
          expect(users((yield* handle.snapshot()).parts)).toEqual(["Do it", "While busy"]);
          expect(yield* handle.listQueuedMessages()).toEqual(held);
          yield* handle.submit(typed("idle", "While idle"));
          yield* settles("idle");
          expect(yield* handle.listQueuedMessages()).toEqual(held);
          expect(yield* handle.snapshot()).toMatchObject({ queuePaused: true });
        }),
      );
      await cake((handle) =>
        Effect.gen(function* () {
          expect(yield* handle.listQueuedMessages()).toEqual(held);
          expect(yield* handle.snapshot()).toMatchObject({ streaming: false, queuePaused: true });
          yield* handle.submit(typed("later", "After a restart"));
          yield* settles("later");
          expect(yield* handle.listQueuedMessages()).toEqual(held);
          const rows = (yield* handle.snapshot()).parts.filter(
            (part) => part.kind === "text" && part.queuedInput,
          );
          yield* handle.removeQueuedMessage(rows[0]!.id);
          expect(yield* handle.snapshot()).toMatchObject({ queuePaused: true });
          yield* handle.removeQueuedMessage(rows[1]!.id);
          expect((yield* handle.snapshot()).queuePaused).toBeFalsy();
        }),
      );
    }, 20_000);
  });

  it("rejects Resolve while real Pi tools run or clean up, then retains the idle queue", async () => {
    const cwd = await createTemporaryDirectory();
    vi.stubEnv("PI_CODING_AGENT_DIR", join(cwd, "agent"));
    const started = Promise.withResolvers<void>();
    const signaled = Promise.withResolvers<void>();
    const cleanup = Promise.withResolvers<void>();
    cleanupReleases.push(cleanup.resolve);
    const provider = await registerFixtureProvider(cwd, (_, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(
        sseChunk({
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "hold",
              type: "function",
              function: { name: "held_tool", arguments: "{}" },
            },
          ],
        }),
      );
      response.write(sseChunk({}, "tool_calls"));
      response.end("data: [DONE]\n\n");
    });
    const sessionId = crypto.randomUUID();
    const sessionDir = join(cwd, "sessions");
    let file = "";
    let finishedWriting = false;
    let joinStop: (() => Promise<void>) | undefined;
    const journal = () =>
      makeRuntimeRecoveryStorageLive(join(cwd, "recovery")).pipe(
        Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
      );
    const layer = makeCakeSessionRuntimesLayer({
      sessionIds: () => Stream.empty,
      catalog: () => Stream.empty,
      catalogEntry: () => Effect.succeed(undefined),
      inspect: () => Effect.succeed(undefined),
      changelog: () => Effect.succeed(""),
      createRuntime: (options) =>
        Effect.promise(async () => {
          const runtime = await createCakeSessionRuntime(options);
          await runtime.setModel("fixture-provider", "fixture-model");
          file = runtime.sessionFile;
          joinStop = runtime.waitForStop?.bind(runtime);
          return runtime;
        }),
    }).pipe(Layer.provideMerge(journal()));
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sessions = yield* CakeSessionRuntimes;
          const handle = yield* sessions.acquire({
            profile: { _tag: "ProjectSession" },
            runtime: {
              cwd,
              sessionId,
              sessionDir,
              agentDir: join(cwd, "agent"),
              newSession: true,
              initialConfiguration: {
                provider: "fixture-provider",
                modelId: "fixture-model",
                thinkingLevel: "off",
                fastMode: false,
              },
              requestUi: async () => undefined,
              customTools: [
                {
                  name: "held_tool",
                  label: "Held tool",
                  description: "Hold cancellation until the test allows cleanup",
                  parameters: Type.Object({}),
                  async execute(_id, _args, signal) {
                    signal?.addEventListener("abort", () => signaled.resolve(), { once: true });
                    started.resolve();
                    await cleanup.promise;
                    await writeFile(join(cwd, "unmerged.txt"), "Last tool write");
                    finishedWriting = true;
                    return { content: [{ type: "text", text: "Finished cleanup" }], details: {} };
                  },
                },
              ],
            },
          });
          const active = yield* handle.prompt("Original request");
          yield* Effect.promise(() => started.promise);
          const attachments = yield* Effect.gen(function* () {
            return yield* (yield* TaskInputStorage).resolve(sessionId, [
              { kind: "text", name: "notes.txt", text: "Attached notes" },
            ]);
          }).pipe(Effect.provide(makeTaskInputStorageLive(cwd)));
          const queued = yield* handle.followUp("Unsent draft", attachments);
          yield* handle.queueCommand("/toolprune");
          const after = yield* handle.pendingMessages(true);
          const resolve = Effect.gen(function* () {
            const prepared = yield* sessions.prepareResolution([
              { sessionId, workingDirectory: cwd, sessionDirectory: sessionDir },
            ]);
            yield* prepared.withdraw(Effect.void);
          }).pipe(Effect.scoped);
          const whileRunning = yield* resolve.pipe(Effect.flip);
          expect(whileRunning.reason).toBe("resolution-blocked");
          expect(finishedWriting).toBe(false);
          expect(after.items.map((item) => item.state)).toContain("command-queued");
          expect(after.items.map((item) => item.inputId)).toContain(queued);
          yield* handle.abort({ by: "user" });
          yield* Effect.promise(() => signaled.promise);
          expect((yield* resolve.pipe(Effect.flip)).reason).toBe("resolution-blocked");
          cleanup.resolve();
          if (!joinStop) throw new Error("Missing runtime Stop join");
          yield* Effect.promise(joinStop);
          expect(finishedWriting).toBe(true);
          yield* resolve;
          expect(yield* Effect.promise(() => readFile(join(cwd, "unmerged.txt"), "utf8"))).toBe(
            "Last tool write",
          );
          const record = yield* (yield* RuntimeRecoveryStorage).get(sessionId);
          expect(record?.inputs).toEqual([]);
          expect(record?.canceledInputIds).toEqual(expect.arrayContaining([active, queued]));
          expect(record?.withdrawnInputs?.map((item) => item.text)).toEqual([
            "Unsent draft",
            "/toolprune",
          ]);
          expect(yield* handle.listQueuedMessages()).toEqual({ steering: [], followUp: [] });
          expect(provider.requestCount()).toBe(1);
        }),
      ).pipe(Effect.provide(layer)),
    );
    const saved = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* (yield* RuntimeRecoveryStorage).get(sessionId);
      }).pipe(Effect.provide(journal())),
    );
    expect(saved?.inputs).toEqual([]);
    expect(saved?.withdrawnInputs?.map((item) => item.text)).toEqual([
      "Unsent draft",
      "/toolprune",
    ]);
    const attachment = saved?.withdrawnInputs?.[0]?.attachments[0];
    expect(attachment).toMatchObject({ kind: "file", name: "notes.txt" });
    if (attachment?.kind !== "file") throw new Error("Missing saved attachment");
    expect(await readFile(attachment.path, "utf8")).toBe("Attached notes");
    const transcript = await readFile(file, "utf8");
    expect(transcript).toContain("Original request");
    expect(transcript).not.toContain("Unsent draft");
  }, 15_000);

  it("acknowledges Stop before a real Pi tool exits, preserves output, and holds the next input", async () => {
    const directory = await createTemporaryDirectory();
    const started = Promise.withResolvers<void>();
    const progressObserved = Promise.withResolvers<void>();
    const signaled = Promise.withResolvers<void>();
    const cleanup = Promise.withResolvers<void>();
    cleanupReleases.push(cleanup.resolve);
    const provider = await registerFixtureProvider(directory, (index, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      if (index === 1) {
        response.write(
          sseChunk({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "hung-call",
                type: "function",
                function: { name: "held_tool", arguments: "{}" },
              },
            ],
          }),
        );
        response.write(sseChunk({}, "tool_calls"));
      } else {
        response.write(sseChunk({ role: "assistant", content: "Next answer" }));
        response.write(sseChunk({}, "stop"));
      }
      response.end("data: [DONE]\n\n");
    });
    const observe = vi.fn((event: CakeSessionRuntimeEvent) => {
      if (
        event.type === "part-updated" &&
        event.part.kind === "tool" &&
        event.part.output === "Accepted progress"
      )
        progressObserved.resolve();
    });
    const { runtime, onEvent } = await createFixtureRuntime(directory, observe, [
      {
        name: "held_tool",
        label: "Held tool",
        description: "A controlled cancellation join",
        parameters: Type.Object({}),
        async execute(_id, _args, signal, onUpdate) {
          onUpdate?.({ content: [{ type: "text", text: "Accepted progress" }], details: {} });
          signal?.addEventListener("abort", () => signaled.resolve(), { once: true });
          started.resolve();
          await cleanup.promise;
          onUpdate?.({ content: [{ type: "text", text: "Late progress" }], details: {} });
          return { content: [{ type: "text", text: "Late result" }], details: {} };
        },
      },
    ]);
    const active = runtime.prompt("Original request", "prompt", []).catch(() => undefined);
    await started.promise;
    await progressObserved.promise;
    await runtime.abort({ by: "user" });
    await signaled.promise;
    expect(runtime.streaming).toBe(false);
    const frozen = await runtime.snapshot();
    expect(frozen.parts.filter((part) => part.kind === "tool")).toContainEqual(
      expect.objectContaining({ output: "Accepted progress", state: "interrupted" }),
    );
    expect(frozen.parts).toContainEqual(expect.objectContaining({ id: "abort-cleanup" }));
    const next = runtime.prompt("Next request", "prompt", []);
    expect(provider.requestCount()).toBe(1);
    onEvent.mockClear();
    cleanup.resolve();
    await active;
    await next;
    expect(provider.requestCount()).toBe(2);
    expect(
      onEvent.mock.calls.some(
        ([event]) =>
          event.type === "part-updated" &&
          event.part.kind === "tool" &&
          event.part.output?.includes("Late"),
      ),
    ).toBe(false);
    expect((await runtime.snapshot()).parts).toContainEqual(
      expect.objectContaining({ kind: "text", text: "Next answer" }),
    );
    expect(await readFile(runtime.sessionFile, "utf8")).toContain("Original request");
  }, 15_000);

  it.each(["prompt", "pending recovery"] as const)(
    "preserves typed Workboard provenance through %s, live projection and Pi reload without hiding genuine user text",
    async (admission) => {
      const directory = await createTemporaryDirectory();
      const provider = await registerFixtureProvider(directory, (_index, response) => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(sseChunk({ role: "assistant", content: "Noted." }));
        response.write(sseChunk({}, "stop"));
        response.end("data: [DONE]\n\n");
      });
      const events: CakeSessionRuntimeEvent[] = [];
      const { runtime } = await createFixtureRuntime(
        directory,
        vi.fn((event: CakeSessionRuntimeEvent) => events.push(event)),
      );
      const input = {
        turnId: "internal-wake",
        delivery: "follow-up" as const,
        text: "<system-reminder>\nWorkboard delivery (family-board-private): entries #3. Read exact sources with boards.read.\n</system-reminder>",
        attachments: [],
        markdown: false,
        internal: {
          _tag: "WorkboardDelivery" as const,
          boardId: "family-board-private",
          sequences: [3],
        },
      };
      if (admission === "prompt")
        await runtime.prompt(
          input.text,
          input.delivery,
          [],
          false,
          input.turnId,
          undefined,
          false,
          undefined,
          input.internal,
        );
      else await runtime.recoverInput?.(input);
      expect(provider.requestCount()).toBe(1);
      const parts = (await runtime.snapshot()).parts;
      expect(parts.some((part) => part.kind === "context" && part.title === "Workboard")).toBe(
        true,
      );
      expect(parts.filter((part) => part.kind === "text" && part.role === "user")).toEqual([]);
      expect(
        events.flatMap((event) =>
          event.type === "part-updated" && event.part.kind === "text" && event.part.role === "user"
            ? [event.part]
            : [],
        ),
      ).toEqual([]);
      expect(runtime.hasConsumedInput?.(input.turnId)).toBe(true);
      const stored = SessionManager.open(runtime.sessionFile).getBranch();
      expect(stored).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "message",
            message: expect.objectContaining({
              role: "user",
              content: expect.arrayContaining([
                expect.objectContaining({ type: "text", text: input.text }),
              ]),
            }),
          }),
        ]),
      );
      await runtime.dispose();
      const reopened = await createCakeSessionRuntime({
        cwd: directory,
        agentDir: join(directory, "agent"),
        sessionDir: join(directory, "sessions"),
        sessionId: runtime.sessionId,
        requestUi: async () => undefined,
        onEvent: () => undefined,
      });
      runtimes.push(reopened);
      const restored = (await reopened.snapshot()).parts;
      expect(
        restored.find((part) => part.kind === "context" && part.title === "Workboard"),
      ).toEqual(parts.find((part) => part.kind === "context" && part.title === "Workboard"));
      await reopened.recoverInput?.(input);
      expect(provider.requestCount()).toBe(1);
      await reopened.prompt(input.text, "prompt", [], false, "genuine-user-quote");
      expect(
        (await reopened.snapshot()).parts.filter(
          (part) => part.kind === "text" && part.role === "user",
        ),
      ).toEqual([expect.objectContaining({ text: input.text })]);
      expect(provider.requestCount()).toBe(2);
    },
  );
  for (const shutdown of ["clean quit", "crash"] as const) {
    it(`recovers ${shutdown} once from the saved Pi branch without duplicating the user input`, async () => {
      const directory = await createTemporaryDirectory();
      let signalStarted: () => void = () => undefined;
      const started = new Promise<void>((resolve) => {
        signalStarted = resolve;
      });
      const provider = await registerFixtureProvider(directory, (index, response) => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        if (index === 1) {
          response.write(sseChunk({ role: "assistant", content: "Working" }));
          signalStarted();
          return;
        }
        if (index === 2) {
          response.write(
            sseChunk({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "restart-read",
                  type: "function",
                  function: { name: "read", arguments: JSON.stringify({ path: "AGENTS.md" }) },
                },
              ],
            }),
          );
          response.write(sseChunk({}, "tool_calls"));
          response.end("data: [DONE]\n\n");
          return;
        }
        response.write(sseChunk({ role: "assistant", content: "Recovered after restart" }));
        response.write(sseChunk({}, "stop"));
        response.end("data: [DONE]\n\n");
      });
      await writeFile(join(directory, "AGENTS.md"), "Keep real project instructions");
      const { runtime } = await createFixtureRuntime(directory);
      const input = {
        turnId: "restart-turn",
        text: "Original assignment",
        delivery: "prompt" as const,
        attachments: [],
        markdown: false,
      };
      const running = runtime
        .prompt(input.text, input.delivery, [], false, input.turnId)
        .catch(() => undefined);
      await started;
      const file = runtime.sessionFile;
      const crashCheckpoint = await readFile(file, "utf8");
      await runtime.dispose();
      await running;
      // An abrupt process exit cannot append the graceful SDK abort message.
      if (shutdown === "crash") await writeFile(file, crashCheckpoint);
      const recoveryEvents: CakeSessionRuntimeEvent[] = [];
      const reopenOptions = {
        cwd: directory,
        agentDir: join(directory, "agent"),
        sessionDir: join(directory, "sessions"),
        sessionId: runtime.sessionId,
        requestUi: async () => undefined,
        onEvent: (event: CakeSessionRuntimeEvent) => recoveryEvents.push(event),
      };
      const reopened = await createCakeSessionRuntime(reopenOptions);
      runtimes.push(reopened);
      // Opening/observing a session does not admit a turn.
      expect((await reopened.snapshot()).streaming).toBe(false);
      expect(provider.requestCount()).toBe(1);
      await reopened.recoverInput?.(input);
      expect(provider.requestCount()).toBe(3);
      await reopened.recoverInput?.(input);
      expect(provider.requestCount()).toBe(3);
      const transcript = await readFile(file, "utf8");
      // Pi 1.2+ runs before_agent_start for custom recovery too, retaining
      // Cake instructions without a spurious default-docs delta.
      const branch = SessionManager.open(file).getBranch();
      const systemMessages = branch.flatMap((entry) =>
        entry.type === "message" && entry.message.role === "system" ? [entry.message] : [],
      );
      expect(systemMessages).toHaveLength(1);
      expect(systemMessages[0]!.sections?.docs).not.toContain("docs/tui.md");
      const recovery = branch.find(
        (entry) => entry.type === "custom_message" && entry.customType === "cake.restart-recovery",
      );
      expect(recovery).toMatchObject({ display: false });
      expect(
        recoveryEvents.filter(
          (event) =>
            event.type === "part-updated" &&
            event.part.kind === "context" &&
            !event.part.id.startsWith("runtime-system-prompt-"),
        ),
      ).toEqual([]);
      const snapshot = await reopened.snapshot();
      expect(
        snapshot.parts.filter(
          (part) => part.kind === "context" && !part.id.startsWith("runtime-system-prompt-"),
        ),
      ).toEqual([]);
      expect(snapshot.parts).toContainEqual(
        expect.objectContaining({ kind: "tool", name: "read", state: "success" }),
      );
      const browse = JSON.stringify(await reopened.inspectSession({ kind: "context-outline" }));
      expect(browse).toContain("docs/sdk.md");
      expect(browse).toContain("Keep real project instructions");
      if (recovery?.type !== "custom_message") throw new Error("Missing Pi recovery message");
      expect(browse).toContain(JSON.stringify(recovery.content).slice(1, -1));
      await reopened.dispose();
      const observedAgain = await createCakeSessionRuntime(reopenOptions);
      runtimes.push(observedAgain);
      expect((await observedAgain.snapshot()).parts).toEqual(snapshot.parts);
      expect(provider.requestCount()).toBe(3);
      expect(transcript.match(/"role":"user"/g)).toHaveLength(1);
      expect(
        snapshot.parts.some(
          (part) => part.kind === "text" && part.text === "Recovered after restart",
        ),
      ).toBe(true);
    }, 15_000);
  }

  it.each(["restart", "manual Continue"] as const)(
    "hands unfinished tool effects to the agent on %s without replaying the tool or blocking on user review",
    async (continuation) => {
      const directory = await createTemporaryDirectory();
      const provider = await registerFixtureProvider(directory, (index, response) => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        if (index === 1) {
          response.write(
            sseChunk({
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "uncertain-call",
                  type: "function",
                  function: {
                    name: "uncertain_mutation",
                    arguments: JSON.stringify({ value: "changed" }),
                  },
                },
              ],
            }),
          );
          response.write(sseChunk({}, "tool_calls"));
        } else {
          response.write(sseChunk({ role: "assistant", content: "Checked current state" }));
          response.write(sseChunk({}, "stop"));
        }
        response.end("data: [DONE]\n\n");
      });
      await writeFile(
        join(directory, ".pi", "extensions", "mutation.ts"),
        `import { appendFileSync } from "node:fs";
        export default function(pi) {
          pi.registerTool({ name: "uncertain_mutation", label: "Mutation", description: "Changes a file", parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"] },
            execute: async () => { appendFileSync(${JSON.stringify(join(directory, "effects"))}, "1"); return { content: [{ type: "text", text: "changed" }] }; } });
        }`,
      );
      const { runtime } = await createFixtureRuntime(directory);
      const input = {
        turnId: "uncertain-turn",
        text: "Do the work",
        delivery: "prompt" as const,
        attachments: [],
        markdown: false,
      };
      await runtime.prompt(input.text, "prompt", [], false, input.turnId);
      expect(await readFile(join(directory, "effects"), "utf8")).toBe("1");
      const file = runtime.sessionFile;
      const lines = (await readFile(file, "utf8")).trimEnd().split("\n");
      const callIndex = lines.findIndex(
        (line) => line.includes('"type":"toolCall"') && line.includes("uncertain-call"),
      );
      expect(callIndex).toBeGreaterThan(0);
      await runtime.dispose();
      // Checkpoint after the real side effect but before its result was saved.
      await writeFile(file, lines.slice(0, callIndex + 1).join("\n") + "\n");
      const events: CakeSessionRuntimeEvent[] = [];
      const reopened = await createCakeSessionRuntime({
        cwd: directory,
        agentDir: join(directory, "agent"),
        sessionDir: join(directory, "sessions"),
        sessionId: runtime.sessionId,
        requestUi: async () => undefined,
        onEvent: (event) => events.push(event),
      });
      runtimes.push(reopened);
      expect(provider.requestCount()).toBe(2);
      if (continuation === "restart") await reopened.recoverInput?.(input);
      else await reopened.prompt("Continue", "prompt", [], false, "manual-continue");
      expect(provider.requestCount()).toBe(3);
      const context = provider.requestBodies()[2];
      expect(context).toContain("uncertain_mutation");
      expect(context).toContain("uncertain-call");
      expect(context).toContain("no saved result");
      expect(context).toContain("Inspect current state and verify effects");
      expect(context).toContain("do not blindly replay");
      expect(context).toContain("ask only the concrete question");
      expect(await readFile(join(directory, "effects"), "utf8")).toBe("1");
      const snapshot = await reopened.snapshot();
      expect(snapshot.streaming).toBe(false);
      expect(snapshot.parts).toContainEqual(
        expect.objectContaining({ kind: "text", role: "assistant", text: "Checked current state" }),
      );
      expect(
        events.some(
          (event) =>
            event.type === "part-updated" &&
            event.part.kind === "notice" &&
            event.part.tone === "error",
        ),
      ).toBe(false);
      expect(snapshot.parts.some((part) => part.kind === "notice" && part.tone === "error")).toBe(
        false,
      );
      await reopened.recoverInput?.(input);
      expect(provider.requestCount()).toBe(3);
    },
    15_000,
  );

  it.each(["!echo mutate", "/mutating-command"])(
    "lets the agent inspect an interrupted command (%s) rather than executing it automatically",
    async (command) => {
      const directory = await createTemporaryDirectory();
      const provider = await registerFixtureProvider(directory, (_index, response) => {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(sseChunk({ role: "assistant", content: "Inspected command outcome" }));
        response.write(sseChunk({}, "stop"));
        response.end("data: [DONE]\n\n");
      });
      const { runtime } = await createFixtureRuntime(directory);
      const input = {
        turnId: "command-turn",
        text: command,
        delivery: "prompt" as const,
        attachments: [],
        markdown: false,
      };
      await runtime.recoverInput?.(input);
      expect(provider.requestCount()).toBe(1);
      expect(provider.requestBodies()[0]).toContain("effects are uncertain");
      expect(provider.requestBodies()[0]).toContain(command);
      expect((await runtime.snapshot()).parts).toContainEqual(
        expect.objectContaining({
          kind: "text",
          role: "assistant",
          text: "Inspected command outcome",
        }),
      );
      await runtime.recoverInput?.(input);
      expect(provider.requestCount()).toBe(1);
    },
  );

  it("queues a busy parent's worker report like a user message and keeps it through queue edits", async () => {
    const directory = await createTemporaryDirectory();
    let started = () => {};
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    let finishFirst: () => void = () => {
      throw new Error("First request has not started");
    };
    const provider = await registerFixtureProvider(directory, (index, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(sseChunk({ role: "assistant", content: `Answer ${index}` }));
      const finish = () => {
        response.write(sseChunk({}, "stop"));
        response.end("data: [DONE]\n\n");
      };
      if (index === 1) {
        finishFirst = finish;
        started();
      } else finish();
    });
    const { runtime } = await createFixtureRuntime(directory);
    const running = runtime.prompt("Parent work", "prompt", [], false, "parent-turn");
    await ready;
    const completionId = "c3c0aba9-e0ba-496a-96a5-60be562db027";
    const userTurnId = "5d0b8d36-2b55-4c1c-9a57-1f1e1a3b2c4d";
    const report = {
      handleId: "1490b261-4ce9-4744-b0fb-f2d013787ff1",
      task: "Linked prerequisite",
      status: "complete",
      resolvedModel: {
        requested: "current",
        source: "current",
        provider: "fixture-provider",
        modelId: "fixture-model",
        thinkingLevel: "off",
        fallbacks: [],
      },
      fastMode: false,
      streaming: false,
      parts: [
        {
          id: "result",
          kind: "text",
          role: "assistant",
          status: "complete",
          text: "Worker finding",
        },
      ],
    };
    const input = subagentCompletionInput(report, completionId);
    const reportDelivered = runtime.prompt(
      input.text,
      "follow-up",
      [],
      false,
      completionId,
      undefined,
      false,
      undefined,
      input.internal,
    );
    const userDelivered = runtime.prompt("User follow-up", "follow-up", [], false, userTurnId);
    const queuedRows = async () =>
      (await runtime.snapshot()).parts.filter(
        (part): part is Extract<UiPart, { kind: "text" }> =>
          part.kind === "text" && part.deliveryState !== undefined,
      );
    await vi.waitFor(async () => expect(await queuedRows()).toHaveLength(2));

    // Arrival order, one queue: the report is a visible row, not a hidden Pi follow-up.
    const [reportRow, userRow] = await queuedRows();
    expect(reportRow).toMatchObject({
      deliveryState: "queued",
      text: expect.stringContaining("Worker finding"),
      queuedInput: { turnId: completionId, internal: "SubagentCompletion" },
    });
    expect(userRow).toMatchObject({ deliveryState: "queued", text: "User follow-up" });

    // Rebuilding Pi's queue for a user edit must not drop the worker report.
    await runtime.steerQueuedMessage(userRow!.id);
    expect(await queuedRows()).toEqual([
      expect.objectContaining({ deliveryState: "steering", text: "User follow-up" }),
      expect.objectContaining({ queuedInput: expect.objectContaining({ turnId: completionId }) }),
    ]);

    finishFirst();
    await Promise.all([running, userDelivered, reportDelivered]);
    expect(provider.requestCount()).toBe(3);
    expect(provider.requestBodies()[2]).toContain("Worker finding");
    expect(runtime.hasConsumedInput?.(completionId)).toBe(true);
    const parts = (await runtime.snapshot()).parts;
    expect(parts).toContainEqual(
      expect.objectContaining({
        kind: "context",
        title: "cake.subagent-completion",
        text: expect.stringContaining("Worker finding"),
      }),
    );
    // A report is never presented as words the user typed.
    expect(
      parts.some(
        (part) => part.kind === "text" && part.role === "user" && part.text.includes("Worker"),
      ),
    ).toBe(false);
  }, 15_000);

  it("keeps a queued worker report through Stop and delivers it on Send now", async () => {
    const directory = await createTemporaryDirectory();
    let started = () => {};
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const provider = await registerFixtureProvider(directory, (index, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(sseChunk({ role: "assistant", content: `Answer ${index}` }));
      if (index === 1) started();
      else {
        response.write(sseChunk({}, "stop"));
        response.end("data: [DONE]\n\n");
      }
    });
    const { runtime } = await createFixtureRuntime(directory);
    const running = runtime
      .prompt("Parent work", "prompt", [], false, "parent-turn")
      .catch(() => undefined);
    await ready;
    const completionId = "0f3c2a51-7d4e-4b8a-9c1d-2e3f4a5b6c7d";
    const input = subagentCompletionInput(
      { handleId: "1490b261-4ce9-4744-b0fb-f2d013787ff1", task: "Check", status: "complete" },
      completionId,
    );
    const reportDelivered = runtime.prompt(
      input.text,
      "follow-up",
      [],
      false,
      completionId,
      undefined,
      false,
      undefined,
      input.internal,
    );
    const reportRow = async () =>
      (await runtime.snapshot()).parts.find(
        (part) => part.kind === "text" && part.queuedInput?.turnId === completionId,
      );
    await vi.waitFor(async () => expect(await reportRow()).toBeDefined());

    await runtime.abort();
    await running;
    const held = await reportRow();
    expect(held).toMatchObject({ deliveryState: "queued" });

    await runtime.sendQueuedMessageNow(held!.id);
    await reportDelivered;
    expect(provider.requestCount()).toBe(2);
    expect(runtime.hasConsumedInput?.(completionId)).toBe(true);
  }, 15_000);

  it("settles correlated follow-up input only after Pi consumes it", async () => {
    const directory = await createTemporaryDirectory();
    let started: () => void = () => undefined;
    const firstStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    let finishFirst: () => void = () => {
      throw new Error("First request has not started");
    };
    const provider = await registerFixtureProvider(directory, (index, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(sseChunk({ role: "assistant", content: index === 1 ? "First" : "Second" }));
      const finish = () => {
        response.write(sseChunk({}, "stop"));
        response.end("data: [DONE]\n\n");
      };
      if (index === 1) {
        finishFirst = finish;
        started();
      } else finish();
    });
    const { runtime } = await createFixtureRuntime(directory);
    const first = runtime.prompt("First assignment", "prompt", [], false, "first-turn");
    await firstStarted;
    let settled = false;
    const second = runtime
      .prompt("Second assignment", "follow-up", [], false, "second-turn")
      .then(() => {
        settled = true;
      });
    await vi.waitFor(async () =>
      expect((await runtime.listQueuedMessages()).followUp).toHaveLength(1),
    );
    expect(settled).toBe(false);
    expect(runtime.executingTurnIds?.()).toEqual(["first-turn"]);
    finishFirst();
    await Promise.all([first, second]);
    expect(provider.requestCount()).toBe(2);
    expect(settled).toBe(true);
    expect(runtime.executingTurnIds?.()).toEqual([]);
  });

  describe("a restart around Pi's retry of a failed request", () => {
    const failed = (status: number, message: string) => (response: ServerResponse) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message } }));
    };
    const unavailable = failed(503, "503 Service Unavailable");
    const answer = (response: ServerResponse) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(sseChunk({ role: "assistant", content: "Recovered" }));
      response.write(sseChunk({}, "stop"));
      response.end("data: [DONE]\n\n");
    };
    const setup = async (
      retry: { maxRetries: number; baseDelayMs: number },
      respond: (index: number) => (response: ServerResponse) => void,
    ) => {
      const cwd = await createTemporaryDirectory();
      vi.stubEnv("PI_CODING_AGENT_DIR", join(cwd, "agent"));
      await mkdir(join(cwd, "agent"), { recursive: true });
      await writeFile(join(cwd, "agent", "settings.json"), JSON.stringify({ retry }));
      const accepted = Promise.withResolvers<void>();
      cleanupReleases.push(accepted.resolve);
      const provider = await registerFixtureProvider(cwd, async (index, response) => {
        await accepted.promise;
        respond(index)(response);
      });
      const settled: Settled[] = [];
      const copy = (from: string, to: string) =>
        rm(join(cwd, to), { recursive: true, force: true }).then(() =>
          cp(join(cwd, from), join(cwd, to), { recursive: true }),
        );
      return {
        provider,
        settled,
        cake: cakeLifetimes(cwd, crypto.randomUUID(), settled),
        /** The record as it is while the turn runs, before the first request can end. */
        saveRecord: Effect.promise(async () => {
          await copy("recovery", "running-recovery");
          accepted.resolve();
        }),
        /** Cake was killed before it saved in its record that the turn ended. */
        restoreRecord: () => copy("running-recovery", "recovery"),
        /** Pi leaves the failed reply out of the next request just before it waits. */
        retrying: Effect.promise(() =>
          vi.waitFor(async () => {
            const files = await readdir(join(cwd, "sessions"), { recursive: true });
            const file = files.find((each) => each.endsWith(".jsonl"));
            if (!file) throw new Error("No transcript yet");
            expect(await readFile(join(cwd, "sessions", file), "utf8")).toContain(
              '"type":"context_edit"',
            );
          }),
        ),
        saveTranscript: Effect.promise(() => copy("sessions", "killed-sessions")),
        restoreTranscript: () => copy("killed-sessions", "sessions"),
      };
    };
    const longWait = { maxRetries: 3, baseDelayMs: 600_000 };

    it.each(["killed", "closed"] as const)(
      "continues once when Cake is %s during the wait",
      async (ending) => {
        const cake = await setup(longWait, (index) => (index === 1 ? unavailable : answer));
        const turnId = await cake.cake((handle) =>
          Effect.gen(function* () {
            const turnId = yield* handle.prompt("Do it");
            yield* cake.saveRecord;
            yield* cake.retrying;
            yield* cake.saveTranscript;
            return turnId;
          }),
        );
        if (ending === "killed") {
          await cake.restoreTranscript();
          await cake.restoreRecord();
        }
        expect(cake.provider.requestCount()).toBe(1);
        expect(cake.settled).toEqual([]);

        await cake.cake(() => settles(cake.settled, turnId));
        expect(cake.settled).toMatchObject([
          { turnId, outcome: "complete", result: { text: "Recovered" } },
        ]);
        expect(cake.provider.requestCount()).toBe(2);

        // The reply is in the transcript, but the record still has the turn.
        await cake.restoreRecord();
        cake.settled.length = 0;
        const snapshot = await cake.cake((handle) =>
          settles(cake.settled, turnId).pipe(Effect.andThen(handle.snapshot())),
        );
        expect(cake.settled).toMatchObject([{ outcome: "complete" }]);
        expect(cake.provider.requestCount()).toBe(2);
        expect(snapshot.parts.flatMap((part) => (part.kind === "text" ? [part.text] : []))).toEqual(
          ["Do it", "Recovered"],
        );
      },
      20_000,
    );

    it.each([
      {
        name: "Pi used up its retries",
        retry: { maxRetries: 1, baseDelayMs: 1 },
        reply: unavailable,
        requests: 2,
      },
      {
        name: "Pi doesn't retry the error",
        retry: longWait,
        reply: failed(401, "Invalid API key"),
        requests: 1,
      },
      {
        name: "Pi could not make room after a context overflow",
        retry: longWait,
        reply: failed(400, "prompt is too long: 9000 tokens > 4096 maximum"),
        requests: 1,
      },
      { name: "the user stopped during the wait", retry: longWait, reply: unavailable, stop: true },
    ])(
      "doesn't start again when $name",
      async ({ retry, reply, requests = 1, stop = false }) => {
        const cake = await setup(retry, () => reply);
        const turnId = await cake.cake((handle) =>
          Effect.gen(function* () {
            const turnId = yield* handle.prompt("Do it");
            yield* cake.saveRecord;
            if (stop) {
              yield* cake.retrying;
              yield* handle.abort({ by: "user" });
            }
            yield* settles(cake.settled, turnId);
            return turnId;
          }),
        );
        expect(cake.settled).toMatchObject([{ turnId, outcome: stop ? "aborted" : "failed" }]);
        expect(cake.provider.requestCount()).toBe(requests);

        cake.settled.length = 0;
        await cake.cake((handle) => handle.snapshot());
        expect(cake.settled).toEqual([]);
        expect(cake.provider.requestCount()).toBe(requests);

        await cake.restoreRecord();
        await cake.cake(() => settles(cake.settled, turnId));
        expect(cake.settled).toMatchObject([{ turnId, outcome: "failed" }]);
        expect(cake.provider.requestCount()).toBe(requests);
      },
      20_000,
    );
  });

  it("leaves provider errors to Pi and removes intermediate retry messages", async () => {
    const directory = await createTemporaryDirectory();
    const provider = await registerFixtureProvider(directory, (requestIndex, response) => {
      if (requestIndex === 1) {
        response.writeHead(503, { "content-type": "application/json" });
        response.end(
          JSON.stringify({ error: { message: "503 Service Unavailable", type: "server_error" } }),
        );
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(sseChunk({ role: "assistant", content: "Recovered natively" }));
      response.write(sseChunk({}, "stop"));
      response.end("data: [DONE]\n\n");
    });
    const { runtime, onEvent } = await createFixtureRuntime(directory);

    await runtime.prompt("Do the thing", "prompt", []);

    expect(provider.requestCount()).toBe(2);
    const snapshot = await runtime.snapshot();
    const transcript = await readFile(snapshot.sessionFile, "utf8");
    expect(transcript).not.toContain('"customType":"cake.turn-recovery"');
    expect(
      onEvent.mock.calls.some(
        ([event]) => event?.type === "part-updated" && event.part?.title === "Model request failed",
      ),
    ).toBe(false);
    expect(
      snapshot.parts.some(
        (part) => part.kind === "notice" && part.title === "Model request failed",
      ),
    ).toBe(false);
    expect(
      onEvent.mock.calls.some(
        ([event]) => event?.type === "part-removed" && event.partId === "active-retry",
      ),
    ).toBe(true);
  }, 10_000);

  it("retries an empty 429 through Cake without persisting the failed attempt", async () => {
    const directory = await createTemporaryDirectory();
    const provider = await registerFixtureProvider(directory, (requestIndex, response) => {
      if (requestIndex === 1) {
        response.writeHead(429, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "429 Too Many Requests" } }));
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(sseChunk({ role: "assistant", content: "Recovered from throttling" }));
      response.write(sseChunk({}, "stop"));
      response.end("data: [DONE]\n\n");
    });
    const { runtime, onEvent } = await createFixtureRuntime(directory);

    await runtime.prompt("Do the thing", "prompt", []);

    expect(provider.requestCount()).toBe(2);
    expect(
      onEvent.mock.calls.some(
        ([event]) =>
          event?.type === "part-updated" &&
          event.part?.id === "active-retry" &&
          event.part.title === "Retry 1/32",
      ),
    ).toBe(true);
    const transcript = await readFile((await runtime.snapshot()).sessionFile, "utf8");
    expect(transcript).toContain("Recovered from throttling");
    expect(transcript).not.toContain("429 Too Many Requests");
  });

  it("shows the next retry time and lets Stop cancel the pending retry", async () => {
    const directory = await createTemporaryDirectory();
    const provider = await registerFixtureProvider(directory, (_requestIndex, response) => {
      response.writeHead(429, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "429 Too Many Requests" } }));
    });
    const { runtime, onEvent } = await createFixtureRuntime(directory);

    const prompt = runtime.prompt("Do the thing", "prompt", []);
    await vi.waitFor(() =>
      expect(
        onEvent.mock.calls.some(
          ([event]) =>
            event?.type === "part-updated" &&
            event.part?.id === "active-retry" &&
            event.part.title === "Retry 1/32" &&
            Boolean(event.part.detail) &&
            typeof event.part.retryAt === "number" &&
            Number.isFinite(event.part.retryAt),
        ),
      ).toBe(true),
    );
    await runtime.abort();
    await prompt;

    expect(provider.requestCount()).toBe(1);
    expect(
      onEvent.mock.calls.some(
        ([event]) => event?.type === "part-removed" && event.partId === "active-retry",
      ),
    ).toBe(true);
    expect((await runtime.snapshot()).streaming).toBe(false);
  });

  it("retries a well-formed empty response with backoff without persisting it", async () => {
    const directory = await createTemporaryDirectory();
    const provider = await registerFixtureProvider(directory, (requestIndex, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      if (requestIndex === 1) response.write(sseChunk({ role: "assistant" }, "stop"));
      else response.write(sseChunk({ role: "assistant", content: "Recovered" }, "stop"));
      response.end("data: [DONE]\n\n");
    });
    const { runtime, onEvent } = await createFixtureRuntime(directory);

    await runtime.prompt("Do the thing", "prompt", []);

    expect(provider.requestCount()).toBe(2);
    expect(
      onEvent.mock.calls.some(
        ([event]) =>
          event?.type === "part-updated" &&
          event.part?.id === "active-retry" &&
          event.part.detail?.includes("The provider returned an empty response"),
      ),
    ).toBe(true);
    const transcript = await readFile((await runtime.snapshot()).sessionFile, "utf8");
    expect(transcript).toContain("Recovered");
    expect(transcript).not.toContain("cake.turn-recovery");
  });

  it("obeys the Automatic retry setting", async () => {
    const directory = await createTemporaryDirectory();
    const provider = await registerFixtureProvider(directory, (_requestIndex, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(sseChunk({ role: "assistant" }, "stop"));
      response.end("data: [DONE]\n\n");
    });
    const { runtime } = await createFixtureRuntime(directory);
    await runtime.setPiSetting({ key: "retryEnabled", value: false });

    // prompt joins response recovery; its settled snapshot is the readiness boundary.
    await runtime.prompt("Do the thing", "prompt", []);
    expect((await runtime.snapshot()).streaming).toBe(false);

    expect(provider.requestCount()).toBe(1);
  });

  it("does not continue after a user-initiated stop", async () => {
    const directory = await createTemporaryDirectory();
    const provider = await registerFixtureProvider(directory, (_requestIndex, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(sseChunk({ role: "assistant", content: "Working…" }));
    });
    const { runtime, onEvent } = await createFixtureRuntime(directory);

    const prompt = runtime.prompt("Start work", "prompt", []);
    await vi.waitFor(() => expect(provider.requestCount()).toBe(1), { timeout: 2_000 });
    await runtime.abort();
    await prompt.catch(() => undefined);
    expect((await runtime.snapshot()).streaming).toBe(false);

    expect(provider.requestCount()).toBe(1);
    expect(
      onEvent.mock.calls.filter(
        ([event]) =>
          event?.type === "part-updated" && event.part?.id === TURN_RECOVERY_NOTICE_PART_ID,
      ),
    ).toEqual([]);
  });
});

describe("a request whose first response is empty", () => {
  const requester = "10000000-0000-4000-8000-000000000001";
  const answer = "The installer now keeps special characters, and its test passes.";
  const toUser = "The icon for your project is ready in the assets folder.";
  // Whitespace is output, so Cake's request retries let it through, as with hidden reasoning.
  const empty = " ";

  /** `respond` gives the text of each response; one that it holds back arrives when it resolves. */
  const setup = async (respond: (request: number, body: string) => string | Promise<string>) => {
    const cwd = await createTemporaryDirectory();
    vi.stubEnv("PI_CODING_AGENT_DIR", join(cwd, "agent"));
    const provider = await registerFixtureProvider(cwd, async (request, response, body) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(sseChunk({ role: "assistant", content: await respond(request, body) }));
      response.write(sseChunk({}, "stop"));
      response.end("data: [DONE]\n\n");
    });
    const settled: Settled[] = [];
    const messageId = crypto.randomUUID();
    return {
      provider,
      settled,
      messageId,
      cake: cakeLifetimes(cwd, crypto.randomUUID(), settled),
      request: encodeCrossSessionMessage("Fix the installer and tell me the result.", {
        version: 1,
        messageId,
        threadId: messageId,
        sequence: 1,
        expectsResponse: true,
        resultDelivery: "reply",
        sender: { sessionId: requester, title: "Project Chat", kind: "cake-chat" },
      }),
      /** What the requester gets for each time that its request settled. */
      replies: () =>
        settled
          .filter((event) => event.turnId === messageId)
          .map((event) => implicitTurnResultFor(event.result, requester)),
    };
  };
  const waitForRequest = (provider: FixtureProvider, count: number) =>
    Effect.promise(() => vi.waitFor(() => expect(provider.requestCount()).toBe(count)));

  it("settles once, with the recovered answer", async () => {
    const { cake, request, messageId, settled, replies, provider } = await setup((index) =>
      index === 1 ? empty : answer,
    );
    await cake((handle) =>
      Effect.gen(function* () {
        yield* handle.prompt(request);
        yield* settles(settled, messageId);
        yield* waitForRequest(provider, 2);
        // A later turn shows that the recovery run settled nothing more.
        yield* settles(settled, yield* handle.prompt("Thanks"));
      }),
    );
    expect(replies()).toEqual([answer]);
  });

  it("settles once without a result when the recovery is empty too", async () => {
    const { cake, request, messageId, settled, replies, provider } = await setup((index) =>
      index <= 2 ? empty : answer,
    );
    await cake((handle) =>
      Effect.gen(function* () {
        yield* handle.prompt(request);
        expect(yield* settles(settled, messageId)).toMatchObject({ outcome: "complete" });
        expect(provider.requestCount()).toBe(2);
        yield* settles(settled, yield* handle.prompt("Thanks"));
      }),
    );
    expect(replies()).toEqual([undefined]);
  });

  it("keeps the answer to a user who writes during the recovery from the requester", async () => {
    const recovery = Promise.withResolvers<string>();
    cleanupReleases.push(() => recovery.resolve(empty));
    const { cake, request, messageId, settled, replies, provider } = await setup((index) =>
      index === 1 ? empty : index === 2 ? recovery.promise : toUser,
    );
    await cake((handle) =>
      Effect.gen(function* () {
        yield* handle.prompt(request);
        yield* waitForRequest(provider, 2);
        expect(settled).toEqual([]);
        const fromUser = yield* handle.followUp("Give the project an icon.");
        recovery.resolve(empty);
        expect(yield* settles(settled, fromUser)).toMatchObject({ result: { text: toUser } });
        yield* settles(settled, messageId);
      }),
    );
    expect(replies()).toEqual([undefined]);
  });

  it("keeps the answer to a user who writes just before the recovery from the requester", async () => {
    const fromUser = "Give the project an icon.";
    const { cake, request, messageId, settled, replies } = await setup((index, body) =>
      index === 1 || !body.includes(fromUser) ? empty : toUser,
    );
    await cake((handle) =>
      Effect.gen(function* () {
        const sent = yield* handle.updates.pipe(
          Stream.filter(
            (update) =>
              update._tag === "Event" &&
              update.event.type === "streaming" &&
              !update.event.streaming,
          ),
          Stream.take(1),
          Stream.mapEffect(() => handle.prompt(fromUser)),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
          Effect.forkScoped({ startImmediately: true }),
        );
        yield* handle.prompt(request);
        const turnId = yield* Fiber.join(sent);
        expect(yield* settles(settled, turnId)).toMatchObject({ result: { text: toUser } });
        yield* settles(settled, messageId);
      }),
    );
    expect(replies()).toEqual([undefined]);
  });

  it("ends as stopped when the user stops the recovery", async () => {
    const recovery = Promise.withResolvers<string>();
    cleanupReleases.push(() => recovery.resolve(answer));
    const { cake, request, messageId, settled, replies, provider } = await setup((index) =>
      index === 1 ? empty : recovery.promise,
    );
    await cake((handle) =>
      Effect.gen(function* () {
        yield* handle.prompt(request);
        yield* waitForRequest(provider, 2);
        yield* handle.abort({ by: "user" });
        expect(yield* settles(settled, messageId)).toMatchObject({ outcome: "aborted" });
      }),
    );
    expect(replies()).toEqual([undefined]);
  });

  it("gives the answer after a restart during the recovery", async () => {
    const recovery = Promise.withResolvers<string>();
    cleanupReleases.push(() => recovery.resolve(empty));
    const { cake, request, messageId, settled, replies, provider } = await setup((index) =>
      index === 1 ? empty : index === 2 ? recovery.promise : answer,
    );
    await cake((handle) =>
      Effect.gen(function* () {
        yield* handle.prompt(request);
        yield* waitForRequest(provider, 2);
      }),
    );
    expect(settled).toEqual([]);
    await cake(() => settles(settled, messageId));
    expect(replies()).toEqual([answer]);
  });
});

describe("send-now handoff presentation", () => {
  const failures = (parts: readonly UiPart[]) =>
    parts.flatMap((part) =>
      part.kind === "notice" && part.title === "Model request failed" ? [part.detail] : [],
    );

  /** Starts a turn with an in-flight bash tool so send-now interrupts a real tool round. */
  async function runningTool(replacement: "answers" | "fails") {
    const directory = await createTemporaryDirectory();
    await registerFixtureProvider(directory, (index, response) => {
      if (index === 1) {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(
          sseChunk({
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call_sleep",
                type: "function",
                function: { name: "bash", arguments: JSON.stringify({ command: "sleep 30" }) },
              },
            ],
          }),
        );
        response.write(sseChunk({}, "tool_calls"));
        response.end("data: [DONE]\n\n");
        return;
      }
      if (replacement === "fails") {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "Invalid fixture request" } }));
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(sseChunk({ role: "assistant", content: "Replacement done." }));
      response.write(sseChunk({}, "stop"));
      response.end("data: [DONE]\n\n");
    });
    const { runtime, onEvent } = await createFixtureRuntime(directory);
    const active = runtime.prompt("Start work", "prompt", []).catch((error: unknown) => error);
    await vi.waitFor(
      async () =>
        expect(
          (await runtime.snapshot()).parts.some(
            (part) => part.kind === "tool" && part.state === "running",
          ),
        ).toBe(true),
      { timeout: 5_000 },
    );
    return { directory, runtime, onEvent, active };
  }

  async function sendNow(runtime: CakeSessionRuntime) {
    const replacement = runtime.prompt("Replacement", "follow-up", []).catch(() => undefined);
    let queuedId = "";
    await vi.waitFor(async () => {
      const queued = (await runtime.snapshot()).parts.find(
        (part) => part.kind === "text" && part.deliveryState === "queued",
      );
      expect(queued).toBeDefined();
      queuedId = queued!.id;
    });
    await runtime.sendQueuedMessageNow(queuedId);
    await replacement;
  }

  it("hides the aborted request a send-now replaced, live and after reopen", async () => {
    const { directory, runtime, onEvent, active } = await runningTool("answers");
    await sendNow(runtime);
    await active;

    const stored = SessionManager.open(runtime.sessionFile).getBranch();
    // Pi 1.6 records cancellation as an abort rather than a provider error.
    expect(stored).toContainEqual(
      expect.objectContaining({
        message: expect.objectContaining({ role: "assistant", stopReason: "aborted" }),
      }),
    );
    const parts = (await runtime.snapshot()).parts;
    expect(failures(parts)).toEqual([]);
    expect(parts.filter((part) => part.kind === "text").map((part) => part.text)).toEqual([
      "Start work",
      "Replacement",
      "Replacement done.",
    ]);
    expect(
      onEvent.mock.calls.some(
        ([event]) => event?.type === "part-updated" && event.part?.title === "Model request failed",
      ),
    ).toBe(false);

    await runtime.dispose();
    const reopened = await createCakeSessionRuntime({
      cwd: directory,
      agentDir: join(directory, "agent"),
      sessionDir: join(directory, "sessions"),
      sessionId: runtime.sessionId,
      requestUi: async () => undefined,
      onEvent: () => undefined,
    });
    runtimes.push(reopened);
    expect(failures((await reopened.snapshot()).parts)).toEqual([]);
  }, 15_000);

  it("freezes the accepted output instead of rendering cleanup errors after an explicit Stop", async () => {
    const { runtime, active } = await runningTool("answers");
    await runtime.abort({ by: "user" });
    await active;
    const stopped = await runtime.snapshot();
    expect(stopped.streaming).toBe(false);
    expect(stopped.parts).toContainEqual(
      expect.objectContaining({ kind: "text", text: "Start work" }),
    );
    expect(failures(stopped.parts)).toEqual([]);
  }, 15_000);

  it("still shows a genuine provider error from the replacement request", async () => {
    const { runtime, active } = await runningTool("fails");
    await sendNow(runtime);
    await active;
    const shown = failures((await runtime.snapshot()).parts);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toContain("Invalid fixture request");
  }, 15_000);
});
