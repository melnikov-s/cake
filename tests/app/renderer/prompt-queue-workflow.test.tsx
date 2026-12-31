/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CleanedMessage } from "../../../src/contracts/conversations/message-cleanup";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { Client } from "../../../src/renderer/client/Client";
import { queuePart, queueSessionId, renderQueue } from "./prompt-queue-workflow-fixture";
import { renderChatSurface } from "./chat-surface-workflow-fixture";
import { ContextIcon } from "../../../src/renderer/components/ui/icons";
import { applyScheduledMessageUpdate } from "../../../src/renderer/reducers/ScheduledMessageReducer";
import { inMessage } from "./message-queries";

const turnId = TurnId.make("10000000-0000-4000-8000-000000000001");
const commandOptions = expect.objectContaining({ signal: expect.any(AbortSignal) });
function queuedTexts() {
  return within(screen.getByRole("list", { name: "Queued prompts" }))
    .getAllByRole("listitem")
    .map((item) => within(item).getByRole("button", { name: /^View queued message:/ }).textContent);
}
const messagesName = /\b\d+ messages?(,|$)/;
/** The list of messages from others, opened if it is closed. */
function messageRows() {
  const button = screen.getByRole("button", { name: messagesName });
  if (button.getAttribute("aria-expanded") === "false") fireEvent.click(button);
  return within(screen.getByRole("region", { name: "Messages from other sessions" })).getAllByRole(
    "listitem",
  );
}
const messageTexts = () =>
  messageRows().map(
    (item) => within(item).getByRole("button", { name: /^View queued message:/ }).textContent,
  );
async function enqueue(fixture: ReturnType<typeof renderQueue>, text: string) {
  await fixture.user.type(screen.getByRole("combobox"), text);
  await fixture.user.click(screen.getByRole("button", { name: "Send" }));
}
afterEach(cleanup);

