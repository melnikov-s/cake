import { Predicate } from "effect";
import type { SafeFields } from "../../contracts/diagnostics/saved-trace";
import { codeLocation } from "../../utils/safe-error";

const id = /^[\w:.@-]{1,160}$/;
const hash = /^[0-9a-f][0-9a-f-]{7,63}$/;
const word = /^[A-Za-z][\w.-]{0,79}$/;
const action = /^(?:click|key|submit)(?: [\w./-]{1,100})?$/;

/**
 * The only texts Cake keeps from span attributes and log data, and the shape each must have.
 * Everything else can hold chat text, paths, URLs or credentials. Numbers and booleans cannot.
 */
const texts = new Map<string, RegExp>([
  ...[
    "sessionId",
    "parentSessionId",
    "targetSessionId",
    "handleId",
    "partId",
    "artifactId",
    "worktreeId",
    "savedTrace",
    "turnId",
    "batchId",
    "cake.rpc.correlation_id",
  ].map((key) => [key, id] as const),
  ...["run", "reply", "landing", "incident", "call", "trace", "cause", "workspace"].map(
    (key) => [key, hash] as const,
  ),
  ...[
    "rpc.method",
    "cake.rpc.method",
    "command",
    "method",
    "request",
    "operation",
    "git",
    "phase",
    "status",
    "outcome",
    "verdict",
    "reason",
    "failure",
    "source",
    "event",
    "causeType",
    "resource",
    "integration",
    "agent",
    "kind",
    "boundary",
    "delivery",
    "step",
    "stage",
    "signal",
    "stopRequest",
    "previousPhase",
    "code",
    "type",
  ].map((key) => [key, word] as const),
  ["timestamp", /^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d\.\d{3}Z$/],
  ["attempt", /^[0-9a-f]{8}$/],
  ["commit", /^[0-9a-f]{7,64}$/],
  ["started", /^[\w.,-]{1,700}$/],
  ["at", codeLocation],
  ["cake.action", action],
  ["action", action],
]);
const field = /^[A-Za-z][\w.]{0,59}$/;
const MAX_FIELDS = 24;

export const isSafeField = (key: string, value: unknown): value is SafeFields[string] =>
  Predicate.isString(value)
    ? (texts.get(key)?.test(value) ?? false)
    : (Number.isFinite(value) || Predicate.isBoolean(value)) && field.test(key);

/** The part of a log record's or span's data that may be kept or shown. */
export function safeFields(data: object): SafeFields | undefined {
  const kept = Object.entries(data)
    .filter((entry): entry is [string, SafeFields[string]] => isSafeField(entry[0], entry[1]))
    .slice(0, MAX_FIELDS);
  return kept.length ? Object.fromEntries(kept) : undefined;
}
