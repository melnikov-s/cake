import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createRegistry,
  defineEntry,
  Harness,
  UserEntry,
  type Storage,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import {
  createDurableChatMemory,
  type DurableMemoryOptions,
} from "../../../../src/services/pi-durable/durable-chat-memory";
import { createDurableMemoryHeal } from "../../../../src/services/pi-durable/durable-memory-heal";
import { MemoryNode } from "../../../../src/services/opt-memory/memory-tree";
import { MemorySummaryError } from "../../../../src/services/opt-memory/memory-work";
import { PiModelCompletionError } from "../../../../src/contracts/pi/model-data";
import { durableModels } from "../../../fixtures/durable-chat";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});
const signal = () => new AbortController().signal;
const SavedNode = defineEntry<MemoryNode>("cake.chat-memory-node/v1");
/** Which tree node a summary request rebuilds: "compress message i" or "merge lines i+n". */
const identify = (context: string) => {
  const leaf = /compress message (\d+)/.exec(context);
  const parent = /merge lines (\d+)\+(\d+)/.exec(context);
  return leaf
    ? { id: Number(leaf[1]), n: 1 }
    : { id: Number(parent![1]), n: 2 * Number(parent![2]) };
};
const summary = (context: string) => {
  const { id, n } = identify(context);
  return `healed-${id}+${n}: ${"s".repeat(300)}`;
};
const cakeBug = async (): Promise<string> => {
  throw new MemorySummaryError({ reason: "configuration" });
};

async function sqlite() {
  const directory = await mkdtemp(join(tmpdir(), "cake-memory-heal-"));
  cleanup.unshift(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "heal.sqlite");
  return () => openNodeSqliteStorage(path);
}

/** One chat's memory and its "Fix all" run. `before: true` is Cake before the fix: an empty
 * heal table, so failures are recorded as generation 0, exactly like real pre-fix nodes. */
async function open(
  storage: Storage,
  summarize: DurableMemoryOptions["summarize"],
  options: { before?: boolean; onFailure?: DurableMemoryOptions["onFailure"] } = {},
) {
  const harness = await Harness.open(
    storage,
    { models: durableModels().models, registry: createRegistry(), settings: {} },
    BACKGROUND_CONTEXT,
  );
  const root = await harness.root(BACKGROUND_CONTEXT);
  const memory = createDurableChatMemory(harness, root, storage, {
    summarize,
    budget: () => 4_000,
    ...(options.before ? { healGenerations: [] } : null),
    ...(options.onFailure ? { onFailure: options.onFailure } : null),
  });
  let idle = true;
  const closing = new AbortController();
  const heal = createDurableMemoryHeal({
    harness,
    root,
    memory,
    exclusive: (run) => run(),
    idle: async () => idle,
    closing: closing.signal,
    now: () => 0,
    onChanged: () => undefined,
    onReport: (error) => {
      throw error;
    },
  });
  const close = async () => {
    closing.abort();
    await heal.close();
    await harness.close(BACKGROUND_CONTEXT);
  };
  cleanup.push(close);
  return {
    harness,
    root,
    memory,
    heal,
    close,
    setIdle(value: boolean) {
      idle = value;
    },
    append: (text: string) =>
      root.commit(
        (tx) =>
          tx.appendEntry(UserEntry, root.id, {
            model: [{ role: "user", content: text, timestamp: 1 }],
          }),
        BACKGROUND_CONTEXT,
      ),
    async nodes() {
      const nodes = [];
      let cursor;
      do {
        const page = await root.entries({ order: "ascending" }, 64, cursor, BACKGROUND_CONTEXT);
        nodes.push(
          ...page.items
            .filter((entry) => entry.kind === SavedNode.kind)
            .map((entry) => Schema.decodeUnknownSync(MemoryNode)(entry.data)),
        );
        cursor = page.next;
      } while (cursor !== undefined);
      return nodes;
    },
    settled: () =>
      vi.waitFor(() => expect(["done", "stopped", "cancelled"]).toContain(heal.progress().state), {
        timeout: 5_000,
      }),
  };
}

/** Eight originals indexed by pre-fix Cake: every first-level summary failed with a Cake
 * bug and every merged summary above them is degraded only because of them. */
async function brokenChat(storage: Storage) {
  const f = await open(storage, cakeBug, { before: true });
  for (let i = 0; i < 8; i += 1) await f.append(`ORIGINAL_${i} `.repeat(100));
  await f.memory.synchronize(signal());
  const nodes = await f.nodes();
  expect(nodes.filter((node) => node.degraded?.reason === "configuration")).toHaveLength(8);
  expect(nodes.filter((node) => node.degraded?.reason === "degraded-source")).toHaveLength(7);
  await f.close();
  cleanup.splice(cleanup.indexOf(f.close), 1);
}

