import { isAttachmentImageMimeType } from "../contracts/conversations/attachment-reference-control";
import type { ConversationFileType } from "../contracts/conversations/conversation-data";
import type { UiPart } from "../contracts/conversations/session-contract";

const linkedExtensions: ReadonlyArray<readonly [ConversationFileType, readonly string[]]> = [
  ["image", ["avif", "gif", "jpeg", "jpg", "png", "svg", "webp"]],
  ["audio", ["aac", "flac", "m4a", "m4b", "mp3", "oga", "ogg", "wav", "weba"]],
  ["video", ["m4v", "mov", "mp4", "webm"]],
];
const typeOfExtension = (extension = "") =>
  linkedExtensions.find(([, extensions]) => extensions.includes(extension.toLowerCase()))?.[0];

/** The type of a linked file that Cake shows in full screen. Other links open at a line of text. */
export const linkedFileType = (path: string) => typeOfExtension(/\.([a-z0-9]+)$/i.exec(path)?.[1]);

type ToolPart = Extract<UiPart, { kind: "tool" }>;
type AttachmentPart = Extract<UiPart, { kind: "attachment" }>;

/** Whether the transcript shows this attachment as an image. */
export const isImageAttachment = ({ attachmentKind, data, inputReference }: AttachmentPart) =>
  attachmentKind !== "source" &&
  ((attachmentKind === "image" && Boolean(data)) ||
    (inputReference !== undefined && isAttachmentImageMimeType(inputReference.mimeType)));

const hasImage = ({ outputContent }: Pick<ToolPart, "outputContent">) =>
  outputContent?.some((item) => item.type === "image") ?? false;

/** A quick check that never misses a file. Whether the message really shows one takes parsing. */
export function mayHaveFile(part: UiPart, type: ConversationFileType): boolean {
  if (part.kind === "attachment") return type === "image" && isImageAttachment(part);
  if (part.kind === "tool")
    return (
      part.artifactId !== undefined ||
      (type === "image" && (hasImage(part) || (part.nestedCalls?.calls.some(hasImage) ?? false)))
    );
  if (part.kind !== "text") return false;
  if (part.widgetMessage) return type === "image" && part.widgetMessage.pictures.length > 0;
  const { text } = part;
  if (text.includes("![") && (type === "image" || text.includes("cake://artifact/"))) return true;
  return (
    text.includes("](") &&
    [...text.matchAll(/\.([a-z0-9]{2,5})\b/gi)].some(
      ([, extension]) => typeOfExtension(extension) === type,
    )
  );
}
