import { Effect } from "effect";
import { expect } from "vitest";
import { failure, type Cake, type Project, type SavedCheck } from "./memory";

/**
 * Stops Cake after it saved that it merges, and before main moves. What Git leaves in the files at
 * that moment is in `tests/integration/merge-queue.test.ts`.
 */
export async function crashBeforeMainMoves(
  project: Project,
  startedBy: "timer" | "user" | "manager" = "timer",
) {
  if (startedBy === "manager") project.manage("manager");
  const { repository } = project;
  let saved = repository.records;
  project.moments.movingTarget = Effect.suspend(() => {
    saved = repository.records;
    return failure("main cannot move");
  });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join(
        "alpha",
        { "alpha.txt": "alpha\n", "shared.txt": "from alpha\n" },
        { minutesAgo: startedBy === "timer" ? 60 : 0 },
      );
      if (startedBy === "user") yield* cake.startNow;
      if (startedBy === "manager") yield* cake.as("manager").start(yield* cake.reviewed("alpha"));
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.summary).toBe("Waiting for the main checkout");
    }),
  );
  delete project.moments.movingTarget;
  repository.records = saved;
  expect(saved.some((record) => record.mergeBatch?.publishing)).toBe(true);
  return { candidate: project.checks().at(-1) ?? "" };
}

/** Cake finished or took back what a crash interrupted. */
export const isRecovered = (cake: Cake) =>
  cake.records().pipe(Effect.map((records) => !records.some((record) => record.mergeBatch)));
/** Nothing reached main. */
export const expectUntouched = (project: Project) => {
  expect(project.subjects()).toEqual(["Base"]);
  expect(project.status()).toEqual([]);
};

/** Runs a batch until its check runs, and closes Cake. */
export async function closeDuringCheck(
  project: Project,
  work: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    alpha: { "alpha.txt": "alpha\n" },
  },
) {
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      let minutesAgo = 90;
      for (const [sessionId, files] of Object.entries(work))
        yield* cake.join(sessionId, files, { minutesAgo: (minutesAgo -= 10) });
      yield* cake.until(() => project.checks().length === 1);
    }),
  );
  const [check] = project.savedChecks();
  if (!check) throw new Error("No check was saved");
  expect(project.isRunning(check)).toBe(true);
  return check;
}
/** Cake stays closed until this check has ended by itself. */
export async function endedWhileClosed(
  project: Pick<Project, "isRunning" | "whileClosed">,
  check: SavedCheck,
) {
  await project.whileClosed();
  expect(project.isRunning(check)).toBe(false);
}
