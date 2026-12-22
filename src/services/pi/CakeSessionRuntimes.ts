import { sessionDigestReceiptIds } from "../../contracts/cake-chats/session-digest-reminder";
import {
  RuntimeRecoveryStorage,
  canceledRequests,
  type RuntimeRecoveryInput,
} from "../storage/RuntimeRecoveryStorage";
import { stat } from "node:fs/promises";
import {
  hasSessionFileById,
  snapshotSessionFiles,
  type SessionFileSnapshot,
} from "../storage/session-files";
import { prepareSessionResolution } from "./session-runtime-resolution";
import { Clock, Effect, Layer, Ref, Schema, Semaphore, Stream } from "effect";
import type {
  PiSessionPreview,
  PiSessionSummary,
} from "../../contracts/conversations/session-contract";
import { type CakeSessionRuntime } from "./runtime/cake-session-runtime";
import { CakeChatDurable } from "../pi-durable/CakeChatDurable";
import {
  cakeChatSideChatConversationId,
  isCakeChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { createSessionRuntimeHandle } from "./session-runtime-handle";
import {
  makeSessionRuntimeRegistry,
  runtimeTarget,
  type SharedRuntime,
} from "./session-runtime-registry";
import {
  messageOf,
  sessionError,
  sessionErrorValue,
  runtimeOperation,
  stoppedSubagentParent,
} from "./session-runtime-operations";
import {
  loadPiChangelog,
  loadWorkspacePiSessionSummary,
  loadWorkspacePiSessionPreview,
  type WorkspacePiSessionPreviewOptions,
  streamWorkspaceSessionIds,
  streamWorkspaceSessions,
} from "./runtime/session-discovery";
import { makeDurableArtifactReferenceReader } from "./runtime/durable-artifact-references";
import { firstTurnEvidence, type ClaimedInput } from "./runtime/first-turn-evidence";
import {
  SessionRuntimeQuery,
  SessionRuntimeTarget,
  SessionRuntimeError,
  type CakeSessionRuntimeSetup,
  type CakeSessionRuntimeAcquireOptions,
  CakeSessionRuntimes,
} from "../integrations/CakeSessionRuntimes";
import { SessionHistoryHandoff } from "./runtime/session-history";
export interface CakeSessionRuntimesAdapter {
  readonly sessionIds: (query: SessionRuntimeQuery) => Stream.Stream<string, unknown>;
  readonly catalog: (query: SessionRuntimeQuery) => Stream.Stream<PiSessionSummary, unknown>;
  readonly catalogEntry: (
    query: SessionRuntimeQuery,
    sessionId: string,
    fileSnapshot?: SessionFileSnapshot,
  ) => Effect.Effect<PiSessionSummary | undefined, unknown>;
  readonly inspect: (
    target: SessionRuntimeTarget,
    options?: WorkspacePiSessionPreviewOptions,
  ) => Effect.Effect<PiSessionPreview | undefined, unknown>;
  readonly createRuntime: (
    options: CakeSessionRuntimeSetup,
  ) => Effect.Effect<CakeSessionRuntime, unknown>;
  readonly changelog: () => Effect.Effect<string, unknown>;
  readonly durableArtifactReferences?: (
    sessionRoots: ReadonlyArray<string>,
  ) => Effect.Effect<
    { readonly sessionIds: ReadonlyArray<string>; readonly lineageIds: ReadonlyArray<string> },
    unknown
  >;
}

export const makeCakeSessionRuntimesLayer = (adapter: CakeSessionRuntimesAdapter) =>
  Layer.effect(
    CakeSessionRuntimes,
    Effect.gen(function* () {
      const layerScope = yield* Effect.scope;
      const clock = yield* Clock.Clock;
      const recoveryStorage = yield* RuntimeRecoveryStorage;
      const recoveryGate = yield* Semaphore.make(1);
      const persistInput = Effect.fn("CakeSessionRuntimes.persistInput")(function* (
        shared: SharedRuntime,
        input: RuntimeRecoveryInput,
        paused = false,
      ) {
        const profile = shared.profile;
        if (profile === "DiscussionSession") return;
        const persisted = yield* Effect.promise(() =>
          stat(shared.runtime.sessionFile).then(
            () => true,
            () => false,
          ),
        );
        yield* recoveryGate.withPermit(
          Effect.gen(function* () {
            const previous = yield* recoveryStorage.get(shared.runtime.sessionId);
            // Stop and admission share the recovery gate. A report with no prior
            // receipt must not turn a stopped Project Session back into active work.
            if (
              profile === "ProjectSession" &&
              previous?.state === "stopped" &&
              input.internal?._tag === "SubagentCompletion" &&
              !paused
            )
              return yield* stoppedSubagentParent();
            yield* recoveryStorage.update({
              sessionId: shared.runtime.sessionId,
              workingDirectory: shared.workingDirectory,
              sessionDirectory: shared.sessionDirectory,
              profile,
              transcriptPersisted: previous?.transcriptPersisted || persisted,
              canceledInputIds: previous?.canceledInputIds ?? [],
              ...(previous?.canceledRequests
                ? { canceledRequests: previous.canceledRequests }
                : null),
              ...(previous?.withdrawnInputs ? { withdrawnInputs: previous.withdrawnInputs } : null),
              ...(previous?.lastCompletedAt !== undefined
                ? { lastCompletedAt: previous.lastCompletedAt }
                : null),
              deliveredDigestIds: [
                ...new Set([
                  ...(previous?.deliveredDigestIds ?? []),
                  ...sessionDigestReceiptIds(input.text),
                ]),
              ],
              state: previous?.state === "blocked" ? "blocked" : paused ? "stopped" : "active",
              ...(previous?.state === "blocked" && previous.issue
                ? { issue: previous.issue }
                : null),
              inputs: [
                ...(previous?.inputs ?? []).filter((item) => item.turnId !== input.turnId),
                input,
              ],
            });
          }),
        );
      });
      const removeRecoveryInput = Effect.fn("CakeSessionRuntimes.removeRecoveryInput")(function* (
        sessionId: string,
        turnId: string,
        outcome: "complete" | "failed" | "aborted",
        withdrawal?: "consumed" | "draft",
      ) {
        yield* recoveryGate.withPermit(
          Effect.gen(function* () {
            const record = yield* recoveryStorage.get(sessionId);
            if (!record) return;
            const parkedAnswer =
              outcome !== "aborted" &&
              record.withdrawnInputs?.some((item) => item.turnId === turnId);
            if (!parkedAnswer && !record.inputs.some((item) => item.turnId === turnId)) return;
            const inputs = record.inputs.filter((item) => item.turnId !== turnId);
            const canceledInputIds =
              outcome === "aborted"
                ? [...new Set([...(record.canceledInputIds ?? []), turnId])]
                : parkedAnswer
                  ? record.canceledInputIds?.filter((id) => id !== turnId)
                  : record.canceledInputIds;
            yield* recoveryStorage.update({
              ...record,
              inputs,
              // The transcript won the race with queue clearing. Do not publish
              // the provisional withdrawal as a cancellation receipt.
              ...(parkedAnswer && record.withdrawnInputs
                ? {
                    withdrawnInputs: record.withdrawnInputs.filter(
                      (item) => item.turnId !== turnId,
                    ),
                  }
                : null),
              ...(parkedAnswer && record.canceledRequests
                ? {
                    canceledRequests: record.canceledRequests.filter(
                      (item) => item.turnId !== turnId,
                    ),
                  }
                : null),
              ...(outcome === "aborted"
                ? canceledRequests(
                    record,
                    record.inputs.filter((item) => item.turnId === turnId),
                  )
                : null),
              ...(withdrawal === "draft"
                ? {
                    withdrawnInputs: [
                      ...(record.withdrawnInputs ?? []),
                      ...record.inputs.filter((item) => item.turnId === turnId),
                    ],
                  }
                : null),
              // A canceled queued input is not a completed turn.
              ...(outcome === "aborted"
                ? null
                : { lastCompletedAt: clock.currentTimeMillisUnsafe() }),
              ...(canceledInputIds ? { canceledInputIds } : null),
              // Withdrawing an input does not stop the session. Only an explicit
              // stop pauses remaining recovery work, including later settlements.
              state: withdrawal
                ? "stopped"
                : inputs.length || record.state === "stopped"
                  ? record.state
                  : outcome === "aborted"
                    ? "complete"
                    : outcome,
            });
          }),
        );
      });
      const registry = yield* makeSessionRuntimeRegistry({
        adapter,
        clock,
        recoveryStorage,
        recoveryGate,
        layerScope,
      });
      const { activeRuntimes } = registry;

      const sessionIds = (query: SessionRuntimeQuery) =>
        Stream.unwrap(
          Schema.decodeUnknownEffect(SessionRuntimeQuery)(query).pipe(
            sessionError("sessionIds"),
            Effect.map((decoded) =>
              adapter
                .sessionIds(decoded)
                .pipe(Stream.mapError(messageOf), Stream.mapError(sessionErrorValue("sessionIds"))),
            ),
          ),
        );

      const catalog = (query: SessionRuntimeQuery) =>
        Stream.unwrap(
          Schema.decodeUnknownEffect(SessionRuntimeQuery)(query).pipe(
            sessionError("catalog"),
            Effect.map((decoded) =>
              adapter
                .catalog(decoded)
                .pipe(Stream.mapError(messageOf), Stream.mapError(sessionErrorValue("catalog"))),
            ),
          ),
        );

      const inspect = Effect.fn("CakeSessionRuntimes.inspect")(function* (
        target: SessionRuntimeTarget,
        options?: WorkspacePiSessionPreviewOptions,
      ) {
        const decoded = yield* Schema.decodeUnknownEffect(SessionRuntimeTarget)(target).pipe(
          sessionError("inspect"),
        );
        const preview = yield* adapter.inspect(decoded, options).pipe(sessionError("inspect"));
        if (preview) return preview;
        return yield* new SessionRuntimeError({
          operation: "inspect",
          message: `Pi Session ${decoded.sessionId} was not found`,
        });
      });

      const hasTranscript = Effect.fn("CakeSessionRuntimes.hasTranscript")(function* (
        target: Pick<
          SessionRuntimeTarget,
          "workingDirectory" | "sessionDirectory" | "sessionId" | "direct"
        >,
      ) {
        const decoded = yield* Schema.decodeUnknownEffect(SessionRuntimeTarget)(target).pipe(
          sessionError("hasTranscript"),
        );
        return yield* Effect.tryPromise({
          try: () =>
            hasSessionFileById(decoded.sessionId, {
              workingDirectory: decoded.workingDirectory,
              root: decoded.sessionDirectory,
              direct: decoded.direct,
            }),
          catch: sessionErrorValue("hasTranscript"),
        });
      });

      const readFirstTurnEvidence = Effect.fn("CakeSessionRuntimes.firstTurnEvidence")(function* (
        target: SessionRuntimeTarget,
        expected: ClaimedInput,
      ) {
        const decoded = yield* Schema.decodeUnknownEffect(SessionRuntimeTarget)(target).pipe(
          sessionError("firstTurnEvidence"),
        );
        return yield* Effect.tryPromise({
          try: (signal) => firstTurnEvidence(decoded, expected, signal),
          catch: sessionErrorValue("firstTurnEvidence"),
        });
      });

      const catalogSnapshot = Effect.fn("CakeSessionRuntimes.catalogSnapshot")(function* (
        query: SessionRuntimeQuery,
      ) {
        const decoded = yield* Schema.decodeUnknownEffect(SessionRuntimeQuery)(query).pipe(
          sessionError("catalogSnapshot"),
        );
        if (decoded.cakeChatSessionId)
          return yield* new SessionRuntimeError({
            operation: "catalogSnapshot",
            message: "Permanent Cake Chat does not use Pi session files",
          });
        return yield* Effect.tryPromise({
          try: (signal) =>
            snapshotSessionFiles(
              {
                workingDirectory: decoded.workingDirectory,
                root: decoded.sessionDirectory,
                direct: decoded.direct,
              },
              signal,
            ),
          catch: sessionErrorValue("catalogSnapshot"),
        });
      });

      const catalogEntry = Effect.fn("CakeSessionRuntimes.catalogEntry")(function* (
        query: SessionRuntimeQuery,
        sessionId: string,
        fileSnapshot?: SessionFileSnapshot,
      ) {
        const decoded = yield* Schema.decodeUnknownEffect(SessionRuntimeQuery)(query).pipe(
          sessionError("catalogEntry"),
        );
        return yield* adapter
          .catalogEntry(decoded, sessionId, fileSnapshot)
          .pipe(sessionError("catalogEntry"));
      });

      const acquire = Effect.fn("CakeSessionRuntimes.acquire")(function* (
        requested: CakeSessionRuntimeAcquireOptions,
      ) {
        const { shared, options, retain } = yield* registry.acquire(requested);
        return createSessionRuntimeHandle({
          shared,
          options,
          retain,
          layerScope,
          clock,
          recoveryStorage,
          recoveryGate,
          persistInput,
          removeRecoveryInput,
          changelog: adapter.changelog,
        });
      });

      const currentTurnIds = Effect.fn("CakeSessionRuntimes.currentTurnIds")(function* (
        target: Pick<SessionRuntimeTarget, "workingDirectory" | "sessionId" | "sessionDirectory">,
      ) {
        const shared = [...activeRuntimes].find(
          (candidate) =>
            candidate.workingDirectory === target.workingDirectory &&
            candidate.sessionDirectory === target.sessionDirectory &&
            candidate.runtime.sessionId === target.sessionId,
        );
        return shared ? [...(yield* Ref.get(shared.activeTurns)).keys()] : [];
      });

      const turnSettlement = Effect.fn("CakeSessionRuntimes.turnSettlement")(function* (
        target: Pick<SessionRuntimeTarget, "workingDirectory" | "sessionId" | "sessionDirectory">,
        turnId: string,
      ) {
        const shared = [...activeRuntimes].find(
          (candidate) =>
            candidate.workingDirectory === target.workingDirectory &&
            candidate.sessionDirectory === target.sessionDirectory &&
            candidate.runtime.sessionId === target.sessionId,
        );
        if (!shared) return "unknown" as const;
        if ((yield* Ref.get(shared.activeTurns)).has(turnId)) return "running" as const;
        const outcome = shared.settledOutcomes.get(turnId);
        if (outcome) return outcome;
        return shared.settledInputIds.has(turnId) ? ("running" as const) : ("unknown" as const);
      });

      const executingTurnIds = Effect.fn("CakeSessionRuntimes.executingTurnIds")(function* (
        target: Pick<SessionRuntimeTarget, "workingDirectory" | "sessionId" | "sessionDirectory">,
      ) {
        const shared = [...activeRuntimes].find(
          (candidate) =>
            candidate.workingDirectory === target.workingDirectory &&
            candidate.sessionDirectory === target.sessionDirectory &&
            candidate.runtime.sessionId === target.sessionId,
        );
        return yield* Effect.sync(() => shared?.runtime.executingTurnIds?.() ?? []);
      });

      const reloadShared = Effect.fn("CakeSessionRuntimes.reloadShared")(function* (
        operation: string,
        selected: ReadonlyArray<SharedRuntime>,
      ) {
        yield* Effect.forEach(
          selected,
          (shared) => {
            const reload = shared.runtime.reload;
            return reload
              ? runtimeOperation(operation, () => reload.call(shared.runtime))
              : Effect.void;
          },
          { concurrency: "unbounded", discard: true },
        );
      });
      const reloadWorkingDirectory = Effect.fn("CakeSessionRuntimes.reloadWorkingDirectory")(
        function* (workingDirectory: string) {
          yield* reloadShared(
            "reloadWorkingDirectory",
            [...activeRuntimes].filter((shared) => shared.workingDirectory === workingDirectory),
          );
        },
      );
      const reloadAll = Effect.fn("CakeSessionRuntimes.reloadAll")(function* () {
        yield* reloadShared("reloadAll", [...activeRuntimes]);
      });
      const reloadCakeChatContext = Effect.fn("CakeSessionRuntimes.reloadCakeChatContext")(
        function* () {
          yield* reloadShared(
            "reloadCakeChatContext",
            [...activeRuntimes].filter((shared) => shared.profile === "CakeChatSession"),
          );
        },
      );
      const durableArtifactReferences = Effect.fn("CakeSessionRuntimes.durableArtifactReferences")(
        function* (sessionRoots: ReadonlyArray<string>) {
          if (!adapter.durableArtifactReferences)
            return yield* new SessionRuntimeError({
              operation: "durableArtifactReferences",
              message: "Durable artifact pointer enumeration is unavailable",
            });
          return yield* adapter
            .durableArtifactReferences(sessionRoots)
            .pipe(sessionError("durableArtifactReferences"));
        },
      );

      const optionsAt = Effect.fn("CakeSessionRuntimes.optionsAt")(function* (
        target: Pick<SessionRuntimeTarget, "workingDirectory" | "sessionId" | "sessionDirectory">,
      ) {
        const options = [...activeRuntimes].find(
          (shared) =>
            shared.workingDirectory === target.workingDirectory &&
            shared.sessionDirectory === target.sessionDirectory &&
            shared.runtime.sessionId === target.sessionId,
        )?.acquireOptions;
        if (!options)
          return yield* new SessionRuntimeError({
            operation: "acquireCurrent",
            message: `Pi Session ${target.sessionId} is not currently acquired`,
          });
        return options;
      });

      const optionsById = Effect.fn("CakeSessionRuntimes.optionsById")(function* (
        sessionId: string,
      ) {
        const matches = [...activeRuntimes].filter(
          (shared) => shared.runtime.sessionId === sessionId,
        );
        const oldest = matches[0];
        if (!oldest)
          return yield* new SessionRuntimeError({
            operation: "acquireSession",
            message: `Pi Session ${sessionId} has not been assembled`,
          });
        const locations = matches.map((shared) => ({
          cwd: shared.workingDirectory,
          sessionDir: shared.sessionDirectory,
        }));
        if (
          matches.some(
            (shared) =>
              runtimeTarget(shared.acquireOptions) !== runtimeTarget(oldest.acquireOptions),
          )
        ) {
          // A permanent chat must stay usable: its oldest runtime is the one every
          // later acquisition joins. Other profiles have no lasting lease to work around.
          if (oldest.profile !== "CakeChatSession") {
            yield* Effect.logError("Pi Session ID collision", { sessionId, locations });
            return yield* new SessionRuntimeError({
              operation: "acquireSession",
              message: `Pi Session ID collision detected: ${sessionId}`,
            });
          }
          yield* Effect.logError(
            "Permanent chat has runtimes at several locations; using the oldest",
            {
              sessionId,
              locations,
            },
          );
        }
        return oldest.acquireOptions;
      });

      const hasCurrent = Effect.fn("CakeSessionRuntimes.hasCurrent")(
        (
          target: Pick<SessionRuntimeTarget, "workingDirectory" | "sessionId" | "sessionDirectory">,
        ) =>
          Effect.sync(() =>
            [...activeRuntimes].some(
              (candidate) =>
                candidate.workingDirectory === target.workingDirectory &&
                candidate.sessionDirectory === target.sessionDirectory &&
                candidate.runtime.sessionId === target.sessionId,
            ),
          ),
      );

      const queuedMessages = (shared: SharedRuntime) =>
        runtimeOperation("listQueuedMessages", () => shared.runtime.listQueuedMessages());
      type QueuedMessages = Effect.Success<ReturnType<typeof queuedMessages>>;

      const isWorking = Effect.fn("CakeSessionRuntimes.isWorking")(function* (
        shared: SharedRuntime,
        queued: QueuedMessages,
      ) {
        if (shared.runtime.streaming) return true;
        // A paused prompt or steering input can be queued without ever executing.
        // Still count accepted prompts during preparation before Pi's first event.
        const queuedIds =
          queued.steering.length || queued.followUp.length
            ? new Set(shared.runtime.pendingRecoveryInputs?.().map((input) => input.turnId))
            : undefined;
        return [...(yield* Ref.get(shared.activeTurns))].some(
          ([id, delivery]) =>
            delivery !== "follow-up" && !shared.settledInputIds.has(id) && !queuedIds?.has(id),
        );
      });

      const liveSessions = Effect.fn("CakeSessionRuntimes.liveSessions")(() =>
        Effect.forEach([...activeRuntimes], (shared) =>
          Effect.gen(function* () {
            const accepted = (yield* Ref.get(shared.activeTurns)).size > 0;
            const queued: QueuedMessages =
              accepted && !shared.runtime.streaming
                ? yield* queuedMessages(shared).pipe(
                    // The runtime can close while it is asked.
                    Effect.catch(() => Effect.succeed({ steering: [], followUp: [] })),
                  )
                : { steering: [], followUp: [] };
            const { ownerSessionId } = shared.acquireOptions;
            return {
              sessionId: shared.runtime.sessionId,
              workingDirectory: shared.workingDirectory,
              ...(ownerSessionId === undefined ? null : { ownerSessionId }),
              working: yield* isWorking(shared, queued),
            };
          }),
        ),
      );

      const activeWorkingDirectories = Effect.fn("CakeSessionRuntimes.activeWorkingDirectories")(
        function* () {
          const directories = new Set<string>();
          for (const shared of activeRuntimes) {
            if (
              shared.runtime.streaming ||
              shared.executions.size ||
              shared.runtime.writing?.() ||
              [...(yield* Ref.get(shared.activeTurns))].some(
                ([id, delivery]) => delivery !== "follow-up" && !shared.settledInputIds.has(id),
              )
            )
              directories.add(shared.workingDirectory);
          }
          return [...directories];
        },
      );

      const currentStatus = Effect.fn("CakeSessionRuntimes.currentStatus")(function* (
        target: Pick<SessionRuntimeTarget, "workingDirectory" | "sessionId" | "sessionDirectory">,
      ) {
        const shared = [...activeRuntimes].find(
          (candidate) =>
            candidate.workingDirectory === target.workingDirectory &&
            candidate.sessionDirectory === target.sessionDirectory &&
            candidate.runtime.sessionId === target.sessionId,
        );
        const recovered = yield* recoveryStorage.get(target.sessionId).pipe(Effect.result);
        const recovery = recovered._tag === "Success" ? recovered.success : undefined;
        const recoveryIssue =
          recovered._tag === "Failure"
            ? recovered.failure.message
            : recovery?.state === "blocked"
              ? (recovery.issue ?? "Cannot resume this session")
              : undefined;
        const latestTurnOutcome =
          recovery?.state === "complete" || recovery?.state === "failed"
            ? recovery.state
            : recovery?.state === "stopped"
              ? ("aborted" as const)
              : undefined;
        const lastCompletedAt = recovery?.lastCompletedAt;
        const completion = lastCompletedAt === undefined ? {} : { lastCompletedAt };
        if (!shared)
          return recovery || recoveryIssue
            ? {
                streaming: false,
                pending: (recovery?.inputs.length ?? 0) > 0,
                persisted: true,
                recoveryIssue,
                latestTurnOutcome,
                ...completion,
              }
            : undefined;
        const queued = yield* queuedMessages(shared).pipe(Effect.orDie);
        const streaming = yield* isWorking(shared, queued);
        return {
          recoveryIssue,
          latestTurnOutcome,
          ...completion,
          streaming,
          writing: shared.executions.size > 0 || shared.runtime.writing?.() === true,
          ...(streaming && shared.activityTiming.startedAt !== undefined
            ? { workingStartedAt: shared.activityTiming.startedAt }
            : null),
          pending:
            queued.steering.length > 0 ||
            queued.followUp.length > 0 ||
            (recovery?.inputs.length ?? 0) > 0 ||
            shared.executions.size > 0 ||
            (!streaming && shared.runtime.writing?.() === true),
          persisted: shared.runtime.sessionFile.length > 0,
        };
      });

      const currentModifiedAt = Effect.fn("CakeSessionRuntimes.currentModifiedAt")(function* (
        target: Pick<SessionRuntimeTarget, "workingDirectory" | "sessionId" | "sessionDirectory">,
      ) {
        const sessionFile = [...activeRuntimes].find(
          (candidate) =>
            candidate.workingDirectory === target.workingDirectory &&
            candidate.sessionDirectory === target.sessionDirectory &&
            candidate.runtime.sessionId === target.sessionId,
        )?.runtime.sessionFile;
        if (!sessionFile) return undefined;
        // An unwritten or relocated transcript simply has no newer activity time.
        return yield* Effect.promise(() =>
          stat(sessionFile).then(
            (stats) => stats.mtime.toISOString(),
            () => undefined,
          ),
        );
      });

      return CakeSessionRuntimes.of({
        createHistoryHandoff: () => new SessionHistoryHandoff(),
        forgetRecovery: (sessionId) =>
          recoveryGate
            .withPermit(recoveryStorage.remove(sessionId))
            .pipe(sessionError("forgetRecovery")),
        sessionIds,
        catalog,
        catalogEntry,
        catalogSnapshot,
        hasTranscript,
        firstTurnEvidence: readFirstTurnEvidence,
        inspect,
        acquire,
        currentOptions: (sessionId, target) =>
          target ? optionsAt({ ...target, sessionId }) : optionsById(sessionId),
        acquireCurrent: (target) => optionsAt(target).pipe(Effect.flatMap(acquire)),
        acquireSession: (sessionId) => optionsById(sessionId).pipe(Effect.flatMap(acquire)),
        hasCurrent,
        currentStatus,
        prepareResolution: (targets) =>
          prepareSessionResolution(targets, registry, recoveryStorage, recoveryGate),
        liveSessions,
        liveSessionChanges: registry.workChanges,
        activeWorkingDirectories,
        currentModifiedAt,
        currentTurnIds,
        executingTurnIds,
        turnSettlement,
        refreshModels: registry.refreshModels,
        reloadWorkingDirectory,
        reloadAll,
        reloadCakeChatContext,
        durableArtifactReferences,
      });
    }),
  );

export const makeCakeSessionRuntimesLive = (
  createRuntime: (options: CakeSessionRuntimeSetup) => Promise<CakeSessionRuntime>,
): Layer.Layer<CakeSessionRuntimes, never, CakeChatDurable | RuntimeRecoveryStorage> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const durable = yield* CakeChatDurable;
      const coordinatorCatalog = durable.catalogEntry;
      const loadDurableArtifactReferences = yield* makeDurableArtifactReferenceReader();
      return makeCakeSessionRuntimesLayer({
        sessionIds: (query) =>
          query.cakeChatSessionId
            ? Stream.fromEffect(
                coordinatorCatalog(query.sessionDirectory, query.cakeChatSessionId),
              ).pipe(
                Stream.filter((item) => item !== undefined),
                Stream.map((item) => item.id),
              )
            : streamWorkspaceSessionIds(query.workingDirectory, query.sessionDirectory, {
                direct: query.direct,
                excludedSessionIds: query.excludedSessionIds,
              }),
        catalog: (query) =>
          query.cakeChatSessionId
            ? Stream.fromEffect(
                coordinatorCatalog(query.sessionDirectory, query.cakeChatSessionId),
              ).pipe(Stream.filter((item) => item !== undefined))
            : streamWorkspaceSessions(query.workingDirectory, query.sessionDirectory, {
                direct: query.direct,
                excludedSessionIds: query.excludedSessionIds,
              }),
        catalogEntry: (query, sessionId, fileSnapshot) =>
          query.cakeChatSessionId
            ? coordinatorCatalog(query.sessionDirectory, query.cakeChatSessionId).pipe(
                Effect.map((item) => (item?.id === sessionId ? item : undefined)),
              )
            : Effect.tryPromise({
                try: () =>
                  loadWorkspacePiSessionSummary(
                    query.workingDirectory,
                    sessionId,
                    query.sessionDirectory,
                    {
                      direct: query.direct,
                      fileSnapshot,
                    },
                  ),
                catch: (cause) => cause,
              }),
        inspect: (target, options) =>
          isCakeChatSessionId(target.sessionId)
            ? durable.inspect(target.sessionDirectory, target.sessionId)
            : cakeChatSideChatConversationId(target.sessionId) !== undefined
              ? durable.inspectSideChat(target.sessionId)
              : Effect.tryPromise({
                  try: () =>
                    loadWorkspacePiSessionPreview(
                      target.workingDirectory,
                      target.sessionId,
                      target.sessionDirectory,
                      target.direct,
                      options,
                    ),
                  catch: (cause) => cause,
                }),
        // Side chats inherit coordinator controls without becoming the coordinator.
        // Their canonical conversation identity chooses the engine before capabilities.
        createRuntime: (options) =>
          cakeChatSideChatConversationId(options.sessionId) !== undefined
            ? durable.createSideChatRuntime(options)
            : options.sessionId && isCakeChatSessionId(options.sessionId)
              ? durable.createRuntime(options)
              : Effect.tryPromise({
                  try: () => createRuntime(options),
                  catch: (cause) => cause,
                }),
        changelog: () => Effect.sync(loadPiChangelog),
        durableArtifactReferences: loadDurableArtifactReferences,
      });
    }),
  );
