/** @vitest-environment jsdom */
import { act, cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TurnId } from "../../../src/contracts/conversations/conversation-data";
import { DELIVERY_STALL_MS } from "../../../src/renderer/stores/ConversationDeliveryStore";
import { deliveryGate } from "./conversation-delivery-workflow-fixture";
import { renderConversationSession } from "./conversation-session-workflow-fixture";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// A delivery that never answers used to leave the composer "Churning" forever, with the
// person's text gone. After a short wait it must offer Cancel, and the text must survive.
describe.each(["project", "project-chat"] as const)("%s stalled send", (profile) => {
  const send = async (fixture: ReturnType<typeof renderConversationSession>) => {
    // An observed, idle conversation: the send goes straight to admission, not the queue.
    fixture.publish({ streaming: false });
    const input = screen.getByRole<HTMLTextAreaElement>("combobox", { name: fixture.inputLabel });
    await fixture.user.click(input);
    await fixture.user.type(input, "Ship the fix{Enter}");
    expect(input.value).toBe("");
    return input;
  };

  it("offers Cancel once a send stalls, and canceling returns the draft", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const prompt = vi.fn(
      (_input: unknown, _options?: { signal?: AbortSignal }) => deliveryGate<TurnId>().promise,
    );
    const withdrawMessage = vi.fn(async () => "withdrawn" as const);
    using fixture = renderConversationSession(
      profile,
      { sessionChats: { prompt, withdrawMessage } },
      [],
    );
    const input = await send(fixture);
    expect(screen.queryByText("Still sending…")).toBeNull();
    await act(async () => vi.advanceTimersByTime(DELIVERY_STALL_MS));
    const notice = screen.getByText("Still sending…");
    await fixture.user.click(within(notice).getByRole("button", { name: "Cancel" }));
    expect(input.value).toBe("Ship the fix");
    expect(prompt.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(screen.queryByText("Still sending…")).toBeNull();
    expect(
      within(screen.getByLabelText("Conversation")).queryByText("Ship the fix", { exact: true }),
    ).toBeNull();
    expect(fixture.composer.error).toBeUndefined();
  });

  it("keeps the message sent when Cake already had it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const admission = deliveryGate<TurnId>();
    using fixture = renderConversationSession(
      profile,
      {
        sessionChats: {
          prompt: () => admission.promise,
          // Stopping it ends the request, but the agent had accepted the message before.
          withdrawMessage: async () => {
            admission.reject(new Error("This message was taken back before it was sent."));
            return "delivered";
          },
        },
      },
      [],
    );
    const input = await send(fixture);
    await act(async () => vi.advanceTimersByTime(DELIVERY_STALL_MS));
    await fixture.user.click(
      within(screen.getByText("Still sending…")).getByRole("button", { name: "Cancel" }),
    );
    expect(input.value).toBe("");
    screen.getByText("Ship the fix", { exact: true });
    expect(fixture.composer.error).toBeUndefined();
    expect(screen.queryByText("Still sending…")).toBeNull();
  });

  it("keeps the draft and shows the error when a stalled send times out", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const admission = deliveryGate<TurnId>();
    using fixture = renderConversationSession(
      profile,
      { sessionChats: { prompt: () => admission.promise } },
      [],
    );
    const input = await send(fixture);
    await act(async () => vi.advanceTimersByTime(DELIVERY_STALL_MS));
    expect(screen.getByText("Still sending…")).toBeDefined();
    await act(async () =>
      admission.reject(
        new Error("Cake could not hand this message to the agent. Try sending it again."),
      ),
    );
    expect(input.value).toBe("Ship the fix");
    expect(fixture.composer.error).toContain("could not hand this message");
    expect(screen.queryByText("Still sending…")).toBeNull();
  });

  it("cancels a queued message at once, before it counts as stalled", async () => {
    const withdrawn = deliveryGate<"withdrawn">();
    const prompt = vi.fn(() => deliveryGate<TurnId>().promise);
    using fixture = renderConversationSession(
      profile,
      { sessionChats: { prompt, followUp: prompt, withdrawMessage: () => withdrawn.promise } },
      [],
    );
    fixture.publish({ streaming: true });
    const input = screen.getByRole<HTMLTextAreaElement>("combobox", { name: fixture.inputLabel });
    await fixture.user.type(input, "Never mind");
    await fixture.user.click(screen.getByRole("button", { name: "Send" }));
    const cancel = screen.getByRole("button", { name: "Cancel queued message: Never mind" });
    await fixture.user.click(cancel);
    expect(screen.getByText("Cancelling…")).toBeDefined();
    expect(cancel).toHaveProperty("disabled", true);
    await act(async () => withdrawn.resolve("withdrawn"));
    expect(input.value).toBe("Never mind");
    expect(screen.queryByText("Cancelling…")).toBeNull();
  });

  // The answer can come before the chat shows the message in Cake's queue, or during the cancel.
  it.each([
    ["before", "withdrawn"],
    ["before", "delivered"],
    ["during", "withdrawn"],
    ["during", "delivered"],
  ] as const)(
    "needs one Cancel for a message that Cake confirmed %s it, which ends %s",
    async (confirmed, result) => {
      const accepted = deliveryGate<TurnId>();
      const decided = deliveryGate<typeof result>();
      const prompt = vi.fn((_input: { clientId?: string }) => accepted.promise);
      const withdrawMessage = vi.fn(() => decided.promise);
      using fixture = renderConversationSession(
        profile,
        { sessionChats: { prompt, followUp: prompt, withdrawMessage } },
        [],
      );
      fixture.publish({ streaming: true });
      const input = screen.getByRole<HTMLTextAreaElement>("combobox", { name: fixture.inputLabel });
      await fixture.user.type(input, "Never mind");
      await fixture.user.click(screen.getByRole("button", { name: "Send" }));
      const id = prompt.mock.calls[0]![0].clientId as TurnId;
      const answer = () => act(async () => accepted.resolve(id));
      if (confirmed === "before") await answer();
      await fixture.user.click(
        screen.getByRole("button", { name: "Cancel queued message: Never mind" }),
      );
      if (confirmed === "during") await answer();
      screen.getByText("Cancelling…");
      expect(input.value).toBe("");
      await act(async () => decided.resolve(result));
      expect(withdrawMessage).toHaveBeenCalledOnce();
      expect(input.value).toBe(result === "withdrawn" ? "Never mind" : "");
      expect(
        screen.queryAllByRole("button", { name: "Cancel queued message: Never mind" }),
      ).toHaveLength(result === "withdrawn" ? 0 : 1);
      expect(screen.queryByText("Cancelling…")).toBeNull();
      expect(fixture.composer.error).toBeUndefined();
    },
  );
});
