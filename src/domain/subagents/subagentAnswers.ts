import { Effect } from "effect";
import type { UiPart } from "../../contracts/conversations/session-contract";
import type {
  SubagentEarlierAnswer,
  SubagentStatus,
} from "../../contracts/subagents/subagent-data";
import {
  CakeSessionRuntimes,
  type CakeSessionHandle,
} from "../../services/integrations/CakeSessionRuntimes";
import { readSavedPage } from "../../services/integrations/history";
import type { SubagentRecord } from "../../services/storage/SubagentStorage";
import { asSubagentError as asError } from "./subagent-error-message";

type TextPart = Extract<UiPart, { kind: "text" }>;

/**
 * The final answers of the turns that a run finished before its last one, oldest first. The last
 * turn's answer stays out, because the run's result has it already.
 */
export function answersBeforeLast(
  parts: readonly UiPart[],
  { inputIds, status, pi }: { inputIds: readonly string[]; status: SubagentStatus; pi: boolean },
): readonly SubagentEarlierAnswer[] {
  const rows = parts.filter((part) => !part.originalHistory);
  const isAnswer = (part: UiPart) =>
    part.kind === "text" && part.role === "assistant" && part.text.trim() !== "";
  const isRunInput = (part: UiPart) =>
    part.kind === "text" &&
    part.role === "user" &&
    part.turnId !== undefined &&
    inputIds.includes(part.turnId);

  let answers = rows.filter(
    (part): part is TextPart =>
      part.kind === "text" &&
      isAnswer(part) &&
      part.responseToTurnIds?.some((id) => inputIds.includes(id)) === true,
  );
  if (answers.length) {
    const end = rows.findLastIndex(isAnswer);
    const endsRun = rows[end] === answers.at(-1) && !rows.slice(end).some(isRunInput);
    if (status === "complete" && endsRun) answers = answers.slice(0, -1);
  } else if (pi) {
    // Pi names no answers. It reads an input only between messages, so a text that directly
    // precedes one ended its turn, while narration is followed by the tool it announced.
    const start = rows.findIndex(isRunInput);
    let candidate: TextPart | undefined;
    for (const row of start < 0 ? [] : rows.slice(start)) {
      if (row.kind === "tool" || row.kind === "command") candidate = undefined;
      else if (row.kind === "text" && row.role === "assistant") {
        if (isAnswer(row))
          candidate = row.status === "complete" && !row.incompleteResponse ? row : undefined;
      } else if (
        row.kind === "skill" ||
        (row.kind === "text" && !row.queuedInput && !row.deliveryState)
      ) {
        if (candidate) answers.push(candidate);
        candidate = undefined;
      }
    }
  }
  return answers.map(({ id, entryId, text }) => ({ id, ...(entryId ? { entryId } : null), text }));
}

type Live = Pick<CakeSessionHandle, "history">;
interface Page {
  readonly parts: readonly UiPart[];
  readonly cursor?: string;
}

/** A run's transcript back to its first input, or as far as it can be read. */
const readRun = Effect.fn("Subagents.readRun")(function* (
  record: SubagentRecord,
  first: string,
  shown: Page,
  live?: Live,
) {
  const begins = ({ parts }: Page) =>
    parts.some((part) => part.kind === "text" && part.turnId === first);
  const target = {
    workingDirectory: record.workingDirectory,
    sessionDirectory: record.privateSessionDirectory ?? "",
    sessionId: record.privateSessionId,
  };
  let run = shown;
  // A stopped runtime can no longer page, but what it wrote is still there.
  const history = shown.cursor === undefined ? undefined : live?.history;
  if (!begins(run) && !history) {
    const saved = yield* (yield* CakeSessionRuntimes)
      .inspect(target, { includeParts: true })
      .pipe(asError("answers"));
    if (saved.parts.length)
      run = {
        parts: saved.parts,
        ...(saved.historyCursor === undefined ? null : { cursor: saved.historyCursor }),
      };
  }
  const visited = new Set<string>();
  while (!begins(run) && run.cursor !== undefined && !visited.has(run.cursor)) {
    visited.add(run.cursor);
    const older: Page = history
      ? yield* history(run.cursor).pipe(asError("answers"))
      : yield* readSavedPage(target, run.cursor).pipe(asError("answers"));
    run = {
      parts: [...older.parts, ...run.parts],
      ...(older.cursor === undefined ? null : { cursor: older.cursor }),
    };
  }
  return run.parts;
});

/** Reads those answers from the transcript, of which a snapshot can hold only the newest page. */
export const readEarlierAnswers = Effect.fn("Subagents.readEarlierAnswers")(function* (
  record: SubagentRecord,
  status: SubagentStatus,
  shown: { readonly parts: readonly UiPart[]; readonly historyCursor?: string },
  live?: Live,
) {
  const inputIds = record.runInputIds ?? [];
  const [first] = inputIds;
  if (first === undefined || inputIds.length < 2) return [];
  const { parts: newest, historyCursor: cursor } = shown;
  const page = { parts: newest, ...(cursor === undefined ? null : { cursor }) };
  const parts = yield* readRun(record, first, page, live).pipe(
    // The result that these answers go with must not be lost as well.
    Effect.catch((error) =>
      Effect.logWarning("Could not read all earlier answers of a subagent", {
        handleId: record.handleId,
        error: error.message,
      }).pipe(Effect.as(newest)),
    ),
  );
  const { integration } = record.resolvedModel;
  return answersBeforeLast(parts, { inputIds, status, pi: !integration || integration === "pi" });
});
