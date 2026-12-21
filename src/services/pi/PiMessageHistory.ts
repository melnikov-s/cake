import { openExisting } from "./runtime/session-history";
import { Effect } from "effect";
import type {
  MessageListInput,
  MessageReadInput,
} from "../../contracts/conversations/message-reference";
import { SessionChatError } from "../../contracts/conversations/conversation-data";
import { findSessionFileById } from "../storage/session-files";
import { listMessageReferences, readMessageReference } from "./runtime/message-references";
import { internalInputOrigins } from "./runtime/internal-input-projection";
import { topicDialogue } from "./runtime/topic-dialogue";

interface Target {
  readonly sessionId: string;
  readonly workingDirectory: string;
  readonly sessionDirectory: string;
}

/** Stateless Pi disk adapter: no agent assembly, extensions, worktree restoration,
 * or model/thinking configuration writes. Pi remains the only transcript store. */
const openOriginal = Effect.fn("PiMessageHistory.openOriginal")(function* (target: Target) {
  return yield* Effect.tryPromise({
    try: async () => {
      const path = await findSessionFileById(target.sessionId, {
        workingDirectory: target.workingDirectory,
        root: target.sessionDirectory,
      });
      if (!path) throw new Error("The original Pi session is missing or inaccessible");
      return openExisting(path, target.workingDirectory, target.sessionId);
    },
    catch: (cause) =>
      new SessionChatError({
        operation: "messages.read",
        message: cause instanceof Error ? cause.message : String(cause),
      }),
  });
});

export const list = Effect.fn("PiMessageHistory.list")(function* (
  target: Target,
  input: MessageListInput & { readonly entryId?: string },
) {
  const manager = yield* openOriginal(target);
  return listMessageReferences(manager, input);
});

export const readTopicDialogue = Effect.fn("PiMessageHistory.readTopicDialogue")(function* (
  target: Target,
  entryId: string,
  offset: number,
  maxChars: number,
) {
  const manager = yield* openOriginal(target);
  if (manager.getSessionId() !== target.sessionId) return;
  const originals = manager.getEntries();
  const position = originals.findIndex((item) => item.id === entryId);
  const entry = originals[position];
  if (entry?.type !== "message") return;
  const role = entry.message.role;
  if (role !== "assistant" && role !== "user") return;
  const text = topicDialogue(
    entry.message,
    role === "user" ? internalInputOrigins(originals).get(entry.id) : undefined,
  );
  if (text === undefined) return;
  const page = text.slice(offset, offset + maxChars);
  return {
    role,
    timestamp: entry.timestamp,
    position,
    text: page,
    offset,
    totalChars: text.length,
    nextOffset: offset + page.length < text.length ? offset + page.length : null,
  };
});

export const read = Effect.fn("PiMessageHistory.read")(function* (
  target: Target,
  input: Omit<MessageReadInput, "ref"> & { readonly entryId: string },
) {
  const manager = yield* openOriginal(target);
  return yield* Effect.try({
    try: () => readMessageReference(manager, input),
    catch: (cause) =>
      new SessionChatError({
        operation: "messages.read",
        message: cause instanceof Error ? cause.message : String(cause),
      }),
  });
});
