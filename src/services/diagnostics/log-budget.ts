import { diagnosticId } from "./responsiveness-diagnostics";
import type { SafeFields } from "../../contracts/diagnostics/saved-trace";

export const logLimits = {
  backups: 3,
  operational: 2 * 1024 * 1024,
  shutdown: 256 * 1024,
  record: 64 * 1024,
  pending: 256 * 1024,
};

/** One day's allowance fits in one file. Its mtime and size survive a restart without
 * any counter writes. Roll on the first actual write of a new UTC day, never on idle. */
export const diskDay = (time = Date.now()) => Math.floor(time / 86_400_000);

/** Before Logger.batched: it otherwise retains every message until the next flush.
 * Never retain the event, fiber, or a caller's object. */
export function logAdmission() {
  const recent = new Map<string, number>();
  return (event: string | undefined, fields: SafeFields, level: string, now: number) => {
    // These already have a separate browser/desktop quota. Don't hide transitions,
    // including A → B → A and rapid exit/restart with a reused PID.
    if (
      fields.source === "browser" ||
      fields.source === "desktop" ||
      event?.startsWith("Agent process ") ||
      event?.startsWith("Session turn ") ||
      event === "Session runtime closed" ||
      event === "Session runtime opened" ||
      event === "Session stop requested" ||
      event === "Session disconnected" ||
      event === "Session resolved" ||
      event === "Session restored" ||
      event === "Session deleted" ||
      event?.startsWith("Merge ") ||
      event?.startsWith("Cake landing") ||
      event === "Cake renderer lifecycle" ||
      event === "Cake startup" ||
      event === "Saved an operation trace"
    )
      return true;
    const dictation = event?.toLowerCase().includes("dictation");
    // A launch preload and the first capture can share the load. Retain both
    // completions so that either attempt ID still reconstructs startup.
    if (
      event === "Dictation step" &&
      fields.step === "model-load-finished" &&
      fields.reason === "launch"
    )
      return true;
    if (
      event === "Dictation step" &&
      ["focus-ignored", "voice-pause-reset", "voice-final", "voice-submit"].includes(
        String(fields.step),
      )
    )
      return false;
    // Do not include changing elapsed times, attempt IDs or trace IDs in the key.
    const key = diagnosticId(
      JSON.stringify([
        level,
        event,
        fields.sessionId,
        fields.phase,
        fields.step,
        fields.reason,
        fields.stage,
        fields.code,
        fields.outcome,
        fields.passedSpeech,
      ]),
    );
    const previous = recent.get(key);
    const interval = dictation && level === "INFO" ? 300_000 : 60_000;
    if (previous !== undefined && now >= previous && now - previous < interval) return false;
    recent.delete(key);
    if (recent.size === 256) recent.delete(recent.keys().next().value!);
    recent.set(key, now);
    return true;
  };
}
