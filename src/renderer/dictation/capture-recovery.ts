import { ClientError } from "../client/Client";
import { SpeechCaptureBacklogError } from "./speech-capture";

/** Dictation and voice mode reopen a microphone that dropped out after these waits. */
export const RECOVERY_DELAYS_MS = [500, 1500, 4000] as const;
/** Listening for this long proves that a recovery worked. */
export const HEALTHY_LISTENING_MS = 30_000;

/** A short name for a capture failure, safe to log. */
export const recoveryCode = (error: unknown): string => {
  if (error instanceof SpeechCaptureBacklogError) return "audio-backlog";
  if (error instanceof ClientError) return error.dictationFailure?.code ?? error.kind;
  if (error instanceof DOMException) {
    if (
      [
        "NotAllowedError",
        "NotFoundError",
        "NotReadableError",
        "SecurityError",
        "OverconstrainedError",
      ].includes(error.name)
    )
      return error.name;
  }
  return "unknown";
};
/** Failures that usually pass by themselves. */
export const recoverableCapture = new Set([
  "engine-timeout",
  "engine-exit",
  "engine-not-ready",
  "audio-backlog",
  "microphone-ended",
  "NotReadableError",
  "transport",
  "observation",
]);
