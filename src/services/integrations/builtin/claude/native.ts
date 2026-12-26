import { open, readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { Option, Schema } from "effect";
import { configDirectory } from "./program";

/** Every content block Cake shows. Unknown kinds and fields pass through and are ignored. */
const Block = Schema.Struct({
  type: Schema.String,
  text: Schema.optional(Schema.String),
  thinking: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  input: Schema.optional(Schema.Json),
  tool_use_id: Schema.optional(Schema.String),
  content: Schema.optional(Schema.Json),
  is_error: Schema.optional(Schema.NullOr(Schema.Boolean)),
  source: Schema.optional(
    Schema.Struct({
      type: Schema.String,
      media_type: Schema.optional(Schema.String),
      data: Schema.optional(Schema.String),
    }),
  ),
});
export interface Block extends Schema.Schema.Type<typeof Block> {}
const Content = Schema.Union([Schema.String, Schema.Array(Block)]);

/** What one request read from and wrote to the prompt cache. */
const CacheUse = Schema.Struct({
  cache_read_input_tokens: Schema.optional(Schema.NullOr(Schema.Int)),
  cache_creation_input_tokens: Schema.optional(Schema.NullOr(Schema.Int)),
  cache_creation: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        ephemeral_5m_input_tokens: Schema.optional(Schema.Int),
        ephemeral_1h_input_tokens: Schema.optional(Schema.Int),
      }),
    ),
  ),
});
export interface CacheUse extends Schema.Schema.Type<typeof CacheUse> {}
export const cacheUse = Schema.decodeUnknownOption(CacheUse);
const RequestUse = Schema.Struct({
  ...CacheUse.fields,
  input_tokens: Schema.optional(Schema.NullOr(Schema.Int)),
  output_tokens: Schema.optional(Schema.NullOr(Schema.Int)),
});
const requestUse = Schema.decodeUnknownOption(RequestUse);

const Message = Schema.Struct({
  id: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  content: Content,
  stop_reason: Schema.optional(Schema.NullOr(Schema.String)),
  /** Decoded apart, so that an unknown format cannot cost the message. */
  usage: Schema.optional(Schema.Unknown),
});
/** What an edit reports. Other tools report other fields. */
const ToolReport = Schema.Struct({
  structuredPatch: Schema.optional(
    Schema.Array(
      Schema.Struct({
        oldStart: Schema.Number,
        oldLines: Schema.Number,
        newStart: Schema.Number,
        newLines: Schema.Number,
        lines: Schema.Array(Schema.String),
      }),
    ),
  ),
  /** The subagent that ran the call; its own transcript is a separate file. */
  agentId: Schema.optional(Schema.String),
});
export type ToolReport = typeof ToolReport.Type;
export const toolReport = Schema.decodeUnknownOption(ToolReport);
export const contentBlocks = Schema.decodeUnknownOption(Content);

const flag = Schema.optional(Schema.NullOr(Schema.Boolean));
const Line = Schema.Struct({
  type: Schema.String,
  subtype: Schema.optional(Schema.String),
  uuid: Schema.String,
  parentUuid: Schema.optional(Schema.NullOr(Schema.String)),
  /** A compaction starts a new chain; this is where the old one ended. */
  logicalParentUuid: Schema.optional(Schema.NullOr(Schema.String)),
  timestamp: Schema.optional(Schema.String),
  message: Schema.optional(Message),
  isSidechain: flag,
  isMeta: flag,
  isCompactSummary: flag,
  isApiErrorMessage: flag,
  origin: Schema.optional(Schema.NullOr(Schema.Struct({ kind: Schema.String }))),
  forkedFrom: Schema.optional(
    Schema.NullOr(Schema.Struct({ messageUuid: Schema.optional(Schema.String) })),
  ),
  compactMetadata: Schema.optional(Schema.Struct({ preTokens: Schema.optional(Schema.Number) })),
  attachment: Schema.optional(
    Schema.Struct({
      type: Schema.String,
      prompt: Schema.optional(Content),
      source_uuid: Schema.optional(Schema.String),
      isMeta: flag,
      origin: Schema.optional(Schema.NullOr(Schema.Struct({ kind: Schema.String }))),
    }),
  ),
  toolUseResult: Schema.optional(Schema.Unknown),
});
type Line = typeof Line.Type;
const decodeLine = Schema.decodeUnknownOption(Line);
const Fields = Schema.Record(Schema.String, Schema.Unknown);
export type Fields = typeof Fields.Type;
const decodeFields = Schema.decodeUnknownOption(Schema.fromJsonString(Fields));

