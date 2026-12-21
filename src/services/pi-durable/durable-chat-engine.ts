import { DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS } from "../../contracts/cake-chats/cake-chat-preferences";
import {
  awaitWithContext,
  BACKGROUND_CONTEXT,
  withAbortSignal,
} from "@earendil-works/chord/context";
import {
  createAssistantMessageEventStream,
  type Models,
  type Message,
} from "@earendil-works/pi-durable-ai";
import { getCurrentSystemMessage } from "@earendil-works/pi-durable-ai/utils/transcript";
import {
  Harness,
  LiveDoc,
  ProviderDoc,
  ResetEntry,
  SystemEntry,
  defineDoc,
  defineEntry,
  type CommitChange,
  type CommitPublication,
  type Conversation,
  type ConversationId,
  type EntryId,
  type EntryRecord,
  type SubmissionId,
  type Registry,
  type Storage,
  type AgentChange,
  type HarnessOptions,
  type HarnessSettings,
  type Tx,
} from "@earendil-works/pi-durable";
import { Schema } from "effect";
import { shutdownDiagnostics } from "../diagnostics/shutdown-diagnostics";
import { isContextOverflow } from "@earendil-works/pi-durable-ai/utils/overflow";
import { anthropicCacheEstimate, durableCacheEvidence } from "./durable-cache-evidence";
import { ChatMetadataDoc } from "./durable-chat-metadata";
import { isDurableTranscriptEntry } from "./durable-chat-history";
import { prepareTaskAttribution } from "./durable-task-attribution";
import { withSharedTodoEvidence, type SharedTodoRecall } from "./durable-shared-todo-recall";
import { observeTodoResponses, type AttachTodoResponse } from "./durable-todo-responses";
import { durableInputPresentation } from "./durable-input-presentation";
import type { ProjectTodo } from "../../contracts/projects/project-todos";
import { durableContextMetadata } from "./durable-context-metadata";
import { createDurableChatMemory, type DurableMemoryOptions } from "./durable-chat-memory";
import {
  MemoryHeadEntry,
  carriedMemoryHeadData,
  type MemoryHeadRange,
} from "./durable-memory-head";
import { createDurableMemoryHeal } from "./durable-memory-heal";
import type { CakeChatMemoryHealRequest } from "../../contracts/cake-chats/memory-heal";
import { withoutDurableInputPresentation } from "./durable-input-presentation";
import { MemorySummaryError, memoryWork } from "../opt-memory/memory-work";
import { MemoryIndexSummaryError } from "../opt-memory/memory-tree";
import {
  CakeChatMemoryBlocker,
  cakeChatMemoryBlockedMessage,
  messageTooLargeMessage,
  systemTooLargeMessage,
  type CakeChatMemoryPause,
} from "../../contracts/cake-chats/memory-blocker";
import { ContextTrimEntry, planContextTrim } from "./durable-context-trim";
import { durableModelFacade } from "./durable-model-facade";
import { acknowledgeScheduledInputs } from "./durable-scheduled-inputs";
import { reportSlowCakeToolExecution } from "../agent/runtime/cake-tool-timing";
import { durableContextInspection } from "./durable-context-inspection";
import {
  estimateContextTokens,
  estimateMessageTokens,
} from "@earendil-works/pi-durable-ai/utils/estimate";
import {
  cakeChatSummaryReason,
  type CakeChatContextStatus,
} from "../../contracts/cake-chats/context-policy";
import {
  memoryRetry,
  type CakeChatMemoryProgress,
  type CakeChatMemoryStatus,
  type MemoryNodeStatus,
} from "../../contracts/cake-chats/memory-status";

import {
  ContextPolicy,
  ContextPolicyDoc,
  durableContextBreakdown,
  durableSystemFingerprint,
} from "./durable-context-policy";

import { AntigravityReplyEntry, isAntigravityOriginal } from "./durable-antigravity-entries";
import type { ProjectTopicHandoff, ProjectTopicHandoffInput } from "./durable-project-topics";
import { fitLegacyProjectLeads, readLegacyProjectLeads } from "./durable-project-memory-cutover";
import {
  ProjectTurnRecoveryDoc,
  blockedProjectTurn,
  pausedProjectTurn,
  projectTurnBlockingQueue,
  projectTurnRecoveryDocumentKind,
  retryableProjectInput,
} from "./durable-project-turn-recovery";
import { holdDurableWaitingInputs } from "./durable-chat-queue";
import {
  projectChatPausedMessage,
  type ProjectChatRecoveryRequest,
} from "../../contracts/cake-chats/project-chat-recovery";

/** Problem runs returned to the Context dialog; the rest are counted, not listed. */
const MEMORY_STATUS_RUNS = 200;

class ProjectTurnPausedError extends Schema.TaggedError<ProjectTurnPausedError>()(
  "ProjectTurnPausedError",
  {},
) {}

class MemoryBlockedError extends Schema.TaggedError<MemoryBlockedError>()(
  "MemoryBlockedError",
  {},
) {}

/** Nothing Cake can summarize or trim makes room: the user must act. Safe to show verbatim. */
class ContextTooLargeError extends Schema.TaggedError<ContextTooLargeError>()(
  "ContextTooLargeError",
  { message: Schema.String },
) {}

