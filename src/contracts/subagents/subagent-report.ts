import { Option, Schema } from "effect";
import { uiPartSchema } from "../conversations/session-contract";
import { jsonValueSchema, type JsonValue } from "../serialization/json-contract";
import { SubagentResult } from "./subagent-data";
import { shortenLink } from "../agent/agent-ids";
import { subagentLink } from "./subagent-reference";

/** Exact final assistant text only; child tool output is never a parent report. Absent if the
 * last turn said nothing, so that the answer of an earlier turn is not taken for its own. */
export function subagentFinalAnswerPart(result: Pick<SubagentResult, "parts" | "earlierAnswers">) {
  const last = result.parts
    .flatMap((part) => {
      const parsed = Schema.decodeUnknownOption(uiPartSchema)(part);
      return Option.isSome(parsed) &&
        parsed.value.kind === "text" &&
        parsed.value.role === "assistant" &&
        parsed.value.text.trim()
        ? [parsed.value]
        : [];
    })
    .at(-1);
  const earlier = result.earlierAnswers?.at(-1);
  return last && earlier && (last.id === earlier.id || (last.entryId ?? "") === earlier.entryId)
    ? undefined
    : last;
}

const NO_REPORT = "No final report was produced.";
const NO_ANSWER = "Subagent completed without a final report.";
export const isEmptySubagentReport = (text: string) =>
  text === NO_ANSWER || text.endsWith(` ${NO_REPORT}`);

/** What a worker hands back, without a limit. The text is absent if it produced none. A failed
 * worker's last text is mid-task narration, not a report, so its error comes first. */
export function subagentReport(
  result: Pick<SubagentResult, "parts" | "status" | "error" | "reportRef" | "earlierAnswers">,
) {
  const answer = subagentFinalAnswerPart(result)?.text.trim();
  const error = result.error?.trim();
  const text = (result.status === "error" ? error || answer : answer || error) || undefined;
  // The ref names the final answer, so it describes the report only when the answer is the report.
  return { text, ref: text !== undefined && text === answer ? result.reportRef : undefined };
}

const lastTurnEnded = {
  complete: "Its last follow-up ended without an answer.",
  error: "Its last follow-up failed.",
  aborted: "Its last follow-up was stopped.",
  queued: "Its last follow-up did not run.",
  running: "Its last follow-up did not finish.",
};

/** Every answer of a run with several, oldest first, and how its last turn ended otherwise. */
function severalAnswers(result: Parameters<typeof subagentReport>[0]) {
  const earlier = result.earlierAnswers ?? [];
  if (!earlier.length) return undefined;
  const { text, ref } = subagentReport(result);
  const answered = result.status === "complete" && text !== undefined;
  const answers = [
    ...earlier.map(({ text, reportRef }) => ({ text: text.trim(), ref: reportRef })),
    ...(answered ? [{ text, ref }] : []),
  ];
  const count = `This run gave ${answers.length === 1 ? "1 answer" : `${answers.length} answers, oldest first`}.`;
  return {
    answers,
    summary: answered ? count : `${count} ${lastTurnEnded[result.status]}`,
    /** An error, or what a stopped turn had written. */
    rest: answered || text === undefined ? undefined : { text, ref },
  };
}

/** A worker's report as it waits in its parent's inbox. Notices show only its beginning, so the
 * links to several answers come before their text. */
export const pendingSubagentReport = (result: Parameters<typeof subagentReport>[0]) => {
  const several = severalAnswers(result);
  if (several) {
    const { answers, summary, rest } = several;
    const links = answers.flatMap(({ ref }, index) =>
      ref ? [`- [Answer ${index + 1}](${ref})`] : [],
    );
    return [
      summary,
      ...(links.length ? [links.join("\n")] : []),
      ...(rest ? [`The last follow-up:\n\n${rest.text}`] : []),
      ...answers.map(({ text }, index) => `Answer ${index + 1}:\n\n${text}`),
    ].join("\n\n");
  }
  const answer = subagentFinalAnswerPart(result)?.text;
  return result.status === "complete"
    ? answer || NO_ANSWER
    : `Subagent ${result.status}: ${result.error || answer || NO_REPORT}`;
};