/** One message as Cake shows it, from the live stream or from Claude Code's own file. */
export interface NativeEntry {
  readonly uuid: string;
  /** `pruned` marks where Cake took tool activity out of the context. */
  readonly role: "user" | "assistant" | "compaction" | "pruned";
  readonly messageId?: string;
  readonly model?: string;
  readonly content: string | readonly Block[];
  readonly timestamp?: number;
  readonly cacheUse?: CacheUse;
  /** Written by Claude Code, not by the user. */
  readonly synthetic?: boolean;
  /** Its ID in the session that this one is a copy of. */
  readonly copyOf?: string;
  readonly apiError?: boolean;
  /** Why this reply ended. `null` when Claude Code does not say, as in the live stream. */
  readonly stopReason?: string | null;
  /** Read by a turn that was already running. */
  readonly steered?: boolean;
  /** Read together with the message after it, which the same reply answers. */
  readonly together?: boolean;
  readonly report?: ToolReport;
  readonly tokensBefore?: number;
  /** The tool call whose subagent wrote this. */
  readonly parentToolUseId?: string;
}

const time = (value: string | undefined) => {
  const parsed = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(parsed) ? undefined : parsed;
};
const fromHuman = (origin: { readonly kind: string } | null | undefined) =>
  !origin || origin.kind === "human";

function entryOf(line: Line, tokensBefore: number | undefined): NativeEntry | undefined {
  const { uuid, message, attachment } = line;
  const timestamp = time(line.timestamp);
  const at = timestamp === undefined ? null : { timestamp };
  if (attachment?.type === "queued_command" && attachment.prompt !== undefined)
    return {
      uuid: attachment.source_uuid ?? uuid,
      role: "user",
      content: attachment.prompt,
      steered: true,
      synthetic: attachment.isMeta === true || !fromHuman(attachment.origin),
      ...at,
    };
  if (!message || (line.type !== "user" && line.type !== "assistant")) return undefined;
  if (line.isCompactSummary)
    return {
      uuid,
      role: "compaction",
      content: message.content,
      ...(tokensBefore === undefined ? null : { tokensBefore }),
      ...at,
    };
  const report = Option.getOrUndefined(toolReport(line.toolUseResult));
  const used = Option.getOrUndefined(cacheUse(message.usage));
  return {
    uuid,
    role: line.type,
    content: message.content,
    synthetic: line.isMeta === true || !fromHuman(line.origin),
    ...(line.forkedFrom?.messageUuid ? { copyOf: line.forkedFrom.messageUuid } : null),
    apiError: line.isApiErrorMessage === true,
    stopReason: message.stop_reason ?? null,
    ...(message.id ? { messageId: message.id } : null),
    ...(message.model ? { model: message.model } : null),
    ...(report ? { report } : null),
    ...(used ? { cacheUse: used } : null),
    ...at,
  };
}

const blocksOf = (line: Line, type: string) =>
  line.message && !Schema.is(Schema.String)(line.message.content)
    ? line.message.content.filter((block) => block.type === type)
    : [];

/**
 * The conversation as the user saw it, in order, from the lines of a transcript file. Rewound
 * branches are left out. Unlike the SDK's reader, this continues past a compaction, which would
 * otherwise hide everything before it after a restart. `undefined` when a parent is missing, so
 * that nobody can tell which lines belong together.
 */
