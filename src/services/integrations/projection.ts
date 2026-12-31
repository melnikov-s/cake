import { Option, Schema, Struct } from "effect";
import type {
  IntegrationCapabilities,
  IntegrationInput,
  IntegrationMessage,
  IntegrationObservation,
  IntegrationPart,
  IntegrationSender,
  IntegrationSnapshot,
  SessionBinding,
} from "../../integration-sdk";
import {
  attachmentSchema,
  conversationSnapshotSchema,
  extensionUiEventSchema,
  integrationBuiltinSlashCommands,
  integrationSlashCommand,
  sessionUsageSchema,
  uiPartSchema,
  type ConversationSnapshot,
  type UiPart,
  type SessionUsage,
} from "../../contracts/conversations/session-contract";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { parseScheduledMessage } from "../../contracts/conversations/scheduled-message-envelope";
import {
  InternalInput,
  originalInputOf,
  widgetMessageOf,
} from "../../contracts/conversations/internal-input";
import { readMessageSender } from "../../contracts/conversations/message-sender";
import type { SessionCards } from "../../contracts/conversations/session-card";
import {
  isAutomaticInput,
  queuedAutomaticInputPart,
} from "../pi/runtime/internal-input-projection";
import { withCards } from "./cards";
import { readUnknownBy } from "./input-context";
import { withoutVoiceMarkers, withVoiceLine } from "./voice-guidance";

const decodeAttachments = Schema.decodeUnknownSync(Schema.Array(attachmentSchema));
const decodeInternalInput = Schema.decodeUnknownOption(InternalInput);

/** The native messages view is authoritative when supplied. A parts-only
 * adapter can still identify exact originals and settled assistant turns. */
export function integrationMessages(snapshot: IntegrationSnapshot): readonly IntegrationMessage[] {
  return originalMessages(snapshot).map((message) =>
    message.role === "assistant"
      ? { ...message, text: withoutVoiceMarkers(message.text) }
      : message,
  );
}
function originalMessages(snapshot: IntegrationSnapshot): readonly IntegrationMessage[] {
  if (snapshot.messages.length || !snapshot.parts) return snapshot.messages;
  return snapshot.parts.flatMap((part): IntegrationMessage[] => {
    if (
      part.kind !== "text" ||
      ("pendingIncoming" in part && part.pendingIncoming) ||
      ("deliveryState" in part && part.deliveryState)
    )
      return [];
    const turnId = part.responseToTurnIds?.length === 1 ? part.responseToTurnIds[0] : undefined;
    return [
      {
        id: part.entryId ?? part.id,
        role: part.role,
        ...(part.sender ? { sender: part.sender } : null),
        text: part.text,
        ...(turnId ? { turnId } : null),
        ...(part.requestedAt !== undefined ? { timestamp: part.requestedAt } : null),
      },
    ];
  });
}

const replyTo = (snapshot: IntegrationSnapshot, turnId: string) => {
  const answer = snapshot.parts?.findLast(
    (part) =>
      part.kind === "text" && part.role === "assistant" && part.responseToTurnIds?.includes(turnId),
  );
  return answer?.kind === "text" ? answer : undefined;
};

/** Every input that the reply to this one answers. */
export const answeredTurnIds = (snapshot: IntegrationSnapshot, turnId: string) =>
  replyTo(snapshot, turnId)?.responseToTurnIds;

/** A consumed receipt proves admission, never that a partial or failed reply finished. */
export function completedReply(snapshot: IntegrationSnapshot, turnId: string) {
  const answer = replyTo(snapshot, turnId);
  if (answer) return answer.status === "complete" ? answer.text : undefined;
  return snapshot.messages.findLast(
    (message) => message.role === "assistant" && message.turnId === turnId,
  )?.text;
}

/** What the agent said last, whether or not that answers an input. */
export const lastReply = (snapshot: IntegrationSnapshot) =>
  originalMessages(snapshot).findLast(
    ({ role, text }) => role === "assistant" && text.trim().length > 0,
  )?.text;