// Real Root/Models/Chat and delivery policy, with typed SessionChats authority
// snapshots. Pi queue execution/abort/command semantics stay in service tests.
describe("Prompt queue workflow", () => {
  it("reveals Pause by holding Stop without stopping, and resuming in the queue leaves a draft untouched", async () => {
    const first = queuePart(1, "First waiting");
    const second = queuePart(2, "Second waiting");
    const parts = [first, second];
    const abort = vi.fn<Client["sessionChats"]["abort"]>().mockResolvedValue(undefined);
    const setQueuePaused = vi.fn<Client["sessionChats"]["setQueuePaused"]>(async ({ paused }) => {
      fixture.publish(parts, true, paused);
    });
    using fixture = renderChatSurface({
      parts,
      snapshot: { streaming: true },
      client: { sessionChats: { abort, setQueuePaused } },
    });
    const stop = screen.getByRole("button", { name: "Stop" });
    vi.useFakeTimers();
    try {
      fireEvent(
        stop,
        Object.assign(new MouseEvent("pointerdown", { bubbles: true, button: 0 }), {
          isPrimary: true,
        }),
      );
      act(() => vi.advanceTimersByTime(500));
      fireEvent.pointerUp(stop);
      fireEvent.click(stop, { detail: 1 });
    } finally {
      vi.useRealTimers();
    }
    expect(abort).not.toHaveBeenCalled();
    expect(setQueuePaused).not.toHaveBeenCalled();
    await fixture.user.click(await screen.findByRole("menuitem", { name: "Pause queue" }));
    expect(setQueuePaused).toHaveBeenCalledWith(
      { sessionId: queueSessionId, paused: true },
      commandOptions,
    );
    expect(queuedTexts()).toEqual([first.text, second.text]);
    const input = screen.getByRole("combobox") as HTMLTextAreaElement;
    await fixture.user.type(input, "Unsent draft");
    expect(setQueuePaused).toHaveBeenCalledTimes(1);
    await fixture.user.click(screen.getByRole("button", { name: "Resume queue" }));
    expect(setQueuePaused).toHaveBeenLastCalledWith(
      { sessionId: queueSessionId, paused: false },
      commandOptions,
    );
    expect(input.value).toBe("Unsent draft");
    expect(abort).not.toHaveBeenCalled();
  });

  it("opens Pause from the keyboard and keeps ordinary Stop available while paused", async () => {
    const parts = [queuePart(1, "Waiting")];
    const abort = vi.fn<Client["sessionChats"]["abort"]>(async () =>
      fixture.publish(parts, false, true),
    );
    const setQueuePaused = vi.fn<Client["sessionChats"]["setQueuePaused"]>(async ({ paused }) =>
      fixture.publish(parts, true, paused),
    );
    using fixture = renderChatSurface({
      parts,
      snapshot: { streaming: true },
      client: { sessionChats: { abort, setQueuePaused } },
    });
    const stop = screen.getByRole("button", { name: "Stop" });
    act(() => stop.focus());
    await fixture.user.keyboard("{ArrowUp}");
    const pause = await screen.findByRole("menuitem", { name: "Pause queue" });
    await waitFor(() => expect(document.activeElement).toBe(pause));
    await fixture.user.keyboard("{Enter}");
    expect(abort).not.toHaveBeenCalled();
    await fixture.user.click(screen.getByRole("button", { name: "Stop" }));
    expect(abort).toHaveBeenCalledOnce();
    expect(setQueuePaused).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Resume queue" })).toBeDefined();
    expect(queuedTexts()).toEqual(["Waiting"]);
  });

  it.each([true, false])("honors Pause while processing (already paused: %s)", async (paused) => {
    const parts = [queuePart(1, "First waiting"), queuePart(2, "Second waiting")];
    const result = Promise.withResolvers<CleanedMessage>();
    const postProcessPrompt = vi.fn(() => result.promise);
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>().mockResolvedValue(turnId);
    const reorderQueuedMessage = vi.fn<Client["sessionChats"]["reorderQueuedMessage"]>();
    using fixture = renderChatSurface({
      parts,
      snapshot: { streaming: true, queuePaused: paused },
      postProcessOnSend: true,
      client: { workspaces: { postProcessPrompt }, sessionChats: { prompt, reorderQueuedMessage } },
    });
    await fixture.user.type(screen.getByRole("combobox"), "New input here");
    await fixture.user.keyboard("{Enter}");
    expect(screen.getByText("Processing…")).toBeTruthy();
    // Past a paused queue it is steering, which has its own lane.
    expect(queuedTexts()).toEqual(
      paused
        ? ["New input here", "First waiting", "Second waiting"]
        : ["First waiting", "Second waiting", "New input here"],
    );
    expect(screen.queryByRole("group", { name: "Steering" }) !== null).toBe(paused);
    expect(prompt).not.toHaveBeenCalled();
    await fixture.user.click(screen.getByRole("button", { name: "Move up: Second waiting" }));
    expect(reorderQueuedMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ position: 1 }),
      commandOptions,
    );
    if (!paused) fixture.publish(parts, true, true);
    await act(async () => result.resolve({ text: "Processed input", comments: [] }));
    await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
    expect(prompt.mock.calls[0]?.[0]).toMatchObject({ text: "Processed input" });
    expect(prompt.mock.calls[0]?.[0].skipPausedQueue).toBe(paused ? true : undefined);
  });

  it.each(["Enter", "Send"] as const)(
    "submits once through the non-steering composer path via %s while paused",
    async (via) => {
      const parts = [queuePart(1, "Waiting")];
      const prompt = vi.fn<Client["sessionChats"]["prompt"]>().mockResolvedValue(turnId);
      const steer = vi.fn<Client["sessionChats"]["steerQueuedMessage"]>();
      const sendNow = vi.fn<Client["sessionChats"]["sendQueuedMessageNow"]>();
      using fixture = renderChatSurface({
        parts,
        snapshot: { streaming: via === "Enter", queuePaused: true },
        client: {
          sessionChats: { prompt, steerQueuedMessage: steer, sendQueuedMessageNow: sendNow },
        },
      });
      const input = screen.getByRole("combobox") as HTMLTextAreaElement;
      await fixture.user.type(input, "New priority");
      expect(prompt).not.toHaveBeenCalled();
      if (via === "Enter") await fixture.user.keyboard("{Enter}");
      else await fixture.user.click(screen.getByRole("button", { name: "Send" }));
      expect(prompt).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          sessionId: queueSessionId,
          text: "New priority",
          skipPausedQueue: true,
        }),
        commandOptions,
      );
      fixture.publish(
        [queuePart(2, "New priority", { turnId, lane: "steering" }), ...parts],
        true,
        true,
      );
      expect(queuedTexts()).toEqual(["New priority", "Waiting"]);
      await fixture.user.click(input);
      await fixture.user.keyboard("{Enter}{Enter}");
      expect(steer).not.toHaveBeenCalled();
      expect(sendNow).not.toHaveBeenCalled();
    },
  );

  it("turns Pause into Resume in the Stop options, and says why it can't pause without messages", async () => {
    const setQueuePaused = vi.fn<Client["sessionChats"]["setQueuePaused"]>(async ({ paused }) =>
      fixture.publish([queuePart(1, "Waiting")], true, paused),
    );
    using fixture = renderChatSurface({
      parts: [],
      snapshot: { streaming: true },
      client: { sessionChats: { setQueuePaused } },
    });
    const stop = screen.getByRole("button", { name: "Stop" });
    act(() => stop.focus());
    await fixture.user.keyboard("{ArrowUp}");
    const options = within(await screen.findByRole("menu", { name: "Stop options" }));
    const pause = options.getByRole("menuitem", { name: "Pause queue" });
    await waitFor(() => expect(document.activeElement).toBe(pause));
    expect(pause.getAttribute("aria-disabled")).toBe("true");
    expect(pause.getAttribute("aria-description")).toBe("No messages waiting");
    await fixture.user.hover(pause);
    expect((await screen.findByRole("tooltip")).textContent).toBe("No messages waiting");
    await fixture.user.click(pause);
    expect(setQueuePaused).not.toHaveBeenCalled();

    // The options stay open while the first message arrives.
    fixture.publish([queuePart(1, "Waiting")], true);
    expect(pause.getAttribute("aria-disabled")).toBeNull();
    expect(pause.getAttribute("aria-description")).toBeNull();
    await fixture.user.click(pause);
    expect(setQueuePaused).toHaveBeenLastCalledWith(
      expect.objectContaining({ paused: true }),
      commandOptions,
    );
    expect(document.activeElement).toBe(stop);
    await fixture.user.keyboard("{ArrowUp}");
    expect(screen.queryByRole("menuitem", { name: "Pause queue" })).toBeNull();
    await fixture.user.click(await screen.findByRole("menuitem", { name: "Resume queue" }));
    expect(setQueuePaused).toHaveBeenLastCalledWith(
      expect.objectContaining({ paused: false }),
      commandOptions,
    );
    expect(screen.queryByText("Queue paused")).toBeNull();
  });

  it("offers one Resume for a paused queue, also when only messages from others wait", async () => {
    const setQueuePaused = vi.fn<Client["sessionChats"]["setQueuePaused"]>().mockResolvedValue();
    using fixture = renderChatSurface({
      parts: [queuePart(1, "Mine"), queuePart(2, "Agent follow-up", { agent: true })],
      snapshot: { queuePaused: true },
      client: { sessionChats: { setQueuePaused } },
    });
    expect(screen.getByText("Queue paused")).toBeDefined();
    expect(queuedTexts()).toEqual(["Mine"]);
    expect(screen.getAllByRole("button", { name: "Resume queue" })).toHaveLength(1);
    fixture.publish([queuePart(2, "Agent follow-up", { agent: true })], false, true);
    expect(screen.queryByRole("list", { name: "Queued prompts" })).toBeNull();
    expect(messageTexts()).toEqual(["Agent follow-up"]);
    expect(screen.getByText("Queue paused")).toBeDefined();
    await fixture.user.click(screen.getByRole("button", { name: "Resume queue" }));
    expect(setQueuePaused).toHaveBeenCalledExactlyOnceWith(
      { sessionId: queueSessionId, paused: false },
      commandOptions,
    );
    fixture.publish([], false, false);
    expect(screen.queryByText("Queue paused")).toBeNull();
  });

  it("stops after the step from the Stop options, shows it, and takes it back", async () => {
    const abort = vi.fn<Client["sessionChats"]["abort"]>().mockResolvedValue(undefined);
    const stopAfterStep = vi.fn<Client["sessionChats"]["stopAfterStep"]>(async ({ stop }) =>
      fixture.publish([], true, false, { stopsAfterStep: stop }),
    );
    using fixture = renderChatSurface({
      snapshot: { streaming: true, stopsAfterStep: false },
      client: { sessionChats: { abort, stopAfterStep } },
    });
    const stop = () => screen.getByRole("button", { name: "Stop" });
    const choose = async (name: string) => {
      fireEvent.contextMenu(stop());
      await fixture.user.click(await screen.findByRole("menuitem", { name }));
    };
    await choose("Stop after this step");
    expect(stopAfterStep).toHaveBeenLastCalledWith(
      { sessionId: queueSessionId, stop: true },
      commandOptions,
    );
    expect(screen.getByRole("status", { name: "" }).textContent).toBe("Stops after this step");
    await fixture.user.click(screen.getByRole("button", { name: "Keep going" }));
    expect(stopAfterStep).toHaveBeenLastCalledWith(
      { sessionId: queueSessionId, stop: false },
      commandOptions,
    );
    expect(screen.queryByText("Stops after this step")).toBeNull();

    await choose("Stop after this step");
    fireEvent.contextMenu(stop());
    expect(await screen.findByRole("menuitem", { name: "Keep going" })).toBeDefined();
    await fixture.user.keyboard("{Escape}");
    // A draft doesn't take away the way to stop at once.
    await fixture.user.type(screen.getByRole("combobox"), "Next");
    expect(abort).not.toHaveBeenCalled();
    await fixture.user.click(stop());
    expect(abort).toHaveBeenCalledOnce();
    fixture.publish([], false, false, { stopsAfterStep: false });
    expect(screen.queryByText("Stops after this step")).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });

  it("doesn't offer to stop after the step when the agent can't do that", async () => {
    using _ = renderChatSurface({ snapshot: { streaming: true } });
    fireEvent.contextMenu(screen.getByRole("button", { name: "Stop" }));
    expect(await screen.findByRole("menuitem", { name: "Pause queue" })).toBeDefined();
    expect(screen.getAllByRole("menuitem")).toHaveLength(1);
  });

  it("keeps the list open while its only message moves to the steering lane", async () => {
    const waiting = queuePart(1, "Agent follow-up", { agent: true });
    const settled = Promise.withResolvers<void>();
    const steerQueuedMessage = vi.fn<Client["sessionChats"]["steerQueuedMessage"]>(async () => {
      await settled.promise;
      return { steering: [], followUp: [] };
    });
    using fixture = renderQueue([waiting], { sessionChats: { steerQueuedMessage } });
    expect(messageTexts()).toEqual(["Agent follow-up"]);
    const region = screen.getByRole("region", { name: "Messages from other sessions" });
    await fixture.user.click(
      within(region).getByRole("button", { name: "Send now as steering: Agent follow-up" }),
    );
    // Pi removes the message from one lane before it appears in the other.
    fixture.publish([]);
    expect(region.hidden).toBe(false);
    expect(within(region).getAllByRole("listitem")).toHaveLength(1);
    fixture.publish([
      { ...queuePart(1, "Agent follow-up", { agent: true, lane: "steering" }), id: "moved" },
    ]);
    expect(within(region).getAllByRole("listitem")).toHaveLength(1);
    await act(async () => settled.resolve());
    expect(
      within(region).getByRole("button", { name: "Cancel steering: Agent follow-up" }),
    ).toBeDefined();
    fixture.publish([]);
    expect(screen.queryByRole("button", { name: messagesName })).toBeNull();
  });

  it.each(["steering", "queued"] as const)(
    "shows typed provenance in the read-only action slot for %s items",
    (lane) => {
      const text = "Background subagent complete: Audit";
      const report = queuePart(1, text, { lane, report: true });
      const human = queuePart(2, text, { lane });
      const routed = queuePart(3, "Review result", { lane, agent: true });
      const update = {
        ...queuePart(4, "Sender-authored update", { lane }),
        agentSource: { title: "Reviewer", href: "cake://session/reviewer" },
      };
      Object.assign(update.queuedInput!, { internal: "AgentUpdate" });
      const automatic = queuePart(5, "Workboard entries #1", { lane });
      Object.assign(automatic.queuedInput!, { internal: "WorkboardDelivery" });
      const scheduled = {
        ...queuePart(6, "Scheduled by me", { lane }),
        scheduled: {
          version: 1 as const,
          id: "10000000-0000-4000-8000-000000000001",
          createdAt: "2026-01-01T00:00:00Z",
          sendAt: "2026-01-02T00:00:00Z",
        },
      };
      const attention = queuePart(7, "Needs attention: Review merge fix (+1 report)", { lane });
      Object.assign(attention.queuedInput!, { internal: "AttentionItem" });
      using fixture = renderQueue(
        [report, human, routed, update, automatic, scheduled, attention],
        {},
      );
      const own = within(screen.getByRole("list", { name: "Queued prompts" })).getAllByRole(
        "listitem",
      );
      const others = messageRows();
      expect([own.length, others.length]).toEqual([3, 4]);
      const rows = [others[0], own[0], others[1], others[2], others[3], own[1], own[2]];
      for (const index of [0, 2, 3]) {
        const indicator = within(rows[index]!).getByRole("img", {
          name: "Agent-generated message",
        });
        expect(indicator.title).toBe("Agent-generated message");
        expect(indicator.closest("button")).toBeNull();
        expect(indicator.nextElementSibling?.getAttribute("aria-label")).toBe(
          `Cancel ${lane === "steering" ? "steering" : "queued message"}: ${[report, human, routed, update][index]!.text}`,
        );
        expect(
          within(rows[index]!).queryByRole("button", { name: /^Edit queued prompt:/ }),
        ).toBeNull();
      }
      expect(within(rows[1]!).queryByRole("img")).toBeNull();
      expect(
        within(rows[1]!).getByRole("button", { name: `Edit queued prompt: ${text}` }),
      ).toBeDefined();
      const automaticMarker = within(rows[4]!).getByRole("img", {
        name: "Automatic update from Cake",
      });
      expect(automaticMarker.title).toBe("Automatic update from Cake");
      expect(within(rows[5]!).queryByRole("img", { name: "Agent-generated message" })).toBeNull();
      // An opened attention item names its to-do and is marked as attention, read-only.
      expect(
        within(rows[6]!).getByRole("button", {
          name: "View queued message: Needs attention: Review merge fix (+1 report)",
        }),
      ).toBeDefined();
      const attentionMarker = within(rows[6]!).getByRole("img", { name: "Needs attention item" });
      expect(attentionMarker.title).toBe("Needs attention item");
      expect(attentionMarker.closest("button")).toBeNull();
      expect(within(rows[6]!).queryByRole("button", { name: /^Edit queued prompt:/ })).toBeNull();
      // Neither marker reuses the context meter's layered glyph.
      const contextGlyph = render(<ContextIcon />).container.innerHTML;
      for (const marker of [automaticMarker, attentionMarker])
        expect(marker.innerHTML).not.toBe(contextGlyph);
      expect(automaticMarker.innerHTML).not.toBe(attentionMarker.innerHTML);
      fixture.publish([human]);
      expect(screen.queryByRole("img", { name: "Agent-generated message" })).toBeNull();
      expect(screen.queryByRole("button", { name: messagesName })).toBeNull();
      expect(screen.getByRole("button", { name: `Edit queued prompt: ${text}` })).toBeDefined();
    },
  );

  it.each(["steering", "queued"] as const)(
    "omits headings for one or several %s items, including type transitions",
    (lane) => {
      using fixture = renderQueue([], {});
      expect(screen.queryByRole("list", { name: "Queued prompts" })).toBeNull();
      const first = queuePart(1, "First message", { lane });
      const second = queuePart(2, "Second message", { lane });
      const otherLane = lane === "queued" ? "steering" : "queued";
      const other = queuePart(3, "Other type", { lane: otherLane });
      const expectSingleType = (texts: string[]) => {
        const list = screen.getByRole("list", { name: "Queued prompts" });
        expect(within(list).queryByText("Queued", { exact: true })).toBeNull();
        expect(within(list).queryByText("Steering", { exact: true })).toBeNull();
        expect(queuedTexts()).toEqual(texts);
      };

      fixture.publish([first]);
      expectSingleType([first.text]);
      fixture.publish([first, second]);
      expectSingleType([first.text, second.text]);
      fixture.publish([first, second, other]);
      const list = screen.getByRole("list", { name: "Queued prompts" });
      expect(within(list).getByText("Queued", { exact: true })).toBeDefined();
      expect(within(list).getByText("Steering", { exact: true })).toBeDefined();
      fixture.publish([first, second]);
      expectSingleType([first.text, second.text]);
      fixture.publish([other]);
      expectSingleType([other.text]);
      fixture.publish([]);
      expect(screen.queryByRole("list", { name: "Queued prompts" })).toBeNull();
    },
  );

  it.each(["steering", "queued"] as const)(
    "labels mixed lanes and hides the remaining heading when cancelling %s first",
    async (removeFirst) => {
      const steering = queuePart(1, "Steer this", { lane: "steering" });
      const queued = queuePart(2, "Do this later");
      const first = removeFirst === "steering" ? steering : queued;
      const remaining = removeFirst === "steering" ? queued : steering;
      const remainingLabel = removeFirst === "steering" ? "Queued" : "Steering";
      const removedLabel = removeFirst === "steering" ? "Steering" : "Queued";
      const remove = vi
        .fn<Client["sessionChats"]["removeQueuedMessage"]>()
        .mockImplementationOnce(async () => fixture.publish([remaining]))
        .mockImplementationOnce(async () => fixture.publish([]));
      using fixture = renderQueue([], { sessionChats: { removeQueuedMessage: remove } });
      expect(screen.queryByRole("list", { name: "Queued prompts" })).toBeNull();
      expect(screen.queryByRole("group", { name: "Steering" })).toBeNull();
      expect(screen.queryByRole("group", { name: "Queued" })).toBeNull();

      fixture.publish([steering, queued]);
      const list = screen.getByRole("list", { name: "Queued prompts" });
      expect(
        within(list)
          .getAllByRole("group")
          .map((group) => group.getAttribute("aria-label")),
      ).toEqual(["Steering", "Queued"]);
      expect(within(list).getByText("Steering", { exact: true })).toBeDefined();
      expect(within(list).getByText("Queued", { exact: true })).toBeDefined();
      expect(screen.getByRole("group", { name: "Queued" }).classList.contains("border-t")).toBe(
        true,
      );

      await fixture.user.click(
        screen.getByRole("button", {
          name: `Cancel ${removeFirst === "steering" ? "steering" : "queued message"}: ${first.text}`,
        }),
      );
      expect(screen.queryByRole("group", { name: removedLabel })).toBeNull();
      expect(within(list).queryByText(removedLabel, { exact: true })).toBeNull();
      const group = screen.getByRole("group", { name: remainingLabel });
      expect(within(group).queryByText(remainingLabel, { exact: true })).toBeNull();
      expect(within(list).getAllByRole("group")).toHaveLength(1);
      expect(group.classList.contains("border-t")).toBe(false);
      expect(group.classList.contains("pt-2")).toBe(false);
      expect(queuedTexts()).toEqual([remaining.text]);

      await fixture.user.click(
        screen.getByRole("button", {
          name: `Cancel ${remaining.deliveryState === "steering" ? "steering" : "queued message"}: ${remaining.text}`,
        }),
      );
      expect(screen.queryByRole("list", { name: "Queued prompts" })).toBeNull();
      expect(screen.queryByRole("group", { name: "Steering" })).toBeNull();
      expect(screen.queryByRole("group", { name: "Queued" })).toBeNull();
      expect(remove.mock.calls.map(([input]) => input)).toEqual([
        { sessionId: queueSessionId, partId: first.id },
        { sessionId: queueSessionId, partId: remaining.id },
      ]);
    },
  );

  it.each([false, true])(
    "keeps text and an attachment together through pending admission, queueing, steering (%s), and delivery",
    async (promote) => {
      const text = "Review this attached log";
      const log = "QUEUED_LOG\n" + "details\n".repeat(50);
      const name = "Pasted text · 52 lines";
      const reference = {
        kind: "input" as const,
        id: "20000000-0000-4000-8000-000000000001",
        name,
        mimeType: "text/plain",
        byteLength: new TextEncoder().encode(log).byteLength,
      };
      const queued = queuePart(1, text, { attachments: [reference] });
      let release!: () => void;
      const admission = new Promise<void>((resolve) => {
        release = resolve;
      });
      const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () => {
        await admission;
        return turnId;
      });
      const steer = vi.fn<Client["sessionChats"]["steerQueuedMessage"]>(async () => {
        fixture.publish([{ ...queued, deliveryState: "steering" }], true);
        return { steering: [text], followUp: [] };
      });
      using fixture = renderChatSurface({
        snapshot: { streaming: true },
        client: { sessionChats: { prompt, steerQueuedMessage: steer } },
      });
      await fixture.user.click(screen.getByRole("combobox"));
      await fixture.user.paste(log);
      await fixture.user.type(screen.getByRole("combobox"), text);
      await fixture.user.click(screen.getByRole("button", { name: "Send" }));
      expect(prompt).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          text,
          attachments: [{ kind: "text", name, text: log }],
        }),
        commandOptions,
      );
      const conversation = () => within(screen.getByLabelText("Conversation"));
      expect(conversation().queryByText(name, { exact: true })).toBeNull();
      expect(conversation().queryByText(text, { exact: true })).toBeNull();
      expect(queuedTexts()).toEqual([text]);
      const composer = screen.getByRole<HTMLTextAreaElement>("combobox");
      expect(composer.value).toBe("");
      expect(screen.queryByRole("button", { name: /^Remove Pasted text/ })).toBeNull();
      // Even an identical newly typed draft is not owned by the earlier admission.
      await fixture.user.type(composer, text);
      const queue = within(screen.getByRole("list", { name: "Queued prompts" }));
      expect(queue.getByRole("status").textContent).toBe("Queueing…");
      fixture.publish([queued], true);
      await act(async () => {
        release();
        await admission;
      });
      expect(composer.value).toBe(text);
      expect(screen.queryByRole("button", { name: /^Remove Pasted text/ })).toBeNull();
      expect(queuedTexts()).toEqual([text]);
      expect(conversation().queryByText(name, { exact: true })).toBeNull();
      if (promote) {
        await fixture.user.click(
          screen.getByRole("button", { name: `Send now as steering: ${text}` }),
        );
        expect(steer).toHaveBeenCalledExactlyOnceWith(
          { sessionId: queueSessionId, partId: queued.id },
          commandOptions,
        );
        expect(queue.getByRole("status").textContent).toBe("Waiting for agent");
        expect(conversation().queryByText(name, { exact: true })).toBeNull();
      }
      fixture.publish(
        [
          {
            id: "delivered-text",
            entryId: "delivered",
            kind: "text",
            role: "user",
            text,
            status: "complete",
          },
          {
            id: "delivered-input",
            kind: "attachment",
            name,
            mediaType: "text/plain",
            attachmentKind: "file",
            inputReference: reference,
          },
        ],
        true,
      );
      expect(screen.queryByRole("list", { name: "Queued prompts" })).toBeNull();
      expect(conversation().getAllByText(text, inMessage)).toHaveLength(1);
      expect(conversation().getAllByText(name, { exact: true })).toHaveLength(1);
      expect(prompt).toHaveBeenCalledOnce();
    },
  );

  it("reorders and cancels authority-projected commands without offering message-only actions", async () => {
    const next = queuePart(1, "Next task");
    const command = queuePart(2, "/toolprune", { command: "/toolprune" });
    const reorder = vi.fn<Client["sessionChats"]["reorderQueuedMessage"]>(async () =>
      fixture.publish([command, next]),
    );
    const remove = vi.fn<Client["sessionChats"]["removeQueuedMessage"]>(async () =>
      fixture.publish([next]),
    );
    using fixture = renderQueue([next, command], {
      sessionChats: { reorderQueuedMessage: reorder, removeQueuedMessage: remove },
    });
    expect(screen.getByRole("button", { name: "Send now as steering: Next task" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Edit queued prompt: Next task" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Send now as steering: /toolprune" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit queued prompt: /toolprune" })).toBeNull();
    await fixture.user.click(screen.getByRole("button", { name: "Move up: /toolprune" }));
    expect(queuedTexts()).toEqual(["/toolprune", "Next task"]);
    expect(reorder).toHaveBeenCalledExactlyOnceWith(
      { sessionId: queueSessionId, itemId: command.queuedInput!.itemId, position: 1 },
      commandOptions,
    );
    await fixture.user.click(
      screen.getByRole("button", { name: "Cancel queued message: /toolprune" }),
    );
    expect(queuedTexts()).toEqual(["Next task"]);
    expect(remove).toHaveBeenCalledExactlyOnceWith(
      { sessionId: queueSessionId, partId: command.id },
      commandOptions,
    );
  });

  it("keeps agent/user ordering lane-local and follows promotion and individual cancellation", async () => {
    const first = queuePart(1, "First steer", { lane: "steering" });
    const agentSteer = queuePart(2, "Agent steer", { lane: "steering", agent: true });
    const agent = queuePart(3, "Agent queued", { agent: true });
    const user = queuePart(4, "User queued");
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () => {
      fixture.publish([first, agentSteer, agent, user]);
      return turnId;
    });
    const reorder = vi
      .fn<Client["sessionChats"]["reorderQueuedMessage"]>()
      .mockImplementationOnce(async () => fixture.publish([first, agentSteer, user, agent]))
      .mockImplementationOnce(async () => fixture.publish([agentSteer, first, user, agent]));
    const promoted = { ...agent, deliveryState: "steering" as const };
    const steer = vi.fn<Client["sessionChats"]["steerQueuedMessage"]>(async () =>
      fixture.publish([agentSteer, first, promoted, user]),
    );
    const remove = vi.fn<Client["sessionChats"]["removeQueuedMessage"]>(async () =>
      fixture.publish([agentSteer, first, user]),
    );
    using fixture = renderQueue([first, agentSteer, agent], {
      sessionChats: {
        prompt,
        reorderQueuedMessage: reorder,
        steerQueuedMessage: steer,
        removeQueuedMessage: remove,
      },
    });
    await enqueue(fixture, "User queued");
    expect(queuedTexts()).toEqual(["First steer", "User queued"]);
    expect(messageTexts()).toEqual(["Agent steer", "Agent queued"]);
    await fixture.user.click(screen.getByRole("button", { name: "Move up: User queued" }));
    messageRows();
    await fixture.user.click(screen.getByRole("button", { name: "Move up: Agent steer" }));
    // Both lists share each lane, so a position also counts the rows of the other list.
    expect(queuedTexts()).toEqual(["First steer", "User queued"]);
    expect(messageTexts()).toEqual(["Agent steer", "Agent queued"]);
    expect(reorder.mock.calls.map(([input]) => input)).toEqual([
      { sessionId: queueSessionId, itemId: user.queuedInput!.itemId, position: 1 },
      { sessionId: queueSessionId, itemId: agentSteer.queuedInput!.itemId, position: 1 },
    ]);
    expect(screen.getByRole("button", { name: "Move up: User queued" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(screen.getByRole("button", { name: "Move down: First steer" })).toHaveProperty(
      "disabled",
      true,
    );
    await fixture.user.click(
      screen.getByRole("button", { name: "Send now as steering: Agent queued" }),
    );
    expect(steer).toHaveBeenCalledExactlyOnceWith(
      { sessionId: queueSessionId, partId: agent.id },
      commandOptions,
    );
    expect(
      screen
        .getAllByRole("group", { name: "Steering" })
        .flatMap((group) => within(group).getAllByRole("listitem")),
    ).toHaveLength(3);
    expect(queuedTexts()).toEqual(["First steer", "User queued"]);
    expect(messageTexts()).toEqual(["Agent steer", "Agent queued"]);
    expect(screen.getAllByRole("button", { name: "Cancel steering: Agent queued" })).toHaveLength(
      1,
    );
    await fixture.user.click(screen.getByRole("button", { name: "Cancel steering: Agent queued" }));
    expect(remove).toHaveBeenCalledExactlyOnceWith(
      { sessionId: queueSessionId, partId: agent.id },
      commandOptions,
    );
    expect(queuedTexts()).toEqual(["First steer", "User queued"]);
    expect(messageTexts()).toEqual(["Agent steer"]);
  });

  it.each([
    [
      "a queued worker report",
      queuePart(3, "Background subagent complete: Audit", { report: true }),
    ],
    [
      "steering from another session",
      queuePart(3, "Agent steer", { lane: "steering", agent: true }),
    ],
  ])(
    "escalates the user's own message on empty Enter when %s is ahead of it",
    async (_label, other) => {
      const own = queuePart(4, "My follow-up", { turnId });
      const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () => {
        fixture.publish([other, own]);
        return turnId;
      });
      const steer = vi.fn<Client["sessionChats"]["steerQueuedMessage"]>(async () =>
        fixture.publish([other, { ...own, deliveryState: "steering" }]),
      );
      const sendNow = vi.fn<Client["sessionChats"]["sendQueuedMessageNow"]>(async () =>
        fixture.publish([other]),
      );
      using fixture = renderQueue([other], {
        sessionChats: { prompt, steerQueuedMessage: steer, sendQueuedMessageNow: sendNow },
      });
      const composer = screen.getByRole("combobox");
      await fixture.user.type(composer, "My follow-up");
      await fixture.user.keyboard("{Enter}");
      await waitFor(() => expect(queuedTexts()).toEqual(["My follow-up"]));
      await fixture.user.keyboard("{Enter}");
      expect(steer).toHaveBeenCalledExactlyOnceWith(
        { sessionId: queueSessionId, partId: own.id },
        commandOptions,
      );
      await fixture.user.keyboard("{Enter}");
      expect(sendNow).toHaveBeenCalledExactlyOnceWith(
        { sessionId: queueSessionId, partId: own.id },
        commandOptions,
      );
      expect(screen.queryByRole("list", { name: "Queued prompts" })).toBeNull();
      expect(messageTexts()).toEqual([other.text]);
      expect(prompt).toHaveBeenCalledOnce();
    },
  );

  it("never escalates another sender's row while the user's own message awaits its queue row", async () => {
    const report = queuePart(3, "Background subagent complete: Audit", { report: true });
    const own = queuePart(4, "My follow-up", { turnId });
    // Admission returns before the runtime projects the queued row.
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () => turnId);
    const steer = vi.fn<Client["sessionChats"]["steerQueuedMessage"]>();
    using fixture = renderQueue([report], {
      sessionChats: { prompt, steerQueuedMessage: steer },
    });
    await fixture.user.type(screen.getByRole("combobox"), "My follow-up");
    await fixture.user.keyboard("{Enter}");
    await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
    expect(queuedTexts()).toEqual(["My follow-up"]);
    await fixture.user.keyboard("{Enter}");
    expect(steer).not.toHaveBeenCalled();
    fixture.publish([report, own]);
    await fixture.user.keyboard("{Enter}");
    expect(steer).toHaveBeenCalledExactlyOnceWith(
      { sessionId: queueSessionId, partId: own.id },
      commandOptions,
    );
    expect(messageTexts()).toEqual([report.text]);
  });

  it("keeps rapid Enter presses on the latest manual turn across admission and lane updates", async () => {
    const olderTurnId = TurnId.make("10000000-0000-4000-8000-000000000002");
    const older = queuePart(1, "Older manual message", { turnId: olderTurnId, lane: "steering" });
    const latest = queuePart(2, "Latest manual message", { turnId });
    // Pi's projected part ID changes on promotion; the admitted turn ID does not.
    const promoted = { ...latest, id: "new-steering-part-id", deliveryState: "steering" as const };
    const admission = Promise.withResolvers<TurnId>();
    const prompt = vi
      .fn<Client["sessionChats"]["prompt"]>()
      .mockImplementationOnce(async () => {
        fixture.publish([older]);
        return olderTurnId;
      })
      .mockImplementationOnce(() => admission.promise);
    const steer = vi.fn<Client["sessionChats"]["steerQueuedMessage"]>(async () => ({
      steering: [older.text, latest.text],
      followUp: [],
    }));
    const sendNow = vi.fn<Client["sessionChats"]["sendQueuedMessageNow"]>(async () =>
      fixture.publish([older]),
    );
    const cancel = vi.fn<Client["scheduledMessages"]["cancel"]>();
    const schedule = vi.fn<Client["scheduledMessages"]["schedule"]>();
    using fixture = renderQueue(
      [],
      {
        sessionChats: { prompt, steerQueuedMessage: steer, sendQueuedMessageNow: sendNow },
        scheduledMessages: { cancel, schedule },
      },
      { composerFocusEnabled: true },
    );
    const futureRepeat = {
      id: "10000000-0000-4000-8000-000000000091",
      targetSessionId: queueSessionId,
      text: "Future repeat",
      createdAt: new Date().toISOString(),
      sendAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      repeatEverySeconds: 1800,
    };
    const catalog = fixture.models.scheduledMessageCatalog(queueSessionId);
    act(() =>
      applyScheduledMessageUpdate(catalog, {
        _tag: "Snapshot",
        revision: 1,
        messages: [futureRepeat],
      }),
    );
    const input = screen.getByRole("combobox");
    await fixture.user.type(input, `${older.text}{Enter}`);
    await fixture.user.type(input, `${latest.text}{Enter}`);
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
    await fixture.user.keyboard("{Enter}");
    expect(steer).not.toHaveBeenCalled();
    expect(sendNow).not.toHaveBeenCalled();
    await act(async () => admission.resolve(turnId));
    expect(steer).not.toHaveBeenCalled();

    fixture.publish([latest, older]);
    await waitFor(() =>
      expect(steer).toHaveBeenCalledExactlyOnceWith(
        { sessionId: queueSessionId, partId: latest.id },
        commandOptions,
      ),
    );
    // The RPC acknowledged promotion, but the visible row is still queued.
    fireEvent.keyDown(input, { key: "Enter", repeat: true });
    expect(sendNow).not.toHaveBeenCalled();
    await fixture.user.keyboard("{Enter}");
    expect(steer).toHaveBeenCalledOnce();
    expect(sendNow).not.toHaveBeenCalled();
    fixture.publish([older, promoted]);
    await waitFor(() =>
      expect(sendNow).toHaveBeenCalledExactlyOnceWith(
        { sessionId: queueSessionId, partId: promoted.id },
        commandOptions,
      ),
    );
    await fixture.user.keyboard("{Enter}{Enter}");
    expect(steer).toHaveBeenCalledOnce();
    expect(sendNow).toHaveBeenCalledOnce();
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(queuedTexts()).toEqual([older.text]);
    expect(cancel).not.toHaveBeenCalled();
    expect(schedule).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "1 scheduled" })).toBeDefined();
  });

  it.each(["removed", "failed admission", "scheduled provenance"] as const)(
    "does not substitute another row after %s for the latest composer submission",
    async (scenario) => {
      const olderTurnId = TurnId.make("10000000-0000-4000-8000-000000000002");
      const older = queuePart(1, "Older manual message", { turnId: olderTurnId });
      const latest = queuePart(2, "Latest manual message", { turnId });
      const scheduled = {
        ...latest,
        scheduled: {
          version: 1 as const,
          id: "10000000-0000-4000-8000-000000000091",
          createdAt: "2026-01-01T00:00:00Z",
          sendAt: "2026-01-02T00:00:00Z",
        },
      };
      const prompt = vi
        .fn<Client["sessionChats"]["prompt"]>()
        .mockImplementationOnce(async () => {
          fixture.publish([older]);
          return olderTurnId;
        })
        .mockImplementationOnce(async () => {
          if (scenario === "failed admission") throw new Error("Admission refused");
          fixture.publish([older, scenario === "scheduled provenance" ? scheduled : latest]);
          return turnId;
        });
      const remove = vi.fn<Client["sessionChats"]["removeQueuedMessage"]>(async () =>
        fixture.publish([older]),
      );
      const steer = vi.fn<Client["sessionChats"]["steerQueuedMessage"]>();
      const sendNow = vi.fn<Client["sessionChats"]["sendQueuedMessageNow"]>();
      using fixture = renderQueue(
        [],
        {
          sessionChats: {
            prompt,
            removeQueuedMessage: remove,
            steerQueuedMessage: steer,
            sendQueuedMessageNow: sendNow,
          },
        },
        { composerFocusEnabled: true },
      );
      const input = screen.getByRole("combobox");
      await fixture.user.type(input, older.text);
      await fixture.user.click(screen.getByRole("button", { name: "Send" }));
      await fixture.user.type(input, `${latest.text}{Enter}`);
      if (scenario === "removed") {
        await fixture.user.click(
          screen.getByRole("button", { name: `Cancel queued message: ${latest.text}` }),
        );
        expect(remove).toHaveBeenCalledExactlyOnceWith(
          { sessionId: queueSessionId, partId: latest.id },
          commandOptions,
        );
      } else if (scenario === "failed admission") {
        await waitFor(() => expect(input).toHaveProperty("value", latest.text));
        await fixture.user.clear(input);
      } else {
        // Even an exact turn match is insufficient if the projection is not manual.
        await fixture.user.keyboard("{Enter}");
        expect(steer).not.toHaveBeenCalled();
      }
      await fixture.user.click(input); // Exercise a fresh Enter, outside the original continuation.
      await fixture.user.keyboard("{Enter}{Enter}");
      expect(steer).not.toHaveBeenCalled();
      expect(sendNow).not.toHaveBeenCalled();
      expect(prompt).toHaveBeenCalledTimes(2);
    },
  );

  it("shows a queued worker report in the activity list as a row the user can steer or cancel but not edit", async () => {
    const report = queuePart(3, "Background subagent complete: Audit", { report: true });
    const remove = vi.fn<Client["sessionChats"]["removeQueuedMessage"]>(async () =>
      fixture.publish([]),
    );
    using fixture = renderQueue([report], { sessionChats: { removeQueuedMessage: remove } });
    expect(screen.queryByRole("list", { name: "Queued prompts" })).toBeNull();
    expect(messageTexts()).toEqual([report.text]);
    expect(
      within(screen.getByLabelText("Conversation")).queryByText(report.text, { exact: false }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: `Send now as steering: ${report.text}` }),
    ).toBeDefined();
    expect(screen.queryByRole("button", { name: `Edit queued prompt: ${report.text}` })).toBeNull();
    await fixture.user.click(
      screen.getByRole("button", { name: `Cancel queued message: ${report.text}` }),
    );
    expect(remove).toHaveBeenCalledExactlyOnceWith(
      { sessionId: queueSessionId, partId: report.id },
      commandOptions,
    );
  });

  it("expands status only on steering promotion and sends the chosen item while retaining the queue", async () => {
    const steering = queuePart(1, "Keep steering", { lane: "steering" });
    const queued = queuePart(2, "Keep queued");
    const agent = queuePart(3, "Send agent now", { agent: true });
    const steer = vi.fn<Client["sessionChats"]["steerQueuedMessage"]>(async () =>
      fixture.publish([steering, { ...agent, deliveryState: "steering" }, queued]),
    );
    const sendNow = vi.fn<Client["sessionChats"]["sendQueuedMessageNow"]>(async () =>
      fixture.publish([steering, queued]),
    );
    using fixture = renderQueue([steering, queued, agent], {
      sessionChats: { steerQueuedMessage: steer, sendQueuedMessageNow: sendNow },
    });
    const queuedGroup = within(screen.getByRole("list", { name: "Queued prompts" })).getByRole(
      "group",
      { name: "Queued" },
    );
    const [waiting] = messageRows();
    expect(within(waiting!).queryByRole("status")).toBeNull();
    expect(within(queuedGroup).queryByRole("status")).toBeNull();
    expect(within(queuedGroup).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Stop and send now: Send agent now" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop and send now: Keep queued" })).toBeNull();
    await fixture.user.click(
      screen.getByRole("button", { name: "Send now as steering: Send agent now" }),
    );
    expect(sendNow).not.toHaveBeenCalled();
    expect(queuedTexts()).toEqual(["Keep steering", "Keep queued"]);
    expect(messageTexts()).toEqual(["Send agent now"]);
    expect(
      screen
        .getAllByRole("group", { name: "Steering" })
        .flatMap((group) => within(group).getAllByRole("status"))
        .map((status) => status.textContent),
    ).toEqual(["Waiting for agent", "Waiting for agent"]);
    expect(within(queuedGroup).queryByRole("status")).toBeNull();
    expect(within(queuedGroup).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Stop and send now: Keep queued" })).toBeNull();
    await fixture.user.click(
      screen.getByRole("button", { name: "Stop and send now: Send agent now" }),
    );
    expect(sendNow).toHaveBeenCalledExactlyOnceWith(
      { sessionId: queueSessionId, partId: agent.id },
      commandOptions,
    );
    expect(queuedTexts()).toEqual(["Keep steering", "Keep queued"]);
    expect(screen.queryByRole("button", { name: messagesName })).toBeNull();
  });

  it.each(["queued", "steering"] as const)(
    "reads, cancels and saves a %s message in its popup without touching the composer or queue position",
    async (lane) => {
      const first = queuePart(1, "# First", {
        lane,
        markdown: true,
        attachments: [
          { kind: "image", name: "diagram.png", mimeType: "image/png", data: "aW1hZ2U=" },
        ],
      });
      const second = queuePart(2, "Second", { lane });
      const revised = {
        ...first,
        id: "queued-revised",
        text: "# First revised",
        queuedInput: { ...first.queuedInput!, text: "# First revised" },
      };
      const update = vi.fn<Client["sessionChats"]["updateQueuedMessage"]>(async () =>
        fixture.publish([revised, second]),
      );
      using fixture = renderQueue([first, second], {
        sessionChats: { updateQueuedMessage: update },
      });
      await fixture.user.type(screen.getByRole("combobox"), "Unsent draft");
      await fixture.user.click(
        screen.getByRole("button", { name: "View queued message: # First" }),
      );
      const popup = screen.getByRole("dialog", {
        name: lane === "steering" ? "Steering message" : "Queued message",
      });
      expect(within(popup).getByRole("button", { name: "Copy queued message" })).toBeDefined();
      expect(update).not.toHaveBeenCalled();
      await fixture.user.click(within(popup).getByRole("button", { name: "Edit" }));
      await fixture.user.type(within(popup).getByRole("textbox"), " discarded");
      await fixture.user.click(within(popup).getByRole("button", { name: "Cancel" }));
      expect(queuedTexts()).toEqual(["# First", "Second"]);
      expect(update).not.toHaveBeenCalled();
      await fixture.user.click(within(popup).getByRole("button", { name: "Edit" }));
      expect(within(popup).getByRole<HTMLTextAreaElement>("textbox").value).toBe("# First");
      await fixture.user.type(within(popup).getByRole("textbox"), " revised");
      await fixture.user.click(within(popup).getByRole("button", { name: "Save" }));
      expect(update).toHaveBeenCalledWith(
        { sessionId: queueSessionId, partId: first.id, text: "# First revised" },
        commandOptions,
      );
      expect(queuedTexts()).toEqual(["# First revised", "Second"]);
      expect(within(popup).getByRole("heading", { name: "First revised" })).toBeDefined();
      expect(screen.getByRole<HTMLTextAreaElement>("combobox").value).toBe("Unsent draft");
    },
  );

  it("keeps failed edits available for retry and allows dismissal without mutation", async () => {
    const first = queuePart(1, "First");
    const update = vi.fn<Client["sessionChats"]["updateQueuedMessage"]>(async () => {
      throw new Error("Queue update failed");
    });
    using fixture = renderQueue([first], { sessionChats: { updateQueuedMessage: update } });
    await fixture.user.click(screen.getByRole("button", { name: "Edit queued prompt: First" }));
    const popup = screen.getByRole("dialog", { name: "Queued message" });
    await fixture.user.type(within(popup).getByRole("textbox"), " revised");
    await fixture.user.click(within(popup).getByRole("button", { name: "Save" }));
    expect(await within(popup).findByRole("alert")).toBeDefined();
    expect(within(popup).getByRole<HTMLTextAreaElement>("textbox").value).toBe("First revised");
    expect(queuedTexts()).toEqual(["First"]);
    await fixture.user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Queued message" })).toBeNull();
    expect(update).toHaveBeenCalledOnce();
  });

  it("withholds mutation positions for optimistic admissions until the canonical item arrives", async () => {
    const first = queuePart(1, "First");
    const admitted = queuePart(2, "Pending");
    let release!: () => void;
    const admission = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () => {
      await admission;
      fixture.publish([first, admitted]);
      return turnId;
    });
    const reorder = vi.fn<Client["sessionChats"]["reorderQueuedMessage"]>(async () =>
      fixture.publish([admitted, first]),
    );
    using fixture = renderQueue([first], {
      sessionChats: { prompt, reorderQueuedMessage: reorder },
    });
    await enqueue(fixture, "Pending");
    expect(queuedTexts()).toEqual(["First", "Pending"]);
    expect(screen.getByRole("button", { name: "Move down: First" })).toHaveProperty(
      "disabled",
      true,
    );
    const cancel = screen.getByRole("button", { name: "Cancel queued message: Pending" });
    expect(cancel).toHaveProperty("disabled", true);
    await fixture.user.click(cancel);
    expect(queuedTexts()).toEqual(["First", "Pending"]);
    const pendingRow = screen
      .getByRole("button", { name: "View queued message: Pending" })
      .closest<HTMLElement>('[role="listitem"]')!;
    expect(within(pendingRow).getByRole("status").textContent).toBe("Queueing…");
    for (const button of within(pendingRow).getAllByRole<HTMLButtonElement>("button")) {
      if (button.getAttribute("aria-label") !== "View queued message: Pending") {
        expect(button.disabled).toBe(true);
      }
    }
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Move down: First" }).disabled,
    ).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Cancel queued message: Pending" })
        .disabled,
    ).toBe(true);
    await act(async () => {
      release();
      await admission;
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Move down: First" })).toHaveProperty(
        "disabled",
        false,
      ),
    );

    expect(
      within(screen.getByRole("group", { name: "Queued" })).queryAllByRole("status"),
    ).toHaveLength(0);
    await fixture.user.click(screen.getByRole("button", { name: "Move up: Pending" }));
    expect(queuedTexts()).toEqual(["Pending", "First"]);
    expect(reorder).toHaveBeenCalledExactlyOnceWith(
      { sessionId: queueSessionId, itemId: admitted.queuedInput!.itemId, position: 1 },
      commandOptions,
    );
  });

  it("restores failed admissions for retry and preserves queue order through mutation failure and retry", async () => {
    const first = queuePart(1, "First");
    const retry = queuePart(2, "Retry this");
    const prompt = vi
      .fn<Client["sessionChats"]["prompt"]>()
      .mockRejectedValueOnce(new Error("Runtime unavailable"))
      .mockImplementationOnce(async () => {
        fixture.publish([first, retry]);
        return turnId;
      });
    const reorder = vi
      .fn<Client["sessionChats"]["reorderQueuedMessage"]>()
      .mockRejectedValueOnce(new Error("Queue unavailable"))
      .mockImplementationOnce(async () => fixture.publish([retry, first]));
    using fixture = renderQueue([first], {
      sessionChats: { prompt, reorderQueuedMessage: reorder },
    });
    await enqueue(fixture, "Retry this");
    expect(await screen.findByText("Runtime unavailable")).toBeDefined();
    expect(screen.getByRole<HTMLTextAreaElement>("combobox").value).toBe("Retry this");
    expect(queuedTexts()).toEqual(["First"]);
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(queuedTexts()).toEqual(["First", "Retry this"]));
    expect(prompt).toHaveBeenCalledTimes(2);
    await fixture.user.click(screen.getByRole("button", { name: "Move up: Retry this" }));
    expect(await screen.findByText("Queue unavailable")).toBeDefined();
    expect(queuedTexts()).toEqual(["First", "Retry this"]);
    await fixture.user.click(screen.getByRole("button", { name: "Move up: Retry this" }));
    expect(queuedTexts()).toEqual(["Retry this", "First"]);
    expect(reorder).toHaveBeenCalledTimes(2);
  });
});
