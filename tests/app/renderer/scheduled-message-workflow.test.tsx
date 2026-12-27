/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduledMessage } from "../../../src/contracts/scheduled-messages/scheduled-message-data";
import type { Client } from "../../../src/renderer/client/Client";
import { Chat } from "../../../src/renderer/components/chat";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { applyScheduledMessageUpdate } from "../../../src/renderer/reducers/ScheduledMessageReducer";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { queuePart, queueSessionId, renderQueue } from "./prompt-queue-workflow-fixture";

const sessionId = "session-one";
const messageId = "8de1a807-dc99-49ee-8d35-7a3ed20bef06";
const now = "2026-09-04T12:00:00.000Z";
const scheduled: ScheduledMessage = {
  id: messageId,
  targetSessionId: sessionId,
  text: "Check the build",
  sendAt: "2026-09-04T12:02:00.000Z",
  createdAt: now,
};

function renderScheduled(
  options: {
    initial?: boolean;
    failFirstCancel?: boolean;
    pendingCancel?: Client["scheduledMessages"]["cancel"];
  } = {},
) {
  let revision = 1;
  const schedule = vi.fn<Client["scheduledMessages"]["schedule"]>(async (input) => {
    const message = { ...input, id: messageId, createdAt: now };
    applyScheduledMessageUpdate(catalog, {
      _tag: "Event",
      revision: ++revision,
      event: { _tag: "Upserted", message },
    });
    return message;
  });
  const cancel = vi.fn<Client["scheduledMessages"]["cancel"]>(async (id, commandOptions) => {
    if (options.pendingCancel) return options.pendingCancel(id, commandOptions);
    if (options.failFirstCancel && cancel.mock.calls.length === 1)
      throw new Error("Scheduling service unavailable");
    applyScheduledMessageUpdate(catalog, {
      _tag: "Event",
      revision: ++revision,
      event: { _tag: "Removed", id },
    });
  });
  const fixture = createRendererStoreFixture({
    client: { scheduledMessages: { schedule, cancel } },
    projects: [projectRecord({ path: "/project", name: "Project" })],
    sessions: [sessionSummary({ sessionId, projectPath: "/project" })],
  });
  const session = fixture.root.sessionRegistry.load(sessionId, "/project");
  fixture.root.navigationStore.selectProjectSession(sessionId);
  fixture.root.projectWorkbenchStore.showLoadedSession(sessionId);
  applyConversationUpdate(fixture.models.projectConversation(sessionId, "/project"), {
    _tag: "Snapshot",
    revision: 1,
    snapshot: {
      sessionId,
      sessionFile: "/project/session-one.jsonl",
      parts: [],
      models: [],
      thinkingLevel: "off",
      availableThinkingLevels: ["off"],
      streaming: false,
      diagnostics: [],
      commands: [],
      compatibility: { resources: [], diagnostics: [] },
      extensionUi: { statuses: [] },
      tree: [],
    },
  });
  const catalog = fixture.models.scheduledMessageCatalog(sessionId);
  applyScheduledMessageUpdate(catalog, {
    _tag: "Snapshot",
    revision,
    messages: options.initial ? [scheduled] : [],
  });
  const view = render(
    <Chat
      store={session.conversationSessionStore.chatStore}
      embedded
      composerFocusEnabled={false}
    />,
  );
  return {
    user: userEvent.setup(),
    schedule,
    cancel,
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(now);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Scheduled message workflow", () => {
  it.each([
    { lanes: ["queued"] },
    { lanes: ["steering"] },
    { lanes: ["steering", "queued"] },
  ] as const)(
    "keeps schedules separate from the $lanes queue as counts change",
    async ({ lanes }) => {
      using fixture = renderQueue([], {});
      const catalog = fixture.models.scheduledMessageCatalog(queueSessionId);
      let revision = 0;
      const first = { ...scheduled, targetSessionId: queueSessionId };
      const second = {
        ...first,
        id: "6f0e3c43-9d0a-4f4e-8a55-0d5a3b7c2a11",
        text: "Another scheduled message",
      };
      const publishSchedules = (messages: ScheduledMessage[]) =>
        act(() =>
          applyScheduledMessageUpdate(catalog, {
            _tag: "Snapshot",
            revision: ++revision,
            messages,
          }),
        );
      const expectSchedulesOnly = (count: number) => {
        expect(screen.queryByRole("list", { name: "Queued prompts" })).toBeNull();
        expect(
          screen.getByRole("button", {
            name: count === 1 ? "1 scheduled message" : "2 scheduled messages",
          }).ariaExpanded,
        ).toBe("false");
        expect(screen.queryByRole("button", { name: /^Cancel scheduled message:/ })).toBeNull();
      };

      expect(screen.queryByRole("list", { name: "Queued prompts" })).toBeNull();
      publishSchedules([first]);
      expectSchedulesOnly(1);
      publishSchedules([first, second]);
      expectSchedulesOnly(2);
      const parts = lanes.map((lane, index) => queuePart(index + 1, `Message ${index}`, { lane }));
      fixture.publish(parts);
      const pending = screen.getByRole("list", { name: "Queued prompts" });
      const summary = screen.getByRole("button", { name: "2 scheduled messages" });
      expect(within(pending).getAllByRole("listitem")).toHaveLength(lanes.length);
      await fixture.user.click(summary);
      expect(summary.ariaExpanded).toBe("true");
      expect(screen.getAllByRole("button", { name: /^Cancel scheduled message:/ })).toHaveLength(2);
      expect(within(pending).getAllByRole("listitem")).toHaveLength(lanes.length);
      for (const lane of lanes) {
        const heading = within(pending).queryByText(lane === "queued" ? "Queued" : "Steering", {
          exact: true,
        });
        expect(Boolean(heading)).toBe(lanes.length > 1);
      }
      publishSchedules([]);
      expect(screen.queryByRole("button", { name: /scheduled message/ })).toBeNull();
      publishSchedules([first, second]);
      fixture.publish([]);
      expectSchedulesOnly(2);
      publishSchedules([first]);
      expectSchedulesOnly(1);
      publishSchedules([]);
      expect(screen.queryByRole("list", { name: "Queued prompts" })).toBeNull();
    },
  );

  it("schedules a follow-up from Chat, counts down, and removes it after cancellation", async () => {
    using fixture = renderScheduled();
    await fixture.user.type(screen.getByRole("combobox"), "/schedule 2m Check the build");
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    await fixture.user.click(await screen.findByRole("button", { name: "1 scheduled message" }));
    const list = screen.getByRole("list", { name: "Scheduled messages" });
    expect(screen.queryByRole("list", { name: "Queued prompts" })).toBeNull();
    expect(within(list).getByText("Check the build")).toBeDefined();
    expect(within(list).getByText("in 2:00")).toBeDefined();
    expect(screen.getByRole<HTMLTextAreaElement>("combobox").value).toBe("");
    expect(fixture.schedule).toHaveBeenCalledWith(
      {
        targetSessionId: sessionId,
        text: "Check the build",
        sendAt: scheduled.sendAt,
        createdBySessionId: sessionId,
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(within(list).getByText("in 1:00")).toBeDefined();
    await fixture.user.click(
      screen.getByRole("button", { name: "Cancel scheduled message: Check the build" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "1 scheduled message" })).toBeNull(),
    );
    expect(fixture.cancel).toHaveBeenCalledWith(
      messageId,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("keeps a scheduled message visible after failed cancellation and lets the user retry", async () => {
    using fixture = renderScheduled({ initial: true, failFirstCancel: true });
    await fixture.user.click(screen.getByRole("button", { name: "1 scheduled message" }));
    await fixture.user.click(
      screen.getByRole("button", { name: "Cancel scheduled message: Check the build" }),
    );
    expect(await screen.findByText("Scheduling service unavailable")).toBeDefined();
    expect(screen.getByRole("list", { name: "Scheduled messages" })).toBeDefined();
    await fixture.user.click(
      screen.getByRole("button", { name: "Cancel scheduled message: Check the build" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "1 scheduled message" })).toBeNull(),
    );
    expect(screen.queryByText("Scheduling service unavailable")).toBeNull();
    expect(fixture.cancel).toHaveBeenCalledTimes(2);
  });

  it("rejects an invalid schedule without sending it and preserves the command for correction", async () => {
    using fixture = renderScheduled();
    await fixture.user.type(screen.getByRole("combobox"), "/schedule 0s Check the build");
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    expect(
      await screen.findByText("Schedule time must be a valid future duration or ISO timestamp"),
    ).toBeDefined();
    expect(fixture.schedule).not.toHaveBeenCalled();
    expect(screen.getByRole<HTMLTextAreaElement>("combobox").value).toBe(
      "/schedule 0s Check the build",
    );
  });

  it("aborts an outstanding cancellation when the renderer closes without an unhandled late failure", async () => {
    let reject!: (error: Error) => void;
    const pending = new Promise<void>((_resolve, fail) => {
      reject = fail;
    });
    const fixture = renderScheduled({ initial: true, pendingCancel: () => pending });
    try {
      await fixture.user.click(screen.getByRole("button", { name: "1 scheduled message" }));
      await fixture.user.click(
        screen.getByRole("button", { name: "Cancel scheduled message: Check the build" }),
      );
      expect(fixture.cancel).toHaveBeenCalledTimes(1);
    } finally {
      fixture[Symbol.dispose]();
    }
    expect(fixture.cancel.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    await act(async () => {
      reject(new Error("offline"));
      await pending.catch(() => undefined);
    });
  });

  it("shows awaiting delivery across many intervals, then the consumption-relative next due time", async () => {
    using fixture = renderQueue([queuePart(1, "Check now", { lane: "steering" })], {});
    const catalog = fixture.models.scheduledMessageCatalog(queueSessionId);
    const pending = {
      ...scheduled,
      targetSessionId: queueSessionId,
      repeatEverySeconds: 120,
      pendingOccurrenceId: "occurrence",
    };
    act(() =>
      applyScheduledMessageUpdate(catalog, { _tag: "Snapshot", revision: 1, messages: [pending] }),
    );
    await fixture.user.click(screen.getByRole("button", { name: "1 scheduled message" }));
    const group = screen.getByRole("list", { name: "Scheduled messages" });
    expect(within(group).getByRole("listitem").textContent).toContain("Awaiting delivery");
    await act(async () => vi.advanceTimersByTime(60 * 60_000));
    expect(within(group).getByRole("timer").textContent).toBe("Awaiting delivery");
    const { pendingOccurrenceId: _, ...delivered } = pending;
    act(() =>
      applyScheduledMessageUpdate(catalog, {
        _tag: "Event",
        revision: 2,
        event: {
          _tag: "Upserted",
          message: { ...delivered, sendAt: new Date(Date.now() + 120_000).toISOString() },
        },
      }),
    );
    expect(within(group).getByRole("timer").textContent).toBe("in 2:00");
    expect(within(group).getByRole("listitem").textContent).not.toContain("Awaiting delivery");
  });

  it("opens schedules in due order outside both delivery lanes", async () => {
    using fixture = renderQueue(
      [
        queuePart(1, "Also check the failing lint job.", { lane: "steering" }),
        queuePart(2, "Then rebase onto main."),
      ],
      {},
    );
    act(() =>
      applyScheduledMessageUpdate(fixture.models.scheduledMessageCatalog(queueSessionId), {
        _tag: "Snapshot",
        revision: 1,
        messages: [
          {
            ...scheduled,
            id: "6f0e3c43-9d0a-4f4e-8a55-0d5a3b7c2a11",
            targetSessionId: queueSessionId,
            text: "Check the PR status",
            sendAt: "2026-09-04T12:02:41.000Z",
            repeatEverySeconds: 180,
          },
          {
            ...scheduled,
            targetSessionId: queueSessionId,
            text: "Review the build output",
            sendAt: "2026-09-04T12:00:15.000Z",
          },
        ],
      }),
    );
    const pending = screen.getByRole("list", { name: "Queued prompts" });
    expect(
      within(pending)
        .getAllByRole("group")
        .map((group) => group.ariaLabel),
    ).toEqual(["Steering", "Queued"]);
    const summary = screen.getByRole("button", { name: "2 scheduled messages" });
    expect(summary.ariaExpanded).toBe("false");
    expect(screen.queryByRole("list", { name: "Scheduled messages" })).toBeNull();

    await fixture.user.click(summary);
    expect(summary.ariaExpanded).toBe("true");
    const group = screen.getByRole("list", { name: "Scheduled messages" });
    const rows = within(group).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "Review the build outputin 0:15",
      "Check the PR statusevery 3min 2:41",
    ]);
    await act(async () => vi.advanceTimersByTime(15_000));
    expect(rows[0]?.textContent).toBe("Review the build outputSending…");
    await fixture.user.click(summary);
    expect(screen.queryByRole("list", { name: "Scheduled messages" })).toBeNull();
  });
});
