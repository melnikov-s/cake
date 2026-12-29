import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";
import { encodeCrossSessionMessage } from "../../../../src/contracts/conversations/cross-session-message";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import type {
  CakeIntegration,
  IntegrationEvent,
  IntegrationInput,
  IntegrationMessage,
} from "../../../../src/integration-sdk";
import { inBackend, openIntegrationSession, temporaryRoot } from "../../helpers/integrationSession";

const configuration = {
  integration: "custom.steered",
  provider: "custom",
  modelId: "mini",
  thinkingLevel: "off",
  fastMode: false,
} as const;

interface AgentOptions {
  /** Settles what a stop ended with `read`, and leaves unread messages out of its transcript. */
  readonly reports?: boolean;
}

/**
 * An agent without a queue of its own, which outlives Cake. It reads a steering message when its
 * step ends, and like any careful integration never starts twice on the same turn ID.
 */
function customAgent({ reports = false }: AgentOptions = {}) {
  const messages: IntegrationMessage[] = [];
  const accepted = new Set<string>();
  const running = new Map<string, { input: IntegrationInput; read: boolean }>();
  /** What it had read, each time it began to answer. */
  const answered: string[][] = [];
  const read: string[] = [];
  const submitted: IntegrationInput[] = [];
  let emit: (event: IntegrationEvent) => void = () => undefined;
  let refusesStop = false;
  let onStop = () => end("aborted");
  let offline = false;
  const visible = ({ text, displayText = text }: IntegrationInput) => displayText;
  const snapshot = () => ({
    messages: messages.slice(),
    streaming: running.size > 0,
    activeTurnIds: [...running.keys()],
  });
  const publish = () => emit({ type: "snapshot", snapshot: snapshot() });
  const show = (input: IntegrationInput) =>
    messages.push({
      id: `row-${messages.length}`,
      role: "user",
      text: visible(input),
      turnId: input.turnId,
    });
  const readAll = () => {
    for (const turn of running.values()) {
      if (turn.read) continue;
      turn.read = true;
      read.push(visible(turn.input));
      if (reports) show(turn.input);
    }
    publish();
  };
  const end = (outcome: "aborted" | "failed") => {
    const ended = [...running];
    running.clear();
    for (const [turnId, turn] of ended) if (reports && !turn.read) accepted.delete(turnId);
    publish();
    for (const [turnId, turn] of ended)
      emit({
        type: "settled",
        turnId,
        outcome,
        ...(outcome === "failed" ? { message: "The agent crashed" } : null),
        ...(reports ? { read: turn.read } : null),
      });
  };
  /** `reads` is what it reports about its steering, which it reads first unless that is false. */
  const finish = (reads?: boolean) => {
    if (reads !== false) readAll();
    const ended = [...running];
    const turnIds = ended.flatMap(([turnId, turn]) => (turn.read ? [turnId] : []));
    running.clear();
    for (const [turnId, turn] of ended) if (!turn.read) accepted.delete(turnId);
    for (const turnId of turnIds)
      messages.push({ id: `row-${messages.length}`, role: "assistant", text: "Done.", turnId });
    publish();
    for (const [turnId, { input }] of ended)
      emit({
        type: "settled",
        turnId,
        outcome: "complete",
        result: "Done.",
        ...(reads !== undefined && input.delivery === "steer" ? { read: reads } : null),
      });
  };
  const integration: CakeIntegration = {
    id: "custom.steered",
    name: "Harbor",
    capabilities: { queue: true, steer: true, recover: true },
    models: {
      async catalog() {
        return {
          providers: [{ id: "custom", name: "Custom", authenticated: true }],
          models: [{ provider: "custom", id: "mini", name: "Mini" }],
        };
      },
    },
    async open(request) {
      emit = request.emit;
      return {
        snapshot: async () => snapshot(),
        async submit(input) {
          if (offline) throw new Error("The agent is offline");
          if (accepted.has(input.turnId)) return;
          accepted.add(input.turnId);
          submitted.push(input);
          const steers = input.delivery === "steer";
          expect(running.size > 0).toBe(steers);
          running.set(input.turnId, { input, read: !steers });
          if (!steers || !reports) show(input);
          if (!steers) {
            read.push(visible(input));
            answered.push(read.slice());
          }
          publish();
        },
        async stop() {
          if (refusesStop) throw new Error("The agent did not stop");
          onStop();
        },
        receipt: async (turnId) => (accepted.has(turnId) ? "consumed" : undefined),
        close: async () => {
          emit = () => undefined;
        },
      };
    },
  };
  return {
    integration,
    answered,
    submitted,
    readAll,
    crash: () => end("failed"),
    finish,
    finishOnStop: () => (onStop = () => finish(false)),
    refuseStop: (value: boolean) => (refusesStop = value),
    goOffline: (value: boolean) => (offline = value),
  };
}
type Agent = ReturnType<typeof customAgent>;

