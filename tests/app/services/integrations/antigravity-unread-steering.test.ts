import { observedSnapshot, observedState } from "../../../helpers/observed-snapshot";
import { milestones } from "../../../helpers/milestones";
import { processState as until } from "../../helpers/process-state";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { expect } from "vitest";
import { encodeCrossSessionMessage } from "../../../../src/contracts/conversations/cross-session-message";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import type { CakeIntegration } from "../../../../src/integration-sdk";
import antigravity from "../../../../src/services/integrations/builtin/antigravity/adapter";
import type { FakeAgyState } from "../../../fixtures/fake-agy";
import { installFakeAgy } from "../../../helpers/fakeAgy";
import { inBackend, openIntegrationSession, temporaryRoot } from "../../helpers/integrationSession";

const configuration = {
  integration: "cake.antigravity",
  provider: "antigravity",
  modelId: "default",
  thinkingLevel: "off",
  fastMode: false,
} as const;

/** A project with the fake `agy`. Each `cake` is one lifetime of Cake. */
const setup = Effect.fn("Test.setup")(function* (state?: FakeAgyState) {
  const root = yield* temporaryRoot;
  const fake = installFakeAgy(root, state);
  yield* Effect.addFinalizer(() => Effect.promise(() => fake.ended()));
  const home = join(root, "home");
  yield* Effect.promise(() => mkdir(home));
  const plugin: CakeIntegration = antigravity({ HOME: home, PATH: "/usr/bin:/bin", ...fake.env });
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
type Fake = ReturnType<typeof installFakeAgy>;

/** The session, and how each of its turns ended. */
const openWatched = Effect.gen(function* () {
  const settlement = milestones();
  const settled: string[] = [];
  const failures = new Map<string, string | undefined>();
  const session = yield* openIntegrationSession({
    configuration,
    onTurnSettled: ({ turnId, outcome, message }) =>
      Effect.sync(() => {
        if (outcome === "failed") failures.set(turnId, message);
        settled.push(`${turnId.at(-1)} ${outcome}`);
        settlement.changed();
      }),
  });
  return { ...session, settled, settlement, failures };
});
type Session = Effect.Success<typeof openWatched>;

const turnId = (index: number) => `20000000-0000-4000-8000-00000000000${index}`;
const message = (index: number, text: string, delivery: "prompt" | "steer" | "follow-up") =>
  ({ turnId: turnId(index), delivery, text, attachments: [], markdown: false }) as const;
/** What the composer sends when the user types and presses Enter. */
const typed = (index: number, text: string) =>
  ({ ...message(index, text, "prompt"), human: true, skipPausedQueue: true }) as const;
const delegated = (index: number, text: string) => ({
  ...message(index, "", "steer"),
  text: encodeCrossSessionMessage(text, {
    version: 1,
    messageId: turnId(index),
    threadId: turnId(9),
    sequence: 1,
    expectsResponse: true,
    sender: { sessionId: "parent", title: "Parent", kind: "project-session" },
  }),
});

/** Everything the user said that Antigravity had in front of it, each time it began to answer. */
const answered = (fake: Fake) =>
  fake.log().flatMap(({ event, knows }) => (event === "answering" ? [knows as string[]] : []));
const prompts = (fake: Fake) => fake.log().filter(({ event }) => event === "prompt");
const conversation = (parts: readonly UiPart[]) =>
  parts.flatMap((part) =>
    part.kind === "text" && !part.queuedInput ? [`${part.role}: ${part.text}`] : [],
  );
const notices = (parts: readonly UiPart[]) =>
  parts.flatMap((part) => (part.kind === "notice" ? [`${part.title} ${part.detail}`] : []));
/** The messages that visibly wait, and in which lane. */
const waiting = ({ handle }: Session) =>
  Effect.map(handle.snapshot(), ({ parts }) =>
    parts.flatMap((part) =>
      part.kind === "text" && part.queuedInput ? [`${part.deliveryState}: ${part.text}`] : [],
    ),
  );
const settles = (session: Session, ...expected: readonly string[]) =>
  session.settlement.until(
    Effect.sync(() => session.settled),
    (settled) => expected.every((entry) => settled.includes(entry)),
  );
const settledOnce = ({ settled }: Session) =>
  expect(settled.map((entry) => entry.split(" ")[0])).toEqual([
    ...new Set(settled.map((entry) => entry.split(" ")[0])),
  ]);

/** Antigravity runs a long command, and the user steers it. */
const steerLongCommand = Effect.fn("Test.steerLongCommand")(function* (
  session: Session,
  fake: Fake,
  steering = message(2, "Hurry this up", "steer"),
) {
  yield* session.handle.submit(message(1, "WAIT_FOREVER", "prompt"));
  yield* observedState(session.handle, session.rows, (rows) =>
    rows.some(({ state }) => state === "running"),
  );
  yield* session.handle.submit(steering);
  yield* until(
    Effect.sync(() => prompts(fake)),
    (given) => given.length === 2,
  );
});

it.live("gives Antigravity the steering message that Stop came before, with the next one", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* steerLongCommand(session, fake);
        yield* handle.abort({ by: "user" });
        yield* settles(session, "1 aborted");
        const stopped = yield* handle.snapshot();
        expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
        expect(stopped).toMatchObject({ streaming: false, queuePaused: true });
        expect(conversation(stopped.parts)).toEqual(["user: WAIT_FOREVER"]);
        expect(notices(stopped.parts)).toEqual([]);

        yield* handle.submit(typed(3, "continue"));
        yield* settles(session, "2 complete", "3 complete");
        expect(answered(fake).slice(1)).toEqual([["WAIT_FOREVER", "Hurry this up", "continue"]]);
        const { parts, queuePaused } = yield* handle.snapshot();
        expect(queuePaused).toBe(false);
        expect(conversation(parts)).toEqual([
          "user: WAIT_FOREVER",
          "user: Hurry this up",
          "user: continue",
          "assistant: Echo (gemini-4-neon/high): continue",
        ]);
        settledOnce(session);
      }),
    );
  }),
);

