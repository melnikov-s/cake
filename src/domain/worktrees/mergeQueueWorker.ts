import { Effect, Stream, SubscriptionRef } from "effect";
import {
  WorktreeLandingCoordinator,
  type WorktreeLandingCoordinatorState,
} from "../../services/worktrees/WorktreeLandingCoordinator";
import { runPass } from "./mergeQueue";

/** What a pass acts on or shows at once: what somebody decided, and how far the batches are. */
const newsOf = ({ mergeBatches }: WorktreeLandingCoordinatorState) =>
  new Set(
    [...(mergeBatches ?? [])].flatMap(([key, { startNow, selected, now, running }]) =>
      [
        startNow && "start",
        selected && `selected ${selected.batchId}`,
        now && `now ${now.batchId}`,
        running && `${running.activity} ${running.batchId}`,
        running?.stoppedBy && `stopping ${running.batchId}`,
        running?.agent?.run && `running ${running.agent.run.id}`,
        ...[...(running?.adding?.keys() ?? [])].map((id) => `adding ${id}`),
      ].flatMap((item) => (item ? [`${key}\0${item}`] : [])),
    ),
  );

/**
 * Looks at every queue once a second, and at once when there is news. What ends is no news: a batch
 * is over only after its worker is, and what the last pass could not do waits for the next second.
 */
export const run = Effect.gen(function* () {
  const { state } = yield* WorktreeLandingCoordinator;
  const known = newsOf(yield* SubscriptionRef.get(state));
  yield* runPass().pipe(Effect.catch((error) => Effect.logError("Merge queue pass failed", error)));
  // Also what came while the pass ran.
  yield* SubscriptionRef.changes(state).pipe(
    Stream.filter((next) => [...newsOf(next)].some((item) => !known.has(item))),
    Stream.runHead,
    Effect.timeoutOption("1 second"),
  );
}).pipe(Effect.forever);