const until = Effect.fn("Test.until")(function* <A, R>(
  read: Effect.Effect<A, unknown, R>,
  accept: (value: A) => boolean,
) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const value = yield* read;
    if (accept(value)) return value;
    yield* Effect.sleep("10 millis");
  }
  return yield* Effect.die(new Error("Timed out waiting for the session"));
});

/** The session, and how each of its turns ended. */
const openWatched = Effect.gen(function* () {
  const settled: string[] = [];
  const failures = new Map<string, string | undefined>();
  const session = yield* openIntegrationSession({
    configuration,
    onTurnSettled: ({ turnId, outcome, message }) =>
      Effect.sync(() => {
        if (outcome === "failed") failures.set(turnId, message);
        settled.push(`${turnId.at(-1)} ${outcome}`);
      }),
  });
  return { ...session, settled, failures };
});
type Session = Effect.Success<typeof openWatched>;

const turnId = (index: number) => `20000000-0000-4000-8000-00000000000${index}`;
const message = (index: number, text: string, delivery: "prompt" | "steer" | "follow-up") =>
  ({ turnId: turnId(index), delivery, text, attachments: [], markdown: false }) as const;
/** What the composer sends when the user types and presses Enter. */
const typed = (index: number, text: string) =>
  ({ ...message(index, text, "prompt"), human: true, resumeQueue: true }) as const;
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
const conversation = (parts: readonly UiPart[]) =>
  parts.flatMap((part) =>
    part.kind === "text" && !part.queuedInput ? [`${part.role}: ${part.text}`] : [],
  );
const notices = ({ handle }: Session) =>
  Effect.map(handle.snapshot(), ({ parts }) =>
    parts.flatMap((part) => (part.kind === "notice" ? [`${part.title}. ${part.detail}`] : [])),
  );
/** The messages that visibly wait, and in which lane. */
const waiting = ({ handle }: Session) =>
  Effect.map(handle.snapshot(), ({ parts }) =>
    parts.flatMap((part) =>
      part.kind === "text" && part.queuedInput ? [`${part.deliveryState}: ${part.text}`] : [],
    ),
  );
const settles = (session: Session, ...expected: readonly string[]) =>
  until(
    Effect.sync(() => session.settled),
    (settled) => expected.every((entry) => settled.includes(entry)),
  );
const settledOnce = ({ settled }: Session) =>
  expect(settled.map((entry) => entry.split(" ")[0])).toEqual([
    ...new Set(settled.map((entry) => entry.split(" ")[0])),
  ]);
const answers = (agent: Agent, count: number) =>
  until(
    Effect.sync(() => agent.answered.length),
    (length) => length === count,
  );
const steer = Effect.fn("Test.steer")(function* (session: Session) {
  yield* session.handle.submit(message(1, "Run the tests", "prompt"));
  yield* session.handle.submit(message(2, "Hurry this up", "steer"));
});

