import { labelComposerReferences } from "../contracts/conversations/composer-references";

/** Short plain-text labels derived from the first non-blank line, without a model call. */
export function transcriptTitle(value: string, limit = 80): string {
  const line = labelComposerReferences(value.trim()).split(/\r?\n/, 1)[0] ?? "";
  const label = line
    .replace(/^#{1,6}\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
  const characters = Array.from(label);
  return characters.length <= limit
    ? label
    : `${characters
        .slice(0, limit - 1)
        .join("")
        .trimEnd()}…`;
}