it.live("gives Antigravity the steering message that a crash came before, with the next one", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* steerLongCommand(session, fake);
        fake.kill();
        yield* settles(session, "1 failed");
        expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
        expect(yield* handle.snapshot()).toMatchObject({ streaming: false, queuePaused: true });
        yield* handle.submit(typed(3, "continue"));
        yield* settles(session, "2 complete", "3 complete");
        expect(answered(fake).slice(1)).toEqual([["WAIT_FOREVER", "Hurry this up", "continue"]]);
        settledOnce(session);
      }),
    );
  }),
);

/** Runs `use` in a session whose long command was steered. */
const steered = <E, R>(
  state: FakeAgyState,
  use: (session: Session, fake: Fake) => Effect.Effect<void, E, R>,
) =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup(state);
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* steerLongCommand(session, fake);
        yield* use(session, fake);
        settledOnce(session);
      }),
    );
  });
const stop = Effect.fn("Test.stop")(function* (session: Session) {
  yield* session.handle.abort({ by: "user" });
  yield* settles(session, "1 aborted");
});
const allRead = ["WAIT_FOREVER", "Hurry this up", "continue"];

it.live("doesn't send a steering message again that Antigravity read just before it stopped", () =>
  steered({ onCancel: "reads" }, (session, fake) =>
    Effect.gen(function* () {
      yield* stop(session);
      yield* settles(session, "2 aborted");
      expect(yield* waiting(session)).toEqual([]);
      yield* session.handle.submit(typed(3, "continue"));
      yield* settles(session, "3 complete");
      expect(answered(fake).slice(1)).toEqual([allRead]);
      const { parts } = yield* session.handle.snapshot();
      expect(conversation(parts).filter((row) => row.includes("Hurry"))).toHaveLength(1);
    }),
  ),
);

it.live("returns the message when Antigravity doesn't answer a Stop in time", () =>
  steered({ onCancel: "hangs" }, (session, fake) =>
    Effect.gen(function* () {
      yield* stop(session);
      expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
      expect(yield* session.handle.snapshot()).toMatchObject({ streaming: false });
      yield* session.handle.submit(typed(3, "continue"));
      yield* settles(session, "2 complete", "3 complete");
      expect(answered(fake).slice(1)).toEqual([allRead]);
    }),
  ),
);

it.live("answers what the user says while a Stop is under way, with the unread message", () =>
  steered({ onCancel: "hangs" }, (session, fake) =>
    Effect.gen(function* () {
      const stopping = yield* Effect.forkChild(session.handle.abort({ by: "user" }));
      yield* until(
        Effect.sync(() => fake.log()),
        (log) => log.some((row) => row.event === "cancel"),
      );
      yield* session.handle.submit(typed(3, "continue"));
      yield* Fiber.join(stopping);
      yield* settles(session, "1 aborted", "2 complete", "3 complete");
      expect(answered(fake).slice(1)).toEqual([allRead]);
    }),
  ),
);

