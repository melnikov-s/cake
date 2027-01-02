import { Effect } from "effect";
import { expect, it } from "vitest";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import { runWorker } from "../../../../src/domain/worktrees/afterMerge";
import { gate, isLanded } from "../../../helpers/merge-queue/harness";
import { setup, type Cake, type Project } from "../../../helpers/merge-queue/memory";

/** The project's command that runs after each merge into its checkout. */

const command = "install";
/** Teaches the project its command, and tells on which commits it ran. */
function teach(project: Project, run: (attempt: number) => Effect.Effect<{ exit?: number }>) {
  const ran: string[] = [];
  project.program(command, ({ directory, commit, print }) =>
    Effect.suspend(() => {
      expect(directory).toBe(project.root);
      ran.push(commit);
      print(`installing for run ${ran.length}\n`);
      return run(ran.length);
    }),
  );
  return ran;
}
const landed = (cake: Cake, sessionId: string) =>
  cake.until(() => cake.request(sessionId).pipe(Effect.map(isLanded)));
/** What waits for the next turn of Project Chat about the command. */
const notices = (cake: Cake) =>
  cake.storage
    .state()
    .pipe(
      Effect.map(({ coordinatorDigest = [] }) =>
        coordinatorDigest.filter(({ id }) => id.startsWith("after-merge:")),
      ),
    );
const pendingOf = (project: Project) => JSON.parse(project.savedQueue() ?? "{}").data?.afterMerge;
const isOver = (project: Project) => pendingOf(project)?.length === 0;

it.each(["the merge queue", "the fast track", "an agent's merge", "the Merge button"])(
  "runs the command once on what %s merged",
  async (how) => {
    const queued = how === "the merge queue";
    const project = setup({
      afterMergeCommand: command,
      ...(how === "an agent's merge" || how === "the Merge button"
        ? { mergeCheckCommand: "" }
        : null),
    });
    const ran = teach(project, () => Effect.succeed({}));
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* runWorker.pipe(Effect.forkScoped);
        const workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { queued });
        yield* cake.wait(0);
        expect(ran).toEqual([]);
        if (how === "an agent's merge") yield* cake.agentMerge("alpha", workspace);
        else if (how === "the Merge button") yield* cake.userMerge("alpha", workspace);
        else {
          if (how === "the fast track") yield* cake.user.fastTrack("alpha", true, true);
          yield* landed(cake, "alpha");
        }
        yield* cake.until(() => ran.length > 0 && isOver(project));
        for (let pass = 0; pass < 5; pass += 1) yield* cake.pass;
        expect(ran).toEqual([project.main()]);
        expect(project.checks()).toHaveLength(queued ? 1 : 0);
        expect(yield* notices(cake)).toEqual([]);
      }).pipe(Effect.scoped),
    );
  },
);

it("lets merges go on while the command runs, and runs it once more for all of them", async () => {
  const project = setup({ afterMergeCommand: command, mergeBatchMinutes: 0 });
  const first = gate();
  const ran = teach(project, (attempt) =>
    (attempt === 1 ? first.wait : Effect.void).pipe(Effect.as({})),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* runWorker.pipe(Effect.forkScoped);
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* landed(cake, "alpha");
      yield* first.reached;
      for (const name of ["beta", "gamma"]) {
        yield* cake.join(name, { [`${name}.txt`]: `${name}\n` });
        yield* landed(cake, name);
      }
      expect(ran).toHaveLength(1);
      first.open();
      yield* cake.until(() => isOver(project));
      expect(ran).toHaveLength(2);
      expect(ran[1]).toBe(project.main());
    }).pipe(Effect.scoped),
  );
});

it("tells Project Chat once about a failure with its output, and runs again only after another merge", async () => {
  const project = setup({ afterMergeCommand: command, mergeBatchMinutes: 0 });
  const ran = teach(project, (attempt) => Effect.succeed(attempt === 1 ? { exit: 7 } : {}));
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* runWorker.pipe(Effect.forkScoped);
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* landed(cake, "alpha");
      yield* cake.until(() => isOver(project));
      const merged = project.main();
      const told = yield* notices(cake);
      expect(told).toMatchObject([
        {
          coordinatorSessionId: projectChatSessionId(project.root),
          status: "failed",
          summary: "Command after merging failed",
          autoMergeOutcome: { merged: true, landedCommit: merged },
        },
      ]);
      expect(told[0]?.autoMergeOutcome?.output).toContain("exit code 7");
      expect(told[0]?.autoMergeOutcome?.output).toContain("installing for run 1");
      yield* cake.wait(3 * 60 * 60_000);
      expect(ran).toEqual([merged]);
      expect(yield* notices(cake)).toHaveLength(1);

      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* landed(cake, "beta");
      yield* cake.until(() => ran.length === 2 && isOver(project));
      expect(yield* notices(cake)).toHaveLength(1);
    }).pipe(Effect.scoped),
  );
});

it("runs the command again after a restart that interrupted it", async () => {
  const project = setup({ afterMergeCommand: command });
  const never = gate();
  const ran = teach(project, (attempt) =>
    (attempt === 1 ? never.wait : Effect.void).pipe(Effect.as({})),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* runWorker.pipe(Effect.forkScoped);
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* landed(cake, "alpha");
      yield* never.reached;
    }).pipe(Effect.scoped),
  );
  expect(pendingOf(project)).toMatchObject([{ commit: project.main() }]);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* runWorker.pipe(Effect.forkScoped);
      yield* cake.until(() => isOver(project));
      expect(ran).toEqual([project.main(), project.main()]);
    }).pipe(Effect.scoped),
  );
});

it("does not run on a branch that the work did not merge into", async () => {
  const project = setup({ afterMergeCommand: command });
  const ran = teach(project, () => Effect.succeed({}));
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* landed(cake, "alpha");
      project.repository.switchTo("unmerged");
      yield* runWorker.pipe(Effect.forkScoped);
      yield* cake.until(() => isOver(project));
      expect(ran).toEqual([]);
      expect((yield* notices(cake))[0]?.autoMergeOutcome?.output).toContain("is on unmerged");
    }).pipe(Effect.scoped),
  );
});

it("saves nothing for a project without the command", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* landed(cake, "alpha");
      expect(pendingOf(project)).toEqual([]);
    }),
  );
});
