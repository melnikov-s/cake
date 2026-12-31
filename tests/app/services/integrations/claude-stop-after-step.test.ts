import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { afterEach, expect, vi } from "vitest";
import type { CakeIntegration } from "../../../../src/integration-sdk";
import type { CakeSessionRuntimeAcquireOptions } from "../../../../src/services/integrations/CakeSessionRuntimes";
import claude from "../../../../src/services/integrations/builtin/claude/adapter";
import type { FakeClaudeState } from "../../../fixtures/fake-claude";
import { installFakeClaude } from "../../../helpers/fakeClaude";
import { milestones } from "../../../helpers/milestones";
import { inBackend, openIntegrationSession, temporaryRoot } from "../../helpers/integrationSession";
import { processState as until } from "../../helpers/process-state";

afterEach(() => vi.unstubAllEnvs());

/** A project with the fake `claude`. Each `cake` is one lifetime of Cake. */
const setup = Effect.fn("Test.setup")(function* (state?: FakeClaudeState) {
  const root = yield* temporaryRoot;
  const fake = installFakeClaude(root, state);
  yield* Effect.addFinalizer(() => Effect.promise(() => fake.ended()));
  vi.stubEnv("CLAUDE_CONFIG_DIR", fake.config);
  const home = join(root, "home");
  yield* Effect.promise(() => mkdir(home));
  const plugin: CakeIntegration = claude({ HOME: home, PATH: "/usr/bin:/bin", ...fake.env });
  const dataDir = join(root, "data");
  const cake = <A, E, R>(use: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      yield* Effect.promise(async () => plugin.initialize?.({ dataDir }));
      return yield* inBackend(use, root, {
        ...plugin,
        open: (request) => plugin.open({ ...request, dataDir }),
      });
    });
  return { fake, cake };
});
type Fake = ReturnType<typeof installFakeClaude>;

type Settled = Parameters<NonNullable<CakeSessionRuntimeAcquireOptions["onTurnSettled"]>>[0];

const open = Effect.gen(function* () {
  const settlement = milestones();
  const settled: Settled[] = [];
  const session = yield* openIntegrationSession({
    configuration: {
      integration: "cake.claude",
      provider: "claude",
      modelId: "default",
      thinkingLevel: "off",
      fastMode: false,
    },
    onTurnSettled: (event) =>
      Effect.sync(() => {
        settled.push(event);
        settlement.changed();
      }),
  });
  const settles = (index: number) =>
    Effect.map(
      settlement.until(
        Effect.sync(() => settled.find((event) => event.turnId === turnId(index))),
        (event) => event !== undefined,
      ),
      (event) => event!,
    );
  const waiting = Effect.map(session.handle.snapshot(), ({ parts }) =>
    parts.flatMap((part) =>
      part.kind === "text" && part.queuedInput ? [`${part.deliveryState}: ${part.text}`] : [],
    ),
  );
  return { ...session, settles, waiting };
});

const turnId = (index: number) => `20000000-0000-4000-8000-00000000000${index}`;
const message = (index: number, text: string, delivery: "prompt" | "steer" | "follow-up") =>
  ({ turnId: turnId(index), delivery, text, attachments: [], markdown: false }) as const;
/** What the composer sends when the user types and presses Enter. */
const typed = (index: number, text: string) =>
  ({ ...message(index, text, "prompt"), human: true, skipPausedQueue: true }) as const;
const steps = (fake: Fake) =>
  fake.log().flatMap(({ event, step }) => (event === "step" ? [step as number] : []));
const logged = (fake: Fake, event: string, count = 1) =>
  until(
    Effect.sync(() => fake.log().filter((entry) => entry.event === event).length),
    (found) => found >= count,
  );
const work = "Work in 3 steps of 1000 tokens";

it.live("ends the run after the step, keeps its result, and holds what waits", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup({ waitsAt: 1 });
    yield* cake(
      Effect.gen(function* () {
        const { handle, rows, settles, waiting } = yield* open;
        yield* handle.submit(message(1, work, "prompt"));
        yield* logged(fake, "waiting");
        yield* handle.submit(message(2, "Queued", "follow-up"));
        yield* handle.submit(message(3, "Hurry this up", "steer"));
        yield* logged(fake, "user", 2);
        expect(yield* handle.snapshot()).toMatchObject({ stopsAfterStep: false });
        yield* handle.stopAfterStep!(true);
        expect(yield* handle.snapshot()).toMatchObject({ streaming: true, stopsAfterStep: true });
        expect(steps(fake)).toEqual([]);

        fake.signal("step", "go");
        expect(yield* settles(1)).toMatchObject({
          outcome: "aborted",
          stop: { by: "user" },
          stoppedAfterStep: true,
        });
        expect(steps(fake)).toEqual([1]);
        expect(yield* rows).toMatchObject([{ state: "success", output: "Step 1 is done" }]);
        const stopped = yield* handle.snapshot();
        expect(stopped).toMatchObject({ streaming: false, queuePaused: true });
        expect(stopped.stopsAfterStep).toBeUndefined();
        expect(yield* waiting).toEqual(["steering: Hurry this up", "queued: Queued"]);
        expect(fake.log().filter(({ event }) => event === "answering")).toHaveLength(1);
      }),
    );
    // What it held waits after a restart too, and the request itself is gone.
    fake.set({});
    yield* cake(
      Effect.gen(function* () {
        const { handle, replay, settles, waiting } = yield* open;
        yield* replay;
        expect(yield* waiting).toEqual(["steering: Hurry this up", "queued: Queued"]);
        expect(yield* handle.snapshot()).toMatchObject({ streaming: false, queuePaused: true });
        yield* handle.submit(typed(4, "Work in 2 steps of 10 tokens"));
        expect(yield* settles(4)).toMatchObject({ outcome: "complete" });
        expect(yield* waiting).toEqual(["queued: Queued"]);
        yield* handle.setQueuePaused(false);
        expect(yield* settles(2)).toMatchObject({ outcome: "complete" });
        expect(yield* handle.snapshot()).toMatchObject({ queuePaused: false });
      }),
    );
  }),
);

