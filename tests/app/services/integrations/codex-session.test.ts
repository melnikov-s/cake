import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect, vi } from "vitest";
import type {
  IntegrationEvent,
  IntegrationInput,
  IntegrationSession,
  OpenSessionRequest,
} from "../../../../src/integration-sdk";
import codex from "../../../../src/services/integrations/builtin/codex/adapter";
import { codexAccount, installFakeCodex } from "../../../helpers/fakeCodex";
import { inBackend, openIntegrationSession, temporaryRoot } from "../../helpers/integrationSession";

const configuration = {
  integration: "cake.codex",
  provider: "openai",
  modelId: "gpt-test",
  options: { effort: "high" },
  thinkingLevel: "off",
  fastMode: false,
} as const;
const open = openIntegrationSession({ configuration });
function setup(root: string, account: unknown = codexAccount, version = "0.180.0-alpha.5.1") {
  const executable = join(root, "codex");
  const fake = installFakeCodex(executable, { account, version });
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

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "codex-session-"));
  const { fake, plugin } = setup(root);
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

it("doesn't repeat an uncertain send on crash or a running turn on restart, but delivers an unsent queued message", async () => {
  await using f = await fixture();
  const s = await f.start();
  await s.submit(prompt("a", "CRASH"));
  await f.settled("a", "failed");
  const running = prompt("b", "WAIT");
  await s.submit(running);
  const queued = prompt("c", "Later", "follow-up");
  await s.submit(queued);
  await s.close();
  const restarted = await f.start();
  await restarted.recover?.([running, queued], false);
  await f.settled("b", "failed");
  await f.settled("c");
  await restarted.submit(prompt("a", "CRASH"));
  expect(
    f.fake
      .requests()
      .filter((r) => r.method === "turn/start")
      .map((r) => r.params.clientUserMessageId),
  ).toEqual(["a", "b", "c"]);
  expect((await restarted.snapshot()).parts).toContainEqual(
    expect.objectContaining({
      kind: "notice",
      title: expect.stringContaining("wasn’t sent again"),
    }),
  );
});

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
