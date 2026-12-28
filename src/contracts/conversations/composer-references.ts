import {
  modelReferenceLabel,
  splitModelReferences,
  type ModelReferenceSegment,
} from "../model-presets/model-reference";
import { parseSessionLink, sessionLink } from "./message-reference";

export interface ComposerReferenceSegment extends ModelReferenceSegment {
  sessionId?: string;
  /** The session's title when the reference was made. Current titles come from the catalog. */
  sessionTitle?: string;
}

/** The label of a reference that names no session. */
const genericSessionLabel = "Session";

/**
 * Message text that names a session to people by its title and to agents by its ID. Brackets
 * and backslashes would end or escape the link's label, so the label goes without them.
 */
export function serializeSessionReference(sessionId: string, title = ""): string {
  const label = title
    .replaceAll("[", "(")
    .replaceAll("]", ")")
    .replace(/[\s\\]+/g, " ")
    .trim();
  return `[${label || genericSessionLabel}](${sessionLink(sessionId)})`;
}

/** Presentation only: every token and offset retains the original outgoing text. */
export function splitComposerReferences(text: string): ComposerReferenceSegment[] {
  return splitModelReferences(text).flatMap((part): ComposerReferenceSegment[] => {
    if (part.model) return [part];
    const segments: ComposerReferenceSegment[] = [];
    let cursor = 0;
    for (const match of part.text.matchAll(/\[([^\]\n]*)\]\((cake:\/\/session\/[^)\s]+)\)/g)) {
      const target = parseSessionLink(match[2]!);
      if (!target || target.messageId || target.attachmentId) continue;
      const start = match.index;
      if (start > cursor)
        segments.push({
          text: part.text.slice(cursor, start),
          start: part.start + cursor,
          end: part.start + start,
        });
      cursor = start + match[0].length;
      const label = match[1]!.trim();
      segments.push({
        text: match[0],
        start: part.start + start,
        end: part.start + cursor,
        sessionId: target.sessionId,
        ...(label && label !== genericSessionLabel ? { sessionTitle: label } : null),
      });
    }
    if (cursor < part.text.length)
      segments.push({
        text: part.text.slice(cursor),
        start: part.start + cursor,
        end: part.end,
      });
    return segments;
  });
}

/** Message text for a place that cannot show chips, such as a heading. */
export function labelComposerReferences(text: string): string {
  return splitComposerReferences(text)
    .map((part) =>
      part.model
        ? modelReferenceLabel(part.model)
        : part.sessionId
          ? (part.sessionTitle ?? genericSessionLabel)
          : part.text,
    )
    .join("");
}

/** Where dropping a reference leaves the text and the caret, with spaces around the new word. */
export function placeReference(text: string, offset: number, reference: string) {
  const before = text.slice(0, offset);
  const after = text.slice(offset);
  const leading = /[^\s([{]$/.test(before) ? " " : "";
  const trailing = /^[ .,;:!?)\]}]/.test(after) ? "" : " ";
  const value = `${before}${leading}${reference}${trailing}${after}`;
  const end = value.length - after.length;
  return { value, cursor: after.startsWith(" ") ? end + 1 : end };
}
