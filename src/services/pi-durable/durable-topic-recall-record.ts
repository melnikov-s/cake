import type { Message } from "@earendil-works/pi-durable-ai";
import { Predicate, Schema } from "effect";
import { messageReference } from "../../contracts/conversations/message-reference";
import type { TopicPage, TopicSource } from "./project-topic-index";

const Count = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
);
const TopicId = Schema.String.check(Schema.isPattern(/^topic-[1-9][0-9]*$/));
const Topic = Schema.Struct({
  id: TopicId,
  title: Schema.String,
  startedAt: Count,
  state: Schema.Literals(["active", "resolved"]),
});
const TopicRange = Schema.Struct({
  sessionId: Schema.NonEmptyString,
  entryId: Schema.NonEmptyString,
  role: Schema.Literals(["user", "assistant"]),
  timestamp: Schema.String,
  position: Count,
  totalChars: Count,
  offset: Count,
  chars: Count.check(Schema.isLessThanOrEqualTo(4_000)),
  fingerprint: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
});
export interface TopicRange extends Schema.Schema.Type<typeof TopicRange> {}
const SearchHit = Schema.Struct({
  range: TopicRange,
  topicIds: Schema.mutable(Schema.Array(TopicId)).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(12),
  ),
  moreTopicLinks: Schema.Boolean,
});
const RecallResult = Schema.TaggedUnion({
  search: { passages: Schema.mutable(Schema.Array(SearchHit)).check(Schema.isMaxLength(12)) },
  history: {
    topic: Topic,
    passages: Schema.mutable(Schema.Array(TopicRange)).check(Schema.isMaxLength(12)),
    nextAfter: Schema.NullOr(Count),
  },
  original: { topic: Topic, range: TopicRange },
});
const RecallRecord = Schema.Struct({
  version: Schema.Literal(1),
  ownerSessionId: Schema.NonEmptyString,
  result: RecallResult,
});
const decodeRecord = Schema.decodeUnknownOption(RecallRecord);

export function topicRange({ sessionId, entryId }: TopicSource, page: TopicPage): TopicRange {
  const { role, timestamp, position, totalChars, offset, fingerprint } = page;
  return {
    sessionId,
    entryId,
    role,
    timestamp,
    position,
    totalChars,
    offset,
    fingerprint,
    chars: page.text.length,
  };
}

export function topicRecallResult(ownerSessionId: string, result: typeof RecallResult.Type) {
  return {
    output: [
      { type: "text" as const, text: "Project topic recall references (see record details)." },
    ],
    details: { projectTopicRecall: { version: 1, ownerSessionId, result } },
  };
}

/** Only explicit SDK topic result records enter this path; legacy results stay as written. */
export function readTopicRecallRecord(message: Message) {
  if (
    message.role !== "toolResult" ||
    (message.toolName !== "topics_search" && message.toolName !== "topic_history") ||
    !Predicate.isObject(message.details) ||
    !("projectTopicRecall" in message.details)
  )
    return;
  return decodeRecord(message.details.projectTopicRecall);
}

export type ReadTopicRange = (
  range: TopicRange,
  topicIds?: readonly string[],
) => Promise<TopicPage | undefined>;
const unavailable = "That linked original is not available in this topic.";

function replacement(message: Extract<Message, { role: "toolResult" }>, result?: unknown): Message {
  const { details: _record, ...rest } = message;
  return {
    ...rest,
    isError: result === undefined || message.isError,
    content: [
      { type: "text", text: result === undefined ? unavailable : JSON.stringify(result) },
      ...message.content.slice(1),
    ],
  };
}

/** A fork can inherit the record but cannot consume the owning root's lookup. */
export function withoutInheritedTopicRecall(message: Message): Message {
  return message.role === "toolResult" && readTopicRecallRecord(message)
    ? replacement(message)
    : message;
}

export async function materializeTopicRecallResult(
  message: Extract<Message, { role: "toolResult" }>,
  ownerSessionId: string,
  record: ReturnType<typeof decodeRecord>,
  read: ReadTopicRange,
): Promise<Message> {
  const stored =
    record._tag === "Some" && record.value.ownerSessionId === ownerSessionId
      ? record.value.result
      : undefined;
  const passage = async (range: TopicRange, topicIds: readonly string[]) => {
    const page = await read(range, topicIds);
    if (!page) return;
    const { role, timestamp, position, text, offset, totalChars, nextOffset } = page;
    const { sessionId, entryId } = range;
    return {
      sessionId,
      entryId,
      ref: messageReference(sessionId, entryId),
      role,
      timestamp,
      position,
      text,
      offset,
      totalChars,
      nextOffset,
    };
  };
  if (stored?._tag === "search" && message.toolName === "topics_search") {
    const passages = [];
    for (const { range, topicIds, moreTopicLinks } of stored.passages) {
      const live = await passage(range, topicIds);
      if (live) passages.push({ ...live, topicIds, moreTopicLinks });
    }
    return replacement(message, { passages });
  }
  if (stored?._tag === "history" && message.toolName === "topic_history") {
    const { topic, nextAfter } = stored;
    const passages = [];
    for (const range of stored.passages) {
      const live = await passage(range, [topic.id]);
      if (live) passages.push(live);
    }
    return replacement(message, { topic, passages, nextAfter });
  }
  if (stored?._tag === "original" && message.toolName === "topic_history") {
    const live = await passage(stored.range, [stored.topic.id]);
    if (live) return replacement(message, { topic: stored.topic, ...live });
  }
  return replacement(message);
}

const RecentReferences = Schema.fromJsonString(
  Schema.Struct({
    currentTodoId: Schema.optionalKey(Schema.NonEmptyString),
    currentTopicId: Schema.NullOr(TopicId),
    active: Schema.Array(Schema.Struct({ id: TopicId, title: Schema.String })),
    omittedActive: Count,
    recentReferences: Schema.Array(TopicRange).check(Schema.isMaxLength(4)),
  }),
);
const decodeRecent = Schema.decodeUnknownOption(RecentReferences);
const topicBlock = /(?:^|\n)<project-topic-recall>\n([^\n]*)\n<\/project-topic-recall>(?=\n|$)/;
export const encodeTopicBlock = (data: unknown) =>
  `<project-topic-recall>\n${JSON.stringify(data).replaceAll("<", "\\u003c")}\n</project-topic-recall>`;

/** Call only on Cake-generated heads/deltas, never on authored markup. */
export async function materializeTopicHandoff(
  message: Message,
  read: ReadTopicRange,
): Promise<Message> {
  if (message.role !== "user" || typeof message.content !== "string") return message;
  const block = topicBlock.exec(message.content);
  const decoded = block?.[1] ? decodeRecent(block[1]) : undefined;
  if (!block || decoded?._tag !== "Some") return message;
  const { recentReferences, ...directory } = decoded.value;
  const recent = [];
  for (const range of recentReferences) {
    const page = await read(range);
    if (page)
      recent.push({
        role: page.role,
        text: page.text,
        ref: messageReference(range.sessionId, range.entryId),
        nextOffset: page.nextOffset,
      });
  }
  const prefix = message.content.slice(0, block.index + (block[0].startsWith("\n") ? 1 : 0));
  return {
    ...message,
    content:
      prefix +
      encodeTopicBlock({ ...directory, ...(recent.length ? { recent } : null) }) +
      message.content.slice(block.index + block[0].length),
  };
}
