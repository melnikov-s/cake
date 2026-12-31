import { widgetItemPart } from "../../../utils/widget-item-parts";
import { projectVoiceLines } from "./voice-reply";
import { visibleTaskAttributionContent } from "./task-attribution-presentation";
import { parseSkillBlock, type AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { Tool } from "@earendil-works/pi-ai";
import { Option, Schema } from "effect";
import {
  originalInputOf,
  widgetMessageOf,
  withoutPassiveNotices,
  type InternalInput,
} from "../../../contracts/conversations/internal-input";
import { MessageMetadata } from "../../../contracts/conversations/message-reference";
import type { TaskInputReference } from "../../../contracts/conversations/task-input";
import { familyBootstrapContext } from "../../../contracts/conversations/family-bootstrap";
import {
  describeTurnStop,
  TURN_INTERRUPTED_NOTICE_TITLE,
  TURN_STOPPED_NOTICE_TITLE,
  type TurnStop,
} from "../../../contracts/conversations/turn-stop";
import type { UiPart } from "../../../contracts/conversations/session-contract";
import { shouldRenderMarkdown } from "../../../utils/markdown";
import {
  internalInputPart,
  subagentCompletionPart,
  passiveNoticeParts,
  agentUpdatePart,
  openedSubjectParts,
} from "./internal-input-projection";
import { updateBatchTitle } from "../../../contracts/conversations/update-batch";
import { referenceNotificationsTitle, splitContextReminders } from "./session-context-reminders";
import { sessionDigestParts } from "../../../contracts/cake-chats/session-digest-reminder";
import {
  createSystemContextProjector,
  withoutRuntimeSystemPrompt,
} from "./system-context-projection";
import { parseContextAttachmentBlocks, parseUserMessageEnvelope } from "./user-message-transport";
import {
  boundedProjectionKey,
  cakeOperationCommand,
  formatToolInput,
  formatUnknown,
  projectNestedToolCalls,
  projectToolOutputContent,
  shellCommandPart,
  textFromContent,
  toolArtifactId,
  toolArtifactRevision,
  presentedArtifact,
  toolFilePath,
  toolResultDiff,
} from "./tool-projection";

/**
 * How an aborted assistant message reads. `interrupted` is an unexpected cut-off and keeps the
 * failure presentation; a handoff hides it (even when the abort surfaced as an `error` stop);
 * a deliberate stop shows a neutral notice.
 */
export type AbortPresentation =
  | { readonly kind: "interrupted" }
  | { readonly kind: "handoff" }
  | { readonly kind: "stopped"; readonly stop: TurnStop };
const interruptedAbort: AbortPresentation = { kind: "interrupted" };

/** Pi can surface an explicit cancellation as an error when Stop lands during a tool. */
export function isCanceledAssistantRequest(stopReason: unknown, errorMessage: unknown) {
  return (
    stopReason === "aborted" ||
    (stopReason === "error" &&
      (errorMessage === "This operation was aborted" || errorMessage === "Request was aborted"))
  );
}
export function partsFromMessage(
  message: unknown,
  baseId: string,
  streaming = false,
  entryId?: string,
  renderUserMessageAsMarkdown = false,
  streamingContentIndex?: number,
  abortPresentation: AbortPresentation = interruptedAbort,
  internal?: InternalInput,
  /** Cake's ID for the input this user message came from. */
  turnId?: string,
): UiPart[] {
  if (typeof message !== "object" || message === null) return [];
  const role = Reflect.get(message, "role");
  const content = Reflect.get(message, "content");

  if (role === "user") {
    const parts: UiPart[] = [];
    // Pi preserves the message timestamp when a live input becomes a durable entry.
    // Both the skill and text part represent consumption of this same input.
    const timestamp = Reflect.get(message, "timestamp");
    const renderKey =
      typeof timestamp === "number" && Number.isFinite(timestamp) ? `user-${timestamp}` : undefined;
    if (internal?._tag === "AgentUpdate") return [{ ...agentUpdatePart(internal.update), entryId }];
    const rawContext = splitContextReminders(
      withoutPassiveNotices(textFromContent(content), internal),
      internal,
    );
    const context = {
      ...rawContext,
      text:
        internal?._tag === "UserWithReminders" && internal.userText !== undefined
          ? internal.userText
          : internal?._tag === "UpdateBatch" ||
              internal?._tag === "AttentionItem" ||
              internal?._tag === "RecommendedTodo" ||
              internal?._tag === "ResumeDiscussion"
            ? ""
            : rawContext.text,
    };
    const envelope = parseUserMessageEnvelope(
      context.text,
      internal?._tag === "UserWithReminders" && internal.userText !== undefined,
    );
    const reminderParts = context.reminders
      .filter(
        (reminder) =>
          !(
            (internal?._tag === "UpdateBatch" ||
              internal?._tag === "AttentionItem" ||
              (internal?._tag === "UserWithReminders" && internal.userText !== undefined)) &&
            (reminder.title === referenceNotificationsTitle ||
              reminder.title === updateBatchTitle) &&
            // The question is all that such a turn has.
            !(internal._tag === "UpdateBatch" && internal.unseenAgents)
          ),
      )
      .flatMap((reminder, index): UiPart[] => {
        const digest =
          reminder.title === "Cake · session updates" ? sessionDigestParts(reminder.text) : [];
        return digest.length
          ? digest
          : [
              {
                id: `${baseId}-context-${index}`,
                kind: "context",
                title: reminder.title,
                text: reminder.text,
              },
            ];
      });
    const parsedContext = parseContextAttachmentBlocks(envelope.text);
    const text = parsedContext.text;
    // Exact human prose excludes host-appended attachment envelopes. Read those
    // from the original transport, independently of reminder/prose filtering.
    const attachments =
      internal?._tag === "UserWithReminders" && internal.userText !== undefined
        ? parseContextAttachmentBlocks(rawContext.text).attachments
        : parsedContext.attachments;
    const bootstrap = familyBootstrapContext(text, envelope.crossSession);
    if (bootstrap)
      return [
        ...reminderParts,
        { id: `${baseId}-context`, kind: "context", title: "Family bootstrap", text: bootstrap },
      ];
    const renderAsMarkdown =
      renderUserMessageAsMarkdown || Boolean(envelope.crossSession && shouldRenderMarkdown(text));
    const skill = parseSkillBlock(text);
    if (skill) {
      parts.push({
        id: `${baseId}-skill`,
        kind: "skill",
        entryId,
        renderKey,
        name: skill.name,
        content: skill.content,
      });
      if (skill.userMessage)
        parts.push({
          id: `${baseId}-text`,
          kind: "text",
          role: "user",
          entryId,
          ...(turnId === undefined ? null : { turnId }),
          renderKey,
          text: skill.userMessage,
          status: "complete",
          renderAs: renderAsMarkdown ? "markdown" : undefined,
          crossSession: envelope.crossSession,
          scheduled: envelope.scheduled,
        });
    } else if (text)
      parts.push({
        id: `${baseId}-text`,
        kind: "text",
        role: "user",
        entryId,
        ...(turnId === undefined ? null : { turnId }),
        renderKey,
        text,
        status: "complete",
        renderAs: renderAsMarkdown ? "markdown" : undefined,
        crossSession: envelope.crossSession,
        scheduled: envelope.scheduled,
      });
    // Each image goes as pixels plus a tag that names its pinned original.
    // Present the pair as one named image, as the composer showed it.
    const imageBlocks = Array.isArray(content)
      ? content.flatMap((item, index) =>
          typeof item === "object" && item !== null && Reflect.get(item, "type") === "image"
            ? [{ item, index }]
            : [],
        )
      : [];
    const originalOf = (attachment: (typeof attachments)[number]) =>
      attachment.kind === "input"
        ? attachment
        : attachment.kind === "file"
          ? attachment.inputReference
          : undefined;
    const imageOriginals = attachments.filter((attachment) =>
      originalOf(attachment)?.mimeType.startsWith("image/"),
    );
    const pairedImages =
      imageBlocks.length > 0 && imageOriginals.length === imageBlocks.length
        ? new Map(imageOriginals.map((attachment, index) => [attachment, imageBlocks[index]!]))
        : undefined;
    const imagePart = (
      { item, index }: { item: object; index: number },
      name: string,
      inputReference?: TaskInputReference,
    ): UiPart => {
      const data = Reflect.get(item, "data");
      return {
        id: `${baseId}-attachment-${index}`,
        kind: "attachment",
        name,
        ...(inputReference ? { inputReference } : null),
        mediaType: String(Reflect.get(item, "mimeType") ?? "image").slice(0, 128),
        attachmentKind: "image",
        data: typeof data === "string" && data.length <= 20_000_000 ? data : undefined,
      };
    };
    attachments.forEach((attachment, index) => {
      const pairedImage = pairedImages?.get(attachment);
      if (attachment.kind === "input" || attachment.kind === "file") {
        const inputReference = originalOf(attachment);
        if (pairedImage) {
          parts.push(imagePart(pairedImage, attachment.name, inputReference));
          return;
        }
        parts.push({
          id: `${baseId}-input-${index}`,
          kind: "attachment",
          name: attachment.name,
          ...(inputReference ? { inputReference } : null),
          mediaType: attachment.kind === "input" ? attachment.mimeType : "application/octet-stream",
          attachmentKind: "file",
        });
        return;
      }
      if (attachment.kind === "annotation") {
        parts.push({
          id: `${baseId}-annotation-${index}`,
          kind: "annotation",
          annotations: attachment.annotations,
        });
        return;
      }
      if (attachment.kind === "browser") {
        parts.push({
          id: `${baseId}-browser-attachment-${index}`,
          kind: "attachment",
          name: attachment.name,
          mediaType: "text/html",
          attachmentKind: "browser",
          url: attachment.url,
          tagName: attachment.tagName,
          selector: attachment.selector,
          outerHTML: attachment.outerHTML,
          browserText: attachment.text,
        });
        return;
      }
      if (attachment.kind === "widget-item") {
        parts.push(widgetItemPart(`${baseId}-widget-item-${index}`, attachment));
        return;
      }
      parts.push({
        id: `${baseId}-source-attachment-${index}`,
        kind: "attachment",
        name: attachment.name,
        mediaType: "text/plain",
        attachmentKind: "source",
        location: attachment.location,
        ...(attachment.selectedText !== undefined
          ? { selectedText: attachment.selectedText }
          : null),
        ...(attachment.comment !== undefined ? { comment: attachment.comment } : null),
      });
    });
    if (!pairedImages)
      for (const block of imageBlocks) parts.push(imagePart(block, `Image ${block.index + 1}`));
    if (
      (entryId || turnId) &&
      parts.length > 0 &&
      !parts.some((part) => (part.kind === "text" && part.role === "user") || part.kind === "skill")
    )
      parts.unshift({
        id: `${baseId}-text`,
        kind: "text",
        role: "user",
        entryId,
        ...(turnId === undefined ? null : { turnId }),
        renderKey,
        text: "",
        status: "complete",
      });
    const original = originalInputOf(internal);
    const widgetMessage = widgetMessageOf(internal);
    const row =
      original || widgetMessage
        ? parts.findIndex((part) => part.kind === "text" && part.role === "user")
        : -1;
    const said = parts[row];
    if (said?.kind === "text")
      parts[row] = {
        ...said,
        ...(original ? { original } : null),
        ...(widgetMessage ? { widgetMessage } : null),
      };
    // A consumed automatic transport still establishes a boundary, even without human prose.
    // Queued FYIs keep no entry identity; UserWithReminders has its own Pi-backed user row.
    const notices = passiveNoticeParts(internal, baseId).map((part) =>
      part.kind === "text" &&
      (internal?._tag === "UpdateBatch" || internal?._tag === "AttentionItem")
        ? { ...part, entryId }
        : part,
    );
    // Sender-authored FYIs and remaining context precede the actual user input in every view.
    return [...reminderParts, ...notices, ...parts, ...openedSubjectParts(internal, baseId)];
  }

  if (role === "assistant" && Array.isArray(content)) {
    const usage = Reflect.get(message, "usage");
    const requestedAt = Reflect.get(message, "timestamp");
    const provider = Reflect.get(message, "provider");
    const modelId = Reflect.get(message, "model");
    const retention: "short" | "long" =
      process.env.PI_CACHE_RETENTION === "long" ? "long" : "short";
    const tokenCount = (key: string) => {
      const value =
        typeof usage === "object" && usage !== null ? Reflect.get(usage, key) : undefined;
      return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
    };
    let response =
      !streaming &&
      Reflect.get(message, "stopReason") !== "error" &&
      Reflect.get(message, "stopReason") !== "aborted" &&
      typeof requestedAt === "number" &&
      Number.isFinite(requestedAt) &&
      requestedAt >= 0 &&
      typeof provider === "string" &&
      provider.length > 0 &&
      typeof modelId === "string" &&
      modelId.length > 0
        ? {
            provider: provider.slice(0, 256),
            modelId: modelId.slice(0, 512),
            retention,
            requestedAt,
            inputTokens: tokenCount("input"),
            cacheReadTokens: tokenCount("cacheRead"),
            cacheWriteTokens: tokenCount("cacheWrite"),
          }
        : undefined;
    const stopReason = Reflect.get(message, "stopReason");
    // A send-now handoff also hides the `error` a run can end with when the abort lands
    // between a cancelled tool and the next request: the handoff caused it.
    const errorMessage = Reflect.get(message, "errorMessage");
    const stopped =
      abortPresentation.kind === "stopped" && isCanceledAssistantRequest(stopReason, errorMessage);
    const deliberateAbort =
      stopped ||
      (abortPresentation.kind === "handoff" &&
        (stopReason === "aborted" || stopReason === "error"));
    const takeResponse = () => {
      const current = response;
      response = undefined;
      return current;
    };
    const visible = visibleTaskAttributionContent(
      content,
      streaming || stopReason === "aborted" || stopReason === "error",
    );
    const incomplete =
      stopReason === "aborted" || stopReason === "error" || stopReason === "length";
    const lines = projectVoiceLines(visible, streaming || incomplete);
    let previousText: { text: string } | undefined;
    const parts = visible.flatMap((item, index): UiPart[] => {
      if (typeof item !== "object" || item === null) return [];
      const type = Reflect.get(item, "type");
      if (type === "text") {
        const line = lines.get(index);
        const text = line?.text ?? String(Reflect.get(item, "text") ?? "");
        // Keep a standalone line break on the preceding surface. Dropping
        // it can turn a closing fence and the next reply into one line.
        // Metadata-only originals still must not create empty response rows.
        if (!text.trim()) {
          if (previousText && text.includes("\n")) previousText.text += text;
          return [];
        }
        const part: Extract<UiPart, { kind: "text" }> = {
          id: `${baseId}-text-${index}`,
          kind: "text",
          role: "assistant",
          entryId,
          // Live parts use stream ids and settled parts use entry ids. Pi keeps
          // the assistant message timestamp from stream start through
          // persistence, so it lets the renderer keep one mounted message
          // (and any open fullscreen view) across the settled snapshot.
          renderKey:
            typeof requestedAt === "number" && Number.isFinite(requestedAt)
              ? `assistant-${requestedAt}-text-${index}`
              : undefined,
          // Unlike `response`, every text part carries this, even after reasoning or tools.
          requestedAt:
            typeof requestedAt === "number" && Number.isFinite(requestedAt) && requestedAt >= 0
              ? requestedAt
              : undefined,
          text,
          ...line,
          ...(incomplete && !streaming ? { incompleteResponse: true } : null),
          status: streaming
            ? "streaming"
            : Reflect.get(message, "errorMessage") && !deliberateAbort
              ? "error"
              : "complete",
          response: takeResponse(),
        };
        previousText = part;
        return [part];
      }
      if (type === "thinking") {
        return [
          {
            // Keep the observed reasoning clock when stream ids become entry ids.
            // The request timestamp identifies the block; it is not its start time.
            id:
              typeof requestedAt === "number" && Number.isFinite(requestedAt)
                ? `reasoning-${requestedAt}-${index}`
                : `${baseId}-reasoning-${index}`,
            kind: "reasoning",
            text: String(Reflect.get(item, "thinking") ?? ""),
            status: streaming && index === streamingContentIndex ? "streaming" : "complete",
            response: takeResponse(),
          },
        ];
      }
      if (type === "toolCall") {
        const name = String(Reflect.get(item, "name") ?? "tool");
        const args = Reflect.get(item, "arguments");
        return [
          {
            id: boundedProjectionKey(`tool-${String(Reflect.get(item, "id"))}`),
            kind: "tool",
            name,
            command: name === "cake" ? cakeOperationCommand(args) : undefined,
            input: formatToolInput(name, args),
            artifactId: toolArtifactId(args),
            filePath: toolFilePath(name, args),
            inputStreaming: index === streamingContentIndex,
            state: "running",
            response: takeResponse(),
          },
        ];
      }
      return [];
    });
    if (!streaming && stopped) {
      const stop = abortPresentation.stop;
      const notice = {
        id: `${baseId}-stopped`,
        kind: "notice" as const,
        tone: "info" as const,
        title: TURN_STOPPED_NOTICE_TITLE,
      };
      if (stop.by === "conversation")
        parts.push({ ...notice, stopSource: stop.source, detail: stop.reason });
      else if (stop.by === "user")
        parts.push({ ...notice, detail: capitalize(describeTurnStop(stop)) });
      else parts.push(notice);
      return parts;
    }
    if (
      !deliberateAbort &&
      !parts.some((part) => part.kind === "text") &&
      typeof errorMessage === "string" &&
      errorMessage.trim()
    ) {
      if (isCanceledAssistantRequest(stopReason, errorMessage)) {
        parts.push({
          id: `${baseId}-error`,
          kind: "notice",
          tone: "info",
          title: TURN_INTERRUPTED_NOTICE_TITLE,
        });
      } else {
        parts.push({
          id: `${baseId}-error`,
          kind: "notice",
          tone: "error",
          title: "Model request failed",
          detail: errorMessage.trim(),
        });
      }
    }
    return parts;
  }

  if (role === "toolResult") {
    const name = String(Reflect.get(message, "toolName") ?? "tool");
    const details = Reflect.get(message, "details");
    const timing = Schema.decodeUnknownOption(
      Schema.Struct({
        durationMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        timestamp: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      }),
    )(message);
    const messagePresentation =
      name === "cake" && !Reflect.get(message, "isError")
        ? Schema.decodeUnknownOption(
            Schema.Struct({ command: Schema.Literal("messages.present"), result: MessageMetadata }),
          )(details)
        : Option.none();
    const part: Extract<UiPart, { kind: "tool" }> = {
      id: boundedProjectionKey(`tool-${String(Reflect.get(message, "toolCallId"))}`),
      kind: "tool",
      name,
      command: name === "cake" ? cakeOperationCommand({ details }) : undefined,
      input: "",
      output: textFromContent(content) || formatUnknown(details),
      outputContent: projectToolOutputContent(content),
      nestedCalls: projectNestedToolCalls(Reflect.get(message, "nestedCalls")),
      artifactId: toolArtifactId({ details }),
      artifactRevision: toolArtifactRevision({ details }),
      // The result names the artifact also on a page without the assistant's tool call.
      ...(Reflect.get(message, "isError") ? null : presentedArtifact(name, { details })),
      ...(Option.isSome(messagePresentation)
        ? { messageReference: messagePresentation.value.result.ref }
        : null),
      diff: toolResultDiff(name, { details }),
      state: Reflect.get(message, "isError") ? "error" : "success",
    };
    if (Option.isSome(timing))
      return [
        {
          ...part,
          durationMs: timing.value.durationMs,
          startedAt: Math.max(0, timing.value.timestamp - timing.value.durationMs),
        },
      ];
    return [part];
  }

  if (role === "bashExecution") {
    const exitCode = Reflect.get(message, "exitCode");
    const cancelled = Reflect.get(message, "cancelled") === true;
    return [
      shellCommandPart({
        id: `${baseId}-bash`,
        command: String(Reflect.get(message, "command") ?? ""),
        output: String(Reflect.get(message, "output") ?? ""),
        excludeFromContext: Reflect.get(message, "excludeFromContext") === true,
        state: cancelled || (typeof exitCode === "number" && exitCode !== 0) ? "error" : "success",
      }),
    ];
  }

  if (role === "custom") {
    // Recovery is an execution trigger, not a conversational context disclosure.
    if (
      Reflect.get(message, "customType") === "cake.restart-recovery" &&
      Reflect.get(message, "display") === false
    )
      return [];
    return [
      {
        id: `${baseId}-custom`,
        kind: "context",
        title: String(Reflect.get(message, "customType") ?? "System message"),
        text: textFromContent(content),
      },
    ];
  }
  return [];
}

export function createLiveMessageProjector(
  options: {
    deferProviderErrors?: boolean;
    abortPresentation?(): AbortPresentation;
    currentSystemPrompt?(): string;
    currentSystemTools?(): readonly Tool[];
    initialSystemMessages?: readonly unknown[];
    renderUserMessageAsMarkdown?(message: unknown): boolean;
    internalInput?(content: string): InternalInput | undefined;
    turnId?(content: string): string | undefined;
  } = {},
) {
  const projectSystem = createSystemContextProjector(options.initialSystemMessages);
  let hasSystemContext =
    options.initialSystemMessages?.some(
      (message) =>
        typeof message === "object" &&
        message !== null &&
        Reflect.get(message, "role") === "system",
    ) ?? false;
  let activeStreamId: string | undefined;
  let streamingContentIndex: number | undefined;
  let streamIndex = 0;
  let userIndex = 0;
  let activeAssistantPartIds = new Set<string>();
  let lastAssistantPartIds: string[] = [];

  const nextStreamId = () => `stream-${++streamIndex}`;
  const project = (event: AgentSessionEvent): UiPart[] => {
    if (event.type === "message_start" && event.message.role === "user") {
      const content = textFromContent(event.message.content);
      const internal = options.internalInput?.(content);
      if (internal?._tag === "WorkboardDelivery")
        return [internalInputPart(internal, `live-user-${++userIndex}-context`)];
      if (internal?._tag === "SubagentCompletion")
        return [
          subagentCompletionPart(`live-user-${++userIndex}-custom`, content, internal.details),
        ];
      return partsFromMessage(
        event.message,
        `live-user-${++userIndex}`,
        false,
        undefined,
        options.renderUserMessageAsMarkdown?.(event.message) ?? false,
        undefined,
        interruptedAbort,
        internal,
        options.turnId?.(content),
      );
    }
    if (
      event.type === "message_start" &&
      (event.message.role === "custom" || event.message.role === "system")
    ) {
      const baseId = `live-context-${++userIndex}`;
      const initialSystemContext = event.message.role === "system" && !hasSystemContext;
      if (event.message.role === "system") hasSystemContext = true;
      const parts =
        event.message.role === "system"
          ? projectSystem(event.message, baseId, textFromContent(event.message.content))
          : partsFromMessage(event.message, baseId);
      // Named-section deduplication handles established context. Comparing every
      // patch with the current prompt would hide genuine full replacements.
      return initialSystemContext && options.currentSystemPrompt
        ? withoutRuntimeSystemPrompt(
            parts,
            options.currentSystemPrompt(),
            options.currentSystemTools?.(),
          )
        : parts;
    }
    if (event.type === "message_start" && event.message.role === "assistant") {
      activeStreamId = nextStreamId();
      streamingContentIndex = undefined;
      activeAssistantPartIds = new Set();
      return [];
    }
    if (event.type === "message_update") {
      activeStreamId ??= nextStreamId();
      const update = event.assistantMessageEvent;
      streamingContentIndex =
        update.type === "toolcall_start" ||
        update.type === "toolcall_delta" ||
        update.type === "thinking_start" ||
        update.type === "thinking_delta"
          ? update.contentIndex
          : undefined;
      const parts = partsFromMessage(
        event.message,
        activeStreamId,
        true,
        undefined,
        false,
        streamingContentIndex,
      );
      for (const part of parts) activeAssistantPartIds.add(part.id);
      return parts;
    }
    if (event.type === "message_end" && event.message.role === "assistant") {
      activeStreamId ??= nextStreamId();
      // Pi decides whether an error will retry immediately after message_end.
      // Defer its final live projection until the settled snapshot so an
      // intermediate failure never flashes in the transcript.
      const presentation = options.abortPresentation?.() ?? interruptedAbort;
      const parts =
        options.deferProviderErrors &&
        event.message.stopReason === "error" &&
        !(
          presentation.kind === "stopped" &&
          isCanceledAssistantRequest(event.message.stopReason, event.message.errorMessage)
        )
          ? []
          : partsFromMessage(
              event.message,
              activeStreamId,
              false,
              undefined,
              false,
              undefined,
              presentation,
            );
      for (const part of parts) activeAssistantPartIds.add(part.id);
      lastAssistantPartIds = [...activeAssistantPartIds];
      activeAssistantPartIds = new Set();
      activeStreamId = undefined;
      streamingContentIndex = undefined;
      return parts;
    }
    return [];
  };
  project.streamingParts = (message: unknown): UiPart[] => {
    if (!activeStreamId) return [];
    const parts = partsFromMessage(
      message,
      activeStreamId,
      true,
      undefined,
      false,
      streamingContentIndex,
    );
    for (const part of parts) activeAssistantPartIds.add(part.id);
    return parts;
  };
  project.takeLastAssistantPartIds = () => {
    const partIds = lastAssistantPartIds;
    lastAssistantPartIds = [];
    return partIds;
  };
  return project;
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
