import { observedSnapshot } from "../../../helpers/observed-snapshot";
import { milestones } from "../../../helpers/milestones";
import { processState as until } from "../../helpers/process-state";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { afterEach, expect, vi } from "vitest";
import type { CakeIntegration } from "../../../../src/integration-sdk";
import claude from "../../../../src/services/integrations/builtin/claude/adapter";
import { SessionRuntimeError } from "../../../../src/services/integrations/CakeSessionRuntimes";
import { PlanLimits } from "../../../../src/services/plan-limits/PlanLimits";
import type { FakeClaudeState } from "../../../fixtures/fake-claude";
import { installFakeClaude } from "../../../helpers/fakeClaude";
import {
  inBackend,
  openIntegrationSession,
  sessionId,
  temporaryRoot,
} from "../../helpers/integrationSession";

// A delegated task whose turn is over, but not the work that it left in the background.

const configuration = {
  integration: "cake.claude",
  provider: "claude",
  modelId: "default",
  thinkingLevel: "off",
  fastMode: false,
} as const;

afterEach(() => vi.unstubAllEnvs());

/** A delegated session on the fake `claude`, and all that its owner is told. */
const delegated = <A, E, R>(
  use: (
    task: Effect.Success<typeof open> & { fake: ReturnType<typeof installFakeClaude> },
  ) => Effect.Effect<A, E, R>,
  state?: FakeClaudeState,
) =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const fake = installFakeClaude(root, state);
    yield* Effect.addFinalizer(() => Effect.promise(() => fake.ended()));
    vi.stubEnv("CLAUDE_CONFIG_DIR", fake.config);
    const home = join(root, "home");
    yield* Effect.promise(() => mkdir(home));
    const plugin: CakeIntegration = claude({ HOME: home, PATH: "/usr/bin:/bin", ...fake.env });
    return yield* inBackend(
      Effect.flatMap(open, (task) => use({ ...task, fake })),
      root,
      plugin,
    );
  });
const open = Effect.gen(function* () {
  const settlement = milestones();
  const settled: { turnId: string; outcome: string; followed: boolean; text?: string }[] = [];
  const lost: string[] = [];
  /** Turns whose end can't be saved. */
  const unsaved = new Set<string>();
  const session = yield* openIntegrationSession({
    configuration,
    waitsForBackground: Effect.succeed(true),
    onBackgroundLost: (message) => Effect.sync(() => void lost.push(message)),
    onTurnSettled: ({ turnId, outcome, followed = false, result }) =>
      Effect.suspend(() => {
        settled.push({ turnId, outcome, followed, ...(result ? { text: result.text } : null) });
        settlement.changed();
        return unsaved.has(turnId)
          ? Effect.fail(new SessionRuntimeError({ operation: "settle", message: "Disk full" }))
          : Effect.void;
      }),
  });
  const { handle } = session;
  /** Sends a message, and returns once its turn is over and waits for the background. */
  const leave = Effect.fn("Test.leave")(function* (text: string, says: string) {
    const turnId = yield* handle.prompt(text);
    yield* shows(says);
    yield* observedSnapshot(handle, ({ streaming }) => !streaming);
    return turnId;
  });
  const shows = (text: string) =>
    observedSnapshot(handle, ({ parts }) => JSON.stringify(parts).includes(text));
  const waits = Effect.gen(function* () {
    yield* handle.snapshot();
    expect(settled).toEqual([]);
  });
  const ends = (count: number) =>
    settlement.until(
      Effect.sync(() => settled.length),
      (length) => length >= count,
    );
  return { ...session, settled, lost, unsaved, leave, shows, waits, ends };
});

const leaving = ["Leave the tests running", "when the tests finish"] as const;

it.live(
  "is only stopped, and loses nothing, if Claude Code ignores a Stop in the turn that continues it",
  () =>
    delegated(({ fake, handle, leave, settled, ends, lost, shows }) =>
      Effect.gen(function* () {
        const turnId = yield* leave(...leaving);
        fake.signal("tests", "completed");
        yield* observedSnapshot(handle, ({ streaming }) => streaming);
        fake.set({ onInterrupt: "hangs" });
        yield* handle.abort({ by: "user" });
        yield* ends(1);
        expect(settled).toMatchObject([{ turnId, outcome: "aborted" }]);
        expect(lost).toEqual([]);
        expect(JSON.stringify((yield* handle.snapshot()).parts)).not.toContain("is lost");
        // The next message starts Claude again.
        fake.set({});
        yield* handle.prompt("Hello");
        yield* shows("Echo: Hello");
      }),
    ),
);