it.live("returns a message that Antigravity only acknowledged", () =>
  steered({ acknowledgesSteering: true }, (session, fake) =>
    Effect.gen(function* () {
      yield* until(
        Effect.sync(() => fake.log()),
        (log) => log.some((row) => row.event === "acknowledged"),
      );
      expect(session.settled).toEqual([]);
      yield* stop(session);
      expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
      yield* session.handle.submit(typed(3, "continue"));
      yield* settles(session, "2 complete", "3 complete");
      expect(answered(fake).slice(1)).toEqual([allRead]);
    }),
  ),
);

for (const acknowledgesSteering of [false, true])
  it.live(
    `finishes a steered turn once, with steering that is ${acknowledgesSteering ? "acknowledged at once" : "answered at the end"}`,
    () =>
      steered({ acknowledgesSteering }, (session, fake) =>
        Effect.gen(function* () {
          fake.set({ acknowledgesSteering, finishes: true });
          yield* settles(session, "1 complete", "2 complete");
          expect(yield* waiting(session)).toEqual([]);
          expect(prompts(fake)).toHaveLength(2);
          const { parts, streaming } = yield* session.handle.snapshot();
          expect(streaming).toBe(false);
          expect(conversation(parts).at(-1)).toBe("assistant: Read: WAIT_FOREVER | Hurry this up");
        }),
      ),
  );

it.live("says so when nobody can tell whether Antigravity read the message", () =>
  steered({ noTranscript: true }, (session, fake) =>
    Effect.gen(function* () {
      const { handle } = session;
      yield* stop(session);
      expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
      const { parts } = yield* handle.snapshot();
      expect(notices(parts)).toEqual([
        expect.stringMatching(/^Cake can’t tell whether Antigravity read your message “Hurry/),
      ]);
      yield* handle.submit(typed(3, "continue"));
      yield* settles(session, "2 complete", "3 complete");
      const again = JSON.stringify(prompts(fake).at(-1));
      expect(again.match(/Hurry this up/g)).toHaveLength(1);
      expect(again.indexOf("Hurry this up")).toBeLessThan(again.indexOf("continue"));
      expect(notices((yield* handle.snapshot()).parts)).toEqual([]);
      expect(prompts(fake)).toHaveLength(3);
    }),
  ),
);

it.live("sends a queued message now, with the unread one ahead of it", () =>
  steered({}, (session, fake) =>
    Effect.gen(function* () {
      const { handle } = session;
      yield* handle.submit(message(3, "continue", "follow-up"));
      yield* handle.submit(message(4, "Later", "follow-up"));
      const { items } = yield* handle.pendingMessages();
      yield* handle.sendQueuedMessageNow(items.find(({ text }) => text === "continue")?.partId);
      yield* settles(session, "1 aborted", "2 complete", "3 complete", "4 complete");
      expect(answered(fake).slice(1)).toEqual([allRead, [...allRead, "Later"]]);
    }),
  ),
);

it.live("sends a returned message by itself, or not at all, as the user chooses", () =>
  steered({}, (session, fake) =>
    Effect.gen(function* () {
      const { handle } = session;
      yield* stop(session);
      yield* handle.sendQueuedMessageNow((yield* handle.pendingMessages()).items[0]?.partId);
      yield* settles(session, "2 complete");
      expect(answered(fake).slice(1)).toEqual([["WAIT_FOREVER", "Hurry this up"]]);

      yield* handle.submit(message(3, "WAIT_FOREVER again", "prompt"));
      yield* observedState(session.handle, session.rows, (rows) =>
        rows.some(({ state }) => state === "running"),
      );
      yield* handle.submit(message(4, "Never mind", "steer"));
      yield* until(
        Effect.sync(() => prompts(fake)),
        (given) => given.length === 5,
      );
      yield* handle.abort({ by: "user" });
      yield* settles(session, "3 aborted");
      expect(yield* waiting(session)).toEqual(["steering: Never mind"]);
      yield* handle.removeQueuedMessage((yield* handle.pendingMessages()).items[0]!.partId!);
      yield* handle.submit(typed(5, "continue"));
      yield* settles(session, "4 aborted", "5 complete");
      expect(answered(fake).at(-1)).toEqual([
        "WAIT_FOREVER",
        "Hurry this up",
        "WAIT_FOREVER again",
        "continue",
      ]);
    }),
  ),
);

