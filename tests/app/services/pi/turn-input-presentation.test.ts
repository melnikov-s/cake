import { SessionManager } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import {
  addResponseModeReminder,
  stripResponseModeReminder,
} from "../../../../src/contracts/conversations/response-mode-reminders";
import type { InternalInput } from "../../../../src/contracts/conversations/internal-input";
import {
  projectPendingInputParts,
  restoreVoiceGuidance,
  turnInputContent,
  type QueuedInputPayload,
} from "../../../../src/services/pi/runtime/turn-input-presentation";

describe("turn input presentation", () => {
  it("reconstructs response style in steering then follow-up order without retaining mode state", () => {
    const sessionManager = SessionManager.inMemory("/project");
    const voice = addResponseModeReminder("Voice request", "voice");
    const text = addResponseModeReminder("Text request", "text");
    const session = {
      sessionManager,
      isStreaming: true,
      getSteeringMessages: () => [],
      getFollowUpMessages: () => [],
    };
    const input = {
      session,
      heldInputs: [
        { content: voice, delivery: "steer" as const },
        { content: text, delivery: "follow-up" as const },
      ],
      busy: true,
      internalInput: () => undefined,
      text: "Next input",
      attachments: [],
      responseMode: "voice" as const,
    };
    expect(turnInputContent({ ...input, delivery: "steer" })).toBe("Next input");
    expect(turnInputContent({ ...input, delivery: "follow-up" })).toBe(
      addResponseModeReminder("Next input", "voice"),
    );
    expect(turnInputContent({ ...input, delivery: "prompt" })).toBe(
      addResponseModeReminder("Next input", "voice"),
    );
    // The active Pi branch replaces the previous controller's queued context.
    sessionManager.appendMessage({ role: "user", content: voice, timestamp: 0 });
    expect(
      turnInputContent({
        ...input,
        session: { ...session, isStreaming: false },
        heldInputs: [],
        busy: false,
        delivery: "prompt",
      }),
    ).toBe("Next input");
  });

  it("captures voice playback once at admission without changing a recovered queue row or repeating style guidance", () => {
    const sessionManager = SessionManager.inMemory("/project");
    const input = {
      session: {
        sessionManager,
        isStreaming: true,
        getSteeringMessages: () => [],
        getFollowUpMessages: () => [],
      },
      heldInputs: [],
      busy: true,
      internalInput: () => undefined,
      text: "Continue",
      attachments: [],
      delivery: "follow-up" as const,
    };
    const playback = { kind: "answer", status: "interrupted", phrases: 1, partial: true } as const;
    const missed = ["Export needs a decision."];
    const content = turnInputContent({
      ...input,
      responseMode: { mode: "voice", playback, missed },
    });
    expect(content).toContain('"Export needs a decision."');
    expect(content).toContain("confirmed through 1 full phrases and part of the next");
    const hint = "[Image converted from image/heic to image/png.]";
    expect(stripResponseModeReminder(content + "\n\n" + hint)).toBe("Continue\n\n" + hint);
    sessionManager.appendMessage({ role: "user", content, timestamp: 1 });
    expect(turnInputContent({ ...input, responseMode: "voice" })).toBe("Continue");
    expect(turnInputContent({ ...input, responseMode: "text" })).toBe(
      addResponseModeReminder("Continue", "text"),
    );
    const rows = projectPendingInputParts(
      {
        steering: [],
        "follow-up": [
          {
            content,
            text: "Continue",
            itemId: "a",
            attachments: [],
            renderUserMessageAsMarkdown: false,
          },
        ],
      },
      () => undefined,
    );
    expect(JSON.stringify(rows)).not.toContain("playback");
  });

  it("knows what compaction left in the context, and keeps the mode for messages that name none", () => {
    const sessionManager = SessionManager.inMemory("/project");
    const say = (content: string) =>
      sessionManager.appendMessage({ role: "user", content, timestamp: 0 });
    const next = (
      options: Partial<Parameters<typeof turnInputContent>[0]> = {},
      text = "Next input",
    ) =>
      turnInputContent({
        session: {
          sessionManager,
          isStreaming: false,
          getSteeringMessages: () => [],
          getFollowUpMessages: () => [],
        },
        heldInputs: [],
        busy: false,
        internalInput: () => undefined,
        text,
        attachments: [],
        delivery: "prompt",
        ...options,
      });
    const report: InternalInput = { _tag: "WorkboardDelivery", boardId: "board", sequences: [1] };
    const voice = say(addResponseModeReminder("Start", "voice"));
    // A report must not end voice mode, or its finding would not be spoken.
    expect(next({ internal: report })).toBe("Next input");

    sessionManager.appendCompaction("Summary", voice, 1);
    restoreVoiceGuidance(sessionManager);
    expect(next({ responseMode: "voice" })).toBe("Next input");

    const kept = say("Later");
    sessionManager.appendCompaction("Voice mode is on.", kept, 1);
    // A session that an older Cake compacted has no restored guidance.
    expect(next({ responseMode: "voice", delegates: true })).toBe(
      addResponseModeReminder("Next input", "voice", true),
    );
    expect(next({ internal: report })).toBe(addResponseModeReminder("Next input", "voice"));
    expect(next({ responseMode: "text" })).toBe(addResponseModeReminder("Next input", "text"));

    const restored = () =>
      sessionManager.getBranch().filter(({ type }) => type === "custom_message").length;
    restoreVoiceGuidance(sessionManager, true);
    restoreVoiceGuidance(sessionManager, true);
    expect(restored()).toBe(1);
    expect(next({ responseMode: "voice" })).toBe("Next input");
    say(next({ responseMode: "text" }));
    sessionManager.appendCompaction("Summary", say("Typed"), 1);
    restoreVoiceGuidance(sessionManager);
    expect(restored()).toBe(1);
    expect(next({ responseMode: "text" })).toBe("Next input");
  });

  it("leaves slash command input undecorated even when queued styles differ", () => {
    expect(
      turnInputContent({
        session: {
          sessionManager: SessionManager.inMemory("/project"),
          isStreaming: false,
          getSteeringMessages: () => [],
          getFollowUpMessages: () => [],
        },
        heldInputs: [],
        busy: false,
        internalInput: () => undefined,
        text: "/compact keep decisions",
        attachments: [],
        delivery: "prompt",
        responseMode: "voice",
        presentationMode: "normal",
      }),
    ).toBe("/compact keep decisions");
  });

  it("binds identical lane content to each admitted payload and origin without mutating queues", () => {
    const item = (id: string, markdown: boolean): QueuedInputPayload => ({
      itemId: id,
      turnId: id,
      text: "Transport text",
      content: "Same queued content",
      attachments: [],
      renderUserMessageAsMarkdown: markdown,
    });
    const steering = item("steer-id", true);
    const followUp = item("follow-up-id", false);
    const origin = (turnId: string): InternalInput => ({
      _tag: "UserWithReminders",
      text: "Transport text",
      userText: turnId === "steer-id" ? "Human steering" : "Human follow-up",
      notices: [],
    });
    const queues = { steering: [steering], "follow-up": [followUp] };
    const before = structuredClone(queues);
    const rows = projectPendingInputParts(queues, origin);
    expect(rows).toHaveLength(2);
    const [first, second] = rows;
    expect(first).toMatchObject({
      kind: "text",
      text: "Human steering",
      renderAs: "markdown",
      queuedInput: { itemId: "steer-id", turnId: "steer-id", text: "Human steering" },
    });
    expect(second).toMatchObject({
      kind: "text",
      text: "Human follow-up",
      queuedInput: { itemId: "follow-up-id", turnId: "follow-up-id", text: "Human follow-up" },
    });
    expect(first?.id).not.toBe(second?.id);
    expect(queues).toEqual(before);
  });
});
