import { DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS } from "../../contracts/cake-chats/cake-chat-preferences";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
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
import { observeUnlabelledTopics, type LabelTopic } from "./durable-topic-labels";
import { observeTodoResponses, type AttachTodoResponse } from "./durable-todo-responses";
import { durableInputPresentation } from "./durable-input-presentation";
import type { ProjectTodo } from "../../contracts/projects/project-todos";
import { durableContextMetadata } from "./durable-context-metadata";
import { withoutDurableInputPresentation } from "./durable-input-presentation";
import { contextTooLargeMessage } from "../../contracts/cake-chats/context-policy";
import { durableModelFacade } from "./durable-model-facade";
import { acknowledgeScheduledInputs } from "./durable-scheduled-inputs";
import { reportSlowCakeToolExecution } from "../agent/runtime/cake-tool-timing";
import { durableContextInspection } from "./durable-context-inspection";
import { estimateMessageTokens } from "@earendil-works/pi-durable-ai/utils/estimate";
import {
  cakeChatSummaryReason,
  type CakeChatContextStatus,
} from "../../contracts/cake-chats/context-policy";
import {
  ContextPolicy,
  ContextPolicyDoc,
  durableContextBreakdown,
  durableSystemFingerprint,
  withoutMeasuredUsage,
} from "./durable-context-policy";

import { isAntigravityOriginal } from "./durable-antigravity-entries";
import type {
  createDurableProjectTopics,
  ProjectTopicHandoffInput,
} from "./durable-project-topics";
import { withoutInheritedTopicRecall } from "./durable-topic-recall-record";
import {
  fitLegacyProjectLeads,
  readLegacyProjectLeads,
  legacySummaryHead,
  readLegacyPausedTurn,
} from "./durable-project-memory-cutover";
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

class ProjectTurnPausedError extends Schema.TaggedError<ProjectTurnPausedError>()(
  "ProjectTurnPausedError",
  {},
) {}

/** Nothing Cake can summarize or trim makes room: the user must act. Safe to show verbatim. */
class ContextTooLargeError extends Schema.TaggedError<ContextTooLargeError>()(
  "ContextTooLargeError",
  { message: Schema.String },
) {}

const RequiredReset = Schema.Literals(["limit", "overflow"]);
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
const ProjectTopicResetEntry = defineEntry<{ projectTopicHandoff: true }>(ResetEntry.kind);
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

/** Text size alone. Unlike the context estimate, it never reads a reply's recorded usage. */
const textTokens = (messages: readonly Message[]) =>
  messages.reduce(
    (sum, message) => sum + estimateMessageTokens(withoutDurableInputPresentation(message)),
    0,
  );

const toolCallCount = (entry: EntryRecord) =>
  (entry.model ?? []).reduce(
    (count, message) =>
      count +
      (message.role === "assistant"
        ? message.content.filter((block) => block.type === "toolCall").length
        : 0),
    0,
  );

