import { Effect, Latch } from "effect";
import { onTestFinished } from "vitest";
import type { StartMergeBatchInput } from "../../../src/contracts/worktrees/merge-manager";
import type {
  MergeBatchRecord,
  MergeCheckRun,
} from "../../../src/contracts/worktrees/merge-queue-history";
import { logPathOf } from "../../../src/contracts/worktrees/merge-queue-history";
import { lastCheck } from "./harness";
import { mentions, setup } from "./memory";

/** Projects whose merge check has several steps, and what an agent does with a failed one. */

function latches<Name extends string>(...names: Name[]) {
  const held = Object.fromEntries(names.map((name) => [name, Latch.makeUnsafe(true)])) as Record<
    Name,
    Latch.Latch
  >;
  const closed = new Set<Name>();
  const release = (...chosen: Name[]) => {
    for (const name of chosen) {
      closed.delete(name);
      held[name].openUnsafe();
    }
  };
  onTestFinished(() => release(...names));
  return {
    wait: (name: Name) => held[name].await,
    isHeld: (name: Name) => closed.has(name),
    hold: (...chosen: Name[]) => {
      for (const name of chosen) {
        closed.add(name);
        held[name].closeUnsafe();
      }
    },
    release,
  };
}

/** Tests that fail on FAILING, or as often as `failTests` says, and can repeat only what failed. */
function namedTests() {
  let flaky = 0;
  return {
    failTests: (times: number) => {
      flaky = times;
    },
    test: (files: ReadonlyMap<string, string>, retry: boolean, note: string) => {
      const failed = { exit: 1, output: " FAIL  a.test.ts > adds\n", note: "a.test.ts\n" };
      if (flaky > 0) {
        flaky -= 1;
        return failed;
      }
      // Without the note of the run before, it cannot know what to run again.
      if (retry && !note.includes("a.test.ts")) return { exit: 3 };
      return mentions(files, "FAILING") ? failed : {};
    },
  };
}

/** A project whose check has three steps. The tests can name what failed and run only that. */
export function setupSteps() {
  const project = setup();
  const steps = { types: "check-types", tests: "run-tests", build: "build-app" };
  const failing = "run-failing-tests";
  const runs: Record<keyof typeof steps, string[]> = { types: [], tests: [], build: [] };
  const waits = latches("build", "second run");
  const { failTests, test } = namedTests();
  let parts = 0;
  const ran = (name: keyof typeof steps, commit: string, retry: boolean) =>
    runs[name].push(retry ? `${commit} again` : commit);
  project.program(steps.types, ({ commit, files, retry }) =>
    Effect.sync(() => {
      ran("types", commit, retry);
      return mentions(files, "BROKEN") ? { exit: 1, output: "this is BROKEN\n" } : {};
    }),
  );
  project.program(steps.tests, ({ commit, files, retry, note }) =>
    Effect.sync(() => ran("tests", commit, retry)).pipe(
      Effect.andThen(retry ? waits.wait("second run") : Effect.void),
      Effect.andThen(Effect.sync(() => test(files, retry, note))),
    ),
  );
  project.program(steps.build, ({ commit, retry }) =>
    Effect.sync(() => ran("build", commit, retry)).pipe(
      Effect.andThen(waits.wait("build")),
      Effect.as({}),
    ),
  );
  project.program(failing, ({ files }) =>
    Effect.sync(() => {
      parts += 1;
      return { exit: mentions(files, "FAILING") ? 1 : 0 };
    }),
  );
  project.configure({ mergeCheckCommand: `${steps.types} && ${steps.tests} && ${steps.build}` });
  return {
    ...project,
    steps,
    /** What the agent runs in place of all tests. */
    failing,
    ran: (name: keyof typeof steps): ReadonlyArray<string> => runs[name],
    partRuns: () => parts,
    failTests,
    holdBuild: () => waits.hold("build"),
    releaseBuild: () => waits.release("build"),
    isBuildHeld: () => waits.isHeld("build"),
    holdSecondRun: () => waits.hold("second run"),
    releaseSecondRun: () => waits.release("second run"),
    /** Everything counts from this commit but the tests, and what never ran. */
    recheck: (commit: string): NonNullable<StartMergeBatchInput["recheck"]> => ({
      commit,
      steps: [
        { step: steps.types, run: "keep", reason: "Only a text file changed" },
        {
          step: steps.tests,
          run: "part",
          command: failing,
          reason: "The other tests do not read it",
        },
        { step: steps.build, run: "all" },
      ],
    }),
  };
}
export type StepsProject = ReturnType<typeof setupSteps>;
type Batches = { readonly batches: Effect.Effect<ReadonlyArray<MergeBatchRecord>> };
type AgentProject = Pick<StepsProject, "agent" | "commit" | "repository">;