const noCards: SessionCards = new Map();

/**
 * Cake's commands that work here, then the integration's own, which win over Cake's with the same
 * name. An unusable suggestion is dropped, never the conversation that carried it.
 */
function slashCommands(
  integrationId: string,
  commands: IntegrationSnapshot["commands"] = [],
  capabilities: IntegrationCapabilities | undefined,
) {
  const projected = new Map<string, ReturnType<typeof integrationSlashCommand>>();
  for (const command of commands) {
    const parsed = integrationSlashCommand(integrationId, command);
    if (parsed && !projected.has(parsed.name)) projected.set(parsed.name, parsed);
  }
  return [
    ...integrationBuiltinSlashCommands(capabilities).filter(({ name }) => !projected.has(name)),
    ...projected.values(),
  ];
}

// A renderer projection is display data, not authority to manufacture a Cake
// admission, task link, interview, artifact action or coordinator memory state.
// Cards return only through withCards, from records Cake wrote itself.
function displayPart(value: UiPart): UiPart {
  const { pendingIncoming: _pending, ...part } = value;
  switch (part.kind) {
    case "tool":
      return Struct.omit(part, [
        "interview",
        "interviewResult",
        "artifactId",
        "artifactRevision",
        "artifactReference",
        "messageReference",
      ]);
    case "context":
      return Struct.omit(part, [
        "taskTodoId",
        "topic",
        "openedFrom",
        "openedReason",
        "subagentReport",
      ]);
    case "text": {
      const shown = Struct.omit(part, [
        "queuedInput",
        "deliveryState",
        "subagentReport",
        "backgroundInputId",
        "speechEnd",
        "agentSource",
        "quietTurn",
        "scheduled",
        "taskTodoId",
        "topicTitle",
        "topic",
        "crossSession",
        "original",
        "widgetMessage",
      ]);
      // Only a marker in the text itself makes a result. A claim to have one is not announced.
      return shown.voiceLine === "result" ? { ...shown, voiceLine: "display" } : shown;
    }
    default:
      return part;
  }
}
/** Only a user message has a sender. The names in it are other people's text. */
const senderField = (role: string, sender: IntegrationSender | undefined) => {
  const read = role === "user" ? readMessageSender(sender) : undefined;
  return read ? { sender: read } : null;
};
/** Checked before decoding, so that an unusable sender cannot cost the conversation. */
function withReadSender(part: IntegrationPart): IntegrationPart {
  if (part.kind !== "text" || !("sender" in part)) return part;
  const { sender, ...rest } = part;
  return { ...rest, ...senderField(part.role, sender) };
}
/** A message from another session arrives as text in Cake's own envelope. Integrations that
 * supply parts store it as they received it, so its session is read from the text, as it is for
 * plain messages, and never from a field the integration set. */
function withCrossSession(part: UiPart): UiPart {
  if (part.kind !== "text" || part.role !== "user") return part;
  const cross = parseCrossSessionMessage(part.text);
  return cross ? { ...part, text: cross.text, crossSession: cross.metadata } : part;
}
const displayUsage = (usage: SessionUsage) =>
  Struct.pick(usage, ["tokens", "cost", "context", "cache"]);

const shortened = (text: string) => (text.length > 80 ? `${text.slice(0, 79).trimEnd()}…` : text);
/** Says which waiting messages the agent may have read already. It goes when they do. */
function readUnknownNotice(queue: readonly IntegrationInput[]): UiPart[] {
  const unknown = queue.filter((item) => readUnknownBy(item) !== undefined);
  const [first] = unknown;
  if (!first) return [];
  const agent = readUnknownBy(first);
  const quoted = unknown.map(({ text, displayText = text }) => `“${shortened(displayText)}”`);
  const [your, was, waits, it] =
    unknown.length === 1
      ? ["your message", "was", "It waits in the queue and goes", "it"]
      : ["your messages", "were", "They wait in the queue and go", "them"];
  return [
    {
      kind: "notice",
      id: "cake-read-unknown",
      tone: "warning",
      title: `Cake can’t tell whether ${agent} read ${your}`,
      detail: `${quoted.join(", ")} ${was} sent before the turn ended. ${waits} out again ahead of your next message. Remove ${it} there if ${agent} already acted on ${it}.`,
    },
  ];
}

