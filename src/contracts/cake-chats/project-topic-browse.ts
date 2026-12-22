import { Schema } from "effect";
import { ReadableMessageReference } from "../conversations/message-reference";

const topicId = Schema.String.check(
  Schema.isPattern(/^topic-[1-9][0-9]*$/),
  Schema.isMaxLength(25),
);
export const topicOriginalPageChars = 8_000;
const position = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const state = Schema.Literals(["active", "resolved"]);
const source = {
  sessionId: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
  entryId: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
};
const cursor = Schema.Struct({ ...source, position });

export const ProjectTopicBrowseRequest = Schema.TaggedUnion({
  List: { state, before: Schema.optionalKey(position) },
  History: { topicId, after: Schema.optionalKey(cursor) },
  Original: { topicId, ref: ReadableMessageReference, offset: Schema.optionalKey(position) },
});
export type ProjectTopicBrowseRequest = typeof ProjectTopicBrowseRequest.Type;

const ProjectTopicLabel = Schema.Struct({ id: topicId, title: Schema.String, state });
export interface ProjectTopicLabel extends Schema.Schema.Type<typeof ProjectTopicLabel> {}

const ProjectTopicPassage = Schema.Struct({
  ...source,
  ref: ReadableMessageReference,
  role: Schema.Literals(["user", "assistant"]),
  timestamp: Schema.String,
  text: Schema.String,
  offset: position,
  totalChars: position,
  nextOffset: Schema.NullOr(position),
});
export interface ProjectTopicPassage extends Schema.Schema.Type<typeof ProjectTopicPassage> {}

const ProjectTopicBrowseResult = Schema.TaggedUnion({
  List: {
    current: Schema.NullOr(ProjectTopicLabel),
    topics: Schema.Array(ProjectTopicLabel),
    nextBefore: Schema.NullOr(position),
  },
  History: { passages: Schema.Array(ProjectTopicPassage), nextAfter: Schema.NullOr(cursor) },
  Original: { passage: Schema.NullOr(ProjectTopicPassage) },
});
export type ProjectTopicBrowseResult = typeof ProjectTopicBrowseResult.Type;
export const decodeProjectTopicBrowse = Schema.decodeUnknownSync(ProjectTopicBrowseResult);
