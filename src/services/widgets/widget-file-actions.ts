import type { WidgetCandidate } from "../../contracts/widgets/widget-candidate";
import { Schema } from "effect";
import { jsonValueSchema, type JsonValue } from "../../contracts/serialization/json-contract";
import { editText } from "../pi/edit-text";
import {
  assertWidgetFileSize,
  isWidgetDirectory,
  widgetPath,
  widgetStatePath,
} from "./widget-files";

function page(text: string, offset = 1, limit = 2000) {
  const lines = text.split("\n");
  const selected = lines.slice(offset - 1, offset - 1 + limit).join("\n");
  const bounded = selected.slice(0, 50_000);
  return (
    bounded +
    (offset - 1 + limit < lines.length || bounded.length < selected.length
      ? "\n[Truncated; continue with offset/limit.]"
      : "")
  );
}

const line = Schema.optionalKey(Schema.NullOr(Schema.Number));
const readInput = Schema.Struct({ path: Schema.String, offset: line, limit: line });
const decodeRead = Schema.decodeUnknownSync(readInput);
const decodeWrite = Schema.decodeUnknownSync(
  Schema.Struct({ path: Schema.String, content: Schema.String }),
);
const decodeEdit = Schema.decodeUnknownSync(
  Schema.Struct({
    path: Schema.String,
    edits: Schema.NonEmptyArray(Schema.Struct({ oldText: Schema.String, newText: Schema.String })),
  }),
);
/** A model can send a line number that makes no sense. It then gets the file from the start. */
const lineNumber = (value: number | null | undefined) =>
  Number.isInteger(value) && value! > 0 ? value! : undefined;
type ReadInput = typeof readInput.Type;
export const readPage = (text: string, { offset, limit }: ReadInput) =>
  page(text, lineNumber(offset), lineNumber(limit));

function requireWidgetPath(path: string, allowState: boolean) {
  const normalized = widgetPath(path);
  if (!normalized || (normalized === widgetStatePath && !allowState))
    throw new Error(
      `Only widget files can be written here: widget/widget.tsx, widget/widget.html, widget/chooser.tsx, widget/options/<id>.tsx, widget/shared/<id>.tsx${allowState ? " or widget/state.json" : ""}`,
    );
  return normalized;
}

/** Reads and writes the private files of one widget build. Each returns what the model reads. */
export function widgetFileActions(options: {
  readonly cwd: string;
  readonly candidate: WidgetCandidate;
  readonly allowState: boolean;
  readonly onChange?: () => void;
  /** Answers a read outside the widget files. Without it, there is nothing else to read. */
  readonly readOther?: (input: ReadInput, signal: AbortSignal | undefined) => Promise<string>;
}) {
  const { candidate } = options;
  const readText = (path: string) =>
    path === widgetStatePath ? JSON.stringify(candidate.state, null, 2) : candidate.files[path];
  const store = (path: string, text: string) => {
    assertWidgetFileSize(text);
    if (path === widgetStatePath)
      candidate.state = Schema.decodeUnknownSync(Schema.fromJsonString(jsonValueSchema))(text);
    else if (text.trim()) candidate.files[path] = text;
    else delete candidate.files[path];
    options.onChange?.();
  };

  return {
    async read(_id: string, params: JsonValue, signal?: AbortSignal): Promise<string> {
      signal?.throwIfAborted();
      const input = decodeRead(params);
      if (isWidgetDirectory(input.path)) {
        const listing = [
          ...Object.entries(candidate.files).map(
            ([path, text]) => `${path} (${Buffer.byteLength(text)} bytes)`,
          ),
          ...(options.allowState ? [widgetStatePath] : []),
        ];
        return listing.length > 0 ? listing.join("\n") : "(no widget files yet)";
      }
      const normalized = widgetPath(input.path);
      if (normalized) {
        const text = readText(normalized);
        if (text === undefined) throw new Error(`${normalized} has not been written yet`);
        return readPage(text, input);
      }
      if (options.readOther) return options.readOther(input, signal);
      throw new Error("Only widget files can be read here");
    },
    async write(_id: string, params: JsonValue, signal?: AbortSignal): Promise<string> {
      signal?.throwIfAborted();
      const { path: requested, content } = decodeWrite(params);
      const path = requireWidgetPath(requested, options.allowState);
      store(path, content);
      return content.trim()
        ? `Wrote ${path} (${Buffer.byteLength(content)} bytes). Cake compiles and reviews the widget when you finish.`
        : `Removed ${path}.`;
    },
    async edit(id: string, params: JsonValue, signal?: AbortSignal): Promise<string> {
      const activeSignal = signal ?? new AbortController().signal;
      activeSignal.throwIfAborted();
      const { path: requested, edits } = decodeEdit(params);
      const path = requireWidgetPath(requested, options.allowState);
      const text = readText(path);
      if (text === undefined) throw new Error(`${path} has not been written yet`);
      const edited = await editText({
        workingDirectory: options.cwd,
        path,
        text,
        edits: [...edits],
        toolCallId: id,
        signal: activeSignal,
      });
      activeSignal.throwIfAborted();
      store(path, edited);
      return `Edited ${path}.`;
    },
  };
}
