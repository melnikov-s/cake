import { Schema } from "effect";

/** A message to clean up before it is sent, with what the conversation is about. */
export const MessageCleanupInput = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(262_144)),
  comments: Schema.Array(
    Schema.Struct({
      /** The text or file that the comment is on. */
      about: Schema.String.check(Schema.isMaxLength(600)),
      comment: Schema.String.check(Schema.isMaxLength(16_000)),
    }),
  ).check(Schema.isMaxLength(2_000)),
  recentMessages: Schema.Array(
    Schema.Struct({
      from: Schema.Literals(["user", "assistant", "other agent"]),
      text: Schema.String.check(Schema.isMaxLength(1_000)),
    }),
  ).check(Schema.isMaxLength(20)),
  sessionId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  /** The project folder or worktree that the conversation works in. */
  directory: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8_192))),
});
export interface MessageCleanupInput extends Schema.Schema.Type<typeof MessageCleanupInput> {}

export const CleanedMessage = Schema.Struct({
  text: Schema.String,
  /** One for each comment, in the same order. */
  comments: Schema.Array(Schema.String),
});
export interface CleanedMessage extends Schema.Schema.Type<typeof CleanedMessage> {}

const words = (text: string) => text.split(/\s+/u).filter(Boolean).length;

/** Commands are not prose, and a word or two has nothing to clean up. */
export const canCleanUp = (text: string, comments: readonly string[]) =>
  !/^[!/]/.test(text) && [text, ...comments].some((item) => words(item) > 2);
