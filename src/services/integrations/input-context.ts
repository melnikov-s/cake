import { Schema } from "effect";
import type { Attachment } from "../../contracts/conversations/session-contract";
import { attachmentSchema } from "../../contracts/conversations/session-contract";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import type {
  FramedIntegrationInput,
  IntegrationHostInput,
  IntegrationInput,
  UnwrappedIntegrationInput,
} from "../../integration-sdk";
import { imageContent, promptText } from "../pi/runtime/user-message-transport";

/**
 * Context that Cake adds to a message travels in `<cake_context>` before the user's words, so a
 * restarted Cake can strip it and display exactly what the user typed.
 */
export const CAKE_CONTEXT_OPEN = "<cake_context>\n";
export const CAKE_CONTEXT_CLOSE = "\n</cake_context>";

const decodeAttachments = Schema.decodeUnknownSync(Schema.mutable(Schema.Array(attachmentSchema)));

export const wrapCakeContext = (text: string): string =>
  `${CAKE_CONTEXT_OPEN}${text}${CAKE_CONTEXT_CLOSE}`;

export const isCakeContextBlock = (text: string): boolean =>
  text.startsWith(CAKE_CONTEXT_OPEN) && text.endsWith(CAKE_CONTEXT_CLOSE);

/** Whether another session sent this. Nobody there can see the queue or resume it. */
export const isCrossSessionInput = ({ text }: Pick<IntegrationInput, "text">): boolean =>
  parseCrossSessionMessage(text) !== undefined;

/** What an agent gets, as context, to go on with a turn that a restart interrupted. */
export const resumeText =
  "Cake restarted while you were working on the previous message. Continue from where you stopped. Don’t repeat work that is already done.";

const ReadUnknown = Schema.Struct({ readUnknownBy: Schema.String });
/** The agent that may have read this waiting message already, if nobody can tell. */
export const readUnknownBy = ({ metadata }: Pick<IntegrationInput, "metadata">) =>
  Schema.is(ReadUnknown)(metadata) ? metadata.readUnknownBy : undefined;
export function withReadUnknown<A extends Pick<IntegrationInput, "metadata">>(
  input: A,
  agent: string | undefined,
): A {
  if (agent === readUnknownBy(input)) return input;
  const { readUnknownBy: _agent, ...metadata } = input.metadata ?? {};
  return {
    ...input,
    metadata: { ...metadata, ...(agent === undefined ? null : { readUnknownBy: agent }) },
  };
}

/**
 * Separates Cake's injected reminders, extra notes and non-image attachments from the user's
 * visible words so integrations can send a single `<cake_context>` block ahead of user text.
 */
export function frameIntegrationInput(
  { text, displayText = text, attachments = [] }: IntegrationInput,
  options: { readonly notes?: readonly string[] } = {},
): FramedIntegrationInput {
  const files: Attachment[] = attachments.length ? decodeAttachments(attachments) : [];
  const at = text.indexOf(displayText);
  // Cake adds its reminders before or after the exact words the user typed.
  const added =
    at < 0 ? [text] : [text.slice(0, at), text.slice(at + displayText.length)].map((s) => s.trim());
  const context = [...(options.notes ?? []), ...added, promptText("", files)]
    .filter(Boolean)
    .join("\n\n");
  const contextBlock = context ? wrapCakeContext(context) : "";
  const images = files.length
    ? imageContent(files).map(({ data, mimeType }) => ({ data, mimeType }))
    : [];
  const combined = [contextBlock, displayText].filter(Boolean).join("\n\n");
  return {
    context,
    userText: displayText,
    contextBlock,
    text: combined,
    images,
  };
}

/** Strips `<cake_context>` blocks from stored prompt text, returning extracted notes and typed text. */
export function unwrapCakeContext(rawText: string): UnwrappedIntegrationInput {
  const context: string[] = [];
  let rest = rawText;
  while (true) {
    const start = rest.indexOf(CAKE_CONTEXT_OPEN);
    if (start < 0) break;
    const end = rest.indexOf(CAKE_CONTEXT_CLOSE, start + CAKE_CONTEXT_OPEN.length);
    if (end < 0) break;
    const inner = rest.slice(start + CAKE_CONTEXT_OPEN.length, end).trim();
    if (inner) context.push(inner);
    rest = `${rest.slice(0, start)}${rest.slice(end + CAKE_CONTEXT_CLOSE.length)}`;
  }
  return { context, userText: rest.trim() };
}

export const integrationHostInput: IntegrationHostInput = {
  frame: frameIntegrationInput,
  wrapContext: wrapCakeContext,
  unwrap: unwrapCakeContext,
  isCrossSession: isCrossSessionInput,
};
