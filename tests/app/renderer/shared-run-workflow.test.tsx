/** @vitest-environment jsdom */
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { MessageSender } from "../../../src/contracts/conversations/message-sender";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import type { SharedRun } from "../../../src/contracts/conversations/shared-run";
import { ClientError, type Client } from "../../../src/renderer/client/Client";
import { deliveryGate } from "./conversation-delivery-workflow-fixture";
import { inMessage } from "./message-queries";
import {
  queuedUserPart,
  renderConversationSession,
  workingAssistantPart,
} from "./conversation-session-workflow-fixture";

const bob: MessageSender = { isCurrentUser: false, name: "Bob Lee", id: "bob@example.com" };
const carol: MessageSender = { isCurrentUser: false, name: "Carol Diaz", id: "carol@example.com" };
const refuse = (sharedRun?: SharedRun) =>
  new ClientError("rejected", "stop", "Nothing was stopped", "", sharedRun ? { sharedRun } : {});
const bobs: SharedRun = { confirmation: "one-bob", startedBy: bob, joinedBy: [] };
const both: SharedRun = { confirmation: "one-both", startedBy: bob, joinedBy: [carol] };
const dialog = () => screen.queryByRole("alertdialog");
const answer = (name: string) => within(dialog()!).getByRole("button", { name });

type Abort = Client["sessionChats"]["abort"];
type SendNow = Client["sessionChats"]["sendQueuedMessageNow"];
afterEach(cleanup);

describe("stopping a run that other people use", () => {
  it("asks first, names them, and repeats the stop with the answer", async () => {
    const abort = vi.fn<Abort>(async ({ confirmSharedRun }) => {
      if (confirmSharedRun !== bobs.confirmation) throw refuse(bobs);
    });
    using fixture = renderConversationSession("project", { sessionChats: { abort } });
    await fixture.user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(dialog()).not.toBeNull());
    expect(dialog()!.textContent).toContain("Bob Lee started this run.");
    // The safe answer has focus: a second Enter or Space must not stop anyone's work.
    expect(document.activeElement).toBe(answer("Keep running"));
    await fixture.user.keyboard("{Enter}");
    expect(dialog()).toBeNull();
    expect(abort).toHaveBeenCalledTimes(1);

    await fixture.user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(dialog()).not.toBeNull());
    await fixture.user.click(answer("Stop run"));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(abort.mock.lastCall?.[0]).toEqual({
      sessionId: fixture.sessionId,
      stop: { by: "user" },
      confirmSharedRun: bobs.confirmation,
    });
  });

  it("asks when Escape in the composer stops the run, and Escape then keeps it running", async () => {
    const abort = vi.fn<Abort>(async () => {
      throw refuse(bobs);
    });
    using fixture = renderConversationSession("project", { sessionChats: { abort } });
    const composer = screen.getByRole("combobox", { name: fixture.inputLabel });
    await fixture.user.click(composer);
    await fixture.user.keyboard("{Escape}");
    await waitFor(() => expect(dialog()).not.toBeNull());
    await fixture.user.keyboard("{Escape}");
    expect(dialog()).toBeNull();
    expect(abort).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(composer);
  });

  it("asks again with everyone's name if someone joins while the user decides", async () => {
    let current = bobs;
    const abort = vi.fn<Abort>(async ({ confirmSharedRun }) => {
      if (confirmSharedRun !== current.confirmation) throw refuse(current);
    });
    using fixture = renderConversationSession("project", { sessionChats: { abort } });
    await fixture.user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(dialog()).not.toBeNull());
    current = both;
    await fixture.user.click(answer("Stop run"));
    await waitFor(() => expect(dialog()!.textContent).toContain("Carol Diaz"));
    expect(dialog()!.textContent).toContain("Someone joined while you were deciding.");
    await fixture.user.click(answer("Stop run"));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(abort.mock.calls.map(([input]) => input.confirmSharedRun)).toEqual([
      undefined,
      bobs.confirmation,
      both.confirmation,
    ]);
  });

  it("closes the question when nothing is running any more", async () => {
    const abort = vi.fn<Abort>(async () => {
      throw refuse(bobs);
    });
    using fixture = renderConversationSession("project", { sessionChats: { abort } });
    await fixture.user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(dialog()).not.toBeNull());
    act(() => fixture.publish({ streaming: false }));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it("says so, and stops nothing else, if another run took its place", async () => {
    const abort = vi.fn<Abort>(async ({ confirmSharedRun }) => {
      if (confirmSharedRun === undefined) throw refuse(bobs);
      throw new ClientError("rejected", "stop", "The run you confirmed has already ended", "");
    });
    using fixture = renderConversationSession("project", { sessionChats: { abort } });
    await fixture.user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(dialog()).not.toBeNull());
    await fixture.user.click(answer("Stop run"));
    await screen.findAllByText(/The run you confirmed has already ended/);
    expect(dialog()).toBeNull();
    expect(abort).toHaveBeenCalledTimes(2);
  });

  it("asks before send-now replaces the run", async () => {
    const sendQueuedMessageNow = vi.fn<SendNow>(async ({ confirmSharedRun }) => {
      if (confirmSharedRun !== bobs.confirmation) throw refuse(bobs);
      return { steering: [], followUp: [] };
    });
    const turnId = TurnId.make("10000000-0000-4000-8000-000000000001");
    using fixture = renderConversationSession("project", {
      sessionChats: { sendQueuedMessageNow },
    });
    act(() =>
      fixture.publish({
        integration: "shared-fixture",
        integrationCapabilities: { queue: true, queueSendNow: true },
        parts: [workingAssistantPart, queuedUserPart("Urgent", turnId)],
      }),
    );
    await fixture.user.click(screen.getByRole("button", { name: "Send now: Urgent" }));
    await waitFor(() => expect(dialog()).not.toBeNull());
    await fixture.user.click(answer("Stop and send"));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(sendQueuedMessageNow.mock.calls.map(([input]) => input)).toEqual([
      { sessionId: fixture.sessionId, partId: turnId },
      { sessionId: fixture.sessionId, partId: turnId, confirmSharedRun: bobs.confirmation },
    ]);
  });
});

