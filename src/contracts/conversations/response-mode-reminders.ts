import { Predicate, Schema } from "effect";

/** Captured at submission, including while Pi holds a queued input. Not a new session. */
export const VoicePlayback = Schema.Struct({
  status: Schema.Literals(["interrupted", "working", "playing", "completed", "unknown"]),
  kind: Schema.Literals(["ack", "answer", "result", "prose"]),
  phrases: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 99999 })),
  partial: Schema.Boolean,
});
export interface VoicePlayback extends Schema.Schema.Type<typeof VoicePlayback> {}

export const MAX_MISSED_LINES = 10;
const MISSED_LINE_LIMIT = 160;
/** The beginning of a spoken line, as a name for it. It cannot end the reminder that quotes it. */
export function missedLine(text: string) {
  const line = text.replace(/[<>"\s]+/g, " ").trim();
  return line.length > MISSED_LINE_LIMIT
    ? `${line.slice(0, MISSED_LINE_LIMIT - 1).trimEnd()}…`
    : line;
}
/** What the agent meant to say and the user did not hear in full, for example a skipped result. */
const MissedLines = Schema.Array(
  Schema.String.check(Schema.isMaxLength(MISSED_LINE_LIMIT), Schema.isPattern(/^[^<>"\n]+$/)),
).check(Schema.isMaxLength(MAX_MISSED_LINES));

// Only a submission can carry a playback observation. History recovers the *mode*, never the observation.
export const ResponseStyle = Schema.Literals(["text", "voice"]);
export type ResponseStyle = typeof ResponseStyle.Type;
export const ConversationResponseMode = Schema.Union([
  ResponseStyle,
  Schema.Struct({
    mode: ResponseStyle,
    playback: Schema.optionalKey(VoicePlayback),
    missed: Schema.optionalKey(MissedLines),
  }),
]);
export type ConversationResponseMode = typeof ConversationResponseMode.Type;

/**
 * What the agent was last told. `forgotten`: compaction dropped the voice guidance from its context,
 * but the summary can still say that voice mode is on.
 */
export const ToldResponseStyle = Schema.Literals(["text", "voice", "forgotten"]);
export type ToldResponseStyle = typeof ToldResponseStyle.Type;

export const forgetResponseStyle = (told: ToldResponseStyle): ToldResponseStyle =>
  told === "text" ? told : "forgotten";

/** What a message must tell the agent. One without a mode of its own keeps the current mode. */
export function neededResponseStyle(
  told: ToldResponseStyle,
  mode: ResponseStyle | undefined,
): ResponseStyle | undefined {
  if (mode === undefined) return told === "forgotten" ? "voice" : undefined;
  return mode === told ? undefined : mode;
}

// Exact historical text remains a valid boundary for projection, queue recovery and pruning.
const originalVoice = `<system-reminder>
Cake response mode: voice. You are in a spoken conversation in the existing session.
Reply briefly and naturally in plain spoken prose. Explain simply, and ask a short follow-up when useful.
Keep using the current model, context, skills and tools. Put code in fenced blocks and detailed tables in chat; do not recite them. Briefly tell the user when details are in chat.
Only assistant prose is spoken; thinking and tool output are not. Do not claim the user heard interrupted speech. Prefer a short answer first, with more detail on request.
</system-reminder>`;

// The wording before the lead-in was a rule for every agent. Saved chats have it, so never edit it.
const formerVoiceReminder = (delegation: string, delay: string) => `<system-reminder>
Cake response mode: voice. Keep the same agent, context and tools.
${delegation}Reply briefly and naturally. Lead with the answer in one or two short sentences, then pause for discussion. Ask one real question if useful, not a stock follow-up. Give depth when asked.
After any required Cake metadata, start each reply with [[cake:answer]] followed on the SAME line by what to say. That line also appears in chat. Everything after the first newline is display only: add readable details, links and fenced code there without repeating yourself. For a silent update use [[cake:display]] instead.
${delay}Don't narrate tools. For a relevant background result use [[cake:result]] with the subject and finding. Never assume playback was heard or that an interruption cancels work.
</system-reminder>`;

export const formerVoiceReminders = [
  originalVoice,
  formerVoiceReminder(
    "",
    "For a delay, use [[cake:ack]] with one specific, truthful sentence before work if helpful. ",
  ),
  formerVoiceReminder(
    "Answer from what you know or after at most one quick call. Do one-call actions yourself, such as changing a known setting or starting a session. Hand everything longer to subagents.start at once, say in one sentence what you started and end the turn, so that the user can go on talking.\n",
    "",
  ),
];

const voiceReminder = (delegation = "") => `<system-reminder>
Cake response mode: voice. Keep the same agent, context and tools.
Reply briefly and naturally. Lead with the answer in one or two short sentences, then pause for discussion. Ask one real question if useful, not a stock follow-up. Give depth when asked.
After any required Cake metadata, start each reply with [[cake:answer]] followed on the SAME line by what to say. That line also appears in chat. Everything after the first newline is display only: add readable details, links and fenced code there without repeating yourself. For a silent update use [[cake:display]] instead.
When the user's message needs a tool, even a quick one, start with [[cake:ack]] and one short, natural, truthful sentence on what you are about to do. Make the first call at once, in the same message. The user hears the line while the call runs, so never say there that something has started or worked. Don't narrate later calls unless something meaningful changes. Without a tool, just answer.
${delegation}For a relevant background result use [[cake:result]] with the subject and finding. Never assume playback was heard or that an interruption cancels work.
</system-reminder>`;

export const responseModeReminders = {
  /** For an agent without subagents. */
  voice: voiceReminder(),
  delegatingVoice: voiceReminder(
    "Answer from what you know or after at most one quick call. Do one-call actions yourself, such as changing a known setting or starting a session. Hand everything longer to subagents.start at once and end the turn once it has started, so that the user can go on talking. If you start a subagent or session after another call, say so first in a new [[cake:ack]] line. After a successful start, add only a short [[cake:display]] line. If it failed, say so with [[cake:answer]].\n",
  ),
  text: `<system-reminder>
Cake response mode: text. Use normal text-oriented replies; previous voice-mode guidance no longer applies to this input.
</system-reminder>`,
} as const;

/** Decorate model input only. Voice: brief plain spoken prose; code/details remain in chat.
 * Guidance is added only on transitions and after compaction; text is the initial default.
 * Chat discloses the exact Cake-owned reminder as a context pill, separate from user text.
 * Title/editor projections omit it; Tool Prune removes it from replay, not original Pi history.
 */
export function addResponseModeReminder(
  text: string,
  mode: ResponseStyle,
  /** Whether the agent has subagents. */
  delegates = false,
): string {
  return `${text}${text ? "\n\n" : ""}${responseModeReminders[mode === "voice" && delegates ? "delegatingVoice" : mode]}`;
}

/** Tells the agent what the user has heard so far, and which findings they have not. */
export function addPlaybackObservation(
  text: string,
  responseMode: ConversationResponseMode | undefined,
): string {
  if (responseMode === undefined || Predicate.isString(responseMode)) return text;
  const { playback, missed } = responseMode;
  const notes: string[] = [];
  if (playback) {
    const { status, kind, phrases, partial } = playback;
    notes.push(
      `<system-reminder>Cake voice playback at submission: ${status} (${kind}); confirmed through ${phrases} full phrases${partial ? " and part of the next" : ""}. Not evidence of hearing. This observation applies only to this input.</system-reminder>`,
    );
  }
  if (missed?.length)
    notes.push(
      `<system-reminder>Cake voice did not play these lines in full, and they are still in the chat: ${missed.map((line) => `"${line}"`).join("; ")}. Answer this input first. Then, at a natural break, offer the ones that still matter.</system-reminder>`,
    );
  return [...(text ? [text] : []), ...notes].join("\n\n");
}

const observation =
  /(?:^|\n\n)<system-reminder>Cake voice playback at submission: (?:interrupted|working|playing|completed|unknown) \((?:ack|answer|result|prose)\); confirmed through \d{1,5} full phrases(?: and part of the next)?\. Not evidence of hearing\. This observation applies only to this input\.<\/system-reminder>$/;
const missedLines =
  /(?:^|\n\n)<system-reminder>Cake voice did not play these lines in full, and they are still in the chat: [^<>\n]+<\/system-reminder>$/;

// Pi appends these normalization hints after the decorated prompt, before persistence.
const imageHint =
  /^(?:\[Image: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by \d+\.\d{2} to map to original image\.\]|\[Image converted from [^\s\]]+ to [^\s\]]+\.\]|\[Image omitted: could not be (?:converted to a supported inline image format|resized below the inline image size limit)\.\])$/;

export const isPiImageHint = (line: string): boolean => imageHint.test(line);

export function responseModeReminderBoundary(text: string) {
  // Peel off only Pi's trailing image hints. A quoted block inside user prose stays literal.
  const hint = text.lastIndexOf("\n\n[Image");
  const suffix =
    hint >= 0 &&
    text
      .slice(hint + 2)
      .split("\n")
      .every(isPiImageHint)
      ? text.slice(hint)
      : "";
  const noted = text.slice(0, text.length - suffix.length);
  const missed = missedLines.exec(noted);
  const body = missed ? noted.slice(0, missed.index) : noted;
  const playback = observation.exec(body);
  const prefix = playback ? body.slice(0, playback.index) : body;
  for (const reminder of [...Object.values(responseModeReminders), ...formerVoiceReminders]) {
    if (prefix !== reminder && !prefix.endsWith("\n\n" + reminder)) continue;
    const start = prefix.length - reminder.length;
    return {
      mode: reminder === responseModeReminders.text ? ("text" as const) : ("voice" as const),
      start,
      suffix,
      reminder,
    };
  }
  if (playback)
    return { mode: "voice" as const, start: body.lastIndexOf("<system-reminder>"), suffix };
  // Comes with both modes, and says nothing about either.
  if (missed) return { mode: undefined, start: noted.lastIndexOf("<system-reminder>"), suffix };
  return undefined;
}

/** Read only exact Cake guidance at the same boundary used by display and replay. */
export function responseModeFromReminder(text: string): ResponseStyle | undefined {
  return responseModeReminderBoundary(text)?.mode;
}

/** Remove only an exact Cake block at its boundary, including before Pi image hints. */
export function stripResponseModeReminder(text: string): string {
  const boundary = responseModeReminderBoundary(text);
  if (!boundary) return text;
  const { start, suffix } = boundary;
  const prefix = text.slice(0, start === 0 ? 0 : start - 2);
  return prefix ? prefix + suffix : suffix.replace(/^\n\n/, "");
}
