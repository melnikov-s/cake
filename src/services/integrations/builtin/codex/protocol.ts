import { Schema } from "effect";

// Only the v2 fields Cake presents. Decode items separately so additions to the
// experimental protocol can't make a whole thread unreadable.
const maybe = <S extends Schema.Constraint>(s: S) => Schema.optionalKey(Schema.NullOr(s));
const text = maybe(Schema.String);
const content = Schema.Struct({
  type: Schema.String,
  text,
  url: text,
  imageUrl: text,
  data: text,
  mimeType: text,
});
const tool = {
  tool: Schema.String,
  arguments: Schema.Json,
  success: maybe(Schema.Boolean),
  contentItems: maybe(Schema.Array(content)),
  server: text,
  error: maybe(Schema.Struct({ message: Schema.String })),
  result: maybe(Schema.Struct({ content: Schema.Array(content) })),
};
const item = {
  id: Schema.String,
  status: text,
  startedAtMs: maybe(Schema.Number),
  durationMs: maybe(Schema.Number),
};
export const Item = Schema.Union([
  Schema.Struct({
    ...item,
    type: Schema.Literal("userMessage"),
    clientId: text,
    content: Schema.Array(content),
  }),
  Schema.Struct({
    ...item,
    type: Schema.Literals(["agentMessage", "plan"]),
    text: Schema.String,
    phase: text,
  }),
  Schema.Struct({
    ...item,
    type: Schema.Literal("reasoning"),
    summary: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    ...item,
    type: Schema.Literal("commandExecution"),
    command: Schema.String,
    aggregatedOutput: text,
    exitCode: maybe(Schema.Number),
  }),
  Schema.Struct({
    ...item,
    type: Schema.Literal("fileChange"),
    changes: Schema.Array(Schema.Struct({ path: Schema.String, diff: Schema.String })),
  }),
  Schema.Struct({ ...item, type: Schema.Literals(["dynamicToolCall", "mcpToolCall"]), ...tool }),
  Schema.Struct({ ...item, type: Schema.Literal("webSearch"), query: text }),
  Schema.Struct({ ...item, type: Schema.Literal("imageView"), path: Schema.String }),
  Schema.Struct({
    ...item,
    type: Schema.Literal("imageGeneration"),
    savedPath: text,
    revisedPrompt: text,
    result: text,
    fileId: text,
    failure: maybe(Schema.Struct({ type: Schema.String, resetsAt: maybe(Schema.Number) })),
  }),
  Schema.Struct({ ...item, type: Schema.Literal("contextCompaction") }),
]);
export type Item = typeof Item.Type;
export const Turn = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  items: Schema.Array(Schema.Unknown),
  error: maybe(
    Schema.Struct({ message: Schema.String, codexErrorInfo: Schema.optionalKey(Schema.Unknown) }),
  ),
});
export type Turn = typeof Turn.Type;
export const Thread = Schema.Struct({
  thread: Schema.Struct({ id: Schema.NonEmptyString }),
  model: Schema.String,
  reasoningEffort: text,
  /** True only if Codex gave the thread no tools or instructions of its own. */
  isolatedDynamicTools: Schema.optionalKey(Schema.Boolean),
});
export const Page = Schema.Struct({ data: Schema.Array(Turn), nextCursor: text });
export const Notice = Schema.Struct({
  threadId: Schema.String,
  turnId: text,
  turn: Schema.optionalKey(Turn),
  item: Schema.optionalKey(Schema.Unknown),
  itemId: text,
  delta: text,
  threadSettings: Schema.optionalKey(Schema.Struct({ model: Schema.String, effort: text })),
  tokenUsage: Schema.optionalKey(Schema.Unknown),
});
export const Call = Schema.Struct({
  threadId: Schema.String,
  turnId: Schema.String,
  callId: Schema.String,
  tool: Schema.String,
  namespace: text,
  arguments: Schema.Record(Schema.String, Schema.Json),
});
export const Usage = Schema.Struct({
  total: Schema.Struct({
    inputTokens: Schema.Number,
    outputTokens: Schema.Number,
    cachedInputTokens: Schema.Number,
    cacheWriteInputTokens: maybe(Schema.Number),
    totalTokens: Schema.Number,
  }),
  last: Schema.Struct({ totalTokens: Schema.Number }),
  modelContextWindow: maybe(Schema.Number),
});
export type Usage = typeof Usage.Type;