it.live("goes on when the user takes the request back", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup({ waitsAt: 1 });
    yield* cake(
      Effect.gen(function* () {
        const { handle, settles } = yield* open;
        yield* handle.submit(message(1, work, "prompt"));
        yield* logged(fake, "waiting");
        yield* handle.stopAfterStep!(true);
        yield* handle.stopAfterStep!(false);
        expect(yield* handle.snapshot()).toMatchObject({ stopsAfterStep: false });
        fake.signal("step", "go");
        const settled = yield* settles(1);
        expect(settled).toMatchObject({ outcome: "complete" });
        expect(settled.stoppedAfterStep).toBeUndefined();
        expect(steps(fake)).toEqual([1, 2, 3]);
      }),
    );
  }),
);

it.live("stops at once when the user stops during the wait, and only that turn", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup({ waitsAt: 1 });
    yield* cake(
      Effect.gen(function* () {
        const { handle, settles, waiting } = yield* open;
        yield* handle.submit(message(1, work, "prompt"));
        yield* logged(fake, "waiting");
        yield* handle.submit(message(2, "Queued", "follow-up"));
        yield* handle.stopAfterStep!(true);
        yield* handle.abort({ by: "user" });
        const stopped = yield* settles(1);
        expect(stopped).toMatchObject({ outcome: "aborted", stop: { by: "user" } });
        expect(stopped.stoppedAfterStep).toBeUndefined();
        expect(steps(fake)).toEqual([]);
        expect(yield* waiting).toEqual(["queued: Queued"]);

        fake.set({});
        yield* handle.submit(typed(3, work));
        expect(yield* settles(3)).toMatchObject({ outcome: "complete" });
        expect(steps(fake)).toEqual([1, 2, 3]);
      }),
    );
  }),
);

it.live("changes nothing for a reply that ends first, except that the queue waits", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup({ beginsAfter: 1_000 });
    yield* cake(
      Effect.gen(function* () {
        const { handle, settles, waiting } = yield* open;
        yield* handle.submit(message(1, "Hello", "prompt"));
        yield* logged(fake, "user");
        yield* handle.submit(message(2, "Queued", "follow-up"));
        yield* handle.stopAfterStep!(true);
        const settled = yield* settles(1);
        expect(settled).toMatchObject({ outcome: "complete" });
        expect(settled.stop).toBeUndefined();
        expect(yield* handle.snapshot()).toMatchObject({ streaming: false, queuePaused: true });
        expect(yield* waiting).toEqual(["queued: Queued"]);
        expect(yield* Effect.flip(handle.stopAfterStep!(true))).toMatchObject({
          message: expect.stringContaining("isn’t working now"),
        });

        // It doesn't reach the next turn.
        fake.set({});
        yield* handle.submit(typed(3, work));
        expect(yield* settles(3)).toMatchObject({ outcome: "complete" });
        expect(steps(fake)).toEqual([1, 2, 3]);
        expect(yield* waiting).toEqual(["queued: Queued"]);
      }),
    );
  }),
);

it.live(
  "gives Claude what the user sends past a paused queue, and leaves the queue as it was",
  () =>
    Effect.gen(function* () {
      const { fake, cake } = yield* setup({ waitsAt: 1 });
      const held = ["queued: First", "queued: Second"];
      yield* cake(
        Effect.gen(function* () {
          const { handle, settles, waiting } = yield* open;
          yield* handle.submit(message(1, work, "prompt"));
          yield* logged(fake, "waiting");
          yield* handle.submit(message(2, "First", "follow-up"));
          yield* handle.submit(message(3, "Second", "follow-up"));
          yield* handle.setQueuePaused(true);
          yield* handle.submit(typed(4, "While busy"));
          yield* logged(fake, "user", 2);
          fake.signal("step", "go");
          expect(yield* settles(4)).toMatchObject({ outcome: "complete" });
          // Claude read it in the turn that ran.
          expect(fake.log().filter(({ event }) => event === "answering")).toHaveLength(1);
          expect(yield* waiting).toEqual(held);
          yield* handle.submit(typed(5, "While idle"));
          expect(yield* settles(5)).toMatchObject({ outcome: "complete" });
          expect(yield* waiting).toEqual(held);
          expect(yield* handle.snapshot()).toMatchObject({ streaming: false, queuePaused: true });
        }),
      );
      fake.set({});
      yield* cake(
        Effect.gen(function* () {
          const { handle, replay, settles, waiting } = yield* open;
          yield* replay;
          expect(yield* waiting).toEqual(held);
          expect(yield* handle.snapshot()).toMatchObject({ queuePaused: true });
          yield* handle.submit(typed(6, "After a restart"));
          expect(yield* settles(6)).toMatchObject({ outcome: "complete" });
          expect(yield* waiting).toEqual(held);
          // Nothing is left to resume once the last message is gone.
          yield* handle.removeQueuedMessage(turnId(2));
          expect(yield* handle.snapshot()).toMatchObject({ queuePaused: true });
          yield* handle.removeQueuedMessage(turnId(3));
          expect(yield* handle.snapshot()).toMatchObject({ queuePaused: false });
        }),
      );
    }),
);
