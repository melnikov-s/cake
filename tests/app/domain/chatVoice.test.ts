import { it } from "@effect/vitest";
import { Effect, Fiber, Layer, Stream } from "effect";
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
import { VOICE_LEASE_MS, type VoiceModeHold } from "../../../src/contracts/speech/voice-mode-data";
import { ChatVoicePresence } from "../../../src/services/cake-chats/ChatVoicePresence";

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

describe("who has voice mode", () => {
  const chat = "project-chat:one";
  const mac = { id: "mac", device: "mac", sessionId: chat } as const;
  const ipad = { id: "ipad", device: "ipad", sessionId: chat } as const;
  const settle = Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
  const holds = Effect.fnUntraced(function* (hold: VoiceModeHold) {
    const presence = yield* ChatVoicePresence;
    const over = yield* presence.hold(hold).pipe(Stream.runCollect, Effect.forkChild);
    yield* settle;
    return over;
  });
  const run = <E>(test: Effect.Effect<void, E, ChatVoicePresence>) =>
    test.pipe(Effect.provide(Layer.fresh(ChatVoicePresence.layer)));

  it.effect("ends when its device no longer reports, and tells it when it comes back", () =>
    run(
      Effect.gen(function* () {
        const presence = yield* ChatVoicePresence;
        const over = yield* holds(ipad);
        yield* TestClock.adjust(VOICE_LEASE_MS - 1);
        expect(yield* presence.state(chat)).toEqual({ since: 0 });
        yield* presence.report("ipad", "quiet");
        yield* Fiber.interrupt(over);
        yield* TestClock.adjust(VOICE_LEASE_MS);
        expect(yield* presence.state(chat)).toEqual({ endedAt: 2 * VOICE_LEASE_MS - 1 });
        yield* presence.report("ipad", "talking");
        expect(yield* presence.hold(ipad).pipe(Stream.runCollect)).toEqual([{ reason: "lost" }]);
        expect((yield* presence.state(chat)).since).toBeUndefined();
      }),
    ),
  );
  it.effect("moves to the device that started last, and an old one never takes it back", () =>
    run(
      Effect.gen(function* () {
        const presence = yield* ChatVoicePresence;
        const onMac = yield* holds(mac);
        yield* presence.report("mac", "quiet");
        expect(yield* presence.state(chat)).toEqual({ since: 0, quietSince: 0 });
        yield* TestClock.adjust(1_000);
        const onIpad = yield* holds(ipad);
        const taken = [{ reason: "started", by: "ipad" }];
        expect(yield* Fiber.join(onMac)).toEqual(taken);
        // The chat stays in voice mode.
        expect(yield* presence.state(chat)).toEqual({ since: 0 });
        yield* presence.report("mac", "off");
        expect(yield* presence.hold(mac).pipe(Stream.runCollect)).toEqual(taken);
        expect(yield* presence.state(chat)).toEqual({ since: 0 });
        expect(yield* presence.state("project-chat:other")).toEqual({});
        // The iPad only reconnected.
        yield* Fiber.interrupt(onIpad);
        const reconnected = yield* holds(ipad);
        expect(reconnected.pollUnsafe()).toBeUndefined();
        yield* holds({ ...mac, id: "mac-again", sessionId: "other" });
        expect(yield* Fiber.join(reconnected)).toEqual([{ reason: "started", by: "mac" }]);
        expect(yield* presence.state(chat)).toEqual({ endedAt: 1_000 });
      }),
    ),
  );
  it.effect("ends only the voice mode that the user saw", () =>
    run(
      Effect.gen(function* () {
        const presence = yield* ChatVoicePresence;
        yield* holds(mac);
        const over = yield* holds(ipad);
        yield* presence.end("mac", "iphone");
        expect(yield* presence.state(chat)).toEqual({ since: 0 });
        yield* presence.end("ipad", "mac");
        expect(yield* Fiber.join(over)).toEqual([{ reason: "ended", by: "mac" }]);
        yield* presence.report("ipad", "talking");
        expect(yield* presence.state(chat)).toEqual({ endedAt: 0 });
      }),
    ),
  );
  it.effect("stays off when the end arrives before the start", () =>
    run(
      Effect.gen(function* () {
        const presence = yield* ChatVoicePresence;
        yield* presence.report("mac", "off");
        expect(yield* presence.hold(mac).pipe(Stream.runCollect)).toEqual([]);
        expect(yield* presence.state(chat)).toEqual({});
      }),
    ),
  );
});
