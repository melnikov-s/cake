import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, Harness, MemoryStorage, UserEntry } from "@earendil-works/pi-durable";
import { afterEach, expect, it, vi } from "vitest";
import {
  createDurableChatMemory,
  type DurableMemoryOptions,
} from "../../../../src/services/pi-durable/durable-chat-memory";
import { PiModelCompletionError } from "../../../../src/contracts/pi/model-data";
import type { CakeChatMemoryProgress } from "../../../../src/contracts/cake-chats/memory-status";
import { durableModels } from "../../../fixtures/durable-chat";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const signal = () => new AbortController().signal;
const inputText = (context: string) =>
  context.slice(context.indexOf("<input>\n") + 8, context.lastIndexOf("\n</input>"));
const RAW_ERROR = "400 Bad Request: system prompt exceeds the 32,000 character limit";

async function fixture(options: Partial<DurableMemoryOptions> = {}) {
  const storage = new MemoryStorage();
  const harness = await Harness.open(
    storage,
    {
      models: durableModels().models,
      registry: createRegistry(),
      settings: { contextRetentionMs: 0 },
    },
    BACKGROUND_CONTEXT,
  );
  cleanup.push(() => harness.close(BACKGROUND_CONTEXT));
  const root = await harness.root(BACKGROUND_CONTEXT);
  const summarize = vi.fn<DurableMemoryOptions["summarize"]>(async ({ context, onModel }) => {
    onModel?.("openai/gpt-5-mini");
    const marker = /RAW_([A-Z])/.exec(inputText(context))?.[1];
    return `${marker ? `summary-${marker}` : "merged-summary"}: ${"s".repeat(200)}`;
  });
  const memory = createDurableChatMemory(harness, root, storage, {
    budget: () => 4_000,
    summarize,
    now: () => 1_700_000_000_000,
    ...options,
  });
  const append = (text: string) =>
    root.commit(
      (tx) =>
        tx.appendEntry(UserEntry, root.id, {
          model: [{ role: "user", content: text, timestamp: 1 }],
        }),
      BACKGROUND_CONTEXT,
    );
  /** The same chat opened by a later Cake build, e.g. after a summary bug was fixed. */
  const reopen = (more: Partial<DurableMemoryOptions> = {}) =>
    createDurableChatMemory(harness, root, storage, {
      budget: () => 4_000,
      summarize,
      now: () => 1_700_000_000_000,
      ...more,
    });
  return { memory, summarize, append, reopen };
}

/** Fail only the summary of RAW_B, the way the old 32k-cap bug rejected requests. */
const failB = (f: Awaited<ReturnType<typeof fixture>>) => {
  const ok = f.summarize.getMockImplementation()!;
  f.summarize.mockImplementation(async (input) => {
    if (inputText(input.context).includes("RAW_B")) {
      input.onModel?.("openai/gpt-5-mini");
      throw new PiModelCompletionError({ message: RAW_ERROR, category: "invalid-request" });
    }
    return ok(input);
  });
};

it("reports a fully summarized history as healthy with no problem ranges", async () => {
  const f = await fixture();
  for (const marker of "ABCD") await f.append(`RAW_${marker} `.repeat(200));
  await f.memory.synchronize(signal());
  const status = await f.memory.status(signal());
  expect(status.originals).toEqual({ healthy: 4, degraded: 0, pending: 0, failed: 0 });
  expect(status.nodes.healthy).toEqual({ firstLevel: 4, merged: 3 });
  expect(status.failures).toEqual([]);
  expect(status.runs).toEqual([]);
  expect(status.uncovered).toMatchObject({ count: 0 });
  expect(status.statusOf(1, 1)).toEqual({ state: "healthy" });
});

