import { it } from "@effect/vitest";
import { Effect, Fiber, Queue } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";
import type { SpeechEndModel } from "../../../src/contracts/dictation/speech-end";
import {
  PiModelCompletionError,
  type BoundedCompletionInput,
} from "../../../src/contracts/pi/model-data";
import {
  classifiedVerdict,
  judgeSpeechEnd,
  speechEndProblem,
  speechEndStatus,
  statedVerdict,
} from "../../../src/domain/dictation/speech-end";
import type { Classification, ClassificationInput } from "../../../src/services/pi/PiModels";
import { chosen, fixtureChatModel, fixtureClassifier, speechEndLayer } from "../helpers/speechEnd";

const question = { reply: "Which room?", spoken: "The kitchen", timeoutMs: 1_500 };
const finished: Classification = {
  choice: "finished",
  probabilities: { finished: 0.93, unsure: 0.05, unfinished: 0.02 },
};
const noCredit = new PiModelCompletionError({
  message: "402 Insufficient credits",
  category: "completion-failed",
});

describe("verdicts", () => {
  it("takes a classifier's finished only from 70 percent", () => {
    const judged = (choice: string, finished: number) =>
      classifiedVerdict(chosen(choice, finished));
    expect(judged("finished", 0.7)).toBe("finished");
    expect(judged("finished", 0.69)).toBe("unsure");
    expect(judged("unsure", 0.4)).toBe("unsure");
    expect(judged("something else", 0.9)).toBe("unsure");
  });

  it("holds a turn whenever unfinished is the likeliest, however close", () => {
    const judged = (choice: string, [finished, unsure, unfinished]: number[]) =>
      classifiedVerdict({
        choice,
        probabilities: { finished: finished!, unsure: unsure!, unfinished: unfinished! },
      });
    expect(judged("unfinished", [0.02, 0.03, 0.95])).toBe("unfinished");
    expect(judged("unfinished", [0.3, 0.34, 0.36])).toBe("unfinished");
    // A complete statement: sent after the usual pause.
    expect(judged("unsure", [0.1, 0.5, 0.4])).toBe("unsure");
  });

  it("lets the runner-up decide when finished wins below 70 percent", () => {
    const judged = (finished: number, unsure: number, unfinished: number) =>
      classifiedVerdict({ choice: "finished", probabilities: { finished, unsure, unfinished } });
    expect(judged(0.69, 0.11, 0.2)).toBe("unfinished");
    expect(judged(0.6, 0.4, 0)).toBe("unsure");
    expect(judged(0.6, 0.2, 0.2)).toBe("unsure");
    expect(judged(0.7, 0, 0.3)).toBe("finished");
  });

  it("reads the word that a chat model answers", () => {
    expect(statedVerdict("Finished.")).toBe("finished");
    expect(statedVerdict("unfinished")).toBe("unfinished");
    expect(statedVerdict("**unsure**")).toBe("unsure");
    expect(statedVerdict("I would say so")).toBeUndefined();
  });

  for (const [message, category, problem] of [
    ["402 Insufficient credits", "completion-failed", "no-credit"],
    ["429 insufficient_quota: check your billing details", "transient", "no-credit"],
    ["401 No auth credentials found", "completion-failed", "signed-out"],
    ["No API key", "authentication", "signed-out"],
    ["404 No endpoints found for example/judge", "completion-failed", "model-missing"],
    ["429 Too many requests", "completion-failed", "busy"],
    ["fetch failed", "completion-failed", "offline"],
    ["500 Internal error", "completion-failed", "failed"],
  ] as const)
    it(`names the problem in "${message}"`, () => {
      expect(speechEndProblem({ _tag: "PiModelCompletionError", message, category })).toBe(problem);
    });
});