function conversationLines(lines: readonly Line[]): readonly Line[] | undefined {
  const byId = new Map(lines.map((line) => [line.uuid, line]));
  const main = lines.filter((line) => !line.isSidechain);
  const shown = new Set<string>();
  let current = main.findLast(
    (line) => line.type === "user" || line.type === "assistant" || line.attachment?.prompt,
  );
  while (current && !shown.has(current.uuid)) {
    shown.add(current.uuid);
    const { parentUuid, logicalParentUuid } = current;
    if (parentUuid && !byId.has(parentUuid)) return undefined;
    current = byId.get(parentUuid ?? logicalParentUuid ?? "");
  }
  // Calls made in parallel hang off one another, so the chain passes through only one result.
  const messages = new Set(
    main.flatMap((line) => (shown.has(line.uuid) && line.message?.id ? [line.message.id] : [])),
  );
  const calls = new Set<string>();
  for (const line of main) {
    if (line.message?.id && messages.has(line.message.id)) shown.add(line.uuid);
    if (shown.has(line.uuid))
      for (const { id } of blocksOf(line, "tool_use")) if (id) calls.add(id);
  }
  return main.filter(
    (line) =>
      shown.has(line.uuid) ||
      blocksOf(line, "tool_result").some(({ tool_use_id: id }) => id && calls.has(id)),
  );
}

/** Lines that link messages without being one. */
const linkTypes = ["attachment", "progress", "system"];

/** Whether a line holds part of the conversation, judged before its exact format is known. */
function isConversation(fields: Fields) {
  const { type, subtype, message, attachment } = fields;
  if (type === "user" || type === "assistant" || subtype === "compact_boundary") return true;
  if (Schema.is(Schema.Struct({ type: Schema.Literal("queued_command") }))(attachment)) return true;
  // Claude Code also keeps copies of what it sent to the model. Those have no place in the chain.
  if (!("uuid" in fields) && !("parentUuid" in fields)) return false;
  return Schema.is(
    Schema.Union([
      Schema.Struct({ role: Schema.Unknown }),
      Schema.Struct({ content: Schema.Unknown }),
    ]),
  )(message);
}

const readableBlock = ({ type, text, id, name, tool_use_id: call }: Block) =>
  (type !== "text" || text !== undefined) &&
  (type !== "tool_use" || (id !== undefined && name !== undefined)) &&
  (type !== "tool_result" || call !== undefined);

/** Whether Cake can show everything in a line that is part of the conversation. */
function isReadable({ type, subtype, message, attachment }: Line) {
  if (type === "user" || type === "assistant")
    return (
      message !== undefined &&
      (Schema.is(Schema.String)(message.content) || message.content.every(readableBlock))
    );
  return subtype === "compact_boundary" || attachment?.prompt !== undefined;
}

/** The lines Cake understands, and whether those are all that matter. */
function parse(source: string) {
  const fieldsOf = new Map<string, Fields>();
  let whole = true;
  let messages = 0;
  let unknown = 0;
  const lines = source.split("\n").flatMap((text): Line[] => {
    if (!text.trim()) return [];
    const fields = Option.getOrUndefined(decodeFields(text));
    const line = Option.getOrUndefined(decodeLine(fields));
    if (!fields || (isConversation(fields) && !(line && isReadable(line)))) whole = false;
    else if (isConversation(fields)) messages += 1;
    else if ("parentUuid" in fields && !linkTypes.some((type) => type === fields.type))
      unknown += 1;
    if (line && fields) {
      fieldsOf.set(line.uuid, fields);
      return [line];
    }
    // Not a message, but messages after it may name it as their parent.
    const { type, uuid, parentUuid, logicalParentUuid } = fields ?? {};
    return Option.match(decodeLine({ type, uuid, parentUuid, logicalParentUuid }), {
      onNone: () => [],
      onSome: (link) => [link],
    });
  });
  return { lines, fieldsOf, whole: whole && (messages > 0 || unknown === 0) };
}

