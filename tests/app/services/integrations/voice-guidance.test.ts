import { TestClock } from "effect/testing";
import { it } from "@effect/vitest";
import { Effect, Layer, Schema, Scope } from "effect";
import { expect } from "vitest";
import queuedIntegration from "../../../fixtures/queued-integration";
import type {
  CakeIntegration,
  IntegrationEvent,
  IntegrationInput,
} from "../../../../src/integration-sdk";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import type { ConversationResponseMode } from "../../../../src/contracts/conversations/response-mode-reminders";
import { VoiceTraceEvent } from "../../../../src/contracts/speech/voice-trace";
import {
  integrationMessages,
  projectActivity,
  projectSnapshot,
} from "../../../../src/services/integrations/projection";
import { openIntegrationSession } from "../../../../src/services/integrations/session";
import {
  SessionBindingStorage,
  type SessionBinding,
} from "../../../../src/services/storage/SessionBindingStorage";
import { options } from "../../helpers/piRuntimeFixture";

const sessionId = "session";

/** A session of an integration that knows nothing about voice. `stored` outlives it. */
const open = Effect.fn("Test.open")(function* (
  stored: Partial<SessionBinding> = {},
  integrationId = "custom",
) {
  const received: IntegrationInput[] = [];
  let emit: (event: IntegrationEvent) => void = () => {};
  const integration: CakeIntegration = {
    ...queuedIntegration,
    id: integrationId,
    async open(request) {
      emit = request.emit;
      const session = await queuedIntegration.open(request);
      return {
        ...session,
        async submit(input, signal) {
          received.push(input);
          await session.submit(input, signal);
        },
      };
    },
  };
  const { handle } = yield* Effect.gen(function* () {
    return yield* openIntegrationSession({
      integration,
      binding: { sessionId, integrationId, nativeRef: "native" },
      storage: yield* SessionBindingStorage,
      cleanupScope: yield* Scope.Scope,
      host: { resources: async () => ({ instructions: "test" }) },
      retain: () => Effect.void,
      options: options({ sessionId }),
    });
  }).pipe(
    Effect.provide(
      Layer.mock(SessionBindingStorage, {
        get: () =>
          Effect.succeed({
            sessionId,
            integration: integrationId,
            nativeRef: "native",
            sessionDirectory: "/sessions",
            workingDirectory: "/project",
            ...stored,
          } as SessionBinding),
        updateMetadata: (_id, patch) => Effect.sync(() => void Object.assign(stored, patch)),
      }),
    ),
  );
  const send = (
    text: string,
    responseMode?: ConversationResponseMode,
    delivery: IntegrationInput["delivery"] = "steer",
  ) => {
    const turnId = crypto.randomUUID();
    return handle
      .submit({
        turnId,
        delivery,
        text,
        attachments: [],
        markdown: false,
        ...(responseMode ? { responseMode } : null),
      })
      .pipe(Effect.as(turnId));
  };
  /** Which guidance each message carried. */
  const guidance = () =>
    received.map(({ text }) => /Cake response mode: (voice|text)\./.exec(text)?.[1]);
  const compact = (id: string = crypto.randomUUID()) =>
    Effect.suspend(() => {
      emit({
        type: "part-updated",
        part: { kind: "compaction", id, summary: "Voice mode is on.", tokensBefore: 1 },
      });
      return TestClock.adjust(0);
    });
  return { handle, received, send, guidance, compact };
});

it.effect("tells an integration how to answer only when voice mode changes", () =>
  Effect.gen(function* () {
    const { handle, received, send, guidance } = yield* open();
    yield* send("Typed", "text");
    yield* send("Spoken", "voice");
    yield* TestClock.adjust(0);
    yield* send("Again", "voice");
    yield* send("From another session");
    yield* send("Typed again", "text");
    expect(guidance()).toEqual([undefined, "voice", undefined, undefined, "text"]);
    // The words come first, so the prompt before them stays cached, and stay the user's own.
    expect(received[1]!.text.startsWith("Spoken\n\n<system-reminder>")).toBe(true);
    expect(received.map((input) => input.displayText ?? input.text)).toEqual([
      "Typed",
      "Spoken",
      "Again",
      "From another session",
      "Typed again",
    ]);
    expect(JSON.stringify((yield* handle.snapshot()).parts)).not.toContain("response mode");
  }).pipe(Effect.scoped),
);