it("rebuilds Cake-caused failures newest first, children before parents, with exactly the previewed calls", async () => {
  const reopen = await sqlite();
  await brokenChat(await reopen());
  const storage = await reopen();
  const requests: Array<{ id: number; n: number }> = [];
  const f = await open(storage, async ({ context }) => {
    requests.push(identify(context));
    return summary(context);
  });
  const preview = await f.heal.request({ action: "preview" });
  expect(preview.preview).toEqual({ broken: 8, estimatedCalls: 15 });
  expect(requests).toHaveLength(0);

  expect((await f.heal.request({ action: "start", concurrency: 1 })).progress).toMatchObject({
    remaining: 15,
    concurrency: 1,
  });
  await f.settled();
  expect(f.heal.progress()).toMatchObject({
    state: "done",
    done: 15,
    failed: 0,
    remaining: 0,
    running: 0,
    calls: 15,
  });
  expect(requests).toHaveLength(15);
  // Newest history first: first-level summaries from the latest original backwards.
  expect(requests.slice(0, 8)).toEqual([7, 6, 5, 4, 3, 2, 1, 0].map((id) => ({ id, n: 1 })));
  // Each merged summary is rebuilt only after both of its halves.
  for (const [index, request] of requests.entries()) {
    if (request.n === 1) continue;
    const half = request.n / 2;
    const before = requests.slice(0, index);
    expect(before).toContainEqual({ id: request.id, n: half });
    expect(before).toContainEqual({ id: request.id + half, n: half });
  }
  expect((await f.heal.request({ action: "preview" })).preview).toEqual({
    broken: 0,
    estimatedCalls: 0,
  });
  const view = await f.memory.synchronize(signal());
  expect(view.text).toContain("healed-");
  expect(view.text).not.toContain("Memory degraded");
});

it("resumes after a restart without repeating finished rebuilds", async () => {
  const reopen = await sqlite();
  await brokenChat(await reopen());
  const first: Array<{ id: number; n: number }> = [];
  const hung = Promise.withResolvers<string>();
  let f = await open(await reopen(), async ({ context, signal: call }) => {
    first.push(identify(context));
    if (first.length <= 3) return summary(context);
    call.addEventListener("abort", () => hung.reject(call.reason), { once: true });
    return hung.promise;
  });
  await f.heal.request({ action: "start", concurrency: 1 });
  await vi.waitFor(() => expect(f.heal.progress().done).toBe(3));
  // Quit mid-pass: three paid rebuilds are persisted but not yet attached to the tree.
  await f.close();
  cleanup.splice(cleanup.indexOf(f.close), 1);

  const second: Array<{ id: number; n: number }> = [];
  f = await open(await reopen(), async ({ context }) => {
    second.push(identify(context));
    return summary(context);
  });
  // Nothing restarts on its own.
  expect(f.heal.progress().state).toBe("idle");
  await f.heal.request({ action: "start" });
  await f.settled();
  expect(f.heal.progress()).toMatchObject({ state: "done", failed: 0 });
  for (const done of first.slice(0, 3)) expect(second).not.toContainEqual(done);
  expect(second).toHaveLength(12);
  expect((await f.heal.request({ action: "preview" })).preview).toEqual({
    broken: 0,
    estimatedCalls: 0,
  });
});

it("gives way to the chat mid-rebuild and continues once it is idle", async () => {
  const reopen = await sqlite();
  await brokenChat(await reopen());
  const storage = await reopen();
  const requests: Array<{ id: number; n: number }> = [];
  const held = Promise.withResolvers<void>();
  const aborted = vi.fn();
  const f = await open(storage, async ({ context, signal: call }) => {
    requests.push(identify(context));
    if (requests.length === 2) {
      call.addEventListener("abort", aborted, { once: true });
      held.resolve();
      await new Promise((_, reject) =>
        call.addEventListener("abort", () => reject(call.reason), { once: true }),
      );
    }
    return summary(context);
  });
  await f.heal.request({ action: "start", concurrency: 1 });
  await held.promise;
  // A chat turn starts: the in-flight rebuild is cancelled and nothing new is requested.
  f.setIdle(false);
  f.heal.pause();
  await vi.waitFor(() => expect(f.heal.progress().state).toBe("waiting"));
  expect(aborted).toHaveBeenCalledOnce();
  const during = requests.length;
  f.heal.resume();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(requests).toHaveLength(during);
  expect(f.heal.progress()).toMatchObject({ state: "waiting", done: 1, running: 0 });
  // The turn ends.
  f.setIdle(true);
  f.heal.resume();
  await f.settled();
  expect(f.heal.progress()).toMatchObject({ state: "done", done: 15, failed: 0 });
  // Only the cancelled rebuild was requested twice.
  expect(requests).toHaveLength(16);
});