it.live("gives a custom agent the steering message that Stop came before, ahead of the next", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const agent = customAgent({ reports: true });
    yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* steer(session);
        yield* handle.abort({ by: "user" });
        yield* settles(session, "1 aborted");
        yield* Effect.sleep("100 millis");
        expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
        const stopped = yield* handle.snapshot();
        expect(stopped).toMatchObject({ streaming: false, queuePaused: true });
        expect(conversation(stopped.parts)).toEqual(["user: Run the tests"]);
        expect(yield* notices(session)).toEqual([]);

        yield* handle.submit(typed(3, "continue"));
        yield* answers(agent, 2);
        agent.finish();
        yield* answers(agent, 3);
        agent.finish();
        yield* settles(session, "2 complete", "3 complete");
        expect(agent.answered.slice(1)).toEqual([
          ["Run the tests", "Hurry this up"],
          ["Run the tests", "Hurry this up", "continue"],
        ]);
        expect((yield* handle.snapshot()).queuePaused).toBe(false);
        settledOnce(session);
      }),
      root,
      agent.integration,
    );
  }),
);

/** Runs `use` in a session that was steered. */
const steered = <E, R>(
  options: AgentOptions,
  use: (session: Session, agent: Agent) => Effect.Effect<void, E, R>,
) =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const agent = customAgent(options);
    yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* steer(session);
        yield* use(session, agent);
        settledOnce(session);
      }),
      root,
      agent.integration,
    );
  });
const stop = Effect.fn("Test.stop")(function* (session: Session) {
  yield* session.handle.abort({ by: "user" });
  yield* settles(session, "1 aborted");
  yield* Effect.sleep("100 millis");
});
/** Lets the agent answer each message that Cake gives it, one after another. */
const answerAll = Effect.fn("Test.answerAll")(function* (agent: Agent, from: number, to: number) {
  for (let count = from; count <= to; count += 1) {
    yield* answers(agent, count);
    agent.finish();
  }
});
const texts = (agent: Agent) => agent.submitted.map(({ text }) => text);
const inOrder = ["Run the tests", "Hurry this up", "Hurry this up", "continue"];

it.live("doesn't send a steering message again that a custom agent says it read", () =>
  steered({ reports: true }, (session, agent) =>
    Effect.gen(function* () {
      agent.readAll();
      yield* stop(session);
      yield* settles(session, "2 aborted");
      expect(yield* waiting(session)).toEqual([]);
      yield* session.handle.submit(typed(3, "continue"));
      yield* answerAll(agent, 2, 2);
      yield* settles(session, "3 complete");
      expect(texts(agent)).toEqual(["Run the tests", "Hurry this up", "continue"]);
    }),
  ),
);

it.live("keeps a steering message, and says so, when a custom agent can't tell if it read it", () =>
  steered({}, (session, agent) =>
    Effect.gen(function* () {
      const { handle } = session;
      yield* stop(session);
      expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
      expect(yield* notices(session)).toEqual([
        expect.stringMatching(
          /^Cake can’t tell whether Harbor read your message\. “Hurry this up”/,
        ),
      ]);
      yield* handle.submit(typed(3, "continue"));
      yield* answers(agent, 2);
      expect(yield* notices(session)).toEqual([]);
      yield* answerAll(agent, 2, 3);
      yield* settles(session, "2 complete", "3 complete");
      expect(texts(agent)).toEqual(inOrder);
      // The agent would ignore the ID that it already knows.
      expect(new Set(agent.submitted.map(({ turnId }) => turnId)).size).toBe(4);
      expect(agent.submitted[2]?.metadata).not.toHaveProperty("readUnknownBy");
      expect((yield* handle.snapshot()).streaming).toBe(false);
    }),
  ),
);

for (const reports of [true, false])
  it.live(
    `returns the message after a custom agent failed${reports ? "" : ", if it can't tell what it read"}`,
    () =>
      steered({ reports }, (session, agent) =>
        Effect.gen(function* () {
          agent.crash();
          yield* settles(session, "1 failed");
          expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
          expect(yield* session.handle.snapshot()).toMatchObject({
            streaming: false,
            queuePaused: true,
          });
          yield* session.handle.submit(typed(3, "continue"));
          yield* answerAll(agent, 2, 3);
          yield* settles(session, "2 complete", "3 complete");
          expect(texts(agent)).toEqual(inOrder);
        }),
      ),
  );

