import { Effect, Schedule } from "effect";
import {
  CAKE_CHAT_TODO_SCOPE,
  PROJECT_TODO_OPEN_LIMIT,
} from "../../contracts/projects/project-todos";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { expireOverdue } from "./projectTodos";
import { completeLinked, checkUpgradeRestores } from "./projectTodoResolution";

/** ApplicationStorage is the sole deadline authority. One backend-scoped worker checks
 * wall-clock time, including after sleep/clock changes; idle passes never write storage.
 * It starts with overdue persisted items and runs without any renderer/chat runtime.
 * Expiry only publishes visibility. It never sends inputs or starts/stops session work.
 */
export const initialize = Effect.fn("ProjectTodoSnoozes.initialize")(function* () {
  const application = yield* ApplicationState;
  // A temporarily unknown roster must not starve the next restore. Rotate
  // bounded batches without persisting a cursor or rewriting undecided IDs.
  const cursors = new Map<string, number>();
  const upgradeCursors = new Map<string, number>();
  const pass = Effect.fn("ProjectTodoSnoozes.expire")(
    function* (startup: boolean) {
      const scopes = yield* expireOverdue();
      // Expiry increments revisions. Reconcile just the affected lists so a resolution join
      // racing that revision cannot leave already-resolved work active until the next access.
      for (const scope of scopes) yield* completeLinked(scope);
      const state = application.snapshot();
      for (const { scope, todos } of [
        { scope: CAKE_CHAT_TODO_SCOPE, todos: state.cakeChatTodos },
        ...state.projects.map(({ path, todos }) => ({ scope: path, todos })),
      ]) {
        const checks = todos?.upgradeChecks;
        if (checks?.length && todos && todos.items.length < PROJECT_TODO_OPEN_LIMIT) {
          // The old total cap was 1,000. Later ticks rotate past unknowns.
          const start = (upgradeCursors.get(scope) ?? 0) % checks.length;
          const limit = startup ? PROJECT_TODO_OPEN_LIMIT : 50;
          upgradeCursors.set(scope, Math.min(start + limit, checks.length));
          yield* checkUpgradeRestores(scope, start, limit).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("To-do upgrade reconciliation failed; retrying", cause),
            ),
          );
        } else upgradeCursors.delete(scope);
        const pending = todos?.pendingReopens;
        if (!pending?.length || !todos || todos.items.length >= PROJECT_TODO_OPEN_LIMIT) {
          cursors.delete(scope);
          continue;
        }
        const start = (cursors.get(scope) ?? 0) % pending.length;
        const ids = pending.slice(
          start,
          start + Math.min(50, PROJECT_TODO_OPEN_LIMIT - todos.items.length),
        );
        cursors.set(scope, start + ids.length);
        yield* completeLinked(scope, new Set(ids)).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("To-do restore reconciliation failed; retrying", cause),
          ),
        );
      }
    },
    Effect.catch((cause) => Effect.logWarning("To-do snooze expiry failed; retrying", cause)),
  );
  // Repair downtime before startup completes; then retain one serialized, scoped pass.
  yield* pass(true);
  yield* pass(false).pipe(
    Effect.repeat(Schedule.spaced("1 second")),
    Effect.delay("1 second"),
    Effect.forkScoped,
  );
});