export interface Transcript {
  readonly entries: readonly NativeEntry[];
  readonly path: string;
  /** False when a line is damaged, has an unknown format, or follows a message that is gone. */
  readonly whole: boolean;
  /** Whether Claude Code saved the user's message with this ID. If Cake cannot read all of the
   * file, any mention of the ID counts. */
  readonly hasInput: (uuid: string) => boolean;
}

const absent = (error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
  throw error;
};

/** Where Claude Code keeps this session, whichever directory it was started in. */
export async function findTranscript(env: NodeJS.ProcessEnv, sessionId: string) {
  // The ID becomes a file name, and an attached one is typed by the user.
  if (!Schema.is(Schema.String.check(Schema.isUUID()))(sessionId)) return undefined;
  const projects = join(configDirectory(env), "projects");
  const directories = (await readdir(projects).catch(absent)) ?? [];
  const found = await Promise.all(
    directories.map(async (directory) => {
      const path = join(projects, directory, `${sessionId}.jsonl`);
      const file = await stat(path).catch(absent);
      return file?.size ? [{ path, modified: file.mtimeMs }] : [];
    }),
  );
  return found.flat().toSorted((left, right) => right.modified - left.modified)[0]?.path;
}

/** The latest request to the model, as its reply reports it. */
interface LatestRequest {
  /** Everything Claude had in its context, with the reply. 0 in a pruned copy. */
  readonly tokens: number;
  readonly cacheUse: CacheUse;
  /** When the reply began. */
  readonly at?: number;
}
export interface LatestActivity {
  readonly request?: LatestRequest;
  /** A compaction came after the latest request, so that one says nothing about the context. */
  readonly compacted?: true;
}

/** Follows the conversation back from its end. `undefined` if it began before these lines. */
function latestIn(lines: readonly string[]): LatestActivity | undefined {
  let wanted: string | undefined;
  let found: { readonly messageId?: string; readonly request: LatestRequest } | undefined;
  for (const text of lines.toReversed()) {
    if (wanted === undefined ? !text.trim() : !text.includes(wanted)) continue;
    const fields = Option.getOrUndefined(decodeFields(text));
    if (!fields) continue;
    const { type, uuid, parentUuid } = fields;
    const line = Option.getOrUndefined(
      Option.orElse(decodeLine(fields), () => decodeLine({ type, uuid, parentUuid })),
    );
    if (!line || line.isSidechain) continue;
    const compacted = line.subtype === "compact_boundary" || line.isCompactSummary === true;
    const isMessage = line.type === "user" || line.type === "assistant" || line.attachment?.prompt;
    if (wanted === undefined ? !isMessage && !compacted : line.uuid !== wanted) continue;
    const { message } = line;
    // A reply has a line for each of its blocks. The first tells when it began.
    if (found && (!found.messageId || message?.id !== found.messageId)) break;
    if (compacted) return { compacted: true };
    const use =
      line.type === "assistant" && !line.isApiErrorMessage && message?.model !== "<synthetic>"
        ? Option.getOrUndefined(requestUse(message?.usage))
        : undefined;
    const at = time(line.timestamp);
    if (found) found = { ...found, request: { ...found.request, ...(at ? { at } : null) } };
    else if (use)
      found = {
        ...(message?.id ? { messageId: message.id } : null),
        request: {
          tokens:
            (use.input_tokens ?? 0) +
            (use.cache_read_input_tokens ?? 0) +
            (use.cache_creation_input_tokens ?? 0) +
            (use.output_tokens ?? 0),
          cacheUse: use,
          ...(at ? { at } : null),
        },
      };
    if (!line.parentUuid) return found ? { request: found.request } : {};
    wanted = line.parentUuid;
  }
  return found && { request: found.request };
}

const tailBytes = 64 * 1024;

