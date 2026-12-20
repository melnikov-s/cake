import type { UiPart } from "../../contracts/conversations/session-contract";
import { maskCodeSpans, trailingVoicePrefix } from "../../utils/speech-code";

type TextPart = Extract<UiPart, { kind: "text" }>;

/** Last speech-only boundary. Integrations can supply raw text rather than
 * Pi's channel projection. Keep the transcript intact and never infer a
 * channel or grant background authority from that text. */
export function speechProjection(parts: readonly UiPart[], needsSpeech: (key: string) => boolean) {
  const result = parts.slice();
  const group: { part: TextPart; index: number }[] = [];
  const flush = () => {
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
    if (
      prior &&
      (prior.backgroundInputId !== part.backgroundInputId ||
        (prior.requestedAt !== part.requestedAt &&
          (!part.entryId || prior.entryId !== part.entryId)))
    )
      flush();
    group.push({ part, index });
  }
  flush();
  return result;
}
