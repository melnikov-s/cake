import { createHash } from "node:crypto";
import { Schema, Struct } from "effect";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Attachment, UiPart } from "../../../../contracts/conversations/session-contract";
import { attachmentSchema } from "../../../../contracts/conversations/session-contract";
import type { IntegrationInput } from "../../../../integration-sdk";
import { partsFromMessage } from "../../../pi/runtime/message-projection";
import {
  imageContent,
  parseUserMessageEnvelope,
  promptText,
} from "../../../pi/runtime/user-message-transport";
import type { Block } from "./native";

const isUuid = Schema.is(Schema.String.check(Schema.isUUID()));

/** Claude Code names a message by UUID. Cake's IDs almost always are one already. */
export function nativeId(turnId: string): `${string}-${string}-${string}-${string}-${string}` {
  const hex = isUuid(turnId)
    ? turnId.toLowerCase().replaceAll("-", "")
    : createHash("sha256").update(turnId).digest("hex");
  // Version and variant bits, so that a hashed ID is still a valid UUID.
  const digits = isUuid(turnId) ? hex : `${hex.slice(0, 12)}8${hex.slice(13, 16)}8${hex.slice(17)}`;
  return `${digits.slice(0, 8)}-${digits.slice(8, 12)}-${digits.slice(12, 16)}-${digits.slice(16, 20)}-${digits.slice(20, 32)}`;
}

/**
 * Context that Cake adds to a message travels in a block of its own, before the user's words.
 * Claude Code runs a slash command only when the last text block starts with it, and a separate
 * block lets a restarted Cake show the message exactly as it was typed.
 */
const open = "<cake_context>\n";
const close = "\n</cake_context>";
const contextBlock = (text: string) => ({ type: "text" as const, text: `${open}${text}${close}` });
const isContext = (text: string) => text.startsWith(open) && text.endsWith(close);

const imageTypes = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
const isImageType = Schema.is(Schema.Literals(imageTypes));
const decodeAttachments = Schema.decodeUnknownSync(Schema.mutable(Schema.Array(attachmentSchema)));

/** Whether another session sent this. Nobody there can see the queue or resume it. */
export const fromAnotherSession = ({ text }: IntegrationInput) =>
  parseUserMessageEnvelope(text).crossSession !== undefined;

/** The message for Claude Code. `notes` are instructions from Cake for this turn only. */
export function claudeMessage(
  { turnId, text, displayText = text, attachments = [] }: IntegrationInput,
  notes: readonly string[],
  steer: boolean,
): SDKUserMessage {
  const files: Attachment[] = decodeAttachments(attachments);
  const at = text.indexOf(displayText);
  // Cake adds its reminders before or after the exact words the user typed.
  const added =
    at < 0 ? [text] : [text.slice(0, at), text.slice(at + displayText.length)].map((s) => s.trim());
  const context = [...notes, ...added, promptText("", files)].filter(Boolean).join("\n\n");
  const images = imageContent(files).flatMap(({ data, mimeType }) => {
    if (!isImageType(mimeType))
      throw new Error(`Claude can’t read ${mimeType} images. Use PNG, JPEG, GIF or WebP.`);
    return [
      { type: "image" as const, source: { type: "base64" as const, media_type: mimeType, data } },
    ];
  });
  return {
    type: "user",
    uuid: nativeId(turnId),
    parent_tool_use_id: null,
    ...(steer ? { priority: "next" as const } : null),
    message: {
      role: "user",
      content: [
        ...(context ? [contextBlock(context)] : []),
        ...images,
        ...(displayText ? [{ type: "text" as const, text: displayText }] : []),
      ],
    },
  };
}

/** Asks Claude to go on with a turn that a restart interrupted. Nothing appears as typed. */
export const continuation = (text: string): SDKUserMessage => ({
  type: "user",
  parent_tool_use_id: null,
  message: { role: "user", content: [contextBlock(text)] },
});

export const isContinuation = (content: string | readonly Block[]) =>
  !Schema.is(Schema.String)(content) &&
  content.length > 0 &&
  content.every(({ type, text }) => type === "text" && isContext(text ?? ""));

/** `/review src` is stored as tags around its name and arguments. */
function typedCommand(text: string) {
  const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(text)?.[1]?.trim();
  if (!name) return text;
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim();
  return `${name.startsWith("/") ? name : `/${name}`}${args ? ` ${args}` : ""}`;
}

/** The rows for one message the user sent, live or read back from Claude Code's transcript. */
export function userParts(
  uuid: string,
  content: string | readonly Block[],
  options: { readonly timestamp?: number; readonly markdown?: boolean } = {},
): UiPart[] {
  const blocks: readonly Block[] = Schema.is(Schema.String)(content)
    ? [{ type: "text", text: content }]
    : content;
  const texts = blocks.flatMap((block) => (block.type === "text" ? [block.text ?? ""] : []));
  const context = texts.filter(isContext).map((text) => text.slice(open.length, -close.length));
  const typed = typedCommand(texts.filter((text) => !isContext(text)).join("\n"));
  const { crossSession, scheduled } = parseUserMessageEnvelope(typed);
  // An envelope from another session is Cake's own, and becomes the sender shown on the row.
  const enveloped = crossSession !== undefined || scheduled !== undefined;
  const images = blocks.flatMap(({ type, source }) =>
    type === "image" && source?.data
      ? [{ type: "image" as const, data: source.data, mimeType: source.media_type ?? "image/png" }]
      : [],
  );
  if (!typed && !images.length) return [];
  const text = (enveloped ? [typed, ...context] : [...context, typed]).filter(Boolean).join("\n\n");
  const parts = partsFromMessage(
    {
      role: "user",
      content: [{ type: "text", text }, ...images],
      ...(options.timestamp === undefined ? null : { timestamp: options.timestamp }),
    },
    uuid,
    false,
    uuid,
    options.markdown,
    undefined,
    undefined,
    context.length && !enveloped
      ? { _tag: "UserWithReminders", text, notices: [], userText: typed }
      : undefined,
  );
  // Cake trusts a sender only when it reads the envelope itself.
  return crossSession
    ? parts.map((part) =>
        part.kind === "text" && part.role === "user"
          ? { ...Struct.omit(part, ["crossSession"]), text: typed }
          : part,
      )
    : parts;
}
