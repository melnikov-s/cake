import { closeSync, openSync, readSync } from "node:fs";
import { Option, Schema } from "effect";
import type { SafeFields } from "../../contracts/diagnostics/saved-trace";
import { diagnosticId } from "./responsiveness-diagnostics";

export const logLimits = {
  backups: 3,
  operational: 2 * 1024 * 1024,
  shutdown: 256 * 1024,
  record: 64 * 1024,
  pending: 256 * 1024,
  /** Kept free so that reaching the daily limit can itself be recorded. */
  notice: 256,
};

const DAY_MS = 86_400_000;
export const diskDay = (time = Date.now()) => Math.floor(time / DAY_MS);
export const diskDayStart = (day: number) => day * DAY_MS;

/** Title of the line that says what the log leaves out for the rest of its UTC day. */
export const LOG_LIMIT_REACHED = "Cake log limit reached";

const decodeFirstLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ timestamp: Schema.String })),
);

/** The UTC day a log file belongs to. Files roll on the first write of a new day, so its first
 * line tells, and its size is what that day has used, also after a restart. The mtime does not
 * tell: a file from before daily rolling holds many days, and must not be charged to today. */
export function logFileDay(file: string): number | undefined {
  try {
    const descriptor = openSync(file, "r");
    try {
      const head = Buffer.alloc(logLimits.record);
      const length = readSync(descriptor, head, 0, head.length, 0);
      const line = head.toString("utf8", 0, length).split("\n", 1)[0];
      const at = Date.parse(Option.getOrUndefined(decodeFirstLine(line))?.timestamp ?? "");
      return Number.isNaN(at) ? undefined : diskDay(at);
    } finally {
      closeSync(descriptor);
    }
  } catch {
    return undefined;
  }
}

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
      event === "Saved an operation trace" ||
      // Each pause has times of its own, and only a speaking user makes them.
      (event === "Voice mode" && fields.step === "speech-end")
    )
      return true;
    // Turning the microphone off and on again is what a person does when it does not hear them.
    // Collapsed, exactly those attempts would be missing. Noise can repeat the other two.
    if (event === "Voice mode" && fields.outcome !== "empty" && fields.outcome !== "ignored")
      return true;
    if (
      event === "Dictation step" &&
      ["start-requested", "cancelled", "ended"].includes(String(fields.step))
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
