import { isDeepStrictEqual } from "node:util";
import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { InternalInput } from "../../../contracts/conversations/internal-input";
import type {
  SessionUsage,
  ToolOutputContent,
  UiPart,
} from "../../../contracts/conversations/session-contract";
import {
  boundedProjectionKey,
  cakeOperationCommand,
  formatToolInput,
  formatToolResult,
  textFromContent,
  toolArtifactId,
  toolArtifactRevision,
  toolFilePath,
  toolResultDiff,
  toolResultOutputContent,
} from "./tool-projection";
import { antigravityResponseType } from "./antigravity-transcript";
import { createLiveMessageProjector, type AbortPresentation } from "./message-projection";
import { projectQueuedMessages } from "./queued-message-projection";
import type { ResponseRetryNotice } from "./response-retry";
import { createNestedToolActivityProjection } from "./nested-tool-activity-projection";
import { projectRuntimeSystemPrompt, runtimeSystemTools } from "./system-context-projection";

export type RuntimeProjectionEvent =
  | { type: "part-updated"; sessionId: string; part: UiPart }
  | { type: "part-removed"; sessionId: string; partId: string }
  | { type: "streaming"; sessionId: string; streaming: boolean }
  | { type: "usage-updated"; sessionId: string; usage: SessionUsage };

export function projectRetryNotice(
  event: ResponseRetryNotice,
): Extract<UiPart, { kind: "notice" }> {
  return {
    id: "active-retry",
    kind: "notice",
    tone: "warning",
    title: `Retry ${event.attempt}/${event.maxAttempts}`,
    detail: event.errorMessage,
    retryAt: Date.now() + event.delayMs,
  };
}

export function activeCompactionNotice(): Extract<UiPart, { kind: "notice" }> {
  return {
    id: "active-compaction",
    kind: "notice",
    tone: "info",
    title: "Compacting context",
  };
}

const PROGRESS_FRAME_MS = 50;

type ToolProgressEvent = Extract<AgentSessionEvent, { type: "tool_execution_update" }>;
type ToolPart = Extract<UiPart, { kind: "tool" }>;

interface ActiveToolCall {
  input: string;
  command?: string;
  artifactId?: string;
  filePath?: string;
  diff?: string;
  outputContent?: ToolOutputContent[];
}

interface PendingToolProgress {
  toolCallId: string;
  toolName: string;
  parentToolCallId?: string;
  text: string;
  call: ActiveToolCall;
}

function plainProgressPart({ toolCallId, toolName, text, call }: PendingToolProgress): ToolPart {
  return {
    id: boundedProjectionKey(`tool-${toolCallId}`),
    kind: "tool",
    name: toolName,
    ...call,
    output: formatToolResult({ content: [{ type: "text", text }] }),
    state: "running",
  };
}

interface PendingUserPresentation {
  readonly content: string;
  readonly renderUserMessageAsMarkdown: boolean;
  consumed: boolean;
}

export interface RuntimeEventProjection {
  readonly currentUsage: () => SessionUsage;
  readonly streamingParts: () => UiPart[];
  readonly queuedParts: () => UiPart[];
  readonly projectEvent: (event: AgentSessionEvent) => void;
  readonly syncQueuedParts: () => void;
  readonly deliverTrackedUserMessage: (
    content: string,
    renderUserMessageAsMarkdown: boolean,
    deliver: () => Promise<void>,
  ) => Promise<void>;
  readonly consumeUserPresentation: (content: string) => PendingUserPresentation | undefined;
  readonly publishUsageUpdate: () => void;
  readonly stop: () => void;
  readonly resume: () => void;
  readonly dispose: () => void;
}

