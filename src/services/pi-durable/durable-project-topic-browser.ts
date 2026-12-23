import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { Conversation, Cursor, EntryId, EntryRecord } from "@earendil-works/pi-durable";
import {
  topicOriginalPageChars,
  type ProjectTopicBrowseRequest,
  type ProjectTopicBrowseResult,
  type ProjectTopicPassage,
} from "../../contracts/cake-chats/project-topic-browse";
import {
  messageReference,
  parseSessionLink,
} from "../../contracts/conversations/message-reference";
import { readIndexedTopicLinks, type TopicPage, type TopicSource } from "./project-topic-index";

type Attribution = {
  readonly inputs: Readonly<Record<string, { readonly recallTopic?: string }>>;
  readonly generations?: Readonly<Record<string, readonly string[]>>;
  readonly recallTopics?: Readonly<
    Record<
      string,
      {
        readonly title: string;
        readonly state: "active" | "resolved";
        readonly startedAt: number;
        readonly mergedInto?: string;
      }
    >
  >;
  readonly recallCurrent?: { readonly id?: string };
};

type Position = TopicSource & { position: number };
type History = Extract<ProjectTopicBrowseResult, { _tag: "History" }>;
const historySize = 8;
const previewChars = 640;

export const topicEntryId = (value: string): EntryId | undefined => {
  const number = Number(value);
  // SAFETY: Pi entry IDs are positive safe integers, represented canonically in links.
  return Number.isSafeInteger(number) && number > 0 && String(number) === value
    ? (number as EntryId)
    : undefined;
};

const passage = (source: TopicSource, page: TopicPage): ProjectTopicPassage => ({
  sessionId: source.sessionId,
  entryId: source.entryId,
  ref: messageReference(source.sessionId, source.entryId),
  role: page.role,
  timestamp: page.timestamp,
  text: page.text,
  offset: page.offset,
  totalChars: page.totalChars,
  nextOffset: page.nextOffset,
});

const textOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const inSourceOrder = (a: Position, b: Position) =>
  textOrder(a.sessionId, b.sessionId) || a.position - b.position || textOrder(a.entryId, b.entryId);

/** Window reads never dispatch tools or materialize missing index links. Local associations come
 * from committed Pi attribution; explicit links already stored by topic_link use the same originals. */
