import { Schema, Struct } from "effect";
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
  conversationSnapshotSchema,
  extensionUiEventSchema,
  integrationSlashCommand,
  sessionUsageSchema,
  toolPruneSlashCommands,
  uiPartSchema,
  type ConversationSnapshot,
  type UiPart,
  type SessionUsage,
} from "../../contracts/conversations/session-contract";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { readMessageSender } from "../../contracts/conversations/message-sender";
import type { SessionCards } from "../../contracts/conversations/session-card";
import { withCards } from "./cards";

/** The native messages view is authoritative when supplied. A parts-only
 * adapter can still identify exact originals and settled assistant turns. */
export function integrationMessages(snapshot: IntegrationSnapshot): readonly IntegrationMessage[] {
  if (snapshot.messages.length || !snapshot.parts) return snapshot.messages;
  return snapshot.parts.flatMap((part): IntegrationMessage[] => {
    if (
      part.kind !== "text" ||
      ("pendingIncoming" in part && part.pendingIncoming) ||
      ("draft" in part && part.draft) ||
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

/** A consumed receipt proves admission, never that a partial or failed reply finished. */
export function completedReply(snapshot: IntegrationSnapshot, turnId: string) {
  const answer = snapshot.parts?.findLast(
    (part) =>
      part.kind === "text" && part.role === "assistant" && part.responseToTurnIds?.includes(turnId),
  );
  if (answer?.kind === "text") return answer.status === "complete" ? answer.text : undefined;
  return snapshot.messages.findLast(
    (message) => message.role === "assistant" && message.turnId === turnId,
  )?.text;
}

const noCards: SessionCards = new Map();

/**
 * Cake's Tool Prune if the integration can do it, then the integration's own commands, which win
 * over it. An unusable suggestion is dropped, never the conversation that carried it.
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
    ...(capabilities?.toolPrune
      ? toolPruneSlashCommands.filter(({ name }) => !projected.has(name))
      : []),
    ...projected.values(),
  ];
}

// A renderer projection is display data, not authority to manufacture a Cake
// admission, task link, interview, artifact action or coordinator memory state.
// Cards return only through withCards, from records Cake wrote itself.
function displayPart(value: UiPart): UiPart {
  const { pendingIncoming: _pending, sideChatImport: _import, taskFocus: _focus, ...part } = value;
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
      return Struct.omit(part, ["taskTodoId"]);
    case "text":
      return Struct.omit(part, [
        "queuedInput",
        "draft",
        "deliveryState",
        "subagentReport",
        "backgroundInputId",
        "speechEnd",
        "agentSource",
        "scheduled",
        "taskTodoId",
        "topicTitle",
        "topic",
        "projectChatInput",
        "taskAttributionPending",
        "crossSession",
      ]);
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
        ...(role === "assistant" && turnId ? { responseToTurnIds: [turnId] } : null),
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
    parts: queue.length
      ? [
          ...originals,
          ...queue.map((item) => {
            const cross = parseCrossSessionMessage(item.text);
            const text = item.displayText ?? cross?.text ?? item.text;
            return {
              kind: "text",
              id: `queue:${item.turnId}`,
              role: "user",
              text,
              status: "complete",
              ...(cross ? { crossSession: cross.metadata } : null),
              deliveryState: item.delivery === "steer" ? "steering" : "queued",
              queuedInput: {
                itemId: item.turnId,
                turnId: item.turnId,
                text,
                attachments: item.attachments ?? [],
                renderUserMessageAsMarkdown: item.metadata?.markdown === true,
              },
            };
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
  if (builtin || !snapshot.parts) return decoded;
  return {
    ...decoded,
    parts: decoded.parts.flatMap((part, index) =>
      index >= originals.length
        ? [part]
        : withCards(withCrossSession(displayPart(part)), cards, binding.sessionId),
    ),
  };
}

const id = Schema.String;
export const PresentationEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("snapshot-updated"),
    snapshot: conversationSnapshotSchema,
    projectionRevision: Schema.optionalKey(Schema.Number),
  }),
  Schema.Struct({
    type: Schema.Literal("part-updated"),
    sessionId: id,
    part: uiPartSchema,
    projectionRevision: Schema.optionalKey(Schema.Number),
  }),
  Schema.Struct({ type: Schema.Literal("part-removed"), sessionId: id, partId: id }),
  Schema.Struct({ type: Schema.Literal("streaming"), sessionId: id, streaming: Schema.Boolean }),
  Schema.Struct({
    type: Schema.Literal("usage-updated"),
    projectionRevision: Schema.optionalKey(Schema.Number),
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
      return { ...decoded, part: withCrossSession(displayPart(decoded.part)) };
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
