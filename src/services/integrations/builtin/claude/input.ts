import { createHash } from "node:crypto";
import { Schema, Struct } from "effect";
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { UiPart } from "../../../../contracts/conversations/session-contract";
import type { IntegrationInput } from "../../../../integration-sdk";
import { partsFromMessage } from "../../../pi/runtime/message-projection";
import {
  hasAttachments,
  parseUserMessageEnvelope,
} from "../../../pi/runtime/user-message-transport";
import {
  CAKE_CONTEXT_CLOSE,
  CAKE_CONTEXT_OPEN,
  frameIntegrationInput,
  isCakeContextBlock,
  wrapCakeContext,
} from "../../input-context";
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

const contextBlock = (text: string) => ({ type: "text" as const, text: wrapCakeContext(text) });

const imageTypes = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
const isImageType = Schema.is(Schema.Literals(imageTypes));

/** The message for Claude Code. `notes` are instructions from Cake for this turn only. */
export function claudeMessage(
  input: IntegrationInput,
  notes: readonly string[],
  steer: boolean,
): SDKUserMessage {
  const framed = frameIntegrationInput(input, { notes });
  const images = framed.images.flatMap(({ data, mimeType }) => {
    if (!isImageType(mimeType))
      throw new Error(`Claude can’t read ${mimeType} images. Use PNG, JPEG, GIF or WebP.`);
    return [
      { type: "image" as const, source: { type: "base64" as const, media_type: mimeType, data } },
    ];
  });
  return {
    type: "user",
    uuid: nativeId(input.turnId),
    parent_tool_use_id: null,
    ...(steer ? { priority: "next" as const } : null),
    message: {
      role: "user",
      content: [
        ...(framed.contextBlock ? [{ type: "text" as const, text: framed.contextBlock }] : []),
        ...images,
        ...(framed.userText ? [{ type: "text" as const, text: framed.userText }] : []),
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

/** A message in which the user typed nothing has only a context block too, with attachments. */
export const isContinuation = (content: string | readonly Block[]) =>
  !Schema.is(Schema.String)(content) &&
  content.length > 0 &&
  content.every(
    ({ type, text = "" }) => type === "text" && isCakeContextBlock(text) && !hasAttachments(text),
  );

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
  const context = texts
    .filter(isCakeContextBlock)
    .map((text) => text.slice(CAKE_CONTEXT_OPEN.length, -CAKE_CONTEXT_CLOSE.length));
  const typed = typedCommand(texts.filter((text) => !isCakeContextBlock(text)).join("\n"));
  const { crossSession, scheduled } = parseUserMessageEnvelope(typed);
  // An envelope from another session is Cake's own, and becomes the sender shown on the row.
  const enveloped = crossSession !== undefined || scheduled !== undefined;
  const images = blocks.flatMap(({ type, source }) =>
    type === "image" && source?.data
      ? [{ type: "image" as const, data: source.data, mimeType: source.media_type ?? "image/png" }]
      : [],
  );
  if (!typed && !images.length && !context.some(hasAttachments)) return [];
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
