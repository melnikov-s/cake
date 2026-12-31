import { observedSnapshot, observedState } from "../../../helpers/observed-snapshot";
import { milestones } from "../../../helpers/milestones";
import { processState as until } from "../../helpers/process-state";
import { chmod, mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { afterEach, expect, vi } from "vitest";
import { encodeCrossSessionMessage } from "../../../../src/contracts/conversations/cross-session-message";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import type { CakeIntegration } from "../../../../src/integration-sdk";
import claude from "../../../../src/services/integrations/builtin/claude/adapter";
import type { FakeClaudeState } from "../../../fixtures/fake-claude";
import { installFakeClaude } from "../../../helpers/fakeClaude";
import {
  inBackend,
  openIntegrationSession,
  sessionId,
  temporaryRoot,
} from "../../helpers/integrationSession";

afterEach(() => vi.unstubAllEnvs());

const configuration = {
  integration: "cake.claude",
  provider: "claude",
  modelId: "default",
  thinkingLevel: "off",
  fastMode: false,
} as const;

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

const plain = (text: string) => text.split("\n\n").at(-1) ?? "";
/** Everything the user said that Claude had in front of it, each time it began to answer. */
const answered = (fake: Fake) =>
  fake
    .log()
    .flatMap(({ event, knows }) =>
      event === "answering"
        ? [
            (knows as string[])
              .map(plain)
              .filter((text) => !text.startsWith("[Request interrupted")),
          ]
        : [],
    );
const conversation = (parts: readonly UiPart[]) =>
  parts.flatMap((part) =>
    part.kind === "text" && !part.queuedInput ? [`${part.role}: ${part.text}`] : [],
  );
/** The messages that visibly wait, and in which lane. */
const waiting = ({ handle }: Session) =>
  Effect.map(handle.snapshot(), ({ parts }) =>
    parts.flatMap((part) =>
      part.kind === "text" && part.queuedInput ? [`${part.deliveryState}: ${part.text}`] : [],
    ),
  );
const queueLog = (fake: Fake) =>
  Effect.promise(async () => {
    const projects = join(fake.config, "projects");
    const [directory = ""] = await readdir(projects);
    const source = await readFile(join(projects, directory, `${sessionId}.jsonl`), "utf8");
    return {
      source,
      operations: source
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
        .flatMap(({ type, operation, reason }) =>
          type === "queue-operation" ? [[operation, reason].filter(Boolean).join(" ")] : [],
        ),
    };
  });
const settles = (session: Session, ...expected: readonly string[]) =>
  session.settlement.until(
    Effect.sync(() => session.settled),
    (settled) => expected.every((entry) => settled.includes(entry)),
  );

/** Claude runs a long command, and the user steers it. */
const steerLongCommand = Effect.fn("Test.steerLongCommand")(function* (
  session: Session,
  fake: Fake,
  steering = message(2, "Hurry this up", "steer"),
) {
  yield* session.handle.submit(message(1, "Run the long command", "prompt"));
  yield* observedState(session.handle, session.rows, (rows) =>
    rows.some(({ state }) => state === "running"),
  );
  const given = fake.log().filter(({ event }) => event === "user").length;
  yield* session.handle.submit(steering);
  yield* until(
    Effect.sync(() => fake.log().filter(({ event }) => event === "user").length),
    (count) => count > given,
  );
});

it.live(
  "gives Claude the steering message that Stop came before, with what the user says next",
  () =>
    Effect.gen(function* () {
      const { fake, cake } = yield* setup();
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openWatched;
          const { handle } = session;
          yield* steerLongCommand(session, fake);
          yield* handle.abort({ by: "user" });
          yield* settles(session, "1 aborted");
          // As in the log of the real session in which this message was lost.
          const { operations, source } = yield* queueLog(fake);
          expect(operations.slice(-2)).toEqual(["enqueue", "remove cleared_on_cancel"]);
          expect(source).not.toContain("Hurry this up");

          // Claude stays stopped, and the message visibly waits instead of looking sent.
          const stopped = yield* handle.snapshot();
          expect(stopped).toMatchObject({ streaming: false, queuePaused: true });
          expect(conversation(stopped.parts)).toEqual(["user: Run the long command"]);
          expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
          expect(answered(fake)).toHaveLength(1);

          yield* handle.submit(typed(3, "continue"));
          yield* settles(session, "2 complete", "3 complete");
          expect(answered(fake).slice(1)).toEqual([
            ["Run the long command", "Hurry this up", "continue"],
          ]);
          const { parts, queuePaused } = yield* handle.snapshot();
          expect(queuePaused).toBe(false);
          expect(conversation(parts)).toEqual([
            "user: Run the long command",
            "user: Hurry this up",
            "user: continue",
            "assistant: Echo: continue",
          ]);
          expect(session.settled).toHaveLength(3);
        }),
      );
    }),
);

