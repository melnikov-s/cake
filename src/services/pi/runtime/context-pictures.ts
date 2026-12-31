import type { SessionManager } from "@earendil-works/pi-coding-agent";
import type { Attachment } from "../../../contracts/conversations/session-contract";
import type { TaskInputReference } from "../../../contracts/conversations/task-input";
import { textFromContent } from "./tool-projection";
import { imageContent, parseContextAttachmentBlocks, promptText } from "./user-message-transport";

type History = Pick<SessionManager, "getBranch" | "buildContextEntries">;
type Entry = ReturnType<History["getBranch"]>[number];
type Picture = ReturnType<typeof imageContent>[number];

/** Cake's own entry with pictures that compaction dropped. */
const restoredPictures = "Cake · pictures";

const contentOf = (entry: Entry) =>
  entry.type === "message" && entry.message.role === "user"
    ? entry.message.content
    : entry.type === "custom_message" && entry.customType === restoredPictures
      ? entry.content
      : undefined;

/** The stored pictures that a message names, in the order of its image blocks. */
const named = (attachments: readonly Attachment[]) =>
  attachments.flatMap((item): TaskInputReference[] => {
    const reference =
      item.kind === "input" ? item : "inputReference" in item ? item.inputReference : undefined;
    return reference?.mimeType.startsWith("image/") ? [reference] : [];
  });
const namedIn = (entry: Entry) =>
  named(parseContextAttachmentBlocks(textFromContent(contentOf(entry))).attachments);

/** Stored pictures that these entries hold as pictures and not only by name. */
function picturesIn(entries: readonly Entry[]) {
  const pictures = new Map<string, Picture>();
  for (const entry of entries) {
    const content = contentOf(entry);
    if (!Array.isArray(content)) continue;
    const images = content.filter((item): item is Picture => item.type === "image");
    if (!images.length) continue;
    const references = namedIn(entry);
    // Otherwise nobody can tell which name belongs to which picture.
    if (references.length === images.length)
      references.forEach(({ id }, index) => pictures.set(id, images[index]!));
  }
  return pictures;
}

/**
 * The pictures to send with a message: none if the agent still sees all of them from earlier ones,
 * otherwise all, so that names and pictures of one message always match.
 */
export function unseenPictures(sessionManager: History, attachments: Attachment[]) {
  const images = imageContent(attachments);
  const references = named(attachments);
  if (!images.length || references.length !== images.length) return images;
  const seen = picturesIn(sessionManager.buildContextEntries());
  return references.every(({ id }) => seen.has(id)) ? [] : images;
}

/**
 * Compaction can keep a message and drop the earlier one that had its unchanged picture. Puts the
 * picture back, so that a run that goes on still sees it.
 */
export function restorePictures(
  sessionManager: History & Pick<SessionManager, "appendCustomMessageEntry">,
) {
  const context = sessionManager.buildContextEntries();
  const latest = context.findLast((entry) => namedIn(entry).length > 0);
  if (!latest) return;
  const seen = picturesIn(context);
  const missing = namedIn(latest).filter(({ id }) => !seen.has(id));
  if (!missing.length) return;
  const sent = picturesIn(sessionManager.getBranch());
  const found = missing.filter(({ id }) => sent.has(id));
  if (!found.length) return;
  sessionManager.appendCustomMessageEntry(
    restoredPictures,
    [
      {
        type: "text",
        text: promptText("Pictures of the user's latest message, which are still current:", found),
      },
      ...found.map(({ id }) => sent.get(id)!),
    ],
    true,
  );
}