it("keeps the raw error, model, attempts and time of an excerpt-only summary", async () => {
  const f = await fixture();
  failB(f);
  for (const marker of "ABCD") await f.append(`RAW_${marker} `.repeat(200));
  await f.memory.synchronize(signal());
  const status = await f.memory.status(signal());
  expect(status.originals).toEqual({ healthy: 3, degraded: 1, pending: 0, failed: 0 });
  // Its two ancestors are excerpts only because of B: dependents, not separate failures.
  expect(status.nodes.degraded).toEqual({ firstLevel: 1, merged: 0, dependent: 2, fixable: 0 });
  expect(status.failures).toEqual([{ reason: "invalid-request", count: 1 }]);
  expect(status.runs).toEqual([
    expect.objectContaining({
      state: "degraded",
      reason: "invalid-request",
      error: RAW_ERROR,
      model: "openai/gpt-5-mini",
      attempts: expect.any(Number),
      at: 1_700_000_000_000,
      // Failed under the current Cake: no Fix all for it.
      retry: "never",
      id: 1,
      n: 1,
      nodes: 1,
      originals: 1,
    }),
  ]);
  expect(status.statusOf(1, 1)).toMatchObject({ state: "degraded", error: RAW_ERROR });
  expect(status.statusOf(0, 4)).toMatchObject({
    state: "degraded",
    reason: "degraded-source",
    retry: "with-sources",
  });
});

it("marks an excerpt Fix all can rebuild once Cake fixed the bug behind it", async () => {
  const f = await fixture({ healGenerations: [] });
  failB(f);
  for (const marker of "ABCD") await f.append(`RAW_${marker} `.repeat(200));
  await f.memory.synchronize(signal());
  const status = await f.reopen().status(signal());
  expect(status.nodes.degraded).toEqual({ firstLevel: 1, merged: 0, dependent: 2, fixable: 1 });
  expect(status.runs).toEqual([expect.objectContaining({ id: 1, retry: "fix-all" })]);
  expect(status.statusOf(1, 1)).toMatchObject({ retry: "fix-all" });
});

it("records a strict-mode failure as failed on the pending job, with its raw error", async () => {
  const f = await fixture({ strictSummaryFailures: true });
  failB(f);
  for (const marker of "AB") await f.append(`RAW_${marker} `.repeat(200));
  await expect(f.memory.synchronize(signal())).rejects.toMatchObject({ reason: "invalid-request" });
  const status = await f.memory.status(signal());
  expect(status.originals).toMatchObject({ failed: 1 });
  expect(status.nodes.failed.firstLevel).toBe(1);
  expect(status.failures).toEqual([{ reason: "invalid-request", count: 1 }]);
  expect(status.runs).toContainEqual(
    expect.objectContaining({ state: "failed", error: RAW_ERROR, id: 1, n: 1 }),
  );
});

it("counts originals the index has not reached as uncovered, with their entry range", async () => {
  const f = await fixture();
  await f.append("RAW_A ".repeat(200));
  await f.memory.synchronize(signal());
  const first = await f.append("RAW_B ".repeat(200));
  const last = await f.append("RAW_C ".repeat(200));
  const status = await f.memory.status(signal());
  expect(status.originals.healthy).toBe(1);
  expect(status.uncovered).toEqual({
    count: 2,
    capped: false,
    fromEntryId: first.id,
    throughEntryId: last.id,
  });
});

it("reports what is summarizing now, with model and start time, and clears it when done", async () => {
  const progress: (CakeChatMemoryProgress | undefined)[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const f = await fixture({ onProgress: (value) => progress.push(value) });
  const ok = f.summarize.getMockImplementation()!;
  f.summarize.mockImplementation(async (input) => {
    if (inputText(input.context).includes("RAW_A")) {
      input.onModel?.("openai/gpt-5-mini");
      await gate;
    }
    return ok(input);
  });
  for (const marker of "AB") await f.append(`RAW_${marker} `.repeat(200));
  const pass = f.memory.synchronize(signal());
  await vi.waitFor(() =>
    expect(progress.at(-1)?.active).toContainEqual(
      expect.objectContaining({
        id: 0,
        n: 1,
        model: "openai/gpt-5-mini",
        startedAt: 1_700_000_000_000,
      }),
    ),
  );
  release();
  await pass;
  expect(progress.at(-1)).toBeUndefined();
});