/** Steers the long command and stops it, so that the steering message was not read. */
const stopUnread = Effect.fn("Test.stopUnread")(function* (session: Session, fake: Fake) {
  yield* steerLongCommand(session, fake);
  yield* session.handle.abort({ by: "user" });
  yield* settles(session, "1 aborted");
  expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
});
const settledOnce = ({ settled }: Session) =>
  expect(settled.map((entry) => entry.split(" ")[0])).toEqual([
    ...new Set(settled.map((entry) => entry.split(" ")[0])),
  ]);
const users = (fake: Fake) =>
  fake.log().flatMap(({ event, message }) => {
    if (event !== "user") return [];
    const { content } = message.message;
    return [plain(typeof content === "string" ? content : content.at(-1).text)];
  });

it.live("shows that a steering message waits, until Claude reads it", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* steerLongCommand(session, fake);
        yield* observedState(session.handle, waiting(session), (rows) => rows.length > 0);
        expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
        expect(conversation((yield* handle.snapshot()).parts)).toEqual([
          "user: Run the long command",
        ]);
        fake.signal("command", "go");
        yield* settles(session, "1 complete", "2 complete");
        expect(yield* waiting(session)).toEqual([]);
        // It is shown where Claude read it, which is after the command.
        const { parts } = yield* handle.snapshot();
        expect(
          parts.flatMap((part) =>
            part.kind === "text" ? [part.text] : part.kind === "tool" ? ["command"] : [],
          ),
        ).toEqual([
          "Run the long command",
          "command",
          "Hurry this up",
          "Read: Run the long command | Hurry this up",
        ]);
        settledOnce(session);
      }),
    );
  }),
);

it.live("returns several unread messages in order, and gives them to Claude in one turn", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* steerLongCommand(session, fake);
        yield* handle.submit(message(3, "And be careful", "steer"));
        yield* handle.submit(message(4, "Queued", "follow-up"));
        yield* handle.abort({ by: "user" });
        yield* settles(session, "1 aborted");
        const all = ["steering: Hurry this up", "steering: And be careful", "queued: Queued"];
        expect(yield* waiting(session)).toEqual(all);
        expect(session.settled).toEqual(["1 aborted"]);

        // What was queued on purpose waits until the user resumes the queue.
        yield* handle.submit(typed(5, "continue"));
        yield* settles(session, "2 complete", "3 complete", "5 complete");
        expect(yield* waiting(session)).toEqual(["queued: Queued"]);
        expect(yield* handle.snapshot()).toMatchObject({ streaming: false, queuePaused: true });
        yield* handle.setQueuePaused(false);
        yield* settles(session, "4 complete");
        const before = ["Run the long command", "Hurry this up", "And be careful", "continue"];
        expect(answered(fake).slice(1)).toEqual([before, [...before, "Queued"]]);
        settledOnce(session);
      }),
    );
  }),
);

