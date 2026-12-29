import { Schema } from "effect";

const reference = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const instructions = Schema.optionalKey(Schema.String.check(Schema.isMaxLength(20_000)));
export const SessionCompactInput = Schema.Struct({ sessionId: reference, instructions });
export const SessionToolPruneInput = Schema.Struct({ sessionId: reference });
export const SessionCompactBatchInput = Schema.Struct({
  sessionIds: Schema.Array(reference).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  instructions,
});

/** The input that prunes at its place in the queue. It takes no arguments there. */
export const toolPruneCommand = "/toolprune";
/** Shown wherever Tool Prune is refused because the session's integration cannot do it. */
export const toolPruneUnsupportedMessage =
  "Tool Prune isn’t available in this session. Its agent keeps its own conversation history and offers no way to remove only the tool activity.";

/** Regular-Pi runtime evidence, never an intake/queue receipt. */
export const IdleCompactionResult = Schema.Struct({
  status: Schema.Literals(["compacted", "unchanged", "busy"]),
});
export interface IdleCompactionResult extends Schema.Schema.Type<typeof IdleCompactionResult> {}

export const SessionCompactionResult = Schema.Struct({
  reference,
  sessionId: Schema.optionalKey(Schema.String),
  status: Schema.Literals([
    "compacted",
    "unchanged",
    "busy",
    "invalid",
    "unauthorized",
    "unavailable",
    "failed",
  ]),
  message: Schema.optionalKey(Schema.String),
  duplicateOf: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
export interface SessionCompactionResult extends Schema.Schema.Type<
  typeof SessionCompactionResult
> {}
export const SessionCompactionOutput = Schema.Struct({
  ok: Schema.Boolean,
  command: Schema.Literals(["sessions.compact", "sessions.compact-batch", "sessions.tool-prune"]),
  results: Schema.Array(SessionCompactionResult),
});

const sessionCompactionGuidance = [
  "Only compact on a user request. This generates a model summary; for deterministic tool removal use sessions.tool-prune, never substitute compaction. Supply Project Session identities or discovered suffixes, not titles. context.compact still compacts only the invoking conversation.",
  "Project Chat and Project Session callers are limited to their own project; global Cake Chat may target authorized projects. Resolved history can be compacted if its checkout remains available. Retired/missing worktrees are unavailable; this never restores or resolves anything.",
  "Busy targets are skipped, never aborted or queued. Retry explicitly after work settles. compacted means Pi finished and persisted compaction; unchanged means Pi reports already compacted or nothing to compact. Provider/extension errors are failures, not success.",
  "Batch results preserve input order, continue after individual failures, and deduplicate canonical identities (including suffix aliases). duplicateOf is the zero-based first result index and repeats its outcome. Once started, compaction retains its runtime until Pi settles, even if the caller disconnects. No automatic retries or durable request-id replay; unchanged history is a Pi no-op, while new history can be compacted by a later request.",
  "For user-requested to-do cleanup, todos.list/read exposes state and associations. Select the requested items (done is not session resolution), collect kind: session sessionIds and session identities in cake://session links, then call sessions.compact-batch. Report missing links and per-session outcomes; never close to-dos or compact merely because they are done.",
];
export const sessionCompactionDefinitions = [
  {
    command: "sessions.tool-prune",
    topic: "sessions",
    summary: "Prune tool calls/results; preserve dialogue, no model call",
    guidance: [
      "Only on a user request, with one exception: the agent of a running merge batch may prune the sessions of that batch before it sends work back, and no others. Supply an explicit Project Session identity or discovered suffix, not a title. Targets the latest completed assistant text response on the active branch; no completed response is a failure.",
      "Deterministic, no model call or summary: replay user input/assistant text, omit tools/reasoning/reminders. ID and original history remain inspectable. sessions.compact and sessions.compact-batch generate model summaries; never substitute them for tool prune.",
      "Project callers stay in-project; global Cake Chat uses authorized projects. Trusted artifacts without a calling session may use explicit targets across registered, accessible projects for user-authorized unattended maintenance; no creator/parent is inferred. Resolved needs available checkout; missing worktrees unavailable. No restore/resolve.",
      "Pi and Claude sessions support it. An agent that cannot prune reports failed and is left unchanged; do not retry.",
      "Busy skips, never interrupts/queues. compacted means persisted branch/navigation/snapshot; failed is failure. Runtime stays until settled; no auto retry. Repeated calls create branches.",
    ],
    inputSchema: SessionToolPruneInput,
    examples: [{ input: { sessionId: "target-session-id" } }],
    result: "One canonical per-target outcome; ok only when tool pruning completed.",
  },
  {
    command: "sessions.compact",
    topic: "sessions",
    summary: "Summarize an idle session with a model",
    guidance: sessionCompactionGuidance,
    inputSchema: SessionCompactInput,
    examples: [{ input: { sessionId: "target-session-id" } }],
    result: "Ordered per-target outcomes; ok only when every outcome is compacted or unchanged.",
  },
  {
    command: "sessions.compact-batch",
    topic: "sessions",
    summary: "Summarize up to 100 sessions with a model",
    guidance: sessionCompactionGuidance,
    inputSchema: SessionCompactBatchInput,
    examples: [{ input: { sessionIds: ["first-session-id", "second-session-id"] } }],
    result:
      "Ordered per-target outcomes with canonical sessionId and duplicateOf where available; ok only when all succeed.",
  },
] as const;
