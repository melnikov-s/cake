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
  | "model-changed"
  | "cache-expired"
  | "context-limit"
  | "instructions-closed"
  | "voice-entered"
  | "voice-left"
>;

/** What makes a chat change its session. */
export type SessionModel = Pick<
  ChatConfiguration,
  "integration" | "provider" | "modelId" | "preset"
>;

/**
 * What a chat leaves free below the model's window, so that a step that starts under the limit
 * still fits. Claude Code refuses a request within 23,000 tokens of the window, and one large tool
 * result adds up to 25,000. A small window gives up a quarter instead, or little would be left.
 */
const roomForOneStep = (contextWindow: number) => Math.min(50_000, Math.ceil(contextWindow / 4));

/** What the model holds. Only this ends a reply that still works. */
export const modelContextLimit = (contextWindow: number | undefined) =>
  contextWindow ? contextWindow - roomForOneStep(contextWindow) : Infinity;

/**
 * The configured limit, or less if the model holds less. It decides only between turns, so a reply
 * that crosses the configured limit still ends in its session.
 */
export const activeContextLimit = (configured: number | undefined, contextWindow?: number) =>
  Math.min(configured ?? DEFAULT_CAKE_CHAT_CONTEXT_LIMIT_TOKENS, modelContextLimit(contextWindow));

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
  /** Its context still has a skill or temporary instruction that was closed. */
  readonly hasClosedInstructions: boolean;
  /** Whether it has the instructions for voice mode, and whether the message needs them. */
  readonly voice?: { readonly current: boolean; readonly wanted: boolean };
  readonly now: number;
}): SessionEnd | undefined {
  const { snapshot, started, wanted, configuredLimit, hasClosedInstructions, voice, now } = input;
  if (started && wanted && !sameModel(started, wanted)) return "model-changed";
  if (voice && voice.current !== voice.wanted) return voice.wanted ? "voice-entered" : "voice-left";
  const { context, cache } = snapshot.usage ?? {};
  if (promptCachePrediction(snapshot.parts, started ?? wanted, now, cache)?.state === "likely-cold")
    return "cache-expired";
  if (
    context?.tokens &&
    context.tokens >= activeContextLimit(configuredLimit, context.contextWindow)
  )
    return "context-limit";
  return hasClosedInstructions ? "instructions-closed" : undefined;
}
