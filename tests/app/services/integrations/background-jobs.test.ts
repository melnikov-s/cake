import { observedSnapshot } from "../../../helpers/observed-snapshot";
import { milestones } from "../../../helpers/milestones";

import { appendFile, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Stream } from "effect";
import { afterEach, expect, vi } from "vitest";
import type { CakeIntegration, IntegrationSnapshot } from "../../../../src/integration-sdk";
import {
  backgroundJobCommand,
  backgroundJobs,
  plainOutput,
} from "../../../../src/services/integrations/background-jobs";
import claude from "../../../../src/services/integrations/builtin/claude/adapter";
import { queueState } from "../../../../src/services/integrations/builtin/claude/background";
import { CakeSessionRuntimes } from "../../../../src/services/integrations/CakeSessionRuntimes";
import { installFakeClaude } from "../../../helpers/fakeClaude";
import {
  inBackend,
  openIntegrationSession,
  sessionId,
  temporaryRoot,
} from "../../helpers/integrationSession";

const configuration = {
  integration: "cake.claude",
  provider: "claude",
  modelId: "default",
  thinkingLevel: "off",
  fastMode: false,
} as const;

afterEach(() => vi.unstubAllEnvs());

const open = (waitsForBackground: boolean) =>
  Effect.gen(function* () {
    /** How often the session list was told to read this session again. */
    const activity = milestones();
    const told = { count: 0 };
    const session = yield* openIntegrationSession({
      configuration,
      waitsForBackground: Effect.succeed(waitsForBackground),
      onTurnActivityChanged: Effect.sync(() => {
        told.count += 1;
        activity.changed();
      }),
    });
    const root = process.env.CLAUDE_CONFIG_DIR ?? "";
    const runtimes = yield* CakeSessionRuntimes;
    const project = join(root, "..", "..");
    const status = runtimes.currentStatus({
      sessionId,
      workingDirectory: project,
      sessionDirectory: join(project, "sessions"),
    });
    return {
      ...session,
      activity,
      told,
      status,
      jobs: Effect.map(status, (current) => current?.backgroundJobs),
      leave: Effect.fn("Test.leave")(function* (jobs: readonly object[]) {
        // The turn can end before the prompt returns, so this listens first. A turn whose jobs the
        // session waits for doesn't settle: its end is only a new runtime state.
        const listening = yield* Deferred.make<void>();
        const ended = yield* session.handle.lifecycle.pipe(
          Stream.tap(() => Deferred.succeed(listening, undefined)),
          Stream.drop(1),
          Stream.filter(
            (event) =>
              event._tag === "TurnSettled" || (event._tag === "Runtime" && !event.streaming),
          ),
          Stream.runHead,
          Effect.forkScoped,
        );
        yield* Deferred.await(listening);
        yield* session.handle.prompt(`Leave jobs ${JSON.stringify(jobs)}`);
        yield* Fiber.join(ended);
        yield* observedSnapshot(session.handle, ({ streaming }) => !streaming);
      }),
      write: (id: string, text: string) =>
        Effect.promise(() =>
          appendFile(join(root, "jobs", sessionId, "tasks", `${id}.output`), text),
        ),
      output: (id: string) => session.handle.backgroundJobOutput!(id),
    };
  });
type Session = Effect.Success<ReturnType<typeof open>>;

const withSession = <A, E, R>(
  use: (session: Session & { root: string }) => Effect.Effect<A, E, R>,
  waitsForBackground = false,
) =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const fake = installFakeClaude(root);
    yield* Effect.addFinalizer(() => Effect.promise(() => fake.ended()));
    vi.stubEnv("CLAUDE_CONFIG_DIR", fake.config);
    const home = join(root, "home");
    yield* Effect.promise(() => mkdir(home));
    const plugin: CakeIntegration = claude({ HOME: home, PATH: "/usr/bin:/bin", ...fake.env });
    return yield* inBackend(
      Effect.flatMap(open(waitsForBackground), (session) => use({ ...session, root })),
      root,
      plugin,
    );
  });

const suite = { id: "suite", description: "Run the full Electron suite" };
const captures = { id: "captures", description: "Capture the composer screenshots" };

