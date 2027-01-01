import { Effect, Predicate, Schema } from "effect";
import { quotedTitle } from "../../contracts/cake-chats/chat-memory-prompt";
import { isOpenedSubject, type InternalInput } from "../../contracts/conversations/internal-input";
import { messageReference, sessionLink } from "../../contracts/conversations/message-reference";
import type { ConversationResponseMode } from "../../contracts/conversations/response-mode-reminders";
import { subagentTaskTitle } from "../../contracts/subagents/subagent-presentation";
import { subagentLink } from "../../contracts/subagents/subagent-reference";
import { VOICE_LEASE_MS } from "../../contracts/speech/voice-mode-data";
import type { ChatVoice } from "../../services/cake-chats/ChatVoicePresence";
import { isTopicHumanInput } from "../../services/pi/runtime/internal-input-projection";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { SubagentStorage } from "../../services/storage/SubagentStorage";
import { list as listTodos } from "../projects/projectTodos";
import { todoScopeOf } from "./chatMemory";
import { receivedMessages } from "./chatAgentMessages";

/** Voice mode that is turned off again within this time changes nothing. */
export const VOICE_SETTLE_MS = 1_000;
/** A pause this long is not a breath between two sentences. */
export const VOICE_QUIET_MS = 5_000;
/** A session with the voice instructions still answers what arrives by itself for this long. */
export const VOICE_GRACE_MS = 60_000;

/** Who wrote a message, and how. Reports, other agents and schedules are automatic. */
export type MessageVoice = "spoken" | "typed" | "automatic";

export const responseStyle = (mode: ConversationResponseMode | undefined) =>
  mode === undefined || Predicate.isString(mode) ? mode : mode.mode;

const SpokenMode = Schema.Union([
  Schema.Literal("voice"),
  Schema.Struct({ mode: Schema.Literal("voice") }),
]);
export const messageVoice = (input: {
  readonly text: string;
  readonly internal?: InternalInput | undefined;
  readonly responseMode?: unknown;
}): MessageVoice => {
  if (!isOpenedSubject(input.internal) && !isTopicHumanInput(input.text, input.internal))
    return "automatic";
  return Schema.is(SpokenMode)(input.responseMode) ? "spoken" : "typed";
};

/**
 * Whether the session that answers needs the voice instructions. Turning voice mode off changes
 * nothing until the user types, so that switching off and on again starts no new session.
 */
export function needsVoiceInstructions(input: {
  readonly voice: ChatVoice;
  readonly message: MessageVoice;
  readonly current: boolean;
  readonly now: number;
}) {
  const { voice, message, current, now } = input;
  if (voice.since !== undefined || message === "spoken") return true;
  if (message === "typed") return false;
  return current && voice.endedAt !== undefined && now - voice.endedAt < VOICE_GRACE_MS;
}

/** How long a message that nobody spoke or typed still has to wait. */
export function voiceHold({ since, quietSince }: ChatVoice, now: number) {
  if (since === undefined) return 0;
  return quietSince === undefined ? VOICE_LEASE_MS : Math.max(0, quietSince + VOICE_QUIET_MS - now);
}

/** What a user message in voice mode needs besides its subject. */
export function voiceNote(input: {
  readonly address: string;
  readonly turnId: string;
  /** Messages that wait until the user is quiet. */
  readonly held: readonly {
    readonly turnId: string;
    readonly text: string;
    readonly internal?: InternalInput;
  }[];
}) {
  const { address, turnId, held } = input;
  const waiting = held.map((item) => {
    const from = receivedMessages(address, item).find(({ agentTitle }) => agentTitle)?.agentTitle;
    return from ? quotedTitle(from) : "an update from Cake";
  });
  return `<cake-voice>Ref of this message: ${messageReference(address, turnId)}${
    waiting.length
      ? `\n${waiting.length} waiting until the user is quiet, from: ${[...new Set(waiting)].join(", ")}`
      : ""
  }</cake-voice>`;
}

/** The work that runs for a chat and what waits for the user, for a session that starts to talk. */
export const voiceBriefing = Effect.fn("ChatVoice.briefing")(
  function* (chatId: string) {
    const families = yield* (yield* SessionFamilyStorage).state();
    const workers = yield* (yield* SubagentStorage).list();
    const scope = yield* todoScopeOf(chatId);
    const todos = scope === undefined ? [] : (yield* listTodos(scope)).items;
    const sessions = new Map(
      families.turns
        .filter(
          ({ senderSessionId, outcome, reported }) =>
            senderSessionId === chatId && !outcome && !reported,
        )
        .map(({ sessionId }) => [
          sessionId,
          families.spawnedSessions.find((session) => session.sessionId === sessionId)?.title,
        ]),
    );
    const running = [
      ...[...sessions].map(
        ([sessionId, title]) =>
          `- session ${title ? quotedTitle(title) : "without a title"}: ${sessionLink(sessionId)}`,
      ),
      ...workers
        .filter(
          ({ parentSessionId, status }) =>
            parentSessionId === chatId && (status === "queued" || status === "running"),
        )
        .map(
          ({ handleId, title, task }) =>
            `- subagent ${quotedTitle(title ?? subagentTaskTitle(task))}: ${subagentLink(chatId, handleId)}`,
        ),
    ];
    const waiting = todos
      .filter(
        ({ state, needsAttention, snoozedUntil }) =>
          state === "open" && needsAttention && !snoozedUntil,
      )
      .map(
        ({ id, title, attentionReason }) =>
          `- ${id} ${quotedTitle(title)}${attentionReason ? `: ${quotedTitle(attentionReason)}` : ""}`,
      );
    yield* Effect.annotateCurrentSpan({ running: running.length, waiting: waiting.length });
    return [
      "### Work that is running",
      ...(running.length ? running : ["- none"]),
      "### Needs the user",
      ...(waiting.length ? waiting : ["- nothing"]),
    ].join("\n");
  },
  // The user can talk without it.
  Effect.catch((cause) =>
    Effect.logWarning("Could not read what runs for a chat", cause).pipe(
      Effect.as("Cake could not read which work is running and what needs the user."),
    ),
  ),
);
