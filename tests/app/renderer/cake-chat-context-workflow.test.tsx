/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import type {
  CakeChatMemoryBlocker,
  CakeChatMemoryPause,
} from "../../../src/contracts/cake-chats/memory-blocker";
import type { Client } from "../../../src/renderer/client/Client";
import { renderTranscriptContent as render } from "./render-transcript-content";
import { afterEach, expect, it, vi } from "vitest";
import type { ConversationSnapshot } from "../../../src/contracts/conversations/session-contract";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { routeMemoryStatus } from "./fixtures/memory-status-fixtures";
import { toJsonValue } from "../../../src/utils/to-json-value";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { CakeChatContextStatus } from "../../../src/contracts/cake-chats/context-policy";
import { Chat } from "../../../src/renderer/components/chat";
import { applyConversationSnapshot } from "../../../src/renderer/reducers/ConversationReducer";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import {
  defaultApplicationState,
  type CakeChatPreferences,
} from "../../../src/contracts/application/application-data";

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
  const inspect = vi.fn<Client["sessionChats"]["inspect"]>(async (input) => {
    if (input.kind === "topic-memory")
      return { _tag: "List", current: null, topics: [], nextBefore: null };
    return toJsonValue({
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
    });
  });
  const compact = vi.fn<Client["sessionChats"]["compactMemory"]>().mockResolvedValue(undefined);
  const retry = vi.fn<Client["sessionChats"]["retryMemory"]>().mockResolvedValue(undefined);
  const trim = vi.fn<Client["sessionChats"]["trimMemoryContext"]>().mockResolvedValue(undefined);
  const resolveRecovery = vi
    .fn<Client["sessionChats"]["resolveProjectChatRecovery"]>()
    .mockResolvedValue(undefined);
  const savedPreferences: CakeChatPreferences[] = [];
  let revision = 0;
  const setCakeChatPreferences = vi.fn<Client["workspaces"]["setCakeChatPreferences"]>(
    async (preferences) => {
      savedPreferences.push(preferences);
      const state = { ...defaultApplicationState(), cakeChatPreferences: preferences };
      f.root.settingsStore.applyApplicationState(++revision, state);
      return state;
    },
  );
  const f = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project" })],
    client: {
      workspaces: { setCakeChatPreferences },
      sessionChats: {
        inspect: routeMemoryStatus(inspect),
        compactMemory: compact,
        retryMemory: retry,
        trimMemoryContext: trim,
        resolveProjectChatRecovery: resolveRecovery,
      },
    },
  });
  f.root.settingsStore.applyApplicationState(0, defaultApplicationState());
  const sessionId = scope === "global" ? CAKE_CHAT_SESSION_ID : projectChatSessionId("/project");
  const owner = f.root.cakeChatCollectionStore.registry.load(sessionId);
  f.root.cakeChatCollectionStore.pendingSessions.markMaterialized(sessionId);
  function publish(
    context: CakeChatContextStatus,
    streaming = false,
    memory: {
      pause?: CakeChatMemoryPause;
      notice?: CakeChatMemoryBlocker;
      projectTaskId?: number;
    } = {},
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
          ...(memory.pause ? { cakeChatMemoryPause: memory.pause } : {}),
          ...(memory.notice ? { cakeChatMemoryNotice: memory.notice } : {}),
          ...(memory.projectTaskId !== undefined
            ? { projectChatPausedTurn: { taskId: memory.projectTaskId } }
            : {}),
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
    trim,
    resolveRecovery,
    savedPreferences,
    publish,
    [Symbol.dispose]() {
      view.unmount();
      f[Symbol.dispose]();
    },
  };
}

