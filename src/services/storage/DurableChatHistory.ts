import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Effect, Option, Result, Schema } from "effect";
import { InternalInput, withoutPassiveNotices } from "../../contracts/conversations/internal-input";
import { PresetContext } from "../../contracts/model-presets/preset-context";
import { ThinkingLevel } from "../../contracts/models/catalog";
import type { JsonObject } from "../../contracts/serialization/json-contract";
import { untitledHistoryTitle, UNTITLED_TOPIC_TITLE } from "../../utils/topic-title";
import { isTopicHumanInput } from "../pi/runtime/internal-input-projection";
import { splitContextReminders } from "../pi/runtime/session-context-reminders";
import { parseContextAttachmentBlocks } from "../pi/runtime/user-message-transport";
import { attachmentSummary } from "../../utils/attachment-summary";

/**
 * Reads the dialogue, labels and model of a permanent chat from the Pi Durable database it used to
 * run on. Read-only and best effort: tool calls, reasoning, images and side chats that were never
 * merged stay behind, and an entry that can't be read is counted and skipped.
 */
interface DurableChatMessage {
  readonly entryId: string;
  /** The user message that a reply answers, or the message itself. */
  readonly turnEntryId?: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  /** The user's comments, and the names of what they attached. */
  readonly attached?: string;
  readonly createdAt: number;
  /** Said before a tool call, or before the reply was stopped. */
  readonly interim?: true;
  /** What its label said. Absent when the message continues the one before it. */
  readonly label?: DurableChatLabel;
}
export interface DurableChatLabel {
  readonly todoId?: string;
  readonly topic?: { readonly id: string; readonly title: string };
}

/** What the chat ran on. Fast mode was saved elsewhere. */
const ChatModel = Schema.Struct({
  provider: Schema.String,
  modelId: Schema.String,
  thinkingLevel: ThinkingLevel,
  preset: Schema.optionalKey(PresetContext),
});
export interface DurableChatModel extends Schema.Schema.Type<typeof ChatModel> {}

class DurableChatHistoryError extends Schema.TaggedError<DurableChatHistoryError>()(
  "DurableChatHistoryError",
  { path: Schema.String, message: Schema.String },
) {}

const TextBlocks = Schema.Union([
  Schema.String,
  Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) })),
]);
const Message = Schema.Struct({
  role: Schema.String,
  content: TextBlocks,
  timestamp: Schema.Number,
  stopReason: Schema.optionalKey(Schema.String),
});
const Entry = Schema.fromJsonString(
  Schema.Struct({
    kind: Schema.String,
    model: Schema.optionalKey(Schema.Array(Message)),
    /** Dialogue of a merged side chat. */
    data: Schema.optionalKey(
      Schema.Struct({
        messages: Schema.optionalKey(
          Schema.Array(Schema.Struct({ ...Message.fields, sourceEntryId: Schema.String })),
        ),
      }),
    ),
  }),
);
/** What Cake recorded in front of the text of every input. */
const Presentation = Schema.fromJsonString(
  Schema.Struct({
    textLength: Schema.Int,
    textOffset: Schema.optionalKey(Schema.Int),
    internal: Schema.optionalKey(InternalInput),
    subagentReport: Schema.optionalKey(Schema.Unknown),
    files: Schema.Array(Schema.Struct({ name: Schema.optionalKey(Schema.String) })),
    imageNames: Schema.Array(Schema.String),
  }),
);
const Labels = Schema.Struct({
  inputs: Schema.Record(
    Schema.String,
    Schema.Struct({
      todoId: Schema.NullOr(Schema.String),
      /** A title starts a section; null continues it. */
      topicTitle: Schema.optionalKey(Schema.NullOr(Schema.String)),
      recallTopic: Schema.optionalKey(Schema.String),
    }),
  ),
  recallTopics: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        title: Schema.String,
        startedAt: Schema.Int,
        /** Another topic, or the to-do it turned out to be about. */
        mergedInto: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});
type Labels = typeof Labels.Type;

const Change = Schema.Union([
  Schema.Tuple([Schema.Literal("s"), Schema.NonEmptyArray(Schema.String), Schema.Json]),
  Schema.Tuple([Schema.Literal("d"), Schema.NonEmptyArray(Schema.String)]),
]);
const decodeRevision = Schema.decodeUnknownSync(
  Schema.Struct({ kind: Schema.Literals(["base", "delta"]), content: Schema.String }),
);
const decodeAgent = Schema.decodeUnknownSync(
  Schema.Struct({
    model: Schema.optionalKey(
      Schema.NullOr(Schema.Struct({ provider: Schema.String, modelId: Schema.String })),
    ),
    thinkingLevel: Schema.optionalKey(ThinkingLevel),
  }),
);
const decodePreset = Schema.decodeUnknownSync(
  Schema.Struct({ preset: Schema.optionalKey(PresetContext) }),
);
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));
const decodeChanges = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Change)));
const isObject = (value: Schema.Json): value is JsonObject =>
  value instanceof Object && !Array.isArray(value);