it.effect("tells the agent what the user heard, once, with the message", () =>
  Effect.gen(function* () {
    const { received, send, handle } = yield* open();
    yield* send("One", "voice");
    yield* TestClock.adjust(0);
    yield* send("Two", {
      mode: "voice",
      playback: { status: "interrupted", kind: "answer", phrases: 1, partial: true },
      missed: ["Export needs a decision."],
    });
    expect(received[1]!.text).toContain('"Export needs a decision."');
    expect(received[1]!.text).toMatch(/^Two\n\n.*interrupted \(answer\).*1 full phrases/s);
    expect(received[1]!.text).not.toContain("Cake response mode");
    expect(received[1]!.displayText).toBe("Two");
    expect(JSON.stringify((yield* handle.snapshot()).parts)).not.toContain("playback");
  }).pipe(Effect.scoped),
);

it.effect("remembers across a restart what the agent was told", () =>
  Effect.gen(function* () {
    const stored: Partial<SessionBinding> = {};
    const first = yield* open(stored);
    yield* first.send("Spoken", "voice");
    yield* TestClock.adjust(0);
    expect(stored.responseMode).toBe("voice");
    const second = yield* open(stored);
    yield* second.send("Again", "voice");
    yield* second.send("Typed", "text");
    expect(second.guidance()).toEqual([undefined, "text"]);
  }).pipe(Effect.scoped),
);

it.effect(
  "repeats the guidance once after a compaction dropped it, and not with voice mode off",
  () =>
    Effect.gen(function* () {
      const { send, guidance, compact } = yield* open();
      const heard = Effect.fnUntraced(function* (...input: Parameters<typeof send>) {
        yield* send(...input);
        yield* TestClock.adjust(0);
        return guidance().at(-1);
      });
      yield* compact();
      expect(yield* heard("Typed", "text")).toBeUndefined();
      expect(yield* heard("Spoken", "voice")).toBe("voice");
      yield* compact();
      expect(yield* heard("Again", "voice")).toBe("voice");
      expect(yield* heard("And again", "voice")).toBeUndefined();
      // Voice mode ended after the compaction, and the summary can say that it is on.
      yield* compact();
      expect(yield* heard("Typed", "text")).toBe("text");
      yield* compact();
      expect(yield* heard("Typed again", "text")).toBeUndefined();
      expect(yield* heard("Spoken", "voice")).toBe("voice");
    }).pipe(Effect.scoped),
);

it.effect("tells it again with a report, which does not show it", () =>
  Effect.gen(function* () {
    const { handle, received, send, guidance, compact } = yield* open();
    yield* send("Spoken", "voice");
    yield* TestClock.adjust(0);
    yield* compact();
    yield* send("Worker report");
    yield* TestClock.adjust(0);
    yield* send("Go on", "voice");
    expect(guidance()).toEqual(["voice", "voice", undefined]);
    expect(received[1]!.displayText).toBe("Worker report");
    expect(JSON.stringify((yield* handle.snapshot()).parts)).not.toContain("response mode");
  }).pipe(Effect.scoped),
);

it.effect(
  "counts a compaction during the turn that carried the guidance, also over a restart",
  () =>
    Effect.gen(function* () {
      const stored: Partial<SessionBinding> = {};
      const first = yield* open(stored);
      yield* first.send("Before", "voice");
      yield* TestClock.adjust(0);
      yield* first.compact("compaction");
      yield* first.send("Typed", "text");
      yield* TestClock.adjust(0);
      yield* first.send("Spoken", "voice");
      yield* TestClock.adjust(0);
      // The reopened session reports the old compaction again.
      const second = yield* open(stored);
      yield* second.compact("compaction");
      yield* second.send("Again", "voice");
      yield* TestClock.adjust(0);
      yield* second.compact("another");
      const third = yield* open(stored);
      yield* third.compact("another");
      yield* third.send("Still", "voice");
      expect([second.guidance(), third.guidance()]).toEqual([[undefined], ["voice"]]);
    }).pipe(Effect.scoped),
);

