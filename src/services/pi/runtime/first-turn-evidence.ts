import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import { CURRENT_SESSION_VERSION } from "@earendil-works/pi-coding-agent";
import { Option, Schema } from "effect";
import type { PiSessionTarget } from "../CakeSessionRuntimes";
import { findSessionFileById, sessionDirectoryPath } from "../../storage/session-files";
import { visibleUserMessageText } from "./user-message-transport";

export type FirstTurnEvidence = "accepted" | "unsubmitted" | "uncertain";

const header = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("session"),
    id: Schema.String,
    cwd: Schema.NonEmptyString,
    version: Schema.Literal(CURRENT_SESSION_VERSION),
    timestamp: Schema.NonEmptyString,
  }),
);
const entry = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.String,
    id: Schema.NonEmptyString,
    parentId: Schema.NullOr(Schema.String),
    timestamp: Schema.NonEmptyString,
  }),
);
const user = Schema.decodeUnknownOption(
  Schema.Struct({
    message: Schema.Struct({
      role: Schema.Literal("user"),
      timestamp: Schema.Number,
      content: Schema.Union([
        Schema.String,
        Schema.Array(
          Schema.Union([
            Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
            Schema.Struct({
              type: Schema.Literal("image"),
              data: Schema.NonEmptyString,
              mimeType: Schema.NonEmptyString,
            }),
          ]),
        ),
      ]),
    }),
  }),
);

const setupEntries = new Set(["session_info", "model_change", "thinking_level_change"]);

/** Reads only one claimed Session, without opening a runtime, repairing JSONL or projecting history. */
export async function firstTurnEvidence(
  target: PiSessionTarget,
  expectedText: string,
  signal: AbortSignal,
): Promise<FirstTurnEvidence> {
  // Resolve an exact filename, then verify the header ourselves. Shared-root
  // discovery would hide a corrupt or foreign header and report false absence.
  const file = await findSessionFileById(target.sessionId, {
    root: sessionDirectoryPath({
      root: target.sessionDirectory,
      workingDirectory: target.workingDirectory,
      direct: target.direct,
    }),
    direct: true,
    workingDirectory: target.workingDirectory,
  });
  if (!file) return "unsubmitted";

  const expected = visibleUserMessageText(expectedText);
  let pending = "";
  let hasHeader = false;
  let onlySetup = true;
  const parents = new Set<string>();
  for await (const chunk of createReadStream(file, { encoding: "utf8", signal })) {
    pending += chunk;
    let start = 0;
    for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n", start)) {
      const line = pending.slice(start, end);
      start = end + 1;
      if (!line.trim()) continue;
      let row: unknown;
      try {
        row = JSON.parse(line);
      } catch {
        return "uncertain";
      }
      if (!hasHeader) {
        const decoded = header(row);
        if (
          Option.isNone(decoded) ||
          decoded.value.id !== target.sessionId ||
          resolve(decoded.value.cwd) !== resolve(target.workingDirectory)
        )
          return "uncertain";
        hasHeader = true;
        continue;
      }
      const decoded = entry(row);
      if (Option.isNone(decoded)) return "uncertain";
      const { type, id, parentId } = decoded.value;
      if (parents.has(id) || (parentId !== null && !parents.has(parentId))) return "uncertain";
      parents.add(id);
      if (type === "message") {
        const original = user(row);
        if (Option.isNone(original)) return "uncertain";
        const { content } = original.value.message;
        const text =
          typeof content === "string"
            ? content
            : content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
        return expected && visibleUserMessageText(text) === expected ? "accepted" : "uncertain";
      }
      if (!setupEntries.has(type)) onlySetup = false;
    }
    pending = pending.slice(start);
  }
  return hasHeader && !pending.trim() && onlySetup ? "unsubmitted" : "uncertain";
}
