import { Effect, FileSystem, Latch, Layer, ManagedRuntime, Path, Scheduler } from "effect";
import { TestClock } from "effect/testing";
import { basename } from "node:path";
import { onTestFinished } from "vitest";
import type { ProjectSettings } from "../../../src/contracts/application/application-data";
import { ManagedWorktreeError } from "../../../src/contracts/worktrees/managed-worktrees-errors";
import { familyStorageHarness } from "../../app/helpers/familyStorageHarness";
import { makeMergeQueueHarness, minute, type Act } from "./harness";
import type { RunningMergeBatch } from "../../../src/services/storage/MergeQueueStorage";
import { makeMemoryChecks, type CheckProgram } from "./memoryChecks";
import { makeMemoryRepository, type Changes } from "./memoryRepository";
import { memoryWorktrees, type WorktreeMoment } from "./memoryWorktrees";

// All starts and the surviving checks use microtask dispatch. One event-loop boundary
// drains runnable work, including child fibers, without guessing how many turns it takes.
const settleFibers = Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)));

/** Lets a step of the work on the repository fail. */
export const failure = (message: string) =>
  Effect.fail(new ManagedWorktreeError({ operation: "test", message }));

/** A file of the commit has this word in it. */
export const mentions = (files: ReadonlyMap<string, string>, word: string) =>
  [...files.values()].some((content) => content.includes(word));

/** Turns broken.txt from "BROKEN" to "fixed". */
export const fixBroken = "--- a/broken.txt\n+++ b/broken.txt\n@@ -1 +1 @@\n-BROKEN\n+fixed\n";