it.live("keeps a message waiting that is stopped again", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* stopUnread(session, fake);
        // Claude Code cancels both before it begins, and reports no result for them.
        fake.set({ beginsAfter: 1_000 });
        yield* handle.submit(typed(3, "continue"));
        yield* until(
          Effect.sync(() => users(fake)),
          (given) => given.includes("continue"),
        );
        yield* handle.abort({ by: "user" });
        fake.set({});
        yield* observedSnapshot(handle, ({ streaming }) => !streaming);
        yield* handle.submit(typed(4, "go on"));
        yield* settles(session, "4 complete");
        expect(answered(fake).at(-1)).toEqual([
          "Run the long command",
          "Hurry this up",
          "continue",
          "go on",
        ]);
        expect(yield* waiting(session)).toEqual([]);
        settledOnce(session);
      }),
    );
  }),
);

it.live("returns a message that Stop came before, when Claude had not even begun with it", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup({ beginsAfter: 1_500 });
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* handle.submit(typed(1, "Fix the header"));
        yield* until(
          Effect.sync(() => users(fake)),
          (given) => given.length > 0,
        );
        // No result is coming: a hung abort must trip the watchdog.
        yield* handle.abort({ by: "user" }).pipe(Effect.timeout("3 seconds"));
        expect(yield* waiting(session)).toEqual(["steering: Fix the header"]);
        fake.set({});
        yield* handle.submit(typed(2, "continue"));
        yield* settles(session, "1 complete", "2 complete");
        expect(answered(fake).at(-1)).toEqual(["Fix the header", "continue"]);
      }),
    );
  }),
);

it.live("sends a returned message by itself, edited, or not at all, as the user chooses", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* stopUnread(session, fake);
        yield* handle.updateQueuedMessage(turnId(2), "Hurry this up, please");
        expect(yield* waiting(session)).toEqual(["steering: Hurry this up, please"]);
        yield* handle.sendQueuedMessageNow(turnId(2));
        yield* settles(session, "2 complete");
        expect(answered(fake).at(-1)).toEqual(["Run the long command", "Hurry this up, please"]);

        yield* handle.submit(message(3, "Run the long command", "prompt"));
        yield* observedState(
          session.handle,
          session.rows,
          (rows) => rows.at(-1)?.state === "running",
        );
        yield* handle.submit(message(4, "Never mind", "steer"));
        yield* handle.abort({ by: "user" });
        yield* settles(session, "3 aborted");
        yield* handle.removeQueuedMessage(turnId(4));
        yield* settles(session, "4 aborted");
        yield* handle.submit(typed(5, "continue"));
        yield* settles(session, "5 complete");
        expect(answered(fake).at(-1)).not.toContain("Never mind");
        settledOnce(session);
      }),
    );
  }),
);

it.live("sends a returned message, and what waits behind it, when the user resumes the queue", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* stopUnread(session, fake);
        yield* session.handle.submit(message(3, "Queued", "follow-up"));
        yield* session.handle.setQueuePaused(false);
        yield* settles(session, "2 complete", "3 complete");
        const first = ["Run the long command", "Hurry this up"];
        expect(answered(fake).slice(1)).toEqual([first, [...first, "Queued"]]);
        settledOnce(session);
      }),
    );
  }),
);

it.live("changes or withdraws a steering message that still waits, without a Stop", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* steerLongCommand(session, fake);
        yield* handle.submit(message(3, "Never mind", "steer"));
        yield* observedState(session.handle, waiting(session), (rows) => rows.length === 2);
        yield* handle.updateQueuedMessage(turnId(2), "Take your time");
        yield* handle.removeQueuedMessage(turnId(3));
        yield* settles(session, "3 aborted");
        expect(yield* waiting(session)).toEqual(["steering: Take your time"]);
        fake.signal("command", "go");
        yield* settles(session, "1 complete", "2 complete");
        expect(conversation((yield* handle.snapshot()).parts).at(-1)).toBe(
          "assistant: Read: Run the long command | Take your time",
        );
        // Claude has read it now.
        expect(String(yield* Effect.flip(handle.removeQueuedMessage(turnId(2))))).toContain(
          "no longer queued",
        );
      }),
    );
  }),
);