export async function browseProjectTopics({
  request,
  attribution,
  root,
  indexPath,
  sessionId,
  signal,
  accessible,
  read,
}: {
  request: ProjectTopicBrowseRequest;
  attribution: Attribution;
  root: Conversation;
  indexPath: string;
  sessionId: string;
  signal: AbortSignal;
  accessible(ids: readonly string[]): Promise<readonly string[]>;
  read(source: TopicSource, offset: number, maxChars: number): Promise<TopicPage | undefined>;
}): Promise<ProjectTopicBrowseResult> {
  signal.throwIfAborted();
  const directory = attribution.recallTopics ?? {};
  if (request._tag === "List") {
    const id = attribution.recallCurrent?.id;
    const selected = id ? directory[id] : undefined;
    const current =
      id && selected?.state === "active"
        ? { id, title: selected.title, state: selected.state }
        : null;
    const rows = Object.entries(directory)
      .filter(
        ([id, topic]) =>
          id !== current?.id &&
          !topic.mergedInto &&
          topic.state === request.state &&
          (request.before === undefined || topic.startedAt < request.before),
      )
      .sort(([, a], [, b]) => b.startedAt - a.startedAt)
      .slice(0, 13);
    return {
      _tag: "List",
      current: request.state === "active" ? current : null,
      topics: rows.slice(0, 12).map(([id, { title, state }]) => ({ id, title, state })),
      nextBefore: rows.length > 12 ? (rows[11]?.[1].startedAt ?? null) : null,
    };
  }
  const topic = directory[request.topicId];
  const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
  const directlyLinked = (entry: EntryRecord) => {
    if (entry.conversationId !== root.id) return false;
    if (entry.kind === "pi.user")
      return attribution.inputs[String(entry.id)]?.recallTopic === request.topicId;
    if (entry.kind !== "pi.assistant") return false;
    const owners = attribution.generations?.[String(entry.byTaskId)];
    // Same admission as the recall corpus: all owners must be linked humans.
    // The original reader also rechecks that every owner is still visible.
    return (
      owners?.some((id) => attribution.inputs[id]?.recallTopic === request.topicId) &&
      owners.every((id) => attribution.inputs[id]?.recallTopic !== undefined)
    );
  };
  const rootSource = (id: EntryId) => ({ sessionId, entryId: String(id), position: id });

  if (request._tag === "Original") {
    const unavailable = { _tag: "Original" as const, passage: null };
    const target = parseSessionLink(request.ref);
    if (!topic || !target?.messageId || target.attachmentId) return unavailable;
    const source = { sessionId: target.sessionId, entryId: target.messageId };
    let linked = false;
    if (source.sessionId === sessionId) {
      const id = topicEntryId(source.entryId);
      if (!id) return unavailable;
      const [entry] = (
        await root.entries({ minEntryId: id, maxEntryId: id }, 1, undefined, context)
      ).items;
      linked = Boolean(entry && directlyLinked(entry));
    } else if (!(await accessible([source.sessionId])).includes(source.sessionId))
      return unavailable;
    if (!linked && !readIndexedTopicLinks(indexPath, request.topicId, source).length)
      return unavailable;
    const offset = request.offset ?? 0;
    const page = await read(source, offset, topicOriginalPageChars);
    return {
      _tag: "Original",
      passage: page && offset < page.totalChars ? passage(source, page) : null,
    };
  }

  if (!topic) throw new Error("This topic is no longer available.");
  const links = readIndexedTopicLinks(indexPath, request.topicId);
  const passages: ProjectTopicPassage[] = [];
  const result = (nextAfter: History["nextAfter"]): History => ({
    _tag: "History",
    passages,
    nextAfter,
  });
  const after = request.after;
  let last: Position | undefined;
  if (!after || after.sessionId === sessionId) {
    const explicitRootIds = new Set(
      links.filter((link) => link.sessionId === sessionId).map((link) => link.entryId),
    );
    // A topic starts at its first attributed input, but explicit links may point earlier.
    const from = [...explicitRootIds].reduce(
      (lowest, id) => Math.min(lowest, topicEntryId(id) ?? lowest),
      topic.startedAt,
    );
    const min = topicEntryId(String(Math.max(from, (after?.position ?? 0) + 1)));
    if (min) {
      let cursor: Cursor | undefined;
      // Keep sparse topics bounded even when much of the native transcript is unrelated.
      for (let batch = 0; batch < 8; batch++) {
        const page = await root.entries(
          { order: "ascending", minEntryId: min },
          128,
          cursor,
          context,
        );
        for (const entry of page.items) {
          signal.throwIfAborted();
          const source = rootSource(entry.id);
          if (directlyLinked(entry) || explicitRootIds.has(source.entryId)) {
            const original = await read(source, 0, previewChars);
            if (original) {
              if (passages.length === historySize) return result(last ?? null);
              passages.push(passage(source, original));
            }
          }
          last = source;
        }
        if (!page.next) break;
        if (batch === 7) return result(last ?? null);
        cursor = page.next;
      }
    }
  }

  const external = links.filter(
    (link) =>
      link.sessionId !== sessionId &&
      (!after || after.sessionId === sessionId || textOrder(link.sessionId, after.sessionId) >= 0),
  );
  if (!external.length) return result(null);
  const permitted = new Set(await accessible([...new Set(external.map((link) => link.sessionId))]));
  const ordered: Position[] = [];
  for (const link of external) {
    signal.throwIfAborted();
    if (!permitted.has(link.sessionId)) continue;
    // Read the native position for older explicit links without writing it back.
    const position = link.position ?? (await read(link, 0, 1))?.position;
    if (position === undefined) continue;
    const source = { ...link, position };
    if (!after || after.sessionId === sessionId || inSourceOrder(source, after) > 0)
      ordered.push(source);
  }
  for (const source of ordered.sort(inSourceOrder)) {
    const original = await read(source, 0, previewChars);
    if (original) {
      if (passages.length === historySize) return result(last ?? null);
      passages.push(passage(source, original));
      last = source;
    }
  }
  return result(null);
}
