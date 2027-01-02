import type { RootContent } from "mdast";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { parseArtifactRef, formatArtifactRef } from "../../contracts/artifacts/artifact-lineage";
import type { ArtifactStableRef } from "../../contracts/artifacts/artifact-lineage";
import type { CakeArtifactV1 } from "../../contracts/artifacts/artifact-contract";
import { attachmentLink } from "../../contracts/conversations/message-reference";
import type { ConversationFileType } from "../../contracts/conversations/conversation-data";
import type { UiPart } from "../../contracts/conversations/session-contract";
import { groupUserMessageContent } from "../../utils/chat-transcript-items";
import { isImageAttachment, linkedFileType } from "../../utils/file-parts";
import { parseSourceLocation } from "../../utils/source-location";
import {
  artifactReferenceFromHref,
  cakeLinkFromHref,
  prepareMarkdownLinks,
  sourceReferenceFromHref,
  workspaceImagePathFromSrc,
} from "./markdown-links";
import { toolImageCaption } from "../../utils/cake-tool";

/** Where the content of a file is. Nothing is read until the file is shown. */
export type FileSource =
  | { readonly kind: "address"; readonly src: string }
  | { readonly kind: "path"; readonly path: string }
  | { readonly kind: "attachment-link"; readonly path: string }
  | { readonly kind: "stored"; readonly id: string; readonly sessionId?: string }
  | { readonly kind: "artifact"; readonly reference: ArtifactStableRef };

export interface ConversationFile {
  readonly key: string;
  readonly name: string;
  readonly caption?: string;
  readonly source: FileSource;
  /** An artifact only tells its type when it is read. */
  readonly type?: ConversationFileType;
}

/** The parts after the message's ID let a mounted preview say which of its files it shows. */
export const fileKey = (partId: string, file: string) => `${partId}:${file}`;
export const linkedFileKey = (target: string) => `file:${target}`;
export const toolImageKey = (callId: string, index: number) => `image:${callId}:${index}`;
export const attachmentKey = "attachment";
export const pictureKey = (referenceId: string) => `picture:${referenceId}`;
/** Without a reference: what the message itself published. */
export const artifactKey = (embedded?: ArtifactStableRef) => `artifact:${embedded ?? "published"}`;

export const isTextFile = (mimeType: string) =>
  mimeType.startsWith("text/") ||
  ["application/json", "application/xml", "application/yaml", "application/javascript"].includes(
    mimeType,
  );

/** What counts as the same type. Widgets, tables and other views are not files. */
export function artifactFileType(artifact: CakeArtifactV1): ConversationFileType | undefined {
  if (artifact.kind === "markdown") return "document";
  if (artifact.kind === "media")
    return artifact.payload.mediaType === "document" ? "pdf" : artifact.payload.mediaType;
  if (artifact.kind !== "file") return undefined;
  const { mimeType } = artifact.payload;
  if (mimeType === "application/pdf") return "pdf";
  if (isTextFile(mimeType)) return "document";
  const [family] = mimeType.split("/");
  return family === "image" || family === "audio" || family === "video" ? family : undefined;
}

const fileName = (path: string) => path.split(/[\\/]/).at(-1) || path;
const parser = unified().use(remarkParse);

/** Follows the rules by which the message renderer shows images, embeds and links. */
function markdownFiles(partId: string, text: string): readonly ConversationFile[] {
  if (!text.includes("](") && !text.includes("![")) return [];
  const files: ConversationFile[] = [];
  const addImage = (url: string, alt: string | null | undefined, alone: boolean) => {
    const name = alt || "Image";
    const embedded = artifactReferenceFromHref(url);
    if (embedded) {
      if (!alone) return;
      const reference = formatArtifactRef(parseArtifactRef(embedded));
      const key = fileKey(partId, artifactKey(reference));
      files.push({ key, name, source: { kind: "artifact", reference } });
      return;
    }
    const link = cakeLinkFromHref(url);
    if (link) {
      if (link.type !== "session" || !link.attachmentId) return;
      const reference = attachmentLink(link.sessionId, link.attachmentId);
      files.push({
        key: fileKey(partId, linkedFileKey(reference)),
        name,
        type: "image",
        source: { kind: "attachment-link", path: reference },
      });
      return;
    }
    const path = workspaceImagePathFromSrc(url);
    if (path === undefined && !/^(?:https?:|data:image\/)/i.test(url)) return;
    files.push({
      key: fileKey(partId, linkedFileKey(path ?? url)),
      name,
      type: "image",
      ...(path === undefined ? null : { caption: path }),
      source: path === undefined ? { kind: "address", src: url } : { kind: "path", path },
    });
  };
  const addLink = (url: string) => {
    if (cakeLinkFromHref(url)) return;
    const location = parseSourceLocation(sourceReferenceFromHref(url) ?? "");
    const type = location && !location.view ? linkedFileType(location.path) : undefined;
    if (!location || !type) return;
    files.push({
      key: fileKey(partId, linkedFileKey(location.path)),
      name: fileName(location.path),
      caption: location.path,
      type,
      source: { kind: "path", path: location.path },
    });
  };
  const visit = (node: RootContent, alone: boolean) => {
    if (node.type === "image") addImage(node.url, node.alt, alone);
    if (node.type === "link") addLink(node.url);
    if (!("children" in node)) return;
    const only = node.type === "paragraph" && node.children.length === 1;
    for (const child of node.children) visit(child, only);
  };
  for (const node of parser.parse(prepareMarkdownLinks(text, false, true)).children)
    visit(node, false);
  return files;
}

