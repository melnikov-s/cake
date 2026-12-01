import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { AssistantEntry, createRegistry, Harness, UserEntry } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-durable-ai";
import { expect, type Page } from "@playwright/test";
import { join } from "node:path";
import { PiModelCompletionError } from "../../src/contracts/pi/model-data.ts";
import { MemorySummaryError } from "../../src/services/opt-memory/memory-work.ts";
import { createDurableChatMemory } from "../../src/services/pi-durable/durable-chat-memory.ts";
import { openRequestInspectorFixture } from "./request-inspector-fixture.ts";
import type { VisualCaptureScenario } from "./scenarios";

const MODEL = "anthropic/claude-haiku-4-5";
const LEGACY_TOPIC = "release checklist";
const SUMMARY = "user: kept the decisions, paths and open questions; talk: agreed next steps.";
const inputOf = (context: string) =>
  context.slice(context.indexOf("<input>\n") + 8, context.lastIndexOf("\n</input>"));
/** Same process as prepare: decides which summary requests the local provider keeps open. */
let holdSummary: ((body: string) => boolean) | undefined;

const topics = (index: number) =>
  index >= 8 && index < 24
    ? LEGACY_TOPIC
    : index >= 40 && index < 56
      ? "payments rollout"
      : ["worktree layout", "flaky e2e retries", "theme tokens", "session rail"][index % 4]!;

/** 96 originals long enough to need a model summary; ids match memory ids. */
const history = (count: number, offset = 0) =>
  Array.from({ length: count }, (_, at) => {
    const index = offset + at;
    const topic = topics(index);
    return index % 2 === 0
      ? `Original ${index}: about the ${topic}. ${"Please keep the decisions, file paths and open questions from this exchange so we can pick it up later. ".repeat(6)}`
      : `Reply ${index}: notes on the ${topic}. ${"I checked the relevant files, recorded the outcome and listed what still needs a decision from you. ".repeat(6)}`;
  });

async function appendHistory(root: Awaited<ReturnType<Harness["root"]>>, texts: string[]) {
  await root.commit(async (tx) => {
    for (const [index, text] of texts.entries()) {
      if (index % 2 === 0)
        await tx.appendEntry(UserEntry, root.id, {
          model: [{ role: "user", content: [{ type: "text", text }], timestamp: index }],
        });
      else
        await tx.appendEntry(AssistantEntry, root.id, {
          model: [
            {
              role: "assistant",
              content: [{ type: "text", text }],
              timestamp: index,
              api: "anthropic-messages",
              provider: "anthropic",
              model: "visual-fixture",
              stopReason: "stop",
              usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 0,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              },
            },
          ],
        });
    }
  }, BACKGROUND_CONTEXT);
}

/**
 * Build the chat's real memory tree offline, through the production memory code with a local
 * summarizer. Broken history mirrors the self-healing project: legacy excerpts from the 32k
 * cap bug without recorded messages, newer rejections with raw errors, an empty reply, one
 * strict-mode failure still pending, and a few originals not indexed yet.
 */
async function seedMemory(directory: string, broken: boolean) {
  const storage = await openNodeSqliteStorage(join(directory, "coordinator.sqlite"));
  const harness = await Harness.open(
    storage,
    { models: createModels(), registry: createRegistry() },
    BACKGROUND_CONTEXT,
  );
  const signal = new AbortController().signal;
  const at = Date.now() - 3 * 60 * 60_000;
  try {
    const root = await harness.root(BACKGROUND_CONTEXT);
    await appendHistory(root, history(92, 4));
    const summary = (input: { context: string; onModel?: (model: string) => void }) => {
      input.onModel?.(MODEL);
      const text = inputOf(input.context);
      // Leaves only: a merge input holds two child texts and inherits a child's excerpt.
      const leaf = (text.match(/(Original|Reply) \d+:/g) ?? []).length === 1;
      if (!leaf) return Promise.resolve(SUMMARY);
      if (broken && text.includes(LEGACY_TOPIC))
        // Recorded before Cake kept raw messages: category only.
        throw new MemorySummaryError({ reason: "invalid-request" });
      if (broken && /(Original|Reply) 6[4-9]:/.test(text))
        throw new PiModelCompletionError({
          category: "invalid-request",
          message:
            'Expected a string with a length at most 32000, got a string of 41,876 characters at ["instructions"]',
        });
      if (broken && /Original 76:/.test(text)) return Promise.resolve("");
      return Promise.resolve(SUMMARY);
    };
    // Built by a Cake from before the 32k fix: Fix all may rebuild its rejections.
    const memory = createDurableChatMemory(harness, root, storage, {
      budget: () => 4096,
      healGenerations: [],
      summarize: async (input) => summary(input),
      now: () => at,
    });
    await memory.synchronize(signal);
    if (!broken) return;
    await appendHistory(root, history(4, 96));
    const strict = createDurableChatMemory(harness, root, storage, {
      budget: () => 4096,
      strictSummaryFailures: true,
      healGenerations: [],
      now: () => Date.now() - 4 * 60_000,
      summarize: async (input) => {
        input.onModel?.(MODEL);
        if (/Original 98:/.test(inputOf(input.context)))
          throw new PiModelCompletionError({
            category: "transient",
            message:
              "503 upstream connect error or disconnect/reset before headers. reset reason: overflow",
          });
        return summary(input);
      },
    });
    await strict.synchronize(signal).catch(() => undefined);
    await appendHistory(root, history(6, 100));
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
    await storage.close(BACKGROUND_CONTEXT);
  }
}

