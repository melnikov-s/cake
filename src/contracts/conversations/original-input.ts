import { Schema } from "effect";
import type { Attachment } from "./session-contract";

/**
 * What the person said before Cake cleaned up their message. It has only the parts that changed,
 * and never reaches the model with the message. Agents read it from memory when they need it.
 */
export const OriginalInput = Schema.Struct({
  text: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(262_144))),
  /** A comment has no identity of its own on every kind of attachment, so its new text names it. */
  comments: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        comment: Schema.String.check(Schema.isMaxLength(16_000)),
        original: Schema.String.check(Schema.isMaxLength(16_000)),
      }),
    ).check(Schema.isMaxLength(2_000)),
  ),
});
export interface OriginalInput extends Schema.Schema.Type<typeof OriginalInput> {}

/** A comment the person wrote on something they attached. */
export interface MessageComment {
  /** What it is about. */
  readonly about: string;
  readonly comment: string;
}

/** The person's comments, in the order that `mapComments` visits them. */
export function messageComments(attachments: readonly Attachment[]): MessageComment[] {
  return attachments.flatMap((item) => {
    if (item.kind === "annotation")
      return item.annotations.flatMap(({ comment, selectedText }) =>
        comment?.trim() ? [{ about: selectedText, comment }] : [],
      );
    return item.kind === "source" && item.comment?.trim()
      ? [{ about: item.selectedText ?? item.name, comment: item.comment }]
      : [];
  });
}

export function mapComments(
  attachments: readonly Attachment[],
  change: (comment: string, index: number) => string,
): Attachment[] {
  let index = 0;
  return attachments.map((item): Attachment => {
    if (item.kind === "annotation")
      return {
        ...item,
        annotations: item.annotations.map((annotation) =>
          annotation.comment?.trim()
            ? { ...annotation, comment: change(annotation.comment, index++) }
            : annotation,
        ),
      };
    return item.kind === "source" && item.comment?.trim()
      ? { ...item, comment: change(item.comment, index++) }
      : item;
  });
}

interface MessageInput {
  readonly text: string;
  readonly attachments: readonly Attachment[];
}

/** What a cleaned message has to keep, or undefined if nothing changed. */
export function originalOf(before: MessageInput, after: MessageInput): OriginalInput | undefined {
  const cleaned = messageComments(after.attachments);
  const comments = messageComments(before.attachments).flatMap(({ comment: original }, index) => {
    const comment = cleaned[index]?.comment;
    return comment === undefined || comment === original ? [] : [{ comment, original }];
  });
  if (before.text === after.text && !comments.length) return undefined;
  return {
    ...(before.text === after.text ? null : { text: before.text }),
    ...(comments.length ? { comments } : null),
  };
}

/** The message as the person wrote it, for the composer. */
export function restoreOriginal(input: MessageInput & { readonly original?: OriginalInput }) {
  const { original } = input;
  const originals = new Map(
    original?.comments?.map((item) => [item.comment, item.original] as const),
  );
  return {
    text: original?.text ?? input.text,
    attachments: originals.size
      ? mapComments(input.attachments, (comment) => originals.get(comment) ?? comment)
      : [...input.attachments],
  };
}

/** The same as one text, for memory. */
export const originalText = ({ text, comments = [] }: OriginalInput) =>
  [text, ...comments.map(({ original }) => `Comment: ${original}`)]
    .filter((part) => part !== undefined)
    .join("\n");