export function createCakeSessionRuntimeEventProjection(input: {
  readonly session: AgentSession;
  readonly sessionId: string;
  readonly emit: (event: RuntimeProjectionEvent) => void;
  readonly compactionQueuedMessages: () => readonly string[];
  readonly queuedParts?: () => UiPart[];
  readonly internalInput?: (content: string) => InternalInput | undefined;
  readonly abortPresentation?: () => AbortPresentation;
  readonly isDisposed: () => boolean;
}): RuntimeEventProjection {
  const { session, sessionId, emit } = input;
  const isFork = Boolean(session.sessionManager.getHeader()?.parentSession);
  const activeToolCalls = new Map<string, ActiveToolCall>();
  // Dedupe only within the current assistant message, and only while snapshots agree.
  const publishedAssistantParts = new Map<string, UiPart>();
  const publishAssistantParts = (parts: readonly UiPart[]) => {
    for (const part of parts) {
      if (isDeepStrictEqual(publishedAssistantParts.get(part.id), part)) continue;
      publishedAssistantParts.set(part.id, part);
      emit({ type: "part-updated", sessionId, part });
    }
  };
  const nestedActivity = createNestedToolActivityProjection((part) => {
    publishedAssistantParts.delete(part.id);
    emit({ type: "part-updated", sessionId, part });
  });
  const pendingUserPresentations: PendingUserPresentation[] = [];
  let runtimePromptIds = new Set(
    (isFork
      ? []
      : projectRuntimeSystemPrompt(session.systemPrompt, "runtime", runtimeSystemTools(session))
    ).map((part) => part.id),
  );
  const projectLiveMessage = createLiveMessageProjector({
    deferProviderErrors: true,
    internalInput: input.internalInput,
    abortPresentation: input.abortPresentation,
    initialSystemMessages: session.messages,
    currentSystemPrompt: isFork ? undefined : () => session.systemPrompt,
    currentSystemTools: () => runtimeSystemTools(session),
    renderUserMessageAsMarkdown: (message) => {
      if (typeof message !== "object" || message === null) return false;
      const content = textFromContent(Reflect.get(message, "content"));
      return Boolean(
        pendingUserPresentations.find(
          (candidate) => !candidate.consumed && candidate.content === content,
        )?.renderUserMessageAsMarkdown,
      );
    },
  });
  let stopped = false;
  let stoppedStreamingParts: UiPart[] = [];
  let usageUpdateTimer: ReturnType<typeof setTimeout> | undefined;
  let lastUsageUpdateAt = 0;
  let pendingAssistantUpdate: Extract<AgentSessionEvent, { type: "message_update" }> | undefined;
  let assistantUpdateTimer: ReturnType<typeof setTimeout> | undefined;

  // Pi's message_update carries the complete assistant message accumulated so far. Publishing
  // every token therefore retains and serializes a succession of ever-larger values across the
  // main PubSub and RPC boundary. Keep only the newest superseding update between UI frames.
  const takeAssistantUpdate = () => {
    if (assistantUpdateTimer !== undefined) clearTimeout(assistantUpdateTimer);
    assistantUpdateTimer = undefined;
    const event = pendingAssistantUpdate;
    pendingAssistantUpdate = undefined;
    return event;
  };
  const flushAssistantUpdate = () => {
    const event = takeAssistantUpdate();
    if (!event || stopped || input.isDisposed()) return;
    publishAssistantParts(projectLiveMessage(event));
  };

  const scheduleAssistantUpdate = (
    event: Extract<AgentSessionEvent, { type: "message_update" }>,
  ) => {
    pendingAssistantUpdate = event;
    if (assistantUpdateTimer !== undefined) return;
    assistantUpdateTimer = setTimeout(flushAssistantUpdate, PROGRESS_FRAME_MS);
  };

  let pendingToolProgress: PendingToolProgress | undefined;
  let toolProgressTimer: ReturnType<typeof setTimeout> | undefined;
  const takeToolProgress = () => {
    if (toolProgressTimer !== undefined) clearTimeout(toolProgressTimer);
    toolProgressTimer = undefined;
    const pending = pendingToolProgress;
    pendingToolProgress = undefined;
    return pending;
  };
  const flushToolProgress = () => {
    const pending = takeToolProgress();
    if (!pending || stopped || input.isDisposed()) return;
    nestedActivity.project(plainProgressPart(pending), pending.parentToolCallId);
  };
  const schedulePlainToolProgress = ({
    toolCallId,
    toolName,
    parentToolCallId,
    partialResult,
  }: ToolProgressEvent) => {
    const call = activeToolCalls.get(toolCallId);
    // Only consecutive plain-text replacements for the same started call can
    // supersede one another. Rich output, diffs and artifact publications can
    // survive later updates (or create a separate row), so preserve those edges.
    const result: unknown = partialResult;
    if (
      !call ||
      call.artifactId ||
      typeof result !== "object" ||
      result === null ||
      !("content" in result)
    )
      return false;
    const { content } = result;
    const first: unknown = Array.isArray(content) && content.length === 1 ? content[0] : undefined;
    if (
      typeof first !== "object" ||
      first === null ||
      !("type" in first) ||
      first.type !== "text" ||
      !("text" in first) ||
      typeof first.text !== "string" ||
      toolResultDiff(toolName, result) !== undefined
    )
      return false;
    const previous = pendingToolProgress;
    if (
      previous &&
      (previous.toolCallId !== toolCallId ||
        previous.toolName !== toolName ||
        previous.parentToolCallId !== parentToolCallId)
    )
      flushToolProgress();
    pendingToolProgress = { toolCallId, toolName, parentToolCallId, text: first.text, call };
    toolProgressTimer ??= setTimeout(flushToolProgress, PROGRESS_FRAME_MS);
    return true;
  };

  const currentUsage = (): SessionUsage => {
    const stats = session.getSessionStats();
    return {
      tokens: stats.tokens,
      cost: stats.cost,
      context: stats.contextUsage
        ? {
            tokens: stats.contextUsage.tokens,
            contextWindow: stats.contextUsage.contextWindow,
            percent: stats.contextUsage.percent,
          }
        : undefined,
    };
  };

  const publishUsageUpdate = () => {
    if (usageUpdateTimer !== undefined) {
      clearTimeout(usageUpdateTimer);
      usageUpdateTimer = undefined;
    }
    if (stopped || input.isDisposed()) return;
    lastUsageUpdateAt = Date.now();
    emit({ type: "usage-updated", sessionId, usage: currentUsage() });
  };

  const scheduleUsageUpdate = () => {
    if (input.isDisposed() || usageUpdateTimer !== undefined) return;
    const delay = Math.max(0, 250 - (Date.now() - lastUsageUpdateAt));
    if (delay === 0) publishUsageUpdate();
    else usageUpdateTimer = setTimeout(publishUsageUpdate, delay);
  };

  const queuedParts = () =>
    input.queuedParts?.() ??
    projectQueuedMessages(
      session.getSteeringMessages(),
      session.getFollowUpMessages(),
      input.compactionQueuedMessages(),
    );
  let queuedPartIds = new Set(queuedParts().map((part) => part.id));

  const syncQueuedParts = () => {
    const parts = queuedParts();
    const nextIds = new Set(parts.map((part) => part.id));
    for (const partId of queuedPartIds) {
      if (!nextIds.has(partId)) emit({ type: "part-removed", sessionId, partId });
    }
    // A queued part's id is derived from its queue, delivery state, and complete
    // encoded content. Existing ids therefore already represent identical parts.
    // Re-emitting every survivor made one removal produce an event storm for the
    // entire queue, repeatedly re-rendering a large queued-prompt list.
    for (const part of parts) {
      if (!queuedPartIds.has(part.id)) emit({ type: "part-updated", sessionId, part });
    }
    queuedPartIds = nextIds;
  };

  const deliverTrackedUserMessage = async (
    content: string,
    renderUserMessageAsMarkdown: boolean,
    deliver: () => Promise<void>,
  ) => {
    const pending = { content, renderUserMessageAsMarkdown, consumed: false };
    pendingUserPresentations.push(pending);
    try {
      await deliver();
    } catch (error) {
      if (!pending.consumed) {
        const index = pendingUserPresentations.indexOf(pending);
        if (index >= 0) pendingUserPresentations.splice(index, 1);
      }
      throw error;
    }
  };

  const consumeUserPresentation = (content: string) => {
    const index = pendingUserPresentations.findIndex((candidate) => candidate.content === content);
    const presentation = index >= 0 ? pendingUserPresentations.splice(index, 1)[0] : undefined;
    if (presentation) presentation.consumed = true;
    return presentation;
  };

  const projectEvent = (event: AgentSessionEvent) => {
    // Cleanup events from the stopped run must not overwrite the frozen view.
    // Publication reopens only at the controller's next admitted input boundary.
    if (stopped) return;
    if (event.type === "tool_execution_update" && schedulePlainToolProgress(event)) return;
    // Publish accepted progress before any different event, including child
    // starts/ends, retry, durable summaries and settlement.
    flushToolProgress();
    // The ACP controller projects its own reply. A Pi custom message event is
    // only its durable storage mechanism, not a second transcript row.
    if (
      (event.type === "message_start" || event.type === "message_end") &&
      event.message.role === "custom" &&
      event.message.customType === antigravityResponseType
    )
      return;
    if (event.type === "agent_start") {
      emit({ type: "streaming", sessionId, streaming: true });
      // before_agent_start extensions may have changed the effective prompt for this run.
      const promptParts = isFork
        ? []
        : projectRuntimeSystemPrompt(session.systemPrompt, "runtime", runtimeSystemTools(session));
      const nextIds = new Set(promptParts.map((part) => part.id));
      for (const partId of runtimePromptIds)
        if (!nextIds.has(partId)) emit({ type: "part-removed", sessionId, partId });
      for (const part of promptParts) emit({ type: "part-updated", sessionId, part });
      runtimePromptIds = nextIds;
    }
    if (event.type === "message_update" && event.message.role === "assistant") {
      scheduleAssistantUpdate(event);
      scheduleUsageUpdate();
    } else {
      // A final assistant message supersedes its pending streaming projection. Tool execution
      // first flushes the latest tool-call arguments so ordering remains intuitive.
      if (event.type === "message_end" && event.message.role === "assistant") {
        takeAssistantUpdate();
        publishAssistantParts(projectLiveMessage(event));
        publishedAssistantParts.clear();
      } else {
        if (event.type === "tool_execution_start") flushAssistantUpdate();
        if (event.type === "message_start" && event.message.role === "assistant")
          publishedAssistantParts.clear();
        for (const part of projectLiveMessage(event))
          emit({ type: "part-updated", sessionId, part });
      }
    }

    if (event.type === "message_end") {
      queueMicrotask(publishUsageUpdate);
      if (event.message.role === "toolResult")
        nestedActivity.record(event.message.toolCallId, event.message.nestedCalls);
    }

    if (event.type === "tool_execution_start") {
      const call = {
        input: formatToolInput(event.toolName, event.args),
        command: event.toolName === "cake" ? cakeOperationCommand(event.args) : undefined,
        artifactId: toolArtifactId(event.args),
        filePath: toolFilePath(event.toolName, event.args),
      };
      activeToolCalls.set(event.toolCallId, call);
      nestedActivity.project(
        {
          id: boundedProjectionKey(`tool-${event.toolCallId}`),
          kind: "tool",
          name: event.toolName,
          ...call,
          state: "running",
        },
        event.parentToolCallId,
      );
    }
    if (event.type === "tool_execution_update") {
      const call = activeToolCalls.get(event.toolCallId) ?? {
        input: formatToolInput(event.toolName, event.args),
        command: event.toolName === "cake" ? cakeOperationCommand(event.args) : undefined,
        artifactId: toolArtifactId(event.args),
        filePath: toolFilePath(event.toolName, event.args),
        diff: undefined,
      };
      const diff = toolResultDiff(event.toolName, event.partialResult) ?? call.diff;
      const outputContent = toolResultOutputContent(event.partialResult) ?? call.outputContent;
      const nextCall = diff || outputContent ? { ...call, diff, outputContent } : call;
      activeToolCalls.set(event.toolCallId, nextCall);
      nestedActivity.project(
        {
          id: boundedProjectionKey(`tool-${event.toolCallId}`),
          kind: "tool",
          name: event.toolName,
          ...nextCall,
          output: formatToolResult(event.partialResult),
          state: "running",
        },
        event.parentToolCallId,
      );
    }
    if (event.type === "tool_execution_end") {
      const call = activeToolCalls.get(event.toolCallId);
      activeToolCalls.delete(event.toolCallId);
      nestedActivity.project(
        {
          id: boundedProjectionKey(`tool-${event.toolCallId}`),
          kind: "tool",
          name: event.toolName,
          command:
            call?.command ??
            (event.toolName === "cake" ? cakeOperationCommand(event.result) : undefined),
          input: call?.input ?? "",
          output: formatToolResult(event.result),
          artifactId: toolArtifactId(event.result) ?? call?.artifactId,
          artifactRevision: toolArtifactRevision(event.result),
          filePath: call?.filePath,
          diff: toolResultDiff(event.toolName, event.result) ?? call?.diff,
          outputContent: toolResultOutputContent(event.result) ?? call?.outputContent,
          state: event.isError ? "error" : "success",
        },
        event.parentToolCallId,
      );
    }
    if (event.type === "auto_retry_start") {
      takeAssistantUpdate();
      publishedAssistantParts.clear();
      for (const partId of projectLiveMessage.takeLastAssistantPartIds())
        emit({ type: "part-removed", sessionId, partId });
      emit({ type: "part-updated", sessionId, part: projectRetryNotice(event) });
    }
    if (event.type === "auto_retry_end")
      emit({ type: "part-removed", sessionId, partId: "active-retry" });

    if (event.type === "compaction_start") {
      const notice = activeCompactionNotice();
      emit({
        type: "part-updated",
        sessionId,
        part: event.reason === "manual" ? notice : { ...notice, detail: event.reason },
      });
    }
    if (event.type === "compaction_end") {
      if (event.aborted) {
        emit({
          type: "part-updated",
          sessionId,
          part: {
            id: "active-compaction",
            kind: "notice",
            tone: "warning",
            title: "Compaction cancelled",
            detail: event.errorMessage,
          },
        });
      } else if (event.errorMessage) {
        emit({
          type: "part-updated",
          sessionId,
          part: {
            id: "active-compaction",
            kind: "notice",
            tone: "error",
            title: "Compaction failed",
            detail: event.errorMessage,
          },
        });
      } else {
        emit({ type: "part-removed", sessionId, partId: "active-compaction" });
      }
    }
    if (event.type === "queue_update") syncQueuedParts();
    if (event.type === "agent_settled") {
      flushAssistantUpdate();
      publishedAssistantParts.clear();
      nestedActivity.settle();
      activeToolCalls.clear();
      emit({ type: "streaming", sessionId, streaming: false });
    }
  };

  const dispose = () => {
    if (usageUpdateTimer !== undefined) clearTimeout(usageUpdateTimer);
    usageUpdateTimer = undefined;
    takeAssistantUpdate();
    takeToolProgress();
    publishedAssistantParts.clear();
    activeToolCalls.clear();
    nestedActivity.clear();
  };

  const streamingParts = (): UiPart[] => {
    if (stopped) return stoppedStreamingParts;
    const assistantParts = pendingAssistantUpdate
      ? projectLiveMessage(pendingAssistantUpdate)
      : projectLiveMessage.streamingParts(session.state.streamingMessage);
    for (const part of assistantParts) {
      const published = publishedAssistantParts.get(part.id);
      // A reconnect can see progress ahead of the broadcast. Neither value is
      // safe to dedupe until the next broadcast brings both observers in sync.
      if (published && !isDeepStrictEqual(published, part)) publishedAssistantParts.delete(part.id);
    }
    return [
      ...assistantParts,
      ...nestedActivity.snapshot(
        pendingToolProgress && plainProgressPart(pendingToolProgress),
        pendingToolProgress?.parentToolCallId,
      ),
    ];
  };

  return {
    currentUsage,
    streamingParts,
    queuedParts,
    projectEvent,
    syncQueuedParts,
    deliverTrackedUserMessage,
    consumeUserPresentation,
    publishUsageUpdate,
    resume() {
      stopped = false;
      stoppedStreamingParts = [];
    },
    stop() {
      flushToolProgress();
      stoppedStreamingParts = streamingParts();
      flushAssistantUpdate();
      publishedAssistantParts.clear();
      stopped = true;
      if (usageUpdateTimer !== undefined) clearTimeout(usageUpdateTimer);
      usageUpdateTimer = undefined;
      nestedActivity.clear();
      activeToolCalls.clear();
      emit({ type: "streaming", sessionId, streaming: false });
    },
    dispose,
  };
}
