import type { UiPart } from "../../contracts/conversations/session-contract";
import { closeStrayBackticks } from "./stray-backticks";
import { speechMarkdown, trailingVoicePrefix } from "../../utils/speech-code";
import type { SpeechVisibility } from "./speech-visibility";

type TextPart = Extract<UiPart, { kind: "text" }>;

// Integration text slots need not repeat optional metadata. Missing data
// isn't an end marker. Prefer a shared original or response over timestamps;
// a new human input or a change of background turn always resets the scan.
function separateResponses(
  previous: TextPart,
  next: TextPart,
  turns: TextPart["responseToTurnIds"],
  toolBetween: boolean,
  surfaced: SpeechVisibility["surfaced"],
) {
  if (surfaced.get(previous.id) !== surfaced.get(next.id)) return true;
  if (previous.entryId && previous.entryId === next.entryId) return false;
  // The messages of one background turn are distinct even when they answer the same input.
  if (surfaced.has(next.id) && previous.entryId && next.entryId) return true;
  if (turns?.length && next.responseToTurnIds?.length)
    return !next.responseToTurnIds.some((id) => turns.includes(id));
  if (previous.requestedAt !== undefined && next.requestedAt !== undefined)
    return previous.requestedAt !== next.requestedAt;
  // Nothing ties them together, and an agent writes a new message after a tool call.
  return toolBetween;
}

/** Last speech-only boundary. Integrations can supply raw text rather than
 * Pi's channel projection. Keep the transcript intact and never infer a
 * channel or grant background authority from that text. */
export function speechProjection(
  parts: readonly UiPart[],
  needsSpeech: (key: string) => boolean,
  { minimized, surfaced }: Pick<SpeechVisibility, "minimized" | "surfaced">,
) {
  const result = parts.slice();
  const group: { part: TextPart; index: number }[] = [];
  let turns: TextPart["responseToTurnIds"];
  const flush = () => {
    turns = undefined;
    // Avoid rescanning sealed transcript text on every delta.
    if (!group.some(({ part }) => needsSpeech(part.renderKey ?? part.id))) {
      group.length = 0;
      return;
    }
    let raw = "";
    const breaks: number[] = [];
    const starts = group.map(({ part, index }, slot) => {
      const start = raw.length;
      if (slot && (group[slot - 1]!.index + 1 !== index || part.voiceLine)) breaks.push(start);
      raw += part.text;
      return start;
    });
    if (group.length > 1)
      raw = closeStrayBackticks(raw, group.at(-1)!.part.status === "complete", breaks).text;
    const { prose, controls, privacyEnd } = speechMarkdown(raw, starts, breaks);
    // Any remaining raw control is a boundary, not something to pronounce.
    const marker = controls.search(/\[\[cake:(?:display|answer|ack|result)\]\]/);
    const prefix = marker < 0 ? trailingVoicePrefix(controls) : marker;
    // A raw marker hidden by Markdown is a privacy limit, not permission
    // to flush half a sentence while a quoted example is still arriving.
    const ambiguous = privacyEnd >= 0 && (prefix < 0 || privacyEnd < prefix);
    const safeProse = ambiguous
      ? prose.slice(0, privacyEnd) + " ".repeat(raw.length - privacyEnd)
      : prose;
    // Single-slot Markdown is already handled by the cumulative speech
    // scanner. Across slots its open fence/span must follow the original.
    const masked = ambiguous || (group.length > 1 && prose !== raw);
    if (prefix >= 0 || masked) {
      for (const [slot, { part, index }] of group.entries()) {
        const start = starts[slot]!;
        const end = start + part.text.length;
        result[index] = {
          ...part,
          ...(masked ? { text: safeProse.slice(start, end) } : null),
          // Nothing before the marker: the agent keeps this row silent on purpose.
          ...(ambiguous && !raw.slice(start, privacyEnd).trim()
            ? { voiceLine: "display" as const }
            : null),
          ...(prefix >= 0 && prefix < end
            ? {
                speechEnd: Math.min(
                  part.speechEnd ?? part.text.length,
                  Math.max(0, prefix - start),
                ),
              }
            : null),
        };
      }
    }
    group.length = 0;
  };
  let tool = -1;
  for (const [index, original] of parts.entries()) {
    let part = original;
    if (part.kind === "tool") tool = index;
    if (part.kind === "skill" || (part.kind === "text" && part.role === "user")) flush();
    if (part.kind !== "text" || part.role !== "assistant" || part.originalHistory) continue;
    // What the chat does not show has no part in the markup or markers of what it shows.
    if (minimized.has(part.id)) {
      flush();
      continue;
    }
    const last = group.at(-1);
    const prior = last?.part;
    // A result that a background turn shows is its own speech line. An unfinished
    // inline example in prior commentary cannot consume that line. Never
    // accept a raw integration channel as a reset of a privacy boundary.
    if (
      prior &&
      (separateResponses(prior, part, turns, tool > last.index, surfaced) ||
        (surfaced.has(part.id) && part.voiceLine === "result"))
    )
      flush();
    // An integration may split one message into several texts. Only the marked line is speech.
    if (
      !part.voiceLine &&
      last?.index === index - 1 &&
      group.length &&
      (prior?.voiceLine || prior?.speechEnd !== undefined)
    )
      result[index] = part = { ...part, voiceLine: "display" };
    if (part.responseToTurnIds?.length) turns = part.responseToTurnIds;
    group.push({ part, index });
  }
  flush();
  return result;
}
