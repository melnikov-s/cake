import { Cause, Clock, Deferred, Effect, Layer, Schema, Stream, SubscriptionRef } from "effect";
import {
  sameSourceUpdateStatus,
  sourceUpdateStatus,
  type SourceUpdateFailure,
  type SourceUpdateStep,
} from "../contracts/application/source-update";
import { DesktopSharingHandoff } from "../contracts/desktop/desktop-sharing-data";
import { ClientConnections } from "../services/clients/ClientConnections";
import type { DesktopSharing } from "../services/electron/DesktopSharing";
import { SourceUpdates } from "../services/electron/SourceUpdates";
import { SourceBuildError, SourceBuilds } from "../services/source-builds/SourceBuilds";
import { BackendRecovery } from "../services/startup/BackendRecovery";

const Handoff = Schema.Struct({ sharing: Schema.optionalKey(DesktopSharingHandoff) });

/** Windows and pages show that Cake restarts before they lose it. */
const RESTART_NOTICE = "500 millis";

export interface SourceUpdatesOptions {
  readonly trial: boolean;
  readonly handoff?: unknown;
  readonly failure?: SourceUpdateFailure;
  /** False when the launcher is gone. */
  readonly send: (message: {
    readonly type: "cake:restart";
    readonly directory: string;
    readonly handoff: typeof Handoff.Type;
  }) => boolean;
  /** Tells the launcher that this build works. False unless it can no longer return to another. */
  readonly started: () => Promise<boolean>;
  /** No earlier build will run after this one. */
  readonly settled: () => void;
  readonly quit: () => void;
  /** Ends this process as a failed start. */
  readonly abandon: (reason: string) => void;
}

interface Facts {
  readonly commits: number;
  readonly progress?: { readonly step: SourceUpdateStep; readonly startedAt: number } | undefined;
  readonly failure?: SourceUpdateFailure | undefined;
}

export const makeSourceUpdatesLive = (options: SourceUpdatesOptions) =>
  Layer.effect(
    SourceUpdates,
    Effect.gen(function* () {
      const builds = yield* SourceBuilds;
      const recovery = yield* BackendRecovery;
      const connections = yield* ClientConnections;
      const lifetime = yield* Effect.scope;
      const facts = yield* SubscriptionRef.make<Facts>({ commits: 0, failure: options.failure });
      const windowReady = yield* Deferred.make<void>();
      /** Earlier builds are deleted, so a new one can be made. */
      const settled = yield* Deferred.make<DesktopSharing["Service"]>();
      let restarting = false;

      const check = Effect.fn("SourceUpdates.check")(function* () {
        const commits = yield* builds.newerCommits();
        yield* SubscriptionRef.update(facts, (current) => ({ ...current, commits }));
      });
      yield* builds
        .checkoutChanges()
        .pipe(Stream.runForEach(check), Effect.forkScoped, Effect.andThen(check()));

      const settle = Effect.fn("SourceUpdates.settle")(function* (
        sharing: DesktopSharing["Service"],
      ) {
        const handoff = Schema.decodeUnknownOption(Handoff)(options.handoff);
        const shared = handoff._tag === "Some" ? handoff.value.sharing : undefined;
        const restore = sharing.resume(shared).pipe(
          Effect.catch((error) =>
            Effect.gen(function* () {
              yield* Effect.logError("Could not restore browser sharing", error);
              if (!shared || !options.trial) return;
              // Somebody away from the computer could no longer reach this version.
              options.abandon(`Browser sharing did not come back: ${error.message}`);
              return yield* Effect.never;
            }),
          ),
        );
        if (shared) yield* restore;
        else yield* restore.pipe(Effect.forkIn(lifetime));
        yield* recovery.awaitReady();
        if (options.trial) yield* Deferred.await(windowReady);
        const accepted = yield* Effect.promise(options.started);
        yield* builds.selectRunning().pipe(
          // Otherwise an earlier build may still run. It stays, with saved data that it can read,
          // until a next start settles this.
          Effect.andThen(
            accepted
              ? Effect.sync(options.settled).pipe(Effect.andThen(builds.deleteOthers()))
              : Effect.void,
          ),
          Effect.catch((error) => Effect.logWarning(error.message, error.details)),
        );
        yield* Deferred.succeed(settled, sharing);
      });

      const update = Effect.fn("SourceUpdates.update")(
        function* () {
          const sharing = yield* Deferred.await(settled);
          const startedAt = yield* Clock.currentTimeMillis;
          const report = (step: SourceUpdateStep) =>
            SubscriptionRef.update(facts, (current) => ({
              ...current,
              progress: { step, startedAt },
            }));
          const directory = yield* builds.build(report);
          yield* report("restart");
          yield* Effect.sleep(RESTART_NOTICE);
          const shared = sharing.handoff();
          restarting = options.send({
            type: "cake:restart",
            directory,
            handoff: shared ? { sharing: shared } : {},
          });
          if (!restarting)
            return yield* new SourceBuildError({
              message: "Cake can no longer restart itself. Start it again with `pnpm start`.",
              details: "",
            });
          options.quit();
        },
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause);
          const error = Cause.squash(cause);
          const failure =
            error instanceof SourceBuildError
              ? { message: error.message, details: error.details }
              : { message: "The update failed.", details: Cause.pretty(cause) };
          return SubscriptionRef.update(facts, (current) => ({
            ...current,
            progress: undefined,
            failure,
          })).pipe(Effect.andThen(Effect.logWarning(failure.message, failure.details)));
        }),
      );

      return SourceUpdates.of({
        observe: (connectionId) =>
          Stream.unwrap(
            Effect.gen(function* () {
              if (connections.nativeId(connectionId) !== undefined)
                yield* Deferred.succeed(windowReady, undefined);
              return SubscriptionRef.changes(facts).pipe(
                Stream.map(sourceUpdateStatus),
                Stream.changesWith(sameSourceUpdateStatus),
              );
            }),
          ),
        start: Effect.fn("SourceUpdates.start")(function* () {
          const startedAt = yield* Clock.currentTimeMillis;
          const starts = yield* SubscriptionRef.modify(facts, (current) =>
            current.progress || current.commits === 0
              ? [false, current]
              : [
                  true,
                  {
                    ...current,
                    progress: { step: "dependencies", startedAt },
                    failure: undefined,
                  } satisfies Facts,
                ],
          );
          // The window or page that asked for it may close before the update ends.
          if (starts) yield* update().pipe(Effect.forkIn(lifetime));
        }),
        settle,
        restarting: () => restarting,
      });
    }),
  );
