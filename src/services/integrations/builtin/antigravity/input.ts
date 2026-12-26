import { Schema, Struct } from "effect";
import type { UiPart } from "../../../../contracts/conversations/session-contract";
import type { IntegrationInput } from "../../../../integration-sdk";
import { partsFromMessage } from "../../../pi/runtime/message-projection";
import {
  hasAttachments,
  parseUserMessageEnvelope,
} from "../../../pi/runtime/user-message-transport";
import {
  frameIntegrationInput,
  isCakeContextBlock,
  unwrapCakeContext,
  wrapCakeContext,
} from "../../input-context";
import type { AcpPromptContentBlock } from "./acp";

const turnOpen = '<cake_turn id="';
const turnClose = '" />';

const imageTypes = ["image/bmp", "image/jpeg", "image/png", "image/webp"] as const;
const isImageType = Schema.is(Schema.Literals(imageTypes));
const maxInlineMediaBytes = 30 * 1024 * 1024;

/** Encodes a Cake turn into ACP prompt content blocks for `agy acp`. */
export function antigravityPrompt(
  input: IntegrationInput,
  notes: readonly string[],
): readonly AcpPromptContentBlock[] {
  const marker = `${turnOpen}${input.turnId}${turnClose}`;
  const framed = frameIntegrationInput(input, { notes: [marker, ...notes] });

  let inlineBytes = 0;
  const images = framed.images.flatMap(({ data, mimeType }): AcpPromptContentBlock[] => {
    if (!isImageType(mimeType))
      throw new Error(`Antigravity can’t read ${mimeType} images. Use PNG, JPEG, WebP or BMP.`);
    const bytes = Math.floor((data.length * 3) / 4);
    inlineBytes += bytes;
    if (inlineBytes > maxInlineMediaBytes)
      throw new Error("Images in this message exceed Antigravity’s 30 MiB inline media limit.");
    return [{ type: "image", mimeType, data }];
  });

  const blocks: AcpPromptContentBlock[] = [];
  if (framed.contextBlock) blocks.push({ type: "text", text: framed.contextBlock });
  blocks.push(...images);
  if (framed.userText) blocks.push({ type: "text", text: framed.userText });
  if (!blocks.length) throw new Error("A message requires text or supported attachments.");
  return blocks;
}

/** The messages of one prompt, which can hold several. Each begins with a block that names its turn. */
export function promptMessages(text: string): readonly string[] {
  const starts = [...text.matchAll(/<cake_context>\n<cake_turn id="/g)].map(({ index }) => index);
  if (starts.length < 2) return [text];
  return starts.map((start, at) => text.slice(at ? start : 0, starts[at + 1]).trim());
}

/** Asks Antigravity to continue a turn interrupted by a restart. Nothing appears as typed. */
export const continuationPrompt = (text: string): readonly AcpPromptContentBlock[] => [
  { type: "text", text: wrapCakeContext(text) },
];

/** Extracts the embedded Cake turn ID from a saved user prompt, if present. */
export function extractTurnId(text: string): string | undefined {
  const match = /<cake_turn id="([^"]+)" \/>/.exec(text);
  return match?.[1];
}

function splitAntigravityContext(raw: string) {
  const unwrapped = unwrapCakeContext(raw);
  const context = unwrapped.context
    .map((block) => block.replace(/<cake_turn id="[^"]+" \/>\s*/g, "").trim())
    .filter(Boolean);
  return { context, typed: unwrapped.userText };
}

export function isContinuationText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (isCakeContextBlock(trimmed) && !extractTurnId(trimmed)) return true;
  const { context, typed } = splitAntigravityContext(trimmed);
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
  const { context, typed } = splitAntigravityContext(rawText);
  const { crossSession, scheduled } = parseUserMessageEnvelope(typed);
  const enveloped = crossSession !== undefined || scheduled !== undefined;
  if (!typed && !images.length && !context.some(hasAttachments)) return [];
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