describe("judging a pause", () => {
  it.effect("asks a classifier with only the words and the reply", () => {
    const asked: ClassificationInput[] = [];
    return Effect.gen(function* () {
      expect(yield* judgeSpeechEnd(question)).toEqual({
        verdict: "finished",
        scores: { finished: 93, unsure: 5, unfinished: 2 },
      });
      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatchObject({
        model: { provider: "fixture", modelId: "judge" },
        state: { assistant: "Which room?", user: "The kitchen" },
      });
    }).pipe(
      Effect.provide(
        speechEndLayer({
          classify: (input) => {
            asked.push(input);
            return Effect.succeed(finished);
          },
        }),
      ),
    );
  });

  it.effect("gets the same kind of verdict from a chat model", () => {
    const asked: BoundedCompletionInput[] = [];
    return Effect.gen(function* () {
      expect(yield* judgeSpeechEnd(question)).toEqual({ verdict: "unfinished", scores: null });
      expect(asked[0]?.context).toBe('{"assistant":"Which room?","user":"The kitchen"}');
    }).pipe(
      Effect.provide(
        speechEndLayer(
          {
            complete: (input) => {
              asked.push(input);
              return Effect.succeed("unfinished");
            },
          },
          () => fixtureChatModel,
        ),
      ),
    );
  });

  it.effect("gives up when the pause is over", () =>
    Effect.gen(function* () {
      const answer = yield* judgeSpeechEnd(question).pipe(Effect.forkChild);
      yield* TestClock.adjust(1_500);
      expect(yield* Fiber.join(answer)).toMatchObject({
        problem: "too-slow",
        status: { paused: null },
      });
    }).pipe(Effect.provide(speechEndLayer({ classify: () => Effect.never }))),
  );

  it.effect("stops asking after three failures, tries once a minute, and recovers", () => {
    let calls = 0;
    let working = false;
    return Effect.gen(function* () {
      const ask = judgeSpeechEnd(question);
      expect(yield* ask).toMatchObject({ problem: "no-credit", status: { paused: null } });
      yield* ask;
      const third = yield* ask;
      expect(third).toMatchObject({ status: { paused: "no-credit" } });
      yield* ask;
      yield* TestClock.adjust("59 seconds");
      yield* ask;
      expect(calls).toBe(3);

      yield* TestClock.adjust("1 second");
      const fourth = yield* ask;
      expect(calls).toBe(4);
      // Still the same stretch, so the user is not told again.
      expect(fourth).toEqual(third);
      yield* ask;
      expect(calls).toBe(4);

      working = true;
      yield* TestClock.adjust("1 minute");
      expect(yield* ask).toMatchObject({ verdict: "finished" });
      expect(yield* speechEndStatus()).toMatchObject({ paused: null });
      yield* ask;
      expect(calls).toBe(6);

      working = false;
      yield* Effect.all([ask, ask, ask]);
      const again = yield* speechEndStatus();
      expect(again.paused).toBe("no-credit");
      expect("status" in third && third.status.episode).not.toBe(again.episode);
    }).pipe(
      Effect.provide(
        speechEndLayer({
          classify: () => {
            calls++;
            return working ? Effect.succeed(finished) : Effect.fail(noCredit);
          },
        }),
      ),
    );
  });

  it.effect("starts afresh with another model", () => {
    let model: SpeechEndModel = fixtureClassifier;
    return Effect.gen(function* () {
      yield* Effect.all([1, 2, 3].map(() => judgeSpeechEnd(question)));
      expect((yield* speechEndStatus()).paused).toBe("no-credit");
      model = fixtureChatModel;
      expect((yield* speechEndStatus()).paused).toBeNull();
      expect(yield* judgeSpeechEnd(question)).toMatchObject({ verdict: "unsure" });
    }).pipe(
      Effect.provide(
        speechEndLayer(
          { classify: () => Effect.fail(noCredit), complete: () => Effect.succeed("unsure") },
          () => model,
        ),
      ),
    );
  });

  it.effect("does not count a question that the user talked over", () =>
    Effect.gen(function* () {
      const asked = yield* Queue.unbounded<void>();
      yield* Effect.gen(function* () {
        for (let index = 0; index < 4; index++) {
          const answer = yield* judgeSpeechEnd(question).pipe(Effect.forkChild);
          yield* Queue.take(asked);
          yield* Fiber.interrupt(answer);
        }
        expect((yield* speechEndStatus()).paused).toBeNull();
      }).pipe(
        Effect.provide(
          speechEndLayer({
            classify: () => Queue.offer(asked, undefined).pipe(Effect.andThen(Effect.never)),
          }),
        ),
      );
    }),
  );

  it.effect("needs a model", () =>
    Effect.gen(function* () {
      expect(yield* judgeSpeechEnd(question)).toMatchObject({ problem: "model-missing" });
    }).pipe(
      Effect.provide(
        speechEndLayer(
          { classify: () => Effect.die("Unexpected classification") },
          () => undefined,
        ),
      ),
    ),
  );
});
