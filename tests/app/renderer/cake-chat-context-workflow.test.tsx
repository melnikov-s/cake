/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import type { CakeChatMemoryBlocker } from "../../../src/contracts/cake-chats/memory-blocker";
import type { Client } from "../../../src/renderer/client/Client";
import { renderTranscriptContent as render } from "./render-transcript-content";
import { afterEach, expect, it, vi } from "vitest";
import type { ConversationSnapshot } from "../../../src/contracts/conversations/session-contract";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { CakeChatContextStatus } from "../../../src/contracts/cake-chats/context-policy";
import { Chat } from "../../../src/renderer/components/chat";
import { applyConversationSnapshot } from "../../../src/renderer/reducers/ConversationReducer";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const at = Date.now();
const status: CakeChatContextStatus = {
  systemTokens: 5_000,
  memoryTokens: 10_000,
  messageTokens: 30_000,
  totalTokens: 45_000,
  configuredLimitTokens: 300_000,
  modelLimitTokens: 400_000,
  limitTokens: 300_000,
  cache: {
    provider: "unknown-provider",
    modelId: "example",
    requestedAt: at,
    inputTokens: 40_000,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  },
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture(
  initial = status,
  scope: "global" | "project-chat" = "global",
  parts: ConversationSnapshot["parts"] = [],
  { embedded = true }: { embedded?: boolean } = {},
) {
  const inspect = vi.fn(async () => ({
    sources: [
      {
        id: "memory",
        title: "Memory",
        children: [
          {
            id: "summary",
            title: "Worktree preference",
            kind: "summary",
            summaryDepth: 1,
            detail: { memoryId: 0, memoryCount: 1 },
          },
        ],
      },
    ],
  }));
  const compact = vi.fn<Client["sessionChats"]["compactMemory"]>().mockResolvedValue(undefined);
  const retry = vi.fn<Client["sessionChats"]["retryMemory"]>().mockResolvedValue(undefined);
  const f = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project" })],
    client: { sessionChats: { inspect, compactMemory: compact, retryMemory: retry } },
  });
  const sessionId = scope === "global" ? CAKE_CHAT_SESSION_ID : projectChatSessionId("/project");
  const owner = f.root.cakeChatCollectionStore.registry.load(sessionId);
  f.root.cakeChatCollectionStore.pendingSessions.markMaterialized(sessionId);
  function publish(
    context: CakeChatContextStatus,
    streaming = false,
    blocker?: CakeChatMemoryBlocker,
  ) {
    act(() =>
      applyConversationSnapshot(owner.model, {
        sessionId,
        sessionFile: "/chat.sqlite",
        parts,
        models: [],
        thinkingLevel: "off",
        availableThinkingLevels: ["off"],
        streaming,
        diagnostics: [],
        commands: [],
        compatibility: { resources: [], diagnostics: [] },
        extensionUi: { statuses: [] },
        tree: [],
        usage: {
          tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          cost: 0,
          cakeChatContext: context,
          ...(blocker ? { cakeChatMemoryBlocker: blocker } : {}),
        },
      }),
    );
  }
  publish(initial);
  owner.conversationSessionStore.chatStore.transcriptInteraction.setTranscriptScrollPosition({
    kind: "top",
  });
  const view = render(
    <StoreProvider store={f.root}>
      <Chat
        store={owner.conversationSessionStore.chatStore}
        compact={embedded}
        embedded={embedded}
        composerFocusEnabled={false}
      />
    </StoreProvider>,
  );
  return {
    owner,
    sessionId,
    inspect,
    compact,
    retry,
    publish,
    [Symbol.dispose]() {
      view.unmount();
      f[Symbol.dispose]();
    },
  };
}

