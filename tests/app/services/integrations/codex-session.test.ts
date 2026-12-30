import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Option, Stream } from "effect";
import { expect, vi } from "vitest";
import type {
  IntegrationEvent,
  IntegrationInput,
  IntegrationSession,
  OpenSessionRequest,
} from "../../../../src/integration-sdk";
import codex from "../../../../src/services/integrations/builtin/codex/adapter";
import type { FakeCodexState } from "../../../fixtures/fake-codex";
import { codexAccount, installFakeCodex } from "../../../helpers/fakeCodex";
import { RuntimeRecoveryStorage } from "../../../../src/services/storage/RuntimeRecoveryStorage";
import {
  inBackend,
  openIntegrationSession,
  sessionId,
  temporaryRoot,
} from "../../helpers/integrationSession";

const configuration = {
  integration: "cake.codex",
  provider: "openai",
  modelId: "gpt-test",
  options: { effort: "high" },
  thinkingLevel: "off",
  fastMode: false,
} as const;
const open = openIntegrationSession({ configuration });
function setup(
  root: string,
  account: unknown = codexAccount,
  version = "0.180.0-alpha.5.1",
  state: Partial<FakeCodexState> = {},
) {
  const executable = join(root, "codex");
  const fake = installFakeCodex(executable, { account, version, ...state });
  const plugin = codex({ HOME: root, PATH: process.env.PATH, CAKE_CODEX_EXECUTABLE: executable });
  plugin.initialize?.({ dataDir: join(root, "data") });
  return { plugin, fake };
}
it.live(
  "a Cake backend reloads the stable rows, original PNG and usage from Codex, then resumes the same thread",
  () =>
    Effect.gen(function* () {
      const root = yield* temporaryRoot;
      const { plugin, fake } = setup(root);
      const live = yield* inBackend(
        Effect.gen(function* () {
          const session = yield* open;
          expect(yield* session.ask("Generate")).toMatchObject({
            outcome: "complete",
            answer: "Ready.",
          });
          expect(yield* session.ask("LIMIT")).toMatchObject({
            outcome: "complete",
            answer: "No image.",
          });
          return yield* session.handle.snapshot();
        }),
        root,
        plugin,
      );
      expect(live.parts).toContainEqual(
        expect.objectContaining({
          kind: "tool",
          name: "image_generation",
          state: "success",
          filePath: "/images/boat.png",
          outputContent: [{ type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }],
        }),
      );
      expect(live.parts).toContainEqual(
        expect.objectContaining({
          kind: "notice",
          tone: "error",
          title: expect.stringContaining("image generation limit"),
        }),
      );
      yield* inBackend(
        Effect.gen(function* () {
          const session = yield* open;
          const saved = yield* session.handle.snapshot();
          expect(saved.parts.map((p) => p.id)).toEqual(live.parts.map((p) => p.id));
          expect(saved.parts.find((p) => p.kind === "tool")).toEqual(
            live.parts.find((p) => p.kind === "tool"),
          );
          expect(yield* session.ask("Follow up")).toMatchObject({
            outcome: "complete",
            answer: "Ready.",
          });
        }),
        root,
        plugin,
      );
      const calls = fake.requests();
      expect(calls.filter((r) => r.method === "turn/start")).toHaveLength(3);
      expect(calls.filter((r) => r.method === "thread/start")).toHaveLength(1);
      expect(calls.find((r) => r.method === "thread/resume")?.params).toMatchObject({
        threadId: "thread-1",
      });
    }),
);