it.live("sends a queued message to a custom agent now, with the unread one ahead of it", () =>
  steered({ reports: true }, (session, agent) =>
    Effect.gen(function* () {
      const { handle } = session;
      yield* handle.submit(message(3, "continue", "follow-up"));
      yield* handle.submit(message(4, "Later", "follow-up"));
      const { items } = yield* handle.pendingMessages();
      yield* handle.sendQueuedMessageNow(items.find(({ text }) => text === "continue")?.partId);
      yield* answerAll(agent, 2, 4);
      yield* settles(session, "1 aborted", "2 complete", "3 complete", "4 complete");
      expect(texts(agent)).toEqual([...inOrder, "Later"]);
    }),
  ),
);

for (const reports of [true, false])
  it.live(
    `sends a returned message to a custom agent by itself${reports ? "" : ", if it can't tell what it read"}`,
    () =>
      steered({ reports }, (session, agent) =>
        Effect.gen(function* () {
          yield* stop(session);
          const { items } = yield* session.handle.pendingMessages();
          yield* session.handle.sendQueuedMessageNow(items[0]?.partId);
          yield* answerAll(agent, 2, 2);
          yield* settles(session, "2 complete");
          expect(texts(agent)).toEqual(inOrder.slice(0, 3));
          expect(yield* waiting(session)).toEqual([]);
        }),
      ),
  );

it.live("changes nothing when a custom agent refuses to stop", () =>
  steered({ reports: true }, (session, agent) =>
    Effect.gen(function* () {
      const { handle } = session;
      agent.refuseStop(true);
      yield* Effect.exit(handle.abort({ by: "user" }));
      expect(yield* waiting(session)).toEqual([]);
      expect((yield* handle.snapshot()).streaming).toBe(true);
      agent.finish();
      yield* settles(session, "1 complete", "2 complete");
      expect(texts(agent)).toEqual(["Run the tests", "Hurry this up"]);
    }),
  ),
);

it.live("keeps the message in front while a custom agent is offline", () =>
  steered({}, (session, agent) =>
    Effect.gen(function* () {
      const { handle } = session;
      yield* stop(session);
      agent.goOffline(true);
      yield* handle.submit(typed(3, "continue"));
      yield* until(handle.snapshot(), (shown) => JSON.stringify(shown).includes("is offline"));
      expect((yield* waiting(session)).map((row) => row.split(": ")[1])).toEqual([
        "Hurry this up",
        "continue",
      ]);
      agent.goOffline(false);
      yield* handle.setQueuePaused(false);
      yield* answerAll(agent, 2, 3);
      yield* settles(session, "2 complete", "3 complete");
      expect(texts(agent)).toEqual(inOrder);
    }),
  ),
);

for (const reports of [true, false])
  it.live(
    `tells another session that its message ${reports ? "was never read" : "may not have been read"}`,
    () =>
      Effect.gen(function* () {
        const root = yield* temporaryRoot;
        const agent = customAgent({ reports });
        yield* inBackend(
          Effect.gen(function* () {
            const session = yield* openWatched;
            yield* session.handle.submit(message(1, "Run the tests", "prompt"));
            yield* session.handle.submit(delegated(2, "From the parent"));
            yield* stop(session);
            yield* settles(session, "2 failed");
            expect(session.failures.get(turnId(2))).toMatch(
              reports
                ? /^Harbor never read this message/
                : /^Cake can’t tell whether Harbor read this message/,
            );
            expect(yield* waiting(session)).toEqual([]);
            settledOnce(session);
          }),
          root,
          agent.integration,
        );
      }),
  );

