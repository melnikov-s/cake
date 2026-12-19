import { Schema } from "effect";
import type {
  IntegrationCapabilities,
  IntegrationInput,
  IntegrationSnapshot,
  SessionBinding,
} from "../../integration-sdk";
import {
  conversationSnapshotSchema,
  extensionUiEventSchema,
  sessionUsageSchema,
  uiPartSchema,
  type ConversationSnapshot,
  type UiPart,
} from "../../contracts/conversations/session-contract";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";

export function projectSnapshot(
  binding: SessionBinding,
  snapshot: IntegrationSnapshot,
  capabilities?: IntegrationCapabilities,
  workspacePath = "",
  queue: readonly IntegrationInput[] = [],
): ConversationSnapshot {
  const { model, messages, presentation } = snapshot;
  const parts =
    presentation?.parts ??
    messages.map((message, index): UiPart => {
      const { role, id, text, turnId } = message;
      if (role === "system" || role === "tool")
        return { kind: "context", id, title: role === "tool" ? "Tool" : "Context", text };
      const cross = role === "user" ? parseCrossSessionMessage(text) : undefined;
      return {
        kind: "text",
        id,
        entryId: id,
        role,
        text: cross?.text ?? text,
        ...(cross ? { crossSession: cross.metadata } : null),
        ...(role === "assistant" && turnId ? { responseToTurnIds: [turnId] } : null),
        status:
          role === "assistant" && snapshot.streaming && index === messages.length - 1
            ? "streaming"
            : "complete",
      };
    });
  return Schema.decodeUnknownSync(conversationSnapshotSchema)({
    workspacePath,
    sessionFile: "",
    models: [],
    thinkingLevel: "off",
    availableThinkingLevels: [],
    diagnostics: [],
    commands: [],
    ...(model?.modelId
      ? { model: { provider: model.provider ?? "", id: model.modelId, name: model.modelId } }
      : null),
    ...(snapshot.cursor ? { historyCursor: snapshot.cursor } : null),
    ...presentation,
    ...(snapshot.queuePaused !== undefined ? { queuePaused: snapshot.queuePaused } : null),
    parts:
      queue.length && Array.isArray(parts)
        ? [
            ...parts,
            ...queue.map((item) => {
              const cross = parseCrossSessionMessage(item.text);
              const text = cross?.text ?? item.text;
              return {
                kind: "text",
                id: item.turnId,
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
          workspacePath,
          sessionFile: "",
        }),
  });
}

const id = Schema.String;
export const PresentationEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("snapshot-updated"), snapshot: conversationSnapshotSchema }),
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
