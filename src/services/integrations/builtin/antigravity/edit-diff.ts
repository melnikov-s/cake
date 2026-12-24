import { readFileSync, statSync } from "node:fs";
import { Option, Schema } from "effect";

const preEditFileLimit = 1024 * 1024;
const maxEditTextBudget = 256 * 1024;

const PositiveLine = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1));
const decodeLine = Schema.decodeUnknownOption(PositiveLine);
const lineOf = (value: Schema.Json | undefined) => Option.getOrUndefined(decodeLine(value));

const ChunkInput = Schema.Struct({
  TargetContent: Schema.optional(Schema.String),
  target_content: Schema.optional(Schema.String),
  ReplacementContent: Schema.optional(Schema.String),
  replacement_content: Schema.optional(Schema.String),
  StartLine: Schema.optional(Schema.Json),
  start_line: Schema.optional(Schema.Json),
  EndLine: Schema.optional(Schema.Json),
  end_line: Schema.optional(Schema.Json),
});
const EditInput = Schema.Struct({
  ReplacementChunks: Schema.optional(Schema.Array(ChunkInput)),
  replacement_chunks: Schema.optional(Schema.Array(ChunkInput)),
  TargetContent: Schema.optional(Schema.String),
  target_content: Schema.optional(Schema.String),
  ReplacementContent: Schema.optional(Schema.String),
  replacement_content: Schema.optional(Schema.String),
  StartLine: Schema.optional(Schema.Json),
  start_line: Schema.optional(Schema.Json),
  EndLine: Schema.optional(Schema.Json),
  end_line: Schema.optional(Schema.Json),
  old_string: Schema.optional(Schema.String),
  new_string: Schema.optional(Schema.String),
  oldText: Schema.optional(Schema.String),
  newText: Schema.optional(Schema.String),
});
const decodeEditInput = Schema.decodeUnknownOption(EditInput);

interface EditChunk {
  readonly oldText: string;
  readonly newText: string;
  readonly startLine?: number;
  readonly endLine?: number;
}

function normalizeChunks(rawInput: Schema.Json | undefined): readonly EditChunk[] | undefined {
  const parsed = Option.getOrUndefined(decodeEditInput(rawInput));
  if (!parsed) return undefined;
  const list = parsed.ReplacementChunks ?? parsed.replacement_chunks;
  if (list && list.length > 0) {
    const chunks = list.flatMap((chunk): EditChunk[] => {
      const oldText = chunk.TargetContent ?? chunk.target_content;
      const newText = chunk.ReplacementContent ?? chunk.replacement_content;
      if (oldText === undefined || newText === undefined) return [];
      const startLine = lineOf(chunk.StartLine ?? chunk.start_line);
      const endLine = lineOf(chunk.EndLine ?? chunk.end_line);
      return [
        {
          oldText,
          newText,
          ...(startLine === undefined ? null : { startLine }),
          ...(endLine === undefined ? null : { endLine }),
        },
      ];
    });
    return chunks.length ? chunks : undefined;
  }
  const oldText =
    parsed.TargetContent ?? parsed.target_content ?? parsed.old_string ?? parsed.oldText;
  const newText =
    parsed.ReplacementContent ?? parsed.replacement_content ?? parsed.new_string ?? parsed.newText;
  if (oldText === undefined || newText === undefined) return undefined;
  const startLine = lineOf(parsed.StartLine ?? parsed.start_line);
  const endLine = lineOf(parsed.EndLine ?? parsed.end_line);
  return [
    {
      oldText,
      newText,
      ...(startLine === undefined ? null : { startLine }),
      ...(endLine === undefined ? null : { endLine }),
    },
  ];
}

/** Reads a small file for snippet placement; large or missing files stay unlocated. */
export function readPreEditFile(filePath: string): string | undefined {
  try {
    const info = statSync(filePath);
    return info.isFile() && info.size <= preEditFileLimit
      ? readFileSync(filePath, "utf8")
      : undefined;
  } catch {
    return undefined;
  }
}