it.live("lists what the session left running until each job ends", () =>
  withSession((session) =>
    Effect.gen(function* () {
      const before = Date.now();
      yield* session.leave([suite, captures]);
      const jobs = yield* session.jobs;
      expect(jobs).toEqual([
        { ...suite, state: "running", since: expect.any(Number), hasOutput: true, runs: "command" },
        {
          ...captures,
          state: "running",
          since: expect.any(Number),
          hasOutput: true,
          runs: "command",
        },
      ]);
      expect(jobs?.[0]?.since).toBeGreaterThanOrEqual(before);
      // The user's own session doesn't wait for them, and still shows them.
      expect((yield* session.status)?.waitingForBackground).toBeUndefined();

      yield* session.leave([captures]);
      expect(yield* session.jobs).toEqual([jobs![1]]);
      yield* session.leave([]);
      expect(yield* session.jobs).toBeUndefined();
    }),
  ),
);

it.live("follows a job from the queue to its run, without telling the list about its output", () =>
  withSession(
    (session) =>
      Effect.gen(function* () {
        const output = milestones();
        const written: number[] = [];
        yield* session.handle.updates.pipe(
          Stream.runForEach((update) =>
            Effect.sync(() => {
              if (update._tag === "Event" && update.event.type === "background-output") {
                written.push(update.event.at);
                output.changed();
              }
            }),
          ),
          Effect.forkScoped,
        );
        yield* session.leave([captures]);
        expect((yield* session.status)?.waitingForBackground).toBe(true);
        yield* session.write("captures", "[cake:validation] queued #7 pnpm visual:capture\n");
        const [queued] = (yield* session.activity.until(
          session.jobs,
          (jobs) => jobs?.[0]?.state === "queued",
        ))!;
        yield* session.write("captures", "[cake:validation] running #7 (4/4): pnpm visual\n");
        const [running] = (yield* session.activity.until(
          session.jobs,
          (jobs) => jobs?.[0]?.state === "running",
        ))!;
        expect(running!.since).toBeGreaterThan(queued!.since!);

        // Only an open chat hears of what follows.
        yield* output.until(
          session.handle.snapshot(),
          (snapshot) =>
            snapshot.backgroundOutput?.captures === written.at(-1) && written.length > 0,
        );
        const { told } = session;
        const [count, heard] = [told.count, written.length];
        yield* session.write("captures", "Captured 1 of 12\n");
        yield* output.until(
          Effect.sync(() => written.length),
          (length) => length > heard,
        );
        expect(told.count).toBe(count);
        expect((yield* session.handle.snapshot()).backgroundOutput).toEqual({
          captures: written.at(-1),
        });
      }),
    true,
  ),
);

it.live("reads the end of a job's output as plain text", () =>
  withSession((session) =>
    Effect.gen(function* () {
      yield* session.leave([suite]);
      expect(yield* session.output("suite")).toEqual({ text: "" });
      const lines = Array.from({ length: 9_000 }, (_, index) => `[${index}] passed`);
      yield* session.write(
        "suite",
        `${lines.join("\n")}\n10%\r50%\r\u001b[32m100%\u001b[0m\n<b>\u202eok\u0007</b>\n`,
      );
      const { text } = yield* session.output("suite");
      const shown = text.split("\n");
      expect(shown).toHaveLength(200);
      expect(shown.slice(-3)).toEqual(["[8999] passed", "100%", "<b>ok</b>"]);
    }),
  ),
);

it.live("reads nothing but the files of its own running jobs", () =>
  withSession((session) =>
    Effect.gen(function* () {
      const { root } = session;
      const other = join(root, "jobs", "another-session", "tasks");
      const own = join(root, "claude", "config", "jobs", sessionId, "tasks");
      yield* Effect.promise(async () => {
        await mkdir(other, { recursive: true });
        await writeFile(join(other, "foreign.output"), "The secret of another session");
      });
      yield* session.leave([
        suite,
        { id: "foreign", description: "Read elsewhere", file: join(other, "foreign.output") },
        { id: "climbs", description: "Climb out", file: `${own}/../../x/tasks/climbs.output` },
        { id: "linked", description: "Follow a link" },
      ]);
      const jobs = yield* session.jobs;
      expect(jobs?.map(({ id, hasOutput = false }) => [id, hasOutput])).toEqual([
        ["suite", true],
        ["foreign", false],
        ["climbs", false],
        ["linked", true],
      ]);
      const refusal = "no running job with output that Cake can read";
      for (const id of ["foreign", "climbs", "unknown", "../suite"])
        expect((yield* Effect.flip(session.output(id))).message).toContain(refusal);

      yield* Effect.promise(async () => {
        await rm(join(own, "linked.output"));
        await symlink(join(other, "foreign.output"), join(own, "linked.output"));
      });
      expect((yield* Effect.flip(session.output("linked"))).message).not.toContain("secret");

      yield* session.leave([]);
      expect((yield* Effect.flip(session.output("suite"))).message).toContain(refusal);
    }),
  ),
);