const RequiredReset = Schema.Literals(["limit", "overflow"]);
const ResumeTurn = Schema.Struct({
  input: Schema.Int,
  task: Schema.Int,
  reset: Schema.optionalKey(RequiredReset),
});
const PersistedBlocker = Schema.Struct({
  failure: CakeChatMemoryBlocker,
  cutoff: Schema.optionalKey(Schema.Int),
  budget: Schema.Int,
  resume: Schema.optionalKey(ResumeTurn),
});
type PersistedBlocker = Schema.Schema.Type<typeof PersistedBlocker>;
const MemoryHealth = Schema.Struct({
  /** Pauses the chat: a limit/overflow reset could not summarize enough to fit. */
  blocked: Schema.optionalKey(PersistedBlocker),
  /** Never pauses: the latest background summary failed; originals stay in context. */
  notice: Schema.optionalKey(CakeChatMemoryBlocker),
});
const memoryBlockerDocumentKind = "cake.chat-memory-blocker";
const BlockerDoc = defineDoc<Schema.Schema.Type<typeof MemoryHealth>>({
  kind: memoryBlockerDocumentKind,
  version: 2,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  checkpointWhen: ({ blocked }) => blocked === undefined,
  initial: () => ({}),
  // Version 1 paused on any summary failure. Only a limit/overflow reset proves the
  // turn could not fit; an idle failure there becomes a non-blocking notice.
  migrate: (value, fromVersion) => {
    const previous = Schema.decodeUnknownSync(MemoryHealth)(value);
    if (fromVersion < 2 && previous.blocked && previous.blocked.resume?.reset === undefined)
      return { notice: previous.blocked.failure };
    return previous;
  },
});
const Boundary = Schema.Struct({
  input: Schema.Int,
  marker: Schema.Int,
  overflowInput: Schema.optionalKey(Schema.Int),
  topicRevision: Schema.optionalKey(Schema.Int),
  topicHead: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  topicMissing: Schema.optionalKey(Schema.mutable(Schema.Array(Schema.String))),
  /** The legacy lead read and its replacement head commit together. */
  topicCutover: Schema.optionalKey(Schema.Boolean),
  resumed: Schema.optionalKey(
    Schema.Struct({
      input: Schema.Int,
      submission: Schema.Int,
      reset: Schema.mutableKey(Schema.optionalKey(RequiredReset)),
      projectRecovery: Schema.optionalKey(Schema.Boolean),
      projectRecoverySingleInput: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});
type Boundary = Schema.Schema.Type<typeof Boundary>;
const BoundaryDoc = defineDoc<Boundary>({
  kind: "cake.chat-run-boundary",
  version: 1,
  scope: "conversation",
  checkpointWhen: () => false,
  history: "latest",
  fork: "initial",
  initial: () => ({ input: -1, marker: -1 }),
});

const TopicDeltaEntry = defineEntry("cake.project-topic-delta/v1");
const TopicLabels = Schema.Array(Schema.Struct({ id: Schema.String }));
const PreviousTopicBlock = Schema.fromJsonString(
  Schema.Struct({
    active: Schema.optionalKey(TopicLabels),
    omittedActive: Schema.optionalKey(Schema.Int),
    changes: Schema.optionalKey(TopicLabels),
  }),
);

/** Recover pre-coverage heads only from committed directory records, never from
 * summaries or user-authored markup. Their cached prefix stays in place. */
function previousTopicLabels(head: EntryRecord | undefined, entries: readonly EntryRecord[]) {
  const readBlock = (entry: EntryRecord | undefined) => {
    for (const message of entry?.model ?? []) {
      if (message.role !== "user" || typeof message.content !== "string") continue;
      const body = /(?:^|\n)<project-topic-recall>\n([^\n]*)\n<\/project-topic-recall>$/.exec(
        message.content,
      )?.[1];
      if (body === undefined) continue;
      const decoded = Schema.decodeUnknownOption(PreviousTopicBlock)(body);
      if (decoded._tag === "Some") return decoded.value;
    }
    return undefined;
  };
  const snapshot = readBlock(head);
  if (!snapshot?.active || !snapshot.omittedActive) return;
  const labels = new Set(snapshot.active.map(({ id }) => id));
  for (const entry of entries) {
    if (!TopicDeltaEntry.is(entry)) continue;
    for (const { id } of readBlock(entry)?.changes ?? []) labels.add(id);
  }
  return [...labels];
}

/** Reserve output room against the model window, not the user's lower input cap.
 * Clamp the actual request output to the same reserve used for admission. */
export function durableAdmission(
  model: { contextWindow: number; maxTokens?: number },
  configured: number,
  requestedOutput?: number,
) {
  const reserve = Math.min(
    requestedOutput ??
      (model.maxTokens && model.maxTokens > 0 ? Math.min(model.maxTokens, 16_384) : 16_384),
    model.maxTokens && model.maxTokens > 0 ? model.maxTokens : Number.POSITIVE_INFINITY,
    Math.max(1, model.contextWindow - 1),
  );
  return { reserve, limit: Math.max(1, Math.min(configured, model.contextWindow - reserve)) };
}

/** The conversation one committed change belongs to; undefined for Session documents. */
import { DURABLE_SIDE_CHAT_IMPORT, durableSideChatImport } from "./durable-side-chat-history";

export const changeConversation = (change: CommitChange) =>
  change.type === "document" || change.type === "document.copy"
    ? change.conversationId
    : change.type === "conversation"
      ? change.value.id
      : change.value.conversationId;

/**
 * Durable assumes a head marker drops the system prompt: when no `pi.system` entry follows
 * the newest head, its next request re-sends a complete baseline system message (every
 * section and tool) after the history, breaking the cached prefix. Cake Chat's resets carry
 * the current system message themselves, so an empty marker after one lets Durable diff
 * against that copy instead and emit a patch only when the prompt or tools really change.
 */
export const markSystemCarried = async (tx: Tx, conversationId: ConversationId) => {
  await tx.appendEntry(SystemEntry, conversationId, {});
};

/** Durable owns the inbox and transcript. At the provider boundary, Cake keeps the
 * active prefix until cache uncertainty/expiry or the configured context limit. */
export async function openDurableChatEngine(
  options: {
    storage: Storage;
    shutdownResource?: string;
    models: Models;
    registry: Registry;
    agent?: AgentChange;
    contextLimitTokens?: () => number;
    now?: () => number;
    settings?: HarnessSettings;
    env?: HarnessOptions["env"];
    onChanged(change?: "generation" | "context"): void;
    onReport(error: unknown): void;
    onInputConsumed?(text: string, signal: AbortSignal): Promise<void>;
    todos?(): readonly ProjectTodo[];
    projectChat?: boolean;
    todoResponses?: { sessionId: string; attach: AttachTodoResponse };
    sharedTodoEvidence?: SharedTodoRecall;
  } & (
    | { memory: DurableMemoryOptions; projectTopics?: never }
    | {
        memory?: never;
        projectTopics: {
          existing: boolean;
          handoff(
            root: Conversation,
            input: ProjectTopicHandoffInput,
            signal: AbortSignal,
          ): Promise<ProjectTopicHandoff | undefined>;
        };
      }
  ),
) {
  const { memory: memoryOptions, projectTopics } = options;
  const closing = new AbortController();
  let root: Conversation;
  let memory: ReturnType<typeof createDurableChatMemory> | undefined;
  const unavailable = () => new Error("Summary memory is not available in Project Chat.");
  const summaryMemory = () => {
    if (!memory) throw unavailable();
    return memory;
  };
  const summaryBudget = () => {
    if (!memoryOptions) throw unavailable();
    return memoryOptions.budget();
  };
  let heal: ReturnType<typeof createDurableMemoryHeal> | undefined;
  let activity: CakeChatContextStatus["activity"];
  let memoryProgress: CakeChatMemoryProgress | undefined;
  let contextRevision = 0;
  let compacting = false;
  const writeContextHead = async (
    tx: Tx,
    messages: Message[],
    summary: NonNullable<CakeChatContextStatus["lastSummary"]>,
    {
      input,
      memoryRanges,
      topicCoverage,
      cutover,
    }: {
      input?: number;
      memoryRanges?: MemoryHeadRange[];
      topicCoverage?: { revision: number; missing: readonly string[] };
      cutover?: boolean;
    },
  ) => {
    const boundary = await tx.doc(BoundaryDoc, root.id);
    if (topicCoverage) boundary.topicRevision = topicCoverage.revision;
    else delete boundary.topicRevision;
    if (topicCoverage) boundary.topicMissing = [...topicCoverage.missing];
    else delete boundary.topicMissing;
    const policy = await tx.doc(ContextPolicyDoc, root.id);
    delete policy.request;
    policy.lastSummary = summary;
    const reset = memoryRanges
      ? await tx.appendEntry(MemoryHeadEntry, root.id, {
          head: "self",
          model: messages,
          data: { memoryRanges },
        })
      : await tx.appendEntry(ResetEntry, root.id, { head: "self", model: messages });
    if (cutover) boundary.topicCutover = true;
    if (topicCoverage) boundary.topicHead = reset.id;
    else delete boundary.topicHead;
    if (messages[0]?.role === "system") await markSystemCarried(tx, root.id);
    if (input !== undefined) {
      boundary.input = input;
      if (boundary.resumed?.input === input) {
        if (boundary.resumed.projectRecovery) {
          const recovery = await tx.doc(ProjectTurnRecoveryDoc, root.id);
          if (recovery.pending?.runInputId === boundary.resumed.submission) delete recovery.pending;
        }
        delete boundary.resumed.reset;
      }
    }
    boundary.marker = reset.id;
  };
  const now = () => options.now?.() ?? Date.now();
  const topicHandoff = async (input: ProjectTopicHandoffInput, signal: AbortSignal) => {
    try {
      return await projectTopics?.handoff(root, input, signal);
    } catch {
      signal.throwIfAborted();
      options.onReport(
        new Error("Project Chat topic context unavailable; use the original archive."),
      );
      return undefined;
    }
  };
  const headMessages = (
    system: Message | undefined,
    tail: readonly Message[],
    { summary, topicText, legacy }: { summary?: string; topicText?: string; legacy?: string },
  ): Message[] => {
    const timestamp = now();
    const clock = `<current-time>Backend clock (UTC): ${new Date(timestamp).toISOString()}</current-time>`;
    return [
      ...(system ? [system] : []),
      {
        role: "user",
        content: [summary, clock, legacy, topicText].filter(Boolean).join("\n\n"),
        timestamp,
      },
      ...tail,
    ];
  };
  const projectHead = async (
    active: Awaited<ReturnType<Conversation["context"]>>,
    boundary: Readonly<Boundary> | undefined,
    system: Message | undefined,
    tail: readonly Message[],
    limit: number,
    context: ReturnType<typeof withAbortSignal>,
    signal: AbortSignal,
    input: ProjectTopicHandoffInput,
  ) => {
    const topics = await topicHandoff(input, signal);
    const fits = (messages: Message[]) => durableContextBreakdown(messages).totalTokens < limit;
    const topicCoverage = topics?.((topicText) => fits(headMessages(system, tail, { topicText })));
    const topicText = topicCoverage?.text;
    const cutover = boundary?.topicCutover !== true;
    let legacy: string | undefined;
    if (cutover) {
      // Only a Cake-authored head is a summary source; user-authored lookalikes are originals.
      const head =
        active.head?.id === boundary?.marker || carriedMemoryHeadData(active.head, active.messages)
          ? active.head
          : undefined;
      try {
        const leads = await readLegacyProjectLeads(harness, root, options.storage, head, context);
        legacy = fitLegacyProjectLeads(leads, (legacy) =>
          fits(headMessages(system, tail, { topicText, legacy })),
        );
      } catch {
        signal.throwIfAborted();
        options.onReport(
          new Error(
            "Project Chat legacy recall was unavailable during cutover; the original archive remains available.",
          ),
        );
      }
    }
    return { messages: headMessages(system, tail, { topicText, legacy }), topicCoverage, cutover };
  };
  // A single SDK-boundary worker serializes indexing with request preparation. It does not
  // cache nodes/originals or own model runs; the Harness owns those persisted tasks.
  let worker = Promise.resolve();
  const readBlocker = async (signal: AbortSignal) => {
    if (!memoryOptions?.strictSummaryFailures) return undefined;
    const doc = await harness.snapshot(
      BlockerDoc,
      root.id,
      withAbortSignal(signal, BACKGROUND_CONTEXT),
    );
    return doc?.blocked && Schema.decodeUnknownPromise(PersistedBlocker)(doc.blocked);
  };
  const memoryBlocker = async (tx: Tx) => {
    if (!memoryOptions?.strictSummaryFailures) return undefined;
    const failure = (await tx.doc(BlockerDoc, root.id)).blocked?.failure;
    // SDK document values are transaction-scoped overlays.
    return failure && { ...failure };
  };
  const memoryNotice = async (tx: Tx) => {
    if (!memoryOptions?.strictSummaryFailures) return undefined;
    const notice = (await tx.doc(BlockerDoc, root.id)).notice;
    return notice && { ...notice };
  };
  const assertMemoryReady = async (tx: Tx) => {
    if (await memoryBlocker(tx)) throw new Error(cakeChatMemoryBlockedMessage);
  };
  const index = (
    signal: AbortSignal,
    cutoff?: EntryId,
    budget = summaryBudget(),
    batch: Parameters<ReturnType<typeof summaryMemory>["synchronize"]>[3] & {
      retry?: PersistedBlocker;
      resume?: PersistedBlocker["resume"];
      /** The next turn cannot fit without this summary: a failure pauses the chat. */
      block?: boolean;
    } = {},
  ) => {
    const work = batch.work ?? memoryWork(signal);
    signal = work.signal;
    const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
    const result = worker.then(async () => {
      signal.throwIfAborted();
      if (!batch.retry && (await readBlocker(signal))) throw new MemoryBlockedError();
      let view;
      try {
        view = await summaryMemory().synchronize(signal, cutoff, budget, {
          ...batch,
          work,
          retryRange: batch.retry?.failure,
        });
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof MemoryIndexSummaryError)) throw error;
        const { id, n, reason, model, error: detail } = error;
        const resume = batch.resume ?? batch.retry?.resume;
        await root.commit(async (tx) => {
          const failure = {
            id,
            n,
            reason,
            ...(model === undefined ? null : { model }),
            ...(detail === undefined ? null : { error: detail }),
          };
          const state = await tx.doc(BlockerDoc, root.id);
          // With headroom the unsummarized originals simply stay in the active
          // context; later maintenance retries the same persisted range.
          if (!batch.block && !batch.retry) {
            state.notice = failure;
            return;
          }
          const blocked = { failure, budget };
          if (cutoff !== undefined) Object.assign(blocked, { cutoff });
          if (resume !== undefined) Object.assign(blocked, { resume });
          state.blocked = blocked;
        }, context);
        throw error;
      }
      if (view.complete && (await harness.snapshot(BlockerDoc, root.id, context))?.notice)
        await root.commit(async (tx) => {
          delete (await tx.doc(BlockerDoc, root.id)).notice;
        }, context);
      return view;
    });
    worker = result.then(
      () => undefined,
      () => undefined,
    );
    // Stop must release request preparation even if an earlier aborted summary
    // still owns the worker. Keep indexing serialized, and skip cancelled work
    // when it eventually reaches the front of the queue.
    return awaitWithContext(result, withAbortSignal(signal, BACKGROUND_CONTEXT));
  };
  const repairMemory = (id: number, n: number, signal: AbortSignal) => {
    const result = worker.then(() => {
      signal.throwIfAborted();
      return summaryMemory().repair(id, n, memoryWork(signal));
    });
    worker = result.then(
      () => undefined,
      () => undefined,
    );
    return awaitWithContext(result, withAbortSignal(signal, BACKGROUND_CONTEXT));
  };
  // One coalesced high-water mark, not one catch-up job per commit. Maintenance
  // runs only between coordinator runs with up to eight dependency-ready calls
  // and no work deadline. A later original or reopen resumes persisted
  // nodes; failure never spins an automatic retry loop. Keep this
  // inside the SDK's Promise/context lifecycle: Harness.close must cancel/drain
  // this same commit owner before closing storage, not an independent scheduler.
  let pendingCutoff: EntryId | undefined;
  let maintenance: Promise<void> | undefined;
  let maintenanceAbort: AbortController | undefined;
  let foreground = 0;
  const maintain = () => {
    if (!memory || closing.signal.aborted || foreground > 0 || maintenance) return;
    // Nothing new to index: a started "Fix all" may continue.
    if (pendingCutoff === undefined) return heal?.resume();
    // Normal summarization comes first.
    heal?.pause();
    let consumed = false;
    let work: ReturnType<typeof memoryWork> | undefined;
    maintenance = (async () => {
      if ((await harness.snapshot(LiveDoc, root.id, BACKGROUND_CONTEXT))?.run) return;
      if (await readBlocker(closing.signal)) return;
      const cutoff = pendingCutoff;
      pendingCutoff = undefined;
      consumed = true;
      maintenanceAbort = new AbortController();
      work = memoryWork(AbortSignal.any([closing.signal, maintenanceAbort.signal]));
      if (foreground === 0 && !(await harness.snapshot(LiveDoc, root.id, BACKGROUND_CONTEXT))?.run)
        await index(work.signal, cutoff, undefined, { work });
    })()
      .catch((error: unknown) => {
        if (
          !(error instanceof MemoryIndexSummaryError || error instanceof MemoryBlockedError) &&
          !closing.signal.aborted &&
          !maintenanceAbort?.signal.aborted
        )
          options.onReport(
            new Error(
              `Cake Chat incremental memory maintenance paused: ${error instanceof MemorySummaryError ? error.reason : "preparation-failed"}; ${JSON.stringify(work?.metrics())}. Originals and committed progress are preserved.`,
            ),
          );
      })
      .finally(() => {
        maintenanceAbort = undefined;
        maintenance = undefined;
        if (consumed && pendingCutoff !== undefined) maintain();
        else heal?.resume();
      });
  };
  const models = durableModelFacade(options.models, {
    streamSimple(model, request, streamOptions) {
      const stream = createAssistantMessageEventStream();
      let preparing = true;
      let preparationWork: ReturnType<typeof memoryWork> | undefined;
      foreground += 1;
      maintenanceAbort?.abort();
      heal?.pause();
      void (async () => {
        const signal = streamOptions?.signal
          ? AbortSignal.any([closing.signal, streamOptions.signal])
          : closing.signal;
        const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
        // Side-chat forks share this Harness. Durable gives every fork a fresh provider
        // identity, so a request under another identity is a fork's: it sends exactly the
        // context Durable prepared and never touches Cake Chat's run boundary or memory.
        // At the wire it carries Cake Chat's identity, as Project Session forks share their
        // source's prompt cache key, so session-keyed provider caches serve its prefix too.
        const identity = await harness.snapshot(ProviderDoc, root.id, context);
        if (
          identity !== undefined &&
          streamOptions?.sessionId !== undefined &&
          streamOptions.sessionId !== identity.sessionId
        ) {
          const rawInput = request.messages.findLast((message) => message.role === "user");
          const text =
            rawInput?.role === "user"
              ? typeof rawInput.content === "string"
                ? rawInput.content
                : rawInput.content
                    .flatMap((block) => (block.type === "text" ? [block.text] : []))
                    .join("\n")
              : "";
          const target = durableInputPresentation(text).attribution;
          // SAFETY: the input schema validates a nonnegative integer, Durable’s ConversationId representation.
          // Also confirm the SDK provider identity before touching fork metadata.
          const fork = target
            ? await harness.conversation(target.conversationId as ConversationId, context)
            : undefined;
          const provider = fork ? await harness.snapshot(ProviderDoc, fork.id, context) : undefined;
          const verifiedFork = provider?.sessionId === streamOptions.sessionId ? fork : undefined;
          const project = verifiedFork
            ? await prepareTaskAttribution({
                conversation: verifiedFork,
                harness,
                storage: options.storage,
                signal,
                todos: options.todos,
                linkResponses: options.todoResponses !== undefined,
              })
            : undefined;
          if (verifiedFork) await acknowledgeScheduledInputs(verifiedFork, options.storage, now());
          preparing = false;
          const source = options.models.streamSimple(
            model,
            {
              messages: request.messages.map((message) => withoutDurableInputPresentation(message)),
            },
            { ...streamOptions, sessionId: identity.sessionId },
          );
          for await (const event of source) stream.push(project ? await project(event) : event);
          return;
        }
        const live = await harness.snapshot(LiveDoc, root.id, context);
        const boundary = await Schema.decodeUnknownPromise(Boundary)(
          (await harness.snapshot(BoundaryDoc, root.id, context)) ?? { input: -1, marker: -1 },
        );
        const resumed =
          boundary.resumed && live?.run?.inputs.some((id) => id === boundary.resumed?.submission)
            ? boundary.resumed
            : undefined;
        // SAFETY: resumed.input comes from an SDK SubmissionId saved on recovery.
        const input = resumed ? (resumed.input as SubmissionId) : live?.run?.inputs[0];
        if (
          projectTopics &&
          live &&
          !resumed?.projectRecovery &&
          blockedProjectTurn(
            live,
            (await harness.snapshot(ProjectTurnRecoveryDoc, root.id, context))?.pending,
          )
        )
          throw new ProjectTurnPausedError();
        const blocked = await readBlocker(signal);
        if (blocked) {
          // Covers an already-admitted input racing the idle worker's final commit.
          // Retain the existing failed DAG; its recovery now also owes this user an answer.
          if (live?.run && input !== undefined && !blocked.resume) {
            const task = live.run.taskId;
            await root.commit(async (tx) => {
              const state = await tx.doc(BlockerDoc, root.id);
              if (state.blocked && !state.blocked.resume)
                state.blocked = { ...state.blocked, resume: { input, task } };
            }, context);
          }
          throw new MemoryBlockedError();
        }
        // Placement in SDK originals, not queue admission, commits application context delivery.
        // Replaying this on recovery is intentional: the domain acknowledgement is idempotent.
        if (options.onInputConsumed)
          for (const id of live?.run?.inputs ?? []) {
            const submission = await options.storage.submission(id, context);
            if (submission?.type !== "input" || submission.status !== "placed") continue;
            const record = await options.storage.entry(root.id, submission.entry, context);
            for (const message of record?.entry.model ?? []) {
              if (message.role !== "user") continue;
              const content = withoutDurableInputPresentation(message).content;
              const text =
                typeof content === "string"
                  ? content
                  : content
                      .filter((part) => part.type === "text")
                      .map((part) => part.text)
                      .join("\n");
              await options.onInputConsumed(text, signal);
            }
          }
        let active = await root.context(context);
        const policy = await Schema.decodeUnknownPromise(ContextPolicy)(
          (await harness.snapshot(ContextPolicyDoc, root.id, context)) ?? { requestHead: null },
        );
        const previousRequest =
          policy?.requestHead === (active.head?.id ?? null) &&
          policy.requestSystem === durableSystemFingerprint(active.messages) &&
          policy?.request?.provider === model.provider &&
          policy.request.modelId === model.id
            ? policy.request
            : undefined;
        const { limit, reserve } = durableAdmission(
          model,
          options.contextLimitTokens?.() ?? DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS,
          streamOptions?.maxTokens,
        );
        const before = durableContextBreakdown(active.messages);
        const reason = cakeChatSummaryReason(
          { ...before, limitTokens: limit, cache: previousRequest },
          now(),
        );
        const newInput = input !== undefined && boundary.input !== input;
        const reset = async (
          reason: Exclude<NonNullable<CakeChatContextStatus["lastSummary"]>["reason"], "manual">,
        ) => {
          const readyOnly = reason === "cache-cold" || reason === "cache-unknown";
          preparing = true;
          if (memoryOptions) preparationWork ??= memoryWork(signal);
          const resetSignal = preparationWork?.signal ?? signal;
          const context = withAbortSignal(resetSignal, BACKGROUND_CONTEXT);
          resetSignal.throwIfAborted();
          if (input === undefined)
            throw new Error("Cannot recover context without a committed current input.");
          const submission = await options.storage.submission(input, context);
          if (
            submission?.type !== "input" ||
            submission.entry === undefined ||
            (!resumed && submission.status !== "placed")
          )
            throw new Error("Cake Chat input has no committed entry");
          const entries: EntryRecord[] = [];
          let cursor;
          do {
            const page = await root.entries(
              { order: "ascending", minEntryId: submission.entry },
              64,
              cursor,
              context,
            );
            for (const entry of page.items)
              if (["pi.user", "pi.assistant", "pi.tool-result"].includes(entry.kind))
                entries.push(entry);
            cursor = page.next;
          } while (cursor !== undefined);
          // On a large tool round, keep the latest call/results together. Older
          // completed rounds can enter memory without orphaning tool responses.
          let start = 0;
          if (
            reason === "limit" ||
            (projectTopics && (reason === "overflow" || reason === "topic-cutover"))
          )
            for (let i = 0; i < entries.length; i += 1)
              if (
                entries[i]?.model?.some(
                  (message) =>
                    message.role === "assistant" &&
                    message.content.some((block) => block.type === "toolCall"),
                )
              )
                start = i;
          // Even when compacting older completed tool rounds, never summarize away
          // the current user's input. Keep the latest call/results in original order.
          const tail = [
            ...entries.slice(0, start).filter((entry) => entry.kind === "pi.user"),
            ...entries.slice(start),
          ];
          const current = tail.flatMap((entry) => entry.model ?? []);
          // SAFETY: Durable entry ids are nonnegative integers. The inclusive
          // cutoff excludes the latest tool tail; earlier user inputs also stay verbatim.
          const cutoff = ((entries[start]?.id ?? submission.entry) - 1) as EntryId;
          const defer = async () => {
            // Cache freshness is not admission. Leave the active head intact
            // and let the idle owner resume the persisted rebuild after this run.
            if (memory && (pendingCutoff === undefined || pendingCutoff < cutoff))
              pendingCutoff = cutoff;
            await root.commit(async (tx) => {
              (await tx.doc(BoundaryDoc, root.id)).input = input;
            }, context);
          };
          const system = getCurrentSystemMessage(active.messages);
          const base = [...(system ? [system] : []), ...current];
          const remaining =
            limit -
            estimateContextTokens(base.map((message) => withoutDurableInputPresentation(message)))
              .tokens;
          if (remaining < 128) {
            if (readyOnly) return defer();
            const tokens = (message: Message) =>
              estimateMessageTokens(withoutDurableInputPresentation(message));
            const systemTokens = system ? tokens(system) : 0;
            if (systemTokens + 128 > limit)
              throw new ContextTooLargeError({
                message: systemTooLargeMessage(systemTokens, limit),
              });
            const latest = current.findLast((message) => message.role === "user");
            const latestTokens = latest ? tokens(latest) : 0;
            if (systemTokens + latestTokens + 128 > limit)
              throw new ContextTooLargeError({
                message: messageTooLargeMessage(latestTokens, limit),
              });
            throw new ContextTooLargeError({
              message:
                "The current input, its latest tool results and the instructions cannot fit the context limit. Shorten the input or raise the Cake Chat limit.",
            });
          }
          const resetBefore = durableContextBreakdown(active.messages).totalTokens;
          const save = async (
            messages: Message[],
            data: Parameters<typeof writeContextHead>[3],
          ) => {
            const after = durableContextBreakdown(messages).totalTokens;
            if (after >= limit) {
              if (readyOnly) return defer();
              throw new Error(
                projectTopics
                  ? "Reset context cannot fit the Cake Chat context limit."
                  : "Summarized context cannot fit the Cake Chat context limit.",
              );
            }
            await root.commit(
              (tx) =>
                writeContextHead(
                  tx,
                  messages,
                  {
                    beforeTokens: resetBefore,
                    afterTokens: after,
                    reason,
                    completedAt: now(),
                  },
                  { ...data, input },
                ),
              context,
            );
          };
          if (projectTopics) {
            const committed = await harness.snapshot(BoundaryDoc, root.id, context);
            const fitLimit = reason === "overflow" ? Math.min(limit, resetBefore) : limit;
            const next = await projectHead(
              active,
              committed,
              system,
              current,
              fitLimit,
              context,
              resetSignal,
              {
                cutoff,
                requireTopics: readyOnly,
              },
            );
            // With no topics, preserve the verbatim prefix until admission actually needs a reset.
            if (readyOnly && !next.topicCoverage) return defer();
            if (
              reason === "overflow" &&
              durableContextBreakdown(next.messages).totalTokens >= resetBefore
            )
              throw new ContextTooLargeError({
                message:
                  "Provider context overflow: the current input, tools and instructions cannot be reduced safely. Shorten the input.",
              });
            return save(next.messages, next);
          }
          let hasHistory: boolean;
          let historyCursor;
          do {
            const page = await root.entries({ maxEntryId: cutoff }, 64, historyCursor, context);
            hasHistory = page.items.some(
              (entry) =>
                ["pi.user", "pi.assistant", "pi.tool-result"].includes(entry.kind) ||
                isAntigravityOriginal(entry),
            );
            historyCursor = page.next;
          } while (!hasHistory && historyCursor !== undefined);
          if (!hasHistory && reason === "overflow")
            throw new Error(
              "Provider context overflow: the current input, tools and instructions cannot be reduced safely. Shorten the input.",
            );
          if (!hasHistory && reason !== "limit") {
            await root.commit(async (tx) => {
              (await tx.doc(BoundaryDoc, root.id)).input = input;
            }, context);
          } else {
            activity = "summarizing";
            options.onChanged("context");
            try {
              const budget = Math.min(summaryBudget(), Math.floor(((remaining - 64) * 3.5) / 2));
              const resume =
                live?.run && (reason === "limit" || reason === "overflow")
                  ? { input, task: live.run.taskId, reset: reason }
                  : undefined;
              const view = await index(signal, cutoff, budget, {
                work: preparationWork,
                readyOnly,
                resume,
                block: !readyOnly,
              });
              if (!view.complete) return defer();
              await save(headMessages(system, current, { summary: view.text }), {
                memoryRanges: view.memoryRanges,
              });
            } finally {
              activity = undefined;
              options.onChanged("context");
            }
          }
        };
        if (projectTopics && !boundary.topicCutover && input !== undefined) {
          await reset("topic-cutover");
        } else if (resumed?.reset) {
          await reset(resumed.reset);
        } else if (
          input !== undefined &&
          (reason === "limit" ||
            (newInput && reason && (!projectTopics || reason === "cache-cold")))
        ) {
          await reset(reason);
        } else if (newInput) {
          await root.commit(async (tx) => {
            (await tx.doc(BoundaryDoc, root.id)).input = input;
          }, context);
        }
        if ((newInput || resumed !== undefined) && projectTopics) {
          const committed = await harness.snapshot(BoundaryDoc, root.id, context);
          const current = await root.context(context);
          const head = current.head?.id ?? null;
          const afterRevision = committed?.topicRevision ?? 0;
          // An SDK compaction or recovery trim can replace the head independently.
          // Do not carry a delta cursor across a head that lost its directory.
          const retained = (committed?.topicHead ?? null) === head;
          const submission =
            !retained && input !== undefined
              ? await options.storage.submission(input, context)
              : undefined;
          const handoff = await topicHandoff(
            retained
              ? {
                  afterRevision,
                  missing: committed?.topicMissing,
                  previouslyShown:
                    committed?.topicMissing === undefined && committed?.topicHead !== undefined
                      ? previousTopicLabels(current.head, current.entries)
                      : undefined,
                }
              : {
                  cutoff: submission?.entry === undefined ? undefined : submission.entry - 1,
                },
            signal,
          );
          const timestamp = now();
          const message = (content: string): Message => ({ role: "user", content, timestamp });
          const update = handoff?.(
            (text) =>
              durableContextBreakdown([...current.messages, message(text)]).totalTokens < limit,
          );
          if (update) {
            await root.commit(async (tx) => {
              const state = await tx.doc(BoundaryDoc, root.id);
              if (
                (state.topicRevision ?? 0) !== afterRevision ||
                (state.topicHead ?? null) !== (committed?.topicHead ?? null)
              )
                return;
              await tx.appendEntry(TopicDeltaEntry, root.id, { model: [message(update.text)] });
              state.topicRevision = update.revision;
              state.topicHead = head;
              state.topicMissing = [...update.missing];
            }, context);
          }
        }
        for (let attempt = 0; attempt < 2; attempt += 1) {
          signal.throwIfAborted();
          // Read the committed head even on recovery of a request whose old cutoff predates
          // the reset. Tool rounds and emergency compactions remain ordinary active context.
          active = await root.context(context);
          const recoveredInput =
            resumed?.projectRecoverySingleInput && input !== undefined
              ? { continuation: resumed.submission, original: input }
              : undefined;
          const project = await prepareTaskAttribution({
            conversation: root,
            harness,
            storage: options.storage,
            signal,
            todos: options.todos,
            projectChat: options.projectChat,
            topicMemory: projectTopics !== undefined,
            recoveredInput,
            linkResponses: options.todoResponses !== undefined,
          });
          const requestedAt = now();
          await acknowledgeScheduledInputs(root, options.storage, requestedAt);
          const evidence = durableCacheEvidence(model.api);
          const originalMessages = active.messages.map((message) =>
            withoutDurableInputPresentation(message),
          );
          const messages = options.sharedTodoEvidence
            ? await withSharedTodoEvidence({
                root,
                harness,
                storage: options.storage,
                messages: originalMessages,
                recoveredInput,
                recall: options.sharedTodoEvidence,
                signal,
                fits: (candidate) => durableContextBreakdown(candidate).totalTokens < limit,
              }).catch((error) => {
                signal.throwIfAborted();
                options.onReport(error);
                return originalMessages;
              })
            : originalMessages;
          preparing = false;
          const source = options.models.streamSimple(
            model,
            { messages },
            {
              ...streamOptions,
              maxTokens: reserve,
              onPayload: async (payload, selected) => {
                const resolved = (await streamOptions?.onPayload?.(payload, selected)) ?? payload;
                evidence.payload(resolved);
                return resolved;
              },
              onProviderStreamEvent: async (event, selected) => {
                evidence.event(event);
                await streamOptions?.onProviderStreamEvent?.(event, selected);
              },
            },
          );
          let recover = false;
          for await (const event of source) {
            if (
              event.type === "error" &&
              event.error.stopReason === "error" &&
              isContextOverflow(event.error) &&
              input !== undefined
            ) {
              const boundary = await harness.snapshot(BoundaryDoc, root.id, context);
              if (boundary?.overflowInput !== input) {
                // Persist the bound before doing any recovery work. Reopen cannot
                // repeat an overflowing reset indefinitely. SDK threshold/overflow
                // compaction stays disabled: this boundary is the sole owner.
                await root.commit(async (tx) => {
                  (await tx.doc(BoundaryDoc, root.id)).overflowInput = input;
                }, context);
                await reset("overflow");
                recover = true;
                break;
              }
            }
            if (event.type === "done") {
              await root.commit(async (tx) => {
                const policy = await tx.doc(ContextPolicyDoc, root.id);
                policy.request = {
                  provider: model.provider,
                  modelId: model.id,
                  api: model.api,
                  requestedAt,
                  inputTokens: event.message.usage.input,
                  cacheReadTokens: event.message.usage.cacheRead,
                  cacheWriteTokens: event.message.usage.cacheWrite,
                  ...evidence.snapshot(),
                  completedAt: now(),
                };
                if (
                  policy.request.cacheWrite1hTokens === undefined &&
                  event.message.usage.cacheWrite1h !== undefined
                )
                  policy.request.cacheWrite1hTokens = event.message.usage.cacheWrite1h;
                const estimate = anthropicCacheEstimate(
                  policy.request,
                  policy.requestHead === (active.head?.id ?? null) ? previousRequest : undefined,
                );
                if (estimate) policy.request.anthropicEstimate = estimate;
                if (streamOptions?.cacheRetention)
                  policy.request.retention = streamOptions.cacheRetention;
                policy.requestHead = active.head?.id ?? null;
                policy.requestSystem = durableSystemFingerprint(active.messages);
              }, context);
            }
            stream.push(await project(event));
          }
          if (!recover) break;
        }
      })()
        .catch((error: unknown) => {
          const aborted = closing.signal.aborted || streamOptions?.signal?.aborted;
          // A failed/stopped preparation is not a new maintenance opportunity.
          // In particular its subsequently committed assistant error must not
          // immediately replay the same expensive work in the background.
          if (preparing) pendingCutoff = undefined;
          const failure = error instanceof MemorySummaryError ? error.reason : "preparation-failed";
          const blocked =
            error instanceof MemoryIndexSummaryError || error instanceof MemoryBlockedError;
          const tooLarge = error instanceof ContextTooLargeError;
          const projectPaused = error instanceof ProjectTurnPausedError;
          if (preparing && !aborted && !blocked && !tooLarge && !projectPaused)
            options.onReport(
              new Error(
                `Cake Chat context preparation paused: ${failure}; ${JSON.stringify(preparationWork?.metrics())}.`,
              ),
            );
          const message = {
            role: "assistant" as const,
            content: [],
            api: model.api,
            provider: model.provider,
            model: model.id,
            timestamp: Date.now(),
            stopReason: aborted ? ("aborted" as const) : ("error" as const),
            // Durable classifies retryable provider failures by message text. Never
            // forward preparation/provider diagnostics (e.g. timeout/429) into that
            // classifier: only a new explicit submission may resume preparation.
            errorMessage:
              projectPaused && !aborted
                ? projectChatPausedMessage
                : blocked && !aborted
                  ? cakeChatMemoryBlockedMessage
                  : tooLarge && !aborted
                    ? error.message
                    : preparing && !aborted
                      ? `Cake Chat context preparation failed (${failure}). Originals and committed memory progress are preserved. Submit again to continue; if the input cannot fit, shorten it or raise the Cake Chat context limit.`
                      : error instanceof Error
                        ? error.message
                        : String(error),
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
          };
          stream.push({ type: "error", reason: aborted ? "aborted" : "error", error: message });
        })
        .finally(() => {
          foreground -= 1;
          maintain();
        });
      return stream;
    },
  });
  // The SDK's single flag gates both threshold and overflow compaction. Cake's
  // provider boundary owns both limit resets and emergency recovery instead.
  // Preserve live settings getters without allowing a competing SDK owner.
  const settings: HarnessSettings = options.settings ?? { contextRetentionMs: 0 };
  const harnessSettings = new Proxy(settings, {
    get(target, key, receiver) {
      if (key === "compaction") return { ...target.compaction, enabled: false };
      // Cake projects live edits from commit notifications. Keep those edits
      // published immediately instead of delaying them until the next storage flush.
      if (key === "progress") return { ...target.progress, persistWithinMs: 0 };
      return Reflect.get(target, key, receiver);
    },
  });
  const harness = await Harness.open(
    options.storage,
    {
      models,
      registry: options.registry,
      settings: harnessSettings,
      ...(options.env ? { env: options.env } : null),
      onReport: ({ error }) => options.onReport(error),
    },
    BACKGROUND_CONTEXT,
  );
  try {
    root = await harness.root(
      BACKGROUND_CONTEXT,
      options.agent ? { agent: options.agent } : undefined,
    );
    if (memoryOptions) {
      memory = createDurableChatMemory(harness, root, options.storage, {
        ...memoryOptions,
        onConsolidating: () => {
          if (activity) {
            activity = "consolidating";
            options.onChanged("context");
          }
        },
        onProgress: (progress) => {
          memoryProgress = progress;
          options.onChanged("context");
        },
        now,
        // Provider text never enters reports (it may hold private bodies or retry wording).
        onExcerpt: ({ id, n, fromEntryId, throughEntryId, reason, attempts, model }) =>
          options.onReport(
            new Error(
              `Cake Chat memory degraded: ${JSON.stringify({
                id,
                n,
                fromEntryId,
                throughEntryId,
                category: reason,
                attempts,
                model,
              })}. Originals remain retrievable; memory_repair can retry this range explicitly.`,
            ),
          ),
      });
      heal = createDurableMemoryHeal({
        harness,
        root,
        memory,
        closing: closing.signal,
        now,
        onChanged: () => options.onChanged("context"),
        onReport: options.onReport,
        // Attaching rebuilt nodes rewrites the tree state: serialize it with indexing.
        exclusive: (run) => {
          const result = worker.then(run);
          worker = result.then(
            () => undefined,
            () => undefined,
          );
          return result;
        },
        idle: async () =>
          !closing.signal.aborted &&
          foreground === 0 &&
          maintenance === undefined &&
          !compacting &&
          !(await harness.snapshot(LiveDoc, root.id, BACKGROUND_CONTEXT))?.run &&
          !(await readBlocker(closing.signal)),
      });
      await memory.initializeToolPolicy(closing.signal);
    }
    if (
      projectTopics &&
      !(await harness.snapshot(ProjectTurnRecoveryDoc, root.id, BACKGROUND_CONTEXT))?.imported
    ) {
      // Import the one interrupted input, not the old error, summary DAG or retry policy.
      const legacy = projectTopics.existing
        ? (await harness.snapshot(BlockerDoc, root.id, BACKGROUND_CONTEXT))?.blocked?.resume
        : undefined;
      await root.commit(async (tx) => {
        const recovery = await tx.doc(ProjectTurnRecoveryDoc, root.id);
        recovery.imported = true;
        if (!legacy) return;
        const live = await tx.doc(LiveDoc, root.id);
        const boundary = await tx.doc(BoundaryDoc, root.id);
        const run = live.run ?? live.runFailure;
        const runInputId = run?.inputs.find(
          (id) =>
            id === legacy.input ||
            (boundary.resumed?.input === legacy.input && id === boundary.resumed.submission),
        );
        if (runInputId === undefined) return;
        const pending = { taskId: legacy.task, inputId: legacy.input, runInputId };
        if (blockedProjectTurn(live, pending) && (await retryableProjectInput(tx, root, pending))) {
          await holdDurableWaitingInputs(tx, root.id, false);
          recovery.pending = pending;
        }
      }, BACKGROUND_CONTEXT);
    }
    await root.commit(async (tx) => {
      await tx.doc(ChatMetadataDoc, root.id);
      if (projectTopics && !projectTopics.existing)
        (await tx.doc(BoundaryDoc, root.id)).topicCutover = true;
    }, BACKGROUND_CONTEXT);
    const advance = (publication: CommitPublication) => {
      if (closing.signal.aborted) return;
      let visible = false;
      let memoryStatusChanged = false;
      let originals = 0;
      let contextChanged = false;
      let liveChanged = false;
      let generationOnly = true;
      for (const change of publication.changes) {
        // Side-chat forks commit through this Harness too; only Cake Chat's own
        // changes count toward its metadata, memory index and snapshots.
        if (changeConversation(change) !== root.id) continue;
        // Only commits confined to the existing generation message can skip
        // history, model, tool slots, inbox and usage projection.
        generationOnly &&=
          change.type === "document" &&
          change.kind === "change" &&
          change.record.kind === "pi.live" &&
          change.ops.length > 0 &&
          change.ops.every(
            (op) => op[0] !== "r" && op[1][0] === "generation" && op[1][1] === "message",
          );
        if (
          change.type === "entry" &&
          (change.value.model !== undefined ||
            change.value.head !== undefined ||
            change.value.edits !== undefined)
        )
          contextChanged = true;
        if (
          change.type === "entry" &&
          (isAntigravityOriginal(change.value) ||
            ["pi.user", "pi.assistant", "pi.tool-result", DURABLE_SIDE_CHAT_IMPORT].includes(
              change.value.kind,
            ))
        ) {
          const imported = durableSideChatImport(change.value);
          originals += imported?.messages.length ?? 1;
          if (memory && (imported || AntigravityReplyEntry.is(change.value)))
            pendingCutoff = change.value.id;
          for (const message of change.value.model ?? [])
            if (message.role === "toolResult") reportSlowCakeToolExecution("durable", message);
          if (
            memory &&
            change.value.kind === "pi.assistant" &&
            change.value.model?.some(
              (message) =>
                message.role === "assistant" &&
                message.stopReason !== "error" &&
                message.stopReason !== "aborted" &&
                message.stopReason !== "toolUse",
            )
          )
            pendingCutoff = change.value.id;
        }
        if (change.type === "document" && change.record.kind === "pi.live") liveChanged = true;
        if (change.type === "entry" && isDurableTranscriptEntry(change.value)) visible = true;
        if (
          memory &&
          change.type === "document" &&
          change.record.kind === memoryBlockerDocumentKind
        )
          memoryStatusChanged = true;
        if (
          projectTopics &&
          change.type === "document" &&
          change.record.kind === projectTurnRecoveryDocumentKind
        )
          memoryStatusChanged = true;
        if (
          change.type === "document" &&
          [
            "pi.live",
            "pi.inbox",
            "pi.agent",
            "pi.usage",
            "cake.task-attribution",
            "cake.user-message-presentation",
            "cake.held-queue",
          ].includes(change.record.kind)
        )
          visible = true;
      }
      if (contextChanged) contextRevision += 1;
      if (contextChanged || originals > 0)
        queueMicrotask(() => {
          if (!closing.signal.aborted)
            void (async () => {
              // Read the SDK-owned active head, not the lifetime originals. This
              // never prepares a request, expands memory, or wakes the coordinator.
              const active = await root.context(BACKGROUND_CONTEXT);
              const contextMetadata = durableContextMetadata(active);
              await root.commit(async (tx) => {
                const metadata = await tx.doc(ChatMetadataDoc, root.id);
                metadata.messageCount += originals;
                if (originals > 0) metadata.modifiedAt = new Date().toISOString();
                metadata.contextMetadata = {
                  ...(metadata.contextMetadata?.lastModelActivityAt
                    ? { lastModelActivityAt: metadata.contextMetadata.lastModelActivityAt }
                    : null),
                  ...contextMetadata,
                };
              }, BACKGROUND_CONTEXT);
            })().catch(options.onReport);
        });
      // Invalidate the publication base at adoption, before an in-flight
      // projection can observe a newer commit. The runtime schedules the read.
      if (visible) options.onChanged(generationOnly ? "generation" : undefined);
      else if (contextChanged || memoryStatusChanged) options.onChanged("context");
      if (memory && (originals > 0 || liveChanged)) queueMicrotask(maintain);
    };
    const commits = harness.observeCommits({ advance, end() {} });
    const todoResponses = options.todoResponses
      ? observeTodoResponses({ ...options, ...options.todoResponses, root, harness })
      : undefined;
    if (memory) {
      // Reopen resumes the same persisted cursor, never replays indexed originals.
      pendingCutoff = (await root.entries({}, 1, undefined, BACKGROUND_CONTEXT)).items[0]?.id;
      // A known summary failure is retried by the next turn's maintenance, not on boot.
      if (!(await harness.snapshot(BlockerDoc, root.id, BACKGROUND_CONTEXT))?.notice)
        queueMicrotask(maintain);
    }
    /** Clear the pause and continue the turn it interrupted. After a retry the turn
     * redoes its reset from the now-built summaries; after a trim the new head
     * already fits, so the same input continues without another reset. */
    const releasePause = async (tx: Tx, blocked: PersistedBlocker, redoReset: boolean) => {
      const live = await tx.doc(LiveDoc, root.id);
      const state = await tx.doc(BlockerDoc, root.id);
      if (live.run) throw new Error("Chat changed while recovering memory.");
      const pending = blocked.resume;
      let continued = false;
      // A subsequent Stop is not an instruction to restart that turn.
      if (
        pending &&
        live.runFailure?.taskId === pending.task &&
        ["model_error", "interrupted", "restart_limit"].includes(live.runFailure.reason)
      ) {
        const boundary = await tx.doc(BoundaryDoc, root.id);
        const submission = await root.admit(tx, { type: "continue" });
        boundary.resumed = { input: pending.input, submission };
        if (redoReset && pending.reset !== undefined) boundary.resumed.reset = pending.reset;
        if (!redoReset) boundary.input = pending.input;
        continued = true;
      }
      delete state.blocked;
      return continued;
    };
    const configuredLimit = () =>
      options.contextLimitTokens?.() ?? DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS;
    const trimPlan = async (
      model: { contextWindow: number; maxTokens?: number },
      blocked: PersistedBlocker,
    ) => {
      const active = await root.context(BACKGROUND_CONTEXT);
      const { limit } = durableAdmission(model, configuredLimit());
      const totalTokens = durableContextBreakdown(active.messages).totalTokens;
      const plan = planContextTrim(active, limit, {
        // The interrupted turn resumes and must answer its user input.
        endWithUser: blocked.resume !== undefined,
        beforeTokens: totalTokens,
        now: now(),
      });
      return { plan, limit, totalTokens, head: active.head };
    };
    return {
      harness,
      root,
      get memory() {
        return summaryMemory();
      },
      signal: closing.signal,
      isCompacting: () => compacting,
      storage: options.storage,
      index,
      repairMemory,
      memoryBlocker,
      memoryNotice,
      assertMemoryReady,
      queueBlockerDocumentKind: projectTopics
        ? projectTurnRecoveryDocumentKind
        : memoryBlockerDocumentKind,
      async queueBlocker(tx: Tx) {
        if (projectTopics)
          return (await projectTurnBlockingQueue(tx, root)) ? projectChatPausedMessage : undefined;
        if (await memoryBlocker(tx)) return cakeChatMemoryBlockedMessage;
      },
      async projectPausedTurn(tx: Tx) {
        if (!projectTopics) return undefined;
        const pending = (await tx.doc(ProjectTurnRecoveryDoc, root.id)).pending;
        const paused = pending && pausedProjectTurn(await tx.doc(LiveDoc, root.id), pending);
        return paused ? { taskId: paused.taskId } : undefined;
      },
      /** Only an explicit choice may admit a continuation. Move input receipts out
       * of the SDK inbox first: a native continue otherwise places them in that run. */
      async resolveProjectRecovery(
        request: ProjectChatRecoveryRequest,
        assertCurrent?: () => void,
      ) {
        if (!projectTopics) throw new Error("Recovery is only available in Project Chat.");
        await root.commit(async (tx) => {
          assertCurrent?.();
          const state = await tx.doc(ProjectTurnRecoveryDoc, root.id);
          const live = await tx.doc(LiveDoc, root.id);
          const pending = pausedProjectTurn(live, state.pending);
          if (
            !pending ||
            pending.taskId !== request.taskId ||
            !(await retryableProjectInput(tx, root, pending))
          )
            throw new Error("That paused turn is no longer available.");
          await holdDurableWaitingInputs(tx, root.id, request.action === "stop");
          assertCurrent?.();
          if (request.action === "stop") {
            delete state.pending;
            return;
          }
          const boundary = await tx.doc(BoundaryDoc, root.id);
          // Attribute a reply to the original only when this run definitely had one
          // input. A legacy continuation or mixed steering run does not prove that.
          const singleInput =
            live.runFailure?.inputs.length === 1 &&
            (pending.runInputId === pending.inputId ||
              (boundary.resumed?.submission === pending.runInputId &&
                boundary.resumed.projectRecoverySingleInput));
          const submission = await root.admit(tx, { type: "continue" });
          const taskId = live.run?.taskId;
          if (taskId === undefined) throw new Error("Could not continue the paused turn.");
          state.pending = { taskId, inputId: pending.inputId, runInputId: submission };
          boundary.resumed = {
            input: pending.inputId,
            submission,
            reset: "limit",
            projectRecovery: true,
            ...(singleInput ? { projectRecoverySingleInput: true } : null),
          };
        }, BACKGROUND_CONTEXT);
        if (request.action === "continue") harness.resume();
      },
      async protectProjectRecoveryOnStop() {
        if (!projectTopics) return;
        await root.commit(async (tx) => {
          const state = await tx.doc(ProjectTurnRecoveryDoc, root.id);
          const live = await tx.doc(LiveDoc, root.id);
          const resumed = (await tx.doc(BoundaryDoc, root.id)).resumed;
          if (
            blockedProjectTurn(live, state.pending) ||
            (resumed?.projectRecovery && live.run?.inputs.some((id) => id === resumed.submission))
          ) {
            await holdDurableWaitingInputs(tx, root.id, true);
            if (!live.run) delete state.pending;
          }
        }, BACKGROUND_CONTEXT);
      },
      /** "Fix all": preview, start or cancel rebuilding Cake-caused summary failures. */
      async memoryHeal(request: CakeChatMemoryHealRequest) {
        if (!heal) throw unavailable();
        return heal.request(request);
      },
      /** Recovery uses the persisted work window and the live settings port. The
       * SDK continuation reuses the committed input, never copy-submits text. */
      async retryMemory() {
        if (!memory) throw unavailable();
        if (compacting) throw new Error("Memory preparation is already running for this chat.");
        compacting = true;
        foreground += 1;
        maintenanceAbort?.abort();
        heal?.pause();
        const signal = closing.signal;
        const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
        try {
          await maintenance;
          if ((await harness.snapshot(LiveDoc, root.id, context))?.run)
            throw new Error("Wait for this chat to finish before retrying memory.");
          const blocked = await readBlocker(signal);
          if (!blocked) return;
          activity = "summarizing";
          options.onChanged("context");
          // SAFETY: cutoff is a persisted SDK EntryId, not a user-supplied coordinate.
          const cutoff = blocked.cutoff as EntryId | undefined;
          try {
            await index(signal, cutoff, blocked.budget, { retry: blocked });
          } catch (error) {
            // The authoritative blocker now shows the latest attempt's safe outcome.
            if (error instanceof MemoryIndexSummaryError) return;
            throw error;
          }
          const resumed = await root.commit((tx) => releasePause(tx, blocked, true), context);
          if (resumed) harness.resume();
        } finally {
          compacting = false;
          foreground -= 1;
          activity = undefined;
          options.onChanged("context");
          maintain();
        }
      },
      /** Live pause projection: whether tool pruning alone, pruning plus dropping the
       * oldest dialogue, or nothing Cake can trim makes the next turn fit. */
      async memoryPause(model?: {
        contextWindow: number;
        maxTokens?: number;
      }): Promise<CakeChatMemoryPause | undefined> {
        const blocked = await readBlocker(closing.signal);
        if (!blocked) return undefined;
        const failure = { ...blocked.failure };
        if (!model) return { failure };
        const { plan, limit, totalTokens } = await trimPlan(model, blocked);
        const recovery =
          plan.kind === "prune" || plan.kind === "prune-drop"
            ? { kind: plan.kind, afterTokens: plan.afterTokens }
            : plan;
        return { failure, fit: { totalTokens, limitTokens: limit, recovery } };
      },
      /** Deterministic limit-time recovery without a model call: strip tool traffic
       * (and, if asked, the oldest dialogue) from the active head only. Originals,
       * the memory index and Zoom stay intact, and a transcript marker records it. */
      async trimContext(
        model: { contextWindow: number; maxTokens?: number },
        request: { dropOldest: boolean },
      ) {
        if (!memory) throw unavailable();
        if (compacting) throw new Error("Memory preparation is already running for this chat.");
        compacting = true;
        foreground += 1;
        maintenanceAbort?.abort();
        heal?.pause();
        const context = withAbortSignal(closing.signal, BACKGROUND_CONTEXT);
        try {
          await maintenance;
          if ((await harness.snapshot(LiveDoc, root.id, context))?.run)
            throw new Error("Wait for this chat to finish before trimming its context.");
          const blocked = await readBlocker(closing.signal);
          if (!blocked)
            throw new Error(
              "Trimming is only needed while the chat is paused at its context limit.",
            );
          const revision = contextRevision;
          const { plan, limit, head } = await trimPlan(model, blocked);
          if (plan.kind === "system-too-large")
            throw new Error(systemTooLargeMessage(plan.systemTokens, limit));
          if (plan.kind === "message-too-large")
            throw new Error(messageTooLargeMessage(plan.messageTokens, limit));
          if (plan.kind === "prune-drop" && !request.dropOldest)
            throw new Error(
              "Pruning tools alone no longer fits the context limit. Use Tool prune + drop oldest messages.",
            );
          const resumed = await root.commit(async (tx) => {
            if (revision !== contextRevision || (await tx.doc(LiveDoc, root.id)).run)
              throw new Error("Chat changed while trimming. Try again.");
            // The SDK reads tables only before the first table write: continue first.
            const continued = await releasePause(tx, blocked, false);
            delete (await tx.doc(ContextPolicyDoc, root.id)).request;
            const carried = carriedMemoryHeadData(head, plan.messages);
            if (carried) {
              await tx.appendEntry(MemoryHeadEntry, root.id, {
                head: "self",
                model: plan.messages,
                data: carried,
              });
            } else {
              await tx.appendEntry(ResetEntry, root.id, { head: "self", model: plan.messages });
            }
            if (plan.messages[0]?.role === "system") await markSystemCarried(tx, root.id);
            await tx.appendEntry(ContextTrimEntry, root.id, { data: plan.trim });
            return continued;
          }, context);
          if (resumed) harness.resume();
        } finally {
          compacting = false;
          foreground -= 1;
          options.onChanged();
          maintain();
        }
      },
      /** Explicit OptMem handoff, independent of cache freshness and automatic thresholds.
       * Only an idle root can be replaced; SDK originals and the Zoom index stay intact. */
      async compact(model: { contextWindow: number; maxTokens?: number }) {
        if (compacting) throw new Error("Compaction is already running for this chat.");
        compacting = true;
        foreground += 1;
        maintenanceAbort?.abort();
        heal?.pause();
        const signal = closing.signal;
        const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
        try {
          await maintenance;
          if ((await harness.snapshot(LiveDoc, root.id, context))?.run)
            throw new Error("Wait for this chat to finish before compacting.");
          if (await readBlocker(signal)) throw new Error(cakeChatMemoryBlockedMessage);
          if (
            projectTopics &&
            (await root.commit((tx) => projectTurnBlockingQueue(tx, root), context))
          )
            throw new Error(projectChatPausedMessage);
          const revision = contextRevision;
          const active = await root.context(context);
          const before = durableContextBreakdown(active.messages);
          const system = getCurrentSystemMessage(active.messages);
          const base = system ? [system] : [];
          const { limit } = durableAdmission(
            model,
            options.contextLimitTokens?.() ?? DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS,
          );
          const remaining = limit - durableContextBreakdown(base).totalTokens;
          if (remaining < 128)
            throw new Error("Instructions cannot fit the Cake Chat context limit.");
          const plan = async () => {
            if (projectTopics) {
              if (!active.messages.some((message) => message.role !== "system"))
                throw new Error("No dialogue to reset yet.");
              const boundary = await harness.snapshot(BoundaryDoc, root.id, context);
              return projectHead(active, boundary, system, [], limit, context, signal, {});
            }
            activity = "summarizing";
            options.onChanged("context");
            const view = await index(
              signal,
              undefined,
              Math.min(summaryBudget(), Math.floor(((remaining - 64) * 3.5) / 2)),
            );
            if (!view.complete) throw new Error("Memory preparation did not complete.");
            if (view.sourceCount === 0) throw new Error("No dialogue to compact yet.");
            return {
              messages: headMessages(system, [], { summary: view.text }),
              memoryRanges: view.memoryRanges,
            };
          };
          const next = await plan();
          const after = durableContextBreakdown(next.messages).totalTokens;
          // Before the first upgraded request, the committed system can still be the
          // old one. Budget for it, but let Durable supply fresh instructions/tools.
          const messages =
            "cutover" in next && next.cutover && system ? next.messages.slice(1) : next.messages;
          if (after >= limit)
            throw new Error(
              projectTopics
                ? "Reset context cannot fit the Cake Chat context limit."
                : "Summarized context cannot fit the Cake Chat context limit.",
            );
          await root.commit(async (tx) => {
            if (revision !== contextRevision || (await tx.doc(LiveDoc, root.id)).run)
              throw new Error("Chat changed while compacting. Try again when it is idle.");
            await writeContextHead(
              tx,
              messages,
              {
                beforeTokens: before.totalTokens,
                afterTokens: after,
                reason: "manual",
                completedAt: now(),
              },
              next,
            );
          }, context);
        } catch (error) {
          if (error instanceof MemoryBlockedError) throw new Error(cakeChatMemoryBlockedMessage);
          // A manual compaction with headroom never pauses the chat.
          if (error instanceof MemoryIndexSummaryError)
            throw new Error(
              `Memory summarization failed (${error.reason}). Nothing changed: the chat keeps its current context.`,
            );
          throw error;
        } finally {
          compacting = false;
          foreground -= 1;
          activity = undefined;
          options.onChanged("context");
          maintain();
        }
      },
      async contextStatus(model: {
        provider: string;
        id: string;
        contextWindow: number;
        maxTokens?: number;
      }): Promise<CakeChatContextStatus> {
        const active = await root.context(BACKGROUND_CONTEXT);
        const boundary = await harness.snapshot(BoundaryDoc, root.id, BACKGROUND_CONTEXT);
        const policy = await Schema.decodeUnknownPromise(ContextPolicy)(
          (await harness.snapshot(ContextPolicyDoc, root.id, BACKGROUND_CONTEXT)) ?? {
            requestHead: null,
          },
        );
        const handoff =
          active.head?.id === boundary?.marker
            ? active.head?.model?.find((message) => message.role === "user")
            : undefined;
        const configuredLimitTokens =
          options.contextLimitTokens?.() ?? DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS;
        const cache =
          policy?.requestHead === (active.head?.id ?? null) &&
          policy.requestSystem === durableSystemFingerprint(active.messages) &&
          policy?.request?.provider === model.provider &&
          policy.request.modelId === model.id
            ? policy.request
            : undefined;
        const status: CakeChatContextStatus = {
          ...durableContextBreakdown(active.messages, handoff),
          limitTokens: durableAdmission(model, configuredLimitTokens).limit,
          configuredLimitTokens,
          modelLimitTokens: model.contextWindow,
        };
        if (cache) Object.assign(status, { cache });
        if (activity) Object.assign(status, { activity });
        if (memoryProgress) Object.assign(status, { memoryProgress });
        if (policy?.lastSummary && (!projectTopics || boundary?.topicCutover))
          Object.assign(status, { lastSummary: policy.lastSummary });
        const healing = heal?.progress();
        if (healing && healing.state !== "idle") Object.assign(status, { memoryHeal: healing });
        return status;
      },
      /** Read-only summary health for the Context dialog; never waits on or starts a pass. */
      async memoryStatus(signal: AbortSignal): Promise<CakeChatMemoryStatus> {
        const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
        const health = await summaryMemory().status(signal);
        const paused = (await readBlocker(signal)) !== undefined;
        const live = { paused, running: memoryProgress !== undefined };
        const withRetry = <T extends { state: MemoryNodeStatus["state"] | "uncovered" }>(
          value: T & Pick<MemoryNodeStatus, "reason" | "retry">,
        ) => {
          if (value.retry) return value;
          const retry = memoryRetry(value.state, value.reason, live);
          return retry === undefined ? value : { ...value, retry };
        };
        const active = await root.context(context);
        const boundary = await harness.snapshot(BoundaryDoc, root.id, context);
        const handoff =
          active.head?.id === boundary?.marker
            ? active.head?.model?.find((message) => message.role === "user")
            : undefined;
        const head: Record<string, MemoryNodeStatus> = {};
        const text = typeof handoff?.content === "string" ? handoff.content : "";
        for (const match of text.matchAll(/^(\d+)\+(\d+)\|/gm)) {
          const found = health.statusOf(Number(match[1]), Number(match[2]));
          if (found) head[`${match[1]}+${match[2]}`] = withRetry(found);
        }
        const runs = [
          ...health.runs.map(withRetry),
          ...(health.uncovered.count > 0
            ? [
                withRetry({
                  state: "uncovered" as const,
                  nodes: 0,
                  originals: health.uncovered.count,
                  ...(health.uncovered.fromEntryId === undefined
                    ? null
                    : {
                        fromEntryId: health.uncovered.fromEntryId,
                        throughEntryId: health.uncovered.throughEntryId!,
                      }),
                }),
              ]
            : []),
        ];
        return {
          originals: {
            ...health.originals,
            uncovered: health.uncovered.count,
            ...(health.uncovered.capped ? { uncoveredCapped: true } : null),
          },
          nodes: health.nodes,
          failures: health.failures,
          runs: runs.slice(0, MEMORY_STATUS_RUNS),
          omittedRuns: Math.max(0, runs.length - MEMORY_STATUS_RUNS),
          head,
          paused,
          checkedAt: now(),
        };
      },
      async contextInspection(cwd: string) {
        const context = await root.context(BACKGROUND_CONTEXT);
        const boundary = await harness.snapshot(BoundaryDoc, root.id, BACKGROUND_CONTEXT);
        // Only Cake's committed memory reset supplies range handles. User-authored
        // lookalike markup (including copied clocks) is still an original message.
        const handoff =
          context.head?.id === boundary?.marker
            ? context.head?.model?.find((message) => message.role === "user")
            : undefined;
        return durableContextInspection(
          context.messages,
          cwd,
          handoff,
          projectTopics !== undefined,
        );
      },
      async close() {
        commits.detach();
        await todoResponses?.close();
        // Mark the Harness closing first: a cancelled preparation must preserve
        // its request checkpoint, not settle it as an ordinary model error.
        const resource = options.shutdownResource;
        const closed = shutdownDiagnostics.promise("durable.harness.close", resource, () =>
          harness.close(BACKGROUND_CONTEXT),
        );
        closing.abort();
        if (memory) {
          await shutdownDiagnostics.promise("durable.memory.heal", resource, () => heal?.close());
          await shutdownDiagnostics.promise(
            "durable.memory.maintenance",
            resource,
            () => maintenance,
          );
          await shutdownDiagnostics.promise("durable.memory.worker", resource, () => worker);
        }
        await closed;
      },
    };
  } catch (error) {
    closing.abort();
    await harness.close(BACKGROUND_CONTEXT);
    throw error;
  }
}
