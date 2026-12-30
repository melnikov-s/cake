import {
  Context,
  Effect,
  Exit,
  FiberMap,
  Layer,
  Queue,
  RcMap,
  Scope,
  Semaphore,
  SubscriptionRef,
  Ref,
} from "effect";
import { SubagentStorage, type SubagentRecord } from "../storage/SubagentStorage";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { shouldRenderMarkdown } from "../../utils/markdown";
import type { Deferred, Schema } from "effect";
import type { TaskInputReference } from "../../contracts/conversations/task-input";
import type { UiPart } from "../../contracts/conversations/session-contract";
import type { SubagentAttachmentAccess } from "../../contracts/subagents/subagent-attachments";
import type { SubagentMessageAccess } from "../../contracts/subagents/subagent-messages";
import type {
  CakeSessionRuntimeAcquireOptions,
  CakeSessionHandle,
} from "../integrations/CakeSessionRuntimes";
import type {
  ResolvedAgentModel,
  SubagentActivity,
  SubagentError,
  SubagentHandleId,
  SubagentResult,
  SubagentStatus,
} from "../../contracts/subagents/subagent-data";

export interface SubagentHandleState {
  readonly handleId: SubagentHandleId;
  readonly recovery: SubagentRecord;
  readonly parentSessionId: string;
  readonly anchorPartId: string;
  readonly workingDirectory: string;
  readonly projectPath?: string;
  readonly task: string;
  readonly resolvedModel: ResolvedAgentModel;
  readonly tools: ReadonlyArray<string>;
  readonly instructions?: string;
  readonly fastMode: boolean;
  readonly scope: Scope.Closeable;
  /** Serializes input admission with the initial runtime queue handoff. */
  readonly inputAdmission: Semaphore.Semaphore;
  readonly completion: Deferred.Deferred<SubagentResult, SubagentError>;
  readonly runtimeOptions: CakeSessionRuntimeAcquireOptions;
  readonly parentRuntime?: CakeSessionHandle;
  /** Terminal workers acquire Pi resources only when their own transcript or handle is used. */
  readonly hydrate?: Effect.Effect<void, SubagentError>;
  readonly runtimeHandle?: CakeSessionHandle;
  readonly privateSessionId?: string;
  readonly attachmentAccess?: SubagentAttachmentAccess;
  readonly inputReferences: readonly TaskInputReference[];
  readonly messageAccess?: SubagentMessageAccess;
  readonly messageReferences: readonly string[];
  readonly status: SubagentStatus;
  readonly activityRevision: number;
  readonly streaming: boolean;
  /** The worker is admitting an actual turn, before the runtime can report it. */
  readonly dispatching?: boolean;
  readonly parts: ReadonlyArray<Schema.Schema.Type<typeof Schema.Json>>;
  readonly usage?: Schema.Schema.Type<typeof Schema.Json>;
  readonly error?: string;
  readonly failurePhase?: "start";
  readonly result?: SubagentResult;
  readonly waiters: number;
  readonly completionDisposition: "pending" | "waited" | "notifying" | "notified";
}

export interface SubagentCoordinatorState {
  readonly revision: number;
  readonly handles: ReadonlyMap<SubagentHandleId, SubagentHandleState>;
  /** One worker admission fence per resolving Project Session/family root. */
  readonly resolutionFences?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Identity changes only when a parent's live or saved metadata may have changed. */
  readonly metadataChange?: { readonly parentSessionId: string };
}

export interface SubagentCoordinatorService {
  readonly state: SubscriptionRef.SubscriptionRef<SubagentCoordinatorState>;
  readonly fibers: FiberMap.FiberMap<SubagentHandleId, unknown, SubagentError>;
  readonly slots: RcMap.RcMap<string, Semaphore.Semaphore>;
  readonly scope: Scope.Scope;
  readonly storage: SubagentStorage["Service"];
  readonly checkpoints: Semaphore.Semaphore;
  readonly shuttingDown: Ref.Ref<boolean>;
  /** Newly admitted handles awaiting one utility-model title; dropping keeps bursts bounded. */
  readonly titleRequests: Queue.Queue<SubagentHandleId>;
}

/** Process-scoped resource owner; durable worker facts are checkpointed separately from Pi history. */
export class SubagentCoordinator extends Context.Service<
  SubagentCoordinator,
  SubagentCoordinatorService
>()("cake/services/subagents/SubagentCoordinator") {}

const TITLE_REQUEST_CAPACITY = 64;

