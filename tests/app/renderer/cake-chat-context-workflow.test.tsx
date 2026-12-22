/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import type { Client } from "../../../src/renderer/client/Client";
import { renderTranscriptContent as render } from "./render-transcript-content";
import { afterEach, expect, it, vi } from "vitest";
import type { ConversationSnapshot } from "../../../src/contracts/conversations/session-contract";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { projectRecord } from "./fixtures/catalog-fixtures";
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
      sources: [{ id: "topics-1", title: "Worktree preference", text: "Topic recall" }],
    });
  });
  const compact = vi.fn<Client["sessionChats"]["compactMemory"]>().mockResolvedValue(undefined);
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
        inspect,
        compactMemory: compact,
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
    memory: { projectTaskId?: number } = {},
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
    const reset = "Reset context";
    const completed = "Context reset.";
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
    await user.click(screen.getByRole("button", { name: "Model context" }));
    await screen.findByRole("button", { name: "Worktree preference" });
    await user.click(screen.getByRole("button", { name: reset }));
    const busy = screen.getByRole("button", { name: "Resetting…" });
    expect(busy.hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("status", { name: "Resetting context" })).toBeTruthy();
    await user.click(busy);
    expect(f.compact).toHaveBeenCalledExactlyOnceWith(
      { sessionId: scope === "global" ? CAKE_CHAT_SESSION_ID : projectChatSessionId("/project") },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(f.inspect).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(completed)).toBeNull();
    await act(async () => done.resolve());
    await screen.findByText(completed);
    await waitFor(() => expect(f.inspect).toHaveBeenCalledTimes(3));
    expect(screen.getByText("Manual")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Browse context" }).textContent).toContain(
      "≈8k/300k",
    );
    expect(screen.getByRole("button", { name: reset }).hasAttribute("disabled")).toBe(false);
  },
);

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
    await act(async () => done.resolve());
    f.publish(status);
    expect(screen.queryByLabelText("Project Chat turn paused")).toBeNull();
    expect(f.owner.conversationSessionStore.canSubmit).toBe(true);
  },
);

it("keeps compaction failure visible without a success or refresh, and permits an explicit retry", async () => {
  using f = fixture();
  f.compact.mockRejectedValueOnce(new Error("Memory preparation failed"));
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Browse context" }));
  await user.click(screen.getByRole("button", { name: "Model context" }));
  await screen.findByRole("button", { name: "Worktree preference" });
  await user.click(screen.getByRole("button", { name: "Reset context" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Memory preparation failed");
  expect(screen.queryByText("Context reset.")).toBeNull();
  expect(f.inspect).toHaveBeenCalledTimes(2);
  await user.click(screen.getByRole("button", { name: "Reset context" }));
  await screen.findByText("Context reset.");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(f.compact).toHaveBeenCalledTimes(2);
});

it("disables compaction during an active run and keeps an authorized action busy across closing and reopening", async () => {
  using f = fixture();
  f.publish(status, true);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Browse context" }));
  await user.click(screen.getByRole("button", { name: "Model context" }));
  await screen.findByRole("button", { name: "Worktree preference" });
  expect(screen.getByRole("button", { name: "Reset context" }).hasAttribute("disabled")).toBe(true);
  f.publish(status, false);
  const done = Promise.withResolvers<void>();
  f.compact.mockReturnValueOnce(done.promise);
  await user.click(screen.getByRole("button", { name: "Reset context" }));
  await user.click(screen.getByRole("button", { name: "Close context" }));
  expect(f.compact.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
  await user.click(screen.getByRole("button", { name: "Browse context" }));
  expect(screen.getByRole("button", { name: "Resetting…" }).hasAttribute("disabled")).toBe(true);
  await act(async () => done.resolve());
  await screen.findByText("Context reset.");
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
    expect(f.inspect.mock.calls.map(([input]) => input.kind)).toEqual([
      "topic-memory",
      "context-outline",
    ]);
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
    "Cache: Likely cold\nExpires: Expired\nNext: May reset context (cache)",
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
    "Cache: Unknown\nExpires: Unknown\nNext: Continue",
  );
  expect(f.compact).not.toHaveBeenCalled();
});

it("shows a limit-triggered reset despite warm cache and completed before/after detail", async () => {
  using f = fixture({ ...status, totalTokens: 300_000 });
  expect(
    screen.getByRole("button", { name: "Browse context" }).getAttribute("aria-description"),
  ).toContain("Next: Reset context (limit)");
  f.publish({
    ...status,
    lastSummary: { beforeTokens: 89_300, afterTokens: 45_000, reason: "limit", completedAt: at },
  });
  fireEvent.click(screen.getByRole("button", { name: "Browse context" }));
  fireEvent.click(screen.getByRole("button", { name: "Model context" }));
  await screen.findByRole("table", { name: "Context statistics" });
  for (const [label, value] of [
    [
      "Last context reset",
      new Date(at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }),
    ],
    ["Context change", "89,300 → 45,000"],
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
    /could not tell whether the provider still cached this chat/,
  );
});
