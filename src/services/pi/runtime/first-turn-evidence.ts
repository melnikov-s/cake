import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { CURRENT_SESSION_VERSION } from "@earendil-works/pi-coding-agent";
import { Option, Schema } from "effect";
import type { SessionRuntimeTarget } from "../../integrations/CakeSessionRuntimes";
import { findSessionFileById, sessionDirectoryPath } from "../../storage/session-files";
import type { SavedDraft } from "../../../contracts/project-sessions/saved-draft-data";
import { imageContent, parseContextAttachmentBlocks, promptText } from "./user-message-transport";
import { splitContextReminders } from "./session-context-reminders";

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
const UserContent = Schema.Union([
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
]);
const user = Schema.decodeUnknownOption(
  Schema.Struct({
    message: Schema.Struct({
      role: Schema.Literal("user"),
      timestamp: Schema.Number,
      content: UserContent,
    }),
  }),
);

const setupEntries = new Set(["session_info", "model_change", "thinking_level_change"]);

export type ClaimedInput = Pick<SavedDraft, "text" | "attachments">;

function matchesClaim(content: typeof UserContent.Type, expected: ClaimedInput) {
  // Admission snapshots files, pasted text and forwarded originals behind fresh vault
  // references. A matching filename or path cannot prove those originals were sent.
  if (
    expected.attachments.some(
      (item) =>
        item.kind === "file" ||
        item.kind === "text" ||
        item.kind === "forwarded-input" ||
        (item.kind === "image" &&
          item.inputReference !== undefined &&
          item.originalPath === undefined),
    )
  )
    return false;
  const images = typeof content === "string" ? [] : content.filter((part) => part.type === "image");
  const text =
    typeof content === "string"
      ? content
      : content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  const attachments = [...expected.attachments];
  if (!isDeepStrictEqual(images, imageContent(attachments))) return false;
  const actual = parseContextAttachmentBlocks(splitContextReminders(text).text);
  const claimed = parseContextAttachmentBlocks(promptText(expected.text, attachments));
  if (actual.text !== claimed.text || (!claimed.text && !attachments.length)) return false;
  // For a verified inline image Pi can also carry a generated vault link to its
  // original. That extra link is not evidence for any other claimed attachment.
  const generatedImageLinks = attachments
    .filter((item) => item.kind === "image")
    .filter((item) => item.originalPath === undefined);
  const unmatched = [...actual.attachments];
  for (const attachment of claimed.attachments) {
    const index = unmatched.findIndex((observed) => {
      if (isDeepStrictEqual(attachment, observed)) return true;
      if (
        observed.kind !== attachment.kind ||
        !("inputReference" in observed) ||
        ("inputReference" in attachment && attachment.inputReference)
      )
        return false;
      const { inputReference: _, ...original } = observed;
      return isDeepStrictEqual(original, attachment);
    });
    if (index < 0) return false;
    unmatched.splice(index, 1);
  }
  for (const link of unmatched) {
    if (link.kind !== "file" || !link.inputReference) return false;
    const { mimeType, byteLength } = link.inputReference;
    const index = generatedImageLinks.findIndex(
      (image) =>
        image.name === link.name &&
        image.mimeType === mimeType &&
        Buffer.from(image.data, "base64").length === byteLength,
    );
    if (index < 0) return false;
    generatedImageLinks.splice(index, 1);
  }
  return true;
}

/** Reads only one claimed Session, without opening a runtime, repairing JSONL or projecting history. */
export async function firstTurnEvidence(
  target: SessionRuntimeTarget,
  expected: ClaimedInput,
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
        return matchesClaim(original.value.message.content, expected) ? "accepted" : "uncertain";
      }
      if (!setupEntries.has(type)) onlySetup = false;
    }
    pending = pending.slice(start);
  }
  return hasHeader && !pending.trim() && onlySetup ? "unsubmitted" : "uncertain";
}
