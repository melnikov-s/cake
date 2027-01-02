import { Effect, Fiber } from "effect";
import { expect, it } from "vitest";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import {
  crashBeforeMainMoves,
  expectUntouched,
  isRecovered,
} from "../../../helpers/merge-queue/crash";
import { gate, settled } from "../../../helpers/merge-queue/harness";
import { failure, setup, type Project } from "../../../helpers/merge-queue/memory";

/** Who may finish a merge that a crash interrupted, and when settings may change around a merge. */

/** What a Cake saved whose batches ended with it. */
const forgetRunningBatch = ({ savedQueue, saveQueue }: Project) => {
  const { version, data } = JSON.parse(savedQueue() ?? "");
  const { running: _, ...old } = data;
  saveQueue(JSON.stringify({ version, data: old }));
};
/** What a Cake without merge managers saved about a merge. */
const forgetStarter = (project: Project) => {
  const { repository } = project;
  const saved = JSON.stringify(repository.records);
  expect(saved).toContain('"startedBy"');
  repository.records = JSON.parse(saved, (key, value: unknown) =>
    key === "startedBy" ? undefined : value,
  );
  forgetRunningBatch(project);
};

it.each([
  { startedBy: "timer", then: "the user chooses a manager", next: "manager" },
  { startedBy: "manager", then: "the user chooses another manager", next: "successor" },
  { startedBy: "manager", then: "its manager is resolved", next: "manager" },
] as const)(
  "takes back an interrupted merge of the $startedBy when $then",
  async ({ startedBy, then, next }) => {
    const project = setup();
    await crashBeforeMainMoves(project, startedBy);
    project.manage(next);
    if (then === "its manager is resolved") project.closed.set("manager", "resolved");
    const checks = project.checks().length;
    let merges = 0;
    project.moments.movingTarget = Effect.sync(() => (merges += 1));
    await project.start((cake) =>
      Effect.gen(function* () {
        // The batch goes on after the restart, finds nothing that it may still merge, and ends.
        yield* cake.until(() =>
          cake.batches.pipe(Effect.map(([batch]) => batch?.endedAt !== undefined)),
        );
        yield* cake.until((queue) => queue !== undefined && !queue.activity);
        expect(yield* isRecovered(cake)).toBe(true);
        for (let round = 0; round < 3; round += 1) yield* cake.pass;
        expect(merges).toBe(0);
        expectUntouched(project);
        expect(project.checks()).toHaveLength(checks);
        expect(yield* cake.request("alpha")).toMatchObject({
          state: "ready",
          readyToMerge: true,
        });
        // The work is not lost: whoever decides now can start it.
        project.closed.clear();
        yield* cake.as(next).start(yield* cake.reviewed("alpha"));
        yield* cake.until(settled);
      }),
    );
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  },
);

it.each([
  { startedBy: "manager", manager: "manager" },
  { startedBy: "user", manager: "manager" },
] as const)(
  "finishes an interrupted merge that the $startedBy started and may still start",
  async ({ startedBy, manager }) => {
    const project = setup();
    const { candidate } = await crashBeforeMainMoves(project, startedBy);
    project.manage(manager);
    const checks = project.checks().length;
    await project.start((cake) => cake.until(settled));
    expect(project.main()).toBe(candidate);
    expect(project.checks()).toHaveLength(checks);
  },
);

it.each([true, false])(
  "takes an interrupted merge without a known starter as permission for nothing (managed: %s)",
  async (managed) => {
    const project = setup();
    await crashBeforeMainMoves(project);
    forgetStarter(project);
    if (managed) project.manage("manager");
    const checks = project.checks().length;
    await project.start((cake) =>
      Effect.gen(function* () {
        if (!managed) return yield* cake.until(settled);
        yield* cake.until(() => isRecovered(cake));
        for (let round = 0; round < 3; round += 1) yield* cake.pass;
      }),
    );
    // The timer may start it again, from the beginning.
    expect(project.checks()).toHaveLength(managed ? checks : checks + 1);
    if (managed) expectUntouched(project);
    else expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  },
);

