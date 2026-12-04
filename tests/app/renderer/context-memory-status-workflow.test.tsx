/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { StoreProvider } from "r-state-tree/react";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { CakeChatContextStatus } from "../../../src/contracts/cake-chats/context-policy";
import type { CakeChatMemoryStatus } from "../../../src/contracts/cake-chats/memory-status";
import type { CakeChatMemoryHealProgress } from "../../../src/contracts/cake-chats/memory-heal";
import type { Client } from "../../../src/renderer/client/Client";
import { Chat } from "../../../src/renderer/components/chat";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import {
  applyConversationSnapshot,
  applyConversationUpdate,
} from "../../../src/renderer/reducers/ConversationReducer";
import { toJsonValue } from "../../../src/utils/to-json-value";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { renderTranscriptContent as render } from "./render-transcript-content";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { memoryStatus, routeMemoryStatus } from "./fixtures/memory-status-fixtures";

const now = Date.now();
const RAW_ERROR = "400 Bad Request: system prompt exceeds the 32,000 character limit";
const context: CakeChatContextStatus = {
  systemTokens: 5_000,
  memoryTokens: 10_000,
  messageTokens: 12_000,
  totalTokens: 27_000,
  configuredLimitTokens: 300_000,
  modelLimitTokens: 400_000,
  limitTokens: 300_000,
};
const outline = {
  sources: [
    {
      id: "memory",
      title: "Memory",
      children: [
        {
          id: "summary-broken",
          title: "[originals=40..41] user: deploy notes",
          kind: "summary",
          summaryDepth: 2,
          detail: { memoryId: 2, memoryCount: 2 },
        },
        {
          id: "summary-ok",
          title: "[originals=42..42] user: ok",
          kind: "summary",
          summaryDepth: 1,
          detail: { memoryId: 4, memoryCount: 1 },
        },
      ],
    },
  ],
};
const brokenStatus = memoryStatus({
  originals: { healthy: 3, degraded: 2, pending: 1, failed: 1, uncovered: 4 },
  nodes: {
    healthy: { firstLevel: 3, merged: 1 },
    degraded: { firstLevel: 2, merged: 0, dependent: 1, fixable: 2 },
    pending: { firstLevel: 1, merged: 0 },
    failed: { firstLevel: 1, merged: 0 },
  },
  failures: [
    { reason: "invalid-request", count: 2 },
    { reason: "transient", count: 1 },
  ],
  runs: [
    {
      state: "degraded",
      reason: "invalid-request",
      error: RAW_ERROR,
      model: "openai/gpt-5-mini",
      attempts: 1,
      at: now - 120_000,
      retry: "fix-all",
      id: 2,
      n: 1,
      nodes: 2,
      originals: 2,
      fromEntryId: 40,
      throughEntryId: 41,
    },
    {
      state: "failed",
      reason: "transient",
      error: "503 upstream overloaded",
      model: "openai/gpt-5-mini",
      attempts: 3,
      at: now - 5_000,
      retry: "next-pass",
      id: 5,
      n: 1,
      nodes: 1,
      originals: 1,
      fromEntryId: 43,
      throughEntryId: 43,
    },
    { state: "pending", retry: "next-pass", id: 6, n: 1, nodes: 1, originals: 1 },
    {
      state: "uncovered",
      retry: "next-pass",
      nodes: 0,
      originals: 4,
      fromEntryId: 50,
      throughEntryId: 53,
    },
  ],
  head: {
    "2+2": {
      state: "degraded",
      reason: "degraded-source",
      retry: "with-sources",
    },
    "4+1": { state: "healthy" },
  },
});

