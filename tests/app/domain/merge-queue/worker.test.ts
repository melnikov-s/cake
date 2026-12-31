import { Effect, SubscriptionRef } from "effect";
import { expect, it } from "vitest";
import { setEnabled } from "../../../../src/domain/worktrees/autoMergeReadiness";
import { run } from "../../../../src/domain/worktrees/mergeQueueWorker";
import { WorktreeLandingCoordinator } from "../../../../src/services/worktrees/WorktreeLandingCoordinator";
import { setup } from "../../../helpers/merge-queue/memory";

it("starts and shows a batch without waiting for the next second, and looks again after one", async () => {
  const project = setup();
  project.hold();
  await project.start((cake) =>
    Effect.gen(function* () {
      const { state } = yield* WorktreeLandingCoordinator;
      const queue = SubscriptionRef.get(state).pipe(
        Effect.map(({ mergeQueues }) => mergeQueues?.[0]),
      );
      yield* setEnabled(project.root, false);
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* run.pipe(Effect.forkScoped);
      yield* cake.wait(0);
      expect(yield* queue).toMatchObject({ sessions: [{ sessionId: "alpha", inBatch: false }] });

      // The clock stands still from the press until the check runs.
      yield* cake.startNow;
      yield* cake.wait(0);
      expect(yield* queue).toMatchObject({
        activity: "checking",
        sessions: [{ sessionId: "alpha", inBatch: true }],
      });
      expect(project.checks()).toHaveLength(1);

      yield* cake.user.stop;
      yield* cake.wait(0);
      expect((yield* queue)?.stopping).toBe(true);

      // Nothing tells the worker about work that joins.
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.wait(0);
      expect((yield* queue)?.sessions).toHaveLength(1);
      yield* cake.wait(1_000);
      expect((yield* queue)?.sessions).toHaveLength(2);
    }).pipe(Effect.scoped),
  );
});