/** A Cake with a merge queue over plain data and a clock that only the test moves. */
export function setup(settings: Partial<ProjectSettings> = {}, subprojects: string[] = []) {
  const root = "/work/repo";
  const repository = makeMemoryRepository(root, {
    "shared.txt": "base\n",
    "old.txt": "old\n",
    "unrelated.txt": "base\n",
    ...Object.fromEntries(subprojects.map((name) => [`${name}/project.txt`, "base\n"])),
  });
  const storage = familyStorageHarness();
  const runs: Array<{ readonly directory: string; readonly commit: string }> = [];
  const held = Latch.makeUnsafe(true);
  onTestFinished(() => void held.openUnsafe());
  const programs = new Map<string, CheckProgram>([
    ["true", () => Effect.succeed({})],
    ["false", () => Effect.succeed({ exit: 1 })],
    // Fails when a file says BROKEN, or when both halves of a pair are there.
    [
      "check.sh",
      ({ directory, commit, files }) =>
        Effect.gen(function* () {
          runs.push({ directory: basename(directory), commit });
          yield* held.await;
          if (files.has("left.txt") && files.has("right.txt"))
            return { exit: 1, output: "left and right do not fit\n" };
          return mentions(files, "BROKEN") ? { exit: 1, output: "this is BROKEN\n" } : {};
        }),
    ],
  ]);
  const moments: Partial<Record<WorktreeMoment, Act>> = {};
  // One clock for all starts of Cake, so that time and running checks go on between them.
  const clock = ManagedRuntime.make(
    Layer.effectDiscard(TestClock.setTime(Date.parse("2026-01-01T12:00:00.000Z"))).pipe(
      Layer.provideMerge(TestClock.layer()),
      Layer.provide(Layer.succeed(Scheduler.Scheduler, new Scheduler.MixedScheduler("sync"))),
    ),
  );
  onTestFinished(() => clock.dispose());
  const memoryChecks = makeMemoryChecks((command) => programs.get(command), clock.runFork);
  /** Projects that belong to a repository of their own. */
  const elsewhere = new Set<string>();
  const computer = { awake: true };
  const projects = subprojects.length ? subprojects.map((name) => `${root}/${name}`) : [root];
  const checkoutOf = (path: string) => repository.checkoutOf(path) ?? path;

  const harness = makeMergeQueueHarness(
    {
      root,
      projects,
      checkCommand: "check.sh",
      at: (name) => `/work/${name}`,
      run: (effect, acting) =>
        effect.pipe(
          Effect.provide(
            memoryWorktrees(repository, {
              checks: memoryChecks,
              isElsewhere: (path) => elsewhere.has(path),
              isComputerAwake: () => computer.awake,
              at: (moment) =>
                Effect.suspend(() => {
                  const act = moments[moment];
                  return act ? acting(act) : Effect.void;
                }).pipe(
                  Effect.mapError(
                    (cause) =>
                      new ManagedWorktreeError({
                        operation: moment,
                        message: cause instanceof Error ? cause.message : String(cause),
                      }),
                  ),
                ),
            }),
          ),
          clock.runPromise,
        ),
      files: Layer.merge(Layer.succeed(FileSystem.FileSystem, storage.fileSystem), Path.layer),
      commit: (message, changes, checkout) => repository.commit(message, changes, checkout),
      head: (checkout) => repository.head(checkoutOf(checkout)),
      wait: (millis) =>
        settleFibers.pipe(
          Effect.andThen(millis ? TestClock.adjust(millis) : Effect.void),
          Effect.andThen(millis ? settleFibers : Effect.void),
        ),
    },
    settings,
  );
  const savedQueue = () => storage.files.get("/work/state/merge-queue.json");
  /** The checks that the next Cake finds in the saved batch. */
  const savedChecks = (): RunningMergeBatch["checks"] =>
    JSON.parse(savedQueue() ?? "{}").data?.running?.[0]?.checks ?? [];
  return {
    ...harness,
    elsewhere,
    /** Not awake is also a dark wake, in which Cake and its checks run for a moment. */
    computer,
    savedChecks,
    isRunning: ({ process }: SavedCheck) => memoryChecks.isRunning(process),
    /** Ends a check so that nothing says how it ended. */
    kill: ({ process }: SavedCheck) => clock.runPromise(memoryChecks.kill(process)),
    logs: memoryChecks.logs,
    /** Cake is closed, and what still runs goes on for this long. */
    whileClosed: (millis = 0) =>
      clock.runPromise(Effect.andThen(settleFibers, TestClock.adjust(millis))),
    /** What a finished batch must not leave for the next Cake. */
    leftBehind: () => ({
      checkouts: repository.checkouts().filter((path) => path.includes("/merge-queue-")),
      checks: memoryChecks.running(),
      running: JSON.parse(savedQueue() ?? "{}").data?.running ?? [],
    }),
    repository,
    /** What happens at one moment of the work on the repository, each time until it is deleted. */
    moments,
    /** Commits on main, or in the checkout of a session. */
    commit: (message: string, changes: Changes = {}, checkout = root) =>
      repository.commit(message, changes, checkoutOf(checkout)),
    head: (checkout = root) => repository.head(checkoutOf(checkout)),
    /** Teaches the check runner what a command does. */
    program: (command: string, program: CheckProgram) => void programs.set(command, program),
    /** Keeps the project's check from ending. */
    hold: () => void held.closeUnsafe(),
    release: () => void held.openUnsafe(),
    /** The commits that the project's check ran on. */
    checks: () => runs.map(({ commit }) => commit),
    checkedIn: () => runs.map(({ directory }) => directory),
    main: () => repository.branchTip("main"),
    subjects: () => repository.subjects(),
    status: (checkout = root) => repository.status(checkoutOf(checkout)),
    /** What the merge queue saved about its batches. */
    savedQueue,
    /** The saved batches that Cake could not read and put aside. */
    unreadableQueue: () => storage.files.get("/work/state/merge-queue.json.unreadable"),
    saveQueue: (content: string) => void storage.files.set("/work/state/merge-queue.json", content),
    /** Time passes, also between two starts of Cake. */
    advance: (minutes: number) => TestClock.adjust(minutes * minute),
  };
}
export type SavedCheck = RunningMergeBatch["checks"][number];
export type Project = ReturnType<typeof setup>;
/** Merged work leaves the queue a little before its batch ends. */
export const cleanedUp = (cake: Pick<Cake, "until">, { leftBehind }: Pick<Project, "leftBehind">) =>
  cake.until(() => Object.values(leftBehind()).every((items) => items.length === 0));
export type Cake = Parameters<Parameters<Project["start"]>[0]>[0];
