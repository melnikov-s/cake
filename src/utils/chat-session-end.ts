import { DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS } from "../contracts/cake-chats/cake-chat-preferences";
import type { ChatSource } from "../contracts/cake-chats/chat-memory";
import type {
  ChatConfiguration,
  ConversationSnapshot,
} from "../contracts/conversations/session-contract";
import { promptCachePrediction } from "./prompt-cache-prediction";

/** Why a chat goes on in a new session. This is its only kind of compaction. */
export type SessionEnd = Extract<
  ChatSource["reason"],
  "model-changed" | "cache-expired" | "context-limit"
>;

type SessionModel = Pick<ChatConfiguration, "integration" | "provider" | "modelId" | "preset">;

/** The configured limit never exceeds what the model can hold. */
export const activeContextLimit = (configured: number | undefined, contextWindow?: number) =>
  Math.min(configured ?? DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS, contextWindow || Infinity);

/** Reasoning and speed do not matter here: they change neither the prompt nor its cache. */
export const sameModel = (left: SessionModel, right: SessionModel) =>
  (left.integration ?? "pi") === (right.integration ?? "pi") &&
  left.provider === right.provider &&
  left.modelId === right.modelId &&
  left.preset?.promptFile === right.preset?.promptFile;

/** Decides, when a message is about to run, whether the current session can take it. */
export function sessionEnd(input: {
  readonly snapshot: Pick<ConversationSnapshot, "parts" | "usage">;
  /** The model the session runs on. Unknown for one that Cake did not start itself. */
  readonly started: SessionModel | undefined;
  readonly wanted: SessionModel | undefined;
  readonly configuredLimit: number | undefined;
  readonly now: number;
}): SessionEnd | undefined {
  const { snapshot, started, wanted, configuredLimit, now } = input;
  if (started && wanted && !sameModel(started, wanted)) return "model-changed";
  const { context, cache } = snapshot.usage ?? {};
  if (promptCachePrediction(snapshot.parts, started ?? wanted, now, cache)?.state === "likely-cold")
    return "cache-expired";
  if (
    context?.tokens &&
    context.tokens >= activeContextLimit(configuredLimit, context.contextWindow)
  )
    return "context-limit";
  return undefined;
}
