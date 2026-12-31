import { Effect } from "effect";
import type { Attachment } from "../../contracts/conversations/session-contract";
import { TaskInputStorage } from "../../services/storage/TaskInputStorage";
import {
  SessionChatError,
  type SessionChatPromptInput,
} from "../../contracts/conversations/conversation-data";
import { parseSessionLink } from "../../contracts/conversations/message-reference";
import type { WidgetMessage } from "../../contracts/widgets/widget-message";

/** A session that hears from one with inputs can name their files, so the chat's limits follow. */
export const inheritTaskInputProtection = Effect.fn("Conversations.inheritTaskInputProtection")(
  function* (sourceSessionId: string, recipientSessionId: string) {
    const inputs = yield* TaskInputStorage;
    if (yield* inputs.isRecipient(sourceSessionId))
      yield* inputs.protectRecipient(recipientSessionId);
  },
);

/**
 * A report brings a session's words, never the inputs it was given: the chat needs its own grant
 * for those. The words stay another agent's data, under that agent's name.
 */
export const prepareCoordinatorMessage = Effect.fn("Conversations.prepareCoordinatorMessage")(
  function* (input: SessionChatPromptInput) {
    if (!input.crossSession || input.crossSession.generatedNotice) return input;
    const { sender, sourceMessageRef } = input.crossSession;
    if (!(yield* (yield* TaskInputStorage).isRecipient(sender.sessionId))) return input;
    if (sourceMessageRef && parseSessionLink(sourceMessageRef)?.sessionId !== sender.sessionId)
      return yield* new SessionChatError({
        operation: "deliver",
        message: "The response source must belong to the sending session",
      });
    return { ...input, attachments: [] };
  },
);

/** Kind-specific policy belongs before Pi admission, not in a coordinator instruction. */
export const prepareTaskInputs = Effect.fn("Conversations.prepareTaskInputs")(function* (
  sessionId: string,
  coordinator: boolean,
  attachments: readonly Attachment[],
) {
  if (!attachments.length) return attachments;
  const inputs = yield* TaskInputStorage;
  if (!coordinator) {
    // Widget items stay inline references; stored originals remain for real payloads.
    if (!attachments.some((attachment) => attachment.kind === "widget-item"))
      return yield* inputs.resolve(sessionId, attachments);
    const resolved: Attachment[] = [];
    for (const attachment of attachments)
      resolved.push(
        ...(attachment.kind === "widget-item"
          ? [attachment]
          : yield* inputs.resolve(sessionId, [attachment])),
      );
    return resolved;
  }
  // Annotations quote the coordinator's own transcript, so they stay inline and
  // render exactly as in Project Sessions. Widget items are small capped references
  // (label, item ID, data) that the recipient must see to act on; widgets can already
  // prompt any chat directly, so isolating them adds no boundary. Every other original
  // is isolated.
  const result: Attachment[] = [];
  for (const attachment of attachments)
    result.push(
      ...(attachment.kind === "annotation" || attachment.kind === "widget-item"
        ? [attachment]
        : yield* inputs.isolate(sessionId, [attachment])),
    );
  return result;
});

/** Keeps every picture of a widget's message where the transcript can read it later. */
export const storeWidgetMessage = Effect.fn("Conversations.storeWidgetMessage")(function* (
  { sessionId, widgetMessage }: Pick<SessionChatPromptInput, "sessionId" | "widgetMessage">,
  /** What the agent gets, already stored. */
  attachments: readonly Attachment[],
) {
  if (!widgetMessage) return undefined;
  const { widget, userImages } = widgetMessage;
  const inputs = yield* TaskInputStorage;
  const shown = attachments.flatMap((attachment) => {
    if (attachment.kind === "forwarded-input") return [];
    const reference = attachment.kind === "input" ? attachment : attachment.inputReference;
    return reference ? [{ name: reference.name, reference }] : [];
  });
  const userOnly = yield* inputs.isolate(sessionId, userImages, { userOnly: true });
  return {
    widget,
    sessionId,
    pictures: [
      ...shown,
      ...userOnly.map((reference) => ({
        name: reference.name,
        reference,
        userOnly: true as const,
      })),
    ],
  } satisfies WidgetMessage;
});