it.live("tells that the plan's limit ended the turn that Claude took by itself", () =>
  delegated(({ fake, leave, settled, ends }) =>
    Effect.gen(function* () {
      const limits = yield* PlanLimits;
      const turnId = yield* leave(...leaving);
      const reset = Math.floor(Date.now() / 1_000) + 3_600;
      fake.set({ planLimit: { resetsAt: reset } });
      fake.signal("tests", "completed");
      fake.signal("tests-answer", "now");
      yield* ends(1);
      expect(settled).toMatchObject([{ turnId, outcome: "failed" }]);
      expect(limits.sessionRefusal(sessionId)).toMatchObject({
        planId: "cake.claude",
        resetsAt: new Date(reset * 1_000).toISOString(),
      });
    }),
  ),
);

it.live("ends every task that waited, also if the end of one can't be saved", () =>
  delegated(({ fake, handle, leave, settled, ends, unsaved, waits }) =>
    Effect.gen(function* () {
      const first = yield* leave(...leaving);
      const second = yield* leave("Hello", "Echo: Hello");
      const third = yield* leave("And now?", "Echo: And now?");
      yield* waits;
      unsaved.add(first);
      fake.signal("tests", "completed");
      fake.signal("tests-answer", "now");
      yield* ends(3);
      expect(settled.map(({ turnId }) => turnId)).toEqual([first, second, third]);
      yield* until(handle.currentTurnIds(), (ids) => ids.length === 0);
    }),
  ),
);

it.live.each([
  { text: "/clear", followed: false },
  { text: "Hello", followed: true },
])("counts a message as following a waiting task only once it is accepted: $text", (sent) =>
  delegated(({ fake, handle, leave, settled, ends, waits }) =>
    Effect.gen(function* () {
      const turnId = yield* leave(...leaving);
      const exit = yield* Effect.exit(handle.prompt(sent.text));
      expect(exit._tag).toBe(sent.followed ? "Success" : "Failure");
      yield* waits;
      fake.signal("tests", "completed");
      fake.signal("tests-answer", "now");
      yield* ends(1);
      expect(settled[0]).toMatchObject({ turnId, outcome: "complete", followed: sent.followed });
    }),
  ),
);

// A launcher can drop the variable that makes Claude Code tell its state.
const silent: FakeClaudeState = { silentAboutState: true };

it.live("waits for the turn about a report that came too late for Claude's last words", () =>
  delegated(
    ({ fake, handle, settled, ends, shows, waits }) =>
      Effect.gen(function* () {
        const turnId = yield* handle.prompt("Leave the tests running, and say so too late");
        fake.signal("tests", "completed");
        yield* shows("when the tests finish");
        yield* observedSnapshot(handle, ({ streaming }) => !streaming);
        yield* waits;
        fake.signal("tests-begin", "now");
        fake.signal("tests-answer", "now");
        yield* ends(1);
        expect(settled).toMatchObject([
          { turnId, outcome: "complete", text: "Read the report of the tests." },
        ]);
      }),
    silent,
  ),
);

it.live("ends with the turn that heard from the background, if that was in time", () =>
  delegated(
    ({ handle, settled, ends }) =>
      Effect.gen(function* () {
        const turnId = yield* handle.prompt(
          "Leave the tests running, and hear from them in this turn",
        );
        yield* ends(1);
        expect(settled).toMatchObject([{ turnId, outcome: "complete", text: "The tests passed." }]);
      }),
    silent,
  ),
);

it.live.each(["completed", "limit"])(
  "never ends well before the turn about its second report: %s",
  (how) =>
    delegated(
      ({ fake, leave, settled, ends, shows, waits }) =>
        Effect.gen(function* () {
          const turnId = yield* leave("Leave two test runs", "Two test runs are going");
          fake.signal("both", how);
          yield* waits;
          fake.signal("unit-begin", "now");
          fake.signal("unit-answer", "now");
          yield* shows("Read the report of the unit.");
          if (how === "limit") {
            // Nothing tells whether a turn follows that one.
            yield* ends(1);
            return expect(settled).toMatchObject([{ turnId, outcome: "failed" }]);
          }
          yield* waits;
          fake.signal("browser-begin", "now");
          fake.signal("browser-answer", "now");
          yield* ends(1);
          expect(settled).toMatchObject([
            { turnId, outcome: "complete", text: "Read the report of the browser." },
          ]);
        }),
      silent,
    ),
);