describe("who sent a message", () => {
  const message = (id: string, text: string, sender?: MessageSender): UiPart => ({
    id,
    entryId: id,
    kind: "text",
    role: "user",
    text,
    status: "complete",
    ...(sender ? { sender } : null),
  });
  const label = (text: string) =>
    screen
      .getByText(text, inMessage)
      .closest('[data-slot="message"]')
      ?.querySelector('[data-slot="message-label"]');

  it("names other people and leaves the user's own messages alone", () => {
    using _ = renderConversationSession("project", {}, [
      message("1", "From me", { isCurrentUser: true, name: "Ada" }),
      message("2", "From nobody in particular"),
      message("3", "From Bob", bob),
      message("4", "From a stranger", { isCurrentUser: false }),
      message("5", "From a script", { isCurrentUser: false, name: "<b>Eve</b>" }),
    ]);
    // Today's label for the user's own messages is for screen readers only.
    for (const text of ["From me", "From nobody in particular"]) {
      expect(label(text)?.textContent).toBe("You");
      expect(label(text)?.className).toContain("sr-only");
    }
    expect(label("From Bob")?.textContent).toBe("Bob Lee");
    expect(label("From Bob")?.className).not.toContain("sr-only");
    expect(label("From a stranger")?.textContent).toBe("Someone else");
    expect(label("From a script")?.textContent).toBe("<b>Eve</b>");
    expect(label("From a script")?.querySelector("b")).toBeNull();
  });

  it("does not take someone else's identical words for the user's unsent message", async () => {
    const admission = deliveryGate<TurnId>();
    using fixture = renderConversationSession(
      "project",
      { sessionChats: { prompt: () => admission.promise } },
      [],
    );
    fixture.publish({ streaming: false });
    await fixture.user.type(
      screen.getByRole("combobox", { name: fixture.inputLabel }),
      "Try again{Enter}",
    );
    fixture.publish({ parts: [message("1", "Try again", bob)] });
    expect(screen.getAllByText("Try again", inMessage)).toHaveLength(2);
    fixture.publish({
      parts: [
        message("1", "Try again", bob),
        message("2", "Try again", { isCurrentUser: true, name: "Ada" }),
      ],
    });
    expect(screen.getAllByText("Try again", inMessage)).toHaveLength(2);
  });

  it("tells apart two people who share a name", () => {
    using _ = renderConversationSession("project", {}, [
      message("1", "First", bob),
      message("2", "Second", { ...bob, id: "bob@elsewhere.example" }),
    ]);
    expect(label("First")?.textContent).toBe("Bob Lee (bob@example.com)");
    expect(label("Second")?.textContent).toBe("Bob Lee (bob@elsewhere.example)");
  });
});