it.live("keeps several unread messages in order, also when they are stopped again", () =>
  steered({}, (session, fake) =>
    Effect.gen(function* () {
      const { handle } = session;
      yield* handle.submit(message(3, "And the docs", "steer"));
      yield* until(
        Effect.sync(() => prompts(fake)),
        (given) => given.length === 3,
      );
      yield* stop(session);
      expect(yield* waiting(session)).toEqual([
        "steering: Hurry this up",
        "steering: And the docs",
      ]);
      yield* handle.submit(typed(4, "WAIT_FOREVER again"));
      yield* observedState(session.handle, session.rows, (rows) =>
        rows.some(({ state }) => state === "running"),
      );
      yield* handle.abort({ by: "user" });
      yield* settles(session, "2 aborted", "3 aborted", "4 aborted");
      expect(yield* waiting(session)).toEqual([]);
      yield* handle.submit(typed(5, "continue"));
      yield* settles(session, "5 complete");
      const read = ["WAIT_FOREVER", "Hurry this up", "And the docs", "WAIT_FOREVER again"];
      expect(answered(fake).slice(1)).toEqual([read, [...read, "continue"]]);
    }),
  ),
);

it.live(
  "tells another session that Antigravity never read its message, and doesn't resend it",
  () =>
    Effect.gen(function* () {
      const { fake, cake } = yield* setup();
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openWatched;
          yield* steerLongCommand(session, fake, delegated(2, "From the parent"));
          yield* stop(session);
          yield* settles(session, "2 failed");
          expect(session.failures.get(turnId(2))).toMatch(/^Antigravity never read this message/);
          expect(yield* waiting(session)).toEqual([]);
          yield* session.handle.submit(typed(3, "continue"));
          yield* settles(session, "3 complete");
          expect(JSON.stringify(answered(fake).at(-1))).not.toContain("From the parent");
          settledOnce(session);
        }),
      );
    }),
);

it.live("still has the message after Cake restarts, and shows the same conversation again", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* steerLongCommand(session, fake);
        yield* stop(session);
      }),
    );
    const before = yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* session.replay;
        expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
        yield* session.handle.submit(typed(3, "continue"));
        yield* settles(session, "2 complete", "3 complete");
        expect(answered(fake).slice(1)).toEqual([allRead]);
        settledOnce(session);
        return conversation((yield* session.handle.snapshot()).parts);
      }),
    );
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        expect(conversation((yield* session.handle.snapshot()).parts)).toEqual(before);
      }),
    );
  }),
);

it.live("sends a steering message that Antigravity had not read when Cake itself ended", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        yield* steerLongCommand(yield* openWatched, fake);
      }),
    );
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* session.replay;
        yield* settles(session, "1 complete", "2 complete");
        expect(
          answered(fake)
            .at(-1)
            ?.filter((text) => text === "Hurry this up"),
        ).toHaveLength(1);
        expect(prompts(fake).filter((p) => JSON.stringify(p).includes("Hurry"))).toHaveLength(2);
        settledOnce(session);
      }),
    );
  }),
);

type Timing = FakeAgyState["savesSteering"];
/** When `agy` saves a prompt, which nobody has verified for the real one. */
const timings: readonly [string, Timing][] = [
  ["on arrival", "on-arrival"],
  ["when the model reads it", undefined],
  ["a little after the model read it", 300],
];
const longAfter = 60_000;

/** Antigravity writes its reply, or has just written it, when the steering arrives. */
const steeredLate = <E, R>(
  state: FakeAgyState,
  use: (session: Session, fake: Fake) => Effect.Effect<void, E, R>,
  ...steering: readonly (ReturnType<typeof message> | ReturnType<typeof delegated>)[]
) =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup(state);
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* session.handle.submit(message(1, "REPLY_SLOWLY", "prompt"));
        yield* observedSnapshot(session.handle, ({ parts }) =>
          conversation(parts).some((row) => row.startsWith("assistant: Here is")),
        );
        const given = steering.length ? steering : [message(2, "Hurry this up", "steer")];
        for (const [index, input] of given.entries()) {
          yield* session.handle.submit(input);
          yield* until(
            Effect.sync(() => prompts(fake)),
            (all) => all.length === index + 2,
          );
        }
        yield* use(session, fake);
        settledOnce(session);
      }),
    );
  });
/** How often each prompt contains the text. */
const sent = (fake: Fake, text: string) =>
  prompts(fake).flatMap((prompt, index) => (JSON.stringify(prompt).includes(text) ? [index] : []));

