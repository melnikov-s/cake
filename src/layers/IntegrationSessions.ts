import {
  Clock,
  Deferred,
  Effect,
  Equal,
  Exit,
  Hash,
  Layer,
  Option,
  RcMap,
  Scope,
  Stream,
} from "effect";
import { makeChangeSignal } from "../services/change-feeds/ChangeSignal";
import { requireLaunchModel } from "../domain/model-presets/launch-model";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../services/integrations/IntegrationRegistry";
import { guardHandoff } from "../services/integrations/handoffGuard";
import { makeIntegrationHistory } from "../services/integrations/history";
import { makeAttach } from "../services/integrations/attach";
import { run, runtimeError } from "../services/integrations/commands";
import { openIntegrationSession, selection } from "../services/integrations/session";
import {
  CakeSessionRuntimes,
  type CakeSessionRuntimeAcquireOptions,
  type ResolutionReconciliation,
  type SessionRuntimeError,
  type SessionRuntimeTarget,
} from "../services/integrations/CakeSessionRuntimes";
import { currentPiOptions, makePiIntegration } from "../services/pi/integration";
import { type PiSessionFolders, piTokenUsage } from "../services/pi/token-usage";
import { isCakeChatSessionId } from "../contracts/cake-chats/cake-chat-identity";
import { PlanLimits } from "../services/plan-limits/PlanLimits";
import { SessionBindingStorage } from "../services/storage/SessionBindingStorage";
import { RuntimeRecoveryStorage } from "../services/storage/RuntimeRecoveryStorage";
import { SessionCardStorage } from "../services/storage/SessionCardStorage";
import { openSessionCards } from "../services/integrations/cards";
import { markInheritedHistory } from "../services/integrations/forked-history";
import { makeIntegrationHost } from "./IntegrationHost";

export const makeIntegrationRegistryLive = (piSessions: PiSessionFolders) =>
  Layer.effect(
    IntegrationRegistry,
    Effect.gen(function* () {
      const native = yield* CakeSessionRuntimes;
      return makeIntegrationRegistry({
        ...(yield* makePiIntegration(native)),
        tokenUsage: piTokenUsage(piSessions),
      });
    }),
  );

type Target = Pick<SessionRuntimeTarget, "sessionId" | "workingDirectory" | "sessionDirectory">;
class SessionKey implements Equal.Equal {
  constructor(
    readonly sessionId: string,
    readonly integration: string,
    readonly options: CakeSessionRuntimeAcquireOptions,
  ) {}
  [Equal.symbol](that: Equal.Equal): boolean {
    return (
      that instanceof SessionKey &&
      that.sessionId === this.sessionId &&
      that.integration === this.integration
    );
  }
  [Hash.symbol]() {
    return Hash.string(this.sessionId);
  }
}
type OpenSession = Effect.Success<ReturnType<typeof openIntegrationSession>>;

/** Construct the backend's only session service. The embedded runtime owns its own
 * retained leases; for independent modules we share one open across observers and turns. */