for (const reports of [true, false])
  it.live(
    `still has the message of a custom agent after Cake restarts${reports ? "" : ", if it can't tell what it read"}`,
    () =>
      Effect.gen(function* () {
        const root = yield* temporaryRoot;
        const agent = customAgent({ reports });
        yield* inBackend(
          Effect.gen(function* () {
            const session = yield* openWatched;
            yield* steer(session);
            yield* stop(session);
          }),
          root,
          agent.integration,
        );
        yield* inBackend(
          Effect.gen(function* () {
            const session = yield* openWatched;
            yield* session.replay;
            expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
            expect(yield* notices(session)).toHaveLength(reports ? 0 : 1);
            yield* session.handle.submit(typed(3, "continue"));
            yield* answerAll(agent, 2, 3);
            yield* settles(session, "2 complete", "3 complete");
            expect(texts(agent)).toEqual(inOrder);
            settledOnce(session);
          }),
          root,
          agent.integration,
        );
      }),
  );

it.live("goes on after Cake restarts while a custom agent answers a message it got again", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const agent = customAgent();
    const before = yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* steer(session);
        yield* stop(session);
        yield* session.handle.submit(typed(3, "continue"));
        yield* answers(agent, 2);
        return conversation((yield* session.handle.snapshot()).parts);
      }),
      root,
      agent.integration,
    );
    yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* session.replay;
        yield* Effect.sleep("100 millis");
        expect(conversation((yield* session.handle.snapshot()).parts)).toEqual(before);
        expect(session.settled).toEqual([]);
        expect(yield* session.handle.snapshot()).toMatchObject({ streaming: true });
        yield* answerAll(agent, 2, 3);
        yield* settles(session, "2 complete", "3 complete");
        expect(texts(agent)).toEqual(inOrder);
        settledOnce(session);
      }),
      root,
      agent.integration,
    );
  }),
);

for (const away of [false, true])
  it.live(
    `doesn't show or send a message again that a custom agent ${away ? "answered while Cake was closed" : "still answers after Cake restarts"}`,
    () =>
      Effect.gen(function* () {
        const root = yield* temporaryRoot;
        const agent = customAgent();
        const before = yield* inBackend(
          Effect.gen(function* () {
            const session = yield* openWatched;
            const { handle } = session;
            yield* steer(session);
            yield* handle.submit(message(3, "continue", "follow-up"));
            yield* stop(session);
            const { items } = yield* handle.pendingMessages();
            yield* handle.sendQueuedMessageNow(
              items.find(({ text }) => text === "Hurry this up")?.partId,
            );
            yield* answers(agent, 2);
            // The other message still waits after the stop.
            expect((yield* handle.snapshot()).queuePaused).toBe(true);
            return conversation((yield* handle.snapshot()).parts);
          }),
          root,
          agent.integration,
        );
        if (away) agent.finish();
        yield* inBackend(
          Effect.gen(function* () {
            const session = yield* openWatched;
            const { handle } = session;
            yield* session.replay;
            yield* Effect.sleep("100 millis");
            expect((yield* waiting(session)).map((row) => row.split(": ")[1])).toEqual([
              "continue",
            ]);
            expect(yield* notices(session)).toEqual([]);
            if (!away) agent.finish();
            yield* settles(session, "2 complete");
            expect(conversation((yield* handle.snapshot()).parts)).toEqual([
              ...before,
              "assistant: Done.",
            ]);
            yield* handle.setQueuePaused(false);
            yield* answerAll(agent, 3, 3);
            yield* settles(session, "3 complete");
            expect(texts(agent)).toEqual(inOrder);
            settledOnce(session);
          }),
          root,
          agent.integration,
        );
      }),
  );

it.live("sends steering by itself that a custom agent finished without reading, in order", () =>
  steered({ reports: true }, (session, agent) =>
    Effect.gen(function* () {
      const { handle } = session;
      yield* handle.submit(message(3, "And the docs", "steer"));
      yield* handle.submit(message(4, "Later", "follow-up"));
      agent.finish(false);
      yield* answers(agent, 2);
      yield* settles(session, "1 complete");
      expect(session.settled).toEqual(["1 complete"]);
      expect(yield* notices(session)).toEqual([]);
      expect(yield* handle.snapshot()).toMatchObject({ streaming: true, queuePaused: false });
      yield* answerAll(agent, 2, 4);
      yield* settles(session, "2 complete", "3 complete", "4 complete");
      expect(texts(agent)).toEqual([
        "Run the tests",
        "Hurry this up",
        "And the docs",
        "Hurry this up",
        "And the docs",
        "Later",
      ]);
      expect(agent.submitted[3]?.turnId).toBe(turnId(2));
      const { parts } = yield* handle.snapshot();
      expect(conversation(parts).filter((row) => row === "user: Hurry this up")).toHaveLength(1);
    }),
  ),
);