it("cancels on request and keeps finished rebuilds", async () => {
  const reopen = await sqlite();
  await brokenChat(await reopen());
  const storage = await reopen();
  let calls = 0;
  const f = await open(storage, async ({ context, signal: call }) => {
    calls += 1;
    if (calls <= 2) return summary(context);
    return new Promise<string>((_, reject) =>
      call.addEventListener("abort", () => reject(call.reason), { once: true }),
    );
  });
  await f.heal.request({ action: "start", concurrency: 1 });
  await vi.waitFor(() => expect(f.heal.progress().done).toBe(2));
  expect((await f.heal.request({ action: "cancel" })).progress).toMatchObject({
    state: "cancelled",
    done: 2,
    running: 0,
  });
  const after = calls;
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(calls).toBe(after);
  expect((await f.heal.request({ action: "preview" })).preview).toEqual({
    broken: 6,
    estimatedCalls: 13,
  });
});

it("stops without marking anything when the summary model is unusable", async () => {
  const reopen = await sqlite();
  await brokenChat(await reopen());
  const storage = await reopen();
  const summarize = vi.fn<DurableMemoryOptions["summarize"]>(cakeBug);
  const f = await open(storage, summarize);
  await f.heal.request({ action: "start", concurrency: 1 });
  await f.settled();
  expect(f.heal.progress()).toMatchObject({
    state: "stopped",
    stoppedReason: "configuration",
    done: 0,
    failed: 0,
  });
  // The local circuit stops the pass after the first refusal.
  expect(summarize).toHaveBeenCalledOnce();
  expect((await f.heal.request({ action: "preview" })).preview).toEqual({
    broken: 8,
    estimatedCalls: 15,
  });
});

it("records a genuine model failure once and never retries it, nor the parents above it", async () => {
  const reopen = await sqlite();
  await brokenChat(await reopen());
  const storage = await reopen();
  const requests: Array<{ id: number; n: number }> = [];
  const f = await open(storage, async ({ context }) => {
    const request = identify(context);
    requests.push(request);
    if (request.id === 7 && request.n === 1)
      throw new PiModelCompletionError({
        message: "reply exceeded max tokens",
        category: "output-limit",
      });
    return summary(context);
  });
  await f.heal.request({ action: "start", concurrency: 1 });
  await f.settled();
  // Leaf 7 failed; its parents 6+2, 4+4 and 0+8 cannot merge, the other eleven heal.
  expect(f.heal.progress()).toMatchObject({ state: "done", done: 11, failed: 1 });
  expect(requests).toHaveLength(12);
  const failed = (await f.nodes()).filter(
    (node) => node.id === 7 && node.n === 1 && node.degraded?.reason === "output-limit",
  );
  expect(failed).toHaveLength(1);
  expect(failed[0]!.degraded).toMatchObject({ healGeneration: 1 });
  expect((await f.heal.request({ action: "preview" })).preview).toEqual({
    broken: 0,
    estimatedCalls: 0,
  });
  await f.heal.request({ action: "start" });
  await f.settled();
  expect(requests).toHaveLength(12);
});

it("logs exactly one line per failed summary and keeps the raw-error excerpt on the node", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const storage = await (await sqlite())();
  const f = await open(storage, async ({ onModel }) => {
    onModel?.("fixture/summary-model");
    throw new PiModelCompletionError({
      message: `400 Bad Request\n{"error":"instructions exceed 32000 characters"}${"x".repeat(2_000)}`,
      category: "invalid-request",
    });
  });
  const first = await f.append("ORIGINAL_0 ".repeat(100));
  const second = await f.append("ORIGINAL_1 ".repeat(100));
  await f.memory.synchronize(signal());
  // Two first-level failures; the merged line above them needs no call and logs nothing.
  const lines = warn.mock.calls.filter(
    ([message]) => message === "Cake Chat memory summary failed",
  );
  expect(lines).toHaveLength(2);
  expect(warn).toHaveBeenCalledTimes(2);
  const logged = lines.map(([, failure]) => failure as Record<string, unknown>);
  expect(logged).toContainEqual(
    expect.objectContaining({
      id: 0,
      n: 1,
      fromEntryId: first.id,
      throughEntryId: first.id,
      reason: "invalid-request",
      model: "fixture/summary-model",
      attempts: 1,
      requestBytes: expect.any(Number),
      error: expect.stringMatching(/^400 Bad Request \{"error":"instructions exceed 32000/),
    }),
  );
  expect(logged).toContainEqual(expect.objectContaining({ id: 1, fromEntryId: second.id }));
  for (const failure of logged) {
    expect(failure.requestBytes).toBeGreaterThan(400);
    expect(String(failure.error).length).toBeLessThanOrEqual(500);
    expect(String(failure.error)).not.toMatch(/\n/);
  }
  const stored = (await f.nodes()).find((node) => node.id === 0 && node.n === 1)!;
  expect(stored.degraded).toMatchObject({
    reason: "invalid-request",
    error: logged.find((failure) => failure.id === 0)!.error,
    healGeneration: 1,
  });
});