it.each(["is known", "is unknown"])(
  "records a merge that reached main before the restart, also when a new manager decides and its starter %s",
  async (starter) => {
    const project = setup();
    let checked = "";
    project.moments.recordingMerge = Effect.suspend(() => {
      checked = project.main();
      return failure("The catalog cannot be written");
    });
    let workspace = "";
    await project.start((cake) =>
      Effect.gen(function* () {
        workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.until((item) => item?.problem?.summary === "Unfinished merge");
      }),
    );
    delete project.moments.recordingMerge;
    if (starter === "is unknown") forgetStarter(project);
    project.manage("manager");
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.until(() =>
          cake.request("alpha").pipe(Effect.map((item) => item?.state === "landed")),
        );
        const records = yield* cake.records();
        expect(records.find((item) => item.worktreePath === workspace)).toMatchObject({
          landedTargetCommit: checked,
        });
      }),
    );
    expect(project.checks()).toEqual([checked]);
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  },
);

it.each(["during the check", "before main moves", "while Cake is closed"])(
  "never merges a manager's batch on the old command when the user changes it %s",
  async (moment) => {
    const project = setup();
    const changed = { mergeCheckCommand: "second" };
    const second: string[] = [];
    project.program("second", ({ commit }) => Effect.sync(() => (second.push(commit), {})));
    if (moment === "while Cake is closed") {
      const { candidate } = await crashBeforeMainMoves(project, "manager");
      project.configure(changed);
      await project.start((cake) =>
        Effect.gen(function* () {
          // Cake takes the merge back, and the batch goes on with the new command.
          yield* cake.until(settled);
        }),
      );
      expect(second).toEqual([candidate]);
      expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
      return;
    }
    project.manage("manager");
    const inspecting = gate();
    if (moment === "during the check") project.hold();
    else project.moments.inspectingTarget = inspecting.wait;
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.as("manager").start(yield* cake.reviewed("alpha"));
        yield* cake.until(() => project.checks().length === 1);
        if (moment === "before main moves") yield* inspecting.reached;
        expect(second).toEqual([]);
        yield* cake.save(changed);
        project.release();
        inspecting.open();
        yield* cake.until(settled);
      }),
    );
    expect(project.checks()).toHaveLength(1);
    expect(second).toEqual([project.main()]);
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  },
);

it("changes settings and the manager only before or after a merge moves main", async () => {
  for (const change of ["command", "manager", "manager, during a merge of its own"] as const) {
    const direct = change === "manager, during a merge of its own";
    const project = setup(direct ? { mergeCheckCommand: "" } : {});
    const merging = gate();
    project.moments.movingTarget = merging.wait;
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspace = yield* cake.join(
          "alpha",
          { "alpha.txt": "alpha\n" },
          { queued: !direct },
        );
        yield* cake.pass;
        yield* merging.reached;
        let saved = false;
        const saving = yield* Effect.gen(function* () {
          if (change === "command") yield* cake.save({ mergeCheckCommand: "false" });
          else yield* cake.choose("manager");
        }).pipe(
          Effect.tap(() => Effect.sync(() => (saved = true))),
          Effect.forkChild,
        );
        yield* cake.wait(500);
        expect(saved).toBe(false);
        merging.open();
        yield* Fiber.join(saving);
        const records = yield* cake.records();
        expect(records.find((item) => item.worktreePath === workspace)).toMatchObject({
          landedTargetCommit: project.main(),
        });
      }),
    );
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  }
});

// The update saves "manual" there. The switch for batches alone must not start old work either.
it.each(["manual", "automatic"] as const)(
  "starts nothing after an update in a project whose Auto-merge was off, until the user does, with batches %s",
  async (mergeBatchStart) => {
    const project = setup();
    // The app closed while a merge of the timer was moving main, and Auto-merge was off since.
    await crashBeforeMainMoves(project, "timer");
    forgetRunningBatch(project);
    project.autoMerge(false);
    project.configure({ mergeBatchStart });
    const checks = project.checks().length;
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("beta", { "beta.txt": "beta\n" });
        yield* cake.until((item) => item?.sessions.length === 2 && item.activity === undefined);
        yield* cake.until(() => isRecovered(cake));
        for (let round = 0; round < 5; round += 1) yield* cake.pass;
        expectUntouched(project);
        expect(project.checks()).toHaveLength(checks);
        expect(yield* cake.as(projectChatSessionId(project.root)).inspect).toMatchObject({
          autoMergeEnabled: false,
          batchStart: mergeBatchStart,
          sessions: [
            { sessionId: "alpha", status: "waiting" },
            { sessionId: "beta", status: "waiting" },
          ],
        });
        yield* cake.startNow;
        yield* cake.until(settled);
      }),
    );
    expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
  },
);