async function fixture(state: Partial<FakeCodexState> = {}) {
  const root = await mkdtemp(join(tmpdir(), "codex-session-"));
  const { fake, plugin } = setup(root, undefined, undefined, state);
  const events: IntegrationEvent[] = [];
  const sessions: IntegrationSession[] = [];
  const call = vi.fn(async () => ({
    content: [{ type: "text" as const, text: "Recorded." }],
    value: true,
  }));
  const host = {
    resources: async () => ({ instructions: "Test instructions" }),
    tools: [
      {
        name: "cake",
        description: "Cake",
        parameters: { type: "object" },
        call,
        execute: async () => false,
      },
    ],
  };
  let nativeRef = await plugin.create!({ sessionId: "test", workingDirectory: root });
  return {
    fake,
    events,
    plugin,
    call,
    async start(options: Partial<OpenSessionRequest> = {}) {
      const session = await plugin.open({
        nativeRef,
        sessionId: "test",
        integrationId: plugin.id,
        workingDirectory: root,
        model: configuration,
        host,
        emit: (event) => events.push(event),
        replaceNativeRef: async (next) => {
          nativeRef = next;
        },
        ...options,
      });
      sessions.push(session);
      return session;
    },
    async settled(turnId: string, outcome = "complete") {
      await expect
        .poll(() => events.filter((e) => e.type === "settled" && e.turnId === turnId))
        .toEqual([expect.objectContaining({ outcome })]);
    },
    async [Symbol.asyncDispose]() {
      for (const s of sessions) await s.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}
const prompt = (
  turnId: string,
  text: string,
  delivery: IntegrationInput["delivery"] = "prompt",
): IntegrationInput => ({ turnId, text, delivery });

it("projects native activity and dispatches only granted tools under the native row ID", async () => {
  await using f = await fixture();
  const s = await f.start();
  await s.submit({
    ...prompt("one", "hidden reminder\nTOOLS"),
    displayText: "TOOLS",
    attachments: [{ kind: "image", data: "AA==", name: "sample", mimeType: "image/png" }],
  });
  await f.settled("one");
  expect(f.call).toHaveBeenCalledWith(
    {
      command: "worktrees.reportReadiness",
      input: { readyToMerge: true, validationPassed: true, taskCompleted: true },
    },
    expect.objectContaining({ callId: "1-cake" }),
  );
  expect(f.fake.requests().find((r) => r.method === "thread/start")?.params).toMatchObject({
    sandbox: "danger-full-access",
    approvalPolicy: "never",
    developerInstructions: "Test instructions",
    dynamicTools: [expect.objectContaining({ name: "cake" })],
  });
  expect(f.fake.requests().find((r) => r.method === "turn/start")?.params).toMatchObject({
    model: "gpt-test",
    effort: "high",
    clientUserMessageId: "one",
    input: [
      { text: expect.stringContaining("hidden reminder") },
      { url: "data:image/png;base64,AA==" },
    ],
  });
  const snapshot = await s.snapshot();
  expect(snapshot.parts).toMatchObject([
    { kind: "attachment", data: "AA==" },
    { kind: "text", text: "TOOLS" },
    { kind: "reasoning", text: "Checking" },
    { name: "bash", output: "/project" },
    { name: "edit", filePath: "greeting.txt", diff: "+Hello" },
    { name: "cake", id: "1-cake", state: "success", output: "Recorded." },
    { name: "image_generation" },
    { text: "Ready." },
  ]);
  expect(snapshot.usage?.context).toEqual({ tokens: 450, contextWindow: 1000, percent: 45 });
  expect(f.events).toContainEqual({
    type: "part-updated",
    part: expect.objectContaining({ text: "Partial reply", status: "streaming" }),
  });
  expect(JSON.stringify(snapshot)).not.toContain("private");
  await s.close();
  const restarted = await f.start({
    host: { resources: async () => ({ instructions: "No grants" }) },
    readOnly: true,
  });
  expect((await restarted.snapshot()).usage).toEqual(snapshot.usage);
  await restarted.submit(prompt("two", "TOOLS"));
  await f.settled("two");
  expect(f.fake.requests().find((r) => r.method === "thread/resume")?.params.sandbox).toEqual(
    "read-only",
  );
  expect(f.call).toHaveBeenCalledTimes(1);
  expect(
    f.fake
      .log()
      .filter((e) => e.event === "answer")
      .at(-1)?.result.success,
  ).toBe(false);
});

it("gives a widget's builder only the tools and instructions that Cake passes, or refuses", async () => {
  await using f = await fixture();
  await using old = await fixture({ alwaysOwnTools: true });
  const builder = {
    host: {
      resources: async () => ({ instructions: "You build one widget." }),
      tools: [
        {
          name: "write",
          description: "Write",
          parameters: {},
          call: async () => ({ content: [], value: null }),
          execute: async () => null,
        },
      ],
    },
    onlyHostTools: true,
  };
  await (await f.start(builder)).submit(prompt("one", "Build this."));
  await f.settled("one");
  const start = f.fake.requests().find(({ method }) => method === "thread/start")?.params;
  expect(start).toMatchObject({
    isolatedDynamicTools: true,
    ephemeral: true,
    environments: [],
    baseInstructions: "You build one widget.",
    dynamicTools: [expect.objectContaining({ name: "write" })],
  });
  expect(start.dynamicTools).toHaveLength(1);
  expect(start.developerInstructions).not.toContain("You build one widget.");

  const session = await old.start(builder);
  await expect(
    (async () => {
      await session.submit(prompt("one", "Build this."));
      await old.settled("one", "failed");
      throw new Error(JSON.stringify(old.events.at(-1)));
    })(),
  ).rejects.toThrow(/can’t leave out its own tools/);
  expect(old.fake.requests().some(({ method }) => method === "turn/start")).toBe(false);
});

it("hydrates a stored image by native item identity and keeps ordinary failures visible", async () => {
  await using f = await fixture();
  const s = await f.start();
  await s.submit(prompt("i", "FILE_ID"));
  await f.settled("i");
  expect(f.fake.requests().find((r) => r.method === "thread/images/read")?.params).toEqual({
    threadId: "thread-1",
    turnId: "turn-1",
    itemId: "1-imageGeneration",
    index: 0,
  });
  expect((await s.snapshot()).parts).toMatchObject([
    { text: "FILE_ID" },
    {
      name: "image_generation",
      state: "success",
      outputContent: [{ type: "image", mimeType: "image/png" }],
    },
    { text: "Stored." },
  ]);
  await s.submit(prompt("no", "FAIL_IMAGE"));
  await f.settled("no");
  expect((await s.snapshot()).parts).toContainEqual(
    expect.objectContaining({ kind: "notice", title: "Codex couldn’t generate the image." }),
  );
});

it("queues follow-ups, steers only the running turn, pauses on Stop and compacts when idle", async () => {
  await using f = await fixture();
  const s = await f.start();
  await s.submit(prompt("a", "WAIT"));
  await s.submit(prompt("b", "WAIT", "follow-up"));
  await s.submit(prompt("c", "Go", "steer"));
  await f.settled("a");
  await f.settled("c");
  await expect
    .poll(() => f.fake.requests().filter((r) => r.method === "turn/start"))
    .toHaveLength(2);
  expect(f.fake.requests().find((r) => r.method === "turn/steer")?.params.expectedTurnId).toBe(
    "turn-1",
  );
  await s.submit(prompt("d", "Later", "follow-up"));
  await s.stop();
  await f.settled("b", "aborted");
  expect((await s.snapshot()).queuePaused).toBe(true);
  expect(await s.receipt?.("d")).toBe("pending");
  await s.queue?.pause?.(false);
  await f.settled("d");
  expect(await s.invoke?.("compactIfIdle", [])).toEqual({ status: "compacted" });
  expect((await s.snapshot()).parts).toContainEqual(
    expect.objectContaining({ kind: "compaction" }),
  );
});

const turnStarts = (f: Awaited<ReturnType<typeof fixture>>) =>
  f.fake.requests().filter((r) => r.method === "turn/start");
const interruptedTitle = "This Codex turn was interrupted.";
const typed = async (s: IntegrationSession) =>
  (await s.snapshot()).parts?.flatMap((part) =>
    part.kind === "text" && part.role === "user" ? [part.text] : [],
  );

it("continues an unfinished turn after a restart under its own ID, before the queue", async () => {
  await using f = await fixture();
  const s = await f.start();
  const running = prompt("a", "WAIT");
  const queued = [prompt("b", "Next", "follow-up"), prompt("c", "Last", "follow-up")];
  for (const input of [running, ...queued]) await s.submit(input);
  await s.close();
  expect(f.events.filter((e) => e.type === "settled")).toEqual([]);

  const restarted = await f.start();
  await restarted.recover?.([running, ...queued], false);
  await f.settled("c");
  expect(f.events.filter((e) => e.type === "settled")).toEqual([
    { type: "settled", turnId: "a", outcome: "complete", result: "Ready." },
    { type: "settled", turnId: "b", outcome: "complete", result: "Ready." },
    { type: "settled", turnId: "c", outcome: "complete", result: "Ready." },
  ]);
  const [first, continued, ...rest] = turnStarts(f).map((r) => r.params);
  expect(first.clientUserMessageId).toBe("a");
  expect(continued).toMatchObject({
    threadId: "thread-1",
    input: [{ text: expect.stringContaining("Continue from where you stopped") }],
  });
  expect(JSON.stringify(continued)).not.toContain("WAIT");
  expect(rest.map((params) => params.clientUserMessageId)).toEqual(["b", "c"]);
  // The request to go on is Cake's, now and when the thread is read again.
  const live = await restarted.snapshot();
  expect(await typed(restarted)).toEqual(["WAIT", "Next", "Last"]);
  expect(JSON.stringify(live.parts)).not.toContain(interruptedTitle);
  await restarted.close();
  const again = await f.start();
  expect((await again.snapshot()).parts).toEqual(live.parts);
});

it("continues for a message and its steering together, also when Cake restarts once more", async () => {
  await using f = await fixture();
  f.fake.change({ keepsWorking: true });
  const s = await f.start();
  const inputs = [prompt("a", "Work"), prompt("s", "Also this", "steer")];
  for (const input of inputs) await s.submit(input);
  await s.close();
  const second = await f.start();
  await second.recover?.(inputs, false);
  expect(await second.snapshot()).toMatchObject({ streaming: true, activeTurnIds: ["a", "s"] });
  const more = prompt("t", "And that", "steer");
  await second.submit(more);
  await second.close();
  expect(f.events.filter((e) => e.type === "settled")).toEqual([]);

  f.fake.change({});
  const third = await f.start();
  await third.recover?.([...inputs, more], false);
  for (const id of ["a", "s", "t"]) await f.settled(id);
  expect(turnStarts(f)).toHaveLength(3);
  expect(await typed(third)).toEqual(["Work", "Also this", "And that"]);
  // What finished in a continued turn is settled from the thread, without another one.
  await third.close();
  f.events.length = 0;
  const fourth = await f.start();
  await fourth.recover?.(inputs, false);
  expect(f.events.filter((e) => e.type === "settled")).toEqual(
    inputs.map(({ turnId }) => ({
      type: "settled",
      turnId,
      outcome: "complete",
      result: "Ready.",
    })),
  );
  expect(turnStarts(f)).toHaveLength(3);
});

it("settles turns that ended before the restart as they ended", async () => {
  await using f = await fixture();
  const s = await f.start();
  const inputs = [prompt("a", "Go"), prompt("b", "SILENT"), prompt("c", "BREAK")];
  for (const input of inputs) {
    await s.submit(input);
    await f.settled(input.turnId, input.turnId === "c" ? "failed" : "complete");
  }
  await s.close();
  f.events.length = 0;
  const restarted = await f.start();
  await restarted.recover?.(inputs, false);
  expect(f.events.filter((e) => e.type === "settled")).toEqual([
    { type: "settled", turnId: "a", outcome: "complete", result: "Ready." },
    { type: "settled", turnId: "b", outcome: "complete" },
    expect.objectContaining({ turnId: "c", outcome: "failed" }),
  ]);
  expect(turnStarts(f)).toHaveLength(3);
});

it("doesn't continue a turn that the user stopped or paused", async () => {
  await using f = await fixture();
  const s = await f.start();
  const inputs = [prompt("a", "WAIT"), prompt("b", "Later", "follow-up")];
  for (const input of inputs) await s.submit(input);
  await s.close();
  const paused = await f.start();
  await paused.recover?.(inputs, true);
  await f.settled("a", "aborted");
  expect(await paused.receipt?.("b")).toBe("pending");
  expect(await paused.snapshot()).toMatchObject({ streaming: false, queuePaused: true });
  await paused.close();

  // Cake closes before Codex answers the Stop, so the journal doesn't know about it.
  f.fake.change({ silentOn: "turn/interrupt" });
  const stopped = await f.start();
  const last = prompt("c", "WAIT");
  await stopped.submit(last);
  void stopped.stop?.();
  await expect
    .poll(() => f.fake.requests().filter((r) => r.method === "turn/interrupt"))
    .toHaveLength(1);
  await stopped.close();
  const restarted = await f.start();
  await restarted.recover?.([last], false);
  await f.settled("c", "aborted");
  expect(turnStarts(f)).toHaveLength(2);
});

it.each(["thread/resume", "turn/start"])(
  "stops a continuation that still waits for %s",
  async (silentOn) => {
    await using f = await fixture();
    const s = await f.start();
    const inputs = [prompt("a", "WAIT"), prompt("b", "Later", "follow-up")];
    for (const input of inputs) await s.submit(input);
    await s.close();
    f.fake.change({ silentOn });
    const before = f.fake.requests().filter((r) => r.method === silentOn).length;
    const restarted = await f.start();
    const recovering = restarted.recover?.(inputs, false);
    await expect
      .poll(() => f.fake.requests().filter((r) => r.method === silentOn))
      .toHaveLength(before + 1);
    f.fake.change({});
    await restarted.stop?.();
    await recovering;
    expect(f.events.filter((e) => e.type === "settled")).toEqual([
      { type: "settled", turnId: "a", outcome: "aborted" },
    ]);
    expect(await restarted.receipt?.("b")).toBe("pending");
    expect(await restarted.snapshot()).toMatchObject({ streaming: false, queuePaused: true });
    await restarted.queue?.pause?.(false);
    await f.settled("b");
  },
);

it("fails the turn and keeps the queue if the thread can't be resumed", async () => {
  await using f = await fixture();
  const s = await f.start();
  const inputs = [prompt("a", "WAIT"), prompt("b", "Later", "follow-up")];
  for (const input of inputs) await s.submit(input);
  await s.close();
  f.fake.change({ refuses: "thread/resume" });
  const restarted = await f.start();
  await restarted.recover?.(inputs, false);
  await f.settled("a", "failed");
  expect(f.events).toContainEqual(
    expect.objectContaining({ turnId: "a", message: "Codex refused thread/resume." }),
  );
  expect((await restarted.snapshot()).parts).toContainEqual(
    expect.objectContaining({
      title: "Codex couldn’t finish",
      detail: "Codex refused thread/resume.",
    }),
  );
  expect(await restarted.receipt?.("b")).toBe("pending");
  expect((await restarted.snapshot()).queuePaused).toBe(true);
  expect(turnStarts(f)).toHaveLength(1);
  await restarted.close();
  f.fake.change({ refuses: "thread/turns/list" });
  await expect(f.start()).rejects.toThrow("Codex refused thread/turns/list.");
});

it("neither repeats nor continues a message that the thread doesn't have", async () => {
  await using f = await fixture();
  const s = await f.start();
  const lost = prompt("a", "CRASH");
  await s.submit(lost);
  await f.settled("a", "failed");
  await s.close();
  f.events.length = 0;
  const restarted = await f.start();
  await restarted.recover?.([lost, prompt("b", "Later", "follow-up")], false);
  await f.settled("a", "failed");
  await f.settled("b");
  await restarted.submit(lost);
  expect(turnStarts(f).map((r) => r.params.clientUserMessageId)).toEqual(["a", "b"]);
  expect((await restarted.snapshot()).parts).toContainEqual(
    expect.objectContaining({
      kind: "notice",
      title: expect.stringContaining("wasn’t sent again"),
    }),
  );
});

it.live("a restarted Cake backend settles the accepted turn from its restart journal", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const { plugin, fake } = setup(root);
    const turnId = yield* inBackend(
      Effect.gen(function* () {
        const session = yield* open;
        yield* session.send("WAIT");
        const { inputs = [] } = (yield* (yield* RuntimeRecoveryStorage).get(sessionId)) ?? {};
        return inputs[0]?.turnId;
      }),
      root,
      plugin,
    );
    expect(turnId).toBeDefined();
    yield* inBackend(
      Effect.gen(function* () {
        const committed = yield* Deferred.make<void>();
        const session = yield* openIntegrationSession({
          configuration,
          onTurnSettled: () => Deferred.succeed(committed, undefined),
        });
        const listening = yield* Deferred.make<void>();
        const settled = yield* session.handle.lifecycle.pipe(
          Stream.tap(() => Deferred.succeed(listening, undefined)),
          Stream.filter((event) => event._tag === "TurnSettled"),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
          Effect.forkScoped,
        );
        yield* Deferred.await(listening);
        yield* session.replay;
        expect(yield* Fiber.join(settled)).toMatchObject({ turnId, outcome: "complete" });
        const journal = yield* RuntimeRecoveryStorage;
        // The lifecycle event precedes the journal write. The settlement hook follows it.
        yield* Deferred.await(committed);
        expect((yield* journal.get(sessionId))?.inputs).toEqual([]);
      }),
      root,
      plugin,
    );
    expect(fake.requests().filter((r) => r.method === "turn/start")).toHaveLength(2);
  }),
);

it("lists the account's models, efforts and sandbox; refuses invalid choices or unavailable programs", async () => {
  await using f = await fixture();
  const catalog = await f.plugin.models!.catalog();
  expect(catalog.defaults).toEqual({ provider: "openai", modelId: "gpt-test" });
  expect(catalog.models[0]?.options).toMatchObject([
    { id: "effort", choices: ["low", "high"] },
    { id: "sandbox", default: "danger-full-access" },
  ]);
  await expect(
    f.plugin.models!.validate!(
      { modelId: "gpt-test", options: { effort: "wrong" } },
      undefined,
      catalog,
    ),
  ).rejects.toThrow("effort");
  const root = await mkdtemp(join(tmpdir(), "codex-unavailable-"));
  try {
    await expect(
      codex({ CAKE_CODEX_EXECUTABLE: join(root, "none") }).models!.catalog(),
    ).rejects.toThrow("isn’t installed");
    await expect(setup(root, codexAccount, "0.179.0").plugin.models!.catalog()).rejects.toThrow(
      "0.180",
    );
    await expect(setup(root, { account: null }).plugin.models!.catalog()).rejects.toThrow(
      "signed out",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