const heal = (overrides: Partial<CakeChatMemoryHealProgress>): CakeChatMemoryHealProgress => ({
  state: "running",
  concurrency: 4,
  running: 0,
  done: 0,
  failed: 0,
  remaining: 0,
  calls: 0,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  costUsd: 0,
  ...overrides,
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function fixture(
  status: CakeChatMemoryStatus,
  initial: CakeChatContextStatus = context,
  parts: UiPart[] = [],
) {
  let current = status;
  const inspect = vi.fn<Client["sessionChats"]["inspect"]>(async () => outline);
  const memoryHeal = vi.fn<Client["sessionChats"]["memoryHeal"]>(async ({ request }) =>
    request.action === "preview"
      ? { preview: { broken: 2, estimatedCalls: 3 }, progress: heal({ state: "idle" }) }
      : { progress: heal({ state: request.action === "start" ? "running" : "cancelled" }) },
  );
  const f = createRendererStoreFixture({
    client: {
      sessionChats: { inspect: routeMemoryStatus(inspect, () => current), memoryHeal },
    },
  });
  f.root.settingsStore.applyApplicationState(0, defaultApplicationState());
  const owner = f.root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID);
  f.root.cakeChatCollectionStore.pendingSessions.markMaterialized(CAKE_CHAT_SESSION_ID);
  const usage = (value: CakeChatContextStatus) => ({
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
    cakeChatContext: value,
  });
  const publish = (value: CakeChatContextStatus) =>
    act(() =>
      applyConversationSnapshot(owner.model, {
        sessionId: CAKE_CHAT_SESSION_ID,
        sessionFile: "/chat.sqlite",
        parts: parts.map(toJsonValue),
        models: [],
        thinkingLevel: "off",
        availableThinkingLevels: ["off"],
        streaming: false,
        diagnostics: [],
        commands: [],
        compatibility: { resources: [], diagnostics: [] },
        extensionUi: { statuses: [] },
        tree: [],
        usage: usage(value),
      }),
    );
  publish(initial);
  const view = render(
    <StoreProvider store={f.root}>
      <Chat
        store={owner.conversationSessionStore.chatStore}
        compact
        embedded
        composerFocusEnabled={false}
      />
    </StoreProvider>,
  );
  return {
    memoryHeal,
    publish,
    publishUsage: (value: CakeChatContextStatus) =>
      act(() =>
        applyConversationUpdate(owner.model, {
          _tag: "Event",
          revision: 1,
          event: {
            _tag: "UsageUpdated",
            sessionId: CAKE_CHAT_SESSION_ID,
            usage: toJsonValue(usage(value)),
          },
        }),
      ),
    setStatus: (next: CakeChatMemoryStatus) => (current = next),
    [Symbol.dispose]() {
      view.unmount();
      f[Symbol.dispose]();
    },
  };
}

const openDialog = async () => {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Browse context" }));
  return { user, section: await screen.findByRole("region", { name: "Memory status" }) };
};

it("says plainly when every original is summarized", async () => {
  using _ = fixture(
    memoryStatus({
      originals: { healthy: 7, degraded: 0, pending: 0, failed: 0, uncovered: 0 },
      nodes: { ...memoryStatus().nodes, healthy: { firstLevel: 7, merged: 6 } },
      head: { "2+2": { state: "healthy" }, "4+1": { state: "healthy" } },
    }),
  );
  const { section } = await openDialog();
  expect(within(section).getByText("Every original is summarized.")).toBeTruthy();
  expect(within(section).queryByRole("button", { name: "Fix all" })).toBeNull();
  const node = await screen.findByRole("button", { name: "[originals=40..41] user: deploy notes" });
  expect(node.textContent).toContain("Depth 2");
  expect(node.textContent).toContain("Summarized");
});

it("shows coverage, states, causes and every problem range with its raw error and retry plan", async () => {
  using _ = fixture(brokenStatus);
  const { user, section } = await openDialog();
  expect(within(section).getByRole("img").getAttribute("aria-label")).toBe(
    "Summarized 3, Excerpt only 2, Failed 1, Pending 1, Not indexed 4",
  );
  const causes = within(section).getByText("Causes").nextElementSibling!.textContent;
  expect(causes).toContain("2 Request rejected (Cake bug)");
  expect(causes).toContain("1 Provider temporarily unavailable");
  const list = within(section).getByRole("list", { name: "Memory problems" });
  const runs = within(list).getAllByRole("listitem");
  expect(runs).toHaveLength(4);
  expect(runs[0]!.textContent).toContain(RAW_ERROR);
  expect(runs[0]!.textContent).toContain("originals 40..41");
  expect(runs[0]!.textContent).toContain("openai/gpt-5-mini · 1 attempt · last 2 min ago");
  expect(runs[0]!.textContent).toContain("Never retried automatically. Fix all rebuilds it.");
  expect(runs[1]!.textContent).toContain("503 upstream overloaded");
  expect(runs[1]!.textContent).toContain("Retried in the next memory pass");
  expect(runs[3]!.textContent).toContain("Not indexed");
  expect(runs[3]!.textContent).toContain("originals 50..53");

  await user.click(within(section).getByRole("button", { name: /^Failed/ }));
  expect(within(list).getAllByRole("listitem")).toHaveLength(1);
  expect(within(list).getByRole("listitem").textContent).toContain("503 upstream overloaded");
  await user.click(within(section).getByRole("button", { name: /^Not indexed/ }));
  expect(within(list).getByRole("listitem").textContent).toContain("originals 50..53");
});

it("says plainly when Fix all does not cover an excerpt's cause", async () => {
  using _ = fixture(
    memoryStatus({
      originals: { healthy: 2, degraded: 2, pending: 0, failed: 0, uncovered: 0 },
      nodes: {
        ...memoryStatus().nodes,
        degraded: { firstLevel: 2, merged: 0, dependent: 0, fixable: 1 },
      },
      failures: [
        { reason: "invalid-request", count: 1 },
        { reason: "empty-summary", count: 1 },
      ],
      runs: [
        {
          state: "degraded",
          reason: "invalid-request",
          retry: "fix-all",
          id: 1,
          n: 1,
          nodes: 1,
          originals: 1,
        },
        {
          state: "degraded",
          reason: "empty-summary",
          attempts: 3,
          at: now - 60_000,
          retry: "never",
          id: 3,
          n: 1,
          nodes: 1,
          originals: 1,
        },
      ],
    }),
  );
  const { section } = await openDialog();
  const runs = within(within(section).getByRole("list", { name: "Memory problems" })).getAllByRole(
    "listitem",
  );
  expect(runs[0]!.textContent).toContain("Fix all rebuilds it.");
  // Legacy failures predate recorded details; an empty reply has no message to record.
  expect(runs[0]!.textContent).toContain("Error message not recorded");
  expect(runs[1]!.textContent).not.toContain("not recorded");
  expect(runs[1]!.textContent).toContain(
    "Never retried automatically, and Fix all does not cover this cause.",
  );
  expect(within(section).getByText(/broken summar/).textContent).toBe("1 broken summary");
  expect(section.querySelector('[data-slot="memory-heal"]')!.textContent).toContain(
    "1 other excerpt stays as is.",
  );
});

it("badges each summary next to its depth and explains a degraded one", async () => {
  using _ = fixture(brokenStatus);
  await openDialog();
  const broken = await screen.findByRole("button", {
    name: "[originals=40..41] user: deploy notes",
  });
  expect(broken.textContent).toContain("Depth 2");
  expect(broken.textContent).toContain("Excerpt only");
  const details = broken.closest("section")!.querySelector('[data-slot="memory-node-status"]')!;
  expect(details.textContent).toContain("Built from an excerpt below");
  expect(details.textContent).toContain(
    "Rebuilt by Fix all once the summaries below it are fixed.",
  );
  const healthy = screen.getByRole("button", { name: "[originals=42..42] user: ok" });
  expect(healthy.textContent).toContain("Summarized");
});

it("shows what is summarizing now, its model, start time and what is queued next", async () => {
  using f = fixture(brokenStatus);
  f.publish({
    ...context,
    memoryProgress: {
      active: [
        {
          id: 4,
          n: 1,
          fromEntryId: 42,
          throughEntryId: 42,
          model: "openai/gpt-5-mini",
          startedAt: now - 3_000,
        },
      ],
      queued: [
        { id: 5, n: 1 },
        { id: 4, n: 2 },
      ],
      remaining: 3,
    },
  });
  await openDialog();
  const live = screen.getByRole("status", { name: "Summarizing now" });
  expect(live.textContent).toContain("3 left in this pass");
  expect(live.textContent).toContain("4+1");
  expect(live.textContent).toContain("original 42");
  expect(live.textContent).toContain("openai/gpt-5-mini");
  expect(live.textContent).toMatch(/started \ds ago/);
  expect(live.textContent).toContain("Next: 5+1, 4+2");
  const node = await screen.findByRole("button", { name: "[originals=42..42] user: ok" });
  expect(node.textContent).toContain("Summarizing");
});

it("keeps the completed 13-call Work log open while repair progress updates", async () => {
  using f = fixture(brokenStatus, context, [
    { kind: "text", role: "user", id: "question", text: "Run the checks", status: "complete" },
    ...Array.from({ length: 13 }, (_, i): UiPart => ({
      kind: "tool",
      id: `tool-${i}`,
      name: "read",
      filePath: `/project/check-${i}.ts`,
      input: "",
      output: `Output ${i}`,
      state: "success",
    })),
    { kind: "text", role: "assistant", id: "answer", text: "Checks finished", status: "complete" },
  ]);
  const summary = screen.getByText("Work log", { exact: true }).closest("summary");
  const log = summary?.closest("details");
  if (!summary || !log) throw new Error("Missing Work log disclosure");
  // The virtual list waits for layout before enabling pointer events; jsdom has no layout.
  fireEvent.click(summary);
  expect(within(log).getByText("13 tool calls")).toBeTruthy();
  expect(log.open).toBe(true);
  const content = log.querySelector('[data-slot="work-log-content"]');
  expect(content).not.toBeNull();
  const { section } = await openDialog();
  f.publishUsage({ ...context, memoryHeal: heal({ done: 1, remaining: 2 }) });
  const progress = within(section).getByRole("status", { name: "Fixing summaries" });
  expect(progress.textContent).toContain("1fixed");
  f.publishUsage({ ...context, memoryHeal: heal({ done: 2, remaining: 1 }) });
  expect(progress.textContent).toContain("2fixed");
  expect(screen.getByText("Work log", { exact: true }).closest("details")).toBe(log);
  expect(log.open).toBe(true);
  expect(within(log).getByText("13 tool calls")).toBeTruthy();
  expect(log.querySelector('[data-slot="work-log-content"]')).toBe(content);
});

it("estimates before fixing, starts with the chosen parallelism, shows live progress and cancels", async () => {
  using f = fixture(brokenStatus);
  const { user, section } = await openDialog();
  // Summaries a since-fixed Cake bug broke; the merged one above them follows when they are fixed.
  expect(within(section).getByText(/broken summar/).textContent).toBe("2 broken summaries");
  const parallel = within(section).getByRole("combobox", { name: "Summaries fixed at once" });
  expect((parallel as HTMLSelectElement).value).toBe("4");
  expect(
    within(parallel)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(Array.from({ length: 16 }, (_, index) => String(index + 1)));
  await user.selectOptions(parallel, "16");

  await user.click(within(section).getByRole("button", { name: "Fix all" }));
  expect(f.memoryHeal).toHaveBeenCalledExactlyOnceWith(
    { sessionId: CAKE_CHAT_SESSION_ID, request: { action: "preview" } },
    expect.anything(),
  );
  // Nothing rebuilds until the estimate is confirmed.
  expect((await within(section).findByText(/model calls/)).closest("p")!.textContent).toBe(
    "Rebuild 2 broken summaries: about 3 model calls, 16 at once.",
  );
  await user.click(within(section).getByRole("button", { name: "Start" }));
  expect(f.memoryHeal).toHaveBeenLastCalledWith(
    { sessionId: CAKE_CHAT_SESSION_ID, request: { action: "start", concurrency: 16 } },
    expect.anything(),
  );

  const running = heal({
    state: "running",
    concurrency: 16,
    running: 3,
    done: 1,
    failed: 1,
    remaining: 1,
    calls: 3,
    averageCallMs: 2_400,
    tokens: { input: 9_000, output: 400, cacheRead: 1_000, cacheWrite: 0 },
    costUsd: 0.0123,
    startedAt: now - 10_000,
  });
  f.publish({ ...context, memoryHeal: running });
  const progress = within(section).getByRole("status", { name: "Fixing summaries" });
  expect(progress.textContent).toContain("3/16 at once");
  expect(progress.textContent).toContain(
    "3 calls · 2.4 s avg · 10,000 in / 400 out tokens · $0.01",
  );
  expect(progress.textContent).toContain("1fixed");
  expect(progress.textContent).toContain("1failed again");
  expect(progress.textContent).toContain("1remaining");
  expect(within(section).queryByRole("button", { name: "Fix all" })).toBeNull();
  f.publish({ ...context, memoryHeal: { ...running, concurrency: 2 } });
  expect(progress.textContent).toContain("3 running · lowering to 2 at once");
  await user.click(within(progress).getByRole("button", { name: "Cancel" }));
  expect(f.memoryHeal).toHaveBeenLastCalledWith(
    { sessionId: CAKE_CHAT_SESSION_ID, request: { action: "cancel" } },
    expect.anything(),
  );
});

it("says when a fix pauses for the chat and why it stopped", async () => {
  using f = fixture(brokenStatus);
  f.publish({ ...context, memoryHeal: heal({ state: "waiting", remaining: 2, startedAt: now }) });
  const { section } = await openDialog();
  expect(within(section).getByRole("status", { name: "Fixing summaries" }).textContent).toContain(
    "Fix paused for the chat",
  );
  f.publish({
    ...context,
    memoryHeal: heal({ state: "stopped", stoppedReason: "authentication", finishedAt: now }),
  });
  const result = within(section).getByRole("status", { name: "Last fix" });
  expect(result.textContent).toContain("Fix stopped");
  expect(result.textContent).toContain("Not signed in to the provider");
  expect(within(section).getByRole("button", { name: "Fix all" })).toBeTruthy();
});

it("keeps the finished result and rereads health when a fix ends", async () => {
  using f = fixture(brokenStatus);
  f.publish({
    ...context,
    memoryHeal: heal({ remaining: 3, startedAt: now }),
  });
  const { section } = await openDialog();
  f.setStatus(
    memoryStatus({
      originals: { healthy: 7, degraded: 0, pending: 0, failed: 0, uncovered: 0 },
      nodes: { ...memoryStatus().nodes, healthy: { firstLevel: 7, merged: 6 } },
    }),
  );
  f.publish({
    ...context,
    memoryHeal: heal({ state: "done", done: 3, startedAt: now, finishedAt: now }),
  });
  const result = await within(section).findByRole("status", { name: "Last fix" });
  expect(result.textContent).toContain("Fix finished");
  expect(result.textContent).toContain("3fixed");
  expect(await within(section).findByText("Every original is summarized.")).toBeTruthy();
});
