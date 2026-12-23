import type { UiPart } from "../../contracts/conversations/session-contract";
import type {
  CakeSessionRuntimeOptions,
  RuntimeConversationSnapshot,
} from "../pi/runtime/cake-session-runtime";
import { TurnCanceledError } from "../pi/runtime/RuntimeTurnCompletion";

/** UI cancellation is an acknowledgment, not the SDK's provider/tool join. The
 * owning Durable runtime still owns that join and must not admit another run
 * until it finishes. Only projected display values are retained here. */
export function createDurableTurnStop(options: {
  readonly stop: () => Promise<void>;
  readonly onEvent: CakeSessionRuntimeOptions["onEvent"];
  readonly publish: () => void;
  readonly isDisposed: () => boolean;
}) {
  let latest: RuntimeConversationSnapshot | undefined;
  let latestRevision = 0;
  let latestLiveParts: readonly UiPart[] = [];
  let frozen: readonly UiPart[] | undefined;
  let stopped = false;
  let generation = 0;
  let cleanup: Promise<void> | undefined;
  let failed = false;
  // Transcript snapshots do not update lifecycle observers. Publish edges from
  // the same ordered projection, including initial reads during a running turn.
  let reportedStreaming = false;

  const project = (snapshot: RuntimeConversationSnapshot): RuntimeConversationSnapshot => {
    if ((snapshot.projectionRevision ?? 0) >= latestRevision) {
      latest = snapshot;
      latestRevision = snapshot.projectionRevision ?? 0;
      latestLiveParts = [];
    }
    const streaming = !stopped && snapshot.streaming;
    if (
      !options.isDisposed() &&
      streaming !== reportedStreaming &&
      (stopped || (snapshot.projectionRevision ?? 0) >= latestRevision)
    ) {
      reportedStreaming = streaming;
      options.onEvent({ type: "streaming", sessionId: snapshot.sessionId, streaming });
    }
    if (!stopped) return snapshot;
    const active = frozen?.find((part) => part.taskFocus?.active)?.taskFocus;
    // Late output stays hidden, but a stopped message is still filed under a topic afterwards.
    const messages = new Map(
      snapshot.parts.flatMap((part) =>
        part.kind === "text" && part.role === "user" && !part.deliveryState
          ? [[part.id, part] as const]
          : [],
      ),
    );
    return {
      ...snapshot,
      streaming: false,
      parts: [
        ...(frozen ?? []).map((part) => messages.get(part.id) ?? part),
        ...snapshot.parts.filter((part) => part.kind === "text" && part.deliveryState),
        ...(cleanup
          ? [
              {
                id: "abort-cleanup",
                kind: "notice" as const,
                ...(active
                  ? {
                      taskFocus: {
                        inputIds: active.inputIds,
                        ...(active.todoId ? { todoId: active.todoId } : null),
                      },
                    }
                  : null),
                tone: failed ? ("error" as const) : ("info" as const),
                title: failed ? "Cancellation cleanup failed" : "Cancellation requested",
                detail: failed
                  ? "Cleanup did not finish. New input cannot run in this session."
                  : "Provider or tool cleanup is still pending. New input will wait.",
              },
            ]
          : []),
      ],
    };
  };

  return {
    project,
    updateLiveParts(parts: readonly UiPart[], revision: number) {
      if (!stopped && revision > latestRevision) {
        latestLiveParts = parts;
        latestRevision = revision;
      }
    },
    updateUsage(
      usage: NonNullable<RuntimeConversationSnapshot["usage"]>,
      diagnostics: RuntimeConversationSnapshot["diagnostics"],
      usageProjectionRevision: number,
    ) {
      if (latest) latest = { ...latest, usage, diagnostics, usageProjectionRevision };
    },
    stopped: () => stopped,
    waitForStop: async () => {
      await cleanup;
    },
    async beforeInput() {
      const admitted = generation;
      if (cleanup) await cleanup;
      const assertCurrent = () => {
        if (options.isDisposed() || admitted !== generation)
          throw new TurnCanceledError("Session was aborted");
      };
      assertCurrent();
      stopped = false;
      frozen = undefined;
      return assertCurrent;
    },
    async abort() {
      generation += 1;
      if (cleanup) return;
      stopped = true;
      failed = false;
      const replacements = new Map(latestLiveParts.map((part) => [part.id, part]));
      frozen = latest?.parts
        .filter((part) => !(part.kind === "text" && part.deliveryState))
        .map((part) => replacements.get(part.id) ?? part)
        .map((part) =>
          part.kind === "text" && part.status === "streaming"
            ? {
                ...part,
                status: "complete" as const,
                ...(part.role === "assistant" ? { incompleteResponse: true } : null),
              }
            : part.kind === "tool" && part.state === "running"
              ? { ...part, state: "interrupted" as const }
              : part,
        );
      cleanup = options.stop();
      void cleanup.then(
        () => {
          cleanup = undefined;
          if (!options.isDisposed()) options.publish();
        },
        () => {
          // Retain the rejected gate: admitting new work would falsely assume idle.
          failed = true;
          if (!options.isDisposed()) options.publish();
        },
      );
      if (latest) options.onEvent({ type: "snapshot", snapshot: project(latest) });
    },
  };
}