/** A document of the main chat as of its last revision: a base value, then changes to paths in it. */
function readDocument(db: DatabaseSync, kind: string): Schema.Json | undefined {
  let value: Schema.Json | undefined;
  const rows = db
    .prepare(
      `SELECT r.kind, r.content FROM document_revisions r JOIN documents d ON d.id = r.document_id
       WHERE d.kind = ? AND d.scope_kind = 'conversation' AND d.owner_id = 1
       ORDER BY d.id, r.seq`,
    )
    .all(kind);
  for (const row of rows) {
    const { kind, content } = decodeRevision(row);
    if (kind === "base") value = decodeJson(content);
    else
      for (const change of decodeChanges(content))
        value = changed(value ?? {}, change[1], change[2]);
  }
  return value;
}
const readLabels = (db: DatabaseSync): Labels =>
  Schema.decodeUnknownSync(Labels)(readDocument(db, "cake.task-attribution") ?? { inputs: {} });

/** Undefined when nobody chose a model. */
function readModel(db: DatabaseSync): DurableChatModel | undefined {
  const { model, thinkingLevel } = decodeAgent(readDocument(db, "pi.agent") ?? {});
  if (!model) return undefined;
  const { preset } = decodePreset(readDocument(db, "cake.model-preset") ?? {});
  return { ...model, thinkingLevel: thinkingLevel ?? "off", ...(preset ? { preset } : null) };
}
function changed(value: Schema.Json, path: readonly string[], next?: Schema.Json): Schema.Json {
  const [key, ...rest] = path;
  if (key === undefined || !isObject(value)) return value;
  const { [key]: previous, ...others } = value;
  if (rest.length) return { ...value, [key]: changed(previous ?? {}, rest, next) };
  return next === undefined ? others : { ...value, [key]: next };
}

const topicPattern = /^topic-/;
function labelOf(labels: Labels, entryId: string, at: number): DurableChatLabel | undefined {
  const input = labels.inputs[entryId];
  if (!input) return;
  const known = input.recallTopic;
  const home = (known && labels.recallTopics?.[known]?.mergedInto) ?? known;
  const topic = home === undefined ? undefined : labels.recallTopics?.[home];
  const todoId = input.todoId ?? (home && !topicPattern.test(home) ? home : undefined);
  const title = topic?.title ?? input.topicTitle ?? undefined;
  // Neither a home nor a heading of its own: it continues the message before it.
  if (todoId === undefined && title === undefined) return;
  return {
    ...(todoId === undefined ? null : { todoId }),
    ...(title === undefined
      ? null
      : {
          topic: {
            id: topic && home ? home : `section-${entryId}`,
            title: title === UNTITLED_TOPIC_TITLE ? untitledHistoryTitle(at) : title,
          },
        }),
  };
}

const presentation = /^<cake-input-presentation>([^\n]*)<\/cake-input-presentation>\n/;
const hiddenLabel = /<cake-todo>\s*\{[^<]*\}\s*<\/cake-todo>\s*/g;
const unfinishedLabel = /^\s*<cake-todo>[^\n]*$/;
const isText = Schema.is(Schema.String);
const textOf = (content: typeof TextBlocks.Type) =>
  isText(content)
    ? content
    : content.flatMap(({ type, text }) => (type === "text" && text ? [text] : [])).join("\n");

/** What the user wrote, or undefined for anything Cake or another agent sent. */
function humanMessage(
  content: typeof TextBlocks.Type,
): Pick<DurableChatMessage, "text" | "attached"> | undefined {
  const raw = textOf(content);
  const match = presentation.exec(raw);
  if (!match) return { text: raw };
  const input = Schema.decodeUnknownSync(Presentation)(match[1]);
  const start = match[0].length + (input.textOffset ?? 0);
  const text = raw.slice(start, start + input.textLength);
  if (input.subagentReport !== undefined || !isTopicHumanInput(text, input.internal)) return;
  const words =
    input.internal?._tag === "UserWithReminders" && input.internal.userText !== undefined
      ? input.internal.userText
      : splitContextReminders(withoutPassiveNotices(text, input.internal)).text;
  const names = [...input.files.flatMap(({ name }) => name ?? []), ...input.imageNames];
  // Comments and stored files follow the message as blocks of data.
  const summary = attachmentSummary(parseContextAttachmentBlocks(raw).attachments);
  if (!words.trim() && names.length && !summary) return { text: `[Attached: ${names.join(", ")}]` };
  const attached = [...names.map((name) => `Attached: ${name}`), ...(summary ? [summary] : [])];
  return { text: words, ...(attached.length ? { attached: attached.join("\n") } : null) };
}
/** What the agent said, without its hidden label, which a stopped reply can end in. */
const replyText = ({ content }: typeof Message.Type) =>
  textOf(content).replace(hiddenLabel, "").replace(unfinishedLabel, "").trimStart();