/** Messages keep their identity until they change, so a long chat is parsed once. */
const parsed = new WeakMap<UiPart, readonly ConversationFile[]>();

function textFiles(part: Extract<UiPart, { kind: "text" }>): readonly ConversationFile[] {
  if (part.widgetMessage) {
    const { sessionId, pictures } = part.widgetMessage;
    return pictures.map(({ name, reference }) => ({
      key: fileKey(part.id, pictureKey(reference.id)),
      name,
      type: "image",
      source: { kind: "stored", id: reference.id, sessionId },
    }));
  }
  const plain =
    part.role === "user" &&
    !part.crossSession &&
    !part.subagentReport &&
    !part.agentSource &&
    part.renderAs !== "markdown" &&
    !part.text.includes("cake://artifact/");
  return plain ? [] : markdownFiles(part.id, part.text);
}

function toolFiles(part: Extract<UiPart, { kind: "tool" }>): readonly ConversationFile[] {
  if (part.artifactId) {
    const revision = part.artifactRevision ? `@r${part.artifactRevision}` : "";
    return [
      {
        key: fileKey(part.id, artifactKey()),
        name: part.artifactId,
        source: {
          kind: "artifact",
          reference: part.artifactReference ?? `cake://artifact/${part.artifactId}${revision}`,
        },
      },
    ];
  }
  const caption = toolImageCaption(part);
  return [part, ...(part.nestedCalls?.calls ?? [])].flatMap(({ id, outputContent, filePath }) =>
    (outputContent ?? []).flatMap((item, index): ConversationFile[] =>
      item.type === "image"
        ? [
            {
              key: fileKey(part.id, toolImageKey(id, index)),
              name:
                (id === part.id ? caption : undefined) ??
                (filePath ? fileName(filePath) : `Tool output image ${index + 1}`),
              type: "image",
              source: { kind: "address", src: `data:${item.mimeType};base64,${item.data}` },
            },
          ]
        : [],
    ),
  );
}

function filesOfPart(part: UiPart): readonly ConversationFile[] {
  if (part.kind === "tool") return toolFiles(part);
  if (part.kind === "text") return textFiles(part);
  if (part.kind !== "attachment" || !isImageAttachment(part)) return [];
  const { data, inputReference, mediaType } = part;
  const name = inputReference?.name ?? part.name;
  return [
    {
      key: fileKey(part.id, attachmentKey),
      name,
      caption: name,
      type: "image",
      source:
        data === undefined
          ? { kind: "stored", id: inputReference!.id }
          : { kind: "address", src: `data:${mediaType};base64,${data}` },
    },
  ];
}

/** Every file that the messages show, in the order in which they show them. */
export function conversationFiles(parts: readonly UiPart[]): readonly ConversationFile[] {
  const files = new Map<string, ConversationFile>();
  const add = (part: UiPart) => {
    let found = parsed.get(part);
    if (!found) parsed.set(part, (found = filesOfPart(part)));
    // A message that shows a file twice counts once.
    for (const file of found) if (!files.has(file.key)) files.set(file.key, file);
  };
  const published = new Set<string>();
  for (const part of parts) {
    if (part.kind === "tool" && part.artifactId)
      published.add(`cake://artifact/${part.artifactId}`);
  }
  const byId = new Map(parts.map((part) => [part.id, part]));
  for (const item of groupUserMessageContent(parts)) {
    if (item.kind === "background-work") continue;
    // A widget's message shows its own pictures instead of its attachments.
    if (item.kind === "text" && !item.widgetMessage) item.userContent?.forEach(add);
    // Grouping copies a message that has attachments.
    add(byId.get(item.id) ?? item);
  }
  // An assistant's embed of something that it also published is not shown again.
  for (const part of parts)
    if (part.kind === "text" && part.role === "assistant")
      for (const reference of published)
        files.delete(fileKey(part.id, artifactKey(formatArtifactRef(parseArtifactRef(reference)))));
  return [...files.values()];
}
