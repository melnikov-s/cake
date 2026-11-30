import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";
import {
  PiModelCompletionError,
  UnauthenticatedPiModelError,
  UnknownPiModelError,
} from "../../../../src/contracts/pi/model-data";
import { MEMORY_SUMMARY_ATTEMPTS } from "../../../../src/contracts/cake-chats/memory-blocker";
import {
  memoryWork,
  MemorySummaryError,
  retryMemoryCompletion,
} from "../../../../src/services/opt-memory/memory-work";

it.effect("retries a proven transient failure after bounded backoff, then succeeds", () =>
  Effect.gen(function* () {
    let calls = 0;
    const first = yield* Deferred.make<void>();
    const run = retryMemoryCompletion(async () => {
      calls += 1;
      if (calls === 1) {
        Effect.runSync(Deferred.succeed(first, undefined));
        throw new PiModelCompletionError({ message: "PRIVATE_BODY", category: "transient" });
      }
      return "Recovered";
    });
    const fiber = yield* Effect.forkChild(run);
    yield* Deferred.await(first);
    yield* TestClock.adjust(249);
    expect(calls).toBe(1);
    yield* TestClock.adjust(1);
    expect(yield* Fiber.join(fiber)).toBe("Recovered");
    expect(calls).toBe(2);
  }),
);

/** The provider message may reach logs and the stored failure only as the bounded `detail`. */
const outsideDetail = ({ detail: _, ...rest }: MemorySummaryError) => JSON.stringify(rest);

it.effect("exhausts the transient retry budget, keeping the provider message only as detail", () =>
  Effect.gen(function* () {
    let calls = 0;
    const fiber = yield* Effect.forkChild(
      Effect.flip(
        retryMemoryCompletion(async () => {
          calls += 1;
          throw new PiModelCompletionError({
            message: "SECRET_TOKEN PRIVATE_BODY",
            category: "transient",
          });
        }),
      ),
    );
    yield* TestClock.adjust(250);
    expect(calls).toBe(2);
    yield* TestClock.adjust(499);
    expect(calls).toBe(2);
    yield* TestClock.adjust(1);
    const error = yield* Fiber.join(fiber);
    expect(calls).toBe(MEMORY_SUMMARY_ATTEMPTS);
    expect(error.reason).toBe("transient");
    expect(outsideDetail(error)).not.toMatch(/SECRET_TOKEN|PRIVATE_BODY/);
    expect(error.detail).toBe("SECRET_TOKEN PRIVATE_BODY");
  }),
);

const stochastic = {
  "empty-summary": () => new MemorySummaryError({ reason: "empty-summary" }),
  "tool-output": () =>
    new PiModelCompletionError({ message: "PRIVATE_ARGUMENTS", category: "tool-output" }),
} as const;
const stochasticReasons = Object.keys(stochastic) as (keyof typeof stochastic)[];

it.effect.each(stochasticReasons)(
  "retries an intermittent %s reply at once, then succeeds",
  (reason) =>
    Effect.gen(function* () {
      let calls = 0;
      const answer = yield* retryMemoryCompletion(async () => {
        calls += 1;
        if (calls < MEMORY_SUMMARY_ATTEMPTS) throw stochastic[reason]();
        return "Recovered";
      });
      expect(answer).toBe("Recovered");
      expect(calls).toBe(MEMORY_SUMMARY_ATTEMPTS);
    }),
);

it.effect.each(stochasticReasons)("reports %s only after every attempt failed that way", (reason) =>
  Effect.gen(function* () {
    let calls = 0;
    const error = yield* Effect.flip(
      retryMemoryCompletion(async () => {
        calls += 1;
        throw stochastic[reason]();
      }),
    );
    expect(error.reason).toBe(reason);
    expect(calls).toBe(MEMORY_SUMMARY_ATTEMPTS);
    expect(outsideDetail(error)).not.toContain("PRIVATE_ARGUMENTS");
  }),
);

it.effect.each([
  new UnknownPiModelError({ provider: "fixture", modelId: "missing" }),
  new UnauthenticatedPiModelError({ provider: "fixture", modelId: "fixture" }),
  new PiModelCompletionError({ message: "PRIVATE_BODY", category: "invalid-request" }),
  new PiModelCompletionError({ message: "PRIVATE_BODY", category: "output-limit" }),
  new Error("429 in unknown error text is not proof of transience"),
])("does not retry deterministic or unclassified failures %#", (error) =>
  Effect.gen(function* () {
    let calls = 0;
    const failure = yield* Effect.flip(
      retryMemoryCompletion(async () => {
        calls += 1;
        throw error;
      }),
    );
    expect(calls).toBe(1);
    expect(outsideDetail(failure)).not.toContain("PRIVATE_BODY");
  }),
);

it.effect("bounds the raw-error detail to one short line", () =>
  Effect.gen(function* () {
    const failure = yield* Effect.flip(
      retryMemoryCompletion(async () => {
        throw new PiModelCompletionError({
          message: `400 Bad Request\r\n\t{"error":"${"x".repeat(2_000)}"}`,
          category: "invalid-request",
        });
      }),
    );
    expect(failure.detail).toMatch(/^400 Bad Request \{"error":"x+…$/);
    expect(failure.detail).toHaveLength(500);
  }),
);

it.effect("interrupts backoff before a second provider call", () =>
  Effect.gen(function* () {
    let calls = 0;
    const first = yield* Deferred.make<void>();
    const fiber = yield* Effect.forkChild(
      retryMemoryCompletion(async () => {
        calls += 1;
        Effect.runSync(Deferred.succeed(first, undefined));
        throw new MemorySummaryError({ reason: "transient" });
      }),
    );
    yield* Deferred.await(first);
    yield* TestClock.adjust(100);
    yield* Fiber.interrupt(fiber);
    yield* TestClock.adjust(1_000);
    expect(calls).toBe(1);
  }),
);

it.effect("opens a per-pass circuit for permanent configuration failures", () =>
  Effect.promise(async () => {
    const work = memoryWork(new AbortController().signal);
    let calls = 0;
    const operation = async () => {
      calls += 1;
      throw new UnknownPiModelError({ provider: "fixture", modelId: "missing" });
    };
    await expect(work.complete(operation)).rejects.toMatchObject({ reason: "configuration" });
    await expect(work.complete(operation)).rejects.toMatchObject({ reason: "configuration" });
    expect(calls).toBe(1);
  }),
);

it.effect("keeps a request Cake built invalidly out of the model circuit and retry budget", () =>
  Effect.promise(async () => {
    const work = memoryWork(new AbortController().signal);
    let calls = 0;
    const operation = async () => {
      calls += 1;
      throw new PiModelCompletionError({ message: "PRIVATE_SHAPE", category: "invalid-request" });
    };
    await expect(work.complete(operation)).rejects.toMatchObject({ reason: "invalid-request" });
    await expect(work.complete(operation)).rejects.toMatchObject({ reason: "invalid-request" });
    expect(calls).toBe(2);
  }),
);