/**
 * Reads only as much of the end of a transcript as it takes, so that a list can ask about many
 * long sessions.
 */
export async function latestActivity(
  env: NodeJS.ProcessEnv,
  sessionId: string,
): Promise<LatestActivity> {
  const path = await findTranscript(env, sessionId);
  if (!path) return {};
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    for (let length = tailBytes; ; length *= 4) {
      const start = Math.max(0, size - length);
      const { buffer, bytesRead } = await file.read(
        Buffer.alloc(size - start),
        0,
        size - start,
        start,
      );
      const lines = buffer.toString("utf8", 0, bytesRead).split("\n");
      const latest = latestIn(start > 0 ? lines.slice(1) : lines);
      if (latest || start === 0) return latest ?? {};
    }
  } finally {
    await file.close();
  }
}

const savedIds = (lines: readonly Line[]) =>
  new Set(lines.map((line) => (line.attachment?.prompt ? line.attachment.source_uuid : line.uuid)));

/** Where one session went on from another. What the other one did later is not part of it. */
export interface Departure {
  /** The last line that the other session had. */
  readonly through?: string;
  readonly at?: number;
  /** Messages that both have. They tell the place if `through` is unknown or gone. */
  readonly shared: ReadonlySet<string>;
}

function upTo(source: string, { through, shared }: Departure) {
  const lines = source.split("\n");
  const idOf = (line: string) => Option.getOrUndefined(decodeFields(line))?.uuid;
  let last =
    through === undefined
      ? -1
      : lines.findIndex((line) => line.includes(through) && idOf(line) === through);
  if (last < 0)
    last = lines.findLastIndex((line) => {
      const id = idOf(line);
      return Schema.is(Schema.String)(id) && shared.has(id);
    });
  return lines.slice(0, last + 1).join("\n");
}

/**
 * Reads a session without starting Claude Code, or only what it was until another one went on from
 * it. `undefined` when there is no such transcript.
 */
export async function readTranscript(
  env: NodeJS.ProcessEnv,
  sessionId: string,
  until?: Departure,
): Promise<Transcript | undefined> {
  const path = await findTranscript(env, sessionId);
  if (!path) return undefined;
  const all = await readFile(path, "utf8");
  const source = until ? upTo(all, until) : all;
  if (!source) return undefined;
  const { lines, whole } = parse(source);
  const chain = whole ? conversationLines(lines) : undefined;
  const entries: NativeEntry[] = [];
  let tokensBefore: number | undefined;
  // Without a reliable chain, show every message there is rather than the end of one branch.
  for (const line of chain ?? lines.filter((line) => !line.isSidechain)) {
    if (line.subtype === "compact_boundary") tokensBefore = line.compactMetadata?.preTokens;
    const entry = entryOf(line, tokensBefore);
    if (!entry) continue;
    entries.push(entry);
    const { report } = entry;
    const [call] = blocksOf(line, "tool_result");
    if (!report?.agentId || !/^[\w-]+$/.test(report.agentId) || !call?.tool_use_id) continue;
    const agent = join(path.replace(/\.jsonl$/, ""), "subagents", `agent-${report.agentId}.jsonl`);
    for (const nested of parse((await readFile(agent, "utf8").catch(absent)) ?? "").lines) {
      const step = entryOf(nested, undefined);
      // A subagent can be asked to go on later, in the same file.
      if (until?.at !== undefined && (step?.timestamp ?? 0) > until.at) continue;
      if (step) entries.push({ ...step, parentToolUseId: call.tool_use_id });
    }
  }
  const saved = savedIds(lines);
  return {
    entries,
    path,
    whole: chain !== undefined,
    hasInput: (uuid) => saved.has(uuid) || (!chain && source.includes(uuid)),
  };
}

