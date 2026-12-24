import { Schema } from "effect";

/** What the small naming call sees for one message whose reply left out its label. */
export interface TopicLabelRequest {
  readonly message: string;
  readonly attachments: readonly string[];
  /** Start of the visible reply, when there was one. */
  readonly reply: string;
  readonly previous?: { readonly message: string; readonly subjectId?: string };
  /** Open topics and to-dos only. Empty when just a title is missing. */
  readonly subjects: readonly {
    readonly id: string;
    readonly kind: "topic" | "to-do";
    readonly title: string;
  }[];
}

/** An answer to check, not an instruction: Cake revalidates it before filing anything. */
export const TopicLabelAnswer = Schema.Struct({
  subjectId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  title: Schema.optionalKey(Schema.String),
});
export interface TopicLabelAnswer extends Schema.Schema.Type<typeof TopicLabelAnswer> {}

export const TopicStateChange = Schema.Struct({
  topicId: Schema.String.check(Schema.isPattern(/^topic-[1-9][0-9]*$/), Schema.isMaxLength(25)),
  state: Schema.Literals(["active", "resolved"]),
});
export interface TopicStateChange extends Schema.Schema.Type<typeof TopicStateChange> {}
