import { it } from "@effect/vitest";
import { Effect, Fiber, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";
import * as application from "../../../src/domain/application/application";
import * as keepAwake from "../../../src/domain/desktop/keepAwake";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { ClientEvents } from "../../../src/services/clients/ClientEvents";
import { SleepBlocker } from "../../../src/services/electron/SleepBlocker";
import {
  CakeSessionRuntimes,
  type CakeSessionRuntimeAcquireOptions,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import { RendererRequestCoordinator } from "../../../src/services/renderer-requests/RendererRequestCoordinator";
import * as subagents from "../../../src/domain/subagents/subagents";
import {
  makeRunningWorkHarness,
  sessionOptions,
  subagentParent,
} from "../helpers/runningWorkHarness";

const session = sessionOptions("ProjectSession", "session", "/cake");
const automation = sessionOptions("AutomationSession", "automation", "/other");
const chat = sessionOptions("CakeChatSession", projectChatSessionId("/cake"), "/cake");

/** Lets everything that is ready run, also what waits for a promise. */
const settle = Effect.promise(async () => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
});
const advance = Effect.fn("Test.advance")(function* (
  duration: `${number} ${"seconds" | "minutes"}`,
) {
  yield* settle;
  yield* TestClock.adjust(duration);
  yield* settle;
});

/** The real definition of running work under the real policy, with a counted blocker. */
const start = Effect.fn("Test.start")(function* () {
  let holds = 0;
  let acquired = 0;
  const run = yield* keepAwake.run().pipe(
    Effect.provideService(
      SleepBlocker,
      SleepBlocker.of({
        hold: () =>
          Effect.acquireRelease(
            Effect.sync(() => {
              holds += 1;
              acquired += 1;
            }),
            () => Effect.sync(() => (holds -= 1)),
          ).pipe(Effect.asVoid),
      }),
    ),
    Effect.forkScoped,
  );
  yield* settle;
  return {
    run,
    held: Effect.andThen(
      settle,
      Effect.sync(() => holds),
    ),
    acquired: () => acquired,
  };
});

const work = Effect.fn("Test.work")(function* (options: CakeSessionRuntimeAcquireOptions) {
  const handle = yield* (yield* CakeSessionRuntimes).acquire(options);
  yield* handle.prompt("work");
  yield* settle;
  return handle;
});

const withHarness = <A, E, R>(
  test: (harness: ReturnType<typeof makeRunningWorkHarness>) => Effect.Effect<A, E, R>,
) =>
  Effect.suspend(() => {
    const harness = makeRunningWorkHarness();
    return test(harness).pipe(Effect.provide(harness.layer));
  });

it.effect("holds once through overlapping work, until 30 seconds after the last ends", () =>
  withHarness(({ turns }) =>
    Effect.gen(function* () {
      const { held, acquired } = yield* start();
      expect(yield* held).toBe(0);
      yield* work(session);
      expect(yield* held).toBe(1);
      yield* work(automation);
      turns.get("session")?.resolve();
      yield* advance("10 minutes");
      expect(yield* held).toBe(1);
      turns.get("automation")?.resolve();
      yield* advance("29 seconds");
      expect(yield* held).toBe(1);
      yield* advance("1 seconds");
      expect(yield* held).toBe(0);
      expect(acquired()).toBe(1);
    }),
  ),
);

it.effect("keeps the same hold when the next work starts right after the last", () =>
  withHarness(({ turns }) =>
    Effect.gen(function* () {
      const { held, acquired } = yield* start();
      yield* work(session);
      turns.get("session")?.resolve();
      yield* advance("20 seconds");
      yield* work(automation);
      yield* advance("20 seconds");
      expect(yield* held).toBe(1);
      expect(acquired()).toBe(1);
    }),
  ),
);

it.effect("holds for a subagent after its chat's own turn has ended", () =>
  withHarness(({ turns, reportsOnly }) =>
    Effect.gen(function* () {
      const { held } = yield* start();
      reportsOnly.add(chat.runtime.sessionId ?? "");
      yield* subagents.start({ task: "Look", model: { prefer: "current" } }, subagentParent(chat));
      yield* advance("2 minutes");
      expect(yield* held).toBe(1);
      for (const turn of turns.values()) turn.resolve();
      yield* advance("30 seconds");
      expect(yield* held).toBe(0);
    }),
  ),
);

it.effect.each(["fails", "is stopped"])("lets the Mac sleep when the last work %s", (ending) =>
  withHarness(({ turns }) =>
    Effect.gen(function* () {
      const { held } = yield* start();
      const handle = yield* work(session);
      expect(yield* held).toBe(1);
      if (ending === "fails") turns.get("session")?.reject(new Error("No model"));
      else yield* handle.abort();
      yield* advance("30 seconds");
      expect(yield* held).toBe(0);
    }),
  ),
);

it.effect("lets go at once when Cake quits", () =>
  withHarness(() =>
    Effect.gen(function* () {
      const { held, run } = yield* start();
      yield* work(session);
      expect(yield* held).toBe(1);
      yield* Fiber.interrupt(run);
      expect(yield* held).toBe(0);
    }),
  ),
);

it.effect("does not hold for a session that waits for the user", () =>
  withHarness(() =>
    Effect.gen(function* () {
      const requests = yield* RendererRequestCoordinator;
      yield* requests.bind({ _tag: "ProjectSession", sessionId: "session" }, 1);
      const events = yield* Queue.unbounded<string>();
      yield* (yield* ClientEvents).application(1).pipe(
        Stream.runForEach(({ type }) => Queue.offer(events, type)),
        Effect.forkScoped,
      );
      expect(yield* Queue.take(events)).toBe("renderer-events-ready");
      const { held } = yield* start();
      yield* work(session);
      expect(yield* held).toBe(1);
      const answered = new AbortController();
      yield* requests
        .requestInterview(
          "session",
          {
            id: "call",
            sessionId: "session",
            request: {
              protocol: "cake.request/v1",
              id: "choice",
              title: "Choose",
              responseSchema: { type: "object", properties: { answer: { type: "boolean" } } },
              view: { type: "form", fields: [{ id: "answer", label: "Answer", type: "checkbox" }] },
              fallback: { markdown: "Choose" },
            },
          },
          answered.signal,
        )
        .pipe(Effect.forkScoped);
      yield* advance("30 seconds");
      expect(yield* held).toBe(0);
      answered.abort();
      expect(yield* held).toBe(1);
    }),
  ),
);

it.effect("lets go of a turn that was silent for an hour, and holds again when it goes on", () =>
  withHarness(({ progress }) =>
    Effect.gen(function* () {
      const { held } = yield* start();
      yield* work(session);
      yield* advance("50 minutes");
      progress.get("session")?.();
      yield* advance("50 minutes");
      expect(yield* held).toBe(1);
      yield* advance("11 minutes");
      expect(yield* held).toBe(0);
      progress.get("session")?.();
      yield* advance("1 minutes");
      expect(yield* held).toBe(1);
    }),
  ),
);

it.effect("holds for a command left in the background, but not for longer than an hour", () =>
  withHarness(() =>
    Effect.gen(function* () {
      const sessions = yield* CakeSessionRuntimes;
      const { held } = yield* start().pipe(
        Effect.provideService(CakeSessionRuntimes, {
          ...sessions,
          liveSessions: () =>
            Effect.succeed([
              {
                sessionId: "session",
                workingDirectory: "/cake",
                working: false,
                backgroundCommand: true,
                lastEventAt: 0,
              },
            ]),
        }),
      );
      expect(yield* held).toBe(1);
      yield* advance("59 minutes");
      expect(yield* held).toBe(1);
      yield* advance("2 minutes");
      expect(yield* held).toBe(0);
    }),
  ),
);

it.effect("follows the setting at once, in both directions", () =>
  withHarness(() =>
    Effect.gen(function* () {
      const { held } = yield* start();
      yield* application.setKeepAwakeWhileAgentsWork(false);
      yield* work(session);
      expect(yield* held).toBe(0);
      yield* application.setKeepAwakeWhileAgentsWork(true);
      expect(yield* held).toBe(1);
      yield* application.setKeepAwakeWhileAgentsWork(false);
      expect(yield* held).toBe(0);
    }),
  ),
);