it.live.each(["the queued message", "the steering message"])(
  "gives Claude the unread message too when the user sends %s now",
  (which) =>
    Effect.gen(function* () {
      const { fake, cake } = yield* setup();
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openWatched;
          const { handle } = session;
          yield* steerLongCommand(session, fake);
          yield* handle.submit(message(3, "Queued", "follow-up"));
          const queued = which === "the queued message";
          yield* handle.sendQueuedMessageNow(turnId(queued ? 3 : 2));
          yield* settles(session, "1 aborted", "2 complete", "3 complete");
          const first = ["Run the long command", "Hurry this up"];
          expect(answered(fake).slice(1)).toEqual(
            queued ? [[...first, "Queued"]] : [first, [...first, "Queued"]],
          );
          expect(yield* waiting(session)).toEqual([]);
          settledOnce(session);
        }),
      );
    }),
);

it.live.each(["hangs", "refuses"] as const)(
  "loses nothing when Claude Code %s at a Stop and Cake ends it",
  (onInterrupt) =>
    Effect.gen(function* () {
      const { fake, cake } = yield* setup({ onInterrupt });
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openWatched;
          const { handle } = session;
          yield* steerLongCommand(session, fake);
          yield* handle.abort({ by: "user" });
          yield* settles(session, "1 aborted");
          expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
          expect(yield* handle.snapshot()).toMatchObject({ streaming: false, queuePaused: true });
          yield* handle.submit(typed(3, "continue"));
          yield* settles(session, "2 complete", "3 complete");
          expect(fake.log().filter(({ event }) => event === "start").length).toBeGreaterThan(1);
          expect(answered(fake).at(-1)).toEqual([
            "Run the long command",
            "Hurry this up",
            "continue",
          ]);
          settledOnce(session);
        }),
      );
    }),
);

it.live.each([
  { onInterrupt: "reads" },
  { onInterrupt: "reads-listed" },
  { onInterrupt: "reads", silentAboutReading: true },
  { onInterrupt: "reads-listed", silentAboutReading: true },
] as const)("does not give Claude a message again that it read just before Stop: %o", (state) =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup(state);
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* steerLongCommand(session, fake);
        yield* handle.abort({ by: "user" });
        yield* settles(session, "1 aborted", "2 aborted");
        expect(yield* waiting(session)).toEqual([]);
        yield* handle.submit(typed(3, "continue"));
        yield* settles(session, "3 complete");
        expect(answered(fake).at(-1)).toEqual([
          "Run the long command",
          "Hurry this up",
          "continue",
        ]);
        expect(users(fake)).toEqual(["Run the long command", "Hurry this up", "continue"]);
        expect(conversation((yield* handle.snapshot()).parts)).toContain("user: Hurry this up");
      }),
    );
  }),
);

it.live("returns the message also from a Claude Code that does not say when it reads one", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup({ silentAboutReading: true });
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* steerLongCommand(session, fake);
        // Nothing is said, so it is not shown as waiting either.
        expect(yield* waiting(session)).toEqual([]);
        yield* session.handle.abort({ by: "user" });
        yield* settles(session, "1 aborted");
        expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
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
        yield* stopUnread(session, fake);
        yield* session.handle.submit(message(4, "Queued", "follow-up"));
      }),
    );
    const shown = yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        yield* session.replay;
        expect(yield* waiting(session)).toEqual(["steering: Hurry this up", "queued: Queued"]);
        expect(yield* session.handle.snapshot()).toMatchObject({
          streaming: false,
          queuePaused: true,
        });
        expect(answered(fake)).toHaveLength(1);
        yield* session.handle.submit(typed(3, "continue"));
        yield* settles(session, "2 complete", "3 complete");
        expect(yield* waiting(session)).toEqual(["queued: Queued"]);
        yield* session.handle.setQueuePaused(false);
        yield* settles(session, "4 complete");
        expect(answered(fake)[1]).toEqual(["Run the long command", "Hurry this up", "continue"]);
        const { parts } = yield* session.handle.snapshot();
        return parts.flatMap((part) =>
          part.kind === "text"
            ? [[part.role, part.text, part.turnId, part.responseToTurnIds ?? []]]
            : [],
        );
      }),
    );
    expect(shown).toContainEqual([
      "assistant",
      "Echo: continue",
      undefined,
      [turnId(2), turnId(3)],
    ]);
    yield* cake(
      Effect.gen(function* () {
        const { parts } = yield* (yield* openWatched).handle.snapshot();
        expect(
          parts.flatMap((part) =>
            part.kind === "text"
              ? [[part.role, part.text, part.turnId, part.responseToTurnIds ?? []]]
              : [],
          ),
        ).toEqual(shown);
      }),
    );
  }),
);