export function projectSnapshot(
  binding: SessionBinding,
  snapshot: IntegrationSnapshot,
  capabilities?: IntegrationCapabilities,
  workspacePath = "",
  queue: readonly IntegrationInput[] = [],
  cards: SessionCards = noCards,
): ConversationSnapshot {
  const { model, messages } = snapshot;
  const builtin = binding.integrationId === "pi";
  const parts =
    (builtin ? snapshot.parts : snapshot.parts?.map(withReadSender)) ??
    messages.map((message, index): UiPart => {
      const { role, id, text, turnId, sender } = message;
      if (role === "system" || role === "tool")
        return { kind: "context", id, title: role === "tool" ? "Tool" : "Context", text };
      const cross = role === "user" ? parseCrossSessionMessage(text) : undefined;
      return {
        kind: "text",
        id,
        entryId: id,
        role,
        ...senderField(role, sender),
        text: cross?.text ?? text,
        ...(cross ? { crossSession: cross.metadata } : null),
        ...(turnId ? (role === "user" ? { turnId } : { responseToTurnIds: [turnId] }) : null),
        status:
          role === "assistant" && snapshot.streaming && index === messages.length - 1
            ? "streaming"
            : "complete",
      };
    });
  // Projection IDs and input IDs have different owners. A tool may have the
  // same ID as its input, and a pending user row may already have a native ID.
  const queuedIds = new Set(queue.map((item) => item.turnId));
  const pendingUsers = new Set(
    messages
      .filter((item) => item.role === "user" && item.turnId && queuedIds.has(item.turnId))
      .map((item) => item.id),
  );
  const originals = queue.length
    ? parts.filter(
        (part) =>
          part.kind !== "text" ||
          part.role !== "user" ||
          !(
            queuedIds.has(("turnId" in part && part.turnId) || part.id) ||
            pendingUsers.has(part.entryId ?? part.id)
          ),
      )
    : parts;
  const decoded = Schema.decodeUnknownSync(conversationSnapshotSchema)({
    workspacePath,
    sessionFile: "",
    models: [],
    thinkingLevel: "off",
    availableThinkingLevels: [],
    diagnostics: [],
    commands: [],
    ...(snapshot.cursor ? { historyCursor: snapshot.cursor } : null),
    ...(builtin
      ? snapshot
      : {
          diagnostics: snapshot.diagnostics ?? [],
          commands: slashCommands(binding.integrationId, snapshot.commands, capabilities),
          ...(snapshot.usage ? { usage: displayUsage(snapshot.usage) } : null),
          ...(snapshot.extensionUi
            ? { extensionUi: Struct.pick(snapshot.extensionUi, ["title", "statuses"]) }
            : null),
        }),
    ...(model?.modelId
      ? {
          model: {
            provider: model.provider ?? "",
            id: model.modelId,
            name: model.name ?? model.modelId,
          },
        }
      : null),
    ...(snapshot.queuePaused !== undefined ? { queuePaused: snapshot.queuePaused } : null),
    ...(snapshot.stopsAfterStep !== undefined ? { stopsAfterStep: snapshot.stopsAfterStep } : null),
    parts: queue.length
      ? [
          ...originals,
          ...readUnknownNotice(queue),
          ...queue.map((item) => {
            const cross = parseCrossSessionMessage(item.text);
            const scheduled = parseScheduledMessage(item.text);
            const shown = item.displayText ?? item.text;
            const text =
              parseCrossSessionMessage(shown)?.text ?? parseScheduledMessage(shown)?.text ?? shown;
            const internal = Option.getOrUndefined(decodeInternalInput(item.metadata?.internal));
            const original = originalInputOf(internal);
            const widgetMessage = widgetMessageOf(internal);
            const row: Extract<UiPart, { kind: "text" }> = {
              kind: "text",
              id: `queue:${item.turnId}`,
              role: "user",
              text,
              status: "complete",
              ...(cross ? { crossSession: cross.metadata } : null),
              ...(scheduled ? { scheduled: scheduled.origin } : null),
              deliveryState: item.delivery === "steer" ? "steering" : "queued",
              queuedInput: {
                itemId: item.turnId,
                turnId: item.turnId,
                text,
                attachments: decodeAttachments(item.attachments ?? []),
                renderUserMessageAsMarkdown: item.metadata?.markdown === true,
                ...(original ? { original } : null),
                ...(widgetMessage ? { widgetMessage } : null),
              },
            };
            // What Cake sent by itself holds instructions for the agent, not a message to edit.
            return isAutomaticInput(internal) ? queuedAutomaticInputPart(internal, row) : row;
          }),
        ]
      : parts,
    sessionId: binding.sessionId,
    streaming: snapshot.streaming,
    ...(binding.integrationId === "pi"
      ? null
      : {
          integration: binding.integrationId,
          integrationCapabilities: capabilities ?? {},
          ...(model?.options ? { options: model.options } : null),
          ...(model?.effectiveOptions ? { effectiveOptions: model.effectiveOptions } : null),
          workspacePath,
          sessionFile: "",
        }),
  });
  if (builtin) return decoded;
  return {
    ...decoded,
    parts: decoded.parts.flatMap((part, index) =>
      index >= originals.length
        ? [part]
        : withCards(
            // Rows made from plain messages have nothing that the integration claims.
            withVoiceLine(snapshot.parts ? withCrossSession(displayPart(part)) : part),
            cards,
            binding.sessionId,
          ),
    ),
  };
}

