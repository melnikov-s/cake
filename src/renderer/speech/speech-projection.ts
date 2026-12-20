import type { UiPart } from "../../contracts/conversations/session-contract";
import { maskCodeSpans, trailingVoicePrefix } from "../../utils/speech-code";

type TextPart = Extract<UiPart, { kind: "text" }>;

// Integration text slots need not repeat optional metadata. Missing data
// isn't an end marker. Prefer a shared original or response over timestamps;
// a new human input or change of trusted origin always resets the scan.
function separateResponses(
  previous: TextPart,
  next: TextPart,
  turns: TextPart["responseToTurnIds"],
) {
  if (previous.backgroundInputId !== next.backgroundInputId) return true;
  if (previous.entryId && previous.entryId === next.entryId) return false;
  // Trusted background continuations are distinct Pi originals even when
  // all of them answer the same background input.
  if (next.backgroundInputId && previous.entryId && next.entryId) return true;
  if (turns?.length && next.responseToTurnIds?.length)
    return !next.responseToTurnIds.some((id) => turns.includes(id));
  return (
    previous.requestedAt !== undefined &&
    next.requestedAt !== undefined &&
    previous.requestedAt !== next.requestedAt
  );
}

/** Last speech-only boundary. Integrations can supply raw text rather than
 * Pi's channel projection. Keep the transcript intact and never infer a
 * channel or grant background authority from that text. */
export function speechProjection(parts: readonly UiPart[], needsSpeech: (key: string) => boolean) {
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
    const starts = group.map(({ part }) => {
      const start = raw.length;
      raw += part.text;
      return start;
    });
    const prose = maskCodeSpans(raw, starts);
    // Any remaining raw control is a boundary, not something to pronounce.
    const marker = prose.search(/\[\[cake:(?:display|answer|ack|result)\]\]/);
    const cutoff = marker < 0 ? trailingVoicePrefix(prose) : marker;
    // Single-slot Markdown is already handled by the cumulative speech
    // scanner. Across slots its open fence/span must follow the original.
    const splitCode = group.length > 1 && prose !== raw;
    if (cutoff >= 0 || splitCode) {
      for (const [slot, { part, index }] of group.entries()) {
        const start = starts[slot]!;
        const end = start + part.text.length;
        result[index] = {
          ...part,
          ...(splitCode ? { text: prose.slice(start, end) } : null),
          ...(cutoff >= 0 && cutoff < end
            ? {
                speechEnd: Math.min(
                  part.speechEnd ?? part.text.length,
                  Math.max(0, cutoff - start),
                ),
              }
            : null),
        };
      }
    }
    group.length = 0;
  };
  for (const [index, part] of parts.entries()) {
    if (part.kind === "skill" || (part.kind === "text" && part.role === "user")) flush();
    if (
      part.kind !== "text" ||
      part.role !== "assistant" ||
      part.originalHistory ||
      part.sideChatImport
    )
      continue;
    const prior = group.at(-1)?.part;
    if (prior && separateResponses(prior, part, turns)) flush();
    if (part.responseToTurnIds?.length) turns = part.responseToTurnIds;
    group.push({ part, index });
  }
  flush();
  return result;
}