it.live(
  "tells another session that Claude never read its message, and does not send it later",
  () =>
    Effect.gen(function* () {
      const { fake, cake } = yield* setup();
      yield* cake(
        Effect.gen(function* () {
          const session = yield* openWatched;
          const { handle } = session;
          yield* steerLongCommand(session, fake, delegated(2, "Theirs"));
          yield* handle.submit(message(3, "Mine", "steer"));
          yield* handle.abort({ by: "user" });
          yield* settles(session, "1 aborted", "2 failed");
          expect(session.failures.get(turnId(2))).toBe(
            "Claude never read this message, and Cake won’t send it again. The turn was stopped first.",
          );
          expect(yield* waiting(session)).toEqual(["steering: Mine"]);
          yield* handle.submit(typed(4, "continue"));
          yield* settles(session, "3 complete", "4 complete");
          expect(answered(fake).at(-1)).toEqual(["Run the long command", "Mine", "continue"]);
          settledOnce(session);
        }),
      );
    }),
);

it.live("answers what the user says while a Stop is still under way, with the unread message", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup({ onInterrupt: "hangs" });
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* steerLongCommand(session, fake);
        const stopping = yield* Effect.forkChild(handle.abort({ by: "user" }));
        yield* until(
          Effect.sync(() => fake.log()),
          (log) => log.some(({ request }) => request?.subtype === "interrupt"),
        );
        yield* handle.submit(typed(3, "continue"));
        yield* Fiber.join(stopping);
        yield* settles(session, "1 aborted", "2 complete", "3 complete");
        expect(answered(fake).at(-1)).toEqual([
          "Run the long command",
          "Hurry this up",
          "continue",
        ]);
      }),
    );
  }),
);

it.live("gives Claude the steering message that a crash came before, with the next one", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* steerLongCommand(session, fake);
        yield* handle.submit(message(4, "Queued", "follow-up"));
        fake.kill();
        yield* settles(session, "1 failed");
        expect(yield* waiting(session)).toEqual(["steering: Hurry this up", "queued: Queued"]);
        expect(yield* handle.snapshot()).toMatchObject({ streaming: false, queuePaused: true });
        yield* handle.submit(typed(3, "continue"));
        yield* settles(session, "2 complete", "3 complete");
        expect(yield* waiting(session)).toEqual(["queued: Queued"]);
        yield* handle.setQueuePaused(false);
        yield* settles(session, "4 complete");
        const next = ["Run the long command", "Hurry this up", "continue"];
        expect(answered(fake).slice(1)).toEqual([next, [...next, "Queued"]]);
        settledOnce(session);
      }),
    );
  }),
);

it.live("returns the message also when a crash leaves no transcript that can be read", () =>
  Effect.gen(function* () {
    const { fake, cake } = yield* setup();
    yield* cake(
      Effect.gen(function* () {
        const session = yield* openWatched;
        const { handle } = session;
        yield* steerLongCommand(session, fake);
        const projects = join(fake.config, "projects");
        const [directory = ""] = yield* Effect.promise(() => readdir(projects));
        const file = join(projects, directory, `${sessionId}.jsonl`);
        yield* Effect.promise(() => chmod(file, 0o000));
        fake.kill();
        yield* settles(session, "1 failed");
        yield* Effect.promise(() => chmod(file, 0o600));
        expect(yield* waiting(session)).toEqual(["steering: Hurry this up"]);
        yield* handle.submit(typed(3, "continue"));
        yield* settles(session, "2 complete", "3 complete");
        expect(answered(fake).slice(1)).toEqual([
          ["Run the long command", "Hurry this up", "continue"],
        ]);
        settledOnce(session);
      }),
    );
  }),
);