const isInterim = ({ stopReason }: typeof Message.Type) =>
  stopReason !== undefined && stopReason !== "stop" && stopReason !== "length";

const PAGE = 500;
const decodeRow = Schema.decodeUnknownSync(
  Schema.Struct({ id: Schema.Int, record: Schema.String }),
);
const decodeEntry = Schema.decodeUnknownOption(Entry);

const readHistory = Effect.fn("DurableChatHistory.read")(function* (db: DatabaseSync) {
  // Its dialogue matters more than its model.
  const model = Result.try(() => readModel(db));
  const labels = readLabels(db);
  const messages: DurableChatMessage[] = [];
  let skipped = 0;
  let turnEntryId: string | undefined;
  const add = (message: DurableChatMessage) => {
    if (message.text.trim() || message.attached) messages.push(message);
  };
  // Much faster than parsing every tool result. Quotes inside JSON text are escaped, so only a
  // real key can match.
  const page = db.prepare(
    `SELECT id, record FROM entries WHERE conversation_id = 1 AND id > ? AND (
       instr(record, '"kind":"pi.user"') OR instr(record, '"kind":"pi.assistant"')
       OR instr(record, '"kind":"cake.side-chat-import/v1"'))
     ORDER BY id LIMIT ${PAGE}`,
  );
  let after = -1;
  while (true) {
    const rows = page.all(after).map((row) => decodeRow(row));
    for (const { id, record } of rows) {
      after = id;
      const entryId = String(id);
      const entry = Option.getOrUndefined(decodeEntry(record));
      if (!entry) {
        skipped++;
        continue;
      }
      for (const { sourceEntryId, ...message } of entry.data?.messages ?? []) {
        const text = message.role === "user" ? textOf(message.content) : replyText(message);
        if (message.role !== "user" && message.role !== "assistant") continue;
        add({
          entryId: sourceEntryId,
          role: message.role,
          text,
          createdAt: message.timestamp,
          ...(isInterim(message) ? { interim: true } : null),
        });
      }
      const message = entry.model?.find(({ role }) => role === "user" || role === "assistant");
      if (!message) continue;
      if (message.role === "assistant") {
        add({
          entryId,
          ...(turnEntryId === undefined ? null : { turnEntryId }),
          role: "assistant",
          text: replyText(message),
          createdAt: message.timestamp,
          ...(isInterim(message) ? { interim: true } : null),
        });
        continue;
      }
      const parsed = yield* Effect.result(Effect.try(() => humanMessage(message.content)));
      if (parsed._tag === "Success") {
        const written = parsed.success;
        turnEntryId = written && entryId;
        if (!written) continue;
        const label = labelOf(labels, entryId, message.timestamp);
        add({
          entryId,
          turnEntryId: entryId,
          role: "user",
          ...written,
          createdAt: message.timestamp,
          ...(label ? { label } : null),
        });
      } else {
        turnEntryId = undefined;
        skipped++;
      }
    }
    if (rows.length < PAGE) return { messages, skipped, model };
    // A long history must not hold up the rest of Cake.
    yield* Effect.yieldNow;
  }
});

/** Oldest first. Undefined when the chat never ran on Durable. */
export const readDurableChatHistory = Effect.fn("DurableChatHistory.open")(function* (
  directory: string,
) {
  const path = join(directory, "coordinator.sqlite");
  if (!existsSync(path)) return undefined;
  return yield* Effect.acquireUseRelease(
    Effect.try({
      try: () => new DatabaseSync(path, { readOnly: true }),
      catch: (cause) => new DurableChatHistoryError({ path, message: String(cause) }),
    }),
    (db) =>
      readHistory(db).pipe(
        Effect.catchDefect((cause) =>
          Effect.fail(new DurableChatHistoryError({ path, message: String(cause) })),
        ),
      ),
    (db) => Effect.sync(() => db.close()),
  );
});