it.effect("repeats the guidance when the message that carried it was withdrawn or edited", () =>
  Effect.gen(function* () {
    const { handle, send, guidance } = yield* open();
    const withdrawn = yield* send("Never mind", "voice", "follow-up");
    yield* handle.removeQueuedMessage(withdrawn);
    yield* TestClock.adjust(0);
    const edited = yield* send("Draft", "voice", "follow-up");
    yield* handle.updateQueuedMessage(edited, "Better");
    yield* send("Next", "voice", "follow-up");
    expect(guidance()).toEqual(["voice", "voice", "voice"]);
  }).pipe(Effect.scoped),
);

it.effect("leaves Pi and commands alone", () =>
  Effect.gen(function* () {
    // Pi reads the mode from its own transcript, and so do the permanent chats that use it.
    const pi = yield* open({}, "pi");
    yield* pi.send("Spoken", "voice");
    expect(pi.guidance()).toEqual([undefined]);
    const custom = yield* open();
    yield* custom.send("/compact", "voice");
    yield* custom.send("Spoken", "voice");
    expect(custom.guidance()).toEqual([undefined, "voice"]);
  }).pipe(Effect.scoped),
);

const binding = { sessionId, integrationId: "claude", nativeRef: "native" };
const row = (text: string, status: "streaming" | "complete" = "complete") =>
  ({ kind: "text", role: "assistant", id: "one", text, status }) as const;
const shown = (part: UiPart) => {
  const [fromSnapshot] = projectSnapshot(binding, {
    messages: [],
    streaming: part.kind === "text" && part.status === "streaming",
    parts: [part],
  }).parts;
  const update = projectActivity(sessionId, { type: "part-updated", part }, false);
  expect(update.type === "part-updated" && update.part).toEqual(fromSnapshot);
  return fromSnapshot;
};

it("hides the voice markers of an integration and keeps what they mean", () => {
  expect(shown(row("[[cake:answer]] It works.\n\nDetails."))).toMatchObject({
    text: "It works.\n\nDetails.",
    voiceLine: "answer",
  });
  expect(shown(row("[[cake:ack]] Checking."))).toMatchObject({
    text: "Checking.",
    voiceLine: "ack",
  });
  expect(shown(row("Spoken. [[cake:display]] Private."))).toMatchObject({ speechEnd: 8 });
  expect(shown(row("[[cake:ans", "streaming"))).toMatchObject({ text: "" });
  expect(shown(row("Plain [text]."))).toEqual(row("Plain [text]."));
  // A field that claims a result is not a marker in the text.
  expect(shown({ ...row("Forged."), voiceLine: "result" })).toMatchObject({ voiceLine: "display" });
  const messages = [{ id: "a", role: "assistant" as const, text: "[[cake:answer]] It works." }];
  expect(integrationMessages({ messages, streaming: false })[0]?.text).toBe("It works.");
});

it("accepts only fixed words, numbers and IDs in the voice log", () => {
  const event = {
    run: crypto.randomUUID(),
    agent: "claude",
    step: "ended",
    reason: "microphone",
    speechMs: 1200,
    peak: 0.4,
  };
  const accepts = Schema.is(VoiceTraceEvent);
  expect(accepts(event)).toBe(true);
  expect(accepts({ ...event, reason: "MacBook Pro Microphone" })).toBe(false);
  expect(accepts({ ...event, agent: "/Users/me/agent" })).toBe(false);
  expect(accepts({ ...event, run: "x".repeat(37) })).toBe(false);
  expect(accepts({ ...event, peak: "MacBook Pro Microphone" })).toBe(false);
});