it.each(["global", "project-chat"] as const)(
  "resets the displayed %s context, disables duplicate clicks and refreshes confirmed context",
  async (scope) => {
    using f = fixture(status, scope);
    const topicChat = scope === "project-chat";
    const reset = topicChat ? "Reset context" : "Compact now";
    const completed = topicChat ? "Context reset." : "Compaction complete.";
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
    if (topicChat) await user.click(screen.getByRole("button", { name: "Model context" }));
    await screen.findByRole("button", { name: "Worktree preference" });
    await user.click(screen.getByRole("button", { name: reset }));
    const busy = screen.getByRole("button", { name: topicChat ? "Resetting…" : "Compacting…" });
    expect(busy.hasAttribute("disabled")).toBe(true);
    expect(
      screen.getByRole("status", { name: topicChat ? "Resetting context" : "Compacting memory" }),
    ).toBeTruthy();
    await user.click(busy);
    expect(f.compact).toHaveBeenCalledExactlyOnceWith(
      { sessionId: scope === "global" ? CAKE_CHAT_SESSION_ID : projectChatSessionId("/project") },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(f.inspect).toHaveBeenCalledTimes(topicChat ? 2 : 1);
    expect(screen.queryByText(completed)).toBeNull();
    await act(async () => done.resolve());
    await screen.findByText(completed);
    await waitFor(() => expect(f.inspect).toHaveBeenCalledTimes(topicChat ? 3 : 2));
    expect(screen.getByText("Manual")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Browse context" }).textContent).toContain(
      "≈8k/300k",
    );
    expect(screen.getByRole("button", { name: reset }).hasAttribute("disabled")).toBe(false);
  },
);

const pausedLabel = "Chat paused: context is full and memory summaries are failing";
const pause = (
  recovery: CakeChatMemoryPause["fit"] extends infer F
    ? F extends { recovery: infer R }
      ? R
      : never
    : never = { kind: "prune", afterTokens: 120_000 },
  failure: CakeChatMemoryBlocker = {
    id: 0,
    n: 1,
    reason: "authentication",
    model: "fixture/offline",
  },
): CakeChatMemoryPause => ({
  failure,
  fit: { totalTokens: 301_000, limitTokens: 300_000, recovery },
});

it("keeps sending enabled when summaries fail with headroom and shows a dismissible notice", async () => {
  using f = fixture(status);
  const notice = { id: 0, n: 1, reason: "empty-summary", model: "fixture/offline" } as const;
  f.publish(status, false, { notice });
  const draft = f.owner.conversationSessionStore.composerStore.draftStore;
  act(() => draft.setText("Next question"));
  expect(f.owner.conversationSessionStore.canSubmit).toBe(true);
  expect(screen.queryByLabelText(pausedLabel)).toBeNull();
  const row = screen.getByLabelText("Memory summaries are failing");
  expect(row.textContent).toContain("(offline)");
  expect(row.textContent).toContain("The chat continues with full history.");
  expect(within(row).queryByRole("button", { name: "Retry" })).toBeNull();
  await userEvent.setup().click(within(row).getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByLabelText("Memory summaries are failing")).toBeNull();
  // The same failure stays dismissed; a later different failure reappears.
  f.publish(status, false, { notice });
  expect(screen.queryByLabelText("Memory summaries are failing")).toBeNull();
  f.publish(status, false, { notice: { ...notice, id: 2 } });
  expect(screen.getByLabelText("Memory summaries are failing")).toBeTruthy();
});

it("pauses Global Cake Chat at the limit with honest copy, an inline summarization model and Retry", async () => {
  using f = fixture(status);
  f.publish(status, false, { pause: pause() });
  const draft = f.owner.conversationSessionStore.composerStore.draftStore;
  act(() => draft.setText("Keep this next question"));
  const banner = screen.getByLabelText(pausedLabel);
  expect(banner.textContent).toContain(pausedLabel);
  expect(banner.textContent).toContain("needs about 301,000 tokens; the limit is 300,000");
  expect(banner.textContent).toContain("offline · Sign in");
  expect(banner.textContent).not.toMatch(/new chat|handoff/i);
  expect(f.owner.conversationSessionStore.canSubmit).toBe(false);
  const user = userEvent.setup();
  // The picker sits inline in the banner, not behind another popover.
  const picker = within(banner).getByRole("combobox", { name: "Summarization model" });
  await user.selectOptions(picker, "inherit");
  await waitFor(() =>
    expect(f.savedPreferences.at(-1)?.summarizationModel).toEqual({ source: "inherit" }),
  );
  const done = Promise.withResolvers<void>();
  f.retry.mockReturnValueOnce(done.promise);
  await waitFor(() =>
    expect(
      within(banner)
        .getByRole("button", { name: /^Retry$/ })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  await user.click(within(banner).getByRole("button", { name: /^Retry$/ }));
  const retrying = screen.getByRole("button", { name: /^Retrying…/ });
  expect(retrying.hasAttribute("disabled")).toBe(true);
  // Not the faded primary fill: the busy state stays readable at full opacity.
  expect(retrying.className).toContain("disabled:opacity-100");
  expect(retrying.className).not.toContain("bg-primary");
  // Retry runs after the chosen model is saved, so the live summarizer uses it.
  expect(f.savedPreferences).toHaveLength(1);
  expect(f.retry).toHaveBeenCalledExactlyOnceWith(
    { sessionId: f.sessionId },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  await act(async () => done.resolve());
  f.publish(status);
  expect(screen.queryByLabelText(pausedLabel)).toBeNull();
  expect(draft.text).toBe("Keep this next question");
});

it("does not pause Project Chat or forecast summarization from obsolete summary state", () => {
  using f = fixture(status, "project-chat");
  f.publish({ ...status, activity: "summarizing", totalTokens: 301_000 }, false, {
    pause: pause(),
    notice: pause().failure,
  });
  act(() =>
    f.owner.conversationSessionStore.composerStore.draftStore.setText(
      "Continue on the current topic",
    ),
  );
  expect(f.owner.conversationSessionStore.canSubmit).toBe(true);
  expect(screen.queryByLabelText(pausedLabel)).toBeNull();
  expect(screen.queryByLabelText("Memory summaries are failing")).toBeNull();
  expect(screen.queryByText("Summarizing memory…")).toBeNull();
  const tooltip = screen
    .getByRole("button", { name: "Browse context" })
    .getAttribute("aria-description");
  expect(tooltip).toContain("Next: Reset context (limit)");
  expect(tooltip).not.toContain("Summarize");
});

it.each(["continue", "stop"] as const)(
  "offers %s for the exact paused Project Chat turn without summary controls",
  async (action) => {
    using f = fixture(status, "project-chat");
    f.publish(status, false, { projectTaskId: 42 });
    act(() =>
      f.owner.conversationSessionStore.composerStore.draftStore.setText("A later question"),
    );
    expect(f.owner.conversationSessionStore.canSubmit).toBe(false);
    const recovery = screen.getByLabelText("Project Chat turn paused");
    expect(within(recovery).queryByRole("combobox")).toBeNull();
    expect(recovery.textContent).toContain("Queued messages stay behind it until you choose.");
    const done = Promise.withResolvers<void>();
    f.resolveRecovery.mockReturnValueOnce(done.promise);
    const user = userEvent.setup();
    await user.click(
      within(recovery).getByRole("button", {
        name: action === "continue" ? "Reset and continue" : "Stop paused turn",
      }),
    );
    expect(
      within(recovery)
        .getAllByRole("button")
        .every((button) => button.hasAttribute("disabled")),
    ).toBe(true);
    expect(f.resolveRecovery).toHaveBeenCalledExactlyOnceWith(
      { sessionId: f.sessionId, taskId: 42, action },
      expect.anything(),
    );
    expect(f.retry).not.toHaveBeenCalled();
    await act(async () => done.resolve());
    f.publish(status);
    expect(screen.queryByLabelText("Project Chat turn paused")).toBeNull();
    expect(f.owner.conversationSessionStore.canSubmit).toBe(true);
  },
);

it.each([
  ["prune", "Tool prune", false, "Keeps the dialogue: about 120,000 tokens after."],
  [
    "prune-drop",
    "Tool prune + drop oldest messages",
    true,
    "About 120,000 tokens after. Dropped messages stay in the archive.",
  ],
] as const)(
  "offers only the %s trim that makes the next turn fit",
  async (kind, label, dropOldest, detail) => {
    using f = fixture(status);
    f.publish(status, false, { pause: pause({ kind, afterTokens: 120_000 }) });
    const banner = screen.getByLabelText(pausedLabel);
    expect(banner.textContent).toContain(detail);
    const other = kind === "prune" ? "Tool prune + drop oldest messages" : "Tool prune";
    expect(within(banner).queryByRole("button", { name: other })).toBeNull();
    const done = Promise.withResolvers<void>();
    f.trim.mockReturnValueOnce(done.promise);
    await userEvent.setup().click(within(banner).getByRole("button", { name: label }));
    expect(
      within(banner)
        .getByRole("button", { name: /^Trimming…/ })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      within(banner)
        .getByRole("button", { name: /^Retry$/ })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(f.trim).toHaveBeenCalledExactlyOnceWith(
      { sessionId: f.sessionId, dropOldest },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(f.retry).not.toHaveBeenCalled();
    await act(async () => done.resolve());
  },
);

it.each([
  [
    { kind: "system-too-large", systemTokens: 310_000 },
    "Chat paused: the system prompt is larger than the context limit",
    "The system prompt (instructions and tools) alone is about 310,000 tokens, over this chat’s 300,000-token context limit.",
  ],
  [
    { kind: "message-too-large", messageTokens: 299_500 },
    "Chat paused: the latest message is larger than the context limit",
    "Your latest message alone is about 299,500 tokens; with the system prompt it exceeds this chat’s 300,000-token context limit.",
  ],
] as const)("explains the %o dead end without useless buttons", (recovery, title, detail) => {
  using f = fixture(status);
  f.publish(status, false, { pause: pause(recovery) });
  const banner = screen.getByLabelText(title);
  expect(banner.textContent).toContain(detail);
  expect(within(banner).queryAllByRole("button")).toHaveLength(0);
  expect(within(banner).queryByRole("combobox")).toBeNull();
  expect(screen.queryByLabelText(pausedLabel)).toBeNull();
  expect(f.owner.conversationSessionStore.canSubmit).toBe(false);
});

it("names the summarization model briefly and keeps its full ID on hover", () => {
  using f = fixture(status);
  const model = "fireworks-300k/fireworks:accounts/fireworks/models/deepseek-v4p1-flash-1017";
  f.publish(status, false, {
    pause: pause(undefined, { id: 0, n: 1, reason: "authentication", model }),
  });
  const banner = screen.getByLabelText(pausedLabel);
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
  const label = pausedLabel;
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
  using f = fixture(status, "global", [], { embedded: false });
  f.publish(status, false, { pause: pause() });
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
  using f = fixture(status);
  f.publish(status, false, {
    pause: pause(undefined, { id: 0, n: 1, reason: "invalid-request", model: "fixture/offline" }),
  });
  const banner = screen.getByLabelText(pausedLabel);
  expect(banner.textContent).toContain("Cake built an invalid summarization request");
  expect(banner.textContent).not.toContain("fixture/offline");
  expect(banner.textContent).not.toMatch(/choose/i);
  expect(within(banner).queryByRole("combobox", { name: "Summarization model" })).toBeNull();
  await userEvent.setup().click(screen.getByRole("button", { name: /^Retry$/ }));
  expect(f.retry).toHaveBeenCalledOnce();
});

it.each([
  ["empty-summary", "returned an empty summary 3 times"],
  ["transient", "did not respond after 3 attempts"],
  ["tool-output", "returned a tool call instead of a summary 3 times"],
] as const)("says a %s pause came after the silent retries ran out", (reason, text) => {
  using f = fixture(status);
  f.publish(status, false, {
    pause: pause(undefined, { id: 0, n: 1, reason, model: "fixture/flaky" }),
  });
  const banner = screen.getByLabelText(pausedLabel);
  expect(banner.textContent).toContain(`flaky · The `);
  expect(banner.textContent).toContain(text);
  expect(within(banner).getByRole("button", { name: /^Retry$/ })).toBeTruthy();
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
    if (scope === "project-chat")
      fireEvent.click(screen.getByRole("button", { name: "Model context" }));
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
    expect(f.inspect.mock.calls.map(([input]) => input.kind)).toEqual(
      scope === "project-chat" ? ["topic-memory", "context-outline"] : ["context-outline"],
    );
    expect(f.inspect).toHaveBeenLastCalledWith(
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

it("presents Global Cake Chat summary preparation in the activity row and restores normal activity", () => {
  const parts: ConversationSnapshot["parts"] = [
    { id: "user", kind: "text", role: "user", text: "Continue", status: "complete" },
  ];
  using f = fixture(status, "global", parts);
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
});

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
  ).toBe("Cache may have expired");
  // The bare label is explained: why Cake could not trust the cache, and what it did instead.
  expect(document.querySelector('[data-slot="update-reason"]')?.textContent).toMatch(
    /could not tell whether the provider still cached this chat.*rebuilt the context from memory/,
  );
});
