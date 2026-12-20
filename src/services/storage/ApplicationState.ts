import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Semaphore,
  SubscriptionRef,
  type Stream,
} from "effect";
import {
  defaultApplicationState,
  type ApplicationState as ApplicationStateValue,
} from "../../contracts/application/application-data";
import type { TodoArchive, TodoArchiveChanges } from "./TodoArchive";
import { ApplicationStorage, type ApplicationStorageError } from "./ApplicationStorage";
import {
  type ApplicationEncodeError,
  type ApplicationWriteError,
} from "../../contracts/storage/application-storage-errors";

export interface ApplicationStateProjection {
  readonly revision: number;
  readonly state: ApplicationStateValue;
}

type Transition<E> = (
  current: ApplicationStateValue,
  stageArchive?: (changes: TodoArchiveChanges) => void,
) => Effect.Effect<ApplicationStateValue, E>;

/** Per application, not per renderer. The session authority and application.json
 * cannot commit atomically. Fence only the authority change and the write based on
 * a metadata join; roster reads must not hold up a restore or unrelated edits. */
function makeTodoLifecycle() {
  const gate = Semaphore.makeUnsafe(1);
  let version = 0;
  const transition = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    gate.withPermits(1)(
      effect.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            version++;
          }),
        ),
      ),
    );
  const reconcile = Effect.fn("ApplicationState.reconcileTodos")(function* <A, E, R, B, E2, R2>(
    read: Effect.Effect<A, E, R>,
    commit: (input: A) => Effect.Effect<B, E2, R2>,
  ) {
    let result: Option.Option<B>;
    do {
      const before = version;
      const input = yield* read;
      result = yield* gate.withPermits(1)(
        Effect.suspend(() =>
          before === version
            ? commit(input).pipe(Effect.map(Option.some))
            : Effect.succeed(Option.none<B>()),
        ),
      );
    } while (Option.isNone(result));
    return result.value;
  });
  return { transition, reconcile };
}

export class ApplicationState extends Context.Service<
  ApplicationState,
  {
    readonly initialize: () => Effect.Effect<ApplicationStateValue, ApplicationStorageError>;
    readonly current: () => Effect.Effect<ApplicationStateValue>;
    readonly snapshot: () => ApplicationStateValue;
    readonly changes: () => Stream.Stream<ApplicationStateProjection>;
    readonly todoArchive?: TodoArchive;
    readonly sync?: () => Effect.Effect<void, ApplicationWriteError>;
    readonly todoLifecycle: ReturnType<typeof makeTodoLifecycle>;
    readonly transact: <E>(
      transition: Transition<E>,
    ) => Effect.Effect<ApplicationStateValue, ApplicationEncodeError | ApplicationWriteError | E>;
  }
>()("cake/services/storage/ApplicationState") {
  static readonly makeTodoLifecycle = makeTodoLifecycle;
  static readonly layer = Layer.effect(
    ApplicationState,
    Effect.gen(function* () {
      const storage = yield* ApplicationStorage;
      const projection = yield* SubscriptionRef.make<ApplicationStateProjection>({
        revision: 0,
        state: defaultApplicationState(),
      });

      const mutations = yield* Semaphore.make(1);

      // Main owns this process-lifetime projection. ApplicationStorage is the persistence
      // authority; mutations serialize read/transition/commit, and SubscriptionRef provides
      // current-first observation without introducing another persisted application copy.
      const initialize = Effect.fn("ApplicationState.initialize")(function* () {
        const loaded = yield* storage.load();
        const next = yield* SubscriptionRef.updateAndGet(projection, (current) => ({
          revision: current.revision + 1,
          state: loaded.state,
        }));
        return next.state;
      }, mutations.withPermits(1));
      const current = Effect.fn("ApplicationState.current")(() =>
        SubscriptionRef.get(projection).pipe(Effect.map((current) => current.state)),
      );
      const transact = Effect.fn("ApplicationState.transact")(function* <E>(
        transition: Transition<E>,
      ) {
        const clock = yield* Clock.Clock;
        const startedAt = clock.monotonicTimeNanosUnsafe();
        type Phase = "wait" | "transition" | "persist" | "publish";
        let phase: Phase = "wait";
        let phaseStartedAt = startedAt;
        let completed = false;
        const phasesMs: Partial<Record<Phase, number>> = {};
        const enter = (next: Phase) => {
          const now = clock.monotonicTimeNanosUnsafe();
          phasesMs[phase] = Number(now - phaseStartedAt) / 1e6;
          phaseStartedAt = now;
          phase = next;
        };
        return yield* mutations
          .withPermits(1)(
            Effect.gen(function* () {
              enter("transition");
              const current = yield* SubscriptionRef.get(projection);
              // Only the transition holding the application lock can stage a change to
              // Done history. Its visibility token and the open list commit together.
              let changes: TodoArchiveChanges | undefined;
              const next = yield* transition(
                current.state,
                storage.todoArchive
                  ? (batch) => {
                      changes = batch;
                    }
                  : undefined,
              );
              enter("persist");
              // The callback and lock wait remain interruptible. Once saving starts,
              // finish disk commit (including cleanup) and publication together.
              yield* storage.save(next, changes).pipe(
                Effect.andThen(() => {
                  enter("publish");
                  return SubscriptionRef.set(projection, {
                    revision: current.revision + 1,
                    state: next,
                  });
                }),
                Effect.uninterruptible,
              );
              completed = true;
              return next;
            }),
          )
          .pipe(
            Effect.ensuring(
              Effect.suspend(() => {
                const finishedAt = clock.monotonicTimeNanosUnsafe();
                const totalMs = Number(finishedAt - startedAt) / 1e6;
                if (totalMs < 1_000) return Effect.void;
                phasesMs[phase] = Number(finishedAt - phaseStartedAt) / 1e6;
                // Bounded numeric evidence only; no application state or failure text.
                return Effect.logWarning("Slow application transaction", {
                  completed,
                  phase,
                  phasesMs,
                  totalMs,
                });
              }),
            ),
          );
      });

      return ApplicationState.of({
        initialize,
        current,
        ...(storage.todoArchive ? { todoArchive: storage.todoArchive } : null),
        ...(storage.sync ? { sync: storage.sync } : null),
        todoLifecycle: makeTodoLifecycle(),
        snapshot: () => SubscriptionRef.getUnsafe(projection).state,
        changes: () => SubscriptionRef.changes(projection),
        transact,
      });
    }),
  );
}