for (const reads of [true, undefined])
  it.live(
    `doesn't send steering again when a custom agent finished ${reads ? "and read it" : "without saying whether it read it"}`,
    () =>
      steered({ reports: reads === true }, (session, agent) =>
        Effect.gen(function* () {
          yield* session.handle.submit(message(3, "Later", "follow-up"));
          agent.finish(reads);
          yield* answerAll(agent, 2, 2);
          yield* settles(session, "1 complete", "2 complete", "3 complete");
          expect(texts(agent)).toEqual(["Run the tests", "Hurry this up", "Later"]);
          expect(yield* waiting(session)).toEqual([]);
          expect(yield* notices(session)).toEqual([]);
        }),
      ),
  );

it.live("sends only the unread steering while the user holds the queue of a custom agent", () =>
  steered({ reports: true }, (session, agent) =>
    Effect.gen(function* () {
      const { handle } = session;
      yield* handle.submit(message(3, "Later", "follow-up"));
      yield* handle.setQueuePaused(true);
      agent.finish(false);
      yield* answerAll(agent, 2, 2);
      yield* settles(session, "2 complete");
      yield* Effect.sleep("100 millis");
      expect((yield* waiting(session)).map((row) => row.split(": ")[1])).toEqual(["Later"]);
      expect(yield* handle.snapshot()).toMatchObject({ streaming: false, queuePaused: true });
      expect(texts(agent)).toEqual(inOrder.slice(0, 3));
    }),
  ),
);

it.live("sends another session's steering that a custom agent finished without reading", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const agent = customAgent({ reports: true });
    yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* session.handle.submit(message(1, "Run the tests", "prompt"));
        yield* session.handle.submit(delegated(2, "From the parent"));
        agent.finish(false);
        yield* answerAll(agent, 2, 2);
        yield* settles(session, "1 complete", "2 complete");
        expect(agent.submitted).toHaveLength(3);
        settledOnce(session);
      }),
      root,
      agent.integration,
    );
  }),
);

it.live("doesn't go on by itself when a custom agent finished just as the user stopped it", () =>
  steered({ reports: true }, (session, agent) =>
    Effect.gen(function* () {
      const { handle } = session;
      agent.finishOnStop();
      yield* handle.abort({ by: "user" });
      yield* settles(session, "1 complete");
      yield* Effect.sleep("100 millis");
      expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
      expect(yield* handle.snapshot()).toMatchObject({ streaming: false, queuePaused: true });
      yield* handle.submit(typed(3, "continue"));
      yield* answerAll(agent, 2, 3);
      yield* settles(session, "2 complete", "3 complete");
      expect(texts(agent)).toEqual(inOrder);
    }),
  ),
);

it.live("treats a Stop as before in the turn of steering that went out by itself", () =>
  steered({ reports: true }, (session, agent) =>
    Effect.gen(function* () {
      agent.finish(false);
      yield* answers(agent, 2);
      yield* session.handle.submit(message(3, "And the docs", "steer"));
      yield* session.handle.abort({ by: "user" });
      yield* settles(session, "2 aborted");
      expect(yield* waiting(session)).toEqual(["steering: And the docs"]);
      yield* session.handle.submit(typed(4, "continue"));
      yield* answerAll(agent, 3, 4);
      yield* settles(session, "3 complete", "4 complete");
      expect(texts(agent).slice(2)).toEqual([
        "Hurry this up",
        "And the docs",
        "And the docs",
        "continue",
      ]);
    }),
  ),
);