for (const [when, savesSteering] of timings) {
  it.live(`never sends steering again that Antigravity read, if it saves it ${when}`, () =>
    steered({ savesSteering }, (session, fake) =>
      Effect.gen(function* () {
        fake.set({ savesSteering, finishes: true });
        yield* settles(session, "1 complete", "2 complete");
        expect(prompts(fake)).toHaveLength(2);
        const { parts, queuePaused } = yield* session.handle.snapshot();
        expect(queuePaused).toBe(false);
        expect(yield* waiting(session)).toEqual([]);
        expect(notices(parts)).toEqual([]);
      }),
    ),
  );

  it.live(`never sends steering again that got a turn of its own, if it is saved ${when}`, () =>
    steeredLate({ savesSteering }, (session, fake) =>
      Effect.gen(function* () {
        const late = { savesSteering, runsLateSteering: true, answersLate: 200 };
        fake.set({ ...late, finishes: true });
        yield* settles(session, "1 complete", "2 complete");
        expect(prompts(fake)).toHaveLength(2);
        const { parts } = yield* session.handle.snapshot();
        expect(conversation(parts)).toEqual([
          "user: REPLY_SLOWLY",
          "assistant: Here is the answer.",
          "user: Hurry this up",
          "assistant: On it.",
        ]);
        expect(notices(parts)).toEqual([]);
        expect(yield* waiting(session)).toEqual([]);
      }),
    ),
  );

  for (const saidAll of [false, true])
    for (const answersLate of [undefined, 200])
      it.live(
        `${savesSteering === "on-arrival" ? "leaves steering alone" : "sends steering by itself"} that came ${saidAll ? "after" : "during"} the last words${answersLate ? " and was answered after the turn" : ""}, if it is saved ${when}`,
        () =>
          steeredLate(
            { savesSteering, saidAll },
            (session, fake) =>
              Effect.gen(function* () {
                const { handle } = session;
                yield* handle.submit(message(4, "Later", "follow-up"));
                fake.set({ savesSteering, answersLate, finishes: true });
                const ends = ["1 complete", "2 complete", "3 complete", "4 complete"];
                yield* settles(session, ...ends);
                const { parts, queuePaused } = yield* handle.snapshot();
                expect(queuePaused).toBe(false);
                expect(notices(parts)).toEqual([]);
                expect(yield* waiting(session)).toEqual([]);
                if (savesSteering === "on-arrival") {
                  expect(prompts(fake)).toHaveLength(4);
                  return;
                }
                expect(sent(fake, "Hurry this up")).toEqual([1, 3]);
                expect(sent(fake, "And the docs")).toEqual([2, 3]);
                expect(sent(fake, "Later")).toEqual([4]);
                expect(conversation(parts)).toEqual([
                  "user: REPLY_SLOWLY",
                  "assistant: Here is the answer.",
                  "user: Hurry this up",
                  "user: And the docs",
                  "assistant: Echo (gemini-4-neon/high): And the docs",
                  "user: Later",
                  "assistant: Echo (gemini-4-neon/high): Later",
                ]);
              }),
            message(2, "Hurry this up", "steer"),
            message(3, "And the docs", "steer"),
          ),
      );
}

/** Nobody can tell, so the message waits, and only what the user does sends it again. */
const waitsUnsure = Effect.fn("Test.waitsUnsure")(function* (session: Session, fake: Fake) {
  const { handle } = session;
  yield* settles(session, "1 complete");
  yield* observedState(session.handle, waiting(session), (rows) => rows.length > 0);
  expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
  const { parts, queuePaused, streaming } = yield* handle.snapshot();
  expect({ queuePaused, streaming }).toEqual({ queuePaused: true, streaming: false });
  expect(notices(parts)).toEqual([
    expect.stringMatching(/^Cake can’t tell whether Antigravity read your message “Hurry/),
  ]);
  expect(prompts(fake)).toHaveLength(2);
  yield* handle.submit(typed(3, "continue"));
  yield* settles(session, "2 complete", "3 complete");
  expect(sent(fake, "Hurry this up")).toEqual([1, 2]);
  expect(notices((yield* handle.snapshot()).parts)).toEqual([]);
});

it.live("neither drops nor resends steering that may have been read, but isn't saved in time", () =>
  steered({ savesSteering: longAfter }, (session, fake) =>
    Effect.gen(function* () {
      fake.set({ savesSteering: longAfter, finishes: true });
      yield* waitsUnsure(session, fake);
    }),
  ),
);