async function openMemoryStatus(page: Page) {
  await page.getByRole("button", { name: "Browse context", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Context", exact: true });
  const status = dialog.getByRole("region", { name: "Memory status" });
  await expect(status).toBeVisible();
  return { dialog, status };
}

/** Builds the active memory view so the Memory section and its summary badges exist. */
async function compact(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Context", exact: true });
  await dialog.getByRole("button", { name: "Compact now", exact: true }).click();
  await expect(dialog.getByText("Compaction complete.", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  const memory = dialog.locator('[data-source-id="memory"]');
  await expect(memory.getByRole("region", { name: "Memory status" })).toBeVisible();
  return memory;
}

const settle = async (page: Page) => {
  await page.waitForFunction(() => document.fonts.status === "loaded");
  await page.mouse.move(1, 1);
};

export function createContextMemoryStatusScenarios(
  seedCakeChat: VisualCaptureScenario["seed"],
  openCakeChat: (page: Page) => Promise<void>,
): VisualCaptureScenario[] {
  const seed =
    (broken: boolean): VisualCaptureScenario["seed"] =>
    async (paths, theme) => {
      await seedCakeChat(paths, theme);
      await seedMemory(join(paths.cakeHome, "pi", "global-chat"), broken);
      return openRequestInspectorFixture(paths, {
        script: (body) =>
          body.includes("Compaction:") && holdSummary?.(body) ? "hold" : undefined,
      });
    };
  return [
    {
      name: "context-memory-healthy",
      description: "Context dialog memory status when every original is summarized",
      states: ["default"],
      seed: seed(false),
      async prepare(page) {
        holdSummary = undefined;
        await openCakeChat(page);
        await openMemoryStatus(page);
        const memory = await compact(page);
        const status = memory.getByRole("region", { name: "Memory status" });
        await expect(status).toContainText("Every original is summarized.");
        await status.scrollIntoViewIfNeeded();
        await settle(page);
      },
      region: (page) => page.locator('[data-slot="context-inspector"]'),
    },
    {
      name: "context-memory-status",
      description:
        "Context dialog memory status: failures with raw errors, live summarizing and Fix all",
      states: ["failed", "filtered", "node", "summarizing", "confirm", "running", "finished"],
      seed: seed(true),
      async prepare(page, state) {
        // Opening the chat resumes its interrupted memory pass; keep those calls in flight so
        // the failed, pending and unindexed ranges stay visible beside the live progress.
        holdSummary = ["failed", "filtered", "summarizing"].includes(state)
          ? () => true
          : undefined;
        await openCakeChat(page);
        const { dialog, status } = await openMemoryStatus(page);
        await expect(status).toContainText("broken summaries");
        if (state === "filtered") {
          await status.getByRole("button", { name: /^Failed/ }).click();
        }
        if (state === "node") {
          const memory = await compact(page);
          const node = memory.locator('[data-memory-state="degraded"]').first();
          await expect(node).toBeVisible();
          await node.scrollIntoViewIfNeeded();
          await settle(page);
          return;
        }
        if (state === "summarizing") {
          const live = status.getByRole("status", { name: "Summarizing now" });
          await expect(live).toContainText("started");
          await live.scrollIntoViewIfNeeded();
          await settle(page);
          return;
        }
        if (["confirm", "running", "finished"].includes(state)) {
          await status.getByRole("combobox", { name: "Summaries fixed at once" }).selectOption("6");
          await status.getByRole("button", { name: "Fix all", exact: true }).click();
          await expect(status).toContainText("model calls");
          if (state !== "confirm") {
            // Newest first: the newer rejections finish; the legacy block stays in flight.
            holdSummary =
              state === "running"
                ? (body) => /(Original|Reply) (1[6-9]|2\d|3[01]):/.test(body)
                : undefined;
            await status.getByRole("button", { name: "Start", exact: true }).click();
            if (state === "running")
              await expect(status.getByRole("status", { name: "Fixing summaries" })).toContainText(
                /[1-9]\d*fixed/,
              );
            else
              await expect(status.getByRole("status", { name: "Last fix" })).toContainText(
                "Fix finished",
                { timeout: 30_000 },
              );
          }
        }
        await status.scrollIntoViewIfNeeded();
        await settle(page);
      },
      region: (page) => page.locator('[data-slot="context-inspector"]'),
    },
  ];
}