export const SubagentCoordinatorLive = Layer.effect(
  SubagentCoordinator,
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const storage = yield* SubagentStorage;
    const checkpoints = yield* Semaphore.make(1);
    const shuttingDown = yield* Ref.make(false);
    const state = yield* SubscriptionRef.make<SubagentCoordinatorState>({
      revision: 0,
      handles: new Map(),
    });
    const fibers = yield* FiberMap.make<SubagentHandleId, unknown, SubagentError>();
    const titleRequests = yield* Queue.dropping<SubagentHandleId>(TITLE_REQUEST_CAPACITY);
    yield* Effect.addFinalizer(() => Queue.shutdown(titleRequests));
    const slots = yield* RcMap.make<string, Semaphore.Semaphore, never, never>({
      lookup: () => Semaphore.make(4),
    });
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        yield* Ref.set(shuttingDown, true);
        const current = yield* SubscriptionRef.get(state);
        yield* Effect.forEach(
          current.handles.values(),
          (handle) => Scope.close(handle.scope, Exit.void),
          { concurrency: "unbounded", discard: true },
        );
      }),
    );
    return SubagentCoordinator.of({
      state,
      fibers,
      slots,
      scope,
      storage,
      checkpoints,
      shuttingDown,
      titleRequests,
    });
  }),
);

export function workerResolutionFenced(state: SubagentCoordinatorState, parentSessionId: string) {
  for (const parents of state.resolutionFences?.values() ?? [])
    if (parents.has(parentSessionId)) return true;
  return false;
}

export const queuedWorkerInputId = (turnId: string) => `worker-input:${turnId}`;

export const activityOf = (handle: SubagentHandleState): SubagentActivity => {
  const activity: SubagentActivity = {
    resolved: false,
    parentSessionId: handle.parentSessionId,
    anchorPartId: handle.anchorPartId,
    handleId: handle.handleId,
    revision: handle.activityRevision,
    task: handle.task,

    status: handle.status,
    resolvedModel: handle.resolvedModel,
    fastMode: handle.fastMode,
    streaming: handle.streaming,
    parts:
      handle.status === "queued"
        ? [
            ...handle.parts,
            ...handle.recovery.pendingInputs.slice(1).map((input): UiPart => {
              const sent = parseCrossSessionMessage(input.text);
              const text = sent?.text ?? input.text;
              return {
                id: queuedWorkerInputId(input.turnId),
                kind: "text",
                role: "user",
                status: "complete",
                deliveryState: "queued",
                text,
                ...(input.markdown || (sent && shouldRenderMarkdown(text))
                  ? { renderAs: "markdown" as const }
                  : null),
                ...(sent ? { crossSession: sent.metadata } : null),
                queuedInput: {
                  itemId: input.turnId,
                  turnId: input.turnId,
                  text,
                  attachments: [...input.attachments],
                  renderUserMessageAsMarkdown: input.markdown,
                },
              };
            }),
          ]
        : handle.parts,
  };
  if (handle.recovery.title) Object.assign(activity, { title: handle.recovery.title });
  if (handle.projectPath) Object.assign(activity, { projectPath: handle.projectPath });
  if (handle.failurePhase) Object.assign(activity, { failurePhase: handle.failurePhase });
  if (handle.usage !== undefined) Object.assign(activity, { usage: handle.usage });
  if (handle.error !== undefined) Object.assign(activity, { error: handle.error });
  return activity;
};

export const markMetadataChanged = (
  state: SubagentCoordinatorState,
  parentSessionId: string,
): SubagentCoordinatorState => ({ ...state, metadataChange: { parentSessionId } });

export const insertHandle = (
  state: SubagentCoordinatorState,
  handle: SubagentHandleState,
): SubagentCoordinatorState => {
  const handles = new Map(state.handles).set(handle.handleId, handle);
  return markMetadataChanged(
    { ...state, revision: state.revision + 1, handles },
    handle.parentSessionId,
  );
};

// Compare the fields consumed by liveMetadata, without projecting a metadata
// object for every parts, usage, or pending-input update. Handle ownership is fixed.
const sameLiveMetadata = (a: SubagentHandleState, b: SubagentHandleState) =>
  a.anchorPartId === b.anchorPartId &&
  a.task === b.task &&
  a.status === b.status &&
  a.resolvedModel === b.resolvedModel &&
  a.fastMode === b.fastMode &&
  a.streaming === b.streaming &&
  a.recovery.title === b.recovery.title &&
  a.projectPath === b.projectPath &&
  a.failurePhase === b.failurePhase &&
  a.error === b.error;

export const updateHandle = (
  state: SubagentCoordinatorState,
  handleId: SubagentHandleId,
  update: (handle: SubagentHandleState) => SubagentHandleState,
): SubagentCoordinatorState => {
  const current = state.handles.get(handleId);
  if (!current) return state;
  const next = update(current);
  if (next === current) return state;
  const handles = new Map(state.handles).set(handleId, next);
  const updated = { ...state, revision: state.revision + 1, handles };
  return sameLiveMetadata(current, next)
    ? updated
    : markMetadataChanged(updated, current.parentSessionId);
};

export const removeHandle = (
  state: SubagentCoordinatorState,
  handleId: SubagentHandleId,
): SubagentCoordinatorState => {
  const current = state.handles.get(handleId);
  if (!current) return state;
  const handles = new Map(state.handles);
  handles.delete(handleId);
  return markMetadataChanged(
    { ...state, revision: state.revision + 1, handles },
    current.parentSessionId,
  );
};