it.each(["global", "project-chat"] as const)(
  "compacts the displayed %s now, disables duplicate clicks and refreshes confirmed memory",
  async (scope) => {
    using f = fixture(status, scope);
    const done = Promise.withResolvers<void>();
    f.compact.mockImplementationOnce(async () => {
      await done.promise;
      const updated = {
        ...status,
        systemTokens: 2_000,
        memoryTokens: 6_000,
        messageTokens: 0,
        totalTokens: 8_000,
        lastSummary: {
          reason: "manual",
          beforeTokens: 45_000,
          afterTokens: 8_000,
          completedAt: at,
        },
      } satisfies CakeChatContextStatus;
      delete updated.cache;
      f.publish(updated);
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Browse context" }));
    await screen.findByRole("button", { name: "Worktree preference" });
    await user.click(screen.getByRole("button", { name: "Compact now" }));
    const busy = screen.getByRole("button", { name: "Compacting…" });
    expect(busy.hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("status", { name: "Compacting memory" })).toBeTruthy();
    await user.click(busy);
    expect(f.compact).toHaveBeenCalledExactlyOnceWith(
      { sessionId: scope === "global" ? CAKE_CHAT_SESSION_ID : projectChatSessionId("/project") },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(f.inspect).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Compaction complete.")).toBeNull();
    await act(async () => done.resolve());
    await screen.findByText("Compaction complete.");
    await waitFor(() => expect(f.inspect).toHaveBeenCalledTimes(2));
    expect(screen.getByText("Manual")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Browse context" }).textContent).toContain(
      "≈8k/300k",
    );
    expect(screen.getByRole("button", { name: "Compact now" }).hasAttribute("disabled")).toBe(
      false,
    );
  },
);

it.each(["global", "project-chat"] as const)(
  "shows %s's blocker beside the draft with a model picker and explicit Retry",
  async (scope) => {
    using f = fixture(status, scope);
    const blocker = { id: 0, n: 1, reason: "authentication", model: "fixture/offline" } as const;
    f.publish(status, false, blocker);
    const draft = f.owner.conversationSessionStore.composerStore.draftStore;
    act(() => draft.setText("Keep this next question"));
    expect(screen.getByLabelText("Chat paused: memory summarization failed").textContent).toContain(
      "offline · Sign in",
    );
    expect(f.owner.conversationSessionStore.canSubmit).toBe(false);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Model settings" }));
    expect(screen.getByRole("combobox", { name: "Summarization model" })).toBeTruthy();
    await user.keyboard("{Escape}");
    const done = Promise.withResolvers<void>();
    f.retry.mockReturnValueOnce(done.promise);
    await user.click(screen.getByRole("button", { name: /^Retry$/ }));
    const retrying = screen.getByRole("button", { name: /^Retrying…/ });
    expect(retrying.hasAttribute("disabled")).toBe(true);
    // Not the faded primary fill: the busy state stays readable at full opacity.
    expect(retrying.className).toContain("disabled:opacity-100");
    expect(retrying.className).not.toContain("bg-primary");
    expect(f.retry).toHaveBeenCalledExactlyOnceWith(
      { sessionId: f.sessionId },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    await act(async () => done.resolve());
    expect(screen.getByRole("button", { name: /^Retry$/ })).toBeTruthy();
    f.publish(status);
    expect(screen.queryByText("Chat paused: memory summarization failed")).toBeNull();
    expect(draft.text).toBe("Keep this next question");
  },
);

it("names the summarization model briefly and keeps its full ID on hover", () => {
  using f = fixture(status, "project-chat");
  const model = "fireworks-300k/fireworks:accounts/fireworks/models/deepseek-v4p1-flash-1017";
  f.publish(status, false, { id: 0, n: 1, reason: "authentication", model });
  const banner = screen.getByLabelText("Chat paused: memory summarization failed");
  const name = within(banner).getByText("deepseek-v4p1-flash-1017", { exact: true });
  expect(name.getAttribute("title")).toBe(model);
  expect(name.className).toContain("truncate");
  expect(banner.textContent).not.toContain("fireworks-300k");
  expect(banner.textContent).toContain("deepseek-v4p1-flash-1017 · Sign in");
});

it("reserves the paused banner's height at the transcript bottom with an opaque surface", () => {
  let notify = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        notify = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const label = "Chat paused: memory summarization failed";
  // Pane bottom 800; composer top 650; the banner docks above it at 560. The dock's
  // transparent gradient padding starts higher (540) and must not count.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const element = this as HTMLElement;
    const box = (top: number, bottom: number) =>
      ({
        top,
        bottom,
        left: 0,
        right: 800,
        x: 0,
        y: top,
        width: 800,
        height: bottom - top,
      }) as DOMRect;
    if (element.dataset.slot === "chat") return box(0, 800);
    if (element.dataset.slot === "composer-dock") return box(540, 800);
    if (element.classList.contains("workbench-composer")) return box(650, 800);
    const dock = element.closest('[data-slot="composer-dock"]');
    if (
      dock &&
      (element.getAttribute("aria-label") === label ||
        element.querySelector(`[aria-label="${label}"]`))
    )
      return box(560, 800);
    return box(0, 0);
  });
  using f = fixture(status, "project-chat", [], { embedded: false });
  f.publish(status, false, { id: 0, n: 1, reason: "authentication", model: "fixture/offline" });
  act(() => notify());
  const banner = screen.getByLabelText(label);
  const chat = banner.closest<HTMLElement>('[data-slot="chat"]')!;
  expect(chat.style.getPropertyValue("--composer-dock-height")).toBe("240px");
  expect(banner.className).not.toMatch(/(^|\s)(absolute|fixed)(\s|$)/);
  // The transcript scrolls beneath the dock; a translucent tint would show it through.
  expect(banner.className).toContain("bg-[color-mix(in_oklab,var(--warning)_15%,var(--composer))]");
  expect(banner.className).not.toMatch(/(^|\s)bg-warning\/\d+/);
});

it("presents an invalid summarization request as a Cake bug, not a model choice", async () => {
  using f = fixture(status, "project-chat");
  f.publish(status, false, { id: 0, n: 1, reason: "invalid-request", model: "fixture/offline" });
  const banner = screen.getByLabelText("Chat paused: memory summarization failed");
  expect(banner.textContent).toContain("Cake built an invalid summarization request");
  expect(banner.textContent).not.toContain("fixture/offline");
  expect(banner.textContent).not.toMatch(/choose/i);
  expect(screen.queryByRole("button", { name: "Model settings" })).toBeNull();
  await userEvent.setup().click(screen.getByRole("button", { name: /^Retry$/ }));
  expect(f.retry).toHaveBeenCalledOnce();
});

it("keeps compaction failure visible without a success or refresh, and permits an explicit retry", async () => {
  using f = fixture();
  f.compact.mockRejectedValueOnce(new Error("Memory preparation failed"));
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Browse context" }));
  await screen.findByRole("button", { name: "Worktree preference" });
  await user.click(screen.getByRole("button", { name: "Compact now" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Memory preparation failed");
  expect(screen.queryByText("Compaction complete.")).toBeNull();
  expect(f.inspect).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "Compact now" }));
  await screen.findByText("Compaction complete.");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(f.compact).toHaveBeenCalledTimes(2);
});

it("disables compaction during an active run and keeps an authorized action busy across closing and reopening", async () => {
  using f = fixture();
  f.publish(status, true);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Browse context" }));
  await screen.findByRole("button", { name: "Worktree preference" });
  expect(screen.getByRole("button", { name: "Compact now" }).hasAttribute("disabled")).toBe(true);
  f.publish(status, false);
  const done = Promise.withResolvers<void>();
  f.compact.mockReturnValueOnce(done.promise);
  await user.click(screen.getByRole("button", { name: "Compact now" }));
  await user.click(screen.getByRole("button", { name: "Close context" }));
  expect(f.compact.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
  await user.click(screen.getByRole("button", { name: "Browse context" }));
  expect(screen.getByRole("button", { name: "Compacting…" }).hasAttribute("disabled")).toBe(true);
  await act(async () => done.resolve());
  await screen.findByText("Compaction complete.");
  expect(f.compact).toHaveBeenCalledTimes(1);
});

it.each(["global", "project-chat"] as const)(
  "opens the read-only Context Browser from %s token accounting with one described tooltip",
  async (scope) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(at);
    using f = fixture(status, scope);
    const button = screen.getByRole("button", { name: "Browse context" });
    expect(button.closest("[title]")).toBeNull();
    expect(button.textContent).toContain("≈45k/300k");
    expect(within(button).getByText("15%")).toBeDefined();
    expect(button.getAttribute("data-cache-state")).toBe("likely-warm");
    expect(button.getAttribute("aria-description")).toBe(
      "Estimated active context 45,000 of 300,000 tokens. System 5,000; memory 10,000; messages 30,000. Cache: Likely warm\nExpires: ≈5 min\nNext: Continue",
    );
    fireEvent.mouseEnter(button);
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toBe(button.getAttribute("aria-description"));
    expect(screen.getAllByRole("tooltip")).toHaveLength(1);
    fireEvent.mouseLeave(button);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.mouseEnter(button);
    await screen.findByRole("tooltip");
    fireEvent.click(button);
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(await screen.findByRole("dialog", { name: "Context" })).toBeTruthy();
    for (const [label, tokens] of [
      ["System", "5,000"],
      ["Memory", "10,000"],
      ["Messages", "30,000"],
      ["Baseline", "15,000"],
      ["Active", "45,000"],
      ["Limit", "300,000"],
      ["Model window", "400,000"],
      ["Cache", "Likely warm"],
    ] as const) {
      expect(screen.getByRole("rowheader", { name: label }).nextElementSibling?.textContent).toBe(
        tokens,
      );
    }
    expect(screen.getByRole("button", { name: "Refresh context" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Worktree preference" })).toBeTruthy();
    expect(screen.getByRole("table", { name: "Context statistics" })).toBeTruthy();
    expect(f.inspect).toHaveBeenCalledExactlyOnceWith(
      {
        sessionId: scope === "global" ? CAKE_CHAT_SESSION_ID : projectChatSessionId("/project"),
        kind: "context-outline",
      },
      expect.anything(),
    );
    expect(f.compact).not.toHaveBeenCalled();
    f.publish({
      ...status,
      systemTokens: 6_000,
      memoryTokens: 11_000,
      messageTokens: 31_000,
      totalTokens: 48_000,
    });
    expect(button.textContent).toContain("≈48k/300k");
    expect(within(button).getByText("16%")).toBeDefined();
    for (const [label, tokens] of [
      ["System", "6,000"],
      ["Memory", "11,000"],
      ["Messages", "31,000"],
      ["Baseline", "17,000"],
    ] as const) {
      expect(screen.getByRole("rowheader", { name: label }).nextElementSibling?.textContent).toBe(
        tokens,
      );
    }
  },
);

it("changes the next-message forecast at persisted-request expiry without invoking compaction on a timer", () => {
  vi.useFakeTimers();
  vi.setSystemTime(at);
  using f = fixture();
  const button = screen.getByRole("button", { name: "Browse context" });
  expect(button.getAttribute("data-cache-state")).toBe("likely-warm");
  act(() => vi.advanceTimersByTime(5 * 60_000));
  expect(button.getAttribute("data-cache-state")).toBe("likely-cold");
  expect(button.getAttribute("aria-description")).toContain(
    "Cache: Likely cold\nExpires: Expired\nNext: Summarize",
  );
  fireEvent.mouseEnter(button);
  act(() => vi.advanceTimersByTime(120));
  expect(screen.getByRole("tooltip").textContent).toBe(button.getAttribute("aria-description"));
  expect(f.compact).not.toHaveBeenCalled();
  f.publish(status);
  expect(button.getAttribute("data-cache-state")).toBe("likely-cold");
});

it("keeps missing cache metadata unknown and plans blocking preparation for the next input", () => {
  const missing = { ...status };
  delete missing.cache;
  using f = fixture(missing);
  const button = screen.getByRole("button", { name: "Browse context" });
  expect(button.getAttribute("data-cache-state")).toBe("unknown");
  expect(button.getAttribute("aria-description")).toContain(
    "Cache: Unknown\nExpires: Unknown\nNext: Summarize",
  );
  expect(f.compact).not.toHaveBeenCalled();
});

it.each(["global", "project-chat"] as const)(
  "presents %s preparation only in the activity row and restores normal activity",
  (scope) => {
    const parts: ConversationSnapshot["parts"] = [
      { id: "user", kind: "text", role: "user", text: "Continue", status: "complete" },
    ];
    using f = fixture(status, scope, parts);
    const expectActivity = (label: string) => {
      const indicator = screen.getByRole("status", { name: `${label} in progress` });
      expect(document.querySelectorAll('[data-slot="loading-state"]')).toHaveLength(1);
      expect(indicator.closest(".transcript")).not.toBeNull();
      expect(indicator.closest(".workbench-composer")).toBeNull();
      expect(screen.getAllByText(label)).toHaveLength(1);
    };
    // Forecasting a future summary must not create a running indicator.
    f.publish({ ...status, totalTokens: 300_000 });
    expect(screen.queryByRole("status")).toBeNull();
    f.publish(status, true);
    expectActivity("Churning");
    f.publish({ ...status, activity: "summarizing" }, true);
    expectActivity("Summarizing memory…");
    expect(screen.queryByText("Churning")).toBeNull();
    f.publish({ ...status, activity: "consolidating" }, true);
    expectActivity("Consolidating memory…");
    f.publish(status, true);
    expectActivity("Churning");
    f.publish(status);
    expect(screen.queryByRole("status")).toBeNull();
    // Preparation may be observed before streaming starts. Its end clears
    // the row directly from authority, including a failed or stopped turn.
    f.publish({ ...status, activity: "summarizing" });
    expectActivity("Summarizing memory…");
    f.publish(status);
    expect(screen.queryByRole("status")).toBeNull();
  },
);

it("uses the same activity row for preparation with an empty transcript", () => {
  using f = fixture();
  f.publish({ ...status, activity: "summarizing" });
  const indicator = screen.getByRole("status", { name: "Summarizing memory… in progress" });
  expect(indicator.closest(".transcript")).not.toBeNull();
  expect(screen.getAllByText("Summarizing memory…")).toHaveLength(1);
  f.publish(status, true);
  expect(screen.getByRole("status", { name: "Churning in progress" })).toBeTruthy();
  f.publish(status);
  expect(screen.queryByRole("status")).toBeNull();
});

it("shows actual preparation activity, a limit-triggered plan despite warm cache, and completed before/after detail", async () => {
  using f = fixture({ ...status, totalTokens: 300_000 });
  expect(
    screen.getByRole("button", { name: "Browse context" }).getAttribute("aria-description"),
  ).toContain("Next: Summarize (limit)");
  f.publish({ ...status, activity: "summarizing" });
  expect(screen.getByText("Summarizing memory…")).toBeTruthy();
  f.publish({ ...status, activity: "consolidating" });
  expect(screen.getByText("Consolidating memory…")).toBeTruthy();
  f.publish({
    ...status,
    lastSummary: { beforeTokens: 89_300, afterTokens: 45_000, reason: "limit", completedAt: at },
  });
  fireEvent.click(screen.getByRole("button", { name: "Browse context" }));
  await screen.findByRole("table", { name: "Context statistics" });
  for (const [label, value] of [
    [
      "Last memory update",
      new Date(at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }),
    ],
    ["Memory change", "89,300 → 45,000"],
    ["Update reason", "Context limit"],
  ] as const) {
    expect(screen.getByRole("rowheader", { name: label }).nextElementSibling?.textContent).toBe(
      value,
    );
  }
  const missingCache = { ...status };
  delete missingCache.cache;
  f.publish({
    ...missingCache,
    lastSummary: {
      beforeTokens: 89_300,
      afterTokens: 45_000,
      reason: "cache-unknown",
      completedAt: at,
    },
  });
  expect(screen.getByRole("rowheader", { name: "Cache" }).nextElementSibling?.textContent).toBe(
    "Unknown",
  );
  expect(
    screen.getByRole("rowheader", { name: "Update reason" }).nextElementSibling?.textContent,
  ).toBe("Cache unknown");
});