for (const savesSteering of [longAfter, 300])
  it.live(
    `doesn't take steering for unread when the reply went on after it, saved after ${savesSteering} ms`,
    () =>
      steeredLate({}, (session, fake) =>
        Effect.gen(function* () {
          fake.set({ savesSteering, readsSteering: true, finishes: true });
          if (savesSteering === longAfter) return yield* waitsUnsure(session, fake);
          yield* settles(session, "1 complete", "2 complete");
          expect(yield* waiting(session)).toEqual([]);
          expect(prompts(fake)).toHaveLength(2);
        }),
      ),
  );

it.live("sends another session's steering that Antigravity finished without reading", () =>
  steeredLate(
    {},
    (session, fake) =>
      Effect.gen(function* () {
        fake.set({ finishes: true });
        yield* settles(session, "1 complete", "2 complete");
        expect(sent(fake, "From the parent")).toEqual([1, 2]);
      }),
    delegated(2, "From the parent"),
  ),
);

for (const answersLate of [undefined, 200])
  it.live(
    `keeps later steering behind steering that may have been read${answersLate ? ", also when both are answered after the turn" : ""}`,
    () =>
      steeredLate({ noTranscript: true }, (session, fake) =>
        Effect.gen(function* () {
          const { handle } = session;
          fake.set({ noTranscript: true, saidAll: true });
          yield* observedSnapshot(handle, ({ parts }) =>
            conversation(parts).includes("assistant: Here is the answer."),
          );
          yield* handle.submit(message(3, "And the docs", "steer"));
          yield* until(
            Effect.sync(() => prompts(fake)),
            (all) => all.length === 3,
          );
          fake.set({ noTranscript: true, saidAll: true, answersLate, finishes: true });
          yield* observedState(session.handle, waiting(session), (rows) => rows.length === 2);
          expect(yield* waiting(session)).toEqual([
            "steering: Hurry this up",
            "steering: And the docs",
          ]);
          const [notice, ...more] = notices((yield* handle.snapshot()).parts);
          expect(more).toEqual([]);
          expect(notice).toContain("Hurry this up");
          expect(notice).not.toContain("And the docs");
          yield* handle.submit(typed(4, "continue"));
          yield* settles(session, "1 complete", "2 complete", "3 complete", "4 complete");
          expect(sent(fake, "Hurry this up")).toEqual([1, 3]);
          expect(sent(fake, "And the docs")).toEqual([2, 3]);
        }),
      ),
  );

it.live("answers another session apart from the user when both steered too late", () =>
  steeredLate(
    {},
    (session, fake) =>
      Effect.gen(function* () {
        fake.set({ finishes: true });
        yield* settles(session, "1 complete", "2 complete", "3 complete", "4 complete");
        expect(sent(fake, "Hurry this up")).toEqual([1, 4]);
        expect(sent(fake, "From the parent")).toEqual([2, 5]);
        expect(sent(fake, "And the docs")).toEqual([3, 6]);
      }),
    message(2, "Hurry this up", "steer"),
    delegated(3, "From the parent"),
    message(4, "And the docs", "steer"),
  ),
);

it.live("tells another session when Antigravity finished and may have read its message", () =>
  steeredLate(
    {},
    (session, fake) =>
      Effect.gen(function* () {
        fake.set({ savesSteering: longAfter, readsSteering: true, finishes: true });
        yield* settles(session, "1 complete", "2 failed");
        expect(session.failures.get(turnId(2))).toMatch(
          /^Cake can’t tell whether Antigravity read this message/,
        );
        expect(prompts(fake)).toHaveLength(2);
        expect(yield* session.handle.snapshot()).toMatchObject({ queuePaused: false });
      }),
    delegated(2, "From the parent"),
  ),
);

it.live("stops as before while Cake waits for the transcript of a finished turn", () =>
  steered({ savesSteering: longAfter }, (session, fake) =>
    Effect.gen(function* () {
      fake.set({ savesSteering: longAfter, finishes: true });
      yield* observedSnapshot(session.handle, ({ parts }) =>
        conversation(parts).some((row) => row.startsWith("assistant: Read")),
      );
      yield* session.handle.abort({ by: "user" });
      yield* until(
        Effect.sync(() => session.settled),
        (settled) => settled.some((entry) => entry.startsWith("1 ")),
      );
      yield* observedState(session.handle, waiting(session), (rows) => rows.length > 0);
      expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
      expect(yield* session.handle.snapshot()).toMatchObject({ streaming: false });
      yield* session.handle.submit(typed(3, "continue"));
      yield* settles(session, "2 complete", "3 complete");
      expect(prompts(fake)).toHaveLength(3);
    }),
  ),
);
