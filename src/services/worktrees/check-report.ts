import { stripVTControlCharacters } from "node:util";
import { Effect, Option, Schema, type FileSystem } from "effect";
import type { MergeCheckReport } from "../../contracts/worktrees/merge-queue-history";
import { readLogTail } from "./log-tail";

const FILE_LIMIT = 8 * 1_024;
const URL_LIMIT = 2_048;
const NAME_LIMIT = 40;
const STATUS_LIMIT = 160;

/** Empty if it is missing or no text, so that one bad value does not hide the others. */
const Text = Schema.String.pipe(
  Schema.catchDecoding(() => Effect.succeedSome("")),
  Schema.withDecodingDefaultKey(Effect.succeed("")),
);
const Written = Schema.fromJsonString(Schema.Struct({ status: Text, name: Text, url: Text }));

/** One short line, without characters that are invisible or change the direction of the text. */
function lineOf(value: string, limit: number) {
  const line = stripVTControlCharacters(value)
    .replace(/[\s\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/[\p{Cf}\p{Cs}\p{Co}]/gu, "")
    .trim();
  const characters = [...line];
  return characters.length > limit ? `${characters.slice(0, limit - 1).join("")}…` : line;
}

function webAddressOf(value: string) {
  if (value.length > URL_LIMIT || !URL.canParse(value)) return undefined;
  const { protocol, username, password, href } = new URL(value);
  const isWeb = protocol === "https:" || protocol === "http:";
  return isWeb && !username && !password ? href : undefined;
}

/**
 * What a check command wrote about itself. Undefined if it is no JSON object, for example because
 * the command is just writing it. A value that cannot be shown is left out.
 */
export function checkReportIn(text: string): MergeCheckReport | undefined {
  const written = Option.getOrUndefined(Schema.decodeUnknownOption(Written)(text));
  if (!written) return undefined;
  const status = lineOf(written.status, STATUS_LIMIT);
  const name = lineOf(written.name, NAME_LIMIT);
  const url = webAddressOf(written.url);
  return { ...(status ? { status } : null), ...(name && url ? { link: { name, url } } : null) };
}

/** Undefined if there is nothing to read. The command can put anything in place of the file. */
export const readCheckReport = Effect.fn("WorktreeLogs.checkReport")(
  function* (fileSystem: FileSystem.FileSystem, path: string) {
    // Opening a pipe would wait for its writer.
    if ((yield* fileSystem.stat(path)).type !== "File") return undefined;
    const { text, truncated } = yield* readLogTail(fileSystem, path, FILE_LIMIT);
    return truncated ? undefined : checkReportIn(text);
  },
  Effect.orElseSucceed(() => undefined),
);