const id = Schema.String;
export const PresentationEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("snapshot-updated"),
    snapshot: conversationSnapshotSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("part-updated"),
    sessionId: id,
    part: uiPartSchema,
  }),
  Schema.Struct({ type: Schema.Literal("part-removed"), sessionId: id, partId: id }),
  Schema.Struct({ type: Schema.Literal("streaming"), sessionId: id, streaming: Schema.Boolean }),
  Schema.Struct({
    type: Schema.Literal("usage-updated"),
    sessionId: id,
    usage: sessionUsageSchema,
    diagnostics: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  Schema.Struct({
    type: Schema.Literal("extension-ui"),
    sessionId: id,
    event: extensionUiEventSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("background-output"),
    sessionId: id,
    jobId: id,
    at: Schema.Number,
  }),
  Schema.Struct({
    type: Schema.Literal("turn-accepted"),
    sessionId: id,
    turnId: id,
    delivery: Schema.Literals(["prompt", "steer", "follow-up"]),
  }),
  Schema.Struct({
    type: Schema.Literal("turn-settled"),
    sessionId: id,
    turnId: id,
    outcome: Schema.Literals(["complete", "failed", "aborted"]),
    message: Schema.optionalKey(Schema.String),
    stopped: Schema.optionalKey(Schema.Boolean),
  }),
]);

export function projectActivity(
  sessionId: string,
  event: Exclude<
    IntegrationObservation,
    { type: "snapshot" | "snapshot-updated" | "lifecycle" | "disconnected" | "settled" }
  >,
  builtin: boolean,
) {
  const decoded = Schema.decodeUnknownSync(PresentationEvent)({
    ...event,
    ...(event.type === "part-updated" && !builtin ? { part: withReadSender(event.part) } : null),
    sessionId,
  });
  if (builtin) return decoded;
  switch (decoded.type) {
    case "part-updated":
      return { ...decoded, part: withVoiceLine(withCrossSession(displayPart(decoded.part))) };
    case "usage-updated":
      return { ...decoded, usage: displayUsage(decoded.usage) };
    case "extension-ui":
      if (decoded.event.kind === "companion-state")
        throw new Error("Companion actions are not integration display data");
      return decoded;
    case "snapshot-updated":
      throw new Error("Use a typed integration snapshot");
    default:
      return decoded;
  }
}
