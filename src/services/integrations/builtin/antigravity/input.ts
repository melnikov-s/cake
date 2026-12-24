import { Schema, Struct } from "effect";
import type { Attachment, UiPart } from "../../../../contracts/conversations/session-contract";
import { attachmentSchema } from "../../../../contracts/conversations/session-contract";
import type { IntegrationInput } from "../../../../integration-sdk";
import { partsFromMessage } from "../../../pi/runtime/message-projection";
import {
  imageContent,
  parseUserMessageEnvelope,
  promptText,
} from "../../../pi/runtime/user-message-transport";
import type { AcpPromptContentBlock } from "./acp";

/**
 * Context that Cake adds to a message travels in `<cake_context>` before the user's words, so a
 * restarted Cake can strip it and display exactly what the user typed.
 */
const open = "<cake_context>\n";
const close = "\n</cake_context>";
const turnOpen = '<cake_turn id="';
const turnClose = '" />';

const wrapContext = (text: string) => `${open}${text}${close}`;
const isContextText = (text: string) => text.startsWith(open) && text.endsWith(close);

const imageTypes = ["image/bmp", "image/jpeg", "image/png", "image/webp"] as const;
const isImageType = Schema.is(Schema.Literals(imageTypes));
const maxInlineMediaBytes = 30 * 1024 * 1024;
const decodeAttachments = Schema.decodeUnknownSync(Schema.mutable(Schema.Array(attachmentSchema)));

/** Whether another session sent this. Nobody there can see the queue or resume it. */
export const fromAnotherSession = ({ text }: IntegrationInput) =>
  parseUserMessageEnvelope(text).crossSession !== undefined;

/** Encodes a Cake turn into ACP prompt content blocks for `agy acp`. */
export function antigravityPrompt(
  { turnId, text, displayText = text, attachments = [] }: IntegrationInput,
  notes: readonly string[],
): readonly AcpPromptContentBlock[] {
  const files: Attachment[] = decodeAttachments(attachments);
  const at = text.indexOf(displayText);
  const added =
    at < 0 ? [text] : [text.slice(0, at), text.slice(at + displayText.length)].map((s) => s.trim());
  const marker = `${turnOpen}${turnId}${turnClose}`;
  const context = [marker, ...notes, ...added, promptText("", files)].filter(Boolean).join("\n\n");

  let inlineBytes = 0;
  const images = imageContent(files).flatMap(({ data, mimeType }): AcpPromptContentBlock[] => {
    if (!isImageType(mimeType))
      throw new Error(`Antigravity can’t read ${mimeType} images. Use PNG, JPEG, WebP or BMP.`);
    const bytes = Math.floor((data.length * 3) / 4);
    inlineBytes += bytes;
    if (inlineBytes > maxInlineMediaBytes)
      throw new Error("Images in this message exceed Antigravity’s 30 MiB inline media limit.");
    return [{ type: "image", mimeType, data }];
  });

  const blocks: AcpPromptContentBlock[] = [];
  if (context) blocks.push({ type: "text", text: wrapContext(context) });
  blocks.push(...images);
  if (displayText) blocks.push({ type: "text", text: displayText });
  if (!blocks.length) throw new Error("A message requires text or supported attachments.");
  return blocks;
}

/** Asks Antigravity to continue a turn interrupted by a restart. Nothing appears as typed. */
export const continuationPrompt = (text: string): readonly AcpPromptContentBlock[] => [
  { type: "text", text: wrapContext(text) },
];

/** Extracts the embedded Cake turn ID from a saved user prompt, if present. */
export function extractTurnId(text: string): string | undefined {
  const match = /<cake_turn id="([^"]+)" \/>/.exec(text);
  return match?.[1];
}

/** Strips `<cake_context>` blocks from a saved user message, returning typed text and context. */
function splitCakeContext(raw: string) {
  const context: string[] = [];
  let rest = raw;
  while (true) {
    const start = rest.indexOf(open);
    if (start < 0) break;
    const end = rest.indexOf(close, start + open.length);
    if (end < 0) break;
    const inner = rest
      .slice(start + open.length, end)
      .replace(/<cake_turn id="[^"]+" \/>\s*/g, "")
      .trim();
    if (inner) context.push(inner);
    rest = `${rest.slice(0, start)}${rest.slice(end + close.length)}`;
  }
  return { context, typed: rest.trim() };
}

export function isContinuationText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (isContextText(trimmed) && !extractTurnId(trimmed)) return true;
  const { context, typed } = splitCakeContext(trimmed);
  return context.length > 0 && typed === "" && extractTurnId(trimmed) === undefined;
}

/** The rows for one message the user sent, live or read back from Antigravity's transcript. */
export function userParts(
  id: string,
  rawText: string,
  images: readonly { readonly data: string; readonly mimeType: string }[] = [],
  options: {
    readonly timestamp?: number;
    readonly markdown?: boolean;
    readonly turnId?: string;
  } = {},
): UiPart[] {
  const { context, typed } = splitCakeContext(rawText);
  const { crossSession, scheduled } = parseUserMessageEnvelope(typed);
  const enveloped = crossSession !== undefined || scheduled !== undefined;
  if (!typed && !images.length) return [];
  const text = (enveloped ? [typed, ...context] : [...context, typed]).filter(Boolean).join("\n\n");
  const parts = partsFromMessage(
    {
      role: "user",
      content: [
        { type: "text", text },
        ...images.map(({ data, mimeType }) => ({ type: "image" as const, data, mimeType })),
      ],
      ...(options.timestamp === undefined ? null : { timestamp: options.timestamp }),
    },
    id,
    false,
    id,
    options.markdown,
    undefined,
    undefined,
    context.length && !enveloped
      ? { _tag: "UserWithReminders", text, notices: [], userText: typed }
      : undefined,
  );
  const turnId = options.turnId ?? extractTurnId(rawText) ?? id;
  return parts.map((part) => {
    if (part.kind !== "text" || part.role !== "user") return part;
    return crossSession
      ? { ...Struct.omit(part, ["crossSession"]), text: typed, turnId }
      : { ...part, turnId };
  });
}
