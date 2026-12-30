import { Effect, Predicate, Schema } from "effect";
import type { ArtifactLineageId } from "../../contracts/artifacts/artifact-lineage";
import { isCakeChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import { WidgetTemplateCheck, WidgetTemplateUpdate } from "../../contracts/widgets/widget-template";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";
import * as artifactCommands from "../artifacts/artifactCommands";

const command = "widgets.update-from-template";

interface Target {
  readonly lineageId: ArtifactLineageId;
  /** The chat that shows the widget. Its skills and links count. */
  readonly sessionId: string;
}

/** Integrations return a command's name beside its result; Pi returns the result alone. */
const resultOf = (json: JsonValue) =>
  Predicate.isObject(json) && json.command === command ? json.result : json;

/**
 * The comparison behind the Update button. It never opens a chat: that would start programs and
 * bring back removed worktrees, only to look.
 */
export const check = Effect.fn("WidgetTemplateUpdates.check")(function* ({
  lineageId,
  sessionId,
}: Target) {
  const chat = yield* (yield* CakeSessionRuntimes).acquireSession(sessionId);
  const input = { lineageId, check: true };
  const json = isCakeChatSessionId(sessionId)
    ? (yield* chat.callCakeTool(command, input)).json
    : yield* chat.callCakeOperation(command, input);
  return yield* Schema.decodeUnknownEffect(WidgetTemplateCheck)(resultOf(json));
}, Effect.scoped);

/** The user's click on Update: exactly what the command does for an agent of that chat. */
export const update = Effect.fn("WidgetTemplateUpdates.update")(function* ({
  lineageId,
  sessionId,
}: Target) {
  const json = yield* artifactCommands.invoke(
    command,
    { lineageId },
    { artifactId: lineageId, callingSessionId: sessionId },
  );
  return yield* Schema.decodeUnknownEffect(WidgetTemplateUpdate)(resultOf(json));
});