/** The 1-based line number of the snippet's unique whole-line match in `from`..`to`. */
function uniqueStartLine(
  text: string | undefined,
  snippet: string,
  from = 1,
  to = Number.POSITIVE_INFINITY,
): number | undefined {
  if (text === undefined || snippet === "") return undefined;
  let found: { readonly line: number; readonly whole: boolean } | undefined;
  let line = 1;
  let lineStart = 0;
  let nextBreak = text.indexOf("\n");
  for (let index = text.indexOf(snippet); index !== -1; index = text.indexOf(snippet, index + 1)) {
    while (nextBreak !== -1 && nextBreak < index) {
      line += 1;
      lineStart = nextBreak + 1;
      nextBreak = text.indexOf("\n", lineStart);
    }
    if (line > to) break;
    if (line < from) continue;
    if (found !== undefined) return undefined;
    const end = index + snippet.length;
    const whole =
      index === lineStart && (end === text.length || snippet.endsWith("\n") || text[end] === "\n");
    found = { line, whole };
  }
  return found?.whole === true ? found.line : undefined;
}

function splitLines(text: string): string[] {
  const normalized = text.replaceAll("\r\n", "\n");
  const trimmed = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return trimmed === "" ? [] : trimmed.split("\n");
}

/** Trims matching leading and trailing lines to form a compact unified diff hunk. */
function formatHunk(
  oldText: string,
  newText: string,
  oldStartLine?: number,
  newStartLine?: number,
): string | undefined {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  )
    prefix += 1;
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  )
    suffix += 1;
  const context = 2;
  const keepStart = Math.max(0, prefix - context);
  const keepEndOld = Math.min(oldLines.length, oldLines.length - suffix + context);
  const keepEndNew = Math.min(newLines.length, newLines.length - suffix + context);
  const removed = oldLines.slice(prefix, oldLines.length - suffix);
  const added = newLines.slice(prefix, newLines.length - suffix);
  if (!removed.length && !added.length) return undefined;
  const leading = oldLines.slice(keepStart, prefix).map((line) => ` ${line}`);
  const trailing = oldLines.slice(oldLines.length - suffix, keepEndOld).map((line) => ` ${line}`);
  const body = [
    ...leading,
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
    ...trailing,
  ];
  const oldCount = keepEndOld - keepStart;
  const newCount = keepEndNew - keepStart;
  const header =
    oldStartLine !== undefined && newStartLine !== undefined
      ? `@@ -${oldStartLine + keepStart},${oldCount} +${newStartLine + keepStart},${newCount} @@`
      : "@@ @@";
  return [header, ...body].join("\n");
}

/**
 * Builds a unified diff from Antigravity's `replace_file_content` / `multi_replace_file_content`
 * input (or an ACP `diff` block). Pass `readPreEdit` only while the edit is still pending, when
 * the file on disk still holds the old text.
 */
export function buildEditDiff(input: {
  readonly filePath?: string;
  readonly rawInput?: Schema.Json;
  readonly fallbackOldText?: string | null;
  readonly fallbackNewText?: string;
  readonly announcedLine?: number;
  readonly readPreEdit?: (path: string) => string | undefined;
}): string | undefined {
  const chunks =
    normalizeChunks(input.rawInput) ??
    (input.fallbackNewText !== undefined
      ? [{ oldText: input.fallbackOldText ?? "", newText: input.fallbackNewText }]
      : undefined);
  if (!chunks?.length) return undefined;
  const totalChars = chunks.reduce(
    (sum, chunk) => sum + chunk.oldText.length + chunk.newText.length,
    0,
  );
  if (totalChars > maxEditTextBudget) return undefined;

  const file =
    input.filePath && input.readPreEdit
      ? input.readPreEdit(input.filePath)?.replaceAll("\r\n", "\n")
      : undefined;

  let shift = 0;
  const located = chunks.map((chunk) => {
    const startLine = chunk.startLine ?? (chunks.length === 1 ? input.announcedLine : undefined);
    const placed =
      file !== undefined
        ? uniqueStartLine(file, chunk.oldText.replaceAll("\r\n", "\n"), startLine, chunk.endLine)
        : undefined;
    return { chunk, placed };
  });
  const allPlaced = located.every(({ placed }) => placed !== undefined);
  const ordered = allPlaced
    ? located.toSorted((left, right) => (left.placed ?? 0) - (right.placed ?? 0))
    : located;

  const hunks: string[] = [];
  for (const { chunk, placed } of ordered) {
    const oldStart = allPlaced ? placed : undefined;
    const newStart = oldStart !== undefined ? oldStart + shift : undefined;
    const hunk = formatHunk(chunk.oldText, chunk.newText, oldStart, newStart);
    if (hunk) hunks.push(hunk);
    if (oldStart !== undefined)
      shift += splitLines(chunk.newText).length - splitLines(chunk.oldText).length;
  }
  return hunks.length ? hunks.join("\n") : undefined;
}