/** The model would otherwise see its request with no trace of the work it already did. */
const omittedToolCallsNote = (count: number) =>
  `<compacted-reply>Context compacted mid-reply. ${count} earlier tool ${count === 1 ? "call" : "calls"} in this reply already ran and ${count === 1 ? "is" : "are"} not shown. Do not repeat; find calls and results with archive_search. Continue the reply.</compacted-reply>`;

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
export async function openDurableChatEngine(options: {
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
  /** Called only for a message whose finished reply left out a usable label. */
  labelTopic?: LabelTopic;
  topics: Pick<ReturnType<typeof createDurableProjectTopics>, "handoff"> & {
    existing: boolean;
    /** The coordinator binds this resolver alongside its topic tools. */
    materialize?: ReturnType<typeof createDurableProjectTopics>["materialize"];
  };
}) {
  const { topics } = options;
  const closing = new AbortController();
  let root: Conversation;
  let contextRevision = 0;
  let compacting = false;
  const writeContextHead = async (
    tx: Tx,
    messages: Message[],
    summary: NonNullable<CakeChatContextStatus["lastSummary"]>,
    {
      input,
      topicCoverage,
      cutover,
    }: {
      input?: number;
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
    const reset = await tx.appendEntry(ProjectTopicResetEntry, root.id, {
      head: "self",
      model: messages,
      data: { projectTopicHandoff: true },
    });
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
      return await topics.handoff(root, input, signal);
    } catch {
      signal.throwIfAborted();
      options.onReport(new Error("Topic context unavailable; use the original archive."));
      return undefined;
    }
  };
  const topicWire = (active: Awaited<ReturnType<Conversation["context"]>>, signal: AbortSignal) => {
    if (!topics.materialize) return active.messages;
    const handoffs = new Set<Message>();
    for (const [i, entry] of active.entries.entries()) {
      if (
        TopicDeltaEntry.is(entry) ||
        (ProjectTopicResetEntry.is(entry) && entry.data?.projectTopicHandoff === true)
      ) {
        // Only the synthetic first user message, never a user message carried in a reset tail.
        const first = entry.model?.find((message) => message.role === "user");
        if (first && active.contributions[i]?.includes(first)) handoffs.add(first);
      }
    }
    return topics.materialize(root, active.messages, signal, handoffs);
  };
  const headMessages = (
    system: Message | undefined,
    tail: readonly Message[],
    { topicText, legacy, omitted }: { topicText?: string; legacy?: string; omitted?: string },
  ): Message[] => {
    const timestamp = now();
    const clock = `<current-time>Backend clock (UTC): ${new Date(timestamp).toISOString()}</current-time>`;
    return [
      ...(system ? [system] : []),
      {
        role: "user",
        content: [clock, legacy, topicText, omitted].filter(Boolean).join("\n\n"),
        timestamp,
      },
      ...tail,
    ];
  };
  const topicHead = async (
    active: Awaited<ReturnType<Conversation["context"]>>,
    boundary: Readonly<Boundary> | undefined,
    system: Message | undefined,
    tail: readonly Message[],
    limit: number,
    context: ReturnType<typeof withAbortSignal>,
    signal: AbortSignal,
    input: ProjectTopicHandoffInput,
    wireTail = tail,
    omitted?: string,
  ) => {
    const topics = await topicHandoff(input, signal);
    const fits = (messages: Message[]) => durableContextBreakdown(messages).totalTokens < limit;
    const topicCoverage = topics?.((topicText) =>
      fits(headMessages(system, wireTail, { topicText, omitted })),
    );
    const topicText = topicCoverage?.text;
    const wireText = topicCoverage?.providerText ?? topicText;
    const cutover = boundary?.topicCutover !== true;
    let legacy: string | undefined;
    if (cutover) {
      // Only a Cake-authored head is a summary source; user-authored lookalikes are originals.
      const head =
        active.head?.id === boundary?.marker || legacySummaryHead(active.head)
          ? active.head
          : undefined;
      try {
        const leads = await readLegacyProjectLeads(harness, root, options.storage, head, context);
        legacy = fitLegacyProjectLeads(leads, (legacy) =>
          fits(headMessages(system, wireTail, { topicText: wireText, legacy, omitted })),
        );
      } catch {
        signal.throwIfAborted();
        options.onReport(
          new Error(
            "Legacy recall was unavailable during cutover; the original archive remains available.",
          ),
        );
      }
    }
    return {
      messages: headMessages(system, tail, { topicText, legacy, omitted }),
      afterTokens: durableContextBreakdown(
        headMessages(system, wireTail, { topicText: wireText, legacy, omitted }),
      ).totalTokens,
      topicCoverage,
      cutover,
    };
  };
  const models = durableModelFacade(options.models, {
    streamSimple(model, request, streamOptions) {
      const stream = createAssistantMessageEventStream();
      let preparing = true;
      void (async () => {
        const signal = streamOptions?.signal
          ? AbortSignal.any([closing.signal, streamOptions.signal])
          : closing.signal;
        const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
        // Side-chat forks share this Harness. Durable gives every fork a fresh provider
        // identity, so a request under another identity is a fork's. It uses the
        // context Durable prepared without expanding the root's topic references.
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
              messages: request.messages.map((message) =>
                withoutDurableInputPresentation(withoutInheritedTopicRecall(message)),
              ),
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
          live &&
          !resumed?.projectRecovery &&
          blockedProjectTurn(
            live,
            (await harness.snapshot(ProjectTurnRecoveryDoc, root.id, context))?.pending,
          )
        )
          throw new ProjectTurnPausedError();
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
        const before = durableContextBreakdown(await topicWire(active, signal));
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
          signal.throwIfAborted();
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
          const system = getCurrentSystemMessage(active.messages);
          const systemMessages = system ? [system] : [];
          const activeWire = await topicWire(active, signal);
          const resetBefore = durableContextBreakdown(activeWire).totalTokens;
          // A head newer than this input was already compacted for this reply. The provider
          // has measured what that kept, so trust its count over the text estimate: when it
          // is still over the limit, compacting every round would free nothing.
          const compacted = active.head !== undefined && active.head.id > submission.entry;
          const density = compacted
            ? Math.max(1, resetBefore / Math.max(1, textTokens(activeWire)))
            : 1;
          const room = Math.floor(limit / density);
          const fitLimit = reason === "overflow" ? Math.min(room, resetBefore) : room;
          // Keep this reply's tool rounds whole and in order, dropping the oldest only until
          // the rest leaves half the room to continue. User inputs and the latest round,
          // which the model has not read yet, always stay.
          // Budget whole rounds using expanded text, while keeping the underlying
          // body-free records for the durable reset below.
          const originals = entries.flatMap((entry) => entry.model ?? []);
          const expanded = (await topics.materialize?.(root, originals, signal)) ?? originals;
          const wireByOriginal = new Map(
            originals.map((message, i) => [message, expanded[i] ?? message]),
          );
          const wireEntry = (entry: EntryRecord) =>
            (entry.model ?? []).map((message) => wireByOriginal.get(message) ?? message);
          const sizes = entries.map((entry) => textTokens(wireEntry(entry)));
          let size = sizes.reduce((sum, tokens) => sum + tokens, textTokens(systemMessages));
          let start = 0;
          if (!readyOnly)
            for (const [index, entry] of entries.entries()) {
              if (size <= fitLimit / 2) break;
              if (toolCallCount(entry) === 0) continue;
              for (; start < index; start += 1)
                if (entries[start]?.kind !== "pi.user") size -= sizes[start] ?? 0;
            }
          const tail = [
            ...entries.slice(0, start).filter((entry) => entry.kind === "pi.user"),
            ...entries.slice(start),
          ];
          const current = tail.flatMap((entry) => (entry.model ?? []).map(withoutMeasuredUsage));
          const wireCurrent = tail.flatMap((entry) => wireEntry(entry).map(withoutMeasuredUsage));
          const omittedCalls = entries
            .slice(0, start)
            .reduce((count, entry) => count + toolCallCount(entry), 0);
          // SAFETY: Durable entry ids are nonnegative integers. The inclusive
          // cutoff excludes the retained tail; earlier user inputs also stay verbatim.
          const cutoff = ((entries[start]?.id ?? submission.entry) - 1) as EntryId;
          const defer = async () => {
            // Cache freshness is not admission. Leave the active head intact.
            await root.commit(async (tx) => {
              (await tx.doc(BoundaryDoc, root.id)).input = input;
            }, context);
          };
          const tooLarge = () => {
            const tokens = (messages: readonly Message[]) =>
              Math.ceil(density * textTokens(messages));
            const inputs = wireCurrent.filter((message) => message.role === "user");
            return new ContextTooLargeError({
              message: contextTooLargeMessage(
                {
                  system: tokens(systemMessages),
                  latestInput: tokens(inputs.slice(-1)),
                  inputs: tokens(inputs),
                  toolRound: tokens(wireCurrent.filter((message) => message.role !== "user")),
                },
                limit,
              ),
            });
          };
          if (room - size < 128) {
            if (readyOnly) return defer();
            throw tooLarge();
          }

          const save = async (
            messages: Message[],
            data: Parameters<typeof writeContextHead>[3],
            after: number,
          ) => {
            if (after >= room) {
              if (readyOnly) return defer();
              throw tooLarge();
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
          const committed = await harness.snapshot(BoundaryDoc, root.id, context);
          const next = await topicHead(
            active,
            committed,
            system,
            current,
            fitLimit,
            context,
            signal,
            {
              cutoff,
              requireTopics: readyOnly,
            },
            wireCurrent,
            omittedCalls > 0 ? omittedToolCallsNote(omittedCalls) : undefined,
          );
          // With no topics, preserve the verbatim prefix until admission actually needs a reset.
          if (readyOnly && !next.topicCoverage) return defer();
          if (reason === "overflow" && next.afterTokens >= resetBefore)
            throw new ContextTooLargeError({
              message:
                "Provider context overflow: the current input, tools and instructions cannot be reduced safely. Shorten the input.",
            });
          return save(next.messages, next, next.afterTokens);
        };
        if (!boundary.topicCutover && input !== undefined) {
          await reset("topic-cutover");
        } else if (resumed?.reset) {
          await reset(resumed.reset);
        } else if (
          input !== undefined &&
          (reason === "limit" || (newInput && reason === "cache-cold"))
        ) {
          await reset(reason);
        } else if (newInput) {
          await root.commit(async (tx) => {
            (await tx.doc(BoundaryDoc, root.id)).input = input;
          }, context);
        }
        if (newInput || resumed !== undefined) {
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
          const wire = handoff && (await topicWire(current, signal));
          const update =
            wire &&
            handoff?.(
              (text) => durableContextBreakdown([...wire, message(text)]).totalTokens < limit,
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
            topicMemory: true,
            recoveredInput,
            linkResponses: options.todoResponses !== undefined,
          });
          const requestedAt = now();
          await acknowledgeScheduledInputs(root, options.storage, requestedAt);
          const evidence = durableCacheEvidence(model.api);
          const originalMessages = (await topicWire(active, signal)).map((message) =>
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
      })().catch((error: unknown) => {
        const aborted = closing.signal.aborted || streamOptions?.signal?.aborted;
        const tooLarge = error instanceof ContextTooLargeError;
        const projectPaused = error instanceof ProjectTurnPausedError;
        if (preparing && !aborted && !tooLarge && !projectPaused) options.onReport(error);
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
              : tooLarge && !aborted
                ? error.message
                : preparing && !aborted
                  ? "Cake Chat context preparation failed. Originals are preserved. Submit again to continue; if the input cannot fit, shorten it or raise the Cake Chat context limit."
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
    if (!(await harness.snapshot(ProjectTurnRecoveryDoc, root.id, BACKGROUND_CONTEXT))?.imported) {
      const legacy = topics.existing ? await readLegacyPausedTurn(harness, root) : undefined;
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
      if (!topics.existing) (await tx.doc(BoundaryDoc, root.id)).topicCutover = true;
    }, BACKGROUND_CONTEXT);
    const advance = (publication: CommitPublication) => {
      if (closing.signal.aborted) return;
      let visible = false;
      let recoveryChanged = false;
      let originals = 0;
      let contextChanged = false;
      let generationOnly = true;
      for (const change of publication.changes) {
        // Side-chat forks commit through this Harness too; only Cake Chat's own
        // changes count toward its metadata and snapshots.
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
          for (const message of change.value.model ?? [])
            if (message.role === "toolResult") reportSlowCakeToolExecution("durable", message);
        }
        if (change.type === "entry" && isDurableTranscriptEntry(change.value)) visible = true;
        if (change.type === "document" && change.record.kind === projectTurnRecoveryDocumentKind)
          recoveryChanged = true;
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
              // Count the SDK-owned active head, expanding just the topic ranges
              // it references. Do not prepare a request or wake the coordinator.
              const active = await root.context(BACKGROUND_CONTEXT);
              const contextMetadata = durableContextMetadata({
                ...active,
                messages: await topicWire(active, closing.signal),
              });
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
      else if (contextChanged || recoveryChanged) options.onChanged("context");
    };
    const commits = harness.observeCommits({ advance, end() {} });
    const todoResponses = options.todoResponses
      ? observeTodoResponses({ ...options, ...options.todoResponses, root, harness })
      : undefined;
    const topicLabels = observeUnlabelledTopics({
      harness,
      root,
      storage: options.storage,
      todos: () => options.todos?.() ?? [],
      label: options.labelTopic,
      onReport: options.onReport,
    });
    return {
      harness,
      root,
      signal: closing.signal,
      storage: options.storage,
      queueBlockerDocumentKind: projectTurnRecoveryDocumentKind,
      async queueBlocker(tx: Tx) {
        return (await projectTurnBlockingQueue(tx, root)) ? projectChatPausedMessage : undefined;
      },
      async projectPausedTurn(tx: Tx) {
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
      /** Replace only the active head. Original dialogue and tool records stay in Durable. */
      async compact(model: { contextWindow: number; maxTokens?: number }) {
        if (compacting) throw new Error("Compaction is already running for this chat.");
        compacting = true;
        const signal = closing.signal;
        const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
        try {
          if ((await harness.snapshot(LiveDoc, root.id, context))?.run)
            throw new Error("Wait for this chat to finish before compacting.");
          if (await root.commit((tx) => projectTurnBlockingQueue(tx, root), context))
            throw new Error(projectChatPausedMessage);
          const revision = contextRevision;
          const active = await root.context(context);
          const before = durableContextBreakdown(await topicWire(active, signal));
          const system = getCurrentSystemMessage(active.messages);
          const base = system ? [system] : [];
          const { limit } = durableAdmission(
            model,
            options.contextLimitTokens?.() ?? DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS,
          );
          const remaining = limit - durableContextBreakdown(base).totalTokens;
          if (remaining < 128)
            throw new Error("Instructions cannot fit the Cake Chat context limit.");
          if (!active.messages.some((message) => message.role !== "system"))
            throw new Error("No dialogue to reset yet.");
          const boundary = await harness.snapshot(BoundaryDoc, root.id, context);
          const next = await topicHead(active, boundary, system, [], limit, context, signal, {});
          const after = next.afterTokens;
          // Before the first upgraded request, the committed system can still be the
          // old one. Budget for it, but let Durable supply fresh instructions/tools.
          const messages = next.cutover && system ? next.messages.slice(1) : next.messages;
          if (after >= limit)
            throw new Error("Reset context cannot fit the Cake Chat context limit.");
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
        } finally {
          compacting = false;
          options.onChanged("context");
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
        const wire = await topicWire(active, closing.signal);
        const wireHandoff = handoff && (wire[active.messages.indexOf(handoff)] ?? handoff);
        const status: CakeChatContextStatus = {
          ...durableContextBreakdown(wire, wireHandoff),
          limitTokens: durableAdmission(model, configuredLimitTokens).limit,
          configuredLimitTokens,
          modelLimitTokens: model.contextWindow,
        };
        if (cache) Object.assign(status, { cache });
        if (policy?.lastSummary && boundary?.topicCutover)
          Object.assign(status, { lastSummary: policy.lastSummary });
        return status;
      },
      async contextInspection(cwd: string) {
        const context = await root.context(BACKGROUND_CONTEXT);
        const boundary = await harness.snapshot(BoundaryDoc, root.id, BACKGROUND_CONTEXT);
        // Only SDK records written by Cake are recall context. Lookalike user text
        // remains an original message.
        const handoff =
          context.head?.id === boundary?.marker
            ? context.head?.model?.find((message) => message.role === "user")
            : undefined;
        const topicDeltas = new Set(
          context.entries.flatMap((entry, index) =>
            TopicDeltaEntry.is(entry) ? (context.contributions[index] ?? []) : [],
          ),
        );
        return durableContextInspection(context.messages, cwd, handoff, topicDeltas);
      },
      async close() {
        commits.detach();
        await todoResponses?.close();
        await topicLabels.close();
        // Mark the Harness closing first: a cancelled preparation must preserve
        // its request checkpoint, not settle it as an ordinary model error.
        const resource = options.shutdownResource;
        const closed = shutdownDiagnostics.promise("durable.harness.close", resource, () =>
          harness.close(BACKGROUND_CONTEXT),
        );
        closing.abort();
        await closed;
      },
    };
  } catch (error) {
    closing.abort();
    await harness.close(BACKGROUND_CONTEXT);
    throw error;
  }
}
