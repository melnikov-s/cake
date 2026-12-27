import { Effect, Schema, Stream, SubscriptionRef } from "effect";
import {
  SubagentMetadata,
  type SubagentWorkerTarget,
} from "../../contracts/subagents/subagent-data";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import {
  SubagentCoordinator,
  activityOf,
  type SubagentCoordinatorState,
  type SubagentHandleState,
} from "../../services/subagents/SubagentCoordinator";
import type { SubagentHistory } from "../../services/storage/SubagentStorage";
import { jsonValue, boundedError } from "./subagentCompletion";
import { questionPart } from "./memoryLookups";

const historyMetadata = (record: SubagentHistory): SubagentMetadata => ({
  parentSessionId: record.parentSessionId,
  anchorPartId: record.anchorPartId,
  handleId: record.handleId,
  task: record.task,
  status: record.status,
  resolvedModel: record.resolvedModel,
  fastMode: record.fastMode,
  streaming: false,
  released: true,
  resolved: true,
  ...(record.title ? { title: record.title } : null),
  ...(record.projectPath ? { projectPath: record.projectPath } : null),
  ...(record.failurePhase ? { failurePhase: record.failurePhase } : null),
  ...(record.error === undefined ? null : { error: boundedError(record.error) }),
});

const liveMetadata = (handle: SubagentHandleState): SubagentMetadata => ({
  parentSessionId: handle.parentSessionId,
  handleId: handle.handleId,
  anchorPartId: handle.anchorPartId,
  task: handle.task,
  status: handle.status,
  resolvedModel: handle.resolvedModel,
  fastMode: handle.fastMode,
  streaming: handle.streaming,
  released: false,
  resolved: false,
  ...(handle.recovery.title ? { title: handle.recovery.title } : null),
  ...(handle.projectPath ? { projectPath: handle.projectPath } : null),
  ...(handle.failurePhase ? { failurePhase: handle.failurePhase } : null),
  ...(handle.error === undefined ? null : { error: boundedError(handle.error) }),
});

const historyActivity = Effect.fn("Subagents.historyActivity")(function* (record: SubagentHistory) {
  if (record.fromMemory)
    return {
      ...historyMetadata(record),
      revision: 0,
      parts: [
        questionPart(record.task),
        jsonValue({
          id: "lookup-answer",
          kind: "notice",
          tone: "info",
          title: "The answer is in the chat that asked",
        }),
      ],
    };
  const sessions = yield* CakeSessionRuntimes;
  const preview = yield* sessions
    .inspect(
      {
        workingDirectory: record.workingDirectory,
        sessionDirectory: record.sessionDirectory,
        sessionId: record.privateSessionId,
      },
      { includeParts: true },
    )
    .pipe(Effect.result);
  return {
    ...historyMetadata(record),
    revision: 0,
    parts: preview._tag === "Success" ? preview.success.parts.map(jsonValue) : [],
    ...(preview._tag === "Failure"
      ? {
          error: boundedError(
            `The saved subagent conversation could not be loaded: ${preview.failure.message}. Its handle mapping is retained; restore the native transcript to read it.`,
          ),
        }
      : null),
  };
});

const sameMetadata = Schema.toEquivalence(Schema.Array(SubagentMetadata));

/** Ownership/activity catalog only: no runtime hydration or historical transcript inspection. */
export const observeMetadata = Effect.fn("Subagents.observeMetadata")(function* (
  parentSessionId: string,
) {
  const coordinator = yield* SubagentCoordinator;
  const metadataChanges = Stream.suspend(() => {
    // The first ref value is the reconnect snapshot. Track only the marker,
    // not the earlier worker state (which may contain large transcript parts).
    let previous: SubagentCoordinatorState["metadataChange"] | null = null;
    return SubscriptionRef.changes(coordinator.state).pipe(
      Stream.filter((state) => {
        const change = state.metadataChange;
        const relevant =
          previous === null || (change !== previous && change?.parentSessionId === parentSessionId);
        previous = change;
        return relevant;
      }),
    );
  });
  return metadataChanges.pipe(
    Stream.mapEffect((state) =>
      coordinator.storage.history
        .list()
        .pipe(
          Effect.map((history): readonly SubagentMetadata[] => [
            ...[...state.handles.values()]
              .filter((handle) => handle.parentSessionId === parentSessionId)
              .map(liveMetadata),
            ...history
              .filter(
                (record) =>
                  record.parentSessionId === parentSessionId && !state.handles.has(record.handleId),
              )
              .map(historyMetadata),
          ]),
        ),
    ),
    Stream.changesWith(sameMetadata),
  );
});

/** Current worker snapshot, then replacements for that handle only; null means no owned mapping. */
export const observeWorker = Effect.fn("Subagents.observeWorker")(function* ({
  parentSessionId,
  handleId,
}: SubagentWorkerTarget) {
  const coordinator = yield* SubagentCoordinator;

  return Stream.unwrap(
    Effect.gen(function* () {
      const initial = (yield* SubscriptionRef.get(coordinator.state)).handles.get(handleId);
      if (initial?.parentSessionId === parentSessionId && initial.hydrate && !initial.runtimeHandle)
        yield* initial.hydrate;

      // changes() starts with the latest state, including any changes made during hydration.
      return SubscriptionRef.changes(coordinator.state).pipe(
        Stream.mapEffect(
          Effect.fn("Subagents.workerSource")(function* (state) {
            const handle = state.handles.get(handleId);
            if (handle)
              return handle.parentSessionId === parentSessionId
                ? { live: handle, history: undefined }
                : null;
            const history = yield* coordinator.storage.history.get(handleId);
            return history?.parentSessionId === parentSessionId
              ? { live: undefined, history }
              : null;
          }),
        ),
        Stream.changesWith(
          (previous, current) =>
            previous?.live?.activityRevision === current?.live?.activityRevision &&
            previous?.history === current?.history,
        ),
        Stream.mapEffect((source) =>
          source?.live
            ? Effect.succeed(activityOf(source.live))
            : source?.history
              ? historyActivity(source.history)
              : Effect.succeed(null),
        ),
      );
    }),
  );
});