it.live("tells what each job runs, apart from the list that is sent all the time", () =>
  withSession((session) =>
    Effect.gen(function* () {
      const script = 'set -e\nfor file in *.ts; do\n  check "$file"\ndone > out.txt';
      const review = { id: "review", description: "Review the change", task: "Read it.\nReport." };
      yield* session.leave([
        { ...suite, command: script },
        { id: "unnamed", command: script },
        review,
      ]);
      const jobs = yield* session.jobs;
      const start = 'set -e for file in *.ts; do check "$file" done > out.txt';
      expect(jobs?.map(({ description, runs }) => [description, runs])).toEqual([
        [suite.description, "command"],
        [start, "command"],
        [review.description, "task"],
      ]);
      expect(JSON.stringify(jobs)).not.toContain("Read it.");
      const read = session.handle.backgroundJobCommand!;
      expect(read("suite")).toEqual({ text: script });
      expect(read("review")).toEqual({ text: review.task });
      expect(read("other")).toBeUndefined();

      // Still known in later turns, and gone with the job.
      yield* session.leave([suite]);
      expect(read("suite")).toEqual({ text: script });
      yield* session.leave([]);
      expect(read("suite")).toBeUndefined();
    }),
  ),
);

const snapshot = (fields: Partial<IntegrationSnapshot>) => fields;

it("says only what an integration reported", () => {
  const work = snapshot({ backgroundWork: true });
  // Work that was already there when the session opened began at an unknown time.
  expect(backgroundJobs(work, undefined, 5)).toEqual([{ id: "background", state: "running" }]);
  const [started] = backgroundJobs(work, [], 5);
  expect(started).toEqual({ id: "background", state: "running", since: 5 });
  expect(backgroundJobs(work, [started!], 9)).toEqual([started]);
  expect(backgroundJobs(snapshot({}), [started!], 9)).toEqual([]);
  // The work of a turn that still follows is no job.
  expect(backgroundJobs({ ...work, backgroundJobs: [] }, [], 5)).toEqual([]);
  expect(
    backgroundJobs(snapshot({ backgroundJobs: [{ id: "a", description: " \n " }] }), [], 5),
  ).toEqual([{ id: "a", state: "running" }]);
});

it.each([
  ["Running 12 tests", "running"],
  ["[cake:validation] queued #1 pnpm test, position 2", "queued"],
  ["[cake:validation] queued #1\n[cake:validation] running #1 (3/3): pnpm test", "running"],
  ["[cake:validation] released #1: waited 3 s\n[cake:electron] queued #2", "queued"],
  ["the log says [cake:validation] queued #1", "running"],
])("reads the state from %j", (output, state) => {
  expect(queueState(output)).toBe(state);
});

it("keeps Windows line ends and empty lines apart", () => {
  expect(plainOutput("a\r\n\r\nb\r\n")).toBe("a\n\nb");
});

it("names a job after its command only without a description", () => {
  const command = "\n  pnpm build &&\n  pnpm test\n";
  const list = (job: object) =>
    backgroundJobs(snapshot({ backgroundJobs: [{ id: "a", ...job }] }), [], 5);
  expect(list({ command, description: "Check" })).toEqual([
    { id: "a", state: "running", description: "Check", runs: "command" },
  ]);
  expect(list({ command })[0]?.description).toBe("pnpm build && pnpm test");
  expect(list({ command: "x".repeat(20_000) })[0]?.description).toHaveLength(500);
  expect(list({ command: " \n" })).toEqual([{ id: "a", state: "running" }]);
});

it("cuts a long command visibly and marks characters that would hide what it does", () => {
  const read = (command: string) => backgroundJobCommand([{ id: "a", command }], "a");
  expect(read("\n  a \\\r\n\t--b\n\n  c\n")).toEqual({ text: "  a \\\n\t--b\n\n  c" });
  expect(read("ls \u202e# \u001b[8mrm\r")).toEqual({ text: "ls �# �[8mrm" });
  expect(read("x".repeat(16_000))).toEqual({ text: "x".repeat(16_000) });
  expect(read(`${"x".repeat(15_999)}😀 more`)).toEqual({ text: "x".repeat(15_999), cut: true });
  expect(read(" ")).toBeUndefined();
});