/** Report text inlined into the parent's model context; the full answer stays readable by ref. */
const SUBAGENT_REPORT_INLINE_LIMIT = 4_000;
/** Without a retrievable original (failure text, legacy parts) keep more inline, still marked. */
export const SUBAGENT_REPORT_UNREFERENCED_LIMIT = 16_000;

/** Adds the exact public ref to each answer in the worker's retained session, where one is recorded. */
export function withAnswerRefs<A extends Pick<SubagentResult, "parts" | "earlierAnswers">>(
  parentSessionId: string,
  handleId: string,
  result: A,
) {
  const entryId = subagentFinalAnswerPart(result)?.entryId;
  return {
    ...result,
    ...(entryId ? { reportRef: subagentLink(parentSessionId, handleId, entryId) } : null),
    ...(result.earlierAnswers
      ? {
          earlierAnswers: result.earlierAnswers.map((answer) =>
            answer.entryId
              ? { ...answer, reportRef: subagentLink(parentSessionId, handleId, answer.entryId) }
              : answer,
          ),
        }
      : null),
  };
}

/** Truncation is never silent: it names what was shown, the total, and where the rest lives. */
function truncationNotice(shown: number, total: number, ref?: string): string {
  return ref
    ? `[Truncated: showing the first ${shown} of ${total} characters. Read the full text with messages.read { "ref": "${shortenLink(ref)}" }; pass nextOffset as offset for each next page.]`
    : `[Truncated: showing the first ${shown} of ${total} characters. No retrievable original was recorded for the rest.]`;
}

/** Bounds report text for a parent surface, appending an explicit marker when anything is cut. */
export function boundedReportText(text: string, limit: number, ref?: string): string {
  return text.length <= limit
    ? text
    : `${text.slice(0, limit)}\n\n${truncationNotice(limit, text.length, ref)}`;
}

/** One answer in the parent's model context, with the link to its full text. */
function inlineReport(text: string, ref?: string): string {
  const limit = ref ? SUBAGENT_REPORT_INLINE_LIMIT : SUBAGENT_REPORT_UNREFERENCED_LIMIT;
  return `${boundedReportText(text, limit, ref)}${ref ? `\n\n[Full agent response](${shortenLink(ref)})` : ""}`;
}

/** Formats the parent-facing report without copying verbose child tool activity into model context.
 * A long final answer becomes its opening plus an explicit marker and the exact ref to the full text. */
export function subagentCompletionMessage(value: JsonValue): string {
  const decoded = Schema.decodeUnknownOption(SubagentResult)(value);
  if (Option.isNone(decoded)) return "A background subagent finished, but its report was invalid.";

  const result = decoded.value;
  const heading = `Background subagent ${result.status}: ${result.task.slice(0, 500)}`;
  const several = severalAnswers(result);
  if (several) {
    const { answers, summary, rest } = several;
    return [
      heading,
      summary,
      ...answers.map(
        ({ text, ref }, index) =>
          `Answer ${index + 1} of ${answers.length}:\n\n${inlineReport(text, ref)}`,
      ),
      ...(rest ? [`The last follow-up:\n\n${inlineReport(rest.text, rest.ref)}`] : []),
    ].join("\n\n");
  }
  const { text: report = NO_REPORT, ref } = subagentReport(result);
  return `${heading}\n\n${inlineReport(report, ref)}`;
}

/**
 * A worker report admitted to its parent's ordinary input queue. The completion ID is the
 * admission identity, so a repeated delivery after a restart is idempotent.
 */
export function subagentCompletionInput(result: JsonValue, completionId?: string) {
  const parsed = Schema.decodeUnknownOption(SubagentResult)(result);
  const details: JsonValue =
    completionId && Option.isSome(parsed)
      ? Schema.decodeUnknownSync(jsonValueSchema)({ ...parsed.value, completionId })
      : result;
  return {
    text: subagentCompletionMessage(result),
    internal: { _tag: "SubagentCompletion" as const, details },
  };
}
