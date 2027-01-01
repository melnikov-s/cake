import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";
import type { InternalInput } from "../../../src/contracts/conversations/internal-input";
import {
  messageVoice,
  needsVoiceInstructions,
  VOICE_GRACE_MS,
  VOICE_QUIET_MS,
  voiceHold,
  voiceNote,
} from "../../../src/domain/cake-chats/chatVoice";
import {
  CHAT_VOICE_REPORT_MS,
  ChatVoicePresence,
} from "../../../src/services/cake-chats/ChatVoicePresence";

const update: InternalInput = {
  _tag: "AgentUpdate",
  update: {
    id: "update-1",
    text: "All checks pass",
    source: { title: "Review the sign-in pages", href: "cake://session/worker" },
  },
};
const typed: InternalInput = {
  _tag: "UserWithReminders",
  text: "Hello",
  userText: "Hello",
  notices: [],
};

describe("who a message is from", () => {
  it("tells spoken, typed and automatic messages apart", () => {
    const of = (internal: InternalInput, responseMode?: unknown) =>
      messageVoice({ text: "Hello", internal, responseMode });
    expect(of(typed, "voice")).toBe("spoken");
    expect(of(typed, { mode: "voice", playback: {} })).toBe("spoken");
    expect(of(typed, "text")).toBe("typed");
    expect(of(typed)).toBe("typed");
    // An agent cannot pass its words off as the user's.
    expect(of(update, "voice")).toBe("automatic");
  });
});

describe("which instructions a message needs", () => {
  const now = 1_000_000;
  const needs = (
    voice: Parameters<typeof needsVoiceInstructions>[0]["voice"],
    message: "spoken" | "typed" | "automatic",
    current = true,
  ) => needsVoiceInstructions({ voice, message, current, now });

  it("keeps them until the user types", () => {
    const ended = { endedAt: now - 1_000 };
    expect(needs(ended, "typed")).toBe(false);
    expect(needs(ended, "automatic")).toBe(true);
    expect(needs({ endedAt: now - VOICE_GRACE_MS }, "automatic")).toBe(false);
    expect(needs(ended, "automatic", false)).toBe(false);
  });
  it("needs them for every message while voice mode is on, and for spoken words after a restart", () => {
    for (const message of ["spoken", "typed", "automatic"] as const)
      expect(needs({ since: now }, message, false)).toBe(true);
    expect(needs({}, "spoken", false)).toBe(true);
    expect(needs({}, "automatic")).toBe(false);
  });
});

it("holds messages from others until the user was quiet for long enough", () => {
  expect(voiceHold({}, 10_000)).toBe(0);
  expect(voiceHold({ since: 1 }, 10_000)).toBeGreaterThan(0);
  expect(voiceHold({ since: 1, quietSince: 10_000 }, 11_000)).toBe(VOICE_QUIET_MS - 1_000);
  expect(voiceHold({ since: 1, quietSince: 10_000 }, 10_000 + VOICE_QUIET_MS)).toBe(0);
});

it("names what waits once for each sender, and never its text", () => {
  const held = [1, 2].map((number) => ({
    turnId: `held-${number}`,
    text: "All checks pass",
    internal: update,
  }));
  const note = voiceNote({ address: "project-chat:one", turnId: "turn-1", held });
  expect(note).toContain("cake://session/project-chat%3Aone?message=turn-1");
  expect(note).toContain('2 waiting until the user is quiet, from: "Review the sign-in pages"<');
  expect(note).not.toContain("All checks pass");
});

describe("what windows report", () => {
  const chat = "project-chat:one";
  it.effect("ends the hold of a window that no longer reports", () =>
    Effect.gen(function* () {
      const presence = yield* ChatVoicePresence;
      yield* presence.report(chat, "window", "talking");
      yield* TestClock.adjust(CHAT_VOICE_REPORT_MS - 1);
      expect(yield* presence.state(chat)).toEqual({ since: 0 });
      yield* TestClock.adjust(1);
      expect(yield* presence.state(chat)).toEqual({ endedAt: CHAT_VOICE_REPORT_MS });
    }).pipe(Effect.provide(ChatVoicePresence.layer)),
  );
  it.effect("keeps voice mode on when it moves to another window", () =>
    Effect.gen(function* () {
      const presence = yield* ChatVoicePresence;
      yield* presence.report(chat, "mac", "quiet");
      yield* TestClock.adjust(1_000);
      yield* presence.report(chat, "ipad", "talking");
      expect(yield* presence.state(chat)).toEqual({ since: 0 });
      yield* presence.report(chat, "mac", "off");
      expect(yield* presence.state(chat)).toEqual({ since: 1_000 });
      expect(yield* presence.state("project-chat:other")).toEqual({});
    }).pipe(Effect.provide(ChatVoicePresence.layer)),
  );
});