export const IntegrationSessionsLive = Layer.effect(
  CakeSessionRuntimes,
  Effect.gen(function* () {
    const native = yield* CakeSessionRuntimes;
    const registry = yield* IntegrationRegistry;
    const storage = yield* SessionBindingStorage;
    const recovery = yield* RuntimeRecoveryStorage;
    const cardStorage = yield* SessionCardStorage;
    const planLimits = yield* Effect.serviceOption(PlanLimits);
    const history = yield* makeIntegrationHistory(native);
    const context = yield* Effect.context<IntegrationRegistry>();
    const cleanupScope = yield* Scope.Scope;
    const work = yield* makeChangeSignal();
    const live = new Map<
      string,
      { key: SessionKey; session: OpenSession; scope: Scope.Closeable }
    >();
    const disconnect = (key: SessionKey): Effect.Effect<void> =>
      Effect.suspend(() => {
        const record = live.get(key.sessionId);
        if (record?.key !== key) return Effect.void;
        return Scope.close(record.scope, Exit.void).pipe(
          Effect.andThen(RcMap.invalidate(sessions, key)),
        );
      });
    const open = Effect.fn("Integrations.openBound")(
      function* (
        key: SessionKey,
        retain?: () => Effect.Effect<unknown, SessionRuntimeError, Scope.Scope>,
      ) {
        const { sessionId, integration: integrationId } = key;
        const scope = yield* Scope.Scope;
        const integration = yield* registry.forSession(integrationId, key.options, scope);
        let options = key.options;
        const { runtime } = options;
        const workingDirectory = runtime.cwd;
        const sessionDirectory = runtime.sessionDir;
        let nativeRef = sessionId;
        if (retain) {
          const row = yield* storage.get(sessionId);
          if (row) {
            if (
              row.integration !== integrationId ||
              row.deleted ||
              row.workingDirectory !== workingDirectory ||
              row.sessionDirectory !== sessionDirectory
            )
              return yield* runtimeError("acquire", "Session binding or workspace mismatch");
            nativeRef = row.nativeRef;
            if (row.configuration)
              options = {
                ...options,
                runtime: { ...runtime, initialConfiguration: row.configuration },
              };
          } else {
            if (!runtime.newSession)
              return yield* runtimeError(
                "acquire",
                "An existing session cannot change integration",
              );
            if (yield* native.hasTranscript({ sessionId, workingDirectory, sessionDirectory }))
              return yield* runtimeError(
                "acquire",
                "Session ID already belongs to an existing session",
              );
            const initial = runtime.initialConfiguration;
            const configuration = initial
              ? yield* requireLaunchModel(initial, runtime.modelPresets?.(), true).pipe(
                  Effect.provide(context),
                )
              : undefined;
            if (configuration)
              options = {
                ...options,
                runtime: { ...runtime, initialConfiguration: configuration },
              };
            const create = integration.create?.bind(integration);
            if (create)
              nativeRef = yield* run("create", () =>
                create({
                  sessionId,
                  workingDirectory,
                  ...(configuration ? { model: selection(configuration) } : null),
                }),
              );
            if (!nativeRef)
              return yield* runtimeError(
                "create",
                "Integration returned an empty native reference",
              );
            yield* storage.bind({
              sessionId,
              integration: integrationId,
              nativeRef,
              ...(configuration ? { configuration } : null),
              workingDirectory,
              sessionDirectory,
              createdAt: yield* Clock.currentTimeMillis,
            });
          }
          if (options.onRelease)
            yield* Effect.addFinalizer(
              () =>
                options.onRelease?.pipe(Effect.catch((error) => Effect.logError(error))) ??
                Effect.void,
            );
          if (options.onInitialize) yield* options.onInitialize;
        }
        const cards = retain ? yield* openSessionCards(cardStorage, sessionId) : undefined;
        const host = yield* makeIntegrationHost(options, integration, cards);
        const opened = yield* openIntegrationSession({
          options,
          cleanupScope,
          disconnect: disconnect(key),
          onWorkChanged: work.notify,
          integration,
          binding: { sessionId, integrationId, nativeRef },
          host,
          storage,
          recovery,
          cardStorage,
          ...(Option.isSome(planLimits) ? { onPlanReport: planLimits.value.report } : null),
          ...(cards ? { cards } : null),
          ...(retain ? { retain } : null),
        });
        if (retain && runtime.newSession && options.onSessionCreated)
          yield* options.onSessionCreated;
        return opened;
      },
      Effect.mapError((error) => runtimeError("acquire", error)),
    );
    const acquireLease = (
      key: SessionKey,
    ): Effect.Effect<OpenSession, SessionRuntimeError, Scope.Scope> =>
      RcMap.get(sessions, key).pipe(
        // An unavailable or failed open is not a reusable lease. A settings reinstall
        // must be visible even while the failed caller's observation scope is alive.
        Effect.tapError(() => RcMap.invalidate(sessions, key)),
      );
    // Counts retirements (removal or update) per integration. An open that raced one
    // may hold the retired instance, so it fails and the next observation reopens.
    const retired = new Map<string, number>();
    // Integrations save their conversation while closing. A session reopened before that
    // finishes would read old history and could overwrite the rest, so it waits here.
    const closing = new Map<string, Deferred.Deferred<void>>();
    const sessions = yield* RcMap.make({
      lookup: Effect.fn("Integrations.retain")(function* (key: SessionKey) {
        const previous = closing.get(key.sessionId);
        // An integration that never finishes closing must not block its session for good.
        yield* Effect.annotateCurrentSpan({
          sessionId: key.sessionId,
          integration: key.integration,
        });
        if (
          previous &&
          Option.isNone(yield* Deferred.await(previous).pipe(Effect.timeoutOption("10 seconds")))
        )
          yield* Effect.logWarning("Session previous close timed out", {
            sessionId: key.sessionId,
            integration: key.integration,
          });
        const generation = retired.get(key.integration) ?? 0;
        const scope = yield* Scope.fork(yield* Scope.Scope);
        const closed = yield* Deferred.make<void>();
        // Finalizers run in reverse, so this one runs after the integration has closed.
        yield* Scope.addFinalizer(
          scope,
          Effect.suspend(() => {
            if (closing.get(key.sessionId) === closed) closing.delete(key.sessionId);
            return Deferred.succeed(closed, undefined);
          }),
        );
        const session = yield* open(key, () => acquireLease(key)).pipe(
          Effect.provideService(Scope.Scope, scope),
        );
        if ((retired.get(key.integration) ?? 0) !== generation)
          return yield* runtimeError("open", "Integration removed or updated");
        const record = { key, session, scope };
        live.set(key.sessionId, record);
        work.notify();
        yield* Scope.addFinalizer(
          scope,
          Effect.sync(() => {
            closing.set(key.sessionId, closed);
            if (live.get(key.sessionId) === record) live.delete(key.sessionId);
            work.notify();
          }),
        );
        return session;
      }),
    });
    const liveFor = (id: string) => [...live.values()].filter((row) => row.key.integration === id);
    // Closing a session ends its observers' streams cleanly. On update the registry
    // already holds the new instance, so observers reconnect to it.
    yield* registry.attachSessions({
      count: (id) => liveFor(id).length,
      close: (id) =>
        Effect.suspend(() => {
          retired.set(id, (retired.get(id) ?? 0) + 1);
          return Effect.forEach(
            liveFor(id),
            ({ scope, key }) =>
              Scope.close(scope, Exit.void).pipe(Effect.andThen(RcMap.invalidate(sessions, key))),
            { discard: true },
          );
        }),
    });
    const acquire = Effect.fn("Integrations.acquire")(
      function* (options: CakeSessionRuntimeAcquireOptions) {
        const { runtime } = options;
        const sessionId = runtime.sessionId ?? crypto.randomUUID();
        yield* Effect.annotateCurrentSpan({ sessionId });
        const explicit = runtime.initialConfiguration?.integration;
        const permanent = isCakeChatSessionId(sessionId);
        if (
          permanent &&
          (options.profile._tag !== "CakeChatSession" ||
            (explicit !== undefined && explicit !== "pi"))
        )
          return yield* runtimeError(
            "acquire",
            "A permanent chat needs the Cake Chat profile, and starts its own sessions",
          );
        const row = runtime.sessionId && !permanent ? yield* storage.get(sessionId) : undefined;
        if (
          row &&
          (row.deleted ||
            (explicit !== undefined && explicit !== row.integration) ||
            row.workingDirectory !== runtime.cwd ||
            row.sessionDirectory !== runtime.sessionDir)
        )
          return yield* runtimeError("acquire", "Cannot change an existing session binding");
        const id = row?.integration ?? explicit ?? "pi";
        // Pi creates its file on first input. Until then the durable binding owns the
        // empty destination, including its initial model after a restart.
        if (
          row?.awaitingTranscript &&
          id === "pi" &&
          !(yield* native.hasTranscript({
            sessionId,
            workingDirectory: runtime.cwd,
            sessionDirectory: runtime.sessionDir,
          }))
        ) {
          options = {
            ...options,
            onSessionCreated: storage
              .updateMetadata(sessionId, { awaitingTranscript: false })
              .pipe(Effect.andThen(options.onSessionCreated ?? Effect.void)),
            runtime: {
              ...runtime,
              newSession: true,
              ...(row.configuration ? { initialConfiguration: row.configuration } : null),
            },
          };
        }
        const key = new SessionKey(
          sessionId,
          id,
          row?.fork ? { ...options, runtime: { ...runtime, fork: row.fork } } : options,
        );
        const opened = yield* id === "pi" ? open(key) : acquireLease(key);
        yield* opened.adopt();
        return guardHandoff(
          storage,
          sessionId,
          row?.fork?.through
            ? markInheritedHistory(opened.handle, row.fork.through)
            : opened.handle,
        );
      },
      Effect.mapError((error) => runtimeError("acquire", error)),
    );
    /** Callers of `acquireSession` open a session themselves when nothing holds it. They recognize
     * that failure by its operation, so each lookup reports its own. */
    const current = Effect.fn("Integrations.current")(
      function* (
        operation: "acquireCurrent" | "acquireSession",
        sessionId: string,
        target?: Target,
      ) {
        if (
          isCakeChatSessionId(sessionId) ||
          (yield* storage.resolve(sessionId)).integration === "pi"
        )
          return yield* acquire(yield* currentPiOptions(native, sessionId, target));
        const active = live.get(sessionId);
        if (
          !active ||
          (target &&
            (target.workingDirectory !== active.key.options.runtime.cwd ||
              target.sessionDirectory !== active.key.options.runtime.sessionDir))
        )
          return yield* runtimeError(operation, `Session ${sessionId} has not been assembled`);
        return guardHandoff(storage, sessionId, (yield* acquireLease(active.key)).handle);
      },
      (effect, operation) => Effect.mapError(effect, (error) => runtimeError(operation, error)),
    );
    const active = (target: Target) => {
      const row = live.get(target.sessionId);
      return row?.key.options.runtime.cwd === target.workingDirectory &&
        row.key.options.runtime.sessionDir === target.sessionDirectory
        ? row.session
        : undefined;
    };
    // An inactive binding is not a native session. Status reads may neither create
    // a runtime nor look up a native file or recovery journal for a different owner.
    const inactive = <A>(target: Target, fallback: A, read: () => Effect.Effect<A>) =>
      storage.get(target.sessionId).pipe(
        Effect.matchEffect({
          onFailure: () => Effect.succeed(fallback),
          onSuccess: (row) => (row && row.integration !== "pi" ? Effect.succeed(fallback) : read()),
        }),
      );
    /** A closed session that lost its background work must not look finished. */
    const lostStatus = ({ sessionId }: Target) =>
      recovery.get(sessionId).pipe(
        Effect.map((record) =>
          record?.background === "lost"
            ? {
                streaming: false,
                pending: false,
                persisted: true,
                latestTurnOutcome: "failed" as const,
              }
            : undefined,
        ),
        Effect.orElseSucceed(() => undefined),
      );
    return CakeSessionRuntimes.of({
      ...history,
      createHistoryHandoff: native.createHistoryHandoff,
      attach: makeAttach(registry, storage),
      // These are maintenance operations on the built-in settings and recovery journal.
      // They do not select or acquire an integration session.
      startChanges: native.startChanges,
      refreshModels: native.refreshModels,
      reloadWorkingDirectory: native.reloadWorkingDirectory,
      reloadAll: native.reloadAll,
      reloadCakeChatContext: native.reloadCakeChatContext,
      forgetRecovery: native.forgetRecovery,
      rollbackUnacceptedStart: Effect.fn("Integrations.rollbackUnacceptedStart")(
        function* (sessionId: string) {
          const binding = yield* storage.get(sessionId);
          if (!binding) return;
          const journal = yield* recovery.get(sessionId);
          if (
            live.has(sessionId) ||
            closing.has(sessionId) ||
            (journal &&
              (journal.integration !== binding.integration ||
                journal.state !== "complete" ||
                journal.inputs.length ||
                journal.background ||
                journal.lastCompletedAt !== undefined ||
                journal.withdrawnInputs?.length))
          )
            return yield* runtimeError(
              "rollbackUnacceptedStart",
              "Session still has an owner or accepted work",
            );
          // Rejection leaves an empty restart journal. A different integration cannot
          // record inputs while that file still names the previous owner.
          if (journal) yield* recovery.remove(sessionId);
          yield* storage.rollbackUnacceptedStart(binding);
        },
        Effect.mapError((error) => runtimeError("rollbackUnacceptedStart", error)),
      ),
      prepareResolution: Effect.fn("Integrations.prepareResolution")(function* (targets) {
        const pi: Target[] = [];
        const owners: { target: Target; session: OpenSession; live: boolean }[] = [];
        for (const target of targets) {
          const row = yield* storage
            .get(target.sessionId)
            .pipe(Effect.mapError((error) => runtimeError("prepareResolution", error)));
          if (!row || row.integration === "pi") {
            pi.push(target);
            continue;
          }
          if (
            row.deleted ||
            row.workingDirectory !== target.workingDirectory ||
            row.sessionDirectory !== target.sessionDirectory
          )
            return yield* runtimeError(
              "prepareResolution",
              "Session binding or workspace mismatch",
            );
          const current = active(target);
          if (current) {
            yield* current.assertIdleForResolution();
            yield* current.reserveResolution();
            owners.push({ target, session: current, live: true });
          } else {
            const integration = yield* registry
              .get(row.integration)
              .pipe(Effect.mapError((cause) => runtimeError("prepareResolution", cause)));
            // Observe/drain a disconnected owner's native queue, without recovering
            // host work, granting tools, or installing a replacement live owner.
            const options: CakeSessionRuntimeAcquireOptions = {
              profile: { _tag: target.profile ?? "ProjectSession" },
              runtime: {
                sessionId: target.sessionId,
                cwd: row.workingDirectory,
                sessionDir: row.sessionDirectory,
                agentDir: row.sessionDirectory,
                reportOnly: true,
                requestUi: async () => undefined,
                ...(row.configuration ? { initialConfiguration: row.configuration } : null),
              },
            };
            const host = yield* makeIntegrationHost(options, integration).pipe(
              Effect.mapError((cause) => runtimeError("prepareResolution", cause)),
            );
            const session = yield* openIntegrationSession({
              options,
              host,
              integration,
              storage,
              recovery,
              cleanupScope,
              binding: {
                sessionId: target.sessionId,
                integrationId: row.integration,
                nativeRef: row.nativeRef,
              },
            }).pipe(Effect.mapError((cause) => runtimeError("prepareResolution", cause)));
            owners.push({ target, session, live: false });
          }
        }
        const nativeResolution = yield* native.prepareResolution(pi);
        return {
          withdraw: Effect.fn("Integrations.withdrawForResolution")(function* <E>(
            authorize: Effect.Effect<void, E>,
            reconciliation?: ResolutionReconciliation<E>,
          ) {
            for (const { target, session, live } of owners) {
              if (active(target) !== (live ? session : undefined))
                return yield* runtimeError(
                  "prepareResolution",
                  "The integration owner changed during Resolve. Retry Resolve.",
                );
              yield* session.assertIdleForResolution();
            }
            yield* nativeResolution.withdraw(authorize, reconciliation);
            for (const { session } of owners)
              yield* session.withdrawForResolution(reconciliation?.canceled);
          }),
        };
      }),
      contextMetadata: (target, options) =>
        history
          .contextMetadata(target, options)
          .pipe(Effect.map((saved) => saved ?? active(target)?.contextMetadata())),
      currentModifiedAt: Effect.fn("IntegrationSessions.currentModifiedAt")((target) =>
        storage.get(target.sessionId).pipe(
          Effect.matchEffect({
            onFailure: () => Effect.succeed(undefined),
            onSuccess: (row) =>
              row && row.integration !== "pi"
                ? Effect.succeed(
                    row.modifiedAt === undefined
                      ? undefined
                      : new Date(row.modifiedAt).toISOString(),
                  )
                : native.currentModifiedAt(target),
          }),
        ),
      ),
      acquire,
      acquireCurrent: (target) => current("acquireCurrent", target.sessionId, target),
      acquireSession: (id) => current("acquireSession", id),
      hasCurrent: (target) =>
        Effect.suspend(() =>
          active(target)
            ? Effect.succeed(true)
            : inactive(target, false, () => native.hasCurrent(target)),
        ),
      currentStatus: Effect.fn("IntegrationSessions.currentStatus")((target) =>
        Effect.suspend(() => {
          const state = active(target);
          return state
            ? Effect.succeed(state.status())
            : inactive(target, undefined, () => native.currentStatus(target)).pipe(
                Effect.flatMap((saved) => (saved ? Effect.succeed(saved) : lostStatus(target))),
              );
        }),
      ),
      currentTurnIds: (target) =>
        Effect.suspend(() => {
          const state = active(target);
          return state
            ? Effect.succeed(state.active())
            : inactive(target, [], () => native.currentTurnIds(target));
        }),
      executingTurnIds: (target) =>
        Effect.suspend(() => {
          const state = active(target);
          return state
            ? Effect.succeed(state.executing())
            : inactive(target, [], () => native.executingTurnIds(target));
        }),
      turnSettlement: (target, id) =>
        Effect.suspend(() => {
          const state = active(target);
          return state
            ? Effect.succeed(state.settlement(id))
            : inactive(target, "unknown" as const, () => native.turnSettlement(target, id));
        }),
      liveSessions: Effect.fn("IntegrationSessions.liveSessions")(() =>
        native.liveSessions().pipe(
          Effect.map((sessions) => [
            ...sessions,
            ...Array.from(live.values(), ({ key: { sessionId, options }, session }) => ({
              sessionId,
              workingDirectory: options.runtime.cwd,
              ...(options.ownerSessionId === undefined
                ? null
                : { ownerSessionId: options.ownerSessionId }),
              ...session.work(),
              ...(session.onlyHolds() ? { onlyHolds: true } : null),
            })),
          ]),
        ),
      ),
      liveSessionChanges: () => Stream.merge(native.liveSessionChanges(), work.changes()),
      activeWorkingDirectories: Effect.fn("IntegrationSessions.activeWorkingDirectories")(() =>
        native
          .activeWorkingDirectories()
          .pipe(
            Effect.map((dirs) =>
              Array.from(
                new Set([
                  ...dirs,
                  ...[...live.values()]
                    .filter(({ session }) => session.active().length > 0 && !session.onlyHolds())
                    .map((row) => row.key.options.runtime.cwd),
                ]),
              ),
            ),
          ),
      ),
    });
  }),
);
