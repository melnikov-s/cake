import { TestClock } from "effect/testing";
import { it } from "@effect/vitest";
import { Effect, Layer, Scope } from "effect";
import { expect } from "vitest";
import queuedIntegration from "../../../fixtures/queued-integration";
import { namedWindows, withOpenWindows } from "../../../fixtures/artifact-window-notes";
import type {
  CakeIntegration,
  IntegrationInput,
  IntegrationEvent,
} from "../../../../src/integration-sdk";
import { openIntegrationSession } from "../../../../src/services/integrations/session";
import {
  SessionBindingStorage,
  type SessionBinding,
} from "../../../../src/services/storage/SessionBindingStorage";
import { options } from "../../helpers/piRuntimeFixture";

const sessionId = "session";

const open = Effect.fn("Test.open")(function* (
  integrationId: string,
  stored: Partial<SessionBinding> = {},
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
            createdAt: 0,
            ...stored,
          }),
        updateMetadata: () => Effect.void,
      }),
    ),
  );
  /** Sends a message while these revisions are open, and says what the agent hears about them. */
  const send = Effect.fn("Test.send")(function* (
    revisions: number[],
    delivery: IntegrationInput["delivery"] = "steer",
  ) {
    const text = withOpenWindows("Look at this", ...revisions);
    const turnId = crypto.randomUUID();
    yield* handle.submit({
      turnId,
      delivery,
      text,
      attachments: [],
      markdown: false,
      internal: { _tag: "UserWithReminders", text, userText: "Look at this", notices: [] },
    });
    yield* TestClock.adjust(0);
    return { turnId, heard: namedWindows(received.at(-1)!.text) };
  });
  const heard = (...input: Parameters<typeof send>) =>
    send(...input).pipe(Effect.map((sent) => sent.heard));
  const compact = Effect.suspend(() => {
    emit({
      type: "part-updated",
      part: { kind: "compaction", id: crypto.randomUUID(), summary: "Summary", tokensBefore: 1 },
    });
    return TestClock.adjust(0);
  });
  return { handle, received, send, heard, compact };
});
const first = ["cake://artifact/plan@r1"];

it.effect.each(["claude", "codex", "custom"])(
  "tells %s about open windows only when they changed, and again after compaction",
  (integrationId) =>
    Effect.gen(function* () {
      const { received, heard, compact } = yield* open(integrationId);
      expect(yield* heard([])).toBeUndefined();
      expect(received[0]!.text).toBe("Look at this");
      expect(yield* heard([1])).toEqual(first);
      expect(yield* heard([1])).toBeUndefined();
      expect(yield* heard([1])).toBeUndefined();
      expect(yield* heard([2])).toEqual(["cake://artifact/plan@r2"]);
      yield* compact;
      expect(yield* heard([2])).toEqual(["cake://artifact/plan@r2"]);
      expect(yield* heard([2])).toBeUndefined();
      yield* compact;
      expect(yield* heard([])).toEqual([]);
      expect(yield* heard([])).toBeUndefined();
      yield* compact;
      expect(yield* heard([])).toBeUndefined();
      // Nobody left an artifact target that the agent never had.
      expect(received.map(({ text }) => text).join()).not.toContain("artifactPresentation");
      expect(received.every((input) => (input.displayText ?? input.text) === "Look at this")).toBe(
        true,
      );
    }).pipe(Effect.scoped),
);

it.effect("says it again when the message was withdrawn, edited or overtaken", () =>
  Effect.gen(function* () {
    const { handle, send, heard } = yield* open("custom");
    const withdrawn = yield* send([1], "follow-up");
    expect(withdrawn.heard).toEqual(first);
    yield* handle.removeQueuedMessage(withdrawn.turnId);
    yield* TestClock.adjust(0);
    const edited = yield* send([1], "follow-up");
    expect(edited.heard).toEqual(first);
    yield* handle.updateQueuedMessage(edited.turnId, "Better");
    expect(yield* heard([1], "follow-up")).toEqual(first);
    // The agent reads this one before the queued message, which then says that it is open.
    expect(yield* heard([])).toEqual([]);
    expect(yield* heard([], "follow-up")).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("tells the agent of a reopened session once what is open", () =>
  Effect.gen(function* () {
    const { heard } = yield* open("custom", { messageCount: 4 });
    expect(yield* heard([])).toEqual([]);
    expect(yield* heard([])).toBeUndefined();
  }).pipe(Effect.scoped),
);