/** Messages that a compaction left as they were. Claude reads them after its summary. */
const Preserved = Schema.Struct({
  compactMetadata: Schema.Struct({
    preservedMessages: Schema.optional(
      Schema.NullOr(
        Schema.Struct({
          uuids: Schema.optional(Schema.Array(Schema.String)),
          allUuids: Schema.optional(Schema.Array(Schema.String)),
        }),
      ),
    ),
    preservedSegment: Schema.optional(
      Schema.NullOr(Schema.Struct({ headUuid: Schema.String, tailUuid: Schema.String })),
    ),
  }),
});
const decodePreserved = Schema.decodeUnknownOption(Preserved);

function preservedBy(boundary: Fields | undefined, lines: readonly Line[]): ReadonlySet<string> {
  const { preservedMessages: messages, preservedSegment: segment } =
    Option.getOrUndefined(decodePreserved(boundary))?.compactMetadata ?? {};
  if (messages) return new Set(messages.allUuids ?? messages.uuids);
  const kept = new Set<string>();
  if (!segment) return kept;
  const parents = new Map(lines.map(({ uuid, parentUuid }) => [uuid, parentUuid]));
  for (
    let uuid: string | null | undefined = segment.tailUuid;
    uuid && !kept.has(uuid);
    uuid = uuid === segment.headUuid ? undefined : parents.get(uuid)
  )
    kept.add(uuid);
  return kept;
}

/** A message in Claude's context, with everything that Claude Code saved about it. */
export interface ActiveMessage {
  readonly entry: NativeEntry;
  readonly fields: Fields;
}

/**
 * What Claude has in its context, oldest first: everything since the latest compaction, which
 * begins with its summary. `undefined` when there is no transcript.
 */
export async function readActive(env: NodeJS.ProcessEnv, sessionId: string) {
  const path = await findTranscript(env, sessionId);
  if (!path) return undefined;
  const parsed = parse(await readFile(path, "utf8"));
  const messages = activeMessages(parsed);
  if (!messages) throw new Error("Cake can’t read all of Claude’s record of this conversation.");
  const saved = savedIds(parsed.lines);
  return {
    path,
    /** The last line there is, shown or not. */
    last: parsed.lines.at(-1)?.uuid,
    hasSaved: (uuid: string) => saved.has(uuid),
    messages,
  };
}

/** `undefined` when Cake can't tell which messages belong together. */
function activeMessages({ lines, fieldsOf, whole }: ReturnType<typeof parse>) {
  const chain = whole ? conversationLines(lines) : undefined;
  if (!chain) return undefined;
  const start = chain.findLastIndex(({ subtype }) => subtype === "compact_boundary");
  const boundary = chain[start];
  const since = chain.slice(start + 1);
  const later = new Set(since.map(({ uuid }) => uuid));
  const kept = preservedBy(boundary && fieldsOf.get(boundary.uuid), lines);
  const preserved = lines.filter(({ uuid }) => kept.has(uuid) && !later.has(uuid));
  const summaries = since.findLastIndex(({ isCompactSummary }) => isCompactSummary) + 1;
  const active = [...since.slice(0, summaries), ...preserved, ...since.slice(summaries)];
  return active.flatMap((line): ActiveMessage[] => {
    const entry = entryOf(line, undefined);
    const fields = fieldsOf.get(line.uuid);
    return entry && fields ? [{ entry, fields }] : [];
  });
}

/**
 * Claude Code's notes about what it sends besides the messages, oldest first, and the messages
 * themselves if Cake can read them all. `undefined` when there is no transcript.
 */
export async function readSent(env: NodeJS.ProcessEnv, sessionId: string) {
  const path = await findTranscript(env, sessionId);
  if (!path) return undefined;
  const parsed = parse(await readFile(path, "utf8"));
  return {
    attachments: parsed.lines.flatMap(({ uuid, type, isSidechain }) =>
      type === "attachment" && !isSidechain ? [parsed.fieldsOf.get(uuid)?.attachment] : [],
    ),
    messages: activeMessages(parsed)?.map(({ entry }) => entry),
  };
}
