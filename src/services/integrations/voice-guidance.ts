import { Predicate } from "effect";
import type { UiPart } from "../../contracts/conversations/session-contract";
import {
  addPlaybackObservation,
  addResponseModeReminder,
  type ResponseStyle,
} from "../../contracts/conversations/response-mode-reminders";
import type { RuntimeRecoveryInput } from "../storage/RuntimeRecoveryStorage";
import { projectVoiceLines } from "../pi/runtime/voice-reply";

/**
 * Tells the agent how to answer when the user turns voice mode on or off, and what the user has
 * heard so far. It goes after the user's words in the message itself, because a change to the
 * system prompt would lose the prompt cache. `userText` keeps it out of the user's own message.
 */
export function withVoiceGuidance<Input extends RuntimeRecoveryInput>(
  input: Input,
  told: ResponseStyle,
) {
  const { responseMode, internal, text } = input;
  // A command works only if nothing is added to it. Automatic messages keep the current mode.
  if (
    responseMode === undefined ||
    text.startsWith("/") ||
    (internal !== undefined && internal._tag !== "UserWithReminders")
  )
    return { input, guidance: undefined };
  const { mode, playback } = Predicate.isString(responseMode)
    ? { mode: responseMode, playback: undefined }
    : responseMode;
  const guidance = mode === told ? undefined : mode;
  const guided = addPlaybackObservation(
    guidance ? addResponseModeReminder(text, guidance) : text,
    playback,
  );
  if (guided === text) return { input, guidance: undefined };
  return {
    input: {
      ...input,
      text: guided,
      internal: {
        ...(internal ?? { _tag: "UserWithReminders", notices: [] }),
        text: guided,
        userText: internal?.userText ?? text,
      },
    },
    guidance,
  };
}

const marker = /\[\[cake:(?:answer|ack|result|display)\]\]/;

const voiceLineOf = (text: string, streaming: boolean) =>
  // A marker split between two parts stays as it is. The speech projection stops there.
  text.includes("[") && (streaming || marker.test(text))
    ? projectVoiceLines([{ type: "text", text }], streaming).get(0)
    : undefined;

/** An assistant's text without voice markers. */
export const withoutVoiceMarkers = (text: string) => voiceLineOf(text, false)?.text ?? text;

/**
 * Reads the voice markers in one row. A row that is only a marker so far stays, without text, so
 * that the speech projection knows where speech ended if the agent goes on in another row.
 */
export function withVoiceLine(part: UiPart): UiPart {
  if (part.kind !== "text" || part.role !== "assistant") return part;
  const line = voiceLineOf(part.text, part.status === "streaming");
  return line ? { ...part, ...line } : part;
}
