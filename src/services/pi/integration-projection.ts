import { Schema } from "effect";
import { toJsonValue } from "../../utils/to-json-value";
import type { ConversationSnapshot, UiPart } from "../../contracts/conversations/session-contract";
import type { IntegrationMessage, IntegrationSnapshot, Json, Options } from "../../integration-sdk";

/** Optional properties in a native projection can be explicitly undefined. Omit
 * them at the JSON boundary, without cloning already JSON-compatible events. */
export function piJson<A>(value: A): Json {
  if (Schema.is(Schema.Json)(value)) return value;
  return toJsonValue(value);
}

export function piOptions<A>(value: A): Options {
  if (Schema.is(Schema.JsonObject)(value)) return value;
  return Schema.decodeUnknownSync(Schema.JsonObject)(toJsonValue(value));
}

export function piMessages(parts: readonly UiPart[]): readonly IntegrationMessage[] {
  const messages: IntegrationMessage[] = [];
  for (const part of parts) {
    if (part.kind === "text") {
      if (part.pendingIncoming || part.draft || part.deliveryState) continue;
      const turnId = part.responseToTurnIds?.length === 1 ? part.responseToTurnIds[0] : undefined;
      messages.push({
        id: part.entryId ?? part.id,
        role: part.role,
        text: part.text,
        ...(turnId ? { turnId } : null),
        ...(part.requestedAt !== undefined ? { timestamp: part.requestedAt } : null),
      });
    } else if (part.kind === "tool") {
      messages.push({ id: part.id, role: "tool", text: part.output ?? part.name });
    } else if (part.kind === "context") {
      messages.push({ id: part.id, role: "system", text: part.text });
    }
  }
  return messages;
}

/** The Pi renderer projection already implements the rich part contract. Keep
 * its stable rows (including queue rows and native-only metadata) intact; the
 * messages list is the text view, never an additional set of display rows. */
export function piSnapshot(snapshot: ConversationSnapshot): IntegrationSnapshot {
  const { model, ...view } = snapshot;
  return {
    ...view,
    messages: piMessages(snapshot.parts),
    ...(snapshot.historyCursor ? { cursor: snapshot.historyCursor } : null),
    ...(model
      ? {
          model: {
            provider: model.provider,
            modelId: model.id,
            name: model.name,
            options: {
              thinkingLevel: snapshot.thinkingLevel,
              fastMode: snapshot.fastMode ?? false,
            },
          },
        }
      : null),
  };
}