/** The agent's fix on top of the combined commit, in its own worktree. */
export function fixTests(
  { agent, commit, repository }: AgentProject,
  combined: string,
  content = "fixed\n",
) {
  repository.reset(combined, agent.worktree);
  return commit("Fix the tests", { "alpha.txt": content }, agent.worktree);
}
/** A repair of the combined commit that Cake last told the agent. */
export function commitOnBatch(
  { agent, commit, repository }: AgentProject,
  files: Readonly<Record<string, string>>,
) {
  const combined = /Combined commit, [^:]*: (\w+)/.exec(agent.asked.at(-1) ?? "")?.[1] ?? "";
  repository.reset(combined, agent.worktree);
  return { combined, commit: commit("Repair", files, agent.worktree) };
}
export const runAll = (project: StepsProject, commit: string) => ({
  commit,
  steps: Object.values(project.steps).map((step) => ({ step, run: "all" as const })),
});
/** A decision that lets the batch merge. */
export const wayOut = Effect.fn("wayOut")(function* (cake: Batches, project: StepsProject) {
  const { commit } = yield* lastCheck(cake);
  return {
    repair: { target: project.main(), commit: fixTests(project, commit), reason: "Fix" },
    recheck: project.recheck(commit),
  };
});

export const besideNames = ["lint", "types", "tests"] as const;
type StepName = "install" | (typeof besideNames)[number];
/**
 * A check that installs and then, with `# parallel`, runs three steps at the same time. Each notes
 * the commits that it runs on, prints a line of its own, and waits while it is held. `lint` fails on
 * BROKEN. `tests` fails on FAILING, or as often as `failTests` says, and can repeat only what
 * failed.
 */
export function setupBeside(join: "# parallel" | "&&" = "# parallel") {
  const project = setup();
  const steps = {
    install: "install-app",
    lint: "lint-app",
    types: "check-types",
    tests: "run-tests",
  };
  const waits = latches("install", ...besideNames);
  const { failTests, test } = namedTests();
  const runs: Record<StepName, string[]> = { install: [], lint: [], types: [], tests: [] };
  type Result = {
    readonly exit?: number;
    readonly output?: string;
    readonly note?: string;
    readonly makes?: Readonly<Record<string, string>>;
  };
  const step = (
    name: StepName,
    act: (files: ReadonlyMap<string, string>, retry: boolean, note: string) => Result,
  ) =>
    project.program(steps[name], ({ commit, files, retry, note, print }) =>
      Effect.gen(function* () {
        runs[name].push(retry ? `${commit} again` : commit);
        print(`output of ${name}\n`);
        yield* waits.wait(name);
        const result = act(files, retry, note);
        return result.exit ? result : { ...result, output: `end of ${name}\n` };
      }),
    );
  /** What `install` makes is not committed, and the other steps need it. */
  const installed = (files: ReadonlyMap<string, string>, result: () => Result) =>
    files.has("installed.txt") ? result() : { exit: 9 };
  step("install", () => ({ makes: { "installed.txt": "made\n" } }));
  step("lint", (files) =>
    installed(files, () =>
      mentions(files, "BROKEN") ? { exit: 1, output: "this is BROKEN\n" } : {},
    ),
  );
  step("types", (files) => installed(files, () => ({})));
  step("tests", (files, retry, note) => installed(files, () => test(files, retry, note)));
  const [first, ...rest] = Object.values(steps);
  project.configure({
    mergeCheckCommand:
      join === "&&" ? [first, ...rest].join(" && ") : [first, join, ...rest].join("\n"),
  });
  const ran = (name: StepName): ReadonlyArray<string> => runs[name];
  return {
    ...project,
    steps,
    ran,
    hold: waits.hold,
    release: waits.release,
    failTests,
    started: () => besideNames.filter((name) => ran(name).length > 0),
    logOf: (run: MergeCheckRun | undefined, step = 0) =>
      project.logs.get((run && logPathOf(run, step)) ?? "no log"),
    /** The results of a batch's runs, by the step that each of them ran. */
    resultsOf: (batch: MergeBatchRecord | undefined) =>
      batch?.checks.map(({ command, retry, result }) => [
        Object.entries(steps).find(([, item]) => command.includes(item))?.[0],
        ...(retry ? ["again"] : []),
        result ?? "running",
      ]),
  };
}
